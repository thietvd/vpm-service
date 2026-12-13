import { sql } from 'drizzle-orm';
import { PgDatabase } from 'drizzle-orm/pg-core';
import { expect, vi } from 'vitest';
import type { Db } from '../../src/db/client.js';
import { extractRows } from '../../src/db/pg-utils.js';

function extractSqlText(query: unknown): string {
  if (typeof query === 'string') {
    return query;
  }
  if (query && typeof query === 'object' && 'queryChunks' in query) {
    const chunks = (query as { queryChunks: unknown[] }).queryChunks;
    return chunks
      .map((chunk) => {
        if (typeof chunk === 'string') {
          return chunk;
        }
        if (chunk && typeof chunk === 'object' && 'value' in chunk) {
          const val = chunk.value;
          if (Array.isArray(val)) {
            return val.join('');
          }
          if (typeof val === 'string') {
            return val;
          }
        }
        return '';
      })
      .join(' ');
  }
  return '';
}

/**
 * Deterministic concurrency barrier for check-then-write operations guarded by
 * `pg_advisory_xact_lock(classid, objid)`.
 *
 * Never auto-releases on timeout: hitting the deadline fails the test.
 * - On PostgreSQL (`TEST_DATABASE_URL`): pauses transaction 1 after its check query
 *   until EITHER (a) `pg_locks` confirms transaction 2 is actively waiting (`granted = false`)
 *   on the advisory lock, OR (b) transaction 2 breaches into the check query (proving no lock
 *   exists, causing both transactions to write with stale reads and failing the test).
 * - On PGlite (single-connection): verifies both transactions execute `pg_advisory_xact_lock`
 *   strictly before their check query (ordered per transaction).
 */
export async function raceWithAdvisoryLockBarrier<T>(
  opts: {
    db: Db;
    lockKey: readonly [number, number];
    checkSqlMarker: string;
    timeoutMs?: number;
  },
  first: () => PromiseLike<T>,
  second: () => PromiseLike<T>,
): Promise<[T, T]> {
  const isPostgres = Boolean(process.env['TEST_DATABASE_URL']);
  const timeoutMs = opts.timeoutMs ?? 5000;

  const releaseFirst = Promise.withResolvers<void>();
  let observedWaiterInPgLocks = false;
  let secondBreachedCheck = false;
  let checkCount = 0;
  let lockCount = 0;
  const events: Array<'lock' | 'check'> = [];
  let stopPolling = false;

  // eslint-disable-next-line @typescript-eslint/unbound-method
  const originalExecute = PgDatabase.prototype.execute;

  async function pollPgLocksForWaiter(): Promise<void> {
    const [classId, objId] = opts.lockKey;
    const lockProbeQuery = sql`
      SELECT COUNT(*)::int AS waiting
      FROM pg_locks
      WHERE locktype = 'advisory'
        AND classid = ${classId}
        AND objid = ${objId}
        AND granted = false
    `;
    const deadline = Date.now() + timeoutMs;
    while (!stopPolling && Date.now() < deadline) {
      const res: unknown = await originalExecute.call(opts.db as never, lockProbeQuery as never);
      const waiting = Number(extractRows<{ waiting: number | string }>(res)[0]?.waiting ?? 0);
      if (waiting > 0) {
        observedWaiterInPgLocks = true;
        releaseFirst.resolve();
        return;
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 15));
    }
    if (!stopPolling) {
      releaseFirst.reject(
        new Error(
          `Concurrency barrier timed out after ${timeoutMs}ms waiting for transaction 2 to queue on advisory lock (${classId}, ${objId})`,
        ),
      );
    }
  }

  const spy = vi.spyOn(PgDatabase.prototype, 'execute').mockImplementation(function (
    this: PgDatabase<never>,
    query: unknown,
  ) {
    const sqlText = extractSqlText(query).toLowerCase();
    const isAdvisoryLock = sqlText.includes('pg_advisory_xact_lock');
    const isCheck = sqlText.includes(opts.checkSqlMarker.toLowerCase());

    if (isAdvisoryLock) {
      lockCount += 1;
      events.push('lock');
    }

    const raw = originalExecute.call(this, query as never);
    if (!isCheck) {
      return raw;
    }

    const origThen = raw.then.bind(raw);
    raw.then = function (onFulfilled, onRejected) {
      return origThen(async (result) => {
        checkCount += 1;
        events.push('check');
        if (isPostgres) {
          if (checkCount === 1) {
            void pollPgLocksForWaiter();
            await releaseFirst.promise;
          } else if (checkCount === 2 && !observedWaiterInPgLocks) {
            secondBreachedCheck = true;
            stopPolling = true;
            releaseFirst.resolve();
          }
        }
        return onFulfilled ? onFulfilled(result) : (result as never);
      }, onRejected);
    };

    return raw;
  });

  try {
    const results = await Promise.all([first(), second()]);
    expect(lockCount).toBeGreaterThanOrEqual(2);
    expect(checkCount).toBeGreaterThanOrEqual(2);
    expect(events[0]).toBe('lock');
    if (isPostgres) {
      expect(secondBreachedCheck).toBe(false);
      expect(observedWaiterInPgLocks).toBe(true);
    } else {
      // On single-connection PGlite, transactions execute sequentially: lock -> check -> lock -> check
      expect(events.slice(0, 4)).toEqual(['lock', 'check', 'lock', 'check']);
    }
    return results;
  } finally {
    stopPolling = true;
    releaseFirst.resolve();
    spy.mockRestore();
  }
}
