import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import postgres from 'postgres';
import { randomUUID } from 'node:crypto';
import { WorkOrderStatus as Status } from '../src/domain/work-order/status';

/**
 * Executa os mesmos comandos do Compose e do Job do Kubernetes em processos separados.
 * Um schema próprio, definido na URL de conexão, isola os dados dos demais testes.
 */
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL must be configured to run PostgreSQL integration tests');
const schema = `startup_test_${randomUUID().replaceAll('-', '')}`;
const isolatedUrl = new URL(databaseUrl);
isolatedUrl.searchParams.set('search_path', schema);
const sql = postgres(isolatedUrl.href, { max: 1, connect_timeout: 5, onnotice: () => {} });

const admin = { email: 'admin@example.test', password: `Senha-${randomUUID()}` };
const webhookToken = `webhook-${randomUUID()}`;
const environment = {
  ...process.env, DATABASE_URL: isolatedUrl.href, HOST: '127.0.0.1', ADMIN_EMAIL: admin.email, ADMIN_PASSWORD: admin.password,
  JWT_SECRET: `${randomUUID()}${randomUUID()}`, QUOTE_WEBHOOK_TOKEN: webhookToken, SMTP_HOST: ''
};

function start(script: string, overrides: Record<string, string> = {}) {
  return Bun.spawn([process.execPath, `src/${script}`], {
    cwd: new URL('..', import.meta.url).pathname, env: { ...environment, ...overrides }, stdout: 'pipe', stderr: 'pipe'
  });
}
async function run(script: string, overrides: Record<string, string> = {}) {
  const process = start(script, overrides);
  const [exitCode, stdout, stderr] = await Promise.all([process.exited, new Response(process.stdout).text(), new Response(process.stderr).text()]);
  return { exitCode, stdout, stderr };
}
const migrate = () => run('infrastructure/database/migrate.ts');
const seed = (overrides?: Record<string, string>) => run('infrastructure/database/seed.ts', overrides);
const count = async (table: string) => Number((await sql.unsafe(`SELECT COUNT(*) AS count FROM ${table}`))[0]!.count);

beforeAll(async () => { await sql.unsafe(`CREATE SCHEMA "${schema}"`); });
afterAll(async () => {
  await sql.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  await sql.end();
});

describe('Processos de inicialização com PostgreSQL real', () => {
  it('migra um banco vazio mesmo com execuções simultâneas', async () => {
    const results = await Promise.all([migrate(), migrate(), migrate()]);
    for (const result of results) {
      expect(result).toMatchObject({ exitCode: 0, stderr: '' });
      expect(result.stdout).toContain('Migração aplicada: 0001_initial.sql');
      expect(result.stdout).toContain('0006_soft_delete.sql');
    }
    expect(await count("schema_migrations WHERE name = '0006_soft_delete'")).toBe(1);
  }, 30_000);

  it('seed recusa senha curta sem gravar e não duplica dados quando repetido', async () => {
    const refused = await seed({ ADMIN_PASSWORD: 'curta' });
    expect(refused.exitCode).not.toBe(0);
    expect(refused.stderr).toContain('ADMIN_PASSWORD');
    expect(await count('users')).toBe(0);
    for (let execution = 0; execution < 2; execution++) {
      expect(await seed()).toMatchObject({ exitCode: 0, stdout: `Seed concluído. Usuário: ${admin.email}\n` });
      expect({ users: await count('users'), customers: await count('customers'), vehicles: await count('vehicles'), services: await count('services'), parts: await count('parts') })
        .toEqual({ users: 1, customers: 1, vehicles: 1, services: 2, parts: 2 });
    }
  }, 30_000);

  it('API em processo próprio atende o fluxo da Fase 2, aceita nova implantação e encerra com SIGTERM', async () => {
    const probe = Bun.serve({ port: 0, fetch: () => new Response() });
    const port = String(probe.port);
    await probe.stop(true);
    const api = start('index.ts', { PORT: port });
    const output = new Response(api.stdout).text();
    const request = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: response.status, body: await response.json() };
    };
    let exitCode: number;
    try {
      for (let attempt = 0; !(await request('GET', '/health/live').catch(() => undefined)); attempt++) {
        if (attempt === 100 || api.exitCode !== null) throw new Error(`A API não iniciou: ${await new Response(api.stderr).text()}`);
        await Bun.sleep(100);
      }
      expect(await request('GET', '/health')).toEqual({ status: 200, body: { status: 'ok', database: 'connected' } });
      const login = await request('POST', '/api/v1/auth/login', admin);
      const asAdmin = (method: string, path: string, body?: unknown) => request(method, `/api/v1${path}`, body, { authorization: `Bearer ${login.body.token}` });
      const [service] = (await asAdmin('GET', '/services')).body;
      const open = async (document: string, plate: string) => {
        const created = await asAdmin('POST', '/work-orders', { customer: { name: 'Cliente da Fase 2', document, email: 'cliente@example.test' },
          vehicle: { plate, brand: 'Fiat', model: 'Argo', year: 2023 }, complaint: 'Revisão completa', items: [{ type: 'SERVICE', id: service.id, quantity: 1 }] });
        expect(created.status).toBe(201);
        return created.body;
      };
      const first = await open('11144477735', 'FAS2E01'), second = await open('39053344705', 'FAS2E02');
      for (const status of [Status.Diagnosis, Status.AwaitingApproval]) expect((await asAdmin('POST', `/work-orders/${second.id}/status`, { status })).status).toBe(200);
      const decision = { trackingCode: second.trackingCode, approved: true, quoteVersion: 1, source: 'teste' };
      expect((await request('POST', '/api/v1/webhooks/quote-decisions', decision)).status).toBe(401);
      expect((await request('POST', '/api/v1/webhooks/quote-decisions', decision, { 'x-webhook-token': webhookToken })).body).toMatchObject({ received: true, approved: true });
      expect((await request('GET', `/api/v1/public/work-orders/${second.trackingCode}/status`)).body).toMatchObject({ status: Status.InProgress, statusDescription: 'Em execução' });
      expect((await asAdmin('GET', '/work-orders')).body.map((order: { id: number }) => order.id)).toEqual([second.id, first.id]);

      // Excluir o cliente do seed e reexecutar migração e seed, como em uma nova implantação.
      const seeded = (await asAdmin('GET', '/customers')).body.find((customer: { document: string }) => customer.document === '52998224725');
      expect(await asAdmin('DELETE', `/customers/${seeded.id}`)).toEqual({ status: 200, body: { deleted: true } });
      expect((await asAdmin('GET', `/customers/${seeded.id}`)).status).toBe(404);
      expect(await migrate()).toMatchObject({ exitCode: 0 });
      expect(await seed()).toMatchObject({ exitCode: 0, stderr: '' });
      const copies = await sql`SELECT c.id, c.deleted_at IS NOT NULL AS deleted, v.plate, v.deleted_at IS NOT NULL AS vehicle_deleted
        FROM customers c JOIN vehicles v ON v.customer_id = c.id WHERE c.document = '52998224725' ORDER BY c.id`;
      expect([...copies]).toEqual([
        { id: seeded.id, deleted: true, plate: 'ABC1D23', vehicle_deleted: true },
        { id: expect.any(Number), deleted: false, plate: 'ABC1D23', vehicle_deleted: false }
      ]);
    } finally {
      api.kill('SIGTERM');
      exitCode = await api.exited;
    }
    expect(exitCode).toBe(0);
    const logs = await output;
    expect(logs).toContain('SIGTERM recebido');
    expect(logs).toContain('cliente@example.test');
    expect(logs).toContain('Em execução');
    expect(logs).not.toContain(admin.password);
  }, 60_000);
});
