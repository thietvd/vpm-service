import { randomUUID } from 'node:crypto';
import { migrateDatabase, MigrateError } from '../../src/cli/migrate.js';
import { sqlStateOf } from '../../src/db/client.js';
import { APP_TEMPLATE_VARIABLE, urlOfDatabase, withAdminClient } from './test-db.js';

/**
 * Global setup of Vitest. With `TEST_APP_ROLE_URL`, it runs the command `migrate` once, on a
 * database that `createTestDb` then copies. Without the variable it does nothing.
 *
 * It throws when a step fails, and Vitest then runs no test.
 */
export default async function setup(): Promise<(() => Promise<void>) | undefined> {
  const adminUrl = process.env['TEST_DATABASE_URL'];
  if (!process.env['TEST_APP_ROLE_URL']) {
    return undefined;
  }
  if (!adminUrl) {
    throw new Error('TEST_APP_ROLE_URL needs TEST_DATABASE_URL');
  }

  const name = `vpm_test_template_${randomUUID().replace(/-/g, '')}`;
  const drop = () =>
    withAdminClient(adminUrl, async (client) => {
      await client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    });

  let step = 'CREATE';
  let failure: string | null = null;
  try {
    await withAdminClient(adminUrl, async (client) => {
      await client.query(`CREATE DATABASE "${name}"`);
    });
    step = 'MIGRATE_DATABASE';
    await migrateDatabase({ url: urlOfDatabase(adminUrl, name) });
    step = 'LOCK';
    // PostgreSQL does not copy a database that somebody is connected to.
    await withAdminClient(adminUrl, async (client) => {
      await client.query(`ALTER DATABASE "${name}" WITH ALLOW_CONNECTIONS false`);
    });
  } catch (err) {
    // Only the code: the error can name the server and the account.
    failure = `${step} ${err instanceof MigrateError ? err.message : sqlStateOf(err)}`;
  }
  if (failure !== null) {
    // The step that failed is worth more than an error of the cleanup.
    await drop().catch(() => undefined);
    throw new Error(`Cannot prepare the template database: ${failure}`);
  }
  // Vitest starts the workers after this, with a copy of `process.env`.
  process.env[APP_TEMPLATE_VARIABLE] = name;
  return drop;
}
