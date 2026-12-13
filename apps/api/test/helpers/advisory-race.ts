import { PgDatabase } from 'drizzle-orm/pg-core';
import { expect, vi } from 'vitest';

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
 * Forces two concurrent transactions that perform a check-then-write guarded by
 * `pg_advisory_xact_lock` to overlap on PostgreSQL (`api-postgres`), and verifies
 * on both PGlite and PostgreSQL that the advisory lock is acquired before the
 * guarded check query.
 *
 * If the advisory lock is removed:
 * - On PostgreSQL: the barrier releases both transactions right after their check
 *   queries so both see stale state and both write (test fails).
 * - On PGlite: `advisoryLockCount` assertion fails immediately (test fails).
 */
export async function raceWithAdvisoryLockBarrier<T>(
  opts: {
    checkSqlMarker: string;
    holdMs?: number;
  },
  first: () => PromiseLike<T>,
  second: () => PromiseLike<T>,
): Promise<[T, T]> {
  const isPostgres = Boolean(process.env['TEST_DATABASE_URL']);
  const holdMs = opts.holdMs ?? 200;
  const secondEnteredCheck = Promise.withResolvers<void>();

  const events: Array<'lock' | 'check'> = [];
  let checkCount = 0;

  // eslint-disable-next-line @typescript-eslint/unbound-method
  const originalExecute = PgDatabase.prototype.execute;
  const spy = vi.spyOn(PgDatabase.prototype, 'execute').mockImplementation(function (
    this: PgDatabase<never>,
    query: unknown,
  ) {
    const sqlText = extractSqlText(query).toLowerCase();
    const isAdvisoryLock = sqlText.includes('pg_advisory_xact_lock');
    const isCheck = sqlText.includes(opts.checkSqlMarker.toLowerCase());

    if (isAdvisoryLock) {
      events.push('lock');
    }

    const raw = originalExecute.call(this, query as never);
    if (!isCheck) {
      return raw;
    }

    const origThen = raw.then.bind(raw);
    raw.then = function (onFulfilled, onRejected) {
      return origThen(async (result) => {
        events.push('check');
        checkCount += 1;
        if (isPostgres) {
          if (checkCount === 1) {
            // Hold the first transaction after its check read, before its write.
            // If no advisory lock serializes the transactions, the second transaction
            // will enter the check immediately, resolving `secondEnteredCheck` so
            // both proceed concurrently with stale reads. If properly locked, the
            // second transaction blocks on `pg_advisory_xact_lock` until this hold
            // ends and the first transaction commits.
            await Promise.race([
              secondEnteredCheck.promise,
              new Promise<void>((resolve) => setTimeout(resolve, holdMs)),
            ]);
          } else if (checkCount === 2) {
            secondEnteredCheck.resolve();
          }
        }
        return onFulfilled ? onFulfilled(result) : (result as never);
      }, onRejected);
    };

    return raw;
  });

  try {
    const results = await Promise.all([first(), second()]);
    const lockCount = events.filter((e) => e === 'lock').length;
    expect(lockCount).toBeGreaterThanOrEqual(2);
    expect(checkCount).toBeGreaterThanOrEqual(2);
    // Advisory lock must be acquired before the first check query.
    expect(events[0]).toBe('lock');
    return results;
  } finally {
    secondEnteredCheck.resolve();
    spy.mockRestore();
  }
}
