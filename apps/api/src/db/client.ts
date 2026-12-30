import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres';
import { migrate as migratePg } from 'drizzle-orm/node-postgres/migrator';
import {
  PgDialect,
  type PgDatabase,
  type PgQueryResultHKT,
  type PgSession,
} from 'drizzle-orm/pg-core';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { readMigrationFiles, type MigrationMeta } from 'drizzle-orm/migrator';
import { migrate as migratePglite } from 'drizzle-orm/pglite/migrator';
import pg from 'pg';
import { fromPglite, type ConstructorOptions } from 'pg-boss';
import { parse } from 'pg-connection-string';
import { AppLogger } from '../common/mask-pii.js';
import { resolveMigrationsDir } from '../config/env.js';
import { extractRows, getPgError } from './pg-utils.js';
import * as schema from './schema.js';

export type DbSchema = typeof schema;
export type Db = PgDatabase<PgQueryResultHKT, DbSchema>;

export type DbConfig =
  | {
      kind: 'pg';
      url: string;
      /** Max wait (ms) to open a new pool connection. Omitted: pg default (0, no timeout). */
      connectionTimeoutMillis?: number;
      /** Max connections in the pool. Omitted: pg default (10). */
      max?: number;
    }
  | { kind: 'pglite'; dataDir?: string };

const poolLogger = new AppLogger('Db');
const PG_MISSING_SCHEMA_OR_TABLE = new Set(['3F000', '42P01']);
const PG_SQLSTATE_RE = /^[0-9A-Z]{5}$/;

/**
 * SQLSTATE of a PostgreSQL server error (including plain error objects spread by pg-boss);
 * anything else (Node socket codes like EPIPE) is UNKNOWN.
 */
export function sqlStateOf(err: unknown): string {
  if (err instanceof pg.DatabaseError) {
    const code = err.code;
    return typeof code === 'string' && PG_SQLSTATE_RE.test(code) ? code : 'UNKNOWN';
  }
  if (err !== null && typeof err === 'object') {
    const rec = err as { severity?: unknown; code?: unknown };
    if (
      typeof rec.severity === 'string' &&
      rec.severity.length > 0 &&
      typeof rec.code === 'string' &&
      PG_SQLSTATE_RE.test(rec.code)
    ) {
      return rec.code;
    }
  }
  return 'UNKNOWN';
}

function stripApplicationNameFromUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (!parsed.searchParams.has('application_name')) {
      return rawUrl;
    }
    parsed.searchParams.delete('application_name');
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

/**
 * What the job sender takes from the URL: every parameter that `pg` reads there, except the ones the
 * sender sets itself (its name and limits) and `options`, which can hold any setting
 * (`-c statement_timeout=…`). The rest must not reach pg-boss, where `schema` or `max` has a meaning.
 */
const SENDER_URL_PARAMS = [
  'user',
  'password',
  'host',
  'port',
  'database',
  'ssl',
  'sslnegotiation',
  'client_encoding',
  'replication',
  'fallback_application_name',
  'lock_timeout',
  'idle_in_transaction_session_timeout',
] as const;

/**
 * `pg` lets a parameter of `connectionString` win over the options, so the sender passes the parts
 * instead. They come from the parser of `pg` itself: any other reading of the URL would differ.
 */
function senderConnection(url: string): ConstructorOptions {
  const parsed = parse(url);
  return Object.fromEntries(
    SENDER_URL_PARAMS.filter((name) => parsed[name] !== undefined).map((name) => [
      name,
      parsed[name],
    ]),
  );
}

export interface DbHandle {
  db: Db;
  migrate(): Promise<void>;
  close(): Promise<void>;
  pendingMigrations(): Promise<number>;
  bossOptions(): ConstructorOptions;
  /** For a process that only sends jobs. */
  bossSenderOptions(): ConstructorOptions;
}

/** The worker alone creates and upgrades the `pgboss` schema and does its upkeep. */
const SEND_ONLY_OPTIONS = {
  migrate: false,
  createSchema: false,
  supervise: false,
  schedule: false,
} as const;

/**
 * One query that hangs must end well before `JobSenderService` gives up on a shutdown. The server
 * limit ends the wait of the backend; the client limits cover a server that no longer answers.
 * pg-boss passes them on to `pg.Pool`, but its own types only have `connectionTimeoutMillis`.
 */
const SENDER_LIMITS = {
  connectionTimeoutMillis: 1_500,
  statement_timeout: 1_000,
  query_timeout: 1_500,
} as const satisfies pg.PoolConfig;

const PGLITE_SENDER_QUERY_TIMEOUT_MS = 5_000;

type BossDb = ReturnType<typeof fromPglite>;

/**
 * `query_timeout` for PGlite. It has one connection, so a query that pg-boss makes on its own while
 * the caller is in a transaction would wait for that transaction, and the transaction for the query.
 */
function withQueryTimeout(db: BossDb): BossDb {
  return {
    ...db,
    executeSql: async (text, values) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timedOut = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error('SENDER_QUERY_TIMEOUT')),
          PGLITE_SENDER_QUERY_TIMEOUT_MS,
        );
      });
      try {
        // `race` also handles the query that ends late, so its error is never an unhandled rejection.
        return await Promise.race([db.executeSql(text, values), timedOut]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

export async function countPendingMigrations(
  db: { execute(query: Parameters<Db['execute']>[0]): PromiseLike<unknown> },
  migrationsFolder: string,
): Promise<number> {
  const journalRaw = await readFile(join(migrationsFolder, 'meta', '_journal.json'), 'utf8');
  const journal = JSON.parse(journalRaw) as { entries?: unknown };
  if (!Array.isArray(journal.entries)) {
    throw new Error('Invalid Drizzle migration journal');
  }
  const totalMigrations = journal.entries.length;

  let appliedMigrations: number;
  try {
    const result = await db.execute(
      sql`SELECT COUNT(*)::int AS count FROM drizzle.__drizzle_migrations`,
    );
    const rows = extractRows<{ count?: unknown }>(result);
    const rawCount = rows[0]?.count;
    const parsed = typeof rawCount === 'number' ? rawCount : Number(rawCount ?? 0);
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
      throw new Error('Invalid migration count');
    }
    appliedMigrations = parsed;
  } catch (err) {
    const code = getPgError(err)?.code;
    if (code !== undefined && PG_MISSING_SCHEMA_OR_TABLE.has(code)) {
      appliedMigrations = 0;
    } else {
      throw err;
    }
  }

  return Math.max(0, totalMigrations - appliedMigrations);
}

/**
 * PostgreSQL refuses every statement that starts or ends a transaction inside `EXECUTE`. So wrapped
 * like this, no migration can end the transaction around it, however its text is written. The hash
 * stays the one of the file: the history must read the same as after a plain run.
 */
function withoutTransactionControl(migrations: MigrationMeta[]): MigrationMeta[] {
  const wrap = (text: string) =>
    `DO ${pg.escapeLiteral(`BEGIN EXECUTE ${pg.escapeLiteral(text)}; END`)}`;
  return migrations.map((migration) => ({ ...migration, sql: migration.sql.map(wrap) }));
}

/**
 * What `createDb` gives, on the one connection of the caller. The caller opens and closes it.
 *
 * Here `migrate` is one transaction from its first statement to its last. `begin` runs first in it:
 * before the history of the migrations is read, and before the first migration.
 */
export function dbOfClient(
  client: pg.Client,
  begin: () => Promise<void>,
  migrationsDir?: string,
): Pick<DbHandle, 'db' | 'migrate' | 'pendingMigrations'> {
  const migrationsFolder = resolveMigrationsDir(migrationsDir);
  const db = drizzlePg(client, { schema });
  const typedDb = db as unknown as Db;
  return {
    db: typedDb,
    migrate: () =>
      typedDb.transaction(async (tx) => {
        await begin();
        // Drizzle wants a session of its own, and `transaction` of a real one sends `begin` and
        // `commit`. That `commit` would end this transaction. The one of `tx` makes a savepoint.
        const session: Pick<PgSession, 'execute' | 'all' | 'transaction'> = {
          execute: <T>(query: SQL) => tx.execute(query) as Promise<T>,
          all: async (query) => extractRows(await tx.execute(query)) as never,
          transaction: (run) =>
            run({
              execute: async (query: SQL) => {
                const result = await tx.execute(query);
                await client.query('COMMIT');
                await client.query('BEGIN');
                return result;
              },
            } as never),
        };
        await new PgDialect().migrate(
          withoutTransactionControl(readMigrationFiles({ migrationsFolder })),
          session as PgSession,
          { migrationsFolder },
        );
      }),
    pendingMigrations: () => countPendingMigrations(typedDb, migrationsFolder),
  };
}

export async function createDb(
  cfg: DbConfig,
  opts?: {
    migrationsDir?: string;
    /** `false`: pg-boss only checks the version of its schema. Default `true`. */
    bossMigrate?: boolean;
  },
): Promise<DbHandle> {
  const migrationsFolder = resolveMigrationsDir(opts?.migrationsDir);
  const bossMigration = opts?.bossMigrate === false ? { migrate: false } : {};

  if (cfg.kind === 'pg') {
    const pool = new pg.Pool({
      connectionString: cfg.url,
      ...(cfg.connectionTimeoutMillis !== undefined
        ? { connectionTimeoutMillis: cfg.connectionTimeoutMillis }
        : {}),
      ...(cfg.max !== undefined ? { max: cfg.max } : {}),
    });
    // An idle client can error while connected (backend restart, admin termination 57P01,
    // network partition). pg terminates and removes that client; without a listener the
    // pool's 'error' event is an uncaught exception that crashes the process. Log only the
    // SQLSTATE code: the driver message may carry connection details.
    pool.on('error', (err) => {
      poolLogger.warn(`Idle PostgreSQL client error (code=${sqlStateOf(err)}); client discarded`);
    });
    // pg-pool detaches its idle listener during checkout. Drizzle uses pool.connect()
    // for transactions, so pool.query()'s temporary listener does not cover them.
    const onClientError = (err: Error) => {
      poolLogger.warn(`Checked-out PostgreSQL client error (code=${sqlStateOf(err)})`);
    };
    pool.on('acquire', (client) => {
      client.on('error', onClientError);
    });
    pool.on('release', (_err, client) => {
      client.off('error', onClientError);
    });
    const db = drizzlePg(pool, { schema });
    const typedDb = db as unknown as Db;
    return {
      db: typedDb,
      migrate: () => migratePg(db, { migrationsFolder }),
      close: () => pool.end(),
      pendingMigrations: () => countPendingMigrations(typedDb, migrationsFolder),
      bossOptions: (): ConstructorOptions => ({
        connectionString: stripApplicationNameFromUrl(cfg.url),
        max: 3,
        application_name: 'vpm-worker-jobs',
        ...bossMigration,
      }),
      bossSenderOptions: (): ConstructorOptions => ({
        ...senderConnection(cfg.url),
        max: 2,
        application_name: 'vpm-api-jobs',
        ...SENDER_LIMITS,
        ...SEND_ONLY_OPTIONS,
      }),
    };
  }

  const client = cfg.dataDir ? new PGlite(cfg.dataDir) : new PGlite();
  await client.waitReady;
  const db = drizzlePglite(client, { schema });
  const typedDb = db as unknown as Db;
  return {
    db: typedDb,
    migrate: () => migratePglite(db, { migrationsFolder }),
    close: () => client.close(),
    pendingMigrations: () => countPendingMigrations(typedDb, migrationsFolder),
    bossOptions: (): ConstructorOptions => ({
      backend: 'pglite',
      db: fromPglite(client),
      ...bossMigration,
    }),
    bossSenderOptions: (): ConstructorOptions => ({
      backend: 'pglite',
      db: withQueryTimeout(fromPglite(client)),
      ...SEND_ONLY_OPTIONS,
    }),
  };
}
