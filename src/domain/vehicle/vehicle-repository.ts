import type { Vehicle } from './vehicle';
export interface VehicleRepository {
  findById(id: number): Promise<Vehicle | undefined>;
  findByPlate(plate: string): Promise<Vehicle | undefined>;
  findAll(): Promise<Vehicle[]>;
  save(vehicle: Vehicle): Promise<Vehicle>;
  /** Exclusão lógica do veículo e de suas OS: deixam de ser lidos, mas continuam gravados. */
  delete(id: number): Promise<boolean>;
}
