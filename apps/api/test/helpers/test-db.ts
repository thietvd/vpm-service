import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { AppLogger } from '../../src/common/mask-pii.js';
import { createDb, type Db, type DbHandle, sqlStateOf } from '../../src/db/client.js';
import { HelperError, hidingErrors, runEveryStep } from './helper-error.js';
import { pgUrlOf } from './pg-url.js';

/** Names the database that `app-template.ts` has prepared. */
export const APP_TEMPLATE_VARIABLE = 'TEST_APP_TEMPLATE_DB';

const TEMPLATE_NAME_RE = /^vpm_test_template_[0-9a-f]{32}$/;

export function newTemplateName(): string {
  return `vpm_test_template_${randomUUID().replace(/-/g, '')}`;
}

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

/** Every error that leaves it is one of `helper-error.ts`, also an error of `fn`. */
export async function withAdminClient<T>(
  adminUrl: string,
  fn: (client: pg.Client) => Promise<T>,
): Promise<T> {
  const client = new pg.Client({ connectionString: pgUrlOf(adminUrl) });
  client.on('error', (err) => {
    adminLogger.warn(`Admin PostgreSQL client error (code=${sqlStateOf(err)})`);
  });
  const failure = await client.connect().then(
    () => null,
    (err: unknown) => sqlStateOf(err),
  );
  if (failure !== null) {
    // The error itself names the server and the account.
    throw new HelperError(`Cannot connect to the test server (code=${failure})`);
  }
  return hidingErrors(async () => {
    try {
      return await fn(client);
    } finally {
      await client.end();
    }
  });
}

/**
 * With `TEST_APP_ROLE_URL`, the database is a copy of one that got its structure and rights like a
 * real one, from the command `migrate`, and `db` and `handle` connect as the role of the
 * application. The copy holds every right but those on the database itself; `migrate` grants none.
 *
 * Every error that leaves it, or `close`, is one of `helper-error.ts`. This is the only place that
 * sees to it, for both kinds of database.
 */
export function createTestDb(): Promise<TestDb> {
  return hidingErrors(async () => {
    const testDb = await openTestDb();
    return { ...testDb, close: () => hidingErrors(() => testDb.close()) };
  });
}

async function openTestDb(): Promise<TestDb> {
  const testDbUrl = process.env['TEST_DATABASE_URL'];
  if (!testDbUrl) {
    const handle = await createDb({ kind: 'pglite' });
    const close = () => handle.close();
    try {
      await handle.migrate();
    } catch (err) {
      await runEveryStep(close).catch(() => undefined);
      throw err;
    }
    return { db: handle.db, handle, owner: handle, close };
  }

  const appRoleUrl = process.env['TEST_APP_ROLE_URL'];
  const template = process.env[APP_TEMPLATE_VARIABLE];
  if (appRoleUrl && !template) {
    throw new HelperError('TEST_APP_ROLE_URL needs the global setup of Vitest');
  }
  if (appRoleUrl && !TEMPLATE_NAME_RE.test(template!)) {
    throw new HelperError('The name of the template database is not one of app-template.ts');
  }
  const dbName = `vpm_test_${randomUUID().replace(/-/g, '')}`;
  // Both addresses are read before the first statement: a wrong one leaves nothing to clean up.
  const ownerUrl = pgUrlOf(testDbUrl, { database: dbName });
  const appUrl = appRoleUrl ? pgUrlOf(appRoleUrl, { database: dbName }) : null;
  await withAdminClient(testDbUrl, async (client) => {
    await client.query(`CREATE DATABASE "${dbName}"${appRoleUrl ? ` TEMPLATE "${template}"` : ''}`);
  });

  const dropDatabase = () =>
    withAdminClient(testDbUrl, async (client) => {
      await client.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    });
  const opened: DbHandle[] = [];
  const close = () => runEveryStep(...opened.map((handle) => () => handle.close()), dropDatabase);
  const open = async (url: string, opts?: { bossMigrate: boolean }): Promise<DbHandle> => {
    // Bounded connect wait: if the pool is exhausted, a race helper fails fast instead of
    // waiting until the Vitest timeout.
    const handle = await createDb({ kind: 'pg', url, connectionTimeoutMillis: 3000 }, opts);
    opened.push(handle);
    return handle;
  };

  try {
    const owner = await open(ownerUrl);
    if (appUrl === null) {
      await owner.migrate();
      return { db: owner.db, handle: owner, owner, close };
    }
    const handle = await open(appUrl, { bossMigrate: false });
    return { db: handle.db, handle, owner, close };
  } catch (err) {
    // The first error is worth more than one of the cleanup.
    await close().catch(() => undefined);
    throw err;
  }
}
