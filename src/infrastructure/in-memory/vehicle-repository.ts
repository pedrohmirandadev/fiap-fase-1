import { ApplicationError, ErrorKind } from '../../application/errors';
import { Vehicle } from '../../domain/vehicle/vehicle';
import type { VehicleRepository } from '../../domain/vehicle/vehicle-repository';
import { nextId, type StateSession } from './state';
import { softDeleteVehicle } from './soft-deletion';

export class InMemoryVehicleRepository implements VehicleRepository {
  constructor(private readonly session: StateSession) {}
  async findById(id: number) { return this.session.state.vehicles.get(id); }
  async findByPlate(plate: string) { return [...this.session.state.vehicles.values()].find(vehicle => vehicle.plate.value === plate); }
  async findAll() { return [...this.session.state.vehicles.values()].sort((a, b) => a.id! - b.id!); }
  async save(vehicle: Vehicle) {
    const state = this.session.state;
    if (vehicle.id !== undefined && state.deleted.vehicles.has(vehicle.id)) throw new ApplicationError(ErrorKind.NotFound, 'Veículo não encontrado');
    if (!state.customers.has(vehicle.customerId)) throw new ApplicationError(ErrorKind.Conflict, 'Cliente não encontrado');
    if ([...state.vehicles.values()].some(existing => existing.id !== vehicle.id && existing.plate.value === vehicle.plate.value)) {
      throw new ApplicationError(ErrorKind.Conflict, 'Veículo com esta placa já existe');
    }
    const saved = new Vehicle(vehicle.id ?? nextId(state, 'vehicle'), vehicle.customerId, vehicle.plate, vehicle.brand, vehicle.model, vehicle.year);
    state.vehicles.set(saved.id!, saved);
    return saved;
  }
  async delete(id: number) {
    return softDeleteVehicle(this.session.state, id);
  }
}
