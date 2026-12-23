import { randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { resolveMigrationsDir } from '../../src/config/env.js';
import { createDb, type DbHandle } from '../../src/db/client.js';

interface DrizzleJournal {
  version: string;
  dialect: string;
  entries: Array<{
    idx: number;
    version: string;
    when: number;
    tag: string;
    breakpoints: boolean;
  }>;
}

export interface RawTestDb {
  handle: DbHandle;
  reopenWithMigrations(migrationsDir: string): Promise<DbHandle>;
  cleanup(): Promise<void>;
}

async function withAdminClient<T>(
  adminUrl: string,
  fn: (client: pg.Client) => Promise<T>,
): Promise<T> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

export async function createIsolatedDb(migrationsDir: string): Promise<RawTestDb> {
  const testDbUrl = process.env['TEST_DATABASE_URL'];
  if (!testDbUrl) {
    const dataDir = await mkdtemp(join(tmpdir(), 'vpm-pglite-mig-'));
    let activeHandle = await createDb({ kind: 'pglite', dataDir }, { migrationsDir });
    return {
      handle: activeHandle,
      reopenWithMigrations: async (nextMigrationsDir: string) => {
        await activeHandle.close();
        activeHandle = await createDb(
          { kind: 'pglite', dataDir },
          { migrationsDir: nextMigrationsDir },
        );
        return activeHandle;
      },
      cleanup: async () => {
        await activeHandle.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    };
  }

  const dbName = `vpm_mig_${randomUUID().replace(/-/g, '')}`;
  await withAdminClient(testDbUrl, async (client) => {
    await client.query(`CREATE DATABASE "${dbName}"`);
  });

  const targetUrl = new URL(testDbUrl);
  targetUrl.pathname = `/${dbName}`;
  let activeHandle = await createDb(
    { kind: 'pg', url: targetUrl.toString(), connectionTimeoutMillis: 3000 },
    { migrationsDir },
  );

  return {
    handle: activeHandle,
    reopenWithMigrations: async (nextMigrationsDir: string) => {
      await activeHandle.close();
      activeHandle = await createDb(
        { kind: 'pg', url: targetUrl.toString(), connectionTimeoutMillis: 3000 },
        { migrationsDir: nextMigrationsDir },
      );
      return activeHandle;
    },
    cleanup: async () => {
      await activeHandle.close();
      await withAdminClient(testDbUrl, async (client) => {
        await client.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
      });
    },
  };
}

/**
 * Copies the real migrations directory but keeps only entries up to `lastIdx`, so a test can
 * stop at an older schema before upgrading. The caller removes the returned temp directory.
 */
export async function buildMigrationsDirThrough(lastIdx: number): Promise<string> {
  const realDir = resolveMigrationsDir();
  const journalRaw = await readFile(join(realDir, 'meta', '_journal.json'), 'utf8');
  const journal = JSON.parse(journalRaw) as DrizzleJournal;
  const preEntries = journal.entries.filter((entry) => entry.idx <= lastIdx);

  const dir = await mkdtemp(join(tmpdir(), 'vpm-mig-through-'));
  await mkdir(join(dir, 'meta'), { recursive: true });
  await writeFile(
    join(dir, 'meta', '_journal.json'),
    JSON.stringify({ ...journal, entries: preEntries }, null, 2),
    'utf8',
  );
  for (const entry of preEntries) {
    await cp(join(realDir, `${entry.tag}.sql`), join(dir, `${entry.tag}.sql`));
  }
  return dir;
}
