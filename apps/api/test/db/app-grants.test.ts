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
  CLOSED_INFORMATION_SCHEMA,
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

/** Every column of the catalog that holds an access list, and where a right of the role is looked for. */
const ACCESS_LISTS: Record<string, string> = {
  'pg_attribute.attacl': 'markNotReady, assertNoExtraRights: từng cột, cả của PostgreSQL',
  'pg_class.relacl': 'markNotReady, assertNoExtraRights: từng quan hệ, cả của PostgreSQL',
  'pg_database.datacl': 'CAN_CREATE; CONNECT và TEMPORARY là mặc định của PUBLIC',
  'pg_default_acl.defaclacl': 'PUBLIC_GETS_NEW_OBJECTS; cấp cho vai trò: pg_shdepend',
  'pg_foreign_data_wrapper.fdwacl': 'assertNoExtraRights: so với mốc của initdb',
  'pg_foreign_server.srvacl': 'assertNoExtraRights: so với mốc của initdb',
  'pg_init_privs.initprivs': 'chính là mốc, không phải quyền đang có',
  'pg_language.lanacl': 'assertNoExtraRights: so với mốc của initdb',
  'pg_largeobject_metadata.lomacl': 'assertNoExtraRights: so với mốc của initdb',
  'pg_namespace.nspacl': 'CAN_CREATE; assertNoExtraRights: USAGE ở schema khác',
  'pg_parameter_acl.paracl': 'assertNoExtraRights: mọi quyền của PUBLIC',
  'pg_proc.proacl': 'CAN_CALL_AS_OWNER; assertNoExtraRights: hàm của PostgreSQL',
  'pg_tablespace.spcacl': 'assertNoExtraRights: so với mốc của initdb',
  'pg_type.typacl': 'chỉ có USAGE, là mặc định của PUBLIC; cấp cho vai trò: pg_shdepend',
};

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

  it('F5: mọi loại danh sách quyền của PostgreSQL đều đã được xét', async () => {
    expect(
      await linesOf(
        testDb.owner.db,
        sql`
          SELECT c.relname || '.' || a.attname
          FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
          WHERE c.relnamespace = 'pg_catalog'::regnamespace AND c.relkind = 'r'
            AND a.atttypid = 'aclitem[]'::regtype AND NOT a.attisdropped
        `,
      ),
    ).toEqual(Object.keys(ACCESS_LISTS).sort());
  });

  it('F5: initdb đóng đúng các bảng, view này của information_schema với PUBLIC', async () => {
    const closed = [
      '_pg_foreign_data_wrappers',
      '_pg_foreign_servers',
      '_pg_foreign_table_columns',
      '_pg_foreign_tables',
      '_pg_user_mappings',
      'sql_parts',
      'transforms',
    ];
    expect(
      await linesOf(
        testDb.owner.db,
        sql`
          SELECT c.relname FROM pg_class c
          WHERE c.relnamespace = 'information_schema'::regnamespace
            AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
            AND NOT EXISTS (
              SELECT 1 FROM aclexplode(c.relacl) g
              WHERE g.grantee = 0 AND g.privilege_type = 'SELECT'
            )
        `,
      ),
    ).toEqual(closed);
    expect(CLOSED_INFORMATION_SCHEMA).toEqual(closed);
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
      sql`GRANT CONNECT ON DATABASE ${database} TO ${role} WITH GRANT OPTION`,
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
    // What these add, but for the tables and sequences of the application. Written out on purpose: a
    // schema that is missing above must show here.
    const ALL_ON_TABLE = 'DELETE INSERT MAINTAIN REFERENCES SELECT TRIGGER TRUNCATE UPDATE';
    const added = [
      'column public.audit_log.new_value: UPDATE',
      'database current: CONNECT CREATE TEMPORARY',
      'routine drizzle.t12_extra_fn(): EXECUTE',
      'routine pgboss.t12_extra_fn(): EXECUTE',
      // PostgreSQL leaves out the schema that is on the search path.
      'routine t12_extra_fn(): EXECUTE',
      'schema drizzle: CREATE',
      'schema pgboss: CREATE',
      'schema public: CREATE',
      'sequence drizzle.t12_extra_seq: SELECT UPDATE USAGE',
      'sequence pgboss.t12_extra_seq: SELECT UPDATE USAGE',
      'sequence public.t12_extra_seq: SELECT UPDATE USAGE',
      `table drizzle.t12_extra: ${ALL_ON_TABLE}`,
      `table pgboss.t12_extra: ${ALL_ON_TABLE}`,
      `table public.t12_extra: ${ALL_ON_TABLE}`,
    ];
    try {
      const everybody = await publicGrants(db);
      expect(everybody).toContain('database current CONNECT');
      const before = await directGrants(db, testDb.role);
      for (const extra of extras) {
        await db.execute(extra);
      }
      // One line for each object, with every privilege on it.
      const privileges = new Map<string, string[]>();
      for (const line of await directGrants(db, testDb.role)) {
        if (!before.includes(line) && /t12_extra|^(column|database|schema) /.test(line)) {
          // The rest of the line also says whether the role may pass the privilege on.
          const [kind, object, ...privilege] = line.split(' ');
          const key = `${kind} ${object}`;
          privileges.set(key, [...(privileges.get(key) ?? []), privilege.join(' ')]);
        }
      }
      const lines = [...privileges].map(([key, list]) => `${key}: ${list.sort().join(' ')}`);
      expect(lines.sort()).toEqual([...added].sort());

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
    let database: string;

    beforeAll(async () => {
      // Some of these need the administrator of the server.
      admin = await createDb({
        kind: 'pg',
        url: pgUrlOf(process.env['TEST_DATABASE_URL']!, {
          database: new URL(testDb.ownerUrl).pathname.slice(1),
        }),
      });
      [database] = (await linesOf(admin.db, sql`SELECT quote_ident(current_database())`)) as [
        string,
      ];
    }, 60_000);

    afterAll(async () => {
      await admin?.close();
    }, 60_000);

    /** `:app`, `:owner` and `:db` stand for the names of this file. */
    function statementOf(text: string): SQL {
      return sql.raw(
        text
          .replace(/:app\b/g, `"${testDb.role}"`)
          .replace(/:owner\b/g, `"${testDb.ownerRole}"`)
          .replace(/:db\b/g, database),
      );
    }

    class Rollback extends Error {}

    /**
     * Runs the statements in a transaction that never commits, so that nobody else sees them: some
     * hold for the whole server, where other files run at the same time.
     */
    async function withStatements(texts: readonly string[], run: (tx: Db) => Promise<void>) {
      await takenBack(admin.db, async (tx) => {
        for (const text of texts) {
          await tx.execute(statementOf(text));
        }
        await run(tx);
      });
    }

    /** `run` in a transaction, or in a savepoint of one, that is undone at the end. */
    async function takenBack(db: Db, run: (tx: Db) => Promise<void>): Promise<void> {
      await db
        .transaction(async (tx) => {
          await run(tx);
          throw new Rollback();
        })
        .catch((err: unknown) => {
          if (!(err instanceof Rollback)) {
            throw err;
          }
        });
    }

    /**
     * What a right lets the application do, tried as the application: refused with 42501 before the
     * right is there, allowed after. `prepare` runs before that, as administrator, and is taken back too.
     */
    interface Action {
      prepare?: string[];
      run: string;
      /**
       * For a right that `PUBLIC` has by default, so that it is there before the last statement too:
       * what takes it away. The statement must be refused after that, and allowed before.
       */
      closedBy?: string;
    }

    /** For a statement that the application may run anyway, and that then does more than it should. */
    interface Effect {
      prepare: string[];
      run: string;
      /** False after `run` without the right, true with it. Read as administrator. */
      changes: string;
    }

    /** For a right that no statement can show: `why` is what the statement still does with it. */
    interface Question {
      /** False before the right is there, true after. PostgreSQL answers it to the application. */
      has: string;
      why: [statement: string, code: string | null];
    }

    /** Only for what is no right of `PUBLIC` and no view, foreign table or rule. */
    interface NotTried {
      notTried: string;
    }

    /**
     * `run` as the application, after `prepare` as administrator. `after` is the administrator again.
     * All of it is taken back.
     */
    async function asApp(
      tx: Db,
      prepare: readonly string[],
      run: (app: Db) => Promise<void>,
      after: (admin: Db) => Promise<void> = () => Promise.resolve(),
    ): Promise<void> {
      await takenBack(tx, async (outer) => {
        for (const text of prepare) {
          await outer.execute(statementOf(text));
        }
        await outer.execute(statementOf('SET LOCAL ROLE :app'));
        // Some of these statements would do the same as administrator.
        expect(await linesOf(outer, sql`SELECT current_user`)).toEqual([testDb.role]);
        await run(outer);
        await outer.execute(sql`RESET ROLE`);
        await after(outer);
      });
    }

    /** SQLSTATE of the statement when the application runs it, `null` when it may. */
    async function codeAsApp(tx: Db, { prepare = [], run }: Action): Promise<string | null> {
      let code: string | null = 'NOT_RUN';
      await asApp(tx, prepare, async (app) => {
        code = await sqlCodeOf(() => app.transaction((inner) => inner.execute(statementOf(run))));
      });
      return code;
    }

    async function changesByApp(tx: Db, { prepare, run, changes }: Effect): Promise<string[]> {
      let answer: string[] = [];
      await asApp(
        tx,
        prepare,
        async (app) => {
          await app.execute(statementOf(run));
        },
        async (admin) => {
          answer = await linesOf(admin, sql`SELECT ${statementOf(changes)}`);
        },
      );
      return answer;
    }

    async function answerToApp(tx: Db, question: string): Promise<string[]> {
      let answer: string[] = [];
      await asApp(tx, [], async (app) => {
        answer = await linesOf(app, sql`SELECT ${statementOf(question)}`);
      });
      return answer;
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

    const DEFINER_FN = `RETURNS integer LANGUAGE sql SECURITY DEFINER AS 'SELECT 1'`;
    const DEFINER_TRIGGER_FN = `CREATE FUNCTION t12_fn() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS 'BEGIN DELETE FROM drizzle.__drizzle_migrations; RETURN NEW; END'`;
    /** What `GRANT` on a table of another database leaves in the list that all databases share. */
    const IN_OTHER_DATABASE = `
      INSERT INTO pg_shdepend (dbid, classid, objid, objsubid, refclassid, refobjid, deptype)
      SELECT d.oid, 'pg_class'::regclass, 'pg_class'::regclass, 0, 'pg_authid'::regclass, ':app'::regrole, 'a'
      FROM pg_database d WHERE d.datname = 'template1'`;
    const VIEW = 'VIEW t12_view AS SELECT id, name FROM team';
    const FOREIGN_TABLE = [
      'CREATE FOREIGN DATA WRAPPER t12_fdw',
      'CREATE SERVER t12_server FOREIGN DATA WRAPPER t12_fdw',
      'CREATE FOREIGN TABLE t12_foreign (id integer) SERVER t12_server',
    ];
    const RULE_TABLE = [
      'CREATE TABLE t12_ruled (id integer)',
      'CREATE TABLE t12_target (id integer)',
      'CREATE RULE t12_rule AS ON INSERT TO t12_ruled DO INSTEAD INSERT INTO t12_target VALUES (NEW.id)',
    ];
    it.each<[string, string[]]>([
      ['không có gì dư', []],
      ['có quyền ở CSDL khác', ['GRANT CONNECT ON DATABASE template1 TO :app']],
      ['schema khác, không ai có quyền', ['CREATE SCHEMA t12_other']],
      ['cài đặt của vai trò khác', ['ALTER ROLE :owner SET session_replication_role = replica']],
      [
        'hàm SECURITY DEFINER không gọi được',
        [
          `CREATE FUNCTION t12_fn() ${DEFINER_FN}`,
          'REVOKE EXECUTE ON FUNCTION t12_fn() FROM PUBLIC',
        ],
      ],
      ...['security_invoker', 'security_invoker = on', 'security_invoker = 1'].map(
        (option): [string, string[]] => [
          `view có ${option}`,
          [
            `CREATE VIEW t12_view WITH (${option}) AS SELECT id, name FROM team`,
            'GRANT SELECT, INSERT, UPDATE, DELETE ON t12_view TO :app',
          ],
        ],
      ),
      ['view của chủ, vai trò không có quyền', [`CREATE ${VIEW}`]],
      ['view lưu sẵn, vai trò không có quyền', [`CREATE MATERIALIZED ${VIEW}`]],
      ['bảng ngoài, vai trò không có quyền', FOREIGN_TABLE],
      ['bảng có rule, vai trò không có quyền', RULE_TABLE],
      [
        'bảng thường là con của bảng khác',
        ['CREATE TABLE t12_parent ()', 'ALTER TABLE team INHERIT t12_parent'],
      ],
      [
        'nhật ký có khóa ngoại không kéo theo',
        [
          'ALTER TABLE audit_log ADD COLUMN t12_ref integer REFERENCES team (id) ON DELETE RESTRICT',
        ],
      ],
      [
        'bảng khác có khóa ngoại kéo theo, trỏ tới nhật ký',
        ['CREATE TABLE t12_ref (id bigint REFERENCES audit_log (id) ON DELETE CASCADE)'],
      ],
      [
        'trigger dùng hàm thường',
        [
          'CREATE TRIGGER t12_trigger BEFORE DELETE ON team FOR EACH ROW EXECUTE FUNCTION prevent_audit_log_mutation()',
        ],
      ],
      [
        'cấp lại cho PUBLIC đúng quyền lúc initdb',
        [
          'GRANT SELECT ON pg_catalog.pg_class TO PUBLIC',
          'GRANT SELECT (subname) ON pg_catalog.pg_subscription TO PUBLIC',
          'GRANT EXECUTE ON FUNCTION pg_backend_pid() TO PUBLIC',
          'GRANT USAGE ON LANGUAGE sql TO PUBLIC',
          'GRANT SELECT ON information_schema.tables TO PUBLIC',
        ],
      ],
      ['bớt của PUBLIC một quyền hệ thống', ['REVOKE SELECT ON pg_catalog.pg_class FROM PUBLIC']],
      [
        'vai trò khác được cấp thêm hàm hệ thống',
        ['GRANT EXECUTE ON FUNCTION pg_read_file(text) TO :owner'],
      ],
      [
        'trigger dùng hàm SECURITY DEFINER đã thu quyền gọi, trên bảng ngoài ba schema',
        [
          'CREATE SCHEMA t12_other',
          'CREATE TABLE t12_other.t12_table (id integer)',
          DEFINER_TRIGGER_FN,
          'REVOKE EXECUTE ON FUNCTION t12_fn() FROM PUBLIC',
          'CREATE TRIGGER t12_trigger BEFORE INSERT ON t12_other.t12_table FOR EACH ROW EXECUTE FUNCTION t12_fn()',
        ],
      ],
      ['phiên này có bảng tạm', ['CREATE TEMPORARY TABLE t12_temp (id integer)']],
      [
        'bảng audit_log ở schema khác',
        ['CREATE TABLE pgboss.audit_log (id integer)', 'GRANT UPDATE ON pgboss.audit_log TO :app'],
      ],
      [
        'bảng audit_log ở schema khác có khóa ngoại kéo theo',
        ['CREATE TABLE pgboss.audit_log (id integer REFERENCES team (id) ON DELETE CASCADE)'],
      ],
      ['PUBLIC đọc được bảng ở public', ['GRANT SELECT ON "user" TO PUBLIC']],
      ['PUBLIC đọc được một cột ở public', ['GRANT SELECT (id) ON "user" TO PUBLIC']],
      [
        'vai trò khác đặt được tham số máy chủ',
        ['GRANT SET ON PARAMETER session_replication_role TO :owner'],
      ],
      ['cài đặt khác của vai trò', ['ALTER ROLE :app SET work_mem = 65536']],
      [
        'phiên vào CSDL khác tắt sẵn trigger',
        ['ALTER DATABASE template1 SET session_replication_role = replica'],
      ],
      ['có tên ở CSDL khác', [IN_OTHER_DATABASE]],
    ])('%s: được chấp nhận', async (_name, texts) => {
      await withStatements(texts, async (tx) => {
        expect(await codeOf(() => assertNoExtraRights(tx, testDb.role))).toBe(null);
      });
    });

    const OTHER_TABLE = 'CREATE TABLE drizzle.t12_other (id integer, note text)';
    const PLAIN_TABLE = 'CREATE TABLE t12_table (id integer PRIMARY KEY)';
    const OTHER_FN = `CREATE FUNCTION t12_other.t12_fn() RETURNS integer LANGUAGE sql AS 'SELECT 1'`;
    /** The last statement of each is the one that gives the right. */
    const UNSAFE: [string, ...string[]][] = [
      ['PUBLIC tạo được schema', 'GRANT CREATE ON DATABASE :db TO PUBLIC'],
      ['PUBLIC tạo được bảng ở public', 'GRANT CREATE ON SCHEMA public TO PUBLIC'],
      ['PUBLIC tạo được bảng ở pgboss', 'GRANT CREATE ON SCHEMA pgboss TO PUBLIC'],
      ['PUBLIC tạo được bảng ở drizzle', 'GRANT CREATE ON SCHEMA drizzle TO PUBLIC'],
      [
        'PUBLIC dùng được schema khác',
        'CREATE SCHEMA t12_other',
        OTHER_FN,
        'GRANT USAGE ON SCHEMA t12_other TO PUBLIC',
      ],
      [
        'PUBLIC tạo được bảng ở schema khác',
        'CREATE SCHEMA t12_other',
        'GRANT CREATE ON SCHEMA t12_other TO PUBLIC',
      ],
      ['PUBLIC làm rỗng được bảng ở public', PLAIN_TABLE, 'GRANT TRUNCATE ON t12_table TO PUBLIC'],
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
      ['làm chủ một schema', 'CREATE SCHEMA t12_other', 'ALTER SCHEMA t12_other OWNER TO :app'],
      ['làm chủ CSDL', 'ALTER DATABASE :db OWNER TO :app'],
      [
        'làm chủ một hàm',
        `CREATE FUNCTION t12_fn() RETURNS integer LANGUAGE sql AS 'SELECT 1'`,
        'ALTER FUNCTION t12_fn() OWNER TO :app',
      ],
      ['được cấp thẳng một hàm hệ thống', 'GRANT EXECUTE ON FUNCTION pg_read_file(text) TO :app'],
      ['được cấp thẳng quyền trên CSDL', 'GRANT TEMPORARY ON DATABASE :db TO :app'],
      ['được cấp thẳng một schema hệ thống', 'GRANT USAGE ON SCHEMA pg_toast TO :app'],
      [
        'được cấp thẳng một cột',
        'REVOKE SELECT ON "user" FROM :app',
        'GRANT SELECT (id) ON "user" TO :app',
      ],
      [
        'được cấp thẳng một bảng ở schema khác',
        'CREATE SCHEMA t12_other',
        'CREATE TABLE t12_other.t12_table (id integer)',
        'GRANT SELECT ON t12_other.t12_table TO :app',
      ],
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
      // `PUBLIC` may call a new function without any grant.
      ['gọi được hàm SECURITY DEFINER', `CREATE FUNCTION t12_fn() ${DEFINER_FN}`],
      [
        'PUBLIC được cấp hàm SECURITY DEFINER',
        `CREATE FUNCTION t12_fn() ${DEFINER_FN}`,
        'REVOKE EXECUTE ON FUNCTION t12_fn() FROM PUBLIC',
        'GRANT EXECUTE ON FUNCTION t12_fn() TO PUBLIC',
      ],
      [
        'PUBLIC được cấp hàm SECURITY DEFINER ở schema khác',
        'CREATE SCHEMA t12_other',
        `CREATE FUNCTION t12_other.t12_fn() ${DEFINER_FN}`,
        'REVOKE EXECUTE ON FUNCTION t12_other.t12_fn() FROM PUBLIC',
        'GRANT EXECUTE ON FUNCTION t12_other.t12_fn() TO PUBLIC',
      ],
      [
        'gọi được hàm SECURITY DEFINER ở schema khác',
        'CREATE SCHEMA t12_other',
        `CREATE FUNCTION t12_other.t12_fn() ${DEFINER_FN}`,
      ],
      [
        'trigger dùng hàm SECURITY DEFINER không gọi thẳng được',
        DEFINER_TRIGGER_FN,
        'REVOKE EXECUTE ON FUNCTION t12_fn() FROM PUBLIC',
        'CREATE TRIGGER t12_trigger BEFORE INSERT ON pgboss.queue FOR EACH ROW EXECUTE FUNCTION t12_fn()',
      ],
      ...['SELECT', 'INSERT', 'UPDATE', 'DELETE'].map((right): [string, ...string[]] => [
        `view của chủ, có quyền ${right}`,
        `CREATE ${VIEW}`,
        `GRANT ${right} ON t12_view TO :app`,
      ]),
      ...['SELECT', 'INSERT', 'UPDATE'].map((right): [string, ...string[]] => [
        `view của chủ, có quyền ${right} trên một cột`,
        `CREATE ${VIEW}`,
        `GRANT ${right} (name) ON t12_view TO PUBLIC`,
      ]),
      [
        'view của chủ ở pgboss',
        'CREATE VIEW pgboss.t12_view AS SELECT name FROM pgboss.queue',
        'GRANT SELECT ON pgboss.t12_view TO :app',
      ],
      [
        'view có security_invoker = false',
        'CREATE VIEW t12_view WITH (security_invoker = false) AS SELECT id FROM team',
        'GRANT SELECT ON t12_view TO :app',
      ],
      [
        'view có security_barrier, không có security_invoker',
        'CREATE VIEW t12_view WITH (security_barrier) AS SELECT id FROM team',
        'GRANT SELECT ON t12_view TO :app',
      ],
      [
        'view có security_invoker và một rule ghi',
        'CREATE VIEW t12_view WITH (security_invoker) AS SELECT id FROM team',
        'CREATE RULE t12_rule AS ON DELETE TO t12_view DO INSTEAD DELETE FROM audit_log',
        'GRANT SELECT ON t12_view TO :app',
      ],
      ['view lưu sẵn', `CREATE MATERIALIZED ${VIEW}`, 'GRANT SELECT ON t12_view TO :app'],
      ['bảng ngoài', ...FOREIGN_TABLE, 'GRANT SELECT ON t12_foreign TO :app'],
      ['bảng có rule', ...RULE_TABLE, 'GRANT INSERT ON t12_ruled TO :app'],
      [
        'nhật ký là con của bảng khác',
        'CREATE TABLE t12_parent ()',
        'ALTER TABLE audit_log INHERIT t12_parent',
      ],
      [
        'nhật ký là cha của bảng khác',
        'CREATE TABLE t12_child (LIKE audit_log INCLUDING CONSTRAINTS)',
        'ALTER TABLE t12_child INHERIT audit_log',
      ],
      [
        'bảng migration là con của bảng khác',
        'CREATE TABLE t12_parent ()',
        'ALTER TABLE drizzle.__drizzle_migrations INHERIT t12_parent',
      ],
      [
        'bảng migration là cha của bảng khác',
        'CREATE TABLE t12_child (LIKE drizzle.__drizzle_migrations)',
        'ALTER TABLE t12_child INHERIT drizzle.__drizzle_migrations',
      ],
      ...['DELETE', 'UPDATE'].flatMap((change) =>
        ['CASCADE', 'SET NULL', 'SET DEFAULT'].map((action): [string, ...string[]] => [
          `nhật ký có khóa ngoại ON ${change} ${action}`,
          'ALTER TABLE audit_log ADD COLUMN t12_ref integer',
          `ALTER TABLE audit_log ADD FOREIGN KEY (t12_ref) REFERENCES team (id) ON ${change} ${action}`,
        ]),
      ),
      [
        'bảng khác ở drizzle có khóa ngoại kéo theo',
        'CREATE TABLE drizzle.t12_other (id integer)',
        'ALTER TABLE drizzle.t12_other ADD FOREIGN KEY (id) REFERENCES team (id) ON DELETE CASCADE',
      ],
      ['PUBLIC đọc được tệp của máy chủ', 'GRANT EXECUTE ON FUNCTION pg_read_file(text) TO PUBLIC'],
      ['PUBLIC đọc được mật khẩu', 'GRANT SELECT ON pg_catalog.pg_authid TO PUBLIC'],
      [
        'PUBLIC đọc được mật khẩu, theo cột',
        'GRANT SELECT (rolpassword) ON pg_catalog.pg_authid TO PUBLIC',
      ],
      ['PUBLIC sửa được bảng hệ thống', 'GRANT UPDATE ON pg_catalog.pg_class TO PUBLIC'],
      [
        'PUBLIC đọc được bảng TOAST của hệ thống',
        'GRANT SELECT ON pg_toast.pg_toast_1255 TO PUBLIC',
      ],
      ['PUBLIC sửa được view chuẩn', 'GRANT UPDATE ON information_schema.tables TO PUBLIC'],
      [
        'PUBLIC sửa được view chuẩn, theo cột',
        'GRANT UPDATE (table_name) ON information_schema.tables TO PUBLIC',
      ],
      [
        'PUBLIC đọc được view nội bộ',
        'GRANT SELECT ON information_schema._pg_user_mappings TO PUBLIC',
      ],
      ['PUBLIC tạo được hàm hệ thống', 'GRANT CREATE ON SCHEMA pg_catalog TO PUBLIC'],
      [
        // USAGE is the only right on a language, and PUBLIC has it by default.
        'PUBLIC dùng được ngôn ngữ mà mốc không cho',
        `INSERT INTO pg_init_privs (objoid, classoid, objsubid, privtype, initprivs)
         SELECT oid, 'pg_language'::regclass, 0, 'i',
                ARRAY[makeaclitem(lanowner, lanowner, 'USAGE', false)] FROM pg_language WHERE lanname = 'sql'`,
      ],
      [
        'PUBLIC được cấp ngôn ngữ mà mốc không cho',
        `INSERT INTO pg_init_privs (objoid, classoid, objsubid, privtype, initprivs)
         SELECT oid, 'pg_language'::regclass, 0, 'i',
                ARRAY[makeaclitem(lanowner, lanowner, 'USAGE', false)] FROM pg_language WHERE lanname = 'sql'`,
        'REVOKE USAGE ON LANGUAGE sql FROM PUBLIC',
        'GRANT USAGE ON LANGUAGE sql TO PUBLIC',
      ],
      ['PUBLIC tạo được bảng ở tablespace', 'GRANT CREATE ON TABLESPACE pg_default TO PUBLIC'],
      [
        'PUBLIC dùng được foreign data wrapper',
        FOREIGN_TABLE[0]!,
        'GRANT USAGE ON FOREIGN DATA WRAPPER t12_fdw TO PUBLIC',
      ],
      [
        'PUBLIC dùng được foreign server',
        FOREIGN_TABLE[0]!,
        FOREIGN_TABLE[1]!,
        'GRANT USAGE ON FOREIGN SERVER t12_server TO PUBLIC',
      ],
      [
        'PUBLIC đọc được large object',
        'SELECT lo_create(120012)',
        'GRANT SELECT ON LARGE OBJECT 120012 TO PUBLIC',
      ],
    ];

    const INSERT_ONE = (table: string, column: string) =>
      `INSERT INTO ${table} (${column}) SELECT 'x' WHERE false`;
    /** A table of the application, which then may point to another one. */
    const FOREIGN_KEY: Action = {
      prepare: ['CREATE TABLE t12_ref (id integer)', 'ALTER TABLE t12_ref OWNER TO :app'],
      run: 'ALTER TABLE t12_ref ADD FOREIGN KEY (id) REFERENCES "user" (id)',
    };
    const NEW_BY_OWNER = (...texts: string[]) => ['SET LOCAL ROLE :owner', ...texts];
    const MIGRATIONS = 'drizzle.__drizzle_migrations';
    const CREATE_SQL_FUNCTION: Action = {
      prepare: ['GRANT CREATE ON SCHEMA public TO :app'],
      run: `CREATE FUNCTION public.t12_probe() RETURNS integer LANGUAGE sql AS 'SELECT 1'`,
    };
    /** Its station and its leader are of no interest here, so they need not exist. */
    const TEAM_120012 = [
      `ALTER TABLE team DROP CONSTRAINT team_station_id_station_id_fk,
                        DROP CONSTRAINT team_lead_user_id_user_id_fk`,
      `INSERT INTO team (id, station_id, name, lead_user_id, created_at, updated_at)
       OVERRIDING SYSTEM VALUE VALUES (120012, 0, 't12_team', 0, now(), now())`,
    ];
    /** The trigger of the log is another guard than the rights, which are what is tried here. */
    const NO_LOG_TRIGGER = 'ALTER TABLE audit_log DISABLE TRIGGER USER';
    const LOG_LINE = (table: string, column: string, value: string) =>
      `INSERT INTO ${table} (entity, entity_id, at, source, ${column})
       VALUES ('t12', '1', now(), 'SYSTEM', ${value})`;
    const FOLLOWS_TEAM = (run: string): Effect => ({
      prepare: [...TEAM_120012, LOG_LINE('audit_log', 't12_ref', '120012'), NO_LOG_TRIGGER],
      run,
      changes: 'NOT EXISTS (SELECT 1 FROM audit_log WHERE t12_ref = 120012)',
    });
    const DELETE_TEAM = 'DELETE FROM team WHERE id = 120012';
    const RENUMBER_TEAM = 'UPDATE team SET id = DEFAULT WHERE id = 120012';

    /** What each of these really opens. */
    const TRIES: Record<string, Action | Effect | Question | NotTried> = {
      'PUBLIC tạo được schema': { run: 'CREATE SCHEMA t12_probe' },
      'PUBLIC tạo được bảng ở public': { run: 'CREATE TABLE public.t12_probe ()' },
      'PUBLIC tạo được bảng ở pgboss': { run: 'CREATE TABLE pgboss.t12_probe ()' },
      'PUBLIC tạo được bảng ở drizzle': { run: 'CREATE TABLE drizzle.t12_probe ()' },
      'PUBLIC dùng được schema khác': { run: 'SELECT t12_other.t12_fn()' },
      'PUBLIC tạo được bảng ở schema khác': { run: 'CREATE TABLE t12_other.t12_probe ()' },
      'PUBLIC làm rỗng được bảng ở public': { run: 'TRUNCATE t12_table' },
      'PUBLIC làm rỗng được bảng ở pgboss': { run: 'TRUNCATE pgboss.job' },
      'PUBLIC làm rỗng được bảng ở drizzle': { run: `TRUNCATE ${MIGRATIONS}` },
      'PUBLIC tạo được trigger': {
        run: 'CREATE TRIGGER t12_probe BEFORE DELETE ON "user" FOR EACH ROW EXECUTE FUNCTION prevent_audit_log_mutation()',
      },
      'PUBLIC bảo trì được bảng': { run: 'REINDEX TABLE "user"' },
      'PUBLIC tạo được khóa ngoại': FOREIGN_KEY,
      'PUBLIC tạo được khóa ngoại trên cột': FOREIGN_KEY,
      'PUBLIC sửa được nhật ký': { run: `UPDATE audit_log SET new_value = 'x' WHERE false` },
      'PUBLIC sửa được một cột nhật ký': {
        run: `UPDATE audit_log SET new_value = 'x' WHERE false`,
      },
      'PUBLIC xóa được nhật ký': { run: 'DELETE FROM audit_log WHERE false' },
      'PUBLIC thêm được migration': { run: INSERT_ONE(MIGRATIONS, 'hash') },
      'PUBLIC thêm được migration theo cột': { run: INSERT_ONE(MIGRATIONS, 'hash') },
      'PUBLIC sửa được migration': { run: `UPDATE ${MIGRATIONS} SET hash = 'x'` },
      'PUBLIC xóa được migration': { run: `DELETE FROM ${MIGRATIONS}` },
      'PUBLIC đọc được bảng khác ở drizzle': { run: 'SELECT * FROM drizzle.t12_other' },
      'PUBLIC đọc được một cột của bảng khác ở drizzle': {
        run: 'SELECT note FROM drizzle.t12_other',
      },
      'PUBLIC đặt lại được sequence ở public': { run: `SELECT setval('t12_seq', 5)` },
      'PUBLIC đặt lại được sequence ở pgboss': { run: `SELECT setval('pgboss.t12_seq', 5)` },
      'PUBLIC dùng được sequence ở drizzle': { run: `SELECT nextval('${MIGRATIONS}_id_seq')` },
      'PUBLIC đọc được sequence ở drizzle': { run: `SELECT * FROM ${MIGRATIONS}_id_seq` },
      'làm chủ một bảng': { run: 'ALTER TABLE audit_log DISABLE TRIGGER USER' },
      'làm chủ một schema': { run: 'CREATE TABLE t12_other.t12_probe ()' },
      'làm chủ CSDL': { run: 'CREATE SCHEMA t12_probe' },
      'làm chủ một hàm': { run: 'ALTER FUNCTION t12_fn() COST 10' },
      'được cấp thẳng một hàm hệ thống': { run: `SELECT pg_read_file('PG_VERSION')` },
      'được cấp thẳng quyền trên CSDL': {
        // `PUBLIC` has the same right by default.
        prepare: ['REVOKE TEMPORARY ON DATABASE :db FROM PUBLIC'],
        run: 'CREATE TEMPORARY TABLE t12_probe ()',
      },
      'được cấp thẳng một schema hệ thống': { run: `SELECT 'pg_toast.pg_toast_1255'::regclass` },
      'được cấp thẳng một cột': { run: 'SELECT id FROM "user"' },
      'được cấp thẳng một bảng ở schema khác': {
        prepare: ['GRANT USAGE ON SCHEMA t12_other TO :app'],
        run: 'SELECT * FROM t12_other.t12_table',
      },
      'được đặt session_replication_role': { run: 'SET LOCAL session_replication_role = replica' },
      'PUBLIC đặt được session_replication_role': {
        run: 'SET LOCAL session_replication_role = replica',
      },
      'quyền mặc định cho vai trò': {
        prepare: NEW_BY_OWNER('CREATE TABLE public.t12_new (id integer)'),
        run: 'SELECT * FROM public.t12_new',
      },
      'quyền mặc định của bảng cho PUBLIC': {
        prepare: NEW_BY_OWNER('CREATE TABLE public.t12_new (id integer)'),
        run: 'SELECT * FROM public.t12_new',
      },
      'quyền mặc định của sequence cho PUBLIC': {
        prepare: NEW_BY_OWNER('CREATE SEQUENCE public.t12_new_seq'),
        run: `SELECT nextval('public.t12_new_seq')`,
      },
      'quyền mặc định của schema cho PUBLIC': {
        prepare: NEW_BY_OWNER('CREATE SCHEMA t12_other', OTHER_FN),
        run: 'SELECT t12_other.t12_fn()',
      },
      'phiên của vai trò tắt sẵn trigger': {
        notTried: 'chỉ có hiệu lực với phiên mở sau khi lưu, mà ca này không bao giờ lưu',
      },
      'phiên vào CSDL này tắt sẵn trigger': {
        notTried: 'chỉ có hiệu lực với phiên mở sau khi lưu, mà ca này không bao giờ lưu',
      },
      'gọi được hàm SECURITY DEFINER': {
        run: 'SELECT t12_fn()',
        closedBy: 'REVOKE EXECUTE ON FUNCTION t12_fn() FROM PUBLIC',
      },
      'gọi được hàm SECURITY DEFINER ở schema khác': {
        // Without this, the application cannot name it yet. The function is refused all the same.
        prepare: ['GRANT USAGE ON SCHEMA t12_other TO :app'],
        run: 'SELECT t12_other.t12_fn()',
        closedBy: 'REVOKE EXECUTE ON FUNCTION t12_other.t12_fn() FROM PUBLIC',
      },
      'trigger dùng hàm SECURITY DEFINER không gọi thẳng được': {
        prepare: [],
        run: `SELECT pgboss.create_queue('t12_probe', '{"policy": "standard", "partition": false}'::jsonb)`,
        changes: `NOT EXISTS (SELECT 1 FROM ${MIGRATIONS})`,
      },
      'PUBLIC được cấp hàm SECURITY DEFINER': { run: 'SELECT t12_fn()' },
      'PUBLIC được cấp hàm SECURITY DEFINER ở schema khác': {
        has: `(SELECT has_function_privilege(oid, 'EXECUTE') FROM pg_proc WHERE proname = 't12_fn')`,
        // The application cannot name it without a right on its schema.
        why: ['SELECT t12_other.t12_fn()', '42501'],
      },
      'view của chủ, có quyền SELECT': { run: 'SELECT * FROM t12_view' },
      'view của chủ, có quyền INSERT': { run: INSERT_ONE('t12_view', 'name') },
      'view của chủ, có quyền UPDATE': { run: `UPDATE t12_view SET name = 'x'` },
      'view của chủ, có quyền DELETE': { run: 'DELETE FROM t12_view' },
      'view của chủ, có quyền SELECT trên một cột': { run: 'SELECT name FROM t12_view' },
      'view của chủ, có quyền INSERT trên một cột': { run: INSERT_ONE('t12_view', 'name') },
      'view của chủ, có quyền UPDATE trên một cột': { run: `UPDATE t12_view SET name = 'x'` },
      'view của chủ ở pgboss': { run: 'SELECT * FROM pgboss.t12_view' },
      'view có security_invoker = false': { run: 'SELECT * FROM t12_view' },
      'view có security_barrier, không có security_invoker': { run: 'SELECT * FROM t12_view' },
      'view có security_invoker và một rule ghi': { run: 'SELECT * FROM t12_view' },
      'view lưu sẵn': { run: 'SELECT * FROM t12_view' },
      'bảng ngoài': {
        has: `has_table_privilege('t12_foreign', 'SELECT')`,
        // The wrapper of these cases has no handler, so nobody can read through it.
        why: ['SELECT * FROM t12_foreign', '55000'],
      },
      'bảng có rule': { run: 'INSERT INTO t12_ruled VALUES (1)' },
      'nhật ký là con của bảng khác': {
        prepare: [
          LOG_LINE('audit_log', 'field', 'NULL'),
          NO_LOG_TRIGGER,
          'GRANT DELETE ON t12_parent TO :app',
        ],
        run: 'DELETE FROM t12_parent',
        changes: 'NOT EXISTS (SELECT 1 FROM audit_log)',
      },
      'nhật ký là cha của bảng khác': {
        prepare: [LOG_LINE('t12_child', 'id', '0'), 'GRANT UPDATE ON t12_child TO :app'],
        run: `UPDATE t12_child SET new_value = 't12_changed'`,
        changes: `EXISTS (SELECT 1 FROM audit_log WHERE new_value = 't12_changed')`,
      },
      'bảng migration là con của bảng khác': {
        prepare: ['GRANT DELETE ON t12_parent TO :app'],
        run: 'DELETE FROM t12_parent',
        changes: `NOT EXISTS (SELECT 1 FROM ${MIGRATIONS})`,
      },
      'bảng migration là cha của bảng khác': {
        prepare: ['GRANT INSERT ON t12_child TO :app'],
        run: `INSERT INTO t12_child (id, hash, created_at) VALUES (0, 't12', 0)`,
        changes: `EXISTS (SELECT 1 FROM ${MIGRATIONS} WHERE hash = 't12')`,
      },
      'nhật ký có khóa ngoại ON DELETE CASCADE': FOLLOWS_TEAM(DELETE_TEAM),
      'nhật ký có khóa ngoại ON DELETE SET NULL': FOLLOWS_TEAM(DELETE_TEAM),
      'nhật ký có khóa ngoại ON DELETE SET DEFAULT': FOLLOWS_TEAM(DELETE_TEAM),
      'nhật ký có khóa ngoại ON UPDATE CASCADE': FOLLOWS_TEAM(RENUMBER_TEAM),
      'nhật ký có khóa ngoại ON UPDATE SET NULL': FOLLOWS_TEAM(RENUMBER_TEAM),
      'nhật ký có khóa ngoại ON UPDATE SET DEFAULT': FOLLOWS_TEAM(RENUMBER_TEAM),
      'bảng khác ở drizzle có khóa ngoại kéo theo': {
        prepare: [...TEAM_120012, 'INSERT INTO drizzle.t12_other VALUES (120012)'],
        run: DELETE_TEAM,
        changes: 'NOT EXISTS (SELECT 1 FROM drizzle.t12_other)',
      },
      'PUBLIC đọc được tệp của máy chủ': { run: `SELECT pg_read_file('PG_VERSION')` },
      'PUBLIC đọc được mật khẩu': {
        run: 'SELECT count(*) FROM pg_authid WHERE rolpassword <> $$$$',
      },
      'PUBLIC đọc được mật khẩu, theo cột': { run: 'SELECT count(rolpassword) FROM pg_authid' },
      'PUBLIC sửa được bảng hệ thống': {
        // PostgreSQL gives no write on such a table to an ordinary role, whatever its list says, and
        // `has_table_privilege` answers the same. So this reads the list.
        has: `EXISTS (
          SELECT 1 FROM pg_class c, aclexplode(c.relacl) g
          WHERE c.oid = 'pg_class'::regclass AND g.grantee = 0 AND g.privilege_type = 'UPDATE'
        )`,
        why: ['UPDATE pg_class SET relname = relname WHERE false', '42501'],
      },
      'PUBLIC đọc được bảng TOAST của hệ thống': {
        has: `(SELECT has_table_privilege(oid, 'SELECT') FROM pg_class WHERE relname = 'pg_toast_1255')`,
        // Nobody but the administrator can name what is in this schema.
        why: ['SELECT count(*) FROM pg_toast.pg_toast_1255', '42501'],
      },
      'PUBLIC sửa được view chuẩn': {
        has: `has_table_privilege('information_schema.tables', 'UPDATE')`,
        // This view takes no write from anybody.
        why: [`UPDATE information_schema.tables SET table_name = 'x'`, '55000'],
      },
      'PUBLIC sửa được view chuẩn, theo cột': {
        has: `has_column_privilege('information_schema.tables', 'table_name', 'UPDATE')`,
        why: [`UPDATE information_schema.tables SET table_name = 'x'`, '55000'],
      },
      'PUBLIC đọc được view nội bộ': {
        run: 'SELECT count(*) FROM information_schema._pg_user_mappings',
      },
      'PUBLIC tạo được hàm hệ thống': {
        run: `CREATE FUNCTION pg_catalog.t12_probe() RETURNS integer LANGUAGE sql AS 'SELECT 1'`,
      },
      'PUBLIC dùng được ngôn ngữ mà mốc không cho': {
        ...CREATE_SQL_FUNCTION,
        closedBy: 'REVOKE USAGE ON LANGUAGE sql FROM PUBLIC',
      },
      'PUBLIC được cấp ngôn ngữ mà mốc không cho': CREATE_SQL_FUNCTION,
      'PUBLIC tạo được bảng ở tablespace': {
        has: `has_tablespace_privilege('pg_default', 'CREATE')`,
        // PostgreSQL does not ask for the right on the tablespace that the database uses anyway.
        why: ['CREATE TEMPORARY TABLE t12_probe () TABLESPACE pg_default', null],
      },
      'PUBLIC dùng được foreign data wrapper': {
        run: 'CREATE SERVER t12_probe FOREIGN DATA WRAPPER t12_fdw',
      },
      'PUBLIC dùng được foreign server': {
        run: 'CREATE USER MAPPING FOR CURRENT_USER SERVER t12_server',
      },
      'PUBLIC đọc được large object': { run: 'SELECT lo_get(120012)' },
    };

    it('H4: ca nào cũng khai báo cách thử bằng vai trò ứng dụng, chỉ hai ca này không thử được', () => {
      const names = UNSAFE.map(([name]) => name);
      expect(Object.keys(TRIES).sort()).toEqual([...names].sort());
      expect(names.filter((name) => 'notTried' in TRIES[name]!)).toEqual([
        'phiên của vai trò tắt sẵn trigger',
        'phiên vào CSDL này tắt sẵn trigger',
      ]);
    });

    it.each(UNSAFE)('%s: APP_ROLE_UNSAFE', async (name, ...texts) => {
      const tried = TRIES[name]!;
      const right = texts.pop()!;
      await withStatements(texts, async (tx) => {
        if ('notTried' in tried) {
          await tx.execute(statementOf(right));
        } else if ('has' in tried) {
          expect(await answerToApp(tx, tried.has)).toEqual(['false']);
          await tx.execute(statementOf(right));
          expect(await answerToApp(tx, tried.has)).toEqual(['true']);
          const [run, code] = tried.why;
          expect(await codeAsApp(tx, { run })).toBe(code);
        } else if ('changes' in tried) {
          expect(await changesByApp(tx, tried)).toEqual(['false']);
          await tx.execute(statementOf(right));
          expect(await changesByApp(tx, tried)).toEqual(['true']);
        } else if (tried.closedBy !== undefined) {
          const { prepare = [], run, closedBy } = tried;
          await tx.execute(statementOf(right));
          await takenBack(tx, async (prepared) => {
            for (const text of prepare) {
              await prepared.execute(statementOf(text));
            }
            // Only `closedBy` stands between the two.
            expect(await codeAsApp(prepared, { run })).toBe(null);
            expect(await codeAsApp(prepared, { prepare: [closedBy], run })).toBe('42501');
          });
        } else {
          expect(await codeAsApp(tx, tried)).toBe('42501');
          await tx.execute(statementOf(right));
          expect(await codeAsApp(tx, tried)).toBe(null);
        }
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

    const OTHER_SCHEMA_TABLE = [
      'CREATE SCHEMA t12_other',
      'CREATE TABLE t12_other.t12_table (id integer, note text)',
    ];
    it.each<[string, ...string[]]>([
      ['PUBLIC đọc bảng migration', 'GRANT SELECT ON drizzle.__drizzle_migrations TO PUBLIC'],
      [
        'PUBLIC đọc một cột migration',
        'GRANT SELECT (id) ON drizzle.__drizzle_migrations TO PUBLIC',
      ],
      ...['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'TRIGGER', 'REFERENCES', 'MAINTAIN'].map(
        (right): [string, ...string[]] => [
          `PUBLIC có ${right} trên hàng đợi`,
          `GRANT ${right} ON pgboss.queue TO PUBLIC`,
        ],
      ),
      ...['INSERT', 'UPDATE', 'REFERENCES'].map((right): [string, ...string[]] => [
        `PUBLIC có ${right} trên một cột hàng đợi`,
        `GRANT ${right} (table_name) ON pgboss.queue TO PUBLIC`,
      ]),
      ['PUBLIC ghi được bảng ở public', 'GRANT INSERT ON "user" TO PUBLIC'],
      [
        'PUBLIC ghi được bảng ở schema khác',
        ...OTHER_SCHEMA_TABLE,
        'GRANT INSERT ON t12_other.t12_table TO PUBLIC',
      ],
      [
        'PUBLIC ghi được view',
        'CREATE VIEW t12_view AS SELECT * FROM pgboss.queue',
        'GRANT UPDATE ON t12_view TO PUBLIC',
      ],
      [
        'PUBLIC làm mới được view lưu sẵn',
        `CREATE MATERIALIZED ${VIEW}`,
        'GRANT MAINTAIN ON t12_view TO PUBLIC',
      ],
      ['PUBLIC ghi được bảng ngoài', ...FOREIGN_TABLE, 'GRANT INSERT ON t12_foreign TO PUBLIC'],
      // Not a way to use the rights of the owner by itself, but the role can put its own trigger there.
      [
        'PUBLIC đặt được trigger trên view security_invoker',
        'CREATE VIEW t12_view WITH (security_invoker = true) AS SELECT id, name FROM team',
        'GRANT TRIGGER ON t12_view TO PUBLIC',
      ],
      [
        'PUBLIC đặt được trigger trên bảng ngoài',
        ...FOREIGN_TABLE,
        'GRANT TRIGGER ON t12_foreign TO PUBLIC',
      ],
      [
        'PUBLIC ghi được bảng phân vùng',
        'CREATE TABLE t12_parts (id integer) PARTITION BY LIST (id)',
        'GRANT INSERT ON t12_parts TO PUBLIC',
      ],
      ...['USAGE', 'UPDATE'].map((right): [string, ...string[]] => [
        `PUBLIC có ${right} trên sequence`,
        `GRANT ${right} ON SEQUENCE drizzle.__drizzle_migrations_id_seq TO PUBLIC`,
      ]),
      ['PUBLIC tạo được schema', 'GRANT CREATE ON DATABASE :db TO PUBLIC'],
      ['PUBLIC tạo được bảng ở public', 'GRANT CREATE ON SCHEMA public TO PUBLIC'],
      ['PUBLIC tạo được hàm hệ thống', 'GRANT CREATE ON SCHEMA pg_catalog TO PUBLIC'],
      [
        'PUBLIC tạo được bảng ở schema khác',
        OTHER_SCHEMA_TABLE[0]!,
        'GRANT CREATE ON SCHEMA t12_other TO PUBLIC',
      ],
      ['gọi được hàm SECURITY DEFINER', `CREATE FUNCTION t12_fn() ${DEFINER_FN}`],
      ...['TABLES', 'SEQUENCES', 'SCHEMAS'].map((kind): [string, ...string[]] => [
        `quyền mặc định trên ${kind} cho PUBLIC`,
        `ALTER DEFAULT PRIVILEGES FOR ROLE :owner GRANT USAGE ON ${kind} TO PUBLIC`.replace(
          'USAGE ON TABLES',
          'SELECT ON TABLES',
        ),
      ]),
      [
        'quyền mặc định cho vai trò',
        'ALTER DEFAULT PRIVILEGES FOR ROLE :owner GRANT SELECT ON TABLES TO :app',
      ],
      ['làm chủ một bảng', 'ALTER TABLE audit_log OWNER TO :app'],
      ['làm chủ CSDL', 'ALTER DATABASE :db OWNER TO :app'],
      [
        // With `public`, the owner of the database can also create there, and that is refused anyway.
        'làm chủ CSDL không có schema public',
        'ALTER DATABASE :db OWNER TO :app',
        'DROP SCHEMA public CASCADE',
      ],
      [
        'được cấp thẳng ở schema khác',
        ...OTHER_SCHEMA_TABLE,
        'GRANT SELECT ON t12_other.t12_table TO :app',
      ],
      ['được cấp thẳng một hàm hệ thống', 'GRANT EXECUTE ON FUNCTION pg_read_file(text) TO :app'],
      ['được cấp thẳng một tablespace', 'GRANT CREATE ON TABLESPACE pg_default TO :app'],
      ['có tên trong một policy', 'CREATE POLICY t12_policy ON team TO :app USING (true)'],
      ['PUBLIC đọc được view của chủ', `CREATE ${VIEW}`, 'GRANT SELECT ON t12_view TO PUBLIC'],
      [
        'PUBLIC đọc được một cột của view của chủ',
        `CREATE ${VIEW}`,
        'GRANT SELECT (name) ON t12_view TO PUBLIC',
      ],
      [
        'PUBLIC đọc được view của chủ ở schema khác',
        OTHER_SCHEMA_TABLE[0]!,
        'CREATE VIEW t12_other.t12_view AS SELECT id FROM team',
        'GRANT SELECT ON t12_other.t12_view TO PUBLIC',
      ],
    ])('markNotReady: %s thì báo lỗi, không đổi quyền nào', async (_name, ...texts) => {
      await withStatements(texts, async (tx) => {
        const before = await accessListsOf(tx);
        expect(await codeOf(() => markNotReady(tx, testDb.role))).toBe('APP_ROLE_UNSAFE');
        expect(await accessListsOf(tx)).toEqual(before);
      });
    });

    /** Rights beyond the list, one for each kind of object that has its own `REVOKE`. */
    const EXTRA_GRANTS = [
      ['GRANT CONNECT ON DATABASE :db TO :app', 'database current CONNECT'],
      ['GRANT CREATE ON SCHEMA pgboss TO :app', 'schema pgboss CREATE'],
      ['GRANT TRUNCATE ON pgboss.queue TO :app', 'table pgboss.queue TRUNCATE'],
      [
        'GRANT UPDATE ON SEQUENCE drizzle.__drizzle_migrations_id_seq TO :app',
        'sequence drizzle.__drizzle_migrations_id_seq UPDATE',
      ],
      [
        'GRANT EXECUTE ON FUNCTION prevent_audit_log_mutation() TO :app',
        'routine prevent_audit_log_mutation() EXECUTE',
      ],
    ] as const;

    it.each<[string, string[]]>([
      ['chỉ có quyền đã duyệt', []],
      [
        'có mọi quyền cấp thẳng',
        [
          ...EXTRA_GRANTS.map(([text]) => text),
          'GRANT INSERT, UPDATE, DELETE, TRUNCATE ON pgboss.queue TO :app',
          'GRANT ALL ON ALL TABLES IN SCHEMA public, pgboss, drizzle TO :app',
          'GRANT UPDATE (table_name) ON pgboss.queue TO :app',
        ],
      ],
      [
        'có view của chủ do cấp thẳng',
        ['CREATE VIEW t12_view AS SELECT * FROM pgboss.queue', 'GRANT ALL ON t12_view TO :app'],
      ],
      ['có quyền ở CSDL khác', ['GRANT CONNECT ON DATABASE template1 TO :app']],
      ['PUBLIC chỉ đọc được bảng khác', ['GRANT SELECT ON "user" TO PUBLIC']],
      [
        'PUBLIC chỉ đọc được sequence',
        ['GRANT SELECT ON SEQUENCE drizzle.__drizzle_migrations_id_seq TO PUBLIC'],
      ],
      [
        'PUBLIC dùng được schema khác',
        [...OTHER_SCHEMA_TABLE, 'GRANT USAGE ON SCHEMA t12_other TO PUBLIC'],
      ],
      [
        'hàm SECURITY DEFINER không gọi được',
        [
          `CREATE FUNCTION t12_fn() ${DEFINER_FN}`,
          'REVOKE EXECUTE ON FUNCTION t12_fn() FROM PUBLIC',
        ],
      ],
      [
        'quyền mặc định cho vai trò khác',
        ['ALTER DEFAULT PRIVILEGES FOR ROLE :owner GRANT SELECT ON TABLES TO pg_monitor'],
      ],
      [
        'PUBLIC đọc được view có security_invoker',
        [
          'CREATE VIEW t12_view WITH (security_invoker = true) AS SELECT id FROM team',
          'GRANT SELECT ON t12_view TO PUBLIC',
        ],
      ],
      [
        'PUBLIC đọc được bảng khác ở drizzle',
        [
          'CREATE TABLE drizzle.t12_other (id integer)',
          'GRANT SELECT ON drizzle.t12_other TO PUBLIC',
        ],
      ],
      [
        'PUBLIC đọc được bảng cùng tên bảng migration ở schema khác',
        [
          'CREATE TABLE public.__drizzle_migrations (id integer)',
          'GRANT SELECT ON public.__drizzle_migrations TO PUBLIC',
        ],
      ],
      ['phiên này có bảng tạm', ['CREATE TEMPORARY TABLE t12_temp (id integer)']],
      ['có tên ở CSDL khác', [IN_OTHER_DATABASE]],
    ])('markNotReady: %s thì thu hết, không đổi quyền của PUBLIC', async (_name, texts) => {
      await withStatements(texts, async (tx) => {
        const everybody = await publicGrants(tx);
        expect(await directGrants(tx, testDb.role)).not.toEqual([]);
        expect(await codeOf(() => markNotReady(tx, testDb.role))).toBe(null);
        expect(await directGrants(tx, testDb.role)).toEqual([]);
        expect(await publicGrants(tx)).toEqual(everybody);
      });
    });

    it('markNotReady: CSDL không có schema nào của ứng dụng thì chỉ thu quyền trên CSDL', async () => {
      const texts = [
        'DROP SCHEMA public, pgboss, drizzle CASCADE',
        'GRANT CONNECT ON DATABASE :db TO :app',
      ];
      await withStatements(texts, async (tx) => {
        expect(await directGrants(tx, testDb.role)).toEqual(['database current CONNECT']);
        expect(await codeOf(() => markNotReady(tx, testDb.role))).toBe(null);
        expect(await directGrants(tx, testDb.role)).toEqual([]);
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
      await admin.db.execute(statementOf(spoil));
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
        await admin.db.execute(statementOf(repair));
        await applyAppGrants(db, testDb.role);
      }
    });

    /**
     * `run` fails in the end, and every right is as before. A statement on another connection than the
     * transaction would commit its own part, or wait for the transaction: the limit ends that wait.
     */
    async function expectAllTakenBack(run: (db: Db) => Promise<void>, expected: string) {
      const { db } = testDb.owner;
      const limited = await createDb({
        kind: 'pg',
        url: pgUrlOf(testDb.ownerUrl, { params: { lock_timeout: '3000' } }),
        connectionTimeoutMillis: 3000,
      });
      try {
        await markNotReady(db, testDb.role);
        for (const [text] of EXTRA_GRANTS) {
          await admin.db.execute(statementOf(text));
        }
        expect(await directGrants(db, testDb.role)).toEqual(
          EXTRA_GRANTS.map(([, line]) => line).sort(),
        );
        const before = await accessListsOf(db);
        expect(await codeOf(() => run(limited.db))).toBe(expected);
        expect(await accessListsOf(db)).toEqual(before);
      } finally {
        await limited.close();
        await applyAppGrants(db, testDb.role);
      }
    }

    it('K2: applyAppGrants hỏng ở phép kiểm cuối: quyền dư của từng loại vẫn y như trước', async () => {
      let checks = 0;
      await expectAllTakenBack(
        (db) =>
          applyAppGrants(db, testDb.role, () => {
            checks += 1;
            throw Object.assign(new Error('check'), { severity: 'ERROR', code: 'P0001' });
          }),
        'P0001',
      );
      expect(checks).toBe(1);
    });

    it('K2: markNotReady hỏng ở phép kiểm cuối: quyền dư của từng loại vẫn y như trước', async () => {
      // Not before the preparation, which also calls `markNotReady`.
      await expectAllTakenBack(async (db) => {
        await admin.db.execute(sql`GRANT TRUNCATE ON "user" TO PUBLIC`);
        try {
          await markNotReady(db, testDb.role);
        } finally {
          await admin.db.execute(sql`REVOKE TRUNCATE ON "user" FROM PUBLIC`);
        }
      }, 'APP_ROLE_UNSAFE');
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
