import { ItemKind, type WorkOrderItem } from '../../../domain/work-order/work-order-item';
import { WorkOrder } from '../../../domain/work-order/work-order';
import { workOrderStatusDescription } from '../../../domain/work-order/status';
import { Customer } from '../../../domain/customer/customer';
import { Vehicle } from '../../../domain/vehicle/vehicle';
import { TaxDocument, VehiclePlate } from '../../../domain/shared/value-objects';
import type { RepositoryContext, UnitOfWork } from '../../unit-of-work';
import { resolveOrderItem, type OrderItemRequest } from '../../resolve-order-item';
import { ApplicationError, ErrorKind } from '../../errors';
import { requireFound } from '../../require-found';

export interface CustomerData { name: string; document: string; email?: string; phone?: string }
export interface VehicleData { plate: string; brand: string; model: string; year: number }

/**
 * Abre a OS a partir de cadastros existentes (IDs/CPF) ou dos dados do cliente e do veículo.
 * Cliente e veículo inexistentes são criados na mesma transação da OS.
 */
export interface CreateWorkOrderCommand {
  customerId?: number;
  customerDocument?: string;
  customer?: CustomerData;
  vehicleId?: number;
  vehicle?: VehicleData;
  complaint: string;
  items: OrderItemRequest[];
}

export class CreateWorkOrder {
  constructor(private readonly unitOfWork: UnitOfWork) {}

  async execute(input: CreateWorkOrderCommand) {
    if (!input.items.length) throw new ApplicationError(ErrorKind.Validation, 'A OS deve conter ao menos um serviço ou peça');
    return this.unitOfWork.run(async context => {
      const customer = await this.resolveCustomer(context, input);
      const vehicle = await this.resolveVehicle(context, input, customer.id!);
      const items = await this.resolveItems(context, input.items);
      const aggregate = WorkOrder.create(customer.id!, vehicle.id!, input.complaint, items);
      const order = await context.workOrders.save(aggregate);
      await context.events.append(aggregate.pendingEvents);
      return {
        id: order.id, trackingCode: order.trackingCode.value, status: order.status,
        statusDescription: workOrderStatusDescription[order.status], quote_total_cents: order.quote.cents,
        quoteVersion: order.quoteVersion.value, customerId: customer.id, vehicleId: vehicle.id
      };
    });
  }

  private async resolveCustomer(context: RepositoryContext, input: CreateWorkOrderCommand): Promise<Customer> {
    if (input.customer) return this.upsertCustomer(context, input.customer, input.customerId);
    const byDocument = input.customerDocument ? await context.customers.findByDocument(new TaxDocument(input.customerDocument).value) : undefined;
    const customerId = input.customerId ?? byDocument?.id;
    if (!customerId) throw new ApplicationError(ErrorKind.Validation, 'Informe cliente cadastrado por ID, CPF/CNPJ válido ou os dados do cliente');
    if (input.customerId && input.customerDocument && byDocument?.id !== input.customerId) throw new ApplicationError(ErrorKind.Validation, 'CPF/CNPJ não corresponde ao cliente informado');
    return requireFound(await context.customers.findById(customerId), 'Cliente');
  }

  /** Reaproveita o cliente pelo CPF/CNPJ e atualiza os contatos enviados na abertura. */
  private async upsertCustomer(context: RepositoryContext, data: CustomerData, expectedId?: number): Promise<Customer> {
    const existing = await context.customers.findByDocument(new TaxDocument(data.document).value);
    if (expectedId !== undefined && existing?.id !== expectedId) throw new ApplicationError(ErrorKind.Validation, 'CPF/CNPJ não corresponde ao cliente informado');
    if (!existing) return context.customers.save(Customer.create(data));
    let updated = existing;
    if (data.email && data.email !== existing.email) updated = updated.changeEmail(data.email);
    if (data.phone && data.phone !== existing.phone) updated = updated.changePhone(data.phone);
    return updated === existing ? existing : context.customers.save(updated);
  }

  private async resolveVehicle(context: RepositoryContext, input: CreateWorkOrderCommand, customerId: number): Promise<Vehicle> {
    const vehicle = input.vehicle
      ? await this.findOrCreateVehicle(context, input.vehicle, customerId)
      : requireFound(await context.vehicles.findById(this.requireVehicleId(input)), 'Veículo');
    if (input.vehicleId !== undefined && vehicle.id !== input.vehicleId) throw new ApplicationError(ErrorKind.Validation, 'Placa não corresponde ao veículo informado');
    if (!vehicle.belongsTo(customerId)) throw new ApplicationError(ErrorKind.Validation, 'Veículo não pertence ao cliente informado');
    return vehicle;
  }

  private requireVehicleId(input: CreateWorkOrderCommand): number {
    if (input.vehicleId === undefined) throw new ApplicationError(ErrorKind.Validation, 'Informe o ID do veículo ou os dados do veículo');
    return input.vehicleId;
  }

  private async findOrCreateVehicle(context: RepositoryContext, data: VehicleData, customerId: number): Promise<Vehicle> {
    const existing = await context.vehicles.findByPlate(new VehiclePlate(data.plate).value);
    return existing ?? context.vehicles.save(Vehicle.create({ customerId, ...data }));
  }

  /** Confere o estoque somando todas as linhas da mesma peça antes de abrir a OS. */
  private async resolveItems(context: RepositoryContext, requests: OrderItemRequest[]): Promise<WorkOrderItem[]> {
    const items: WorkOrderItem[] = [];
    for (const request of requests) items.push(await resolveOrderItem(context, request));
    const requestedParts = new Map<number, number>();
    for (const item of items.filter(item => item.kind === ItemKind.Part)) {
      requestedParts.set(item.catalogId, (requestedParts.get(item.catalogId) ?? 0) + item.quantity.value);
    }
    for (const [partId, quantity] of requestedParts) {
      (await context.parts.findById(partId))!.ensureAvailable(quantity);
    }
    return items;
  }
}
