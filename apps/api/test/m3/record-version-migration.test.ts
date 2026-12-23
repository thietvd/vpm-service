import { rm } from 'node:fs/promises';
import { sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { resolveMigrationsDir } from '../../src/config/env.js';
import type { Db } from '../../src/db/client.js';
import { extractRows, getPgError } from '../../src/db/pg-utils.js';
import {
  buildMigrationsDirThrough,
  createIsolatedDb,
  type RawTestDb,
} from '../helpers/migration-db.js';

async function pgErrorCodeOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return 'no error';
  } catch (err) {
    return getPgError(err)?.code ?? 'unknown';
  }
}

/** Inserts one self-made machine with raw SQL, so it does not depend on the current schema. */
async function insertOneMachine(db: Db): Promise<void> {
  const at = new Date('2026-12-01T03:00:00.000Z');
  const code = await pgErrorCodeOf(async () => {
    await db.execute(sql`
      INSERT INTO "customer" ("name", "register_address", "created_at", "updated_at")
      VALUES ('Migration Bank', '1 Test Street', ${at}, ${at})
    `);
    await db.execute(sql`
      INSERT INTO "station" ("name", "type", "created_at", "updated_at")
      VALUES ('Migration Station', 'OPT', ${at}, ${at})
    `);
    await db.execute(sql`
      INSERT INTO "equipment" (
        "serial_no", "equipment_type", "model", "customer_id", "station_id",
        "bios_password_enc", "list_price", "sales_price", "settlement_price", "cost_price",
        "created_at", "updated_at"
      )
      SELECT 'SN-MIG-0015', 'I60XL', 'Migration Model', c.id, s.id,
        '\\x010203'::bytea, 1000.5, 900, 800, 700, ${at}, ${at}
      FROM "customer" c CROSS JOIN "station" s
      WHERE s.name = 'Migration Station'
    `);
  });
  expect(code, 'insert the machine').toBe('no error');
}

/** Every column except `version`, serialized by PostgreSQL. Compare only as booleans. */
async function snapshotWithoutVersion(db: Db): Promise<string[]> {
  const rows = extractRows<{ data: string }>(
    await db.execute(sql`SELECT (to_jsonb(t) - 'version')::text AS data FROM "equipment" t`),
  );
  return rows.map((r) => r.data);
}

describe('Migration 0015: equipment version (#166)', { timeout: 60_000 }, () => {
  const tempDirs: string[] = [];
  const dbs: RawTestDb[] = [];

  afterEach(async () => {
    while (dbs.length > 0) {
      await dbs.pop()!.cleanup();
    }
    while (tempDirs.length > 0) {
      await rm(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('13V-12: upgrades an existing machine to version 1 and leaves other columns untouched', async () => {
    const preDir = await buildMigrationsDirThrough(14);
    tempDirs.push(preDir);
    const isolated = await createIsolatedDb(preDir);
    dbs.push(isolated);
    expect(await pgErrorCodeOf(() => isolated.handle.migrate())).toBe('no error');
    await insertOneMachine(isolated.handle.db);
    const before = await snapshotWithoutVersion(isolated.handle.db);
    expect(before.length).toBe(1);

    const upgraded = await isolated.reopenWithMigrations(resolveMigrationsDir());
    expect(await pgErrorCodeOf(() => upgraded.migrate())).toBe('no error');
    const versions = extractRows<{ version: number }>(
      await upgraded.db.execute(sql`SELECT version FROM "equipment"`),
    );
    expect(versions).toEqual([{ version: 1 }]);
    const after = await snapshotWithoutVersion(upgraded.db);
    expectSafe(
      after.length === 1 && after[0] === before[0],
      'The migration must not change other equipment columns',
    );
  });

  it('13V-12: a fresh database has NOT NULL DEFAULT 1 and CHECK >= 1', async () => {
    const isolated = await createIsolatedDb(resolveMigrationsDir());
    dbs.push(isolated);
    expect(await pgErrorCodeOf(() => isolated.handle.migrate())).toBe('no error');
    const db = isolated.handle.db;

    const columns = extractRows<Record<string, unknown>>(
      await db.execute(sql`
        SELECT data_type, is_nullable, column_default
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'equipment' AND column_name = 'version'
      `),
    );
    expect(columns).toEqual([{ data_type: 'integer', is_nullable: 'NO', column_default: '1' }]);

    await insertOneMachine(db);
    for (const [value, code] of [
      [sql`0`, '23514'],
      [sql`NULL`, '23502'],
      [sql`2`, 'no error'],
    ] as const) {
      expect(
        await pgErrorCodeOf(() => db.execute(sql`UPDATE "equipment" SET version = ${value}`)),
      ).toBe(code);
    }
  });
});
