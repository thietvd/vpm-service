import { sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { migrateDatabase } from '../../src/cli/migrate.js';
import {
  APPEND_ONLY_TABLES,
  APP_ROLE,
  AppRoleError,
  applyAppGrants,
  assertAppRole,
  assertNoExtraRights,
  markNotReady,
} from '../../src/db/app-grants.js';
import { createDb, type Db, type DbHandle } from '../../src/db/client.js';
import {
  accessListsOf,
  createAppRoleDb,
  HAS_POSTGRES,
  linesOf,
  sqlCodeOf,
  type AppRoleDb,
} from '../helpers/app-role.js';
import { pgUrlOf } from '../helpers/pg-url.js';

/** Schemas that a person made. All others belong to PostgreSQL. */
const OWN_SCHEMA = sql`n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'`;

/**
 * What is granted to the role itself, on every object, as `kind name privilege`. An object without an
 * access list has the default one, which only names its owner and `PUBLIC`.
 */
function directGrants(db: Db, role: string): Promise<string[]> {
  return grantsTo(db, sql`(SELECT oid FROM pg_roles WHERE rolname = ${role})`);
}

const publicGrants = (db: Db): Promise<string[]> => grantsTo(db, sql`0`);

function grantsTo(db: Db, grantee: SQL): Promise<string[]> {
  return linesOf(
    db,
    sql`
      WITH acl AS (
        SELECT 'database' AS kind, 'current' AS name,
               coalesce(d.datacl, acldefault('d', d.datdba)) AS items
          FROM pg_database d WHERE d.datname = current_database()
        UNION ALL
        SELECT 'schema', n.nspname::text, coalesce(n.nspacl, acldefault('n', n.nspowner))
          FROM pg_namespace n
        UNION ALL
        SELECT CASE c.relkind WHEN 'S' THEN 'sequence' ELSE 'table' END,
               n.nspname || '.' || c.relname, c.relacl
          FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        UNION ALL
        SELECT 'column', n.nspname || '.' || c.relname || '.' || a.attname, a.attacl
          FROM pg_attribute a
          JOIN pg_class c ON c.oid = a.attrelid
          JOIN pg_namespace n ON n.oid = c.relnamespace
        UNION ALL
        SELECT 'routine', p.oid::regprocedure::text,
               coalesce(p.proacl, acldefault('f', p.proowner))
          FROM pg_proc p
      )
      SELECT acl.kind, acl.name,
             g.privilege_type || CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END
      FROM acl CROSS JOIN LATERAL aclexplode(acl.items) g
      WHERE g.grantee = ${grantee}
    `,
  );
}

/** What the role can really do, from any source, on every object that is not PostgreSQL's own. */
function effectiveRights(db: Db, role: string): Promise<string[]> {
  return linesOf(
    db,
    sql`
      SELECT 'database' AS kind, 'current' AS name, p AS privilege
        FROM unnest(ARRAY['CONNECT', 'CREATE', 'TEMPORARY']) p
        WHERE has_database_privilege(${role}, current_database(), p)
      UNION ALL
      SELECT 'schema', n.nspname::text, p
        FROM pg_namespace n, unnest(ARRAY['USAGE', 'CREATE']) p
        WHERE ${OWN_SCHEMA} AND has_schema_privilege(${role}, n.oid, p)
      UNION ALL
      SELECT 'table', n.nspname || '.' || c.relname, p
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace,
          unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN']) p
        WHERE ${OWN_SCHEMA} AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
          AND has_table_privilege(${role}, c.oid, p)
      UNION ALL
      SELECT 'column', n.nspname || '.' || c.relname, p
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace,
          unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']) p
        WHERE ${OWN_SCHEMA} AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
          AND has_any_column_privilege(${role}, c.oid, p) AND NOT has_table_privilege(${role}, c.oid, p)
      UNION ALL
      SELECT 'sequence', n.nspname || '.' || c.relname, p
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace,
          unnest(ARRAY['USAGE', 'SELECT', 'UPDATE']) p
        WHERE ${OWN_SCHEMA} AND c.relkind = 'S' AND has_sequence_privilege(${role}, c.oid, p)
      UNION ALL
      SELECT 'routine', p.oid::regprocedure::text, 'EXECUTE'
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE ${OWN_SCHEMA} AND has_function_privilege(${role}, p.oid, 'EXECUTE')
    `,
  );
}

function namesOf(db: Db, kinds: string): Promise<string[]> {
  return linesOf(
    db,
    sql`
      SELECT n.nspname || '.' || c.relname
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE ${OWN_SCHEMA} AND c.relkind::text = ANY(string_to_array(${kinds}, ','))
    `,
  );
}

/**
 * The table of section B of the plan. Every privilege is written out here on purpose, for each schema
 * by its name: an object anywhere else, or another one in `drizzle`, gets nothing.
 */
async function plannedGrants(db: Db): Promise<string[]> {
  const lines = [
    'schema public USAGE',
    'schema pgboss USAGE',
    'schema drizzle USAGE',
    'table drizzle.__drizzle_migrations SELECT',
    'table public.audit_log SELECT',
    'table public.audit_log INSERT',
  ];
  const isIn = (name: string, schemas: string[]) =>
    schemas.some((schema) => name.startsWith(`${schema}.`));
  for (const table of await namesOf(db, 'r,p,v,m,f')) {
    if (isIn(table, ['public', 'pgboss']) && table !== 'public.audit_log') {
      lines.push(
        `table ${table} SELECT`,
        `table ${table} INSERT`,
        `table ${table} UPDATE`,
        `table ${table} DELETE`,
      );
    }
  }
  for (const sequence of await namesOf(db, 'S')) {
    if (isIn(sequence, ['public', 'pgboss'])) {
      lines.push(`sequence ${sequence} USAGE`, `sequence ${sequence} SELECT`);
    }
  }
  return lines.sort();
}

/** What PostgreSQL gives to `PUBLIC` in a new database. */
async function publicDefaults(db: Db): Promise<string[]> {
  const routines = await linesOf(
    db,
    sql`
      SELECT p.oid::regprocedure::text
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE ${OWN_SCHEMA}
    `,
  );
  return [
    'database current CONNECT',
    'database current TEMPORARY',
    ...routines.map((routine) => `routine ${routine} EXECUTE`),
  ];
}

async function expectPlannedRights(db: Db, role: string): Promise<void> {
  const planned = await plannedGrants(db);
  expect(await directGrants(db, role)).toEqual(planned);
  expect(await effectiveRights(db, role)).toEqual(
    [...planned, ...(await publicDefaults(db))].sort(),
  );
}

describe('app-grants', () => {
  it('tên vai trò và danh sách bảng chỉ thêm', () => {
    expect(APP_ROLE).toBe('vpm_app');
    expect(APPEND_ONLY_TABLES).toEqual(['audit_log']);
  });

  it('tên vai trò sai dạng: ném TypeError, không gửi câu lệnh nào', async () => {
    let statements = 0;
    const count = () => {
      statements += 1;
      return Promise.resolve({ rows: [] });
    };
    const db = { execute: count, transaction: count } as unknown as Db;
    for (const name of ['', 'Vpm', '1vpm', 'vpm-app', 'vpm"', 'vpm app', 'a'.repeat(64)]) {
      for (const run of [assertAppRole, markNotReady, assertNoExtraRights, applyAppGrants]) {
        const err = await run(db, name).then(
          () => null,
          (reason: unknown) => reason,
        );
        expectSafe(err instanceof TypeError, 'tên vai trò sai dạng phải ném TypeError');
      }
    }
    expect(statements).toBe(0);
  });
});

describe.skipIf(!HAS_POSTGRES)('Quyền của vai trò ứng dụng', { timeout: 60_000 }, () => {
  let testDb: AppRoleDb;
  let app: DbHandle;

  beforeAll(async () => {
    testDb = await createAppRoleDb();
    await migrateDatabase({ url: testDb.ownerUrl, appRole: testDb.role });
    app = await testDb.openApp({ bossMigrate: false });
  }, 60_000);

  afterAll(async () => {
    await testDb?.cleanup();
  }, 60_000);

  it('T12-03: quyền cấp thẳng đúng bằng bảng đã duyệt, quyền hiệu lực chỉ hơn phần mặc định của PUBLIC', async () => {
    const tables = await namesOf(testDb.owner.db, 'r,p,v,m,f');
    for (const table of [
      'public.audit_log',
      'public.user',
      'pgboss.job',
      'drizzle.__drizzle_migrations',
    ]) {
      expect(tables).toContain(table);
    }
    await expectPlannedRights(testDb.owner.db, testDb.role);
  });

  it('T12-04: không sửa, xóa được nhật ký, không đổi được cấu trúc, không đổi được vai trò', async () => {
    await testDb.admin(`ALTER TABLE audit_log OWNER TO "${testDb.role}"`);
    const denied = [
      `UPDATE audit_log SET new_value = 'x'`,
      `DELETE FROM audit_log`,
      `TRUNCATE audit_log`,
      `ALTER TABLE audit_log DISABLE TRIGGER ALL`,
      `ALTER TABLE audit_log DISABLE TRIGGER USER`,
      `SET session_replication_role = replica`,
      `CREATE TABLE t12_new (id integer)`,
      `CREATE TABLE pgboss.t12_new (id integer)`,
      `CREATE TABLE drizzle.t12_new (id integer)`,
      `CREATE SCHEMA t12_new`,
      `ALTER TABLE "user" ADD COLUMN t12_new integer`,
      `DROP TABLE "user"`,
      `TRUNCATE "user"`,
      `DELETE FROM drizzle.__drizzle_migrations`,
      `SET ROLE "${testDb.ownerRole}"`,
    ];
    const codes: string[] = [];
    for (const statement of denied) {
      const code = await sqlCodeOf(() => app.db.execute(sql.raw(statement)));
      codes.push(`${code} ${statement}`);
    }
    expect(codes).toEqual(denied.map((statement) => `42501 ${statement}`));

    const count = sql`SELECT count(*)::int FROM audit_log`;
    expect(await linesOf(testDb.owner.db, count)).toEqual(['0']);
    const inserted = await sqlCodeOf(() =>
      app.db.execute(
        sql`INSERT INTO audit_log (entity, entity_id, at, source) VALUES ('t12', '1', now(), 'SYSTEM')`,
      ),
    );
    expect(inserted).toBe(null);
    expect(await linesOf(app.db, count)).toEqual(['1']);
  });

  it('T12-05: cấp dư rồi chạy lại thì về đúng danh sách, chạy hai lần liền ra cùng kết quả', async () => {
    const { db } = testDb.owner;
    const role = sql.identifier(testDb.role);
    const [name] = await linesOf(db, sql`SELECT quote_ident(current_database())`);
    const database = sql.raw(name!);
    const schemas = ['public', 'pgboss', 'drizzle'].map((schema) => sql.identifier(schema));
    // Not every schema has an object of every kind.
    for (const schema of schemas) {
      await db.execute(sql`CREATE TABLE ${schema}.t12_extra (id integer)`);
      await db.execute(sql`CREATE SEQUENCE ${schema}.t12_extra_seq`);
      await db.execute(
        sql`CREATE FUNCTION ${schema}.t12_extra_fn() RETURNS integer LANGUAGE sql AS 'SELECT 1'`,
      );
    }
    // One extra right for each kind of object, in each schema, that `applyAppGrants` must clean up.
    const extras = [
      sql`GRANT CONNECT ON DATABASE ${database} TO ${role}`,
      sql`GRANT TEMPORARY ON DATABASE ${database} TO ${role}`,
      sql`GRANT CREATE ON DATABASE ${database} TO ${role}`,
      sql`GRANT UPDATE (new_value) ON audit_log TO ${role}`,
      ...schemas.flatMap((schema) => [
        sql`GRANT CREATE ON SCHEMA ${schema} TO ${role}`,
        sql`GRANT ALL ON ALL TABLES IN SCHEMA ${schema} TO ${role}`,
        sql`GRANT ALL ON ALL SEQUENCES IN SCHEMA ${schema} TO ${role}`,
        sql`GRANT EXECUTE ON ALL ROUTINES IN SCHEMA ${schema} TO ${role}`,
      ]),
    ];
    try {
      const everybody = await publicGrants(db);
      expect(everybody).toContain('database current CONNECT');
      for (const extra of extras) {
        const before = await directGrants(db, testDb.role);
        await db.execute(extra);
        expect((await directGrants(db, testDb.role)).length).toBeGreaterThan(before.length);
      }

      for (let run = 1; run <= 2; run += 1) {
        await applyAppGrants(db, testDb.role);
        await expectPlannedRights(db, testDb.role);
        expect(await publicGrants(db)).toEqual(everybody);
      }
    } finally {
      for (const schema of schemas) {
        await db.execute(sql`DROP TABLE ${schema}.t12_extra`);
        await db.execute(sql`DROP SEQUENCE ${schema}.t12_extra_seq`);
        await db.execute(sql`DROP FUNCTION ${schema}.t12_extra_fn()`);
      }
    }
  });

  it('T12-06: bảng tạo sau được cấp quyền ở lần chạy kế tiếp', async () => {
    const { db } = testDb.owner;
    await db.execute(
      sql`CREATE TABLE t12_later (id integer GENERATED BY DEFAULT AS IDENTITY, note text)`,
    );
    await db.execute(sql`CREATE SEQUENCE t12_later_seq`);
    const statements = [
      sql`INSERT INTO t12_later (note) VALUES ('a')`,
      sql`SELECT nextval('t12_later_seq')`,
      sql`UPDATE t12_later SET note = 'b'`,
      sql`SELECT * FROM t12_later`,
      sql`DELETE FROM t12_later`,
    ];
    const run = async () => {
      const codes: (string | null)[] = [];
      for (const statement of statements) {
        codes.push(await sqlCodeOf(() => app.db.execute(statement)));
      }
      return codes;
    };
    try {
      expect(await run()).toEqual(['42501', '42501', '42501', '42501', '42501']);
      await applyAppGrants(db, testDb.role);
      expect(await run()).toEqual([null, null, null, null, null]);
    } finally {
      await db.execute(sql`DROP TABLE t12_later`);
      await db.execute(sql`DROP SEQUENCE t12_later_seq`);
    }
  });

  describe('Quyền không đến từ câu cấp thẳng', () => {
    let admin: DbHandle;

    beforeAll(async () => {
      // Some of these need the administrator of the server.
      admin = await createDb({
        kind: 'pg',
        url: pgUrlOf(process.env['TEST_DATABASE_URL']!, {
          database: new URL(testDb.ownerUrl).pathname.slice(1),
        }),
      });
    }, 60_000);

    afterAll(async () => {
      await admin?.close();
    }, 60_000);

    /** `:app`, `:owner` and `:db` stand for the names of this file. */
    async function statementOf(text: string): Promise<SQL> {
      const [database] = await linesOf(admin.db, sql`SELECT quote_ident(current_database())`);
      return sql.raw(
        text
          .replace(/:app\b/g, `"${testDb.role}"`)
          .replace(/:owner\b/g, `"${testDb.ownerRole}"`)
          .replace(/:db\b/g, database!),
      );
    }

    class Rollback extends Error {}

    /**
     * Runs the statements in a transaction that never commits, so that nobody else sees them: some
     * hold for the whole server, where other files run at the same time.
     */
    async function withStatements(texts: readonly string[], run: (tx: Db) => Promise<void>) {
      const statements = await Promise.all(texts.map(statementOf));
      await admin.db
        .transaction(async (tx) => {
          for (const statement of statements) {
            await tx.execute(statement);
          }
          await run(tx);
          throw new Rollback();
        })
        .catch((err: unknown) => {
          if (!(err instanceof Rollback)) {
            throw err;
          }
        });
    }

    async function codeOf(run: () => Promise<void>): Promise<string | null> {
      let roleError: string | null = null;
      const code = await sqlCodeOf(() =>
        run().catch((err: unknown) => {
          if (!(err instanceof AppRoleError)) {
            throw err;
          }
          roleError = err.message;
        }),
      );
      return roleError ?? code;
    }

    it.each([
      ['không có gì dư', []],
      ['có quyền ở CSDL khác', ['GRANT CONNECT ON DATABASE template1 TO :app']],
      ['schema khác, không ai có quyền', ['CREATE SCHEMA t12_other']],
      ['cài đặt của vai trò khác', ['ALTER ROLE :owner SET session_replication_role = replica']],
      [
        'hàm SECURITY DEFINER không gọi được',
        [
          `CREATE FUNCTION t12_fn() RETURNS integer LANGUAGE sql SECURITY DEFINER AS 'SELECT 1'`,
          'REVOKE EXECUTE ON FUNCTION t12_fn() FROM PUBLIC',
        ],
      ],
    ])('%s: được chấp nhận', async (_name, texts) => {
      await withStatements(texts, async (tx) => {
        expect(await codeOf(() => assertNoExtraRights(tx, testDb.role))).toBe(null);
      });
    });

    const OTHER_TABLE = 'CREATE TABLE drizzle.t12_other (id integer, note text)';
    it.each<[string, ...string[]]>([
      ['PUBLIC tạo được schema', 'GRANT CREATE ON DATABASE :db TO PUBLIC'],
      ['PUBLIC tạo được bảng ở public', 'GRANT CREATE ON SCHEMA public TO PUBLIC'],
      ['PUBLIC tạo được bảng ở pgboss', 'GRANT CREATE ON SCHEMA pgboss TO PUBLIC'],
      ['PUBLIC tạo được bảng ở drizzle', 'GRANT CREATE ON SCHEMA drizzle TO PUBLIC'],
      [
        'PUBLIC dùng được schema khác',
        'CREATE SCHEMA t12_other',
        'GRANT USAGE ON SCHEMA t12_other TO PUBLIC',
      ],
      [
        'PUBLIC tạo được bảng ở schema khác',
        'CREATE SCHEMA t12_other',
        'GRANT CREATE ON SCHEMA t12_other TO PUBLIC',
      ],
      ['PUBLIC làm rỗng được bảng ở public', 'GRANT TRUNCATE ON "user" TO PUBLIC'],
      ['PUBLIC làm rỗng được bảng ở pgboss', 'GRANT TRUNCATE ON pgboss.job TO PUBLIC'],
      [
        'PUBLIC làm rỗng được bảng ở drizzle',
        'GRANT TRUNCATE ON drizzle.__drizzle_migrations TO PUBLIC',
      ],
      ['PUBLIC tạo được trigger', 'GRANT TRIGGER ON "user" TO PUBLIC'],
      ['PUBLIC bảo trì được bảng', 'GRANT MAINTAIN ON "user" TO PUBLIC'],
      ['PUBLIC tạo được khóa ngoại', 'GRANT REFERENCES ON "user" TO PUBLIC'],
      ['PUBLIC tạo được khóa ngoại trên cột', 'GRANT REFERENCES (id) ON "user" TO PUBLIC'],
      ['PUBLIC sửa được nhật ký', 'GRANT UPDATE ON audit_log TO PUBLIC'],
      ['PUBLIC sửa được một cột nhật ký', 'GRANT UPDATE (new_value) ON audit_log TO PUBLIC'],
      ['PUBLIC xóa được nhật ký', 'GRANT DELETE ON audit_log TO PUBLIC'],
      ['PUBLIC thêm được migration', 'GRANT INSERT ON drizzle.__drizzle_migrations TO PUBLIC'],
      [
        'PUBLIC thêm được migration theo cột',
        'GRANT INSERT (hash) ON drizzle.__drizzle_migrations TO PUBLIC',
      ],
      ['PUBLIC sửa được migration', 'GRANT UPDATE ON drizzle.__drizzle_migrations TO PUBLIC'],
      ['PUBLIC xóa được migration', 'GRANT DELETE ON drizzle.__drizzle_migrations TO PUBLIC'],
      [
        'PUBLIC đọc được bảng khác ở drizzle',
        OTHER_TABLE,
        'GRANT SELECT ON drizzle.t12_other TO PUBLIC',
      ],
      [
        'PUBLIC đọc được một cột của bảng khác ở drizzle',
        OTHER_TABLE,
        'GRANT SELECT (note) ON drizzle.t12_other TO PUBLIC',
      ],
      [
        'PUBLIC đặt lại được sequence ở public',
        'CREATE SEQUENCE t12_seq',
        'GRANT UPDATE ON SEQUENCE t12_seq TO PUBLIC',
      ],
      [
        'PUBLIC đặt lại được sequence ở pgboss',
        'CREATE SEQUENCE pgboss.t12_seq',
        'GRANT UPDATE ON SEQUENCE pgboss.t12_seq TO PUBLIC',
      ],
      [
        'PUBLIC dùng được sequence ở drizzle',
        'GRANT USAGE ON SEQUENCE drizzle.__drizzle_migrations_id_seq TO PUBLIC',
      ],
      [
        'PUBLIC đọc được sequence ở drizzle',
        'GRANT SELECT ON SEQUENCE drizzle.__drizzle_migrations_id_seq TO PUBLIC',
      ],
      ['làm chủ một bảng', 'ALTER TABLE audit_log OWNER TO :app'],
      ['làm chủ một schema', 'CREATE SCHEMA t12_other AUTHORIZATION :app'],
      ['làm chủ CSDL', 'ALTER DATABASE :db OWNER TO :app'],
      [
        'làm chủ một hàm',
        `CREATE FUNCTION t12_fn() RETURNS integer LANGUAGE sql AS 'SELECT 1'`,
        'ALTER FUNCTION t12_fn() OWNER TO :app',
      ],
      ['được cấp thẳng một hàm hệ thống', 'GRANT EXECUTE ON FUNCTION pg_read_file(text) TO :app'],
      ['được cấp thẳng một cột', 'GRANT SELECT (id) ON "user" TO :app'],
      [
        'được đặt session_replication_role',
        'GRANT SET ON PARAMETER session_replication_role TO :app',
      ],
      [
        'PUBLIC đặt được session_replication_role',
        'GRANT SET ON PARAMETER session_replication_role TO PUBLIC',
      ],
      [
        'quyền mặc định cho vai trò',
        'ALTER DEFAULT PRIVILEGES FOR ROLE :owner GRANT SELECT ON TABLES TO :app',
      ],
      [
        'quyền mặc định của bảng cho PUBLIC',
        'ALTER DEFAULT PRIVILEGES FOR ROLE :owner GRANT SELECT ON TABLES TO PUBLIC',
      ],
      [
        'quyền mặc định của sequence cho PUBLIC',
        'ALTER DEFAULT PRIVILEGES FOR ROLE :owner GRANT USAGE ON SEQUENCES TO PUBLIC',
      ],
      [
        'quyền mặc định của schema cho PUBLIC',
        'ALTER DEFAULT PRIVILEGES FOR ROLE :owner GRANT USAGE ON SCHEMAS TO PUBLIC',
      ],
      [
        'phiên của vai trò tắt sẵn trigger',
        'ALTER ROLE :app SET session_replication_role = replica',
      ],
      [
        'phiên vào CSDL này tắt sẵn trigger',
        'ALTER DATABASE :db SET session_replication_role = replica',
      ],
      [
        'gọi được hàm SECURITY DEFINER',
        `CREATE FUNCTION t12_fn() RETURNS integer LANGUAGE sql SECURITY DEFINER AS 'SELECT 1'`,
      ],
    ])('%s: APP_ROLE_UNSAFE', async (_name, ...texts) => {
      await withStatements(texts, async (tx) => {
        expect(await codeOf(() => assertNoExtraRights(tx, testDb.role))).toBe('APP_ROLE_UNSAFE');
      });
    });

    // The command itself stops at `markNotReady` too when the role is a member of the owner.
    it.each([
      ['không có gì', null, 'SELECT 1'],
      ['thiếu vai trò', 'APP_ROLE_MISSING', 'ALTER ROLE :app RENAME TO t12_away'],
      ...['SUPERUSER', 'CREATEDB', 'CREATEROLE', 'REPLICATION', 'BYPASSRLS'].map(
        (flag): [string, string, string] => [flag, 'APP_ROLE_UNSAFE', `ALTER ROLE :app ${flag}`],
      ),
      ['thành viên của chủ CSDL', 'APP_ROLE_UNSAFE', 'GRANT :owner TO :app'],
      ['thành viên của vai trò khác', 'APP_ROLE_UNSAFE', 'GRANT pg_read_all_data TO :app'],
    ])('T12-07: assertAppRole gọi thẳng, %s: %s', async (_name, expected, text) => {
      await withStatements([text], async (tx) => {
        expect(await codeOf(() => assertAppRole(tx, testDb.role))).toBe(expected);
      });
    });

    it.each([
      ['đọc bảng migration', 'GRANT SELECT ON drizzle.__drizzle_migrations TO PUBLIC'],
      ['đọc một cột migration', 'GRANT SELECT (id) ON drizzle.__drizzle_migrations TO PUBLIC'],
      ['thêm hàng đợi', 'GRANT INSERT ON pgboss.queue TO PUBLIC'],
      ['sửa hàng đợi', 'GRANT UPDATE ON pgboss.queue TO PUBLIC'],
      ['sửa một cột hàng đợi', 'GRANT UPDATE (table_name) ON pgboss.queue TO PUBLIC'],
      ['xóa hàng đợi', 'GRANT DELETE ON pgboss.queue TO PUBLIC'],
      ['làm rỗng hàng đợi', 'GRANT TRUNCATE ON pgboss.queue TO PUBLIC'],
    ])('markNotReady: PUBLIC còn %s thì báo lỗi, không đổi quyền nào', async (_name, text) => {
      await withStatements([text], async (tx) => {
        const before = await accessListsOf(tx);
        expect(await codeOf(() => markNotReady(tx, testDb.role))).toBe('APP_ROLE_UNSAFE');
        expect(await accessListsOf(tx)).toEqual(before);
      });
    });

    it('markNotReady: thu đúng quyền đọc bảng migration và quyền ghi hàng đợi', async () => {
      await withStatements([], async (tx) => {
        const before = await directGrants(tx, testDb.role);
        expect(await codeOf(() => markNotReady(tx, testDb.role))).toBe(null);
        const taken = [
          'table drizzle.__drizzle_migrations SELECT',
          'table pgboss.queue INSERT',
          'table pgboss.queue UPDATE',
          'table pgboss.queue DELETE',
        ];
        expect(before).toEqual(expect.arrayContaining(taken));
        expect(await directGrants(tx, testDb.role)).toEqual(
          before.filter((line) => !taken.includes(line)),
        );
      });
    });

    it.each<[string, string, string, string]>([
      [
        'có quyền dư từ PUBLIC',
        'APP_ROLE_UNSAFE',
        'GRANT TRUNCATE ON "user" TO PUBLIC',
        'REVOKE TRUNCATE ON "user" FROM PUBLIC',
      ],
      [
        'vai trò không hợp lệ',
        'APP_ROLE_UNSAFE',
        'ALTER ROLE :app CREATEDB',
        'ALTER ROLE :app NOCREATEDB',
      ],
      [
        'lỗi giữa giao dịch',
        '42P01',
        'ALTER TABLE audit_log RENAME TO audit_log_away',
        'ALTER TABLE audit_log_away RENAME TO audit_log',
      ],
    ])('applyAppGrants: %s thì dừng, mọi quyền y như trước', async (_name, code, spoil, repair) => {
      const { db } = testDb.owner;
      // Now a grant that is not taken back would show.
      await markNotReady(db, testDb.role);
      await admin.db.execute(await statementOf(spoil));
      try {
        const before = await accessListsOf(db);
        let checks = 0;
        const run = () =>
          applyAppGrants(db, testDb.role, () => {
            checks += 1;
            return Promise.resolve();
          });
        expect(await codeOf(run)).toBe(code);
        expect(await accessListsOf(db)).toEqual(before);
        expect(checks).toBe(0);
      } finally {
        await admin.db.execute(await statementOf(repair));
        await applyAppGrants(db, testDb.role);
      }
    });

    it('S1-8: applyAppGrants: phép kiểm cuối thấy quyền mới, và hỏng thì mọi quyền y như trước', async () => {
      const { db } = testDb.owner;
      await markNotReady(db, testDb.role);
      const before = await accessListsOf(db);
      const seenByApp: (string | null)[] = [];
      const run = () =>
        applyAppGrants(db, testDb.role, async () => {
          // Another connection: nothing is committed yet.
          seenByApp.push(await sqlCodeOf(() => app.pendingMigrations()));
          throw Object.assign(new Error('check'), { severity: 'ERROR', code: 'P0001' });
        });
      expect(await codeOf(run)).toBe('P0001');
      expect(seenByApp).toEqual(['42501']);
      expect(await accessListsOf(db)).toEqual(before);
      await applyAppGrants(db, testDb.role);
      expect(await sqlCodeOf(() => app.pendingMigrations())).toBe(null);
    });
  });
});
