import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { AppLogger } from '../../src/common/mask-pii.js';
import { createDb, type Db, type DbHandle, sqlStateOf } from '../../src/db/client.js';

const adminLogger = new AppLogger('TestDb');

export interface TestDb {
  db: Db;
  /** For tests that connect pg-boss. `createTestDb` always sets it; `web-server.ts` does not. */
  handle?: DbHandle;
  close(): Promise<void>;
}

async function withAdminClient<T>(
  adminUrl: string,
  fn: (client: pg.Client) => Promise<T>,
): Promise<T> {
  const client = new pg.Client({ connectionString: adminUrl });
  client.on('error', (err) => {
    adminLogger.warn(`Admin PostgreSQL client error (code=${sqlStateOf(err)})`);
  });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

export async function createTestDb(): Promise<TestDb> {
  const testDbUrl = process.env['TEST_DATABASE_URL'];
  if (!testDbUrl) {
    const handle = await createDb({ kind: 'pglite' });
    await handle.migrate();
    return {
      db: handle.db,
      handle,
      close: () => handle.close(),
    };
  }

  const dbName = `vpm_test_${randomUUID().replace(/-/g, '')}`;
  await withAdminClient(testDbUrl, async (client) => {
    await client.query(`CREATE DATABASE "${dbName}"`);
  });

  const targetUrl = new URL(testDbUrl);
  targetUrl.pathname = `/${dbName}`;

  // Bounded connect wait: if the pool is exhausted, a race helper fails fast instead of
  // waiting until the Vitest timeout.
  const handle = await createDb({
    kind: 'pg',
    url: targetUrl.toString(),
    connectionTimeoutMillis: 3000,
  });
  try {
    await handle.migrate();
  } catch (err) {
    await handle.close();
    await withAdminClient(testDbUrl, async (client) => {
      await client.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    });
    throw err;
  }

  return {
    db: handle.db,
    handle,
    close: async () => {
      await handle.close();
      await withAdminClient(testDbUrl, async (client) => {
        await client.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
      });
    },
  };
}
