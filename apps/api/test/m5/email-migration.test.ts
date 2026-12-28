import { rm } from 'node:fs/promises';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { testSender } from '../../../../packages/shared/test/fixtures/email-template.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import type { Db } from '../../src/db/client.js';
import { extractRows, getPgError } from '../../src/db/pg-utils.js';
import {
  buildMigrationsDirThrough,
  createIsolatedDb,
  type RawTestDb,
} from '../helpers/migration-db.js';
import { assignRolesToUser } from '../helpers/rbac.js';
import { createTestApp } from '../helpers/test-app.js';
import { insertTestUser, type InsertedTestUser } from '../helpers/test-user.js';
import { awaitSensitiveRequest, loginFresh } from '../helpers/writer-verification.js';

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

type OldMail = [name: string, state: string, reason: string | null];

/** One mail per kind of result that `0016` allows and the first release writes. */
const OLD_MAILS: OldMail[] = [
  ['waiting', 'MOI', null],
  ['skipped', 'BO_QUA', 'RE_FW'],
  ['queued', 'HANG_DOI_TAY', 'KHONG_TIM_THAY_THIET_BI'],
  ['done', 'DA_PHAN_TICH', null],
];

async function insertOldMails(db: Db, mails: readonly OldMail[]): Promise<void> {
  const at = new Date('2026-12-02T03:00:00.000Z');
  const code = await pgErrorCodeOf(async () => {
    for (const [name, state, reason] of mails) {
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

type RoleRow = {
  code: string;
  version: number;
  updated_at: string;
  /** The other columns, serialized by PostgreSQL. */
  rest: string;
};

async function roleRows(db: Db): Promise<RoleRow[]> {
  return extractRows<RoleRow>(
    await db.execute(sql`
      SELECT code, version, updated_at::text AS updated_at,
        (to_jsonb(r) - '{version,updated_at}'::text[])::text AS rest
      FROM "role" r ORDER BY code
    `),
  );
}

async function mailColumns(db: Db): Promise<string[]> {
  const rows = extractRows<{ name: string }>(
    await db.execute(sql`
      SELECT column_name AS name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'email_message'
      ORDER BY ordinal_position
    `),
  );
  return rows.map((r) => r.name);
}

const ROLE_CODES = ['ADMIN', 'COORD', 'TEAM_LEAD', 'ENG'];

/** The email permissions that `GET /me` gives to a user of each role. */
async function emailPermissionsOfMe(
  db: Db,
  users: ReadonlyMap<string, InsertedTestUser>,
): Promise<Record<string, string[]>> {
  // The caller owns the database and closes it.
  const testApp = await createTestApp({ testDb: { db, close: async () => {} } });
  try {
    const server = testApp.app.getHttpServer();
    const seen: Record<string, string[]> = {};
    for (const [role, user] of users) {
      const { cookie } = await loginFresh(db, server, user.username, user.password);
      const res = await awaitSensitiveRequest(
        'GET /me',
        request(server).get('/api/v1/me').set('Cookie', cookie),
      );
      expect(res.status).toBe(200);
      const { permissions } = res.body as { permissions: string[] };
      seen[role] = permissions.filter((permission) => permission.startsWith('email'));
    }
    return seen;
  } finally {
    await testApp.close();
  }
}

describe(
  'Migrations 0017, 0018 (#228) and 0021 (#294) on a database with mails',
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
      await insertOldMails(isolated.handle.db, OLD_MAILS);
      const users = new Map<string, InsertedTestUser>();
      for (const role of ROLE_CODES) {
        const user = await insertTestUser(isolated.handle.db, {
          username: `upgrade.${role.toLowerCase()}`,
        });
        await assignRolesToUser(isolated.handle.db, user.id, [role]);
        users.set(role, user);
      }
      const tables = await publicTables(isolated.handle.db);
      const before = await dumpTables(isolated.handle.db, tables);
      const mailsBefore = await dumpOldMailColumns(isolated.handle.db);
      const rolesBefore = await roleRows(isolated.handle.db);
      expect(await emailGrants(isolated.handle.db)).toEqual([]);

      const targetDir = await buildMigrationsDirThrough(18);
      tempDirs.push(targetDir);
      const upgraded = await isolated.reopenWithMigrations(targetDir);
      expect(await pgErrorCodeOf(() => upgraded.migrate())).toBe('no error');

      const after = await dumpTables(upgraded.db, tables);
      expect(tables.filter((table) => after.get(table) !== before.get(table))).toEqual([
        'email_message',
        'role',
        'role_permission',
      ]);
      // A new permission is a change of the role: COORD moves by one version, the others stay.
      const rolesAfter = await roleRows(upgraded.db);
      const coordOf = (rows: RoleRow[]) => rows.find((row) => row.code === 'COORD')!;
      const coord = coordOf(rolesAfter);
      expect(coord.version).toBe(coordOf(rolesBefore).version + 1);
      expect(coord.updated_at === coordOf(rolesBefore).updated_at).toBe(false);
      expect(rolesAfter).toEqual(
        rolesBefore.map((row) =>
          row.code === 'COORD'
            ? { ...row, version: coord.version, updated_at: coord.updated_at }
            : row,
        ),
      );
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

      // ENG and TEAM_LEAD get nothing. ADMIN has every permission without a row.
      expect(await emailGrants(upgraded.db)).toEqual(['COORD email.handle']);
      expect(await emailPermissionsOfMe(upgraded.db, users)).toEqual({
        ADMIN: ['email.handle', 'email_template.manage'],
        COORD: ['email.handle'],
        TEAM_LEAD: [],
        ENG: [],
      });
    });

    it('#294: 0021 adds an empty email_review and changes no old row', async () => {
      const isolated = await openAt(20);
      await insertOldData(isolated.handle.db);
      await insertOldMails(isolated.handle.db, OLD_MAILS);
      const tables = await publicTables(isolated.handle.db);
      const before = await dumpTables(isolated.handle.db, tables);

      const targetDir = await buildMigrationsDirThrough(21);
      tempDirs.push(targetDir);
      const upgraded = await isolated.reopenWithMigrations(targetDir);
      expect(await pgErrorCodeOf(() => upgraded.migrate())).toBe('no error');
      const after = await dumpTables(upgraded.db, tables);
      expect(tables.filter((table) => after.get(table) !== before.get(table))).toEqual([]);
      const newTables = (await publicTables(upgraded.db)).filter((t) => !tables.includes(t));
      expect(newTables).toEqual(['email_review']);
      const added = await dumpTables(upgraded.db, newTables);
      expectSafe(added.get('email_review') === '[]', 'email_review must be empty');
    });

    it('#228 T01-02b: refuses the whole upgrade when 0016 holds a mail refused by a person', async () => {
      // No release before 0017 writes this reason, so there is no note or time to fill in.
      const isolated = await openAt(16);
      await insertOldData(isolated.handle.db);
      await insertOldMails(isolated.handle.db, [['refused', 'BO_QUA', 'TU_CHOI_THU_CONG']]);
      const tables = await publicTables(isolated.handle.db);
      const before = await dumpTables(isolated.handle.db, tables);
      const columnsBefore = await mailColumns(isolated.handle.db);

      const targetDir = await buildMigrationsDirThrough(18);
      tempDirs.push(targetDir);
      const upgraded = await isolated.reopenWithMigrations(targetDir);
      expect(await pgErrorCodeOf(() => upgraded.migrate())).toBe('23514');

      expect(await mailColumns(upgraded.db)).toEqual(columnsBefore);
      expect(await publicTables(upgraded.db)).toEqual(tables);
      const after = await dumpTables(upgraded.db, tables);
      expect(tables.filter((table) => after.get(table) !== before.get(table))).toEqual([]);
    });

    it('#228 T01-03: changes nothing when COORD already has email.handle', async () => {
      const isolated = await openAt(17);
      const at = new Date('2026-12-03T03:00:00.000Z');
      await isolated.handle.db.execute(sql`
      INSERT INTO "role_permission" ("role_id", "permission", "created_at", "updated_at")
      SELECT id, 'email.handle', ${at}, ${at} FROM "role" WHERE code = 'COORD'
    `);
      const tables = ['role', 'role_permission'];
      const before = await dumpTables(isolated.handle.db, tables);

      const targetDir = await buildMigrationsDirThrough(18);
      tempDirs.push(targetDir);
      const upgraded = await isolated.reopenWithMigrations(targetDir);
      expect(await pgErrorCodeOf(() => upgraded.migrate())).toBe('no error');
      expect(await emailGrants(upgraded.db)).toEqual(['COORD email.handle']);
      // The grant given by hand and the version of COORD stay.
      const after = await dumpTables(upgraded.db, tables);
      expect(tables.filter((table) => after.get(table) !== before.get(table))).toEqual([]);
    });
  },
);
