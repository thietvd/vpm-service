import { rm } from 'node:fs/promises';
import { sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { testSender } from '../../../../packages/shared/test/fixtures/email-template.js';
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

/** One mail per kind of result that `0016` allows and the first release writes. */
async function insertOldMails(db: Db): Promise<void> {
  const at = new Date('2026-12-02T03:00:00.000Z');
  const code = await pgErrorCodeOf(async () => {
    for (const [name, state, reason] of [
      ['waiting', 'MOI', null],
      ['skipped', 'BO_QUA', 'RE_FW'],
      ['queued', 'HANG_DOI_TAY', 'KHONG_TIM_THAY_THIET_BI'],
      ['done', 'DA_PHAN_TICH', null],
    ]) {
      await db.execute(sql`
        INSERT INTO "email_message" (
          "gmail_message_id", "sender", "subject", "received_at", "state", "reason",
          "equipment_id", "created_at", "updated_at"
        )
        SELECT ${`file:${name}.eml`}, ${testSender('alerts')}, 'Test alert', ${at}, ${state}, ${reason},
          CASE WHEN ${state} = 'DA_PHAN_TICH' THEN e.id END, ${at}, ${at}
        FROM "equipment" e WHERE e.serial_no = 'SN-MIG-0016'
      `);
    }
  });
  expect(code, 'insert the old mails').toBe('no error');
}

const NEW_MAIL_COLUMNS = [
  'version',
  'first_processed_at',
  'manual_equipment_id',
  'manual_edit',
  'manual_edited_by',
  'manual_edited_at',
  'ignored_note',
  'ignored_by',
  'ignored_at',
];

/** The columns that `0016` has, serialized by PostgreSQL. Compare only as booleans. */
async function dumpOldMailColumns(db: Db): Promise<string> {
  const rows = extractRows<{ data: string }>(
    await db.execute(sql`
      SELECT (to_jsonb(m) - ${sql.raw(`'{${NEW_MAIL_COLUMNS.join(',')}}'::text[]`)})::text AS data
      FROM "email_message" m ORDER BY m.id
    `),
  );
  return JSON.stringify(rows.map((r) => r.data));
}

/** `ROLE permission` of every grant of an email permission. */
async function emailGrants(db: Db): Promise<string[]> {
  const rows = extractRows<{ grant: string }>(
    await db.execute(sql`
      SELECT r.code || ' ' || p.permission AS "grant"
      FROM "role_permission" p INNER JOIN "role" r ON r.id = p.role_id
      WHERE p.permission LIKE 'email%'
      ORDER BY 1
    `),
  );
  return rows.map((r) => r.grant);
}

describe(
  'Migrations 0017 and 0018: manual queue and its permission (#228)',
  {
    timeout: 60_000,
  },
  () => {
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

    const openAt = async (lastIdx: number) => {
      const dir = await buildMigrationsDirThrough(lastIdx);
      tempDirs.push(dir);
      const isolated = await createIsolatedDb(dir);
      dbs.push(isolated);
      expect(await pgErrorCodeOf(() => isolated.handle.migrate())).toBe('no error');
      return isolated;
    };

    it('#228 T01-02: upgrades a database with data from 0016 and grants email.handle to COORD', async () => {
      const isolated = await openAt(16);
      await insertOldData(isolated.handle.db);
      await insertOldMails(isolated.handle.db);
      const tables = await publicTables(isolated.handle.db);
      const before = await dumpTables(isolated.handle.db, tables);
      const mailsBefore = await dumpOldMailColumns(isolated.handle.db);
      expect(await emailGrants(isolated.handle.db)).toEqual([]);

      const targetDir = await buildMigrationsDirThrough(18);
      tempDirs.push(targetDir);
      const upgraded = await isolated.reopenWithMigrations(targetDir);
      expect(await pgErrorCodeOf(() => upgraded.migrate())).toBe('no error');

      const after = await dumpTables(upgraded.db, tables);
      expect(tables.filter((table) => after.get(table) !== before.get(table))).toEqual([
        'email_message',
        'role_permission',
      ]);
      expectSafe(
        (await dumpOldMailColumns(upgraded.db)) === mailsBefore,
        'The migration must not change the old columns of a mail',
      );
      const mails = extractRows<{ version: number; empty: boolean }>(
        await upgraded.db.execute(sql`
        SELECT version, num_nonnulls(
          first_processed_at, manual_equipment_id, manual_edit, manual_edited_by, manual_edited_at,
          ignored_note, ignored_by, ignored_at
        ) = 0 AS empty
        FROM "email_message"
      `),
      );
      expect(mails).toEqual(Array.from({ length: 4 }, () => ({ version: 1, empty: true })));

      // ENG and TEAM_LEAD get nothing. ADMIN needs no row; `GET /me` is in email-visibility.
      expect(await emailGrants(upgraded.db)).toEqual(['COORD email.handle']);
    });

    it('#228 T01-03: keeps one grant when COORD already has email.handle', async () => {
      const isolated = await openAt(17);
      const at = new Date('2026-12-03T03:00:00.000Z');
      await isolated.handle.db.execute(sql`
      INSERT INTO "role_permission" ("role_id", "permission", "created_at", "updated_at")
      SELECT id, 'email.handle', ${at}, ${at} FROM "role" WHERE code = 'COORD'
    `);

      const upgraded = await isolated.reopenWithMigrations(resolveMigrationsDir());
      expect(await pgErrorCodeOf(() => upgraded.migrate())).toBe('no error');
      expect(await emailGrants(upgraded.db)).toEqual(['COORD email.handle']);
    });
  },
);
