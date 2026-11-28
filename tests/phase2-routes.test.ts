import { describe, expect, it } from 'bun:test';
import { createHttpEnvironment } from './support/http-environment';
import { createApp } from '../src/presentation/app';
import { createUseCases } from '../src/composition';
import { createInMemoryEnvironment } from '../src/infrastructure/in-memory/context';
import { WorkOrderStatus as Status } from '../src/domain/work-order/status';
import { ItemKind } from '../src/domain/work-order/work-order-item';
import type { EmailMessage } from '../src/application/mailer';
import { TEST_JWT_SECRET } from './support/test-secrets';

const WEBHOOK_TOKEN = 'token-do-gateway-de-aprovacao';
const customer = { name: 'Marina Souza', document: '52998224725', email: 'marina@example.test' };
const vehicle = { plate: 'ABC1D23', brand: 'Honda', model: 'Civic', year: 2022 };

async function openWorkOrder(h: Awaited<ReturnType<typeof createHttpEnvironment>>) {
  const service = await h.json('POST', '/services', { name: 'Revisão', priceCents: 10000, estimatedMinutes: 60 }, 201);
  const part = await h.json('POST', '/parts', { sku: 'FILTRO-1', name: 'Filtro', priceCents: 2500, stockQuantity: 3 }, 201);
  const order = await h.json('POST', '/work-orders', { customer, vehicle, complaint: 'Barulho na suspensão',
    items: [{ type: ItemKind.Service, id: service.id, quantity: 1 }, { type: ItemKind.Part, id: part.id, quantity: 1 }] }, 201);
  return { order, part };
}

describe('APIs da fase 2', () => {
  it('abre OS com dados do cliente e veículo e consulta o status por ID e pelo código público', async () => {
    const h = await createHttpEnvironment();
    const { order } = await openWorkOrder(h);
    expect([typeof order.id, typeof order.trackingCode]).toEqual(['number', 'string']);
    expect(order).toMatchObject({ status: Status.Received, statusDescription: 'Recebida', quote_total_cents: 12500 });
    expect(await h.json('GET', `/work-orders/${order.id}/status`)).toMatchObject({ id: order.id, status: Status.Received, statusDescription: 'Recebida' });
    await h.json('POST', `/work-orders/${order.id}/status`, { status: Status.Diagnosis });
    expect(await h.json('GET', `/public/work-orders/${order.trackingCode}/status`, undefined, 200, false)).toEqual({ trackingCode: order.trackingCode, status: Status.Diagnosis, statusDescription: 'Em diagnóstico', quoteVersion: 1 });
    await h.json('GET', `/work-orders/${order.id}/status`, undefined, 401, false);
    await h.json('GET', '/work-orders/99999/status', undefined, 404);
    await h.json('GET', '/public/work-orders/inexistente/status', undefined, 404, false);
    await h.json('POST', '/work-orders', { customer: { ...customer, email: 'invalido' }, vehicle, complaint: 'Teste', items: [{ type: ItemKind.Service, id: 1, quantity: 1 }] }, 422);
    await h.json('POST', '/work-orders', { customer, vehicle: { ...vehicle, year: 1900 }, complaint: 'Teste', items: [{ type: ItemKind.Service, id: 1, quantity: 1 }] }, 422);
    await h.json('POST', '/work-orders', { customer, complaint: 'Sem veículo', items: [{ type: ItemKind.Service, id: 1, quantity: 1 }] }, 422);
  });

  it('lista apenas a fila ativa na ordem de prioridade e expõe encerradas só pelo filtro', async () => {
    const h = await createHttpEnvironment();
    const { order: first } = await openWorkOrder(h);
    const second = await h.json('POST', '/work-orders', { customer, vehicle, complaint: 'Segunda OS', items: [{ type: ItemKind.Service, id: 1, quantity: 1 }] }, 201);
    await h.json('POST', `/work-orders/${second.id}/status`, { status: Status.Diagnosis });
    expect((await h.json('GET', '/work-orders')).map((row: { id: number }) => row.id)).toEqual([second.id, first.id]);
    await h.json('POST', `/work-orders/${second.id}/status`, { status: Status.AwaitingApproval });
    await h.json('POST', `/public/work-orders/${second.trackingCode}/decision`, { approved: true, quoteVersion: 1 }, 200, false);
    await h.json('POST', `/work-orders/${second.id}/status`, { status: Status.Finished });
    expect((await h.json('GET', '/work-orders')).map((row: { id: number }) => row.id)).toEqual([first.id]);
    expect((await h.json('GET', `/work-orders?status=${Status.Finished}`)).map((row: { id: number }) => row.id)).toEqual([second.id]);
  });

  it('webhook de aprovação exige token, valida o corpo e aplica aprovação ou recusa', async () => {
    const h = await createHttpEnvironment({ quoteWebhookToken: WEBHOOK_TOKEN });
    const { order, part } = await openWorkOrder(h);
    await h.json('POST', `/work-orders/${order.id}/status`, { status: Status.Diagnosis });
    await h.json('POST', `/work-orders/${order.id}/status`, { status: Status.AwaitingApproval });
    const webhook = (body: unknown, token?: string) => h.app.handle(new Request('http://localhost/api/v1/webhooks/quote-decisions', {
      method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { 'x-webhook-token': token } : {}) }, body: JSON.stringify(body) }));
    const decision = { trackingCode: order.trackingCode, approved: false, quoteVersion: 1, reason: 'Cliente pediu revisão', source: 'whatsapp' };
    expect((await webhook(decision)).status).toBe(401);
    expect((await webhook(decision, 'token-errado-com-tamanho')).status).toBe(401);
    expect((await webhook({ ...decision, approved: 'sim' }, WEBHOOK_TOKEN)).status).toBe(422);
    const rejected = await webhook(decision, WEBHOOK_TOKEN);
    expect(rejected.status).toBe(200);
    expect(await rejected.json()).toMatchObject({ received: true, approved: false, trackingCode: order.trackingCode });
    expect(await h.json('GET', `/work-orders/${order.id}/status`)).toMatchObject({ status: Status.AwaitingApproval });
    const approved = await webhook({ ...decision, approved: true }, WEBHOOK_TOKEN);
    expect(await approved.json()).toMatchObject({ received: true, approved: true });
    expect(await h.json('GET', `/work-orders/${order.id}/status`)).toMatchObject({ status: Status.InProgress, statusDescription: 'Em execução' });
    expect((await h.json('GET', `/parts/${part.id}`)).stockQuantity).toBe(2);
    expect((await webhook({ ...decision, approved: true }, WEBHOOK_TOKEN)).status).toBe(409);
    expect((await webhook({ ...decision, trackingCode: 'inexistente' }, WEBHOOK_TOKEN)).status).toBe(404);
  });

  it('webhook responde 503 sem token configurado e a aplicação recusa token curto', async () => {
    const previous = process.env.QUOTE_WEBHOOK_TOKEN;
    delete process.env.QUOTE_WEBHOOK_TOKEN;
    try {
      const h = await createHttpEnvironment();
      const response = await h.app.handle(new Request('http://localhost/api/v1/webhooks/quote-decisions', { method: 'POST', headers: { 'content-type': 'application/json', 'x-webhook-token': WEBHOOK_TOKEN }, body: JSON.stringify({ trackingCode: 'x', approved: true, quoteVersion: 1 }) }));
      expect(response.status).toBe(503);
      const env = createInMemoryEnvironment();
      expect(() => createApp({ useCases: createUseCases(env.repositories, env.unitOfWork, env.workOrderQueries), checkDatabase: async () => {}, jwtSecret: TEST_JWT_SECRET, quoteWebhookToken: 'curto' })).toThrow('QUOTE_WEBHOOK_TOKEN');
    } finally { if (previous !== undefined) process.env.QUOTE_WEBHOOK_TOKEN = previous; }
  });

  it('liveness não depende do banco e mudanças de status notificam o cliente por e-mail', async () => {
    const sent: EmailMessage[] = [];
    const h = await createHttpEnvironment({ mailer: { send: async message => { sent.push(message); } } });
    expect(await (await h.request('GET', '/health/live')).json()).toEqual({ status: 'ok' });
    const malformed = await h.app.handle(new Request('http://localhost/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"email":' }));
    expect(malformed.status).toBe(400);
    const { order } = await openWorkOrder(h);
    await h.json('POST', `/work-orders/${order.id}/status`, { status: Status.Diagnosis });
    expect(sent.map(message => message.subject)).toEqual([`OS ${order.trackingCode.slice(0, 8)}: Recebida`, `OS ${order.trackingCode.slice(0, 8)}: Em diagnóstico`]);
    const schema = await (await h.request('GET', '/openapi/json')).json();
    for (const path of ['/api/v1/webhooks/quote-decisions', '/api/v1/work-orders/{id}/status', '/api/v1/public/work-orders/{trackingCode}/status']) expect(schema.paths).toHaveProperty([path]);
  });
});
