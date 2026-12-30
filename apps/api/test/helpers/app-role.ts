import { randomBytes } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { resolveMigrationsDir } from '../../src/config/env.js';
import { createDb, sqlStateOf, type Db, type DbHandle } from '../../src/db/client.js';
import { extractRows } from '../../src/db/pg-utils.js';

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
  openApp(opts?: { bossMigrate?: boolean }): Promise<DbHandle>;
  openOwner(opts?: { bossMigrate?: boolean }): Promise<DbHandle>;
  cleanup(): Promise<void>;
}

async function withAdmin<T>(database: string | null, fn: (client: pg.Client) => Promise<T>) {
  const url = new URL(process.env['TEST_DATABASE_URL']!);
  if (database !== null) {
    url.pathname = `/${database}`;
  }
  const client = new pg.Client({ connectionString: url.toString() });
  client.on('error', () => undefined);
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

export async function createAppRoleDb(): Promise<AppRoleDb> {
  const suffix = randomBytes(6).toString('hex');
  const role = `vpm_app_test_${suffix}`;
  const ownerRole = `vpm_owner_test_${suffix}`;
  const database = `vpm_app_db_${suffix}`;
  const flags = 'LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS';

  const urlFor = (user: string, password: string): string => {
    const url = new URL(process.env['TEST_DATABASE_URL']!);
    url.username = user;
    url.password = password;
    url.pathname = `/${database}`;
    return url.toString();
  };

  const opened: DbHandle[] = [];
  const open = async (url: string, opts?: { bossMigrate?: boolean }): Promise<DbHandle> => {
    const handle = await createDb({ kind: 'pg', url, connectionTimeoutMillis: 3000 }, opts);
    opened.push(handle);
    return handle;
  };
  // PostgreSQL refuses to drop a role that still has rights in a database, so the database goes first.
  const cleanup = async (): Promise<void> => {
    await Promise.all(opened.splice(0).map((handle) => handle.close()));
    await withAdmin(null, async (client) => {
      await client.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
      await client.query(`DROP ROLE IF EXISTS "${role}"`);
      await client.query(`DROP ROLE IF EXISTS "${ownerRole}"`);
    });
  };

  const appPassword = randomBytes(18).toString('hex');
  const ownerPassword = randomBytes(18).toString('hex');
  try {
    await withAdmin(null, async (client) => {
      await client.query(`CREATE ROLE "${ownerRole}" ${flags} PASSWORD '${ownerPassword}'`);
      await client.query(`CREATE ROLE "${role}" ${flags} PASSWORD '${appPassword}'`);
      await client.query(`CREATE DATABASE "${database}" OWNER "${ownerRole}"`);
    });
    const ownerUrl = urlFor(ownerRole, ownerPassword);
    const appUrl = urlFor(role, appPassword);
    return {
      role,
      ownerRole,
      ownerUrl,
      appUrl,
      owner: await open(ownerUrl),
      admin: (statement) =>
        withAdmin(database, async (client) => {
          await client.query(statement);
        }),
      openApp: (opts) => open(appUrl, opts),
      openOwner: (opts) => open(ownerUrl, opts),
      cleanup,
    };
  } catch {
    await cleanup();
    // The error of `CREATE ROLE` can carry the password.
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

/** The real migrations and one more after them. The caller removes the directory. */
export async function buildMigrationsDirWith(statement: string): Promise<{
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
  const tag = '9999_t12_extra';
  journal.entries.push({ ...last, idx: last.idx + 1, when: last.when + 1, tag });
  await writeFile(journalPath, JSON.stringify(journal), 'utf8');
  await writeFile(join(dir, `${tag}.sql`), statement, 'utf8');
  return { dir, remove: () => rm(dir, { recursive: true, force: true }) };
}
