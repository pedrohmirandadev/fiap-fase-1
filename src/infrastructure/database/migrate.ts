import { client } from './connection';
import { applyMigrations, MIGRATION_LOCK_KEY } from './migrations';

try {
  // O lock transacional serializa réplicas ou Jobs que iniciem a migração ao mesmo tempo.
  const applied = await client.begin(async transaction => {
    await transaction`SELECT pg_advisory_xact_lock(${MIGRATION_LOCK_KEY})`;
    return applyMigrations(transaction);
  });
  console.log(`Migração aplicada: ${applied.join(', ')}`);
} finally {
  await client.end();
}
