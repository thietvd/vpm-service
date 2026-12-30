import { sql } from 'drizzle-orm';
import { getRollbackPlans } from 'pg-boss';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { migrateDatabase } from '../../src/cli/migrate.js';
import type { DbHandle } from '../../src/db/client.js';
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

const WAITING_BAM = sql`SELECT name, status FROM pgboss.bam WHERE status <> 'completed'`;
const BOSS_VERSION = sql`SELECT version FROM pgboss.version`;
const GROUP_INDEX = sql`
  SELECT c.relname, i.indisvalid
  FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
  WHERE c.relnamespace = 'pgboss'::regnamespace AND c.relname LIKE '%\\_i18'
`;

describe.skipIf(!HAS_POSTGRES)('Lệnh migrate trên PostgreSQL', { timeout: 120_000 }, () => {
  let testDb: AppRoleDb;
  let app: DbHandle;
  const removals: (() => Promise<void>)[] = [];

  beforeAll(async () => {
    testDb = await createAppRoleDb();
    await migrateDatabase({ url: testDb.ownerUrl, appRole: testDb.role });
    app = await testDb.openApp({ bossMigrate: false });
  }, 60_000);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await testDb?.cleanup();
    await Promise.all(removals.map((remove) => remove()));
  }, 60_000);

  async function migrationsWith(statement: string): Promise<string> {
    const extra = await buildMigrationsDirWith(statement);
    removals.push(() => extra.remove());
    return extra.dir;
  }

  describe('T12-07: vai trò không hợp lệ', () => {
    let migrationsDir: string;

    beforeAll(async () => {
      migrationsDir = await migrationsWith('CREATE TABLE t12_extra (id integer);');
    }, 60_000);

    /** What must stay as it is: every right, the migrations that wait, and the tables. */
    async function stateOf() {
      const { db } = testDb.owner;
      return {
        access: await accessListsOf(db),
        applied: await linesOf(db, sql`SELECT count(*)::int FROM drizzle.__drizzle_migrations`),
        extra: await linesOf(
          db,
          sql`SELECT to_regclass('public.t12_extra') IS NOT NULL AS present`,
        ),
        appReads: await sqlCodeOf(() => app.pendingMigrations()),
      };
    }

    const role = () => `"${testDb.role}"`;
    const owner = () => `"${testDb.ownerRole}"`;
    const cases: [string, string, () => string, () => string][] = [
      [
        'thiếu vai trò',
        'ROLE APP_ROLE_MISSING',
        () => `ALTER ROLE ${role()} RENAME TO "${testDb.role}_x"`,
        () => `ALTER ROLE "${testDb.role}_x" RENAME TO ${role()}`,
      ],
      ...['SUPERUSER', 'CREATEDB', 'CREATEROLE', 'REPLICATION', 'BYPASSRLS'].map(
        (flag): [string, string, () => string, () => string] => [
          flag,
          'ROLE APP_ROLE_UNSAFE',
          () => `ALTER ROLE ${role()} ${flag}`,
          () => `ALTER ROLE ${role()} NO${flag}`,
        ],
      ),
      [
        'thành viên của chủ CSDL',
        'ROLE APP_ROLE_UNSAFE',
        () => `GRANT ${owner()} TO ${role()}`,
        () => `REVOKE ${owner()} FROM ${role()}`,
      ],
      [
        'thành viên của vai trò khác',
        'ROLE APP_ROLE_UNSAFE',
        () => `GRANT pg_read_all_data TO ${role()}`,
        () => `REVOKE pg_read_all_data FROM ${role()}`,
      ],
      [
        'PUBLIC đọc được bảng migration',
        'ROLE APP_ROLE_UNSAFE',
        () => 'GRANT SELECT ON drizzle.__drizzle_migrations TO PUBLIC',
        () => 'REVOKE SELECT ON drizzle.__drizzle_migrations FROM PUBLIC',
      ],
      [
        'PUBLIC ghi được hàng đợi',
        'ROLE APP_ROLE_UNSAFE',
        () => 'GRANT INSERT ON pgboss.queue TO PUBLIC',
        () => 'REVOKE INSERT ON pgboss.queue FROM PUBLIC',
      ],
    ];

    it.each(cases)(
      'T12-07: %s thì dừng với %s, không đổi quyền, không chạy migration',
      async (_name, expected, spoil, repair) => {
        const before = await stateOf();
        expect(before.extra).toEqual(['false']);
        expect(before.appReads).toBe(null);

        await testDb.admin(spoil());
        let failure: string | null;
        try {
          failure = await failureOf(() =>
            migrateDatabase({ url: testDb.ownerUrl, appRole: testDb.role, migrationsDir }),
          );
        } finally {
          await testDb.admin(repair());
        }
        expect(failure).toBe(expected);
        expect(await stateOf()).toEqual(before);
      },
    );

    const INVOKER = 'WITH (security_invoker = true)';
    /** What the view shows, and a write through it that the application may not do on `drizzle`. */
    const VIEW_OF = {
      'hàng đợi': ['pgboss.queue', 'UPDATE t12_view SET table_name = table_name'],
      'bảng migration': ['drizzle.__drizzle_migrations', 'UPDATE t12_view SET hash = hash'],
    } as const;
    const READ = 'SELECT count(*) FROM t12_view';
    it.each(
      Object.entries(VIEW_OF).flatMap(([name, [table, write]]) => [
        [name, 'quyền cấp thẳng', table, '', write, 'ALL', ':app', 'GRANTS APP_ROLE_UNSAFE'],
        [name, 'quyền ghi của PUBLIC', table, '', write, 'ALL', 'PUBLIC', 'ROLE APP_ROLE_UNSAFE'],
        [name, 'quyền đọc của PUBLIC', table, '', READ, 'SELECT', 'PUBLIC', 'ROLE APP_ROLE_UNSAFE'],
        // Such a view reads with the rights of the application, which are gone after the step ROLE.
        [name, 'security_invoker', table, INVOKER, READ, 'SELECT', 'PUBLIC', null],
      ]),
    )(
      'F1: view của chủ trên %s, %s: ứng dụng dùng được thì lệnh dừng đúng bước',
      async (_name, _right, table, option, use, right, who, expected) => {
        const { db } = testDb.owner;
        const useAsApp = () => sqlCodeOf(() => app.db.execute(sql.raw(use)));
        await db.execute(sql.raw(`CREATE VIEW t12_view ${option} AS SELECT * FROM ${table}`));
        try {
          expect(await useAsApp()).toBe('42501');
          await db.execute(
            sql.raw(`GRANT ${right} ON t12_view TO ${who === ':app' ? role() : who}`),
          );
          expect(await useAsApp()).toBe(null);
          expect(
            await failureOf(() => migrateDatabase({ url: testDb.ownerUrl, appRole: testDb.role })),
          ).toBe(expected);
          // Before the step ROLE nothing has changed, after it the application cannot start.
          expect(await sqlCodeOf(() => app.pendingMigrations())).toBe(
            expected?.startsWith('GRANTS') ? '42501' : null,
          );
        } finally {
          await db.execute(sql`DROP VIEW t12_view`);
          await migrateDatabase({ url: testDb.ownerUrl, appRole: testDb.role });
        }
      },
    );

    it('F1: CSDL trống có quyền mặc định: dừng trước khi tạo bảng migration', async () => {
      const own = await createAppRoleDb();
      const migrate = () => migrateDatabase({ url: own.ownerUrl, appRole: own.role });
      const change = (action: string) =>
        own.admin(`ALTER DEFAULT PRIVILEGES FOR ROLE "${own.ownerRole}" ${action}`);
      const table = sql`SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS present`;
      try {
        for (const who of [`"${own.role}"`, 'PUBLIC']) {
          await change(`GRANT SELECT ON TABLES TO ${who}`);
          expect(await failureOf(migrate)).toBe('ROLE APP_ROLE_UNSAFE');
          expect(await linesOf(own.owner.db, table)).toEqual(['false']);
          await change(`REVOKE SELECT ON TABLES FROM ${who}`);
        }
        expect(await failureOf(migrate)).toBe(null);
        expect(await linesOf(own.owner.db, table)).toEqual(['true']);
      } finally {
        await own.cleanup();
      }
    });

    it('T12-07: vai trò đúng lại thì chạy được migration còn thiếu', async () => {
      const own = await createAppRoleDb();
      try {
        await migrateDatabase({ url: own.ownerUrl, appRole: own.role });
        await migrateDatabase({ url: own.ownerUrl, appRole: own.role, migrationsDir });
        expect(
          await linesOf(own.owner.db, sql`SELECT to_regclass('public.t12_extra') IS NOT NULL AS x`),
        ).toEqual(['true']);
      } finally {
        await own.cleanup();
      }
    });
  });

  it('T12-10: nâng pg-boss từ 48 lên 49 tại chỗ, thiếu chỉ mục ở 49 thì dừng và không cấp quyền', async () => {
    const { db } = testDb.owner;
    const migrate = () => migrateDatabase({ url: testDb.ownerUrl, appRole: testDb.role });
    try {
      await db.execute(sql.raw(getRollbackPlans('pgboss', 49)));
      expect(await linesOf(db, BOSS_VERSION)).toEqual(['48']);
      expect(await linesOf(db, GROUP_INDEX)).toEqual([]);

      expect(await failureOf(migrate)).toBe(null);
      expect(await linesOf(db, BOSS_VERSION)).toEqual(['49']);
      expect(await linesOf(db, GROUP_INDEX)).toEqual(['job_common_i18 true']);
      expect(await linesOf(db, WAITING_BAM)).toEqual([]);
      expect(await sqlCodeOf(() => prepareDb(app, false))).toBe(null);

      await db.execute(sql`DROP INDEX pgboss.job_common_i18`);
      expect(await failureOf(migrate)).toBe('BOSS_DOCTOR DRIFT');
      expect(await linesOf(db, BOSS_VERSION)).toEqual(['49']);
      expect(await sqlCodeOf(() => prepareDb(app, false))).toBe('42501');
    } finally {
      await db.execute(sql`UPDATE pgboss.version SET version = 49`);
      await db.execute(sql.raw(getRollbackPlans('pgboss', 49)));
      await migrate();
    }
  });

  describe('Hỏng giữa chừng', () => {
    let divideByZero: string;
    let indexDefinition: string;

    beforeAll(async () => {
      divideByZero = await migrationsWith('SELECT 1 / 0;');
      [indexDefinition] = (await linesOf(
        testDb.owner.db,
        sql`SELECT pg_get_indexdef('pgboss.job_common_i18'::regclass) AS definition`,
      )) as [string];
    }, 60_000);

    /** How to make each step fail by the state of the database alone. */
    const failures: {
      expected: string;
      dir?: () => string;
      spoil?: string;
      repair?: () => string;
      /** The command of pg-boss that fails, and where it says why. */
      child?: ['migrate' | 'doctor', 'stdout' | 'stderr'];
    }[] = [
      { expected: 'MIGRATE 22012', dir: () => divideByZero },
      {
        // Without the version table, pg-boss installs itself again and meets its own objects.
        expected: 'BOSS_MIGRATE EXIT_1',
        child: ['migrate', 'stderr'],
        spoil: 'ALTER TABLE pgboss.version RENAME TO version_away',
        repair: () => 'ALTER TABLE pgboss.version_away RENAME TO version',
      },
      {
        expected: 'BOSS_DOCTOR DRIFT',
        child: ['doctor', 'stdout'],
        spoil: 'DROP INDEX pgboss.job_common_i18',
        repair: () => indexDefinition,
      },
      {
        // Here `doctor` cannot read the queues. The check before pg-boss does not need this column.
        expected: 'BOSS_DOCTOR DRIFT',
        child: ['doctor', 'stderr'],
        spoil: 'ALTER TABLE pgboss.queue RENAME COLUMN policy TO policy_away',
        repair: () => 'ALTER TABLE pgboss.queue RENAME COLUMN policy_away TO policy',
      },
      {
        expected: 'BOSS_MIGRATE QUEUE_UNSAFE',
        spoil: 'ALTER TABLE pgboss.queue RENAME TO queue_away',
        repair: () => 'ALTER TABLE pgboss.queue_away RENAME TO queue',
      },
      {
        expected: 'GRANTS 42P01',
        spoil: 'ALTER TABLE public.audit_log RENAME TO audit_log_away',
        repair: () => 'ALTER TABLE public.audit_log_away RENAME TO audit_log',
      },
    ];

    const titled = failures.map((failure) => ({
      ...failure,
      title: [failure.expected, ...(failure.child ?? [])].join(' '),
    }));

    async function runFailing(failure: (typeof failures)[number], check: () => Promise<void>) {
      const { db } = testDb.owner;
      if (failure.spoil !== undefined) {
        await db.execute(sql.raw(failure.spoil));
      }
      try {
        const result = await runCommand({
          url: testDb.ownerUrl,
          appRole: testDb.role,
          ...(failure.dir ? { migrationsDir: failure.dir() } : {}),
        });
        await check();
        return result;
      } finally {
        if (failure.repair) {
          await db.execute(sql.raw(failure.repair()));
        }
      }
    }

    it.each(titled)(
      'T12-16: $title thì thoát 1, ứng dụng không khởi động được cho tới khi chạy lại xong',
      async (failure) => {
        const ready = async () => sqlCodeOf(() => prepareDb(app, false));
        expect(await ready()).toBe(null);

        const result = await runFailing(failure, async () => {
          expect(await testDb.owner.pendingMigrations()).toBe(0);
          expect(await ready()).toBe('42501');
        });
        expectSafe(result.code === 1, 'lệnh hỏng phải thoát 1');
        expectSafe(
          result.output === `${failure.expected}\n`,
          'phải in đúng tên bước và mã của bước hỏng',
        );

        const again = await runCommand({ url: testDb.ownerUrl, appRole: testDb.role });
        expectSafe(again.code === 0 && again.output === 'Database ready\n', 'chạy lại phải xong');
        expect(await ready()).toBe(null);
      },
    );

    it.each(titled)(
      'T12-17: $title không in mật khẩu, địa chỉ, câu SQL hay đầu ra của lệnh con',
      async (failure) => {
        const { output } = await runFailing(failure, async () => {
          // Without an output there, the case would prove nothing.
          if (failure.child) {
            const [name, stream] = failure.child;
            const result = await runPgBossCli(name, testDb.ownerUrl);
            expectSafe(result.code === 1 && result[stream] !== '', 'lệnh con phải in lý do hỏng');
          }
        });
        await migrateDatabase({ url: testDb.ownerUrl, appRole: testDb.role });
        // Equal to the step and the code: there is room for nothing else.
        expectSafe(output === `${failure.expected}\n`, 'đầu ra chỉ được có tên bước và mã');
      },
    );

    it('T12-17: sai mật khẩu chỉ in ROLE 28P01', async () => {
      const url = new URL(testDb.ownerUrl);
      url.password = 'sai-mat-khau';
      const result = await runCommand({ url: url.toString(), appRole: testDb.role });
      expectSafe(result.code === 1, 'sai mật khẩu phải thoát 1');
      expectSafe(result.output === 'ROLE 28P01\n', 'đầu ra chỉ được có tên bước và mã');
    });
  });
});
