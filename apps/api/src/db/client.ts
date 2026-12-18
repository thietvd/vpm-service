import { PGlite } from '@electric-sql/pglite';
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres';
import { migrate as migratePg } from 'drizzle-orm/node-postgres/migrator';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { migrate as migratePglite } from 'drizzle-orm/pglite/migrator';
import pg from 'pg';
import { AppLogger } from '../common/mask-pii.js';
import { resolveMigrationsDir } from '../config/env.js';
import * as schema from './schema.js';

export type DbSchema = typeof schema;
export type Db = PgDatabase<PgQueryResultHKT, DbSchema>;

export type DbConfig =
  | {
      kind: 'pg';
      url: string;
      /** Max wait (ms) to open a new pool connection. Omitted: pg default (0, no timeout). */
      connectionTimeoutMillis?: number;
    }
  | { kind: 'pglite'; dataDir?: string };

const poolLogger = new AppLogger('Db');

/** SQLSTATE of a PostgreSQL server error; anything else (Node socket codes like EPIPE) is UNKNOWN. */
export function sqlStateOf(err: unknown): string {
  if (!(err instanceof pg.DatabaseError)) {
    return 'UNKNOWN';
  }
  const code = err.code;
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : 'UNKNOWN';
}

export interface DbHandle {
  db: Db;
  migrate(): Promise<void>;
  close(): Promise<void>;
}

export async function createDb(
  cfg: DbConfig,
  opts?: { migrationsDir?: string },
): Promise<DbHandle> {
  const migrationsFolder = resolveMigrationsDir(opts?.migrationsDir);

  if (cfg.kind === 'pg') {
    const pool = new pg.Pool({
      connectionString: cfg.url,
      ...(cfg.connectionTimeoutMillis !== undefined
        ? { connectionTimeoutMillis: cfg.connectionTimeoutMillis }
        : {}),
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
    return {
      db: db as unknown as Db,
      migrate: () => migratePg(db, { migrationsFolder }),
      close: () => pool.end(),
    };
  }

  const client = cfg.dataDir ? new PGlite(cfg.dataDir) : new PGlite();
  await client.waitReady;
  const db = drizzlePglite(client, { schema });
  return {
    db: db as unknown as Db,
    migrate: () => migratePglite(db, { migrationsFolder }),
    close: () => client.close(),
  };
}
