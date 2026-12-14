import { AggregateType, DomainEventName, type DomainEvent } from '../../../domain/shared/domain-event';
import { WorkOrderStatus } from '../../../domain/work-order/status';
import type { DomainEventHandler } from '../../domain-event-dispatcher';
import type { Mailer } from '../../mailer';
import type { RepositoryContext } from '../../unit-of-work';
import { buildWorkOrderStatusEmail } from '../../work-order-status-email';

/** Eventos que representam entrada da OS em uma nova situação visível ao cliente. */
const statusByEvent: Partial<Record<DomainEventName, WorkOrderStatus>> = {
  [DomainEventName.WorkOrderReceived]: WorkOrderStatus.Received,
  [DomainEventName.DiagnosisStarted]: WorkOrderStatus.Diagnosis,
  [DomainEventName.QuoteSubmitted]: WorkOrderStatus.AwaitingApproval,
  [DomainEventName.ExecutionStarted]: WorkOrderStatus.InProgress,
  [DomainEventName.ExecutionResumed]: WorkOrderStatus.InProgress,
  [DomainEventName.RepairFinished]: WorkOrderStatus.Finished,
  [DomainEventName.VehicleDelivered]: WorkOrderStatus.Delivered
};

export type NotificationRepositories = Pick<RepositoryContext, 'workOrders' | 'customers' | 'vehicles'>;

/** Envia e-mail ao cliente a cada mudança de status confirmada da OS. */
export class NotifyCustomerOnStatusChange implements DomainEventHandler {
  constructor(private readonly repositories: NotificationRepositories, private readonly mailer: Mailer,
    private readonly publicApiUrl: string) {}

  async handle(events: readonly DomainEvent[]): Promise<void> {
    for (const event of events) {
      const status = statusByEvent[event.name];
      if (event.aggregateType === AggregateType.WorkOrder && status) await this.notify(event.aggregateId, status);
    }
  }

  private async notify(trackingCode: string, status: WorkOrderStatus): Promise<void> {
    const order = await this.repositories.workOrders.findByTrackingCode(trackingCode);
    if (!order) return;
    const customer = await this.repositories.customers.findById(order.customerId);
    if (!customer?.email) return;
    const vehicle = await this.repositories.vehicles.findById(order.vehicleId);
    await this.mailer.send(buildWorkOrderStatusEmail({
      to: customer.email, customerName: customer.name, trackingCode, status,
      vehicle: vehicle ? `${vehicle.brand} ${vehicle.model} (${vehicle.plate.value})` : 'informado na abertura',
      quoteTotalCents: order.quote.cents, quoteVersion: order.quoteVersion.value, publicApiUrl: this.publicApiUrl
    }));
  }
}
