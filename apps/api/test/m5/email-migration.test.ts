import { rm } from 'node:fs/promises';
import { sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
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

/** Self-made rows with raw SQL, so they do not depend on the current schema. */
async function insertOldData(db: Db): Promise<void> {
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
        "serial_no", "equipment_type", "customer_id", "station_id", "created_at", "updated_at"
      )
      SELECT 'SN-MIG-0016', 'I60XL', c.id, s.id, ${at}, ${at}
      FROM "customer" c CROSS JOIN "station" s
      WHERE s.name = 'Migration Station'
    `);
    await db.execute(sql`
      INSERT INTO "audit_log" ("entity", "entity_id", "field", "new_value", "at", "source")
      VALUES ('customer', '1', 'name', 'Migration Bank', ${at}, 'SYSTEM')
    `);
  });
  expect(code, 'insert the old data').toBe('no error');
}

async function publicTables(db: Db): Promise<string[]> {
  const rows = extractRows<{ name: string }>(
    await db.execute(sql`
      SELECT table_name AS name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
      ORDER BY table_name
    `),
  );
  return rows.map((r) => r.name);
}

/** Every row of every table, serialized by PostgreSQL. Compare only as booleans. */
async function dumpTables(db: Db, tables: readonly string[]): Promise<Map<string, string>> {
  const dump = new Map<string, string>();
  for (const table of tables) {
    const rows = extractRows<{ data: string }>(
      await db.execute(
        sql`SELECT to_jsonb(t)::text AS data FROM ${sql.identifier(table)} t ORDER BY 1`,
      ),
    );
    dump.set(table, JSON.stringify(rows.map((r) => r.data)));
  }
  return dump;
}

describe('Migration 0016: email tables (#203)', { timeout: 60_000 }, () => {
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

  it('T01-09: upgrades a database with data from 0015 and keeps every old row', async () => {
    const preDir = await buildMigrationsDirThrough(15);
    tempDirs.push(preDir);
    const isolated = await createIsolatedDb(preDir);
    dbs.push(isolated);
    expect(await pgErrorCodeOf(() => isolated.handle.migrate())).toBe('no error');
    await insertOldData(isolated.handle.db);
    const oldTables = await publicTables(isolated.handle.db);
    const before = await dumpTables(isolated.handle.db, oldTables);

    // Stops at 0016, so a later migration cannot change what this test sees.
    const targetDir = await buildMigrationsDirThrough(16);
    tempDirs.push(targetDir);
    const upgraded = await isolated.reopenWithMigrations(targetDir);
    expect(await pgErrorCodeOf(() => upgraded.migrate())).toBe('no error');
    const after = await dumpTables(upgraded.db, oldTables);
    const changed = oldTables.filter((table) => after.get(table) !== before.get(table));
    expectSafe(changed.length === 0, 'The migration must not change old rows');

    const newTables = (await publicTables(upgraded.db)).filter((t) => !oldTables.includes(t));
    expect(newTables).toEqual(['email_message', 'email_template']);
  });
});
