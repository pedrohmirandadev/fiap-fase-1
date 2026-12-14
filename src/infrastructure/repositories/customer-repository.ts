import { ApplicationError, ErrorKind } from '../../application/errors';
import { Customer } from '../../domain/customer/customer';
import type { CustomerRepository } from '../../domain/customer/customer-repository';
import { TaxDocument } from '../../domain/shared/value-objects';
import { PostgresDao } from '../database/postgres-dao';

type Row = { id: number; name: string; document: string; email: string | null; phone: string | null };
const map = (row: Row) => new Customer(row.id, row.name, new TaxDocument(row.document), row.email ?? undefined, row.phone ?? undefined);

export class PgCustomerRepository extends PostgresDao implements CustomerRepository {
  async findById(id: number) { const row = await this.first<Row>('SELECT * FROM customers WHERE id = $1 AND deleted_at IS NULL', [id]); return row && map(row); }
  async findByDocument(document: string) { const row = await this.first<Row>('SELECT * FROM customers WHERE document = $1 AND deleted_at IS NULL', [document]); return row && map(row); }
  async findAll(limit: number, offset: number) { return (await this.rows<Row>('SELECT * FROM customers WHERE deleted_at IS NULL ORDER BY id LIMIT $1 OFFSET $2', [limit, offset])).map(map); }
  async save(customer: Customer) {
    const row = customer.id === undefined
      ? await this.first<Row>('INSERT INTO customers (name, document, email, phone) VALUES ($1, $2, $3, $4) RETURNING *', [customer.name, customer.document.value, customer.email ?? null, customer.phone ?? null])
      : await this.first<Row>('UPDATE customers SET name = $2, email = $3, phone = $4, updated_at = now() WHERE id = $1 AND deleted_at IS NULL RETURNING *', [customer.id, customer.name, customer.email ?? null, customer.phone ?? null]);
    if (!row) throw new ApplicationError(ErrorKind.NotFound, 'Cliente não encontrado');
    return map(row);
  }
  /**
   * Chamado dentro de UnitOfWork. Um comando por tabela, do cliente para as OS: o primeiro espera aberturas em andamento
   * e os seguintes já enxergam os registros que elas confirmaram.
   */
  async delete(id: number) {
    const deleted = await this.rows('UPDATE customers SET deleted_at = now(), updated_at = now() WHERE id = $1 AND deleted_at IS NULL RETURNING id', [id]);
    if (!deleted.length) return false;
    await this.rows('UPDATE vehicles SET deleted_at = now(), updated_at = now() WHERE customer_id = $1 AND deleted_at IS NULL', [id]);
    await this.rows('UPDATE work_orders SET deleted_at = now(), updated_at = now() WHERE customer_id = $1 AND deleted_at IS NULL', [id]);
    return true;
  }
}
