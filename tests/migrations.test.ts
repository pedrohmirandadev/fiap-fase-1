import { describe, expect, it, mock } from 'bun:test';
import { readdir } from 'node:fs/promises';
import { applyMigrations, migrationFiles } from '../src/infrastructure/database/migrations';
import type { SqlConnection } from '../src/infrastructure/database/postgres-dao';

const directory = new URL('../migrations/', import.meta.url);

describe('Migrações SQL', () => {
  it('lista os arquivos na ordem do prefixo numérico', async () => {
    expect(await migrationFiles()).toEqual([
      '0001_initial.sql', '0002_workshops.sql', '0003_domain_model.sql',
      '0004_cascade_deletions.sql', '0005_work_order_listing.sql', '0006_soft_delete.sql'
    ]);
  });

  it('reconhece todo arquivo da pasta e não repete prefixos', async () => {
    const files = await migrationFiles();
    expect((await readdir(directory)).filter(file => file.endsWith('.sql')).length).toBe(files.length);
    expect(new Set(files.map(file => file.slice(0, 4))).size).toBe(files.length);
  });

  it('executa o conteúdo de cada arquivo em sequência e interrompe na primeira falha', async () => {
    const files = await migrationFiles();
    const unsafe = mock(async (_statement: string) => []);
    expect(await applyMigrations({ unsafe } as unknown as SqlConnection)).toEqual(files);
    const contents = await Promise.all(files.map(file => Bun.file(new URL(file, directory)).text()));
    expect(unsafe.mock.calls.map(([statement]) => statement)).toEqual(contents);
    const failing = mock(async (_statement: string) => { if (failing.mock.calls.length === 2) throw new Error('SQL inválido'); return []; });
    await expect(applyMigrations({ unsafe: failing } as unknown as SqlConnection)).rejects.toThrow('SQL inválido');
    expect(failing).toHaveBeenCalledTimes(2);
  });
});
