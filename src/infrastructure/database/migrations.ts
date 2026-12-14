import { readdir } from 'node:fs/promises';
import type { SqlConnection } from './postgres-dao';

const directory = new URL('../../../migrations/', import.meta.url);
const migrationFile = /^\d{4}_[a-z0-9_]+\.sql$/;
/** Chave fixa do lock consultivo que impede execuções simultâneas entre pods e jobs. */
export const MIGRATION_LOCK_KEY = 20_260_002;

/** Arquivos SQL versionados, ordenados pelo prefixo numérico; cada script é idempotente. */
export async function migrationFiles(): Promise<string[]> {
  return (await readdir(directory)).filter(file => migrationFile.test(file)).sort((a, b) => a.localeCompare(b, 'en'));
}

export async function applyMigrations(connection: SqlConnection): Promise<string[]> {
  const files = await migrationFiles();
  for (const file of files) await connection.unsafe(await Bun.file(new URL(file, directory)).text());
  return files;
}
