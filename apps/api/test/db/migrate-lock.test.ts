import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { getRollbackPlans } from 'pg-boss';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { migrateDatabase } from '../../src/cli/migrate.js';
import { applyAppGrants } from '../../src/db/app-grants.js';
import type { DbHandle } from '../../src/db/client.js';
import { openMigrateConnection, type MigrateConnection } from '../../src/db/migrate-connection.js';
import { prepareDb } from '../../src/db/prepare-db.js';
import {
  accessListsOf,
  buildMigrationsDirWith,
  createAppRoleDb,
  HAS_POSTGRES,
  linesOf,
  sqlCodeOf,
  type AppRoleDb,
} from '../helpers/app-role.js';
import { failureOf, runCommand, runPgBossCli } from '../helpers/run-migrate.js';

/** 'j' and the SHA-224 of the name of the queue, as `create_queue` of pg-boss makes it. */
const TABLE_OF_PART = 'jfd054f32fc46c29ab34f00c0199254355b94cc5386dcaa89a09836aa';
const TABLE_OF_MISSING = 'j8121e820d9fd3ce23ff06db70fe10d2d430229c2209e25609de5102d';
const TABLE_OF_OTHER = 'j9b17b0a06699c6fad348d64627447ae89114f2b7a15d9691de1e8367';

const BOSS_VERSION = sql`SELECT version FROM pgboss.version`;
const GROUP_INDEXES = sql`
  SELECT c.relname, i.indisvalid
  FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
  WHERE c.relnamespace = 'pgboss'::regnamespace AND c.relname LIKE '%\\_i18'
`;
/** Every column, also those that pg-boss adds later. */
const QUEUES = sql`SELECT to_jsonb(q)::text FROM pgboss.queue q`;
/** The lock that pg-boss takes for its migration: `advisoryLockKey` in its `plans.js`. */
const BOSS_LOCK_KEY = sql`
  ('x' || encode(sha224((current_database() || '.pgboss.pgboss')::bytea), 'hex'))::bit(64)::bigint
`;
/** Sessions that wait for it. A key of 64 bits stands in two columns, with `objsubid` 1. */
const BOSS_WAITERS = sql`
  SELECT l.pid FROM pg_locks l
  WHERE l.locktype = 'advisory' AND NOT l.granted AND l.objsubid = 1
    AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
    AND (l.classid::bigint << 32) | l.objid::bigint = ${BOSS_LOCK_KEY}
`;
const LAST_MIGRATION = sql`SELECT max(id)::int FROM drizzle.__drizzle_migrations`;

/** The session that holds the lock of the command `migrate`, see `ADVISORY_LOCKS`. */
const LOCK_HOLDER = sql`
  SELECT l.pid FROM pg_locks l
  WHERE l.locktype = 'advisory' AND l.classid = 9001 AND l.objid = 0 AND l.objsubid = 2
    AND l.granted AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
`;

function waitersFor(table: string) {
  return sql`SELECT l.pid FROM pg_locks l WHERE l.relation = ${table}::regclass AND NOT l.granted`;
}

/** A lock of these cases only: whoever asks for it tells that it has come here, and waits. */
const COME_TO_GATE = 'pg_advisory_xact_lock(9100, 0)';
const GATE_WAITERS = sql`
  SELECT l.pid FROM pg_locks l
  WHERE l.locktype = 'advisory' AND l.classid = 9100 AND l.objid = 0 AND l.objsubid = 2
    AND NOT l.granted AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
`;
const journalOf = (migrationsDir: string) => join(migrationsDir, 'meta', '_journal.json');
const readJournal = async (migrationsDir: string) =>
  JSON.parse(await readFile(journalOf(migrationsDir), 'utf8')) as { entries: { when: number }[] };
const BREAKPOINT = '\n--> statement-breakpoint\n';

describe.skipIf(!HAS_POSTGRES)('Lệnh migrate: khóa và hàng đợi', { timeout: 60_000 }, () => {
  let testDb: AppRoleDb;
  let app: DbHandle;
  let lastMigration: string;
  const removals: (() => Promise<void>)[] = [];

  const command = (migrationsDir?: string) => ({
    url: testDb.ownerUrl,
    appRole: testDb.role,
    ...(migrationsDir !== undefined ? { migrationsDir } : {}),
  });
  const migrate = (migrationsDir?: string) => migrateDatabase(command(migrationsDir));
  /** The history after the last real migration, in order. */
  const extraHistory = () =>
    linesOf(
      testDb.owner.db,
      sql`
        SELECT row_number() OVER (ORDER BY id), created_at, hash FROM drizzle.__drizzle_migrations
        WHERE id > ${Number(lastMigration)}
      `,
    );
  /** What it must be after these last migrations of a directory: one line for each. */
  async function historyOf(migrationsDir: string, ...texts: string[]): Promise<string[]> {
    const { entries } = await readJournal(migrationsDir);
    const added = entries.slice(-texts.length);
    return texts.map((text, index) => {
      const hash = createHash('sha256').update(text).digest('hex');
      return `${index + 1} ${added[index]!.when} ${hash}`;
    });
  }
  /** `null` when the application may start. */
  const appStart = () => sqlCodeOf(() => prepareDb(app, false));

  async function migrationsWith(...texts: string[]): Promise<string> {
    const extra = await buildMigrationsDirWith(...texts);
    removals.push(() => extra.remove());
    return extra.dir;
  }

  async function waitForRow(query: ReturnType<typeof sql>): Promise<void> {
    await vi.waitFor(
      async () => {
        const rows = await linesOf(testDb.owner.db, query);
        expectSafe(rows.length > 0, 'chưa thấy phiên phải chờ');
      },
      { timeout: 10_000, interval: 50 },
    );
  }

  /** Ends the connection that holds the lock, from the server, and waits until it is gone. */
  async function cutLockHolder(): Promise<void> {
    const { db } = testDb.owner;
    await db.execute(sql`SELECT pg_terminate_backend(h.pid) FROM (${LOCK_HOLDER}) h`);
    await vi.waitFor(async () => expect(await linesOf(db, LOCK_HOLDER)).toEqual([]), {
      timeout: 5_000,
      interval: 20,
    });
  }

  /** Whoever comes to the gate waits until `run` has ended. */
  async function whileGateIsShut<T>(run: () => Promise<T>): Promise<T> {
    return testDb.owner.db.transaction(async (tx) => {
      await tx.execute(sql.raw(`SELECT ${COME_TO_GATE}`));
      return run();
    });
  }

  /** Runs `body` in PL/pgSQL after every statement of this kind, in the session that ran it. */
  async function withTriggerOn(
    tag: 'GRANT' | 'REVOKE',
    body: string,
    run: () => Promise<void>,
  ): Promise<void> {
    await testDb.admin(`
      CREATE FUNCTION t12_event() RETURNS event_trigger LANGUAGE plpgsql AS $$ BEGIN ${body} END $$;
      CREATE EVENT TRIGGER t12_event ON ddl_command_end WHEN TAG IN ('${tag}')
        EXECUTE FUNCTION t12_event();
    `);
    try {
      await run();
    } finally {
      await testDb.admin('DROP EVENT TRIGGER t12_event; DROP FUNCTION t12_event();');
    }
  }

  const rollbackBoss = () => testDb.owner.db.execute(sql.raw(getRollbackPlans('pgboss', 49)));

  /** Holds the lock of pg-boss, so that its command on version 48 waits before it changes anything. */
  async function whileBossWaits(
    run: (untilItWaits: () => Promise<void>) => Promise<void>,
  ): Promise<void> {
    await testDb.owner.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${BOSS_LOCK_KEY})`);
      try {
        await run(() => waitForRow(BOSS_WAITERS));
      } catch (err) {
        await tx.execute(sql`SELECT pg_terminate_backend(w.pid) FROM (${BOSS_WAITERS}) w`);
        throw err;
      }
    });
  }

  beforeAll(async () => {
    testDb = await createAppRoleDb();
    await migrate();
    app = await testDb.openApp({ bossMigrate: false });
    [lastMigration] = (await linesOf(testDb.owner.db, LAST_MIGRATION)) as [string];
  }, 60_000);

  afterEach(async () => {
    vi.restoreAllMocks();
    // The extra migration of a case, so that the next one can have its own.
    await testDb.owner.db.execute(
      sql`DELETE FROM drizzle.__drizzle_migrations WHERE id > ${Number(lastMigration)}`,
    );
  });

  afterAll(async () => {
    await testDb?.cleanup();
    await Promise.all(removals.map((remove) => remove()));
  }, 60_000);

  describe('S1: một lệnh mỗi lúc', () => {
    it('S1-1: lệnh khác đang chạy: ROLE BUSY, không đổi quyền nào; xong thì chạy được', async () => {
      const { db } = testDb.owner;
      const other = await openMigrateConnection(testDb.ownerUrl);
      const before = await accessListsOf(db);
      try {
        const result = await runCommand(command());
        expectSafe(result.code === 1 && result.output === 'ROLE BUSY\n', 'phải dừng với ROLE BUSY');
        expect(await accessListsOf(db)).toEqual(before);
        expect(await appStart()).toBe(null);
      } finally {
        await other!.close();
      }
      expect(await failureOf(migrate)).toBe(null);
    });

    it('S1-2: mất kết nối giữ khóa giữa migration: lệnh sau chạy đúng một lần, lệnh trước không trả quyền', async () => {
      const { db } = testDb.owner;
      const insert = `INSERT INTO t12_once VALUES ('x');`;
      const slow = await migrationsWith(`${insert}\n--> statement-breakpoint\nSELECT pg_sleep(5);`);
      const quick = await migrationsWith(insert);
      await db.execute(sql`CREATE TABLE t12_once (note text)`);
      try {
        // What the application can do when the first command ends. The second one is not done by then:
        // it still has to run pg-boss twice.
        const first = runCommand(command(slow)).then(async (result) => ({
          ...result,
          appStart: await appStart(),
        }));
        await waitForRow(sql`
          SELECT pid FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event = 'PgSleep'
        `);
        await cutLockHolder();
        // Not after the first one: without the lock connection, that one would still be asleep now.
        expect(await failureOf(() => migrate(quick))).toBe(null);
        const result = await first;
        expectSafe(result.code === 1, 'lệnh mất khóa phải thoát 1');
        expectSafe(result.output === 'MIGRATE LOCK_LOST\n', 'chỉ được in MIGRATE LOCK_LOST');
        expect(result.appStart).toBe('42501');
        expect(await linesOf(db, sql`SELECT note FROM t12_once`)).toEqual(['x']);
        expect(await extraHistory()).toEqual(await historyOf(quick, insert));
        expect(await appStart()).toBe(null);
      } finally {
        await db.execute(sql`DROP TABLE t12_once`);
      }
    });

    it('S1-3: mất kết nối khi đang rảnh: dừng cả lệnh con, không trả quyền, chỉ in một dòng', async () => {
      await rollbackBoss();
      let running: ReturnType<typeof runCommand> | undefined;
      await whileBossWaits(async (untilItWaits) => {
        let result: Awaited<ReturnType<typeof runCommand>> | undefined;
        running = runCommand(command()).then((ended) => (result = ended));
        // The lock connection is idle now.
        await untilItWaits();
        const { db } = testDb.owner;
        const children = await linesOf(db, BOSS_WAITERS);
        expect(children.length).toBe(1);
        await cutLockHolder();
        await vi.waitFor(
          () => expectSafe(result !== undefined, 'lệnh phải dừng trong khi lệnh con còn chờ'),
          { timeout: 5_000 },
        );
        expectSafe(
          result!.code === 1 && result!.output === 'BOSS_MIGRATE LOCK_LOST\n',
          'chỉ được in BOSS_MIGRATE LOCK_LOST',
        );
        // The process is gone. A server that has noticed it has ended the session. One that has not
        // still has it, waiting for the same lock, and would run the upgrade once it gets that.
        const stillWaits = [`${children[0]} active advisory ExclusiveLock false 1 true`];
        // Read once: any other state is wrong, also one that would soon be gone. A session without
        // such a lock is a line too, with `null` in it.
        const session = await linesOf(
          db,
          sql`
            SELECT a.pid, a.state, l.locktype, l.mode, l.granted, l.objsubid,
                   (l.classid::bigint << 32) | l.objid::bigint = ${BOSS_LOCK_KEY} AS is_boss
            FROM pg_stat_activity a LEFT JOIN pg_locks l
              ON l.pid = a.pid AND (l.locktype = 'advisory' OR NOT l.granted)
            WHERE a.pid = ${Number(children[0])}
          `,
        );
        expect([[], stillWaits]).toContainEqual(session);
        if (session.length > 0) {
          await db.execute(sql`SELECT pg_terminate_backend(${Number(children[0])}::integer)`);
          await vi.waitFor(async () => expect(await linesOf(db, BOSS_WAITERS)).toEqual([]));
        }
      });
      await running;
      expect(await appStart()).toBe('42501');
      expect(await failureOf(migrate)).toBe(null);
      expect(await appStart()).toBe(null);
    });

    it('R1: trong lúc lệnh con chạy, ứng dụng không ghi được gì vào pgboss', async () => {
      const { db } = testDb.owner;
      await rollbackBoss();
      const writes = [
        sql`UPDATE pgboss.queue SET table_name = table_name`,
        sql`INSERT INTO pgboss.bam (name, version, table_name, command) VALUES ('t12', 49, 'job', 'SELECT 1')`,
        sql`UPDATE pgboss.version SET version = version`,
      ];
      const tryAll = async () => {
        const codes: (string | null)[] = [];
        for (const write of writes) {
          codes.push(await sqlCodeOf(() => app.db.execute(write)));
        }
        return codes;
      };
      // The application has these rights until the command starts.
      expect(await tryAll()).toEqual([null, null, null]);
      await db.execute(sql`DELETE FROM pgboss.bam WHERE name = 't12'`);

      let running: Promise<string | null> | undefined;
      await whileBossWaits(async (untilItWaits) => {
        running = failureOf(migrate);
        await untilItWaits();
        expect(await tryAll()).toEqual(['42501', '42501', '42501']);
      });
      expect(await running).toBe(null);
      expect(await linesOf(db, BOSS_VERSION)).toEqual(['49']);
      expect(await appStart()).toBe(null);
    });

    it('F6: migration trả khóa mà kết nối còn sống: MIGRATE LOCK_LOST, không trả quyền', async () => {
      const dir = await migrationsWith('SELECT pg_advisory_unlock_all();');
      expect(await failureOf(() => migrate(dir))).toBe('MIGRATE LOCK_LOST');
      expect(await appStart()).toBe('42501');
      expect(await failureOf(migrate)).toBe(null);
      expect(await appStart()).toBe(null);
    });

    it('F6: khóa mất ngay trước khi chốt: VERIFY LOCK_LOST, không trả quyền', async () => {
      // Only `applyAppGrants` runs a GRANT, and it does so in the transaction that it commits last.
      await withTriggerOn('GRANT', 'PERFORM pg_advisory_unlock_all();', async () => {
        expect(await failureOf(migrate)).toBe('VERIFY LOCK_LOST');
        expect(await appStart()).toBe('42501');
      });
      expect(await failureOf(migrate)).toBe(null);
      expect(await appStart()).toBe(null);
    });

    describe('G1: khóa không nhả được trong lúc migration được lưu', () => {
      const INSERT = `INSERT INTO t12_once VALUES ('x');`;

      /** What has been stored: rows that the migration adds, and its lines in the history. */
      const stored = async () => ({
        rows: await linesOf(testDb.owner.db, sql`SELECT note FROM t12_once`),
        history: await extraHistory(),
        appStart: await appStart(),
      });

      beforeEach(async () => {
        // No unique key: a migration that ran twice would show.
        await testDb.owner.db.execute(sql`CREATE TABLE t12_once (note text)`);
      });

      afterEach(async () => {
        await testDb.owner.db.execute(sql`DROP TABLE t12_once`);
      });

      it('G1-a: migration trả hết khóa rồi chờ: lệnh thứ hai ROLE BUSY, thay đổi lưu đúng một lần', async () => {
        const text = ['SELECT pg_advisory_unlock_all();', `SELECT ${COME_TO_GATE};`, INSERT].join(
          BREAKPOINT,
        );
        const dir = await migrationsWith(text);
        let first: Promise<string | null> | undefined;
        let second: Promise<string | null> | undefined;
        await whileGateIsShut(async () => {
          first = failureOf(() => migrate(dir));
          await waitForRow(GATE_WAITERS);
          let isDone = false;
          second = failureOf(() => migrate(dir)).finally(() => (isDone = true));
          // A second command that is let in comes to the gate as well.
          await vi.waitFor(
            async () => {
              const waiting = await linesOf(testDb.owner.db, GATE_WAITERS);
              expectSafe(isDone || waiting.length === 2, 'lệnh thứ hai chưa dừng, chưa vào');
            },
            { timeout: 10_000, interval: 50 },
          );
        });
        expect({ first: await first, second: await second, ...(await stored()) }).toEqual({
          first: 'MIGRATE LOCK_LOST',
          second: 'ROLE BUSY',
          rows: ['x'],
          history: await historyOf(dir, text),
          appStart: '42501',
        });
        expect(await failureOf(() => migrate(dir))).toBe(null);
        expect(await stored()).toEqual({
          rows: ['x'],
          history: await historyOf(dir, text),
          appStart: null,
        });
      });

      it('G1-b: khóa mất ở markNotReady: không chạy migration nào, chạy lại thì xong', async () => {
        const dir = await migrationsWith(INSERT);
        await withTriggerOn('REVOKE', 'PERFORM pg_advisory_unlock_all();', async () => {
          expect(await failureOf(() => migrate(dir))).toBe('MIGRATE LOCK_LOST');
        });
        expect(await stored()).toEqual({ rows: [], history: [], appStart: '42501' });
        expect(await failureOf(() => migrate(dir))).toBe(null);
        expect(await stored()).toEqual({
          rows: ['x'],
          history: await historyOf(dir, INSERT),
          appStart: null,
        });
      });

      it('G1-c: khóa mất và phiên khác đang giữ: không chạy migration nào, chạy lại thì xong', async () => {
        const dir = await migrationsWith(INSERT);
        const body = `PERFORM pg_advisory_unlock_all(); PERFORM ${COME_TO_GATE};`;
        let other = null as MigrateConnection | null;
        try {
          await withTriggerOn('REVOKE', body, async () => {
            let running: Promise<string | null> | undefined;
            other = await whileGateIsShut(async () => {
              running = failureOf(() => migrate(dir));
              await waitForRow(GATE_WAITERS);
              return openMigrateConnection(testDb.ownerUrl);
            });
            expect(await running).toBe('MIGRATE LOCK_LOST');
          });
          expectSafe((await other!.holdsLock()) === true, 'phiên khác phải còn giữ khóa');
          expect(await stored()).toEqual({ rows: [], history: [], appStart: '42501' });
        } finally {
          await other?.close();
        }
        expect(await failureOf(() => migrate(dir))).toBe(null);
        expect(await stored()).toEqual({
          rows: ['x'],
          history: await historyOf(dir, INSERT),
          appStart: null,
        });
      });

      it('G1-d: migration thứ hai hỏng: cả hai và lịch sử đều không lưu, sửa rồi chạy lại thì xong', async () => {
        const broken = await migrationsWith(INSERT, 'SELECT 1 / 0;');
        expect(await failureOf(() => migrate(broken))).toBe('MIGRATE 22012');
        expect(await stored()).toEqual({ rows: [], history: [], appStart: '42501' });
        const repaired = await migrationsWith(INSERT, 'SELECT 1;');
        expect(await failureOf(() => migrate(repaired))).toBe(null);
        expect(await stored()).toEqual({
          rows: ['x'],
          history: await historyOf(repaired, INSERT, 'SELECT 1;'),
          appStart: null,
        });
      });

      it('H1-e: migration có COMMIT rồi trả hết khóa: dừng ở COMMIT, không lưu dở, sửa rồi chạy lại thì xong', async () => {
        const broken = await migrationsWith(
          [INSERT, 'COMMIT;', 'SELECT pg_advisory_unlock_all();'].join(BREAKPOINT),
        );
        expect(await failureOf(() => migrate(broken))).toBe('MIGRATE 0A000');
        expect(await stored()).toEqual({ rows: [], history: [], appStart: '42501' });
        const repaired = await migrationsWith(INSERT);
        expect(await failureOf(() => migrate(repaired))).toBe(null);
        expect(await stored()).toEqual({
          rows: ['x'],
          history: await historyOf(repaired, INSERT),
          appStart: null,
        });
      });
    });

    it('F6: hỏi khóa ở máy chủ: đúng khóa, đúng chế độ', async () => {
      const connection = (await openMigrateConnection(testDb.ownerUrl))!;
      try {
        expect([await connection.holdsLock(), await connection.isLost()]).toEqual([true, false]);
        await connection.db.execute(sql`SELECT pg_advisory_unlock_all()`);
        // Locks that are like it, and are not it.
        await connection.db.execute(sql`
          SELECT pg_advisory_lock(9001, 1), pg_advisory_lock(9002, 0), pg_advisory_lock_shared(9001, 0),
                 pg_advisory_lock((9001::bigint << 32))
        `);
        expect([await connection.holdsLock(), await connection.isLost()]).toEqual([false, true]);
      } finally {
        await connection.close();
      }
    });

    it('F6: phiên khác giữ khóa thì phiên này không giữ', async () => {
      const connection = (await openMigrateConnection(testDb.ownerUrl))!;
      try {
        await connection.db.execute(sql`SELECT pg_advisory_unlock_all()`);
        const other = (await openMigrateConnection(testDb.ownerUrl))!;
        try {
          expect([await connection.holdsLock(), await other.holdsLock()]).toEqual([false, true]);
        } finally {
          await other.close();
        }
      } finally {
        await connection.close();
      }
    });

    it('S1-7: kết nối giữ khóa bị cắt: báo mất, không tự nối lại', async () => {
      const connection = (await openMigrateConnection(testDb.ownerUrl))!;
      try {
        expect(await connection.isLost()).toBe(false);
        await cutLockHolder();
        await vi.waitFor(() => expect(connection.signal.aborted).toBe(true));
        expect(await connection.isLost()).toBe(true);
        expect(await sqlCodeOf(() => connection.pendingMigrations())).not.toBe(null);
        expect(await linesOf(testDb.owner.db, LOCK_HOLDER)).toEqual([]);
      } finally {
        await connection.close().catch(() => undefined);
      }
    });

    it('S1-4: hai lệnh pg-boss migrate cùng lúc: cấu trúc vẫn đúng, lệnh migrate sau đó chạy xong', async () => {
      const { db } = testDb.owner;
      const run = async () => (await runPgBossCli('migrate', testDb.ownerUrl)).code === 0;
      await rollbackBoss();
      const ended = await Promise.all([run(), run()]);
      expect(ended).toContain(true);
      const isComplete = async () => {
        expect(await linesOf(db, BOSS_VERSION)).toEqual(['49']);
        expect(await linesOf(db, GROUP_INDEXES)).toEqual(['job_common_i18 true']);
      };
      // Before the command `migrate`, which must find nothing to repair.
      await isComplete();
      expect(await failureOf(migrate)).toBe(null);
      await isComplete();
    });

    it('S1-5: VERIFY PENDING: không trả quyền, chạy lại thì xong', async () => {
      const dir = await migrationsWith('SELECT 1;');
      const journal = await readJournal(dir);
      // Drizzle skips a migration that is older than the last one it ran.
      journal.entries.at(-1)!.when = journal.entries.at(-2)!.when - 1;
      await writeFile(journalOf(dir), JSON.stringify(journal), 'utf8');

      expect(await failureOf(() => migrate(dir))).toBe('VERIFY PENDING');
      expect(await appStart()).toBe('42501');
      expect(await failureOf(migrate)).toBe(null);
      expect(await appStart()).toBe(null);
    });

    it('S1-6: VERIFY không đọc được bảng migration: không trả quyền, chạy lại thì xong', async () => {
      const table = sql`drizzle.__drizzle_migrations`;
      const owner = sql.identifier(testDb.ownerRole);
      const dir = await migrationsWith(
        `REVOKE SELECT ON drizzle.__drizzle_migrations FROM "${testDb.ownerRole}";`,
      );
      try {
        expect(await failureOf(() => migrate(dir))).toBe('VERIFY 42501');
        expect(await appStart()).toBe('42501');
      } finally {
        await testDb.owner.db.execute(sql`GRANT SELECT ON ${table} TO ${owner}`);
      }
      expect(await failureOf(() => migrate(dir))).toBe(null);
      expect(await appStart()).toBe(null);
    });
  });

  describe('S2: bảng phân vùng của hàng đợi', () => {
    const createQueue = (name: string, partition: boolean) =>
      testDb.owner.db.execute(
        sql`SELECT pgboss.create_queue(${name}, ${JSON.stringify({ policy: 'standard', partition })}::jsonb)`,
      );
    /** The new index of version 49, on the common table and on each partition. */
    const ALL_GROUP_INDEXES = [
      `${TABLE_OF_OTHER}_i18 true`,
      `${TABLE_OF_PART}_i18 true`,
      'job_common_i18 true',
    ];
    const renameQueue = (from: string, to: string) =>
      testDb.owner.db.execute(sql.raw(`ALTER TABLE pgboss.${from} RENAME TO ${to}`));
    /** The kind of lock that the command waits for, on this table. */
    const waitingModes = (table: string) =>
      linesOf(
        testDb.owner.db,
        sql`SELECT l.mode FROM pg_locks l WHERE l.relation = ${table}::regclass AND NOT l.granted`,
      );
    const setTable = (table: string) => (db: DbHandle['db']) =>
      db.execute(sql`UPDATE pgboss.queue SET table_name = ${table} WHERE name = 't12_part'`);

    beforeAll(async () => {
      await createQueue('t12_plain', false);
      await createQueue('t12_part', true);
      await createQueue('t12_other', true);
    }, 60_000);

    it('S2-1: 48 lên 49: chỉ mục mới có cả ở phân vùng', async () => {
      const { db } = testDb.owner;
      await rollbackBoss();
      expect(await linesOf(db, GROUP_INDEXES)).toEqual([]);
      expect(await failureOf(migrate)).toBe(null);
      expect(await linesOf(db, BOSS_VERSION)).toEqual(['49']);
      expect(await linesOf(db, GROUP_INDEXES)).toEqual(ALL_GROUP_INDEXES);
    });

    it('S2-2: tên bảng không đúng của hàng đợi: dừng trước lệnh con, dữ liệu y nguyên, không trả quyền', async () => {
      const { db } = testDb.owner;
      await rollbackBoss();
      const original = await linesOf(db, QUEUES);
      const repair = async () => {
        await db.execute(sql`DELETE FROM pgboss.queue WHERE name IN ('t12_missing', ${'t12\\x'})`);
        await db.execute(sql`UPDATE pgboss.queue SET partition = true WHERE name = 't12_part'`);
        await setTable(TABLE_OF_PART)(db);
        await db.execute(
          sql`UPDATE pgboss.queue SET table_name = ${TABLE_OF_OTHER} WHERE name = 't12_other'`,
        );
        await db.execute(sql`DROP TABLE IF EXISTS ${sql.raw(`pgboss.${TABLE_OF_MISSING}`)}`);
      };
      const insert = (name: string, table: string) => (appDb: DbHandle['db']) =>
        appDb.execute(sql`
          INSERT INTO pgboss.queue (name, policy, retry_limit, retry_delay, retry_backoff,
            expire_seconds, retention_seconds, deletion_seconds, partition, table_name)
          SELECT ${name}, policy, retry_limit, retry_delay, retry_backoff,
            expire_seconds, retention_seconds, deletion_seconds, partition, ${table}
          FROM pgboss.queue WHERE name = 't12_part'
        `);
      const spoils: [string, (appDb: DbHandle['db']) => PromiseLike<unknown>][] = [
        ['có câu lệnh trong tên', setTable('job (name); DROP TABLE pgboss.job_common CASCADE; --')],
        ['bảng có thật, sai dạng', setTable('job_common')],
        ['đúng dạng, của hàng đợi khác', setTable(TABLE_OF_OTHER)],
        [
          // Both tables are partitions, and each has a row. Only the names of the queues are wrong.
          'hai hàng đợi tráo bảng của nhau',
          (appDb) =>
            appDb.execute(sql`
              UPDATE pgboss.queue
              SET table_name = CASE name WHEN 't12_part' THEN ${TABLE_OF_OTHER} ELSE ${TABLE_OF_PART} END
              WHERE name IN ('t12_part', 't12_other')
            `),
        ],
        ['đúng tên, không có bảng', insert('t12_missing', TABLE_OF_MISSING)],
        [
          'đúng tên, bảng không gắn vào pgboss.job',
          async (appDb) => {
            await db.execute(
              sql`CREATE TABLE ${sql.raw(`pgboss.${TABLE_OF_MISSING}`)} (id integer)`,
            );
            await insert('t12_missing', TABLE_OF_MISSING)(appDb);
          },
        ],
        [
          'phân vùng có thật mà hàng đợi ghi là không có',
          (appDb) =>
            appDb.execute(sql`UPDATE pgboss.queue SET partition = false WHERE name = 't12_part'`),
        ],
        ['dấu gạch ngược trong tên hàng đợi', insert('t12\\x', TABLE_OF_PART)],
      ];
      const results: string[] = [];
      for (const [name, spoil] of spoils) {
        // As the application, which has the right to write this table until the command starts.
        await spoil(app.db);
        const before = await linesOf(db, QUEUES);
        const failure = await failureOf(migrate);
        const isSame = JSON.stringify(await linesOf(db, QUEUES)) === JSON.stringify(before);
        const [version] = await linesOf(db, BOSS_VERSION);
        results.push([name, failure, version, isSame, await appStart()].join(' | '));
        await repair();
        expect(await linesOf(db, QUEUES)).toEqual(original);
        // Gives the rights back for the next one, without the upgrade.
        await applyAppGrants(db, testDb.role);
      }
      expect(results).toEqual(
        spoils.map(([name]) => `${name} | BOSS_MIGRATE QUEUE_UNSAFE | 48 | true | 42501`),
      );
      expect(await failureOf(migrate)).toBe(null);
      expect(await appStart()).toBe(null);
    });

    it.each(['read committed', 'repeatable read'])(
      'S2-3: còn một lượt ghi chưa xong, chủ CSDL mặc định %s: chờ rồi mới kiểm, và thấy lượt ghi đó',
      async (isolation) => {
        const { db } = testDb.owner;
        const owner = `"${testDb.ownerRole}"`;
        await testDb.admin(
          `ALTER ROLE ${owner} SET default_transaction_isolation = '${isolation}'`,
        );
        let running: Promise<string | null> | undefined;
        try {
          await app.db.transaction(async (tx) => {
            await setTable('job_common')(tx);
            running = failureOf(migrate);
            await waitForRow(waitersFor('pgboss.queue'));
          });
          expect(await running).toBe('BOSS_MIGRATE QUEUE_UNSAFE');
        } finally {
          await testDb.admin(`ALTER ROLE ${owner} RESET default_transaction_isolation`);
          await setTable(TABLE_OF_PART)(db);
        }
        expect(await failureOf(migrate)).toBe(null);
      },
    );

    it('K6: còn phiên đang dựng chỉ mục: chờ xong rồi mới chạy lệnh con', async () => {
      const { db } = testDb.owner;
      await rollbackBoss();
      let running: Promise<string | null> | undefined;
      await db.transaction(async (tx) => {
        // The lock that CREATE INDEX CONCURRENTLY holds.
        await tx.execute(sql`LOCK TABLE pgboss.job_common IN SHARE UPDATE EXCLUSIVE MODE`);
        running = failureOf(migrate);
        await waitForRow(waitersFor('pgboss.job_common'));
        expect(await waitingModes('pgboss.job_common')).toEqual(['ShareRowExclusiveLock']);
        expect(await linesOf(db, BOSS_VERSION)).toEqual(['48']);
      });
      expect(await running).toBe(null);
      expect(await linesOf(db, BOSS_VERSION)).toEqual(['49']);
      expect(await linesOf(db, GROUP_INDEXES)).toEqual(ALL_GROUP_INDEXES);
    });

    it('G4: còn phiên giữ khóa ở riêng bảng cha pgboss.job: chờ xong rồi mới chạy tiếp', async () => {
      const { db } = testDb.owner;
      let running: Promise<string | null> | undefined;
      await db.transaction(async (tx) => {
        await tx.execute(sql`LOCK TABLE ONLY pgboss.job IN SHARE UPDATE EXCLUSIVE MODE`);
        running = failureOf(migrate);
        await waitForRow(waitersFor('pgboss.job'));
        expect(await waitingModes('pgboss.job')).toEqual(['ShareRowExclusiveLock']);
      });
      expect(await running).toBe(null);
    });

    it('G2: ở 48 có phân vùng mà mất bảng queue: QUEUE_UNSAFE, chưa chạy lệnh con; trả lại thì xong', async () => {
      const { db } = testDb.owner;
      await rollbackBoss();
      await renameQueue('queue', 'queue_away');
      try {
        expect(await failureOf(migrate)).toBe('BOSS_MIGRATE QUEUE_UNSAFE');
        expect(await linesOf(db, BOSS_VERSION)).toEqual(['48']);
        expect(await linesOf(db, GROUP_INDEXES)).toEqual([]);
        expect(await appStart()).toBe('42501');
      } finally {
        await renameQueue('queue_away', 'queue');
      }
      expect(await failureOf(migrate)).toBe(null);
      expect(await linesOf(db, BOSS_VERSION)).toEqual(['49']);
      expect(await linesOf(db, GROUP_INDEXES)).toEqual(ALL_GROUP_INDEXES);
      expect(await appStart()).toBe(null);
    });

    it('G2: mất bảng queue mà phiên khác giữ một bảng còn lại: chờ khóa đó rồi mới từ chối', async () => {
      await renameQueue('queue', 'queue_away');
      try {
        let running: Promise<string | null> | undefined;
        await testDb.owner.db.transaction(async (tx) => {
          await tx.execute(sql`LOCK TABLE pgboss.job_common IN SHARE UPDATE EXCLUSIVE MODE`);
          running = failureOf(migrate);
          await waitForRow(waitersFor('pgboss.job_common'));
          expect(await waitingModes('pgboss.job_common')).toEqual(['ShareRowExclusiveLock']);
        });
        expect(await running).toBe('BOSS_MIGRATE QUEUE_UNSAFE');
      } finally {
        await renameQueue('queue_away', 'queue');
      }
      expect(await failureOf(migrate)).toBe(null);
    });

    it('G7: phiên khác lấy khóa ngược thứ tự: PostgreSQL phá vòng chờ, không trả quyền, chạy lại thì xong', async () => {
      const { db } = testDb.owner;
      const tables = await linesOf(
        db,
        sql`
          SELECT row_number() OVER (ORDER BY c.oid) + 1000 AS place, c.relname FROM pg_class c
          WHERE c.relnamespace = 'pgboss'::regnamespace AND c.relkind IN ('r', 'p')
        `,
      );
      const nameOf = (line: string) => `pgboss.${line.split(' ')[1]!}`;
      const [first, last] = [nameOf(tables[0]!), nameOf(tables.at(-1)!)];
      const lock = (table: string) => sql.raw(`LOCK TABLE ONLY ${table} IN ROW EXCLUSIVE MODE`);
      const other = await testDb.openAdmin();
      const owner = `"${testDb.ownerRole}"`;
      // A session looks for a cycle once, when it has waited this long, and gives up if it finds one.
      // So the command looks when the cycle is there, and the other session long after that.
      await testDb.admin(`ALTER ROLE ${owner} SET deadlock_timeout = '5s'`);
      let running: Promise<string | null> | undefined;
      let otherCode: string | null = null;
      try {
        await other.db.transaction(async (tx) => {
          await tx.execute(sql`SET LOCAL deadlock_timeout = '40s'`);
          await tx.execute(lock(last));
          running = failureOf(migrate);
          await waitForRow(waitersFor(last));
          otherCode = await sqlCodeOf(() => tx.transaction((inner) => inner.execute(lock(first))));
        });
      } finally {
        await testDb.admin(`ALTER ROLE ${owner} RESET deadlock_timeout`);
      }
      // One of the two has to give up. On a very slow machine it can be the other session, and then
      // the command goes on to its end.
      const result = [await running, otherCode, await appStart()];
      expect(result).toEqual(
        otherCode === null ? ['BOSS_MIGRATE 40P01', null, '42501'] : [null, '40P01', null],
      );
      expect(await failureOf(migrate)).toBe(null);
      expect(await appStart()).toBe(null);
    });
  });

  describe('S4: việc dựng chỉ mục còn chờ', () => {
    it.each(['pending', 'in_progress', 'failed', 'rejected'])(
      'S4-1: ở 49 mà còn việc %s: BOSS_DOCTOR BUILDING, không trả quyền, không chạy câu lệnh trong bảng',
      async (status) => {
        const { db } = testDb.owner;
        const [definition] = (await linesOf(
          db,
          sql`SELECT pg_get_indexdef('pgboss.job_common_i18'::regclass) AS definition`,
        )) as [string];
        const setStatus = (value: string) =>
          db.execute(sql`UPDATE pgboss.bam SET status = ${value} WHERE name = 't12_build'`);
        // The application can write this table.
        await app.db.execute(sql`
          INSERT INTO pgboss.bam (name, version, status, table_name, command)
          VALUES ('t12_build', 49, ${status}, 'job_common', ${definition})
        `);
        try {
          // The index is there, so `doctor` finds nothing wrong.
          expect(await failureOf(migrate)).toBe('BOSS_DOCTOR BUILDING');
          expect(await appStart()).toBe('42501');

          await db.execute(sql`DROP INDEX pgboss.job_common_i18`);
          try {
            expect(await failureOf(migrate)).toBe('BOSS_DOCTOR BUILDING');
            expect(
              await linesOf(db, sql`SELECT status FROM pgboss.bam WHERE name = 't12_build'`),
            ).toEqual([status]);
            // The statement in the row did not run.
            expect(
              await linesOf(
                db,
                sql`SELECT to_regclass('pgboss.job_common_i18') IS NULL AS missing`,
              ),
            ).toEqual(['true']);
            await setStatus('completed');
            expect(await failureOf(migrate)).toBe('BOSS_DOCTOR DRIFT');
          } finally {
            await db.execute(sql.raw(definition));
          }
          expect(await failureOf(migrate)).toBe(null);
          expect(await appStart()).toBe(null);
        } finally {
          await db.execute(sql`DELETE FROM pgboss.bam WHERE name = 't12_build'`);
        }
      },
    );
  });
});
