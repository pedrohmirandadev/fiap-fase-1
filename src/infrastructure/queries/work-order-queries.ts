import type { WorkOrderQueries } from '../../application/work-order-queries';
import { activeStatusPriority, type WorkOrderStatus } from '../../domain/work-order/status';
import { PostgresDao, type SqlConnection } from '../database/postgres-dao';

// Os valores vêm do enum do domínio; nenhum dado do usuário entra nestes trechos de SQL.
const activeStatuses = activeStatusPriority.map(status => `'${status}'`).join(', ');
const priority = `CASE w.status::text ${activeStatusPriority.map((status, index) => `WHEN '${status}' THEN ${index}`).join(' ')} ELSE ${activeStatusPriority.length} END`;
const listStatement = `SELECT w.*, c.name AS customer_name, v.plate, v.brand, v.model
  FROM work_orders w JOIN customers c ON c.id = w.customer_id JOIN vehicles v ON v.id = w.vehicle_id
  WHERE w.deleted_at IS NULL AND (($1::text IS NULL AND w.status::text IN (${activeStatuses})) OR w.status::text = $1)
  ORDER BY ${priority}, w.opened_at, w.id LIMIT $2 OFFSET $3`;

export class PgWorkOrderQueries extends PostgresDao implements WorkOrderQueries {
  constructor(connection: SqlConnection) { super(connection); }
  /** Sem filtro, retorna apenas a fila ativa: execução, aprovação, diagnóstico e recebidas, das mais antigas às mais novas. */
  list(status?: WorkOrderStatus, limit = 50, offset = 0) {
    return this.rows<Record<string, unknown>>(listStatement, [status ?? null, limit, offset]);
  }
  async detail(id: number) {
    const order = await this.first<Record<string, unknown>>('SELECT w.*, c.name AS customer_name, c.document, v.plate, v.brand, v.model, v.year FROM work_orders w JOIN customers c ON c.id = w.customer_id JOIN vehicles v ON v.id = w.vehicle_id WHERE w.id = $1 AND w.deleted_at IS NULL', [id]);
    if (!order) return undefined;
    const items = await this.rows('SELECT * FROM order_items WHERE work_order_id = $1 ORDER BY id', [id]);
    const history = await this.history(id);
    const decisions = await this.rows('SELECT approved, reason, quote_total_cents, quote_version, created_at FROM quote_decisions WHERE work_order_id = $1 ORDER BY id', [id]);
    return { ...order, items, history, decisions };
  }
  async publicView(code: string) {
    const order = await this.first<Record<string, unknown>>(`SELECT w.tracking_code, w.status, w.complaint, w.quote_total_cents, w.quote_version, w.opened_at, w.updated_at,
        v.brand, v.model, v.plate,
        COALESCE((SELECT json_agg(json_build_object('kind', item.kind, 'description', item.description,
          'quantity', item.quantity, 'unit_price_cents', item.unit_price_cents) ORDER BY item.id)
          FROM order_items item WHERE item.work_order_id = w.id), '[]'::json) AS items
      FROM work_orders w JOIN vehicles v ON v.id = w.vehicle_id WHERE w.tracking_code = $1 AND w.deleted_at IS NULL`, [code]);
    if (!order) return undefined;
    return { trackingCode: order.tracking_code, status: order.status, complaint: order.complaint,
      vehicle: { brand: order.brand, model: order.model, plate: order.plate }, quoteTotalCents: order.quote_total_cents, quoteVersion: order.quote_version,
      items: order.items, openedAt: order.opened_at, updatedAt: order.updated_at };
  }
  history(id: number) { return this.rows<Record<string, unknown>>('SELECT h.from_status, h.to_status, h.note, h.created_at FROM status_history h JOIN work_orders w ON w.id = h.work_order_id WHERE w.id = $1 AND w.deleted_at IS NULL ORDER BY h.id', [id]); }
  async averageExecutionMinutes() { return (await this.first<{ completed_orders: number; average_minutes: string | null }>('SELECT COUNT(*)::int AS completed_orders, ROUND(AVG(EXTRACT(EPOCH FROM (finished_at - started_at)) / 60)::numeric, 2) AS average_minutes FROM work_orders WHERE started_at IS NOT NULL AND finished_at IS NOT NULL AND deleted_at IS NULL'))!; }
}
