import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { getRollbackPlans } from 'pg-boss';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { migrateDatabase } from '../../src/cli/migrate.js';
import type { DbHandle } from '../../src/db/client.js';
import { openMigrateConnection } from '../../src/db/migrate-connection.js';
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
import { failureOf, runCommand } from '../helpers/run-migrate.js';

/** 'j' and the SHA-224 of the name of the queue, as `create_queue` of pg-boss makes it. */
const TABLE_OF_PART = 'jfd054f32fc46c29ab34f00c0199254355b94cc5386dcaa89a09836aa';
const TABLE_OF_OTHER = 'j9b17b0a06699c6fad348d64627447ae89114f2b7a15d9691de1e8367';

const BOSS_VERSION = sql`SELECT version FROM pgboss.version`;
const GROUP_INDEXES = sql`
  SELECT c.relname, i.indisvalid
  FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
  WHERE c.relnamespace = 'pgboss'::regnamespace AND c.relname LIKE '%\\_i18'
`;
const QUEUES = sql`SELECT name, partition, table_name FROM pgboss.queue`;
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
  /** `null` when the application may start. */
  const appStart = () => sqlCodeOf(() => prepareDb(app, false));

  async function migrationsWith(statement: string): Promise<string> {
    const extra = await buildMigrationsDirWith(statement);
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

  const rollbackBoss = () => testDb.owner.db.execute(sql.raw(getRollbackPlans('pgboss', 49)));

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
        expect(await linesOf(db, LAST_MIGRATION)).not.toEqual([lastMigration]);
        expect(await appStart()).toBe(null);
      } finally {
        await db.execute(sql`DROP TABLE t12_once`);
      }
    });

    it('S1-3: mất kết nối khi đang rảnh: dừng cả lệnh con, không trả quyền, chỉ in một dòng', async () => {
      const { db } = testDb.owner;
      let running: ReturnType<typeof runCommand> | undefined;
      await db.transaction(async (tx) => {
        // pg-boss reads this table first, so its command waits here and the lock connection is idle.
        await tx.execute(sql`LOCK TABLE pgboss.version IN ACCESS EXCLUSIVE MODE`);
        let result: Awaited<ReturnType<typeof runCommand>> | undefined;
        running = runCommand(command()).then((ended) => (result = ended));
        await waitForRow(waitersFor('pgboss.version'));
        await cutLockHolder();
        await vi.waitFor(
          () => expectSafe(result !== undefined, 'lệnh phải dừng trong khi lệnh con còn chờ'),
          { timeout: 5_000 },
        );
        expectSafe(
          result!.code === 1 && result!.output === 'BOSS_MIGRATE LOCK_LOST\n',
          'chỉ được in BOSS_MIGRATE LOCK_LOST',
        );
      });
      await running;
      expect(await appStart()).toBe('42501');
      expect(await failureOf(migrate)).toBe(null);
      expect(await appStart()).toBe(null);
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
      const cli = createRequire(import.meta.url).resolve('pg-boss/dist/cli.js');
      const run = () =>
        new Promise<boolean>((resolve) => {
          execFile(
            process.execPath,
            [cli, 'migrate'],
            { env: { PGBOSS_DATABASE_URL: testDb.ownerUrl } },
            (err) => resolve(err === null),
          );
        });
      await rollbackBoss();
      const ended = await Promise.all([run(), run()]);
      expect(ended).toContain(true);
      expect(await linesOf(db, BOSS_VERSION)).toEqual(['49']);
      expect(await failureOf(migrate)).toBe(null);
      expect(await linesOf(db, BOSS_VERSION)).toEqual(['49']);
      expect(await linesOf(db, GROUP_INDEXES)).toEqual(['job_common_i18 true']);
    });

    it('S1-5: VERIFY PENDING: không trả quyền, chạy lại thì xong', async () => {
      const dir = await migrationsWith('SELECT 1;');
      const path = join(dir, 'meta', '_journal.json');
      const journal = JSON.parse(await readFile(path, 'utf8')) as { entries: { when: number }[] };
      // Drizzle skips a migration that is older than the last one it ran.
      journal.entries.at(-1)!.when = journal.entries.at(-2)!.when - 1;
      await writeFile(path, JSON.stringify(journal), 'utf8');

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
      expect(await linesOf(db, GROUP_INDEXES)).toEqual([
        `${TABLE_OF_OTHER}_i18 true`,
        `${TABLE_OF_PART}_i18 true`,
        'job_common_i18 true',
      ]);
    });

    it('S2-2: tên bảng không đúng của hàng đợi: dừng trước lệnh con, dữ liệu y nguyên, không trả quyền', async () => {
      const { db } = testDb.owner;
      await rollbackBoss();
      const repair = async () => {
        await db.execute(sql`DELETE FROM pgboss.queue WHERE name IN ('t12_missing', ${'t12\\x'})`);
        await setTable(TABLE_OF_PART)(db);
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
          'đúng tên, không có bảng',
          // The SHA-224 of 't12_missing'.
          insert('t12_missing', 'j8121e820d9fd3ce23ff06db70fe10d2d430229c2209e25609de5102d'),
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
        // Gives the rights back for the next one, without the upgrade.
        await db.execute(
          sql`GRANT INSERT, UPDATE ON pgboss.queue TO ${sql.identifier(testDb.role)}`,
        );
      }
      expect(results).toEqual(
        spoils.map(([name]) => `${name} | BOSS_MIGRATE QUEUE_UNSAFE | 48 | true | 42501`),
      );
      expect(await failureOf(migrate)).toBe(null);
      expect(await appStart()).toBe(null);
    });

    it('S2-3: còn một lượt ghi chưa xong: chờ rồi mới kiểm', async () => {
      const { db } = testDb.owner;
      let running: Promise<string | null> | undefined;
      try {
        await app.db.transaction(async (tx) => {
          await setTable('job_common')(tx);
          running = failureOf(migrate);
          await waitForRow(waitersFor('pgboss.queue'));
        });
        expect(await running).toBe('BOSS_MIGRATE QUEUE_UNSAFE');
      } finally {
        await setTable(TABLE_OF_PART)(db);
      }
      expect(await failureOf(migrate)).toBe(null);
    });
  });

  it('S4-1: ở 49 mà còn việc dựng chỉ mục: BOSS_DOCTOR BUILDING, không trả quyền, không chạy câu lệnh trong bảng', async () => {
    const { db } = testDb.owner;
    const [definition] = await linesOf(
      db,
      sql`SELECT pg_get_indexdef('pgboss.job_common_i18'::regclass) AS definition`,
    );
    const statuses = sql`SELECT status FROM pgboss.bam WHERE name = 't12_build'`;
    await db.execute(sql`DROP INDEX pgboss.job_common_i18`);
    // The application can write this table.
    await app.db.execute(sql`
      INSERT INTO pgboss.bam (name, version, status, table_name, command)
      VALUES ('t12_build', 49, 'pending', 'job_common', ${definition!})
    `);
    try {
      expect(await failureOf(migrate)).toBe('BOSS_DOCTOR BUILDING');
      expect(await appStart()).toBe('42501');
      expect(await linesOf(db, statuses)).toEqual(['pending']);

      // The build is there, and its row still says that it failed.
      await db.execute(sql.raw(definition!));
      await db.execute(sql`UPDATE pgboss.bam SET status = 'failed' WHERE name = 't12_build'`);
      expect(await failureOf(migrate)).toBe('BOSS_DOCTOR BUILDING');
      await db.execute(sql`UPDATE pgboss.bam SET status = 'completed' WHERE name = 't12_build'`);
      expect(await failureOf(migrate)).toBe(null);
      expect(await appStart()).toBe(null);
    } finally {
      await db.execute(sql`DELETE FROM pgboss.bam WHERE name = 't12_build'`);
    }
  });
});
