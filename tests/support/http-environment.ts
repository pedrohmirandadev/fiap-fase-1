import { expect } from 'bun:test';
import { createApp } from '../../src/presentation/app';
import { createUseCases } from '../../src/composition';
import { createInMemoryEnvironment } from '../../src/infrastructure/in-memory/context';
import { createEntityFactories, FIXTURE_ADMIN_PASSWORD } from '../factories';
import { TEST_JWT_SECRET } from './test-secrets';
import type { Mailer } from '../../src/application/mailer';
import { EventDispatchingUnitOfWork } from '../../src/application/domain-event-dispatcher';
import { NotifyCustomerOnStatusChange } from '../../src/application/use-cases/work-order/notify-customer-on-status-change';

export interface HttpEnvironmentOptions {
  /** Ativa o webhook de decisão de orçamento com este token. */
  quoteWebhookToken?: string;
  /** Quando informado, notificações de status são entregues a este mailer após cada commit. */
  mailer?: Mailer;
}

export async function createHttpEnvironment(options: HttpEnvironmentOptions = {}) {
  const env = createInMemoryEnvironment();
  const factories = createEntityFactories();
  const admin = factories.adminUser();
  env.store.addAdminUser(admin);
  const unitOfWork = options.mailer
    ? new EventDispatchingUnitOfWork(env.unitOfWork, [new NotifyCustomerOnStatusChange(env.repositories, options.mailer, 'http://api.test')])
    : env.unitOfWork;
  const app = createApp({ useCases: createUseCases(env.repositories, unitOfWork, env.workOrderQueries),
    checkDatabase: async () => {}, jwtSecret: TEST_JWT_SECRET, corsOrigin: 'http://client.test',
    ...(options.quoteWebhookToken ? { quoteWebhookToken: options.quoteWebhookToken } : {}) });
  async function request(method: string, path: string, body?: unknown, token?: string) {
    return app.handle(new Request(`http://localhost${path}`, { method,
      headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body) }));
  }
  const login = await request('POST', '/api/v1/auth/login', { email: admin.email, password: FIXTURE_ADMIN_PASSWORD });
  expect(login.status).toBe(200);
  const { token } = await login.json();
  async function json(method: string, path: string, body?: unknown, status = 200, authenticated = true) {
    const response = await request(method, `/api/v1${path}`, body, authenticated ? token : undefined);
    const result = await response.json();
    expect({ status: response.status, error: result.error }).toEqual({ status, error: status < 400 ? undefined : expect.any(String) });
    return result;
  }
  return { ...env, app, factories, request, json, token, admin };
}
