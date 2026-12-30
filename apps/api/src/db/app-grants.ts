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

/**
 * Takes away the right to read the migration table. Without it, the API and the worker stop when
 * they start. Also takes away the right to write `pgboss.queue`, which `pg-boss migrate` reads as the
 * owner, see `hasSafeQueueTables`. `applyAppGrants` gives both back, together with everything else.
 *
 * A right can also come from `PUBLIC` or from owning the table. Then it is still there, so this
 * throws, and changes nothing.
 */
export async function markNotReady(db: Db, appRole: string = APP_ROLE): Promise<void> {
  const role = roleIdentifier(appRole);
  await db.transaction(async (tx) => {
    const result = await tx.execute(sql`
      SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS migrations,
             to_regclass('pgboss.queue') IS NOT NULL AS queue
    `);
    const present = extractRows<{ migrations: boolean; queue: boolean }>(result)[0];
    if (present?.migrations !== false) {
      await tx.execute(sql`REVOKE SELECT ON drizzle.__drizzle_migrations FROM ${role}`);
      await assertNoRight(
        tx,
        sql`has_any_column_privilege(${appRole}, 'drizzle.__drizzle_migrations', 'SELECT')`,
      );
    }
    if (present?.queue !== false) {
      await tx.execute(sql`REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON pgboss.queue FROM ${role}`);
      await assertNoRight(
        tx,
        sql`has_any_column_privilege(${appRole}, 'pgboss.queue', 'INSERT, UPDATE')
          OR has_table_privilege(${appRole}, 'pgboss.queue', 'DELETE, TRUNCATE')`,
      );
    }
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
 * comes from `PUBLIC`, from owning an object, from a setting or from a function of another role.
 */
export async function assertNoExtraRights(db: Db, appRole: string = APP_ROLE): Promise<void> {
  roleIdentifier(appRole);
  const appendOnly = sql.join(
    APPEND_ONLY_TABLES.map((table) => sql`${table}`),
    sql`, `,
  );
  await assertNoRight(
    db,
    sql`EXISTS (
      WITH app AS (
        SELECT r.oid, d.oid AS database
        FROM pg_roles r, pg_database d
        WHERE r.rolname = ${appRole} AND d.datname = current_database()
      ),
      ours AS (
        SELECT n.oid, n.nspname FROM pg_namespace n
        WHERE n.nspname IN ('public', 'pgboss', 'drizzle')
      ),
      rel AS (
        SELECT c.oid, c.relkind, c.relname, n.nspname
        FROM pg_class c JOIN ours n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
      )
      SELECT 1 FROM app WHERE
        has_database_privilege(app.oid, app.database, 'CREATE')

        -- Schemas: no CREATE in ours, nothing at all in another one.
        OR EXISTS (SELECT 1 FROM ours n WHERE has_schema_privilege(app.oid, n.oid, 'CREATE'))
        OR EXISTS (
          SELECT 1 FROM pg_namespace n
          WHERE n.oid NOT IN (SELECT oid FROM ours)
            AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
            AND has_schema_privilege(app.oid, n.oid, 'USAGE, CREATE')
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

        -- Rights that PUBLIC will have on what is made later, or has on a server setting.
        OR EXISTS (
          SELECT 1 FROM pg_default_acl a CROSS JOIN LATERAL aclexplode(a.defaclacl) g
          WHERE a.defaclobjtype IN ('r', 'S', 'n') AND g.grantee = 0
        )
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

        -- Functions that run with the rights of their owner.
        OR EXISTS (
          SELECT 1 FROM pg_proc p
          WHERE p.pronamespace IN (SELECT oid FROM ours) AND p.prosecdef
            AND has_function_privilege(app.oid, p.oid, 'EXECUTE')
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

    // `quote_ident` in the server: the name of the database is not ours to choose.
    const result = await tx.execute(sql`SELECT quote_ident(current_database()) AS name`);
    const database = sql.raw(extractRows<{ name: string }>(result)[0]!.name);
    await tx.execute(sql`REVOKE ALL ON DATABASE ${database} FROM ${role}`);
    await tx.execute(sql`REVOKE ALL ON SCHEMA public, pgboss, drizzle FROM ${role}`);
    await tx.execute(sql`REVOKE ALL ON ALL TABLES IN SCHEMA public, pgboss, drizzle FROM ${role}`);
    await tx.execute(
      sql`REVOKE ALL ON ALL SEQUENCES IN SCHEMA public, pgboss, drizzle FROM ${role}`,
    );
    await tx.execute(
      sql`REVOKE ALL ON ALL ROUTINES IN SCHEMA public, pgboss, drizzle FROM ${role}`,
    );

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
