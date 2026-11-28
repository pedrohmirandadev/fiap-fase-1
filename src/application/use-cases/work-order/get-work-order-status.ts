import type { WorkOrderRepository } from '../../../domain/work-order/work-order-repository';
import type { WorkOrder } from '../../../domain/work-order/work-order';
import { workOrderStatusDescription } from '../../../domain/work-order/status';
import { requireFound } from '../../require-found';

const present = (order: WorkOrder) => ({
  trackingCode: order.trackingCode.value,
  status: order.status,
  statusDescription: workOrderStatusDescription[order.status],
  quoteVersion: order.quoteVersion.value
});

/** Consulta leve da situação atual da OS, sem itens, valores ou dados pessoais. */
export class GetWorkOrderStatus {
  constructor(private readonly workOrders: WorkOrderRepository) {}

  async byId(id: number) {
    const order = requireFound(await this.workOrders.findById(id), 'OS');
    return { id: order.id, ...present(order) };
  }

  async byTrackingCode(trackingCode: string) {
    return present(requireFound(await this.workOrders.findByTrackingCode(trackingCode), 'OS'));
  }
}
