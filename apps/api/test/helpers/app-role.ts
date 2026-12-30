import { randomBytes } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { resolveMigrationsDir } from '../../src/config/env.js';
import { createDb, sqlStateOf, type Db, type DbHandle } from '../../src/db/client.js';
import { extractRows } from '../../src/db/pg-utils.js';
import { HelperError, runEveryStep } from './helper-error.js';
import { pgUrlOf } from './pg-url.js';
import { scramVerifier } from './scram.js';
import { withAdminClient } from './test-db.js';

export const HAS_POSTGRES = Boolean(process.env['TEST_DATABASE_URL']);

/**
 * A database like the one of a real server: its owner has no administration right, and the
 * application has a role of its own. Roles belong to the whole server while Vitest runs files side
 * by side, so every file gets its own roles and never touches `vpm_app`.
 */
export interface AppRoleDb {
  role: string;
  ownerRole: string;
  ownerUrl: string;
  appUrl: string;
  owner: DbHandle;
  /** One statement as administrator of the server, in this database. */
  admin(statement: string): Promise<void>;
  openAdmin(): Promise<DbHandle>;
  openApp(opts?: { bossMigrate?: boolean }): Promise<DbHandle>;
  openOwner(opts?: { bossMigrate?: boolean }): Promise<DbHandle>;
  cleanup(): Promise<void>;
}

/** An address can name an account in more than one way. So this asks the server who is connected. */
export async function assertConnectedAs(
  client: Pick<pg.Client, 'query'>,
  role: string,
): Promise<void> {
  const { rows } = await client.query<{ name: string }>('SELECT current_user AS name');
  if (rows[0]?.name !== role) {
    throw new HelperError('The test is connected as another account');
  }
}

export async function createAppRoleDb(): Promise<AppRoleDb> {
  const serverUrl = pgUrlOf(process.env['TEST_DATABASE_URL']!);
  const suffix = randomBytes(6).toString('hex');
  const role = `vpm_app_test_${suffix}`;
  const ownerRole = `vpm_owner_test_${suffix}`;
  const database = `vpm_app_db_${suffix}`;
  const flags = 'LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS';

  const opened: DbHandle[] = [];
  const open = async (url: string, opts?: { bossMigrate?: boolean }): Promise<DbHandle> => {
    const handle = await createDb({ kind: 'pg', url, connectionTimeoutMillis: 3000 }, opts);
    opened.push(handle);
    return handle;
  };
  // For what this call has created, and nothing else: a name that was already there is not ours to
  // drop. The last one goes first, as PostgreSQL refuses to drop a role that still owns a database.
  const drops: string[] = [];
  const cleanup = (): Promise<void> =>
    runEveryStep(...opened.splice(0).map((handle) => () => handle.close()), () =>
      withAdminClient(serverUrl, async (client) => {
        for (const statement of drops) {
          await client.query(statement);
        }
      }),
    );

  const createRole = async (client: pg.Client, name: string): Promise<string> => {
    const password = randomBytes(18).toString('hex');
    // Only what the server stores: a statement can end up in its log.
    await client.query(`CREATE ROLE "${name}" ${flags} PASSWORD '${scramVerifier(password)}'`);
    drops.unshift(`DROP ROLE IF EXISTS "${name}"`);
    return pgUrlOf(serverUrl, { user: name, password, database });
  };

  try {
    const { ownerUrl, appUrl } = await withAdminClient(serverUrl, async (client) => {
      const urls = {
        ownerUrl: await createRole(client, ownerRole),
        appUrl: await createRole(client, role),
      };
      await client.query(`CREATE DATABASE "${database}" OWNER "${ownerRole}"`);
      drops.unshift(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
      return urls;
    });
    await withAdminClient(ownerUrl, (client) => assertConnectedAs(client, ownerRole));
    await withAdminClient(appUrl, (client) => assertConnectedAs(client, role));
    const adminUrl = pgUrlOf(serverUrl, { database });
    return {
      role,
      ownerRole,
      ownerUrl,
      appUrl,
      owner: await open(ownerUrl),
      admin: (statement) =>
        withAdminClient(adminUrl, async (client) => {
          await client.query(statement);
        }),
      openAdmin: () => open(adminUrl),
      openApp: (opts) => open(appUrl, opts),
      openOwner: (opts) => open(ownerUrl, opts),
      cleanup,
    };
  } catch {
    // Neither the first error nor one of the cleanup may be printed: both can name the server.
    await cleanup().catch(() => undefined);
    throw new Error('Cannot create the roles and the database of the test');
  }
}

/** SQLSTATE of the error, `UNKNOWN` for any other error, `null` without one. Never the message. */
export async function sqlCodeOf(run: () => PromiseLike<unknown>): Promise<string | null> {
  try {
    await run();
    return null;
  } catch (err) {
    const code = sqlStateOf(err);
    return code === 'UNKNOWN' && err instanceof Error ? sqlStateOf(err.cause) : code;
  }
}

/** Every row of the query as one line, its columns joined with a space, sorted. */
export async function linesOf(db: Db, query: ReturnType<typeof sql>): Promise<string[]> {
  const rows = extractRows<Record<string, unknown>>(await db.execute(query));
  return rows.map((row) => Object.values(row).map(String).join(' ')).sort();
}

/**
 * Every access list in the database, and who owns what. Compare two of them to show that nothing
 * changed, for any role. An empty list on the database stands for the default one, and a `REVOKE`
 * writes it out, so both read the same here.
 */
export function accessListsOf(db: Db): Promise<string[]> {
  return linesOf(
    db,
    sql`
      SELECT 'database' AS kind, datname::text AS name,
             coalesce(datacl, acldefault('d', datdba))::text AS acl
        FROM pg_database WHERE datname = current_database()
      UNION ALL SELECT 'schema', nspname::text, nspacl::text FROM pg_namespace
      UNION ALL SELECT 'relation', oid::regclass::text, relacl::text FROM pg_class WHERE relkind <> 't'
      UNION ALL SELECT 'column', attrelid::regclass::text || '.' || attname, attacl::text
        FROM pg_attribute WHERE attacl IS NOT NULL
      UNION ALL SELECT 'routine', oid::regprocedure::text, proacl::text FROM pg_proc
      UNION ALL SELECT 'default', defaclnamespace::regnamespace::text, defaclacl::text FROM pg_default_acl
    `,
  );
}

/** The real migrations and these after them, one for each text. The caller removes the directory. */
export async function buildMigrationsDirWith(...texts: string[]): Promise<{
  dir: string;
  remove(): Promise<void>;
}> {
  const dir = await mkdtemp(join(tmpdir(), 'vpm-mig-extra-'));
  await cp(resolveMigrationsDir(), dir, { recursive: true });
  const journalPath = join(dir, 'meta', '_journal.json');
  const journal = JSON.parse(await readFile(journalPath, 'utf8')) as {
    entries: { idx: number; version: string; when: number; tag: string; breakpoints: boolean }[];
  };
  const last = journal.entries.at(-1)!;
  for (const [index, text] of texts.entries()) {
    const added = index + 1;
    const tag = `9999_t12_extra_${added}`;
    journal.entries.push({ ...last, idx: last.idx + added, when: last.when + added, tag });
    await writeFile(join(dir, `${tag}.sql`), text, 'utf8');
  }
  await writeFile(journalPath, JSON.stringify(journal), 'utf8');
  return { dir, remove: () => rm(dir, { recursive: true, force: true }) };
}
