import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { AppLogger } from '../../src/common/mask-pii.js';
import { createDb, type Db, type DbHandle, sqlStateOf } from '../../src/db/client.js';

/** Names the database that `app-template.ts` has prepared. */
export const APP_TEMPLATE_VARIABLE = 'TEST_APP_TEMPLATE_DB';

const adminLogger = new AppLogger('TestDb');

export interface TestDb {
  db: Db;
  /** For tests that connect pg-boss. `createTestDb` always sets it; `web-server.ts` does not. */
  handle?: DbHandle;
  /**
   * The connection for setup that the application may not do: triggers, structure, sequences. The
   * same as `handle`, unless `TEST_APP_ROLE_URL` is set. `createTestDb` always sets it.
   */
  owner?: DbHandle;
  close(): Promise<void>;
}

export async function withAdminClient<T>(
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

/** The same database through `url`, which names a role of the server. */
export function urlOfDatabase(url: string, dbName: string): string {
  const target = new URL(url);
  target.pathname = `/${dbName}`;
  return target.toString();
}

/**
 * With `TEST_APP_ROLE_URL`, the database is a copy of one that got its structure and rights like a
 * real one, from the command `migrate`, and `db` and `handle` connect as the role of the
 * application. The copy holds every right but those on the database itself; `migrate` grants none.
 */
export async function createTestDb(): Promise<TestDb> {
  const testDbUrl = process.env['TEST_DATABASE_URL'];
  if (!testDbUrl) {
    const handle = await createDb({ kind: 'pglite' });
    await handle.migrate();
    return {
      db: handle.db,
      handle,
      owner: handle,
      close: () => handle.close(),
    };
  }

  const appRoleUrl = process.env['TEST_APP_ROLE_URL'];
  const template = process.env[APP_TEMPLATE_VARIABLE];
  if (appRoleUrl && !template) {
    throw new Error('TEST_APP_ROLE_URL needs the global setup of Vitest');
  }
  const dbName = `vpm_test_${randomUUID().replace(/-/g, '')}`;
  await withAdminClient(testDbUrl, async (client) => {
    await client.query(`CREATE DATABASE "${dbName}"${appRoleUrl ? ` TEMPLATE "${template}"` : ''}`);
  });

  const dropDatabase = () =>
    withAdminClient(testDbUrl, async (client) => {
      await client.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    });
  const opened: DbHandle[] = [];
  const close = async (): Promise<void> => {
    await Promise.all(opened.map((handle) => handle.close()));
    await dropDatabase();
  };
  const open = async (url: string, opts?: { bossMigrate: boolean }): Promise<DbHandle> => {
    // Bounded connect wait: if the pool is exhausted, a race helper fails fast instead of
    // waiting until the Vitest timeout.
    const handle = await createDb({ kind: 'pg', url, connectionTimeoutMillis: 3000 }, opts);
    opened.push(handle);
    return handle;
  };

  const ownerUrl = urlOfDatabase(testDbUrl, dbName);
  try {
    const owner = await open(ownerUrl);
    if (!appRoleUrl) {
      await owner.migrate();
      return { db: owner.db, handle: owner, owner, close };
    }
    const handle = await open(urlOfDatabase(appRoleUrl, dbName), { bossMigrate: false });
    return { db: handle.db, handle, owner, close };
  } catch (err) {
    await close();
    throw err;
  }
}
