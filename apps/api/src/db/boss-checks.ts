import { sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { extractRows } from './pg-utils.js';

/**
 * `pg-boss migrate` puts `table_name` of every partitioned queue into its statements as it is, and
 * runs them as the owner. The role of the application can write that table. So every name must be the
 * one that `create_queue` of pg-boss 12.43.0 makes, and the table must exist.
 *
 * Call it after `markNotReady`: from then on nobody but the owner can start a new write, and the lock
 * waits for the writes that have begun. pg-boss reads the names again, and finds the ones checked here.
 */
export async function hasSafeQueueTables(db: Db): Promise<boolean> {
  const present = await db.execute(sql`SELECT to_regclass('pgboss.queue') IS NOT NULL AS present`);
  if (extractRows<{ present: boolean }>(present)[0]?.present === false) {
    return true;
  }
  return db.transaction(async (tx) => {
    await tx.execute(sql`LOCK TABLE pgboss.queue IN SHARE ROW EXCLUSIVE MODE`);
    // The cast to `bytea` reads a backslash as an escape and can fail. pg-boss allows none in a name.
    const result = await tx.execute(sql`
      SELECT EXISTS (
        SELECT 1 FROM pgboss.queue q
        WHERE q.partition AND CASE
          WHEN strpos(q.name, '\\') > 0 THEN true
          ELSE q.table_name <> 'j' || encode(sha224(q.name::bytea), 'hex')
            OR NOT EXISTS (
              SELECT 1 FROM pg_class c
              WHERE c.relnamespace = 'pgboss'::regnamespace
                AND c.relname = q.table_name AND c.relkind IN ('r', 'p')
            )
        END
      ) AS unsafe
    `);
    return extractRows<{ unsafe: boolean }>(result)[0]?.unsafe === false;
  });
}

/**
 * Whether an index build of an earlier upgrade is still waiting. `pg-boss doctor` calls such an index
 * "building" and reports no drift, but with `migrate: false` nobody builds it any more. The role of
 * the application can write this table too: never run a statement from it.
 */
export async function hasWaitingBuilds(db: Db): Promise<boolean> {
  const result = await db.execute(
    sql`SELECT EXISTS (SELECT 1 FROM pgboss.bam WHERE status <> 'completed') AS waiting`,
  );
  return extractRows<{ waiting: boolean }>(result)[0]?.waiting !== false;
}
