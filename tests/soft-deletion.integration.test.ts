import { afterAll, describe, expect, it } from 'bun:test';
import postgres from 'postgres';
import { randomUUID } from 'node:crypto';
import { ErrorKind } from '../src/application/errors';
import { CreateWorkOrder } from '../src/application/use-cases/work-order/create-work-order';
import { DeleteCustomer } from '../src/application/use-cases/customer/delete-customer';
import { CreateVehicle } from '../src/application/use-cases/vehicle/create-vehicle';
import { DeleteVehicle } from '../src/application/use-cases/vehicle/delete-vehicle';
import { applyMigrations, migrationFiles } from '../src/infrastructure/database/migrations';
import { PgUnitOfWork, repositoryContext } from '../src/infrastructure/database/pg-unit-of-work';
import { ItemKind } from '../src/domain/work-order/work-order-item';
import { createPostgresTestEnvironment } from './support/postgres-environment';
import { registerSoftDeletionTests, seedDeletionFixture, type DeletionEnvironment } from './support/soft-deletion-contract';

const database = createPostgresTestEnvironment();
afterAll(() => database.close());

const withDeletionEnvironment = (check: (env: DeletionEnvironment, transaction: postgres.TransactionSql) => Promise<void>) =>
  database.run((env, transaction) => {
    const deletedIds = async (table: string) =>
      (await transaction.unsafe(`SELECT id FROM ${table} WHERE deleted_at IS NOT NULL ORDER BY id`)).map(row => Number(row.id));
    return check({ ...env,
      eventCount: async () => (await env.events()).length,
      deletedRecords: async () => ({ customers: await deletedIds('customers'), vehicles: await deletedIds('vehicles'), workOrders: await deletedIds('work_orders') })
    }, transaction);
  });

describe('PostgreSQL: exclusão lógica isolada por schema e rollback', () => {
  registerSoftDeletionTests('contrato de exclusão lógica PostgreSQL', check => withDeletionEnvironment(check));

  it('mantém itens, histórico, decisões e vínculo de estoque das OS excluídas', () => withDeletionEnvironment(async (env, transaction) => {
    const data = await seedDeletionFixture(env);
    const snapshot = async () => {
      const tables: Record<string, unknown> = {};
      for (const table of ['order_items', 'status_history', 'quote_decisions', 'inventory_movements']) tables[table] = [...await transaction.unsafe(`SELECT * FROM ${table} ORDER BY id`)];
      return tables;
    };
    const before = await snapshot();
    await new DeleteCustomer(env.unitOfWork).execute(data.customer.id!);
    expect(await snapshot()).toEqual(before);
    expect((await transaction`SELECT COUNT(*)::int AS count FROM customers`)[0]!.count).toBe(2);
    const [order] = await transaction`SELECT deleted_at, updated_at, status FROM work_orders WHERE id = ${data.order.id!}`;
    expect(order!.deleted_at).toBeInstanceOf(Date);
    expect(order!.updated_at).toEqual(order!.deleted_at);
    expect(order!.status).toBe('IN_PROGRESS');
  }));

  it('recusa DELETE físico de cadastros com dependentes', () => withDeletionEnvironment(async (env, transaction) => {
    const data = await seedDeletionFixture(env);
    for (const [table, id] of [['customers', data.customer.id!], ['vehicles', data.vehicle.id!], ['parts', data.part.id!], ['services', data.service.id!]] as const) {
      await expect(transaction.savepoint(savepoint => savepoint.unsafe(`DELETE FROM ${table} WHERE id = $1`, [id]))).rejects.toMatchObject({ code: '23503' });
    }
  }));
});

describe('PostgreSQL: atualização de bancos existentes', () => {
  it('migra dados anteriores à exclusão lógica e aceita reaplicar todas as migrações', () => database.run(async (_env, transaction) => {
    await transaction.unsafe('CREATE SCHEMA legado_teste; SET LOCAL search_path TO legado_teste');
    const files = await migrationFiles();
    for (const file of files.filter(name => name < '0006')) await transaction.unsafe(await Bun.file(new URL(`../migrations/${file}`, import.meta.url)).text());
    const trackingCode = 'L'.repeat(32);
    await transaction`INSERT INTO customers (name, document) VALUES ('Cliente legado', '52998224725')`;
    await transaction`INSERT INTO vehicles (customer_id, plate, brand, model, year) VALUES (1, 'ABC1D23', 'Honda', 'Civic', 2022)`;
    await transaction`INSERT INTO work_orders (tracking_code, customer_id, vehicle_id, complaint) VALUES (${trackingCode}, 1, 1, 'OS legada')`;
    expect(await applyMigrations(transaction)).toEqual(files);
    expect(await applyMigrations(transaction)).toEqual(files);
    const repositories = repositoryContext(transaction);
    expect((await repositories.customers.findByDocument('52998224725'))?.name).toBe('Cliente legado');
    expect((await repositories.workOrders.findByTrackingCode(trackingCode))?.complaint).toBe('OS legada');
    const names = (await transaction`SELECT name FROM schema_migrations ORDER BY name`).map(row => row.name);
    expect(names).toEqual(['0003_quote_version_backfill', '0004_cascade_deletions', '0006_soft_delete']);
    await expect(transaction.savepoint(savepoint => savepoint`INSERT INTO customers (name, document) VALUES ('Duplicado', '52998224725')`)).rejects.toMatchObject({ code: '23505' });
  }));
});

describe('PostgreSQL: exclusão concorrente com novos cadastros', () => {
  /** Dados confirmados em um schema próprio e duas conexões, pois o conflito só existe entre transações reais. */
  async function withConcurrentConnections(check: (first: postgres.Sql, second: postgres.Sql) => Promise<void>) {
    const schema = `concurrency_test_${randomUUID().replaceAll('-', '')}`;
    const connect = () => postgres(process.env.DATABASE_URL!, { max: 1, connect_timeout: 5, onnotice: () => {}, connection: { search_path: schema } });
    const first = connect(), second = connect();
    try {
      await first.unsafe(`CREATE SCHEMA "${schema}"`);
      await first.begin(transaction => applyMigrations(transaction));
      await check(first, second);
    } finally {
      await first.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await Promise.all([first.end(), second.end()]);
    }
  }
  const seed = (connection: postgres.Sql) => seedDeletionFixture({ repositories: repositoryContext(connection), unitOfWork: new PgUnitOfWork(connection) });
  /** Executa `blocked` enquanto `holder` mantém a transação aberta e confirma que ela esperou o lock. */
  async function overlap<T>(holder: postgres.Sql, hold: (unitOfWork: PgUnitOfWork) => Promise<unknown>, blocked: () => Promise<T>): Promise<PromiseSettledResult<T>> {
    let pending!: Promise<PromiseSettledResult<T>[]>;
    await holder.begin(async transaction => {
      await hold(new PgUnitOfWork(transaction));
      let finished = false;
      pending = Promise.allSettled([blocked()]).finally(() => { finished = true; });
      for (let waiting = 0; !waiting;) {
        if (finished) throw new Error('A operação concorrente não esperou a transação aberta');
        await Bun.sleep(10);
        waiting = Number((await transaction`SELECT COUNT(*) AS count FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`)[0]!.count);
      }
    });
    return (await pending)[0]!;
  }

  it('alcança a OS confirmada enquanto a exclusão esperava', () => withConcurrentConnections(async (first, second) => {
    const data = await seed(first);
    let openedId = 0;
    const open = async (unitOfWork: PgUnitOfWork) => {
      openedId = (await new CreateWorkOrder(unitOfWork).execute({ customerId: data.customer.id!, vehicleId: data.vehicle.id!, complaint: 'Aberta em paralelo',
        items: [{ type: ItemKind.Service, id: data.service.id!, quantity: 1 }] })).id!;
    };
    const result = await overlap(first, open, () => new DeleteCustomer(new PgUnitOfWork(second)).execute(data.customer.id!));
    expect(result).toEqual({ status: 'fulfilled', value: { deleted: true } });
    const active = await first`SELECT id FROM work_orders WHERE customer_id = ${data.customer.id!} AND deleted_at IS NULL`;
    expect([...active]).toEqual([]);
    expect((await first`SELECT deleted_at FROM work_orders WHERE id = ${openedId}`)[0]!.deleted_at).toBeInstanceOf(Date);
  }), 20_000);

  it.each(['cliente', 'veículo'] as const)('recusa a OS que esperava a exclusão do %s', target => withConcurrentConnections(async (first, second) => {
    const data = await seed(first);
    const remove = (unitOfWork: PgUnitOfWork) => target === 'cliente'
      ? new DeleteCustomer(unitOfWork).execute(data.customer.id!) : new DeleteVehicle(unitOfWork).execute(data.vehicle.id!);
    const result = await overlap(first, remove, () => new CreateWorkOrder(new PgUnitOfWork(second)).execute({ customerId: data.customer.id!, vehicleId: data.vehicle.id!,
      complaint: 'Aberta tarde demais', items: [{ type: ItemKind.Service, id: data.service.id!, quantity: 1 }] }));
    expect(result).toMatchObject({ status: 'rejected', reason: { kind: ErrorKind.Conflict } });
    expect((await first`SELECT COUNT(*)::int AS count FROM work_orders WHERE complaint = 'Aberta tarde demais'`)[0]!.count).toBe(0);
  }), 20_000);

  it('recusa o veículo que esperava a exclusão do cliente', () => withConcurrentConnections(async (first, second) => {
    const data = await seed(first), repositories = repositoryContext(second);
    const result = await overlap(first, unitOfWork => new DeleteCustomer(unitOfWork).execute(data.customer.id!),
      () => new CreateVehicle(repositories.vehicles, repositories.customers).execute({ customerId: data.customer.id!, plate: 'TAR1D23', brand: 'Fiat', model: 'Uno', year: 2010 }));
    expect(result).toMatchObject({ status: 'rejected', reason: { kind: ErrorKind.Conflict } });
    expect((await first`SELECT COUNT(*)::int AS count FROM vehicles WHERE plate = 'TAR1D23'`)[0]!.count).toBe(0);
  }), 20_000);
});
