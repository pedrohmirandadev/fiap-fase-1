import { describe, expect, it } from 'bun:test';
import { createUseCases } from '../src/composition';
import { createInMemoryEnvironment } from '../src/infrastructure/in-memory/context';
import { ItemKind } from '../src/domain/work-order/work-order-item';
import { WorkOrderStatus as Status } from '../src/domain/work-order/status';
import { Service } from '../src/domain/service/service';
import { Part } from '../src/domain/part/part';
import type { CreateWorkOrderCommand } from '../src/application/use-cases/work-order/create-work-order';

const MARINA = { name: 'Marina Souza', document: '529.982.247-25', email: 'marina@example.test', phone: '+5511999990000' };
const CIVIC = { plate: 'ABC-1D23', brand: 'Honda', model: 'Civic', year: 2022 };

async function setup() {
  const env = createInMemoryEnvironment();
  const cases = createUseCases(env.repositories, env.unitOfWork, env.workOrderQueries);
  const service = await env.repositories.services.save(Service.create({ name: 'Troca de óleo', priceCents: 18000, estimatedMinutes: 45 }));
  const part = await env.repositories.parts.save(Part.create({ sku: 'OLEO-5W30', name: 'Óleo 5W30', priceCents: 5500, stockQuantity: 10 }));
  const items = [{ type: ItemKind.Service, id: service.id!, quantity: 1 }, { type: ItemKind.Part, id: part.id!, quantity: 4 }];
  const open = (command: Partial<CreateWorkOrderCommand>) => cases.workOrders.create.execute({ complaint: 'Troca de óleo e revisão', items, ...command });
  return { ...env, cases, service, part, items, open };
}

describe('Abertura de OS com dados do cliente, veículo, serviços e peças', () => {
  it('cadastra cliente e veículo novos na mesma transação e retorna a identificação da OS', async () => {
    const e = await setup();
    const order = await e.open({ customer: MARINA, vehicle: CIVIC });
    expect(order).toMatchObject({ id: expect.any(Number), trackingCode: expect.stringMatching(/^[\w-]{32}$/), status: Status.Received,
      statusDescription: 'Recebida', quote_total_cents: 18000 + 4 * 5500, quoteVersion: 1 });
    const customer = await e.repositories.customers.findByDocument('52998224725');
    const vehicle = await e.repositories.vehicles.findByPlate('ABC1D23');
    expect(customer).toMatchObject({ id: order.customerId, email: MARINA.email });
    expect(vehicle).toMatchObject({ id: order.vehicleId, customerId: order.customerId, model: 'Civic' });
  });

  it('reaproveita cliente pelo CPF e veículo pela placa, atualizando os contatos enviados', async () => {
    const e = await setup();
    const first = await e.open({ customer: MARINA, vehicle: CIVIC });
    const second = await e.open({ customer: { ...MARINA, email: 'marina.nova@example.test', phone: '+5511888880000' }, vehicle: CIVIC });
    expect(second).toMatchObject({ customerId: first.customerId, vehicleId: first.vehicleId });
    expect(second.id).not.toBe(first.id);
    expect(await e.repositories.customers.findById(first.customerId!)).toMatchObject({ email: 'marina.nova@example.test', phone: '+5511888880000' });
    expect(await e.repositories.customers.findAll(10, 0)).toHaveLength(1);
    expect(await e.repositories.vehicles.findAll()).toHaveLength(1);
    const unchanged = await e.open({ customer: { name: MARINA.name, document: MARINA.document }, customerId: first.customerId, vehicleId: first.vehicleId, vehicle: CIVIC });
    expect(unchanged.customerId).toBe(first.customerId);
  });

  it('mantém a abertura por cadastros existentes (ID ou CPF + ID do veículo)', async () => {
    const e = await setup();
    const first = await e.open({ customer: MARINA, vehicle: CIVIC });
    expect(await e.open({ customerId: first.customerId, vehicleId: first.vehicleId })).toMatchObject({ customerId: first.customerId });
    expect(await e.open({ customerDocument: MARINA.document, vehicleId: first.vehicleId })).toMatchObject({ vehicleId: first.vehicleId });
  });

  it('rejeita combinações inconsistentes sem gravar nada', async () => {
    const e = await setup();
    const first = await e.open({ customer: MARINA, vehicle: CIVIC });
    const otherCustomer = { name: 'João Lima', document: '111.444.777-35', email: 'joao@example.test' };
    const failures: Array<[Partial<CreateWorkOrderCommand>, string]> = [
      [{ customer: otherCustomer, vehicle: CIVIC }, 'Veículo não pertence ao cliente informado'],
      [{ customer: MARINA, vehicle: { ...CIVIC, plate: 'XYZ8J77' }, vehicleId: first.vehicleId }, 'Placa não corresponde ao veículo informado'],
      [{ customer: otherCustomer, customerId: first.customerId, vehicle: CIVIC }, 'CPF/CNPJ não corresponde ao cliente informado'],
      [{ customer: MARINA }, 'Informe o ID do veículo ou os dados do veículo'],
      [{ vehicle: CIVIC }, 'Informe cliente cadastrado por ID, CPF/CNPJ válido ou os dados do cliente']
    ];
    for (const [command, message] of failures) await expect(e.open(command)).rejects.toMatchObject({ kind: 'validation', message });
    await expect(e.open({ customer: { ...MARINA, document: '11111111111' }, vehicle: CIVIC })).rejects.toThrow('CPF/CNPJ inválido');
    await expect(e.open({ customer: otherCustomer, vehicle: { ...CIVIC, plate: 'INVALIDA' } })).rejects.toThrow('Placa inválida');
    await expect(e.open({ customer: otherCustomer, vehicle: { ...CIVIC, plate: 'BRA2E19' }, items: [] })).rejects.toMatchObject({ kind: 'validation' });
    await expect(e.open({ customer: otherCustomer, vehicle: { ...CIVIC, plate: 'BRA2E19' }, items: [{ type: ItemKind.Part, id: e.part.id!, quantity: 11 }] })).rejects.toMatchObject({ kind: 'conflict' });
    expect(await e.repositories.customers.findByDocument('11144477735')).toBeUndefined();
    expect(await e.repositories.vehicles.findByPlate('BRA2E19')).toBeUndefined();
  });
});

describe('Consulta de status e listagem priorizada', () => {
  it('informa a situação atual por ID e por código público', async () => {
    const e = await setup();
    const order = await e.open({ customer: MARINA, vehicle: CIVIC });
    expect(await e.cases.workOrders.status.byId(order.id!)).toEqual({ id: order.id, trackingCode: order.trackingCode, status: Status.Received, statusDescription: 'Recebida', quoteVersion: 1 });
    await e.cases.workOrders.changeStatus.execute(order.id!, Status.Diagnosis);
    expect(await e.cases.workOrders.status.byTrackingCode(order.trackingCode)).toEqual({ trackingCode: order.trackingCode, status: Status.Diagnosis, statusDescription: 'Em diagnóstico', quoteVersion: 1 });
    await expect(e.cases.workOrders.status.byId(999)).rejects.toMatchObject({ kind: 'not_found' });
    await expect(e.cases.workOrders.status.byTrackingCode('inexistente')).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('lista Em execução > Aguardando aprovação > Diagnóstico > Recebida e oculta finalizadas e entregues', async () => {
    const e = await setup();
    const opened = [];
    for (let index = 0; index < 6; index++) opened.push(await e.open({ customer: MARINA, vehicle: CIVIC, items: [e.items[0]!] }));
    const [received, diagnosis, awaiting, running, finished, delivered] = opened as Array<(typeof opened)[number]>;
    const advance = async (order: typeof received, steps: Status[]) => {
      for (const status of steps) {
        if (status === Status.InProgress) await e.cases.workOrders.decide.execute(order!.trackingCode, true, 1);
        else await e.cases.workOrders.changeStatus.execute(order!.id!, status);
      }
    };
    const toRunning = [Status.Diagnosis, Status.AwaitingApproval, Status.InProgress];
    await advance(diagnosis, [Status.Diagnosis]);
    await advance(awaiting, [Status.Diagnosis, Status.AwaitingApproval]);
    await advance(running, toRunning);
    await advance(finished, [...toRunning, Status.Finished]);
    await advance(delivered, [...toRunning, Status.Finished, Status.Delivered]);
    const queue = await e.cases.workOrders.list.execute();
    expect(queue.map(row => row.id)).toEqual([running!.id, awaiting!.id, diagnosis!.id, received!.id]);
    expect(await e.cases.workOrders.list.execute(Status.Finished)).toHaveLength(1);
    expect((await e.cases.workOrders.status.byId(delivered!.id!)).status).toBe(Status.Delivered);
  });
});
