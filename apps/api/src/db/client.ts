import { PGlite } from '@electric-sql/pglite';
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres';
import { migrate as migratePg } from 'drizzle-orm/node-postgres/migrator';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { migrate as migratePglite } from 'drizzle-orm/pglite/migrator';
import pg from 'pg';
import { defaultMigrationsDir } from '../config/env.js';
import * as schema from './schema.js';

export type DbSchema = typeof schema;
export type Db = PgDatabase<PgQueryResultHKT, DbSchema>;

export type DbConfig = { kind: 'pg'; url: string } | { kind: 'pglite'; dataDir?: string };

export interface DbHandle {
  db: Db;
  migrate(): Promise<void>;
  close(): Promise<void>;
}

export async function createDb(
  cfg: DbConfig,
  opts?: { migrationsDir?: string },
): Promise<DbHandle> {
  const migrationsFolder = opts?.migrationsDir ?? defaultMigrationsDir();

  if (cfg.kind === 'pg') {
    const pool = new pg.Pool({ connectionString: cfg.url });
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
