import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { migrateDatabase } from '../../src/cli/migrate.js';
import {
  APPEND_ONLY_TABLES,
  APP_ROLE,
  applyAppGrants,
  assertAppRole,
  markNotReady,
} from '../../src/db/app-grants.js';
import type { Db, DbHandle } from '../../src/db/client.js';
import {
  createAppRoleDb,
  HAS_POSTGRES,
  linesOf,
  sqlCodeOf,
  type AppRoleDb,
} from '../helpers/app-role.js';

/** Schemas that a person made. All others belong to PostgreSQL. */
const OWN_SCHEMA = sql`n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'`;

/** What is granted to the role itself, on every object, as `kind name privilege`. */
function directGrants(db: Db, role: string): Promise<string[]> {
  return linesOf(
    db,
    sql`
      WITH acl AS (
        SELECT 'database' AS kind, 'current' AS name, d.datacl AS items
          FROM pg_database d WHERE d.datname = current_database()
        UNION ALL
        SELECT 'schema', n.nspname::text, n.nspacl FROM pg_namespace n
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
        SELECT 'routine', p.oid::regprocedure::text, p.proacl FROM pg_proc p
      )
      SELECT acl.kind, acl.name,
             g.privilege_type || CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END
      FROM acl CROSS JOIN LATERAL aclexplode(acl.items) g
      WHERE g.grantee = (SELECT oid FROM pg_roles WHERE rolname = ${role})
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

/** The table of section B of the plan. Every privilege is written out here on purpose. */
async function plannedGrants(db: Db): Promise<string[]> {
  const lines = ['schema public USAGE', 'schema pgboss USAGE', 'schema drizzle USAGE'];
  for (const table of await namesOf(db, 'r,p,v,m,f')) {
    if (table === 'drizzle.__drizzle_migrations') {
      lines.push(`table ${table} SELECT`);
    } else if (table === 'public.audit_log') {
      lines.push(`table ${table} SELECT`, `table ${table} INSERT`);
    } else {
      lines.push(
        `table ${table} SELECT`,
        `table ${table} INSERT`,
        `table ${table} UPDATE`,
        `table ${table} DELETE`,
      );
    }
  }
  for (const sequence of await namesOf(db, 'S')) {
    if (sequence !== 'drizzle.__drizzle_migrations_id_seq') {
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
      for (const run of [assertAppRole, markNotReady, applyAppGrants]) {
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
    // One extra right for each kind of object that `applyAppGrants` must clean up.
    const extras = [
      sql`GRANT CREATE ON DATABASE ${database} TO ${role}`,
      sql`GRANT CREATE ON SCHEMA public, pgboss, drizzle TO ${role}`,
      sql`GRANT ALL ON ALL TABLES IN SCHEMA public, pgboss, drizzle TO ${role}`,
      sql`GRANT UPDATE (new_value) ON audit_log TO ${role}`,
      sql`GRANT ALL ON ALL SEQUENCES IN SCHEMA public, pgboss, drizzle TO ${role}`,
      sql`GRANT EXECUTE ON ALL ROUTINES IN SCHEMA public, pgboss, drizzle TO ${role}`,
    ];
    const planned = await plannedGrants(db);
    for (const extra of extras) {
      const before = await directGrants(db, testDb.role);
      await db.execute(extra);
      expect((await directGrants(db, testDb.role)).length).toBeGreaterThan(before.length);
    }

    await applyAppGrants(db, testDb.role);
    await expectPlannedRights(db, testDb.role);
    await applyAppGrants(db, testDb.role);
    expect(await directGrants(db, testDb.role)).toEqual(planned);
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
});
