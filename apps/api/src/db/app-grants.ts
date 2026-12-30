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
 * they start. `applyAppGrants` gives it back, together with everything else.
 */
export async function markNotReady(db: Db, appRole: string = APP_ROLE): Promise<void> {
  const role = roleIdentifier(appRole);
  const result = await db.execute(
    sql`SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS present`,
  );
  if (extractRows<{ present: boolean }>(result)[0]?.present !== false) {
    await db.execute(sql`REVOKE SELECT ON drizzle.__drizzle_migrations FROM ${role}`);
  }
}

/**
 * Takes away everything that was granted to the role itself, then grants the list again, in one
 * transaction. The result does not depend on what was there before. Call it after both migrations:
 * it needs all three schemas. It never touches the rights of `PUBLIC`.
 */
export async function applyAppGrants(db: Db, appRole: string = APP_ROLE): Promise<void> {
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
  });
}
