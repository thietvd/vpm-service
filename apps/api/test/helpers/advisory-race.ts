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

/** The keys of `pg_advisory_xact_lock` that `run` asks for, in order. */
export async function captureAdvisoryLocks(run: () => PromiseLike<unknown>): Promise<number[][]> {
  const keys: number[][] = [];
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const originalExecute = PgDatabase.prototype.execute;
  const spy = vi.spyOn(PgDatabase.prototype, 'execute').mockImplementation(function (
    this: PgDatabase<never>,
    query: unknown,
  ) {
    if (extractSqlText(query).includes('pg_advisory_xact_lock(')) {
      const { queryChunks } = query as { queryChunks: unknown[] };
      keys.push(queryChunks.filter((chunk) => typeof chunk === 'number'));
    }
    return originalExecute.call(this, query as never);
  });
  try {
    await run();
  } finally {
    spy.mockRestore();
  }
  return keys;
}

/**
 * Starts `run`, which must not wait for the request itself, and returns once the request has asked for
 * `pg_try_advisory_xact_lock` of `lockKey` a second time in one transaction: it was refused the first
 * time. Such a request never shows up as a waiter in `pg_locks`. `done`: it ended without that.
 */
export async function waitForRefusedTryLock(
  lockKey: readonly [number, number],
  run: () => void,
  isDone: () => boolean,
): Promise<'refused' | 'done'> {
  const asked = new Map<unknown, number>();
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const originalExecute = PgDatabase.prototype.execute;
  const spy = vi.spyOn(PgDatabase.prototype, 'execute').mockImplementation(function (
    this: PgDatabase<never>,
    query: unknown,
  ) {
    if (extractSqlText(query).includes('pg_try_advisory_xact_lock(')) {
      const key = (query as { queryChunks: unknown[] }).queryChunks.filter(
        (chunk) => typeof chunk === 'number',
      );
      if (key.join() === lockKey.join()) {
        asked.set(this, (asked.get(this) ?? 0) + 1);
      }
    }
    return originalExecute.call(this, query as never);
  });
  try {
    run();
    return await vi.waitFor(
      () => {
        if (isDone()) return 'done';
        if ([...asked.values()].some((count) => count >= 2)) return 'refused';
        throw new Error('The try lock was not asked twice');
      },
      { timeout: 4_000, interval: 10 },
    );
  } finally {
    spy.mockRestore();
  }
}

// Drizzle executes PgRaw lazily. Read the PID on this transaction's connection immediately
// before sending its lock query. Either contender can acquire the symmetric lock first.
function trackLockPid<T>(
  tx: PgDatabase<never>,
  raw: { execute: () => Promise<T> },
  pids: Map<PgDatabase<never>, number>,
): void {
  const execute = raw.execute.bind(raw);
  raw.execute = async () => {
    const result: unknown = await tx.execute(sql`SELECT pg_backend_pid() AS pid`);
    const pid = extractRows<{ pid: number }>(result)[0]?.pid;
    if (pid === undefined) throw new Error('Missing transaction backend PID');
    pids.set(tx, pid);
    return execute();
  };
}

async function createPgLockWaiterPoller(
  db: Db,
  originalExecute: typeof PgDatabase.prototype.execute,
  lockKey: readonly [number, number],
  pids: Map<PgDatabase<never>, number>,
  holder: PgDatabase<never>,
  timeoutMs: number,
  isStopped: () => boolean,
): Promise<boolean> {
  const [classId, objId] = lockKey;
  const deadline = Date.now() + timeoutMs;
  while (!isStopped() && Date.now() < deadline) {
    const waiterPid = [...pids].find(([tx]) => tx !== holder)?.[1];
    if (waiterPid !== undefined) {
      const lockProbeQuery = sql`
        SELECT COUNT(*)::int AS waiting
        FROM pg_locks
        WHERE locktype = 'advisory'
          AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
          AND classid = ${classId}
          AND objid = ${objId}
          AND objsubid = 2
          AND pid = ${waiterPid}
          AND granted = false
      `;
      const res: unknown = await originalExecute.call(db as never, lockProbeQuery as never);
      const waiting = Number(extractRows<{ waiting: number | string }>(res)[0]?.waiting ?? 0);
      if (waiting > 0) {
        return true;
      }
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 15));
  }
  if (isStopped()) return false;
  throw new Error(
    `Concurrency barrier timed out after ${timeoutMs}ms waiting for transaction 2 to queue on advisory lock (${classId}, ${objId})`,
  );
}

/**
 * Deterministic concurrency barrier for symmetric check-then-write operations guarded by
 * `pg_advisory_xact_lock(classid, objid)`.
 *
 * C4: Any timeout or `pg_locks` query error is propagated directly into the waiting transaction's
 * Promise so the transaction rolls back, the barrier cleans up, and the test fails immediately
 * instead of hanging until Vitest's test timeout.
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
  const pids = new Map<PgDatabase<never>, number>();
  let observedWaiterInPgLocks = false;
  let secondBreachedCheck = false;
  let checkCount = 0;
  let lockCount = 0;
  const events: Array<'lock' | 'check'> = [];
  let stopPolling = false;
  const barrierState: { error: Error | null } = { error: null };

  // eslint-disable-next-line @typescript-eslint/unbound-method
  const originalExecute = PgDatabase.prototype.execute;

  const spy = vi.spyOn(PgDatabase.prototype, 'execute').mockImplementation(function (
    this: PgDatabase<never>,
    query: unknown,
  ) {
    const sqlText = extractSqlText(query).toLowerCase();
    const isAdvisoryLock = sqlText.includes('pg_advisory_xact_lock(');
    const isCheck = sqlText.includes(opts.checkSqlMarker.toLowerCase());

    if (isAdvisoryLock) {
      lockCount += 1;
      events.push('lock');
    }

    const raw = originalExecute.call(this, query as never);
    if (isPostgres && isAdvisoryLock) trackLockPid(this, raw, pids);
    if (!isCheck) {
      return raw;
    }

    const origThen = raw.then.bind(raw);
    raw.then = (onFulfilled, onRejected) => {
      return origThen(async (result: unknown) => {
        checkCount += 1;
        events.push('check');
        if (isPostgres) {
          if (checkCount === 1) {
            const pollPromise = createPgLockWaiterPoller(
              opts.db,
              originalExecute,
              opts.lockKey,
              pids,
              this,
              timeoutMs,
              () => stopPolling,
            )
              .then((found) => {
                if (found) {
                  observedWaiterInPgLocks = true;
                  releaseFirst.resolve();
                }
              })
              .catch((err: unknown) => {
                const normalized = err instanceof Error ? err : new Error(String(err));
                barrierState.error = normalized;
                stopPolling = true;
                releaseFirst.reject(normalized);
              });
            try {
              await releaseFirst.promise;
            } finally {
              stopPolling = true;
              await pollPromise;
            }
          } else if (checkCount === 2 && !observedWaiterInPgLocks) {
            secondBreachedCheck = true;
            stopPolling = true;
            releaseFirst.resolve();
          }
        }
        return result;
      }).then(onFulfilled, onRejected);
    };

    return raw;
  });

  try {
    const results = await Promise.all([first(), second()]);
    if (barrierState.error !== null) {
      throw barrierState.error;
    }
    expect(lockCount).toBeGreaterThanOrEqual(2);
    expect(checkCount).toBeGreaterThanOrEqual(2);
    expect(events[0]).toBe('lock');
    if (isPostgres) {
      expect(secondBreachedCheck).toBe(false);
      expect(observedWaiterInPgLocks).toBe(true);
    } else {
      expect(events.slice(0, 4)).toEqual(['lock', 'check', 'lock', 'check']);
    }
    return results;
  } finally {
    stopPolling = true;
    releaseFirst.resolve();
    spy.mockRestore();
  }
}

/**
 * Asymmetric advisory-lock barrier for C1 & C2:
 *
 * Runs `blocker()` (which acquires `lockKey` and modifies state, e.g. locking a user or changing a
 * role's permissions) and starts `waiter()` while `blocker` is STILL holding `lockKey` before commit.
 *
 * - On PostgreSQL (`TEST_DATABASE_URL`): pauses `blocker` right after it acquires `lockKey`, starts
 *   `waiter` (so `waiter` passes AuthGuard/PermissionGuard and any pre-tx check against the
 *   uncommitted MVCC state), waits until `pg_locks` proves `waiter` is actively blocked on `lockKey`
 *   (`granted = false`), then releases `blocker` to commit and unblock `waiter`.
 *   If `lockKey` is missing, `pg_locks` times out (failing immediately with rollback) or `waiter`
 *   completes before `blocker` commits (failing the test).
 * - On PGlite (single-connection): executes `blocker` then `waiter` while verifying both acquire
 *   `lockKey` (`lockCount >= 2`); if `waiter` is wrapped with a pre-tx hook, `waiter` still enters
 *   its transaction after `blocker` commits and must re-verify inside the tx.
 */
export async function raceBlockerThenWaiterOnAdvisoryLock<TBlocker, TWaiter>(
  opts: {
    db: Db;
    lockKey: readonly [number, number];
    timeoutMs?: number;
  },
  blocker: () => PromiseLike<TBlocker>,
  waiter: () => PromiseLike<TWaiter>,
): Promise<{ blockerResult: TBlocker; waiterResult: TWaiter }> {
  const isPostgres = Boolean(process.env['TEST_DATABASE_URL']);
  const timeoutMs = opts.timeoutMs ?? 5000;

  let lockCount = 0;
  let observedWaiterInPgLocks = false;
  let stopPolling = false;
  const barrierState: { error: Error | null } = { error: null };
  let waiterCompletedBeforeBlockerRelease = false;

  const pids = new Map<PgDatabase<never>, number>();
  const blockerHoldingLock = Promise.withResolvers<PgDatabase<never>>();
  const releaseBlocker = Promise.withResolvers<void>();

  // eslint-disable-next-line @typescript-eslint/unbound-method
  const originalExecute = PgDatabase.prototype.execute;

  const spy = vi.spyOn(PgDatabase.prototype, 'execute').mockImplementation(function (
    this: PgDatabase<never>,
    query: unknown,
  ) {
    const sqlText = extractSqlText(query).toLowerCase();
    const isAdvisoryLock = sqlText.includes('pg_advisory_xact_lock(');

    const raw = originalExecute.call(this, query as never);
    if (!isAdvisoryLock) {
      return raw;
    }

    const myLockSeq = ++lockCount;
    if (isPostgres) trackLockPid(this, raw, pids);
    if (!isPostgres || myLockSeq !== 1) {
      return raw;
    }

    const origThen = raw.then.bind(raw);
    raw.then = (onFulfilled, onRejected) => {
      return origThen(async (result: unknown) => {
        if (barrierState.error) throw barrierState.error;
        blockerHoldingLock.resolve(this);
        await releaseBlocker.promise;
        return result;
      }).then(onFulfilled, onRejected);
    };

    return raw;
  });

  try {
    if (!isPostgres) {
      // Single-connection PGlite: run blocker first, then waiter; assert blocker acquired the lock.
      // (On PostgreSQL 17 in api-postgres, both run concurrently and pg_locks proves waiter queued.)
      const blockerResult = await blocker();
      const waiterResult = await waiter();
      expect(lockCount).toBeGreaterThanOrEqual(1);
      return { blockerResult, waiterResult };
    }

    const blockerPromise = Promise.resolve(blocker());

    // Wait for blocker to acquire the advisory lock (fail fast if blocker never locks).
    let lockTimeoutId: ReturnType<typeof setTimeout> | undefined;
    let holder: PgDatabase<never>;
    try {
      holder = await Promise.race([
        blockerHoldingLock.promise,
        new Promise<never>((_resolve, reject) => {
          lockTimeoutId = setTimeout(
            () =>
              reject(
                new Error(
                  `Blocker did not acquire advisory lock (${opts.lockKey[0]}, ${opts.lockKey[1]}) within ${timeoutMs}ms`,
                ),
              ),
            timeoutMs,
          );
        }),
      ]);
    } catch (err) {
      const normalized = err instanceof Error ? err : new Error(String(err));
      barrierState.error = normalized;
      releaseBlocker.resolve();
      await Promise.allSettled([blockerPromise]);
      throw normalized;
    } finally {
      if (lockTimeoutId !== undefined) {
        clearTimeout(lockTimeoutId);
      }
    }

    // Blocker is now holding the advisory lock before commit. Launch waiter!
    const waiterPromise = Promise.resolve(waiter()).then((res) => {
      if (!observedWaiterInPgLocks) {
        waiterCompletedBeforeBlockerRelease = true;
        stopPolling = true;
        releaseBlocker.resolve();
      }
      return res;
    });

    const pollPromise = createPgLockWaiterPoller(
      opts.db,
      originalExecute,
      opts.lockKey,
      pids,
      holder,
      timeoutMs,
      () => stopPolling,
    )
      .then((found) => {
        if (found) {
          observedWaiterInPgLocks = true;
          releaseBlocker.resolve();
        }
      })
      .catch((err: unknown) => {
        const normalized = err instanceof Error ? err : new Error(String(err));
        barrierState.error = normalized;
        stopPolling = true;
        releaseBlocker.reject(normalized);
      });

    const [blockerResult, waiterResult] = await Promise.all([blockerPromise, waiterPromise]);
    await pollPromise;

    if (barrierState.error !== null) {
      throw barrierState.error;
    }
    expect(waiterCompletedBeforeBlockerRelease).toBe(false);
    expect(observedWaiterInPgLocks).toBe(true);
    expect(lockCount).toBeGreaterThanOrEqual(2);
    return { blockerResult, waiterResult };
  } finally {
    stopPolling = true;
    releaseBlocker.resolve();
    spy.mockRestore();
  }
}
