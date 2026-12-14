import { Elysia, t } from 'elysia';
import type { UseCases } from '../../composition';
import { WorkOrderStatus } from '../../domain/work-order/status';
import { ItemKind } from '../../domain/work-order/work-order-item';
import { idParams, paginationQueryFields, positiveInteger } from '../request-schemas';

export const itemSchema = t.Object({ type: t.Enum(ItemKind), id: positiveInteger, quantity: positiveInteger });

const customerDataSchema = t.Object({
  name: t.String({ minLength: 2, maxLength: 180 }), document: t.String({ minLength: 11, maxLength: 18 }),
  email: t.Optional(t.String({ format: 'email', maxLength: 255 })), phone: t.Optional(t.String({ maxLength: 30 }))
});
const vehicleDataSchema = t.Object({
  plate: t.String({ minLength: 7, maxLength: 8 }), brand: t.String({ minLength: 1, maxLength: 80 }),
  model: t.String({ minLength: 1, maxLength: 100 }), year: t.Integer({ minimum: 1950, maximum: 2100 })
});
const createWorkOrderSchema = t.Object({
  customerId: t.Optional(positiveInteger), customerDocument: t.Optional(t.String({ maxLength: 18 })), customer: t.Optional(customerDataSchema),
  vehicleId: t.Optional(positiveInteger), vehicle: t.Optional(vehicleDataSchema),
  complaint: t.String({ minLength: 3, maxLength: 2000 }), items: t.Array(itemSchema, { minItems: 1, maxItems: 50 })
});

export const createPublicWorkOrderRoutes = (useCases: UseCases) => new Elysia()
  .get('/public/work-orders/:trackingCode', ({ params }) => useCases.workOrders.track.execute(params.trackingCode), {
    detail: { summary: 'Acompanha OS com código público não previsível' }
  })
  .get('/public/work-orders/:trackingCode/status', ({ params }) => useCases.workOrders.status.byTrackingCode(params.trackingCode), {
    detail: { summary: 'Consulta pública da situação atual da OS' }
  })
  .post('/public/work-orders/:trackingCode/decision', ({ params, body }) => useCases.workOrders.decide.execute(params.trackingCode, body.approved, body.quoteVersion, body.reason), {
    body: t.Object({ approved: t.Boolean(), quoteVersion: positiveInteger, reason: t.Optional(t.String({ maxLength: 500 })) }),
    detail: { summary: 'Registra decisão do cliente sobre orçamento' }
  });

export const createWorkOrderRoutes = (useCases: UseCases) => new Elysia()
  .post('/work-orders', async ({ body, set }) => { set.status = 201; return useCases.workOrders.create.execute(body); }, {
    body: createWorkOrderSchema,
    detail: { summary: 'Abre OS com dados do cliente, veículo, serviços e peças; retorna ID e código de acompanhamento' }
  })
  .get('/work-orders', ({ query }) => useCases.workOrders.list.execute(query.status, query.limit, query.offset), {
    query: t.Object({ status: t.Optional(t.Enum(WorkOrderStatus)), ...paginationQueryFields }),
    detail: { summary: 'Lista a fila ativa: Em execução > Aguardando aprovação > Diagnóstico > Recebida, mais antigas primeiro; finalizadas e entregues só com filtro de status' }
  })
  .get('/work-orders/:id/status', ({ params }) => useCases.workOrders.status.byId(params.id), {
    params: idParams,
    detail: { summary: 'Consulta a situação atual da OS' }
  })
  .post('/work-orders/:id/items', ({ params, body }) => useCases.workOrders.addItem.execute({ workOrderId: params.id, item: body }), {
    params: idParams,
    body: itemSchema, detail: { summary: 'Propõe reparo adicional e exige nova aprovação do orçamento' }
  })
  .get('/work-orders/:id', ({ params }) => useCases.workOrders.get.execute(params.id), {
    params: idParams
  })
  .post('/work-orders/:id/status', ({ params, body }) => useCases.workOrders.changeStatus.execute(params.id, body.status, body.note), {
    params: idParams,
    body: t.Object({ status: t.Enum(WorkOrderStatus), note: t.Optional(t.String()) }),
    detail: { summary: 'Aplica uma transição válida e registra histórico' }
  })
  .get('/work-orders/:id/history', ({ params }) => useCases.workOrders.history.execute(params.id), {
    params: idParams
  })
  .get('/metrics/average-execution-time', () => useCases.workOrders.average.execute());
