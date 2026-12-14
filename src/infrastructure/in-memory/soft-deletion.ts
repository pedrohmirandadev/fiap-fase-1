import type { MemoryState } from './state';

/** Move o registro para os excluídos: ele some das leituras, mas continua guardado. */
function markDeleted<T>(active: Map<number, T>, deleted: Map<number, T>, id: number): boolean {
  const record = active.get(id);
  if (record === undefined) return false;
  deleted.set(id, record);
  return active.delete(id);
}

export function softDeleteVehicle(state: MemoryState, id: number): boolean {
  for (const [orderId, record] of state.workOrders) {
    if (record.order.vehicleId === id) markDeleted(state.workOrders, state.deleted.workOrders, orderId);
  }
  return markDeleted(state.vehicles, state.deleted.vehicles, id);
}

/** Uma OS sempre usa um veículo do próprio cliente; excluir os veículos alcança todas as OS. */
export function softDeleteCustomer(state: MemoryState, id: number): boolean {
  for (const [vehicleId, vehicle] of state.vehicles) {
    if (vehicle.customerId === id) softDeleteVehicle(state, vehicleId);
  }
  return markDeleted(state.customers, state.deleted.customers, id);
}
