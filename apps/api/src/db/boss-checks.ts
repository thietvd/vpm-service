import { sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { extractRows } from './pg-utils.js';

/**
 * `pg-boss migrate` puts `table_name` of every partitioned queue into its statements as it is, and
 * runs them as the owner. The role of the application can write that table. So every name must be the
 * one that `create_queue` of pg-boss 12.43.0 makes.
 *
 * pg-boss finds the partitions through this table only, and `doctor` does too: a partition that has no
 * row, or a row that says it is not one, gets no new index and nobody reports it. So the rows must
 * name exactly the tables that PostgreSQL has as partitions of `pgboss.job`. pg-boss itself always
 * makes both together. `job_common`, the default partition, has no row.
 *
 * Call it after `markNotReady`: from then on nobody but the owner can start a new write. The lock on
 * every table waits for the writes that have begun, and also for `CREATE INDEX CONCURRENTLY` of an
 * earlier command that was cut off while the server went on. pg-boss reads the names again, and finds
 * the ones checked here.
 */
export async function hasSafeQueueTables(db: Db): Promise<boolean> {
  const present = await db.execute(sql`SELECT to_regclass('pgboss.queue') IS NOT NULL AS present`);
  if (extractRows<{ present: boolean }>(present)[0]?.present === false) {
    return true;
  }
  return db.transaction(
    async (tx) => {
      const tables = await tx.execute(sql`
        SELECT c.relname::text AS name FROM pg_class c
        WHERE c.relnamespace = 'pgboss'::regnamespace AND c.relkind IN ('r', 'p')
        ORDER BY c.oid
      `);
      const names = extractRows<{ name: string }>(tables).map(
        ({ name }) => sql`pgboss.${sql.identifier(name)}`,
      );
      void names;
      await tx.execute(sql`LOCK TABLE pgboss.queue IN SHARE ROW EXCLUSIVE MODE`);

      // The cast to `bytea` reads a backslash as an escape and can fail. pg-boss allows none in a name.
      const result = await tx.execute(sql`
        WITH partition AS (
          SELECT i.inhrelid AS oid FROM pg_inherits i
          WHERE i.inhparent = to_regclass('pgboss.job')
            AND i.inhrelid IS DISTINCT FROM to_regclass('pgboss.job_common')
        ),
        named AS (
          SELECT q.name, q.table_name, c.oid FROM pgboss.queue q
          LEFT JOIN pg_class c
            ON c.relnamespace = 'pgboss'::regnamespace AND c.relname = q.table_name
          WHERE q.partition
        )
        SELECT (
          EXISTS (
            SELECT 1 FROM named n
            WHERE CASE
              WHEN strpos(n.name, '\\') > 0 THEN true
              ELSE n.table_name <> 'j' || encode(sha224(n.name::bytea), 'hex')
            END
          )
          OR EXISTS (SELECT 1 FROM named n WHERE NOT EXISTS (
            SELECT 1 FROM partition p WHERE p.oid = n.oid
          ))
          OR EXISTS (SELECT 1 FROM partition p WHERE NOT EXISTS (
            SELECT 1 FROM named n WHERE n.oid = p.oid
          ))
        ) AS unsafe
      `);
      return extractRows<{ unsafe: boolean }>(result)[0]?.unsafe === false;
    },
    // Each statement has its own snapshot. An old one would keep `CREATE INDEX CONCURRENTLY` waiting
    // for this transaction, while this one waits for it.
    { isolationLevel: 'read committed' },
  );
}

/**
 * Whether an index build of an earlier upgrade is still waiting. `pg-boss doctor` calls such an index
 * "building" and reports no drift, but with `migrate: false` nobody builds it any more. So ask this
 * first: when nothing waits, `doctor` can only report the index as missing. The role of the
 * application can write this table before `markNotReady`: never run a statement from it.
 */
export async function hasWaitingBuilds(db: Db): Promise<boolean> {
  const result = await db.execute(
    sql`SELECT EXISTS (SELECT 1 FROM pgboss.bam WHERE status <> 'completed') AS waiting`,
  );
  return extractRows<{ waiting: boolean }>(result)[0]?.waiting !== false;
}
