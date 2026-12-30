import { sql, type SQL } from 'drizzle-orm';
import type { Db } from './client.js';
import { extractRows } from './pg-utils.js';

/** The role of the API and the worker. The owner of the database is another role. */
export const APP_ROLE = 'vpm_app';

/** Tables of schema `public` that only take new rows. Add every new table of this kind here. */
export const APPEND_ONLY_TABLES = ['audit_log'] as const;

const ROLE_NAME_RE = /^[a-z_][a-z0-9_]{0,62}$/;

export class AppRoleError extends Error {
  constructor(code: 'APP_ROLE_MISSING' | 'APP_ROLE_UNSAFE') {
    super(code);
    this.name = 'AppRoleError';
  }
}

function roleIdentifier(appRole: string): SQL {
  if (!ROLE_NAME_RE.test(appRole)) {
    throw new TypeError('Invalid role name');
  }
  return sql`${sql.identifier(appRole)}`;
}

/** The role must exist, without any administration right, and must not be a member of any role. */
export async function assertAppRole(db: Db, appRole: string = APP_ROLE): Promise<void> {
  roleIdentifier(appRole);
  const result = await db.execute(sql`
    SELECT (
      r.rolsuper
      OR r.rolcreatedb
      OR r.rolcreaterole
      OR r.rolreplication
      OR r.rolbypassrls
      OR EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member = r.oid)
    ) AS unsafe
    FROM pg_roles r
    WHERE r.rolname = ${appRole}
  `);
  const role = extractRows<{ unsafe: boolean }>(result)[0];
  if (role === undefined) {
    throw new AppRoleError('APP_ROLE_MISSING');
  }
  if (role.unsafe !== false) {
    throw new AppRoleError('APP_ROLE_UNSAFE');
  }
}

/** The schemas that `applyAppGrants` works on. */
const OUR_SCHEMAS = ['public', 'pgboss', 'drizzle'] as const;

/**
 * The tables and views of `information_schema` that initdb does not open to `PUBLIC`. It opens all the
 * others for reading. `pg_init_privs` has no line for this schema: initdb fills that table first, and
 * makes the schema after it. So the names stand here, as in PostgreSQL 17.
 */
export const CLOSED_INFORMATION_SCHEMA = [
  '_pg_foreign_data_wrappers',
  '_pg_foreign_servers',
  '_pg_foreign_table_columns',
  '_pg_foreign_tables',
  '_pg_user_mappings',
  'sql_parts',
  'transforms',
] as const;

const listOf = (names: readonly string[], toSql: (name: string) => SQL): SQL =>
  sql.join(names.map(toSql), sql`, `);

/** Schemas that a person made. All others belong to PostgreSQL. */
const NOT_OF_POSTGRES = sql`n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'`;

/** The role and this database, as `app`. The conditions below read it. */
const appRow = (appRole: string): SQL => sql`
  app AS (
    SELECT r.oid, d.oid AS database
    FROM pg_roles r, pg_database d
    WHERE r.rolname = ${appRole} AND d.datname = current_database()
  )`;

const CAN_CREATE = sql`(
  has_database_privilege(app.oid, app.database, 'CREATE')
  OR EXISTS (
    SELECT 1 FROM pg_namespace n
    -- PostgreSQL answers for the temporary schema of this session, not for the one of the role.
    WHERE n.nspname !~ '^pg_temp_' AND has_schema_privilege(app.oid, n.oid, 'CREATE')
  )
)`;

/** Such a function runs with the rights of its owner. */
const CAN_CALL_AS_OWNER = sql`EXISTS (
  SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE ${NOT_OF_POSTGRES} AND p.prosecdef AND has_function_privilege(app.oid, p.oid, 'EXECUTE')
)`;

/**
 * What is behind a view, a foreign table or a rule is read and written as its owner. That also holds
 * for a rule on a view with `security_invoker`, unless it is the `SELECT` of the view. The other
 * rights on them are refused as on every table.
 */
const CAN_USE_AS_OWNER = sql`EXISTS (
  SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE ${NOT_OF_POSTGRES}
    AND (
      c.relkind IN ('m', 'f')
      OR (c.relkind = 'v' AND NOT coalesce((
        SELECT o.option_value::boolean FROM pg_options_to_table(c.reloptions) o
        WHERE o.option_name = 'security_invoker'
      ), false))
      OR EXISTS (SELECT 1 FROM pg_rewrite w WHERE w.ev_class = c.oid AND w.ev_type <> '1')
    )
    AND (
      has_table_privilege(app.oid, c.oid, 'DELETE')
      OR has_any_column_privilege(app.oid, c.oid, 'SELECT, INSERT, UPDATE')
    )
)`;

/** Rights that everybody will have on what is made later. */
const PUBLIC_GETS_NEW_OBJECTS = sql`EXISTS (
  SELECT 1 FROM pg_default_acl a CROSS JOIN LATERAL aclexplode(a.defaclacl) g
  WHERE a.defaclobjtype IN ('r', 'S', 'n') AND g.grantee = 0
)`;

/**
 * Takes away everything that was granted to the role itself on this database, on the schemas and on
 * what is in them. It never touches the rights of `PUBLIC`.
 */
async function revokeDirectGrants(
  db: Db,
  role: SQL,
  schemaNames: readonly string[],
): Promise<void> {
  // `quote_ident` in the server: the name of the database is not ours to choose.
  const result = await db.execute(sql`SELECT quote_ident(current_database()) AS name`);
  const database = sql.raw(extractRows<{ name: string }>(result)[0]!.name);
  await db.execute(sql`REVOKE ALL ON DATABASE ${database} FROM ${role}`);
  if (schemaNames.length === 0) {
    return;
  }
  const schemas = listOf(schemaNames, (name) => sql`${sql.identifier(name)}`);
  await db.execute(sql`REVOKE ALL ON SCHEMA ${schemas} FROM ${role}`);
  await db.execute(sql`REVOKE ALL ON ALL TABLES IN SCHEMA ${schemas} FROM ${role}`);
  await db.execute(sql`REVOKE ALL ON ALL SEQUENCES IN SCHEMA ${schemas} FROM ${role}`);
  await db.execute(sql`REVOKE ALL ON ALL ROUTINES IN SCHEMA ${schemas} FROM ${role}`);
}

/**
 * From here until `applyAppGrants`, the role can write nothing and cannot read the migration table,
 * not through an object that works with the rights of its owner either. Without that table, the API
 * and the worker stop when they start. Without any write, nothing that the command checks can change
 * before pg-boss uses it as the owner.
 *
 * It takes away what was granted to the role itself. Whatever is left comes from somewhere else:
 * `PUBLIC`, owning an object, default privileges, a grant outside our schemas. Then this throws and
 * changes nothing. On an empty database it stops before the first migration makes a table that the
 * role could read at once.
 */
export async function markNotReady(db: Db, appRole: string = APP_ROLE): Promise<void> {
  const role = roleIdentifier(appRole);
  await db.transaction(async (tx) => {
    const result = await tx.execute(sql`
      SELECT nspname::text AS name FROM pg_namespace
      WHERE nspname IN (${listOf(OUR_SCHEMAS, (name) => sql`${name}`)})
    `);
    await revokeDirectGrants(
      tx,
      role,
      extractRows<{ name: string }>(result).map(({ name }) => name),
    );

    await assertNoRight(
      tx,
      sql`EXISTS (
        WITH ${appRow(appRole)}
        SELECT 1 FROM app WHERE
          -- Owns something, or is named in an access list, a default one too. Not in other databases.
          EXISTS (
            SELECT 1 FROM pg_shdepend s
            WHERE s.refclassid = 'pg_authid'::regclass AND s.refobjid = app.oid
              AND (s.dbid = app.database OR s.dbid = 0)
              AND NOT (s.classid = 'pg_database'::regclass AND s.objid <> app.database)
          )
          OR ${CAN_CREATE}

          -- Anything but reading. A trigger of the role would run with the rights of the owner.
          OR EXISTS (
            SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE ${NOT_OF_POSTGRES} AND CASE
              WHEN c.relkind IN ('r', 'p', 'v', 'm', 'f') THEN
                has_table_privilege(app.oid, c.oid, 'DELETE, TRUNCATE, TRIGGER, MAINTAIN')
                OR has_any_column_privilege(app.oid, c.oid, 'INSERT, UPDATE, REFERENCES')
              WHEN c.relkind = 'S' THEN has_sequence_privilege(app.oid, c.oid, 'USAGE, UPDATE')
              ELSE false
            END
          )
          OR EXISTS (
            SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'drizzle' AND c.relname = '__drizzle_migrations'
              AND has_any_column_privilege(app.oid, c.oid, 'SELECT')
          )
          OR ${CAN_USE_AS_OWNER}
          OR ${CAN_CALL_AS_OWNER}
          OR ${PUBLIC_GETS_NEW_OBJECTS}
      )`,
    );
  });
}

/** `condition` must be false in the database. */
async function assertNoRight(db: Db, condition: SQL): Promise<void> {
  const result = await db.execute(sql`SELECT ${condition} AS extra`);
  if (extractRows<{ extra: boolean }>(result)[0]?.extra !== false) {
    throw new AppRoleError('APP_ROLE_UNSAFE');
  }
}

/**
 * What the role can really do must not go beyond the list that `applyAppGrants` grants, plus what
 * PostgreSQL gives to `PUBLIC` in a new database. `REVOKE … FROM` the role does not reach a right that
 * comes from `PUBLIC`, from owning an object, from a setting or from the rights of another role.
 *
 * Every way to use the rights of the owner is refused as a kind, whatever it does: a view without
 * `security_invoker`, a rule, a parent table, a cascading foreign key, a `SECURITY DEFINER` function.
 */
export async function assertNoExtraRights(db: Db, appRole: string = APP_ROLE): Promise<void> {
  roleIdentifier(appRole);
  const appendOnly = listOf(APPEND_ONLY_TABLES, (table) => sql`${table}`);
  const closed = listOf(CLOSED_INFORMATION_SCHEMA, (table) => sql`${table}`);
  await assertNoRight(
    db,
    sql`EXISTS (
      WITH ${appRow(appRole)},
      ours AS (
        SELECT n.oid, n.nspname FROM pg_namespace n
        WHERE n.nspname IN (${listOf(OUR_SCHEMAS, (name) => sql`${name}`)})
      ),
      rel AS (
        SELECT c.oid, c.relkind, c.relname, n.nspname
        FROM pg_class c JOIN ours n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
      )
      SELECT 1 FROM app WHERE
        ${CAN_CREATE}
        OR EXISTS (
          SELECT 1 FROM pg_namespace n
          WHERE n.oid NOT IN (SELECT oid FROM ours) AND ${NOT_OF_POSTGRES}
            AND has_schema_privilege(app.oid, n.oid, 'USAGE')
        )

        -- Tables and sequences. CASE, because each function refuses the other kind.
        OR EXISTS (
          SELECT 1 FROM rel c WHERE CASE WHEN c.relkind = 'S' THEN
            has_sequence_privilege(app.oid, c.oid, 'UPDATE')
            OR (c.nspname = 'drizzle' AND has_sequence_privilege(app.oid, c.oid, 'USAGE, SELECT'))
          ELSE
            has_table_privilege(app.oid, c.oid, 'TRUNCATE, TRIGGER, MAINTAIN')
            OR has_any_column_privilege(app.oid, c.oid, 'REFERENCES')
            OR (c.nspname = 'public' AND c.relname IN (${appendOnly}) AND (
              has_table_privilege(app.oid, c.oid, 'DELETE')
              OR has_any_column_privilege(app.oid, c.oid, 'UPDATE')
            ))
            OR (c.nspname = 'drizzle' AND (
              has_table_privilege(app.oid, c.oid, 'DELETE')
              OR has_any_column_privilege(app.oid, c.oid, 'INSERT, UPDATE')
              OR (c.relname <> '__drizzle_migrations'
                AND has_any_column_privilege(app.oid, c.oid, 'SELECT'))
            ))
          END
        )

        OR ${CAN_USE_AS_OWNER}

        -- A table that the role may not change: not through a parent, not through rows that a child
        -- adds, and not by a change of the row that a foreign key points to.
        OR EXISTS (
          SELECT 1 FROM rel c
          WHERE (c.nspname = 'drizzle' OR (c.nspname = 'public' AND c.relname IN (${appendOnly})))
            AND (
              EXISTS (SELECT 1 FROM pg_inherits i WHERE c.oid IN (i.inhrelid, i.inhparent))
              OR EXISTS (
                SELECT 1 FROM pg_constraint k
                WHERE k.conrelid = c.oid AND k.contype = 'f'
                  AND (k.confdeltype IN ('c', 'n', 'd') OR k.confupdtype IN ('c', 'n', 'd'))
              )
            )
        )

        -- Everything the role owns ('o') or is named for in an access list ('a'), of any kind. The
        -- grants of applyAppGrants are the only ones expected. Other databases are not looked at.
        OR EXISTS (
          SELECT 1 FROM pg_shdepend s
          WHERE s.refclassid = 'pg_authid'::regclass AND s.refobjid = app.oid
            AND (s.dbid = app.database OR s.dbid = 0)
            AND NOT (s.classid = 'pg_database'::regclass AND s.objid <> app.database)
            AND (s.deptype = 'o' OR (s.deptype = 'a' AND NOT (s.objsubid = 0 AND (
              (s.classid = 'pg_namespace'::regclass AND s.objid IN (SELECT oid FROM ours))
              OR (s.classid = 'pg_class'::regclass AND s.objid IN (SELECT oid FROM rel))
            ))))
        )

        OR ${PUBLIC_GETS_NEW_OBJECTS}
        OR EXISTS (
          SELECT 1 FROM pg_parameter_acl a CROSS JOIN LATERAL aclexplode(a.paracl) g
          WHERE g.grantee = 0
        )

        -- A session that starts with this setting runs no trigger and checks no foreign key.
        OR EXISTS (
          SELECT 1 FROM pg_db_role_setting s CROSS JOIN LATERAL unnest(s.setconfig) c
          WHERE s.setdatabase IN (0, app.database) AND s.setrole IN (0, app.oid)
            AND starts_with(c, 'session_replication_role=')
        )

        -- A trigger calls its function without asking for the right to execute it.
        OR ${CAN_CALL_AS_OWNER}
        OR EXISTS (
          SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
          WHERE t.tgrelid IN (SELECT oid FROM rel) AND p.prosecdef
        )

        -- What PUBLIC may do with an object of the server, beyond what initdb gave: the list that
        -- initdb left in pg_init_privs, or without one the default list of its kind.
        OR EXISTS (
          WITH system AS (
            SELECT n.oid, n.nspname FROM pg_namespace n
            WHERE n.nspname IN ('pg_catalog', 'information_schema', 'pg_toast')
          ),
          object (classid, objid, subid, kind, acl, owner, initial_read) AS (
            SELECT 'pg_proc'::regclass, p.oid, 0, 'f'::"char", p.proacl, p.proowner, false
              FROM pg_proc p WHERE p.pronamespace IN (SELECT oid FROM system)
            UNION ALL
            -- See CLOSED_INFORMATION_SCHEMA.
            SELECT 'pg_class'::regclass, c.oid, 0, 'r'::"char", c.relacl, c.relowner,
                   n.nspname = 'information_schema' AND c.relname NOT IN (${closed})
              FROM pg_class c JOIN system n ON n.oid = c.relnamespace
            UNION ALL
            SELECT 'pg_class'::regclass, c.oid, a.attnum::integer, 'c'::"char", a.attacl,
                   c.relowner, false
              FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
              WHERE c.relnamespace IN (SELECT oid FROM system)
            UNION ALL
            SELECT 'pg_language'::regclass, oid, 0, 'l'::"char", lanacl, lanowner, false
              FROM pg_language
            UNION ALL
            SELECT 'pg_tablespace'::regclass, oid, 0, 't'::"char", spcacl, spcowner, false
              FROM pg_tablespace
            UNION ALL
            SELECT 'pg_foreign_data_wrapper'::regclass, oid, 0, 'F'::"char", fdwacl, fdwowner, false
              FROM pg_foreign_data_wrapper
            UNION ALL
            SELECT 'pg_foreign_server'::regclass, oid, 0, 'S'::"char", srvacl, srvowner, false
              FROM pg_foreign_server
            UNION ALL
            SELECT 'pg_largeobject'::regclass, oid, 0, 'L'::"char", lomacl, lomowner, false
              FROM pg_largeobject_metadata
          )
          SELECT 1 FROM object o
          LEFT JOIN pg_init_privs i
            ON i.classoid = o.classid AND i.objoid = o.objid AND i.objsubid = o.subid
          CROSS JOIN LATERAL aclexplode(coalesce(o.acl, acldefault(o.kind, o.owner))) g
          WHERE (o.acl IS NOT NULL OR i.initprivs IS NOT NULL)
            AND g.grantee = 0
            AND NOT (o.initial_read AND g.privilege_type = 'SELECT')
            AND NOT EXISTS (
              SELECT 1 FROM aclexplode(coalesce(i.initprivs, acldefault(o.kind, o.owner))) b
              WHERE b.grantee = 0 AND b.privilege_type = g.privilege_type
            )
        )
    )`,
  );
}

/**
 * Takes away everything that was granted to the role itself, then grants the list again, in one
 * transaction. The result does not depend on what was there before. Call it after both migrations:
 * it needs all three schemas. It never touches the rights of `PUBLIC`.
 *
 * `beforeCommit` is the last check before the application may start. When it throws, or when the role
 * can do more than the list, every right stays as it was.
 */
export async function applyAppGrants(
  db: Db,
  appRole: string = APP_ROLE,
  beforeCommit?: () => Promise<void>,
): Promise<void> {
  const role = roleIdentifier(appRole);
  await db.transaction(async (tx) => {
    await assertAppRole(tx, appRole);

    await revokeDirectGrants(tx, role, OUR_SCHEMAS);

    // No right on the database itself: the role connects through `PUBLIC`, so that the restore
    // script can lock everybody out by taking that one right.
    await tx.execute(sql`GRANT USAGE ON SCHEMA public, pgboss, drizzle TO ${role}`);
    await tx.execute(
      sql`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public, pgboss TO ${role}`,
    );
    for (const table of APPEND_ONLY_TABLES) {
      await tx.execute(
        sql`REVOKE UPDATE, DELETE ON TABLE public.${sql.identifier(table)} FROM ${role}`,
      );
    }
    await tx.execute(sql`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public, pgboss TO ${role}`);
    await tx.execute(sql`GRANT SELECT ON TABLE drizzle.__drizzle_migrations TO ${role}`);

    await assertNoExtraRights(tx, appRole);
    await beforeCommit?.();
  });
}
