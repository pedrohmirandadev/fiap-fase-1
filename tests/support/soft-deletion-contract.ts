import { describe, expect, it } from 'bun:test';
import { ApplicationError, ErrorKind } from '../../src/application/errors';
import type { RepositoryContext, UnitOfWork } from '../../src/application/unit-of-work';
import type { WorkOrderQueries } from '../../src/application/work-order-queries';
import { DeleteCustomer } from '../../src/application/use-cases/customer/delete-customer';
import { GetCustomer } from '../../src/application/use-cases/customer/get-customer';
import { ListCustomers } from '../../src/application/use-cases/customer/list-customers';
import { DeleteVehicle } from '../../src/application/use-cases/vehicle/delete-vehicle';
import { GetVehicle } from '../../src/application/use-cases/vehicle/get-vehicle';
import { ListVehicles } from '../../src/application/use-cases/vehicle/list-vehicles';
import { DeactivatePart } from '../../src/application/use-cases/part/deactivate-part';
import { GetPart } from '../../src/application/use-cases/part/get-part';
import { ListParts } from '../../src/application/use-cases/part/list-parts';
import { ListPartMovements } from '../../src/application/use-cases/part/list-part-movements';
import { DeactivateService } from '../../src/application/use-cases/service/deactivate-service';
import { GetService } from '../../src/application/use-cases/service/get-service';
import { ListServices } from '../../src/application/use-cases/service/list-services';
import { AdjustStock } from '../../src/application/use-cases/part/adjust-stock';
import { CreateWorkOrder } from '../../src/application/use-cases/work-order/create-work-order';
import { ChangeWorkOrderStatus } from '../../src/application/use-cases/work-order/change-work-order-status';
import { DecideQuote } from '../../src/application/use-cases/work-order/decide-quote';
import { GetWorkOrderHistory } from '../../src/application/use-cases/work-order/get-work-order-history';
import { ListWorkOrders } from '../../src/application/use-cases/work-order/list-work-orders';
import { GetAverageExecutionTime } from '../../src/application/use-cases/work-order/get-average-execution-time';
import { Customer } from '../../src/domain/customer/customer';
import { Vehicle } from '../../src/domain/vehicle/vehicle';
import { Service } from '../../src/domain/service/service';
import { Part } from '../../src/domain/part/part';
import { ItemKind, WorkOrderItem } from '../../src/domain/work-order/work-order-item';
import { WorkOrder } from '../../src/domain/work-order/work-order';
import { WorkOrderStatus } from '../../src/domain/work-order/status';

export interface DeletedRecords { customers: number[]; vehicles: number[]; workOrders: number[] }

export interface DeletionEnvironment {
  repositories: RepositoryContext;
  unitOfWork: UnitOfWork;
  workOrderQueries: WorkOrderQueries;
  eventCount(): Promise<number>;
  /** IDs ainda gravados e marcados como excluídos, em ordem crescente. */
  deletedRecords(): Promise<DeletedRecords>;
}

const NOTHING_DELETED: DeletedRecords = { customers: [], vehicles: [], workOrders: [] };

export async function seedDeletionFixture(env: Pick<DeletionEnvironment, 'repositories' | 'unitOfWork'>) {
  const { repositories: repos, unitOfWork } = env;
  const customer = await repos.customers.save(Customer.create({ name: 'Cliente da exclusão', document: '52998224725' }));
  const otherCustomer = await repos.customers.save(Customer.create({ name: 'Outro cliente', document: '11144477735' }));
  const vehicle = await repos.vehicles.save(Vehicle.create({ customerId: customer.id!, plate: 'ABC1D23', brand: 'Honda', model: 'Civic', year: 2022 }));
  const siblingVehicle = await repos.vehicles.save(Vehicle.create({ customerId: customer.id!, plate: 'DEF4G56', brand: 'Ford', model: 'Ka', year: 2020 }));
  const otherVehicle = await repos.vehicles.save(Vehicle.create({ customerId: otherCustomer.id!, plate: 'GHI7J89', brand: 'Fiat', model: 'Uno', year: 2019 }));
  const service = await repos.services.save(Service.create({ name: 'Revisão', priceCents: 10000, estimatedMinutes: 60 }));
  const part = await repos.parts.save(Part.create({ sku: 'EXCLUSAO-1', name: 'Filtro', priceCents: 2000, stockQuantity: 20 }));
  await new AdjustStock(unitOfWork).execute(part.id!, 2, 'Entrada independente de OS');

  const create = new CreateWorkOrder(unitOfWork);
  const status = new ChangeWorkOrderStatus(unitOfWork);
  const decide = new DecideQuote(unitOfWork);
  async function openOrder(ownerId: number, vehicleId: number, approve = true) {
    const order = await create.execute({ customerId: ownerId, vehicleId, complaint: 'Revisão preventiva', items: [
      { type: ItemKind.Service, id: service.id!, quantity: 1 },
      { type: ItemKind.Part, id: part.id!, quantity: 1 }
    ] });
    await status.execute(order.id!, WorkOrderStatus.Diagnosis);
    await status.execute(order.id!, WorkOrderStatus.AwaitingApproval);
    if (approve) await decide.execute(order.trackingCode, true, 1, 'Aceito');
    return order;
  }
  const order = await openOrder(customer.id!, vehicle.id!);
  const pendingOrder = await openOrder(customer.id!, vehicle.id!, false);
  const siblingOrder = await openOrder(customer.id!, siblingVehicle.id!);
  const otherOrder = await openOrder(otherCustomer.id!, otherVehicle.id!);
  return { customer, otherCustomer, vehicle, siblingVehicle, otherVehicle, service, part,
    order, pendingOrder, siblingOrder, otherOrder };
}

type WithEnvironment = (check: (env: DeletionEnvironment) => Promise<void>) => Promise<void>;

/** Mesmo contrato de exclusão lógica executado contra os dois adaptadores. */
export function registerSoftDeletionTests(label: string, withEnvironment: WithEnvironment): void {
  describe(label, () => {
    it('oculta cliente, seus veículos e suas OS sem apagar os registros', () => withEnvironment(async env => {
      const data = await seedDeletionFixture(env);
      const events = await env.eventCount();
      const movementsBefore = await env.repositories.parts.movements(data.part.id!);
      expect(await env.deletedRecords()).toEqual(NOTHING_DELETED);
      expect(await new DeleteCustomer(env.unitOfWork).execute(data.customer.id!)).toEqual({ deleted: true });
      expect(await env.deletedRecords()).toEqual({ customers: [data.customer.id!], vehicles: [data.vehicle.id!, data.siblingVehicle.id!],
        workOrders: [data.order.id!, data.pendingOrder.id!, data.siblingOrder.id!] });
      expect(await env.repositories.customers.findById(data.customer.id!)).toBeUndefined();
      expect(await env.repositories.customers.findByDocument(data.customer.document.value)).toBeUndefined();
      for (const vehicle of [data.vehicle, data.siblingVehicle]) {
        expect(await env.repositories.vehicles.findById(vehicle.id!)).toBeUndefined();
        expect(await env.repositories.vehicles.findByPlate(vehicle.plate.value)).toBeUndefined();
      }
      for (const order of [data.order, data.pendingOrder, data.siblingOrder]) {
        expect(await env.repositories.workOrders.findById(order.id!)).toBeUndefined();
        expect(await env.repositories.workOrders.findByTrackingCode(order.trackingCode)).toBeUndefined();
        expect(await env.workOrderQueries.detail(order.id!)).toBeUndefined();
        expect(await env.workOrderQueries.publicView(order.trackingCode)).toBeUndefined();
        expect(await env.workOrderQueries.history(order.id!)).toEqual([]);
      }
      expect(await env.repositories.customers.findById(data.otherCustomer.id!)).toEqual(data.otherCustomer);
      expect(await env.repositories.vehicles.findById(data.otherVehicle.id!)).toEqual(data.otherVehicle);
      expect(await env.repositories.workOrders.findById(data.otherOrder.id!)).toBeDefined();
      expect(await env.repositories.services.findById(data.service.id!)).toEqual(data.service);
      expect((await env.repositories.parts.findById(data.part.id!))?.stockQuantity).toBe(19);
      expect(await env.repositories.parts.movements(data.part.id!)).toEqual(movementsBefore);
      expect(movementsBefore.filter(movement => movement.workOrderId === data.order.id)).toHaveLength(1);
      expect(await env.eventCount()).toBe(events);
    }));

    it('oculta veículo e suas OS, preservando cliente e os demais veículos e ordens', () => withEnvironment(async env => {
      const data = await seedDeletionFixture(env);
      const movementsBefore = await env.repositories.parts.movements(data.part.id!);
      expect(await new DeleteVehicle(env.unitOfWork).execute(data.vehicle.id!)).toEqual({ deleted: true });
      expect(await env.deletedRecords()).toEqual({ customers: [], vehicles: [data.vehicle.id!], workOrders: [data.order.id!, data.pendingOrder.id!] });
      expect(await env.repositories.vehicles.findById(data.vehicle.id!)).toBeUndefined();
      expect(await env.repositories.workOrders.findById(data.order.id!)).toBeUndefined();
      expect(await env.repositories.workOrders.findById(data.pendingOrder.id!)).toBeUndefined();
      expect(await env.repositories.customers.findById(data.customer.id!)).toEqual(data.customer);
      expect(await env.repositories.vehicles.findById(data.siblingVehicle.id!)).toEqual(data.siblingVehicle);
      expect(await env.repositories.workOrders.findById(data.siblingOrder.id!)).toBeDefined();
      expect(await env.repositories.workOrders.findById(data.otherOrder.id!)).toBeDefined();
      expect((await env.repositories.parts.findById(data.part.id!))?.stockQuantity).toBe(19);
      expect(await env.repositories.parts.movements(data.part.id!)).toEqual(movementsBefore);
    }));

    it('retorna not_found para exclusão inexistente ou repetida', () => withEnvironment(async env => {
      const data = await seedDeletionFixture(env);
      const customerDelete = new DeleteCustomer(env.unitOfWork);
      const vehicleDelete = new DeleteVehicle(env.unitOfWork);
      await expect(customerDelete.execute(999999)).rejects.toMatchObject({ kind: ErrorKind.NotFound });
      await expect(vehicleDelete.execute(999999)).rejects.toMatchObject({ kind: ErrorKind.NotFound });
      await vehicleDelete.execute(data.vehicle.id!);
      await expect(vehicleDelete.execute(data.vehicle.id!)).rejects.toMatchObject({ kind: ErrorKind.NotFound });
      await customerDelete.execute(data.customer.id!);
      await expect(customerDelete.execute(data.customer.id!)).rejects.toMatchObject({ kind: ErrorKind.NotFound });
      expect(await env.repositories.workOrders.findById(data.otherOrder.id!)).toBeDefined();
    }));

    it('reverte a exclusão completa quando a transação falha', () => withEnvironment(async env => {
      const data = await seedDeletionFixture(env);
      const before = await env.repositories.workOrders.findById(data.order.id!);
      const movements = await env.repositories.parts.movements(data.part.id!);
      const events = await env.eventCount();
      await expect(env.unitOfWork.run(async context => {
        await context.customers.delete(data.customer.id!);
        throw new ApplicationError(ErrorKind.Conflict, 'Falha simulada após a exclusão');
      })).rejects.toThrow('Falha simulada');
      expect(await env.deletedRecords()).toEqual(NOTHING_DELETED);
      expect(await env.repositories.customers.findById(data.customer.id!)).toEqual(data.customer);
      expect(await env.repositories.vehicles.findById(data.vehicle.id!)).toEqual(data.vehicle);
      expect(await env.repositories.vehicles.findById(data.siblingVehicle.id!)).toEqual(data.siblingVehicle);
      expect(await env.repositories.workOrders.findById(data.order.id!)).toEqual(before);
      expect(await env.repositories.workOrders.findById(data.pendingOrder.id!)).toBeDefined();
      expect(await env.repositories.workOrders.findById(data.siblingOrder.id!)).toBeDefined();
      expect(await env.repositories.parts.movements(data.part.id!)).toEqual(movements);
      expect(await env.eventCount()).toBe(events);
    }));

    it('exclui cliente sem veículos nem OS', () => withEnvironment(async env => {
      const customer = await env.repositories.customers.save(Customer.create({ name: 'Cliente sem veículo', document: '52998224725' }));
      expect(await new DeleteCustomer(env.unitOfWork).execute(customer.id!)).toEqual({ deleted: true });
      expect(await env.deletedRecords()).toEqual({ customers: [customer.id!], vehicles: [], workOrders: [] });
    }));

    it('permite recadastrar CPF e placa excluídos com nova identidade e sem herdar o histórico', () => withEnvironment(async env => {
      const data = await seedDeletionFixture(env);
      await new DeleteCustomer(env.unitOfWork).execute(data.customer.id!);
      const reopened = await new CreateWorkOrder(env.unitOfWork).execute({
        customer: { name: 'Cliente de volta', document: data.customer.document.value },
        vehicle: { plate: data.vehicle.plate.value, brand: 'Honda', model: 'Civic', year: 2022 },
        complaint: 'Nova revisão', items: [{ type: ItemKind.Service, id: data.service.id!, quantity: 1 }]
      });
      expect(reopened.customerId).not.toBe(data.customer.id);
      expect(reopened.vehicleId).not.toBe(data.vehicle.id);
      expect((await env.workOrderQueries.list()).map(row => row.id)).toEqual([data.otherOrder.id, reopened.id]);
      const duplicate = Customer.create({ name: 'Duplicado', document: data.customer.document.value });
      await expect(env.unitOfWork.run(context => context.customers.save(duplicate))).rejects.toThrow();
      await new DeleteCustomer(env.unitOfWork).execute(reopened.customerId!);
      expect((await env.deletedRecords()).customers).toEqual([data.customer.id!, reopened.customerId!]);
    }));

    it('recusa gravar em registros excluídos ou vincular novos registros a eles', () => withEnvironment(async env => {
      const data = await seedDeletionFixture(env);
      const order = (await env.repositories.workOrders.findById(data.pendingOrder.id!))!;
      await new DeleteCustomer(env.unitOfWork).execute(data.customer.id!);
      const save = (operation: (context: RepositoryContext) => Promise<unknown>) => env.unitOfWork.run(operation);
      await expect(save(context => context.customers.save(data.customer.rename('Alterado')))).rejects.toMatchObject({ kind: ErrorKind.NotFound });
      await expect(save(context => context.vehicles.save(data.vehicle.changeYear(2023)))).rejects.toMatchObject({ kind: ErrorKind.NotFound });
      await expect(save(context => context.workOrders.save(order.approveQuote(order.quoteVersion)))).rejects.toMatchObject({ kind: ErrorKind.NotFound });
      await expect(save(context => context.vehicles.save(Vehicle.create({ customerId: data.customer.id!, plate: 'JKL1M23', brand: 'Fiat', model: 'Uno', year: 2010 })))).rejects.toMatchObject({ kind: ErrorKind.Conflict });
      const orphan = (customerId: number, vehicleId: number) => WorkOrder.create(customerId, vehicleId, 'OS para cadastro excluído', [...order.items].map(item =>
        new WorkOrderItem(undefined, item.kind, item.catalogId, item.description, item.quantity, item.unitPrice)));
      await expect(save(context => context.workOrders.save(orphan(data.customer.id!, data.vehicle.id!)))).rejects.toMatchObject({ kind: ErrorKind.Conflict });
      await new DeleteVehicle(env.unitOfWork).execute(data.otherVehicle.id!);
      await expect(save(context => context.workOrders.save(orphan(data.otherCustomer.id!, data.otherVehicle.id!)))).rejects.toMatchObject({ kind: ErrorKind.Conflict });
      await expect(new ChangeWorkOrderStatus(env.unitOfWork).execute(data.order.id!, WorkOrderStatus.Finished)).rejects.toMatchObject({ kind: ErrorKind.NotFound });
      await expect(new DecideQuote(env.unitOfWork).execute(data.pendingOrder.trackingCode, true, 1)).rejects.toMatchObject({ kind: ErrorKind.NotFound });
    }));

    it('desativa catálogo compartilhado sem apagar itens de OS nem movimentos', () => withEnvironment(async env => {
      const data = await seedDeletionFixture(env);
      const before = await env.repositories.workOrders.findById(data.order.id!);
      const movements = await env.repositories.parts.movements(data.part.id!);
      await new DeactivateService(env.repositories.services).execute(data.service.id!);
      await new DeactivatePart(env.repositories.parts).execute(data.part.id!);
      expect((await env.repositories.services.findById(data.service.id!))?.active).toBe(false);
      expect((await env.repositories.parts.findById(data.part.id!))?.active).toBe(false);
      expect(await env.repositories.workOrders.findById(data.order.id!)).toEqual(before);
      expect(await env.repositories.parts.movements(data.part.id!)).toEqual(movements);
    }));

    it('reflete a exclusão nas listagens, detalhes, histórico e métricas', () => withEnvironment(async env => {
      const data = await seedDeletionFixture(env);
      const { repositories: repos, workOrderQueries } = env;
      const customer = new GetCustomer(repos.customers);
      const vehicle = new GetVehicle(repos.vehicles);
      const history = new GetWorkOrderHistory(repos.workOrders, workOrderQueries);
      const orders = new ListWorkOrders(workOrderQueries);
      const metrics = new GetAverageExecutionTime(workOrderQueries);
      expect((await customer.execute(data.customer.id!)).id).toBe(data.customer.id);
      expect((await vehicle.execute(data.vehicle.id!)).id).toBe(data.vehicle.id);
      expect((await history.execute(data.order.id!)).length).toBeGreaterThan(0);
      expect(await orders.execute(WorkOrderStatus.InProgress)).toHaveLength(3);
      await new ChangeWorkOrderStatus(env.unitOfWork).execute(data.order.id!, WorkOrderStatus.Finished);
      expect((await metrics.execute()).completed_orders).toBe(1);

      await new DeleteCustomer(env.unitOfWork).execute(data.customer.id!);
      await expect(customer.execute(data.customer.id!)).rejects.toMatchObject({ kind: ErrorKind.NotFound });
      await expect(vehicle.execute(data.vehicle.id!)).rejects.toMatchObject({ kind: ErrorKind.NotFound });
      await expect(history.execute(data.order.id!)).rejects.toMatchObject({ kind: ErrorKind.NotFound });
      expect((await new ListCustomers(repos.customers).execute()).map(record => record.id)).toEqual([data.otherCustomer.id]);
      expect((await new ListVehicles(repos.vehicles).execute()).map(record => record.id)).toEqual([data.otherVehicle.id]);
      expect((await orders.execute()).map(record => record.id)).toEqual([data.otherOrder.id]);
      expect((await metrics.execute()).completed_orders).toBe(0);
      expect((await new GetService(repos.services).execute(data.service.id!)).id).toBe(data.service.id);
      expect((await new GetPart(repos.parts).execute(data.part.id!)).stockQuantity).toBe(19);
      expect(await new ListServices(repos.services).execute()).toHaveLength(1);
      expect(await new ListParts(repos.parts).execute()).toHaveLength(1);
      expect(await new ListPartMovements(repos.parts).execute(data.part.id!)).toHaveLength(4);
    }));
  });
}
