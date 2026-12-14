import { ApplicationError, ErrorKind } from '../../application/errors';
import { Vehicle } from '../../domain/vehicle/vehicle';
import type { VehicleRepository } from '../../domain/vehicle/vehicle-repository';
import { VehiclePlate } from '../../domain/shared/value-objects';
import { PostgresDao } from '../database/postgres-dao';

type Row = { id: number; customer_id: number; plate: string; brand: string; model: string; year: number };
const map = (row: Row) => new Vehicle(row.id, row.customer_id, new VehiclePlate(row.plate), row.brand, row.model, row.year);
export class PgVehicleRepository extends PostgresDao implements VehicleRepository {
  async findById(id: number) { const row = await this.first<Row>('SELECT * FROM vehicles WHERE id = $1 AND deleted_at IS NULL', [id]); return row && map(row); }
  async findByPlate(plate: string) { const row = await this.first<Row>('SELECT * FROM vehicles WHERE plate = $1 AND deleted_at IS NULL', [plate]); return row && map(row); }
  async findAll() { return (await this.rows<Row>('SELECT * FROM vehicles WHERE deleted_at IS NULL ORDER BY id')).map(map); }
  /** A inserção trava o cliente ativo, para não concorrer com a exclusão dele. */
  async save(vehicle: Vehicle) {
    const row = vehicle.id === undefined
      ? await this.first<Row>('INSERT INTO vehicles (customer_id, plate, brand, model, year) SELECT id, $2, $3, $4, $5::int FROM customers WHERE id = $1 AND deleted_at IS NULL FOR SHARE RETURNING *', [vehicle.customerId, vehicle.plate.value, vehicle.brand, vehicle.model, vehicle.year])
      : await this.first<Row>('UPDATE vehicles SET brand = $2, model = $3, year = $4, updated_at = now() WHERE id = $1 AND deleted_at IS NULL RETURNING *', [vehicle.id, vehicle.brand, vehicle.model, vehicle.year]);
    if (!row) throw vehicle.id === undefined
      ? new ApplicationError(ErrorKind.Conflict, 'Cliente não encontrado')
      : new ApplicationError(ErrorKind.NotFound, 'Veículo não encontrado');
    return map(row);
  }
  /** Chamado dentro de UnitOfWork; segue a mesma ordem de comandos da exclusão de cliente. */
  async delete(id: number) {
    const deleted = await this.rows('UPDATE vehicles SET deleted_at = now(), updated_at = now() WHERE id = $1 AND deleted_at IS NULL RETURNING id', [id]);
    if (!deleted.length) return false;
    await this.rows('UPDATE work_orders SET deleted_at = now(), updated_at = now() WHERE vehicle_id = $1 AND deleted_at IS NULL', [id]);
    return true;
  }
}
