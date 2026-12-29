import { rm } from 'node:fs/promises';
import { sql, type SQL } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveMigrationsDir } from '../../src/config/env.js';
import type { Db } from '../../src/db/client.js';
import { extractRows, getPgError } from '../../src/db/pg-utils.js';
import {
  buildMigrationsDirThrough,
  createIsolatedDb,
  type RawTestDb,
} from '../helpers/migration-db.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';

const VERSIONED_TABLES = [
  'branch',
  'contact',
  'customer',
  'customer_config',
  'role',
  'user',
] as const;
type VersionedTableName = (typeof VERSIONED_TABLES)[number];

/** Inserts exactly one self-made row per versioned table with raw SQL (no Drizzle schema). */
async function insertOneRowPerTable(db: Db): Promise<void> {
  const at = new Date('2026-12-01T03:00:00.000Z');
  const steps: { table: VersionedTableName; step: string; query: SQL }[] = [
    // Keep the seeded roles out of the way: this test needs a single known row.
    { table: 'role', step: 'delete', query: sql`DELETE FROM "role"` },
    {
      table: 'customer',
      step: 'insert',
      query: sql`
        INSERT INTO "customer" ("name", "alias", "register_address", "email", "level", "active", "created_at", "updated_at")
        VALUES ('Migration Bank', 'MB', '1 Test Street', 'bank@example.com', 'VIP', false, ${at}, ${at})
      `,
    },
    {
      table: 'branch',
      step: 'insert',
      query: sql`
        INSERT INTO "branch" ("customer_id", "name", "type", "latitude", "created_at", "updated_at")
        SELECT id, 'Migration Branch', 'ONSITE', 10.5, ${at}, ${at} FROM "customer"
      `,
    },
    {
      table: 'contact',
      step: 'insert',
      query: sql`
        INSERT INTO "contact" ("customer_id", "name", "gender", "mobile_phone", "created_at", "updated_at")
        SELECT id, 'Migration Contact', 'MALE', '0900000001', ${at}, ${at} FROM "customer"
      `,
    },
    {
      table: 'customer_config',
      step: 'insert',
      query: sql`
        INSERT INTO "customer_config" ("customer_id", "bank_notify_config", "d10_review_rules", "created_at", "updated_at")
        SELECT id, '{"to":[],"cc":[],"events":{}}'::jsonb, '[]'::jsonb, ${at}, ${at} FROM "customer"
      `,
    },
    {
      table: 'role',
      step: 'insert',
      query: sql`
        INSERT INTO "role" ("code", "name_vi", "name_en", "created_at", "updated_at")
        VALUES ('MIG_ROLE', 'Vai tro thu', 'Test role', ${at}, ${at})
      `,
    },
    {
      table: 'user',
      step: 'insert',
      query: sql`
        INSERT INTO "user" ("username", "full_name", "email", "phone", "password_hash", "created_at", "updated_at")
        VALUES ('mig.version.user', 'Migration User', 'user@example.com', '0900000002', 'not-a-real-hash', ${at}, ${at})
      `,
    },
  ];
  for (const { table, step, query } of steps) {
    try {
      await db.execute(query);
    } catch (err) {
      const code = getPgError(err)?.code ?? 'unknown';
      // eslint-disable-next-line preserve-caught-error -- omit cause so the SQL with email and phone is never printed
      throw new Error(`insertOneRowPerTable: ${step} "${table}" failed (code=${code})`);
    }
  }
}

/** Every column except `version`, serialized by PostgreSQL. Compare only as booleans. */
async function snapshotWithoutVersion(
  db: Db,
  table: VersionedTableName,
): Promise<{ rowCount: number; text: string }> {
  const rows = extractRows<{ data: string }>(
    await db.execute(
      sql`SELECT (to_jsonb(t) - 'version')::text AS data FROM ${sql.identifier(table)} t`,
    ),
  );
  return { rowCount: rows.length, text: rows.map((r) => r.data).join('\n') };
}

async function pgErrorCodeOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return 'no error';
  } catch (err) {
    return getPgError(err)?.code ?? 'unknown';
  }
}

describe('Migration 0014: record versions (#153)', { timeout: 60_000 }, () => {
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

  it('V-M1: upgrades existing rows of all six tables to version 1 and leaves other columns untouched', async () => {
    const preDir = await buildMigrationsDirThrough(13);
    tempDirs.push(preDir);
    const isolated = await createIsolatedDb(preDir);
    dbs.push(isolated);
    expect(await pgErrorCodeOf(() => isolated.handle.migrate())).toBe('no error');
    await insertOneRowPerTable(isolated.handle.db);

    const before = new Map<VersionedTableName, string>();
    for (const table of VERSIONED_TABLES) {
      const snapshot = await snapshotWithoutVersion(isolated.handle.db, table);
      expectSafe(snapshot.rowCount === 1, 'Each versioned table must have exactly one row before');
      before.set(table, snapshot.text);
    }

    const upgraded = await isolated.reopenWithMigrations(resolveMigrationsDir());
    const upgradeError = await pgErrorCodeOf(() => upgraded.migrate());
    expect(upgradeError).toBe('no error');

    for (const table of VERSIONED_TABLES) {
      const versions = extractRows<{ version: number }>(
        await upgraded.db.execute(sql`SELECT version FROM ${sql.identifier(table)}`),
      );
      expect(versions, `${table} version`).toEqual([{ version: 1 }]);
      const after = await snapshotWithoutVersion(upgraded.db, table);
      expect(after.text === before.get(table), `${table} other columns unchanged`).toBe(true);
    }
  });

  it('V-M2: a fresh database has NOT NULL DEFAULT 1 and CHECK >= 1 on all six tables', async () => {
    const isolated = await createIsolatedDb(resolveMigrationsDir());
    dbs.push(isolated);
    expect(await pgErrorCodeOf(() => isolated.handle.migrate())).toBe('no error');
    const db = isolated.handle.db;

    const columns = extractRows<{
      table_name: string;
      data_type: string;
      is_nullable: string;
      column_default: string | null;
    }>(
      await db.execute(sql`
        SELECT table_name, data_type, is_nullable, column_default
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND column_name = 'version'
          AND table_name IN ('branch', 'contact', 'customer', 'customer_config', 'role', 'user')
      `),
    ).sort((a, b) => a.table_name.localeCompare(b.table_name));
    expect(columns).toEqual(
      VERSIONED_TABLES.map((table) => ({
        table_name: table,
        data_type: 'integer',
        is_nullable: 'NO',
        column_default: '1',
      })),
    );

    await insertOneRowPerTable(db);
    for (const table of VERSIONED_TABLES) {
      const target = sql.identifier(table);
      expect(
        await pgErrorCodeOf(() => db.execute(sql`UPDATE ${target} SET version = 0`)),
        `${table} version = 0`,
      ).toBe('23514');
      expect(
        await pgErrorCodeOf(() => db.execute(sql`UPDATE ${target} SET version = NULL`)),
        `${table} version = NULL`,
      ).toBe('23502');
    }
  });
});

const TEAM_STATION_TABLES = ['station', 'team'] as const;
type TeamStationTableName = (typeof TEAM_STATION_TABLES)[number];

async function insertOneStationAndTeam(db: Db): Promise<void> {
  const at = new Date('2026-12-01T03:00:00.000Z');
  const code = await pgErrorCodeOf(async () => {
    await db.execute(sql`
      INSERT INTO "station" ("name", "type", "province", "city", "active", "created_at", "updated_at")
      VALUES ('Migration Station', 'BRANCH', 'Ha Noi', 'Cau Giay', false, ${at}, ${at})
    `);
    await db.execute(sql`
      INSERT INTO "user" ("username", "full_name", "password_hash", "created_at", "updated_at")
      VALUES ('mig.team.lead', 'Migration Lead', 'not-a-real-hash', ${at}, ${at})
    `);
    await db.execute(sql`
      INSERT INTO "team" ("station_id", "name", "lead_user_id", "active", "created_at", "updated_at")
      SELECT s.id, 'Migration Team', u.id, false, ${at}, ${at}
      FROM "station" s CROSS JOIN "user" u
      WHERE s.name = 'Migration Station' AND u.username = 'mig.team.lead'
    `);
  });
  expect(code, 'insert station and team').toBe('no error');
}

async function snapshotTableWithoutVersion(
  db: Db,
  table: TeamStationTableName,
): Promise<{ rowCount: number; text: string }> {
  const rows = extractRows<{ data: string }>(
    await db.execute(
      sql`SELECT (to_jsonb(t) - 'version')::text AS data FROM ${sql.identifier(table)} t`,
    ),
  );
  return { rowCount: rows.length, text: rows.map((r) => r.data).join('\n') };
}

describe('Migration 0022: team and station versions (#134)', { timeout: 60_000 }, () => {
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

  it('T10-01: upgrades existing station and team rows to version 1 and leaves other columns untouched', async () => {
    const preDir = await buildMigrationsDirThrough(21);
    tempDirs.push(preDir);
    const isolated = await createIsolatedDb(preDir);
    dbs.push(isolated);
    expect(await pgErrorCodeOf(() => isolated.handle.migrate())).toBe('no error');
    await insertOneStationAndTeam(isolated.handle.db);

    const before = new Map<TeamStationTableName, string>();
    for (const table of TEAM_STATION_TABLES) {
      const snapshot = await snapshotTableWithoutVersion(isolated.handle.db, table);
      expectSafe(snapshot.rowCount === 1, `Each table (${table}) must have exactly one row before`);
      before.set(table, snapshot.text);
    }

    const upgraded = await isolated.reopenWithMigrations(resolveMigrationsDir());
    expect(await pgErrorCodeOf(() => upgraded.migrate())).toBe('no error');

    for (const table of TEAM_STATION_TABLES) {
      const versions = extractRows<{ version: number }>(
        await upgraded.db.execute(sql`SELECT version FROM ${sql.identifier(table)}`),
      );
      expect(versions, `${table} version`).toEqual([{ version: 1 }]);
      const after = await snapshotTableWithoutVersion(upgraded.db, table);
      expectSafe(
        after.rowCount === 1 && after.text === before.get(table),
        `Migration 0022 must not change other ${table} columns`,
      );
    }
  });

  it('T10-01: a fresh database has NOT NULL DEFAULT 1 and CHECK >= 1 on station and team', async () => {
    const isolated = await createIsolatedDb(resolveMigrationsDir());
    dbs.push(isolated);
    expect(await pgErrorCodeOf(() => isolated.handle.migrate())).toBe('no error');
    const db = isolated.handle.db;

    const columns = extractRows<{
      table_name: string;
      data_type: string;
      is_nullable: string;
      column_default: string | null;
    }>(
      await db.execute(sql`
        SELECT table_name, data_type, is_nullable, column_default
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND column_name = 'version'
          AND table_name IN ('station', 'team')
      `),
    ).sort((a, b) => a.table_name.localeCompare(b.table_name));
    expect(columns).toEqual([
      { table_name: 'station', data_type: 'integer', is_nullable: 'NO', column_default: '1' },
      { table_name: 'team', data_type: 'integer', is_nullable: 'NO', column_default: '1' },
    ]);

    await insertOneStationAndTeam(db);
    for (const table of TEAM_STATION_TABLES) {
      const target = sql.identifier(table);
      expect(
        await pgErrorCodeOf(() => db.execute(sql`UPDATE ${target} SET version = 0`)),
        `${table} version = 0`,
      ).toBe('23514');
      expect(
        await pgErrorCodeOf(() => db.execute(sql`UPDATE ${target} SET version = NULL`)),
        `${table} version = NULL`,
      ).toBe('23502');
      expect(
        await pgErrorCodeOf(() => db.execute(sql`UPDATE ${target} SET version = 2`)),
        `${table} version = 2`,
      ).toBe('no error');
    }
  });
});
