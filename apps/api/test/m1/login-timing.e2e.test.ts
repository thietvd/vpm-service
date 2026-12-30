import { AsyncLocalStorage } from 'node:async_hooks';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { createDeferred } from '../../../web/test/helpers/deferred.js';
import { ApiError } from '../../src/common/errors.js';
import { AuthService, type LoginRequestMeta } from '../../src/modules/m1-platform/auth.service.js';
import { hashPassword } from '../../src/modules/m1-platform/core/password.js';
import { SessionService } from '../../src/modules/m1-platform/core/session.service.js';
import { users } from '../../src/modules/m1-platform/schema.js';
import { expectSafeErrorCode } from '../helpers/auth-assertions.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { insertTestUser, insertTestUsersBulk } from '../helpers/test-user.js';
import {
  awaitSensitiveRequest,
  awaitWithTimeout,
  HAS_POSTGRES,
} from '../helpers/writer-verification.js';

let onArgon2VerifyEnter: (() => Promise<void>) | null = null;

vi.mock('@node-rs/argon2', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@node-rs/argon2')>();
  return {
    ...actual,
    verify: async (...args: Parameters<typeof actual.verify>) => {
      if (onArgon2VerifyEnter !== null) {
        await onArgon2VerifyEnter();
      }
      return actual.verify(...args);
    },
  };
});

const META: LoginRequestMeta = {
  ip: '127.0.0.1',
  userAgent: 'vitest',
  oldSessionToken: undefined,
  source: 'WEB',
};

type SafeLoginOutcome =
  { ok: true; userId: number; hasToken: boolean } | { ok: false; err: unknown };

async function callLoginSafe(
  authService: AuthService,
  input: { username: string; password: string },
): Promise<SafeLoginOutcome> {
  try {
    const res = await authService.login(input, META);
    return { ok: true, userId: res.user.id, hasToken: res.token.length > 0 };
  } catch (err) {
    return { ok: false, err };
  }
}

function expectSafeApiError(
  outcome: SafeLoginOutcome,
  status: number,
  code: string,
  message: string,
): void {
  const ok =
    !outcome.ok &&
    outcome.err instanceof ApiError &&
    outcome.err.status === status &&
    outcome.err.code === code;
  expectSafe(ok, message);
}

function expectSafeSameError(outcome: SafeLoginOutcome, expected: Error, message: string): void {
  expectSafe(!outcome.ok && outcome.err === expected, message);
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx]!;
}

describe(
  'Task 11A: Uniform failure timing in AuthService.login (T11-01, T11-02, T11-03)',
  { timeout: 60_000 },
  () => {
    afterEach(() => {
      onArgon2VerifyEnter = null;
      vi.restoreAllMocks();
    });

    describe('T11-01, T11-02 & S4: all failure branches await multiples of 500 ms; success, 400 and 429 do not sleep', () => {
      let clockMs = 0;
      const sleepCalls: number[] = [];
      const sleepGateRef: { current: ReturnType<typeof createDeferred<void>> | null } = {
        current: null,
      };
      const getSleepGate = () => sleepGateRef.current;
      let onSleepEntered: (() => void) | null = null;

      const sleep = vi.fn(async (ms: number) => {
        sleepCalls.push(ms);
        const gate = createDeferred<void>();
        sleepGateRef.current = gate;
        onSleepEntered?.();
        await gate.promise;
        clockMs = clockMs + ms;
      });

      let testApp: TestApp;
      let authService: AuthService;
      let sessionService: SessionService;
      let activeUser: { id: number; username: string; password: string };
      let lockoutUser: { id: number; username: string; password: string };
      let lockedUntilUser: { id: number; username: string; password: string };
      let disabledUser: { id: number; username: string; password: string };

      beforeAll(async () => {
        testApp = await createTestApp({
          env: { LOGIN_RATE_LIMIT_PER_MIN: '2' },
          loginTiming: {
            stepMs: 500,
            now: () => clockMs,
            sleep,
          },
        });
        authService = testApp.app.get(AuthService);
        sessionService = testApp.app.get(SessionService);

        activeUser = await insertTestUser(testApp.db, { username: 'timing.active' });
        lockoutUser = await insertTestUser(testApp.db, { username: 'timing.lockout' });
        await testApp.db
          .update(users)
          .set({ failed_login_count: 4 })
          .where(eq(users.id, lockoutUser.id));

        lockedUntilUser = await insertTestUser(testApp.db, { username: 'timing.locked.until' });
        await testApp.db
          .update(users)
          .set({ locked_until: new Date(Date.now() + 15 * 60 * 1000) })
          .where(eq(users.id, lockedUntilUser.id));

        disabledUser = await insertTestUser(testApp.db, {
          username: 'timing.disabled',
          locked: true,
        });
      });

      afterAll(async () => {
        await testApp.close();
      });

      /**
       * Runs a failing login with a gated `sleep`, proving `AuthService.login` stays unsettled
       * until the sleep gate is released (catches missing `await sleep`).
       */
      async function runGatedFailure(
        run: () => Promise<SafeLoginOutcome>,
      ): Promise<{ outcome: SafeLoginOutcome; elapsedMs: number; sleeps: number[] }> {
        sleepCalls.length = 0;
        sleep.mockClear();
        sleepGateRef.current = null;
        const entered = createDeferred<void>();
        onSleepEntered = () => entered.resolve();

        const start = clockMs;
        let settled = false;
        const promise = run().then((res) => {
          settled = true;
          return res;
        });

        try {
          await awaitWithTimeout(entered.promise, 5_000, 'login entering sleep');
          await flushMicrotasks();
          // Must still be waiting on sleep before we release the gate!
          expect(settled).toBe(false);
          const gate = getSleepGate();
          expect(gate).not.toBeNull();
          gate!.resolve();
          const outcome = await promise;
          expect(settled).toBe(true);
          return { outcome, elapsedMs: clockMs - start, sleeps: [...sleepCalls] };
        } finally {
          onSleepEntered = null;
          getSleepGate()?.resolve();
        }
      }

      it('T11-01: non-existent user -> 401 INVALID_CREDENTIALS awaits exact 500 ms', async () => {
        const origSelect = testApp.db.select.bind(testApp.db);
        vi.spyOn(testApp.db, 'select').mockImplementationOnce(
          (...args: Parameters<typeof origSelect>) => {
            clockMs += 34;
            return origSelect(...args);
          },
        );

        const { outcome, elapsedMs, sleeps } = await runGatedFailure(() =>
          callLoginSafe(authService, {
            username: 'timing.does.not.exist',
            password: 'WrongPassword123!',
          }),
        );

        expectSafeApiError(outcome, 401, 'INVALID_CREDENTIALS', 'non-existent user');
        expect(sleeps).toEqual([466]);
        expect(elapsedMs).toBe(500);
      });

      it('T11-01: wrong password (below lockout threshold) -> 401 INVALID_CREDENTIALS awaits exact 500 ms', async () => {
        const origSelect = testApp.db.select.bind(testApp.db);
        vi.spyOn(testApp.db, 'select').mockImplementationOnce(
          (...args: Parameters<typeof origSelect>) => {
            clockMs += 38;
            return origSelect(...args);
          },
        );

        const { outcome, elapsedMs, sleeps } = await runGatedFailure(() =>
          callLoginSafe(authService, {
            username: activeUser.username,
            password: 'WrongPassword123!',
          }),
        );

        expectSafeApiError(outcome, 401, 'INVALID_CREDENTIALS', 'wrong password');
        expect(sleeps).toEqual([462]);
        expect(elapsedMs).toBe(500);
      });

      it('T11-01: wrong password that triggers lockout -> 401 INVALID_CREDENTIALS awaits exact 500 ms', async () => {
        const origSelect = testApp.db.select.bind(testApp.db);
        vi.spyOn(testApp.db, 'select').mockImplementationOnce(
          (...args: Parameters<typeof origSelect>) => {
            clockMs += 45;
            return origSelect(...args);
          },
        );

        const { outcome, elapsedMs, sleeps } = await runGatedFailure(() =>
          callLoginSafe(authService, {
            username: lockoutUser.username,
            password: 'WrongPassword123!',
          }),
        );

        expectSafeApiError(outcome, 401, 'INVALID_CREDENTIALS', 'lockout trigger');
        expect(sleeps).toEqual([455]);
        expect(elapsedMs).toBe(500);

        const [lockedRow] = await testApp.db
          .select({
            locked_until: users.locked_until,
            updated_at: users.updated_at,
            failed_login_count: users.failed_login_count,
          })
          .from(users)
          .where(eq(users.id, lockoutUser.id));
        expect(lockedRow?.failed_login_count).toBe(0);
        expect(lockedRow?.locked_until).not.toBeNull();
        expect(lockedRow?.locked_until!.getTime()).toBe(
          lockedRow!.updated_at.getTime() + 15 * 60 * 1000,
        );
      });

      it('B6 (PGlite): a lockout is stamped with the clock of the attempt, not with the old updated_at', async () => {
        const user = await insertTestUser(testApp.db, {
          username: 'timing.lockout.stale',
          failed_login_count: 4,
        });
        const staleUpdatedAt = new Date(Date.now() - 60 * 60 * 1000);
        await testApp.db
          .update(users)
          .set({ updated_at: staleUpdatedAt })
          .where(eq(users.id, user.id));

        const beforeMs = Date.now();
        const { outcome } = await runGatedFailure(() =>
          callLoginSafe(authService, { username: user.username, password: 'WrongPassword123!' }),
        );
        const afterMs = Date.now();
        expectSafeApiError(outcome, 401, 'INVALID_CREDENTIALS', 'lockout with stale updated_at');

        const [row] = await testApp.db
          .select({
            failed_login_count: users.failed_login_count,
            locked_until: users.locked_until,
            updated_at: users.updated_at,
          })
          .from(users)
          .where(eq(users.id, user.id));
        expect(row?.failed_login_count).toBe(0);
        const updatedAtMs = row!.updated_at.getTime();
        expect(updatedAtMs).toBeGreaterThanOrEqual(beforeMs);
        expect(updatedAtMs).toBeLessThanOrEqual(afterMs);
        expect(row!.locked_until?.getTime()).toBe(updatedAtMs + 15 * 60 * 1000);
      });

      it('T11-01: temporarily locked account -> 401 INVALID_CREDENTIALS awaits exact 500 ms', async () => {
        const origSelect = testApp.db.select.bind(testApp.db);
        vi.spyOn(testApp.db, 'select').mockImplementationOnce(
          (...args: Parameters<typeof origSelect>) => {
            clockMs += 36;
            return origSelect(...args);
          },
        );

        const { outcome, elapsedMs, sleeps } = await runGatedFailure(() =>
          callLoginSafe(authService, {
            username: lockedUntilUser.username,
            password: lockedUntilUser.password,
          }),
        );

        expectSafeApiError(outcome, 401, 'INVALID_CREDENTIALS', 'temporarily locked');
        expect(sleeps).toEqual([464]);
        expect(elapsedMs).toBe(500);
      });

      it('T11-01: correct password on disabled account (locked = true) -> 401 ACCOUNT_DISABLED awaits exact 500 ms', async () => {
        const origSelect = testApp.db.select.bind(testApp.db);
        vi.spyOn(testApp.db, 'select').mockImplementationOnce(
          (...args: Parameters<typeof origSelect>) => {
            clockMs += 41;
            return origSelect(...args);
          },
        );

        const { outcome, elapsedMs, sleeps } = await runGatedFailure(() =>
          callLoginSafe(authService, {
            username: disabledUser.username,
            password: disabledUser.password,
          }),
        );

        expectSafeApiError(outcome, 401, 'ACCOUNT_DISABLED', 'disabled account');
        expect(sleeps).toEqual([459]);
        expect(elapsedMs).toBe(500);
      });

      it('T11-01: DB error BEFORE okOutcome awaits exact 500 ms and rethrows original error', async () => {
        const dbErr = new Error('DB_SELECT_DOWN');
        vi.spyOn(testApp.db, 'select').mockImplementationOnce(() => {
          clockMs += 12;
          throw dbErr;
        });

        const { outcome, elapsedMs, sleeps } = await runGatedFailure(() =>
          callLoginSafe(authService, {
            username: activeUser.username,
            password: activeUser.password,
          }),
        );

        expectSafeSameError(outcome, dbErr, 'DB error before okOutcome');
        expect(sleeps).toEqual([488]);
        expect(elapsedMs).toBe(500);
      });

      it('T11-01: DB error INSIDE okOutcome transaction awaits exact 500 ms and rethrows original error', async () => {
        const txErr = new Error('DB_OK_OUTCOME_DOWN');
        vi.spyOn(sessionService, 'create').mockImplementationOnce(() => {
          clockMs += 55;
          return Promise.reject(txErr);
        });

        const { outcome, elapsedMs, sleeps } = await runGatedFailure(() =>
          callLoginSafe(authService, {
            username: activeUser.username,
            password: activeUser.password,
          }),
        );

        expectSafeSameError(outcome, txErr, 'DB error inside okOutcome');
        expect(sleeps).toEqual([445]);
        expect(elapsedMs).toBe(500);
      });

      it('S4: failing lockout settings read leaves 0 queries in flight when sleep starts and rethrows original error', async () => {
        const settingsErr = new Error('SETTINGS_DB_DOWN');
        const hangingSecondQuery = createDeferred<unknown[]>();
        let selectSeq = 0;
        let inFlightSettingsQueries = 0;
        let settingsQueriesStarted = 0;
        let inFlightAtSleep = -1;

        const origSelect = testApp.db.select.bind(testApp.db);
        vi.spyOn(testApp.db, 'select').mockImplementation(
          (...args: Parameters<typeof origSelect>) => {
            selectSeq += 1;
            if (selectSeq === 1) {
              // Initial user lookup
              clockMs += 20;
              return origSelect(...args);
            }
            // Settings query after password verification fails
            settingsQueriesStarted += 1;
            const builder = origSelect(...args);
            const origFrom = builder.from.bind(builder);
            const queryIdx = settingsQueriesStarted;
            builder.from = ((...fromArgs: Parameters<typeof origFrom>) => {
              const fromRes = origFrom(...fromArgs);
              const origWhere = fromRes.where.bind(fromRes);
              fromRes.where = (...whereArgs: Parameters<typeof origWhere>) => {
                const q = origWhere(...whereArgs);
                const wrapPromise = (p: Promise<unknown>) => {
                  inFlightSettingsQueries += 1;
                  return p.finally(() => {
                    inFlightSettingsQueries -= 1;
                  });
                };
                const controlled =
                  queryIdx === 1
                    ? wrapPromise(Promise.reject(settingsErr))
                    : wrapPromise(hangingSecondQuery.promise);
                // Replace both thenable and `.limit()` so both `getMany` (no limit) and `get` (with limit) are intercepted
                const withControlledThen = <T extends object>(target: T): T =>
                  Object.assign(target, {
                    then: controlled.then.bind(controlled),
                    catch: controlled.catch.bind(controlled),
                    finally: controlled.finally.bind(controlled),
                  });
                const origLimit = q.limit.bind(q);
                q.limit = ((...limitArgs: Parameters<typeof origLimit>) =>
                  withControlledThen(origLimit(...limitArgs))) as typeof origLimit;
                return withControlledThen(q);
              };
              return fromRes;
            }) as typeof origFrom;
            return builder;
          },
        );

        try {
          sleepCalls.length = 0;
          sleep.mockClear();
          sleepGateRef.current = null;
          const entered = createDeferred<void>();
          onSleepEntered = () => {
            inFlightAtSleep = inFlightSettingsQueries;
            entered.resolve();
          };

          const start = clockMs;
          let settled = false;
          const promise = callLoginSafe(authService, {
            username: activeUser.username,
            password: 'WrongPassword123!',
          }).then((res) => {
            settled = true;
            return res;
          });

          await awaitWithTimeout(entered.promise, 5_000, 'S4 sleep entered');
          await flushMicrotasks();
          expect(settled).toBe(false);
          expect(inFlightAtSleep).toBe(0);
          expect(settingsQueriesStarted).toBe(1);

          getSleepGate()!.resolve();
          const outcome = await promise;
          expect(settled).toBe(true);
          expectSafeSameError(outcome, settingsErr, 'S4 settings error');
          expect(sleepCalls).toEqual([480]);
          expect(clockMs - start).toBe(500);
        } finally {
          onSleepEntered = null;
          hangingSecondQuery.resolve([]);
          getSleepGate()?.resolve();
        }
      });

      it('T11-02: successful AuthService.login returns immediately without calling sleep', async () => {
        sleepCalls.length = 0;
        sleep.mockClear();
        const start = clockMs;

        const outcome = await callLoginSafe(authService, {
          username: activeUser.username,
          password: activeUser.password,
        });

        expectSafe(
          outcome.ok && outcome.userId === activeUser.id && outcome.hasToken,
          'login must succeed and return authenticated user id and token',
        );
        expect(sleep).not.toHaveBeenCalled();
        expect(clockMs - start).toBe(0);
      });

      it('T11-01 (HTTP): 400 VALIDATION_FAILED and 429 RATE_LIMITED never call sleep', async () => {
        sleepCalls.length = 0;
        sleep.mockClear();

        const res400 = await awaitSensitiveRequest(
          'POST /api/v1/auth/login (400)',
          request(testApp.app.getHttpServer())
            .post('/api/v1/auth/login')
            .set('Connection', 'close')
            .send({ username: '', password: '' }),
        );
        expect(res400.status).toBe(400);
        expectSafeErrorCode(res400.body, 'VALIDATION_FAILED');
        expect(sleep).not.toHaveBeenCalled();

        const okRes = await awaitSensitiveRequest(
          'POST /api/v1/auth/login (ok #1)',
          request(testApp.app.getHttpServer())
            .post('/api/v1/auth/login')
            .set('Connection', 'close')
            .send({ username: activeUser.username, password: activeUser.password }),
        );
        expect(okRes.status).toBe(200);
        expect(sleep).not.toHaveBeenCalled();

        const res429 = await awaitSensitiveRequest(
          'POST /api/v1/auth/login (429)',
          request(testApp.app.getHttpServer())
            .post('/api/v1/auth/login')
            .set('Connection', 'close')
            .send({ username: activeUser.username, password: 'WrongPassword123!' }),
        );
        expect(res429.status).toBe(429);
        expectSafeErrorCode(res429.body, 'RATE_LIMITED');
        expect(sleep).not.toHaveBeenCalled();
      });

      it('T11-01: failure taking > 500 ms (510 ms) awaits 490 ms and finishes at 1000 ms', async () => {
        const origSelect = testApp.db.select.bind(testApp.db);
        vi.spyOn(testApp.db, 'select').mockImplementationOnce(
          (...args: Parameters<typeof origSelect>) => {
            clockMs += 510;
            return origSelect(...args);
          },
        );

        const { outcome, elapsedMs, sleeps } = await runGatedFailure(() =>
          callLoginSafe(authService, {
            username: 'timing.slow.missing',
            password: 'WrongPassword123!',
          }),
        );

        expectSafeApiError(outcome, 401, 'INVALID_CREDENTIALS', 'slow missing user');
        expect(sleeps).toEqual([490]);
        expect(elapsedMs).toBe(1000);
      });
    });

    describe('T11-03 & S6: sleeping failed logins hold 0 per-call and global db.transactions and 0 Argon2 slots', () => {
      it('T11-03: 20 concurrent failed logins waiting in sleep hold 0 open db.transaction (per-call & total) and 4 valid logins occupy all 4 Argon2 slots simultaneously', async () => {
        const TARGET_FAILED = 20;
        const VALID_CONCURRENCY = 4; // MAX_CONCURRENT_ARGON2 = 4 (hardcoded expectation)

        const txAls = new AsyncLocalStorage<{ openTx: number }>();
        let sleepingCount = 0;
        let settledFailedCount = 0;
        const allSleeping = createDeferred<void>();
        const releaseSleeps = createDeferred<void>();
        const perCallOpenTxAtSleep: number[] = [];
        let globalOpenTransactions = 0;

        const testApp = await createTestApp({
          loginTiming: {
            stepMs: 500,
            now: () => 0,
            sleep: async () => {
              perCallOpenTxAtSleep.push(txAls.getStore()?.openTx ?? -1);
              sleepingCount += 1;
              if (sleepingCount === TARGET_FAILED) {
                allSleeping.resolve();
              }
              await releaseSleeps.promise;
            },
          },
        });

        try {
          const authService = testApp.app.get(AuthService);
          const sharedPassword = 'ValidPassword123!';
          const sharedHash = await hashPassword(sharedPassword);

          const failUsernames: string[] = [];
          const validUsernames: string[] = [];
          const bulkItems = [];

          for (let i = 1; i <= TARGET_FAILED; i += 1) {
            const username = `t1103.fail.${i}`;
            failUsernames.push(username);
            bulkItems.push({ username, passwordHash: sharedHash, full_name: `Fail User ${i}` });
          }
          for (let i = 1; i <= VALID_CONCURRENCY; i += 1) {
            const username = `t1103.ok.${i}`;
            validUsernames.push(username);
            bulkItems.push({ username, passwordHash: sharedHash, full_name: `Ok User ${i}` });
          }
          await insertTestUsersBulk(testApp.db, bulkItems);

          const origTransaction = testApp.db.transaction.bind(testApp.db);
          let totalTxStarted = 0;
          testApp.db.transaction = (async (...args: Parameters<typeof origTransaction>) => {
            totalTxStarted += 1;
            globalOpenTransactions += 1;
            const store = txAls.getStore();
            if (store) {
              store.openTx += 1;
            }
            try {
              return await origTransaction(...args);
            } finally {
              globalOpenTransactions -= 1;
              if (store) {
                store.openTx -= 1;
              }
            }
          }) as typeof testApp.db.transaction;

          try {
            const failedPromises = failUsernames.map((username) =>
              txAls.run({ openTx: 0 }, () =>
                callLoginSafe(authService, { username, password: 'WrongPassword999!' }).then(
                  (outcome) => {
                    settledFailedCount += 1;
                    return outcome;
                  },
                ),
              ),
            );

            await awaitWithTimeout(
              allSleeping.promise,
              15_000,
              'all 20 failed logins entering sleep',
            );
            await flushMicrotasks();

            // None of the 20 failed logins may have settled before releaseSleeps!
            expect(settledFailedCount).toBe(0);
            // Every failed login closed its own transaction before sleep, AND global count is 0 when all 20 sleep
            expect(totalTxStarted).toBe(TARGET_FAILED);
            expect(globalOpenTransactions).toBe(0);
            expect(perCallOpenTxAtSleep).toEqual(Array.from({ length: TARGET_FAILED }, () => 0));

            // Hold all 4 valid logins simultaneously inside Argon2 verify (after slot acquisition)
            // so even 1 leaked Argon2 slot from the 20 sleeping failures makes this barrier fail!
            let insideArgon2 = 0;
            let peakConcurrentArgon2 = 0;
            const allFourInsideArgon2 = createDeferred<void>();
            const releaseArgon2 = createDeferred<void>();
            onArgon2VerifyEnter = async () => {
              insideArgon2 += 1;
              peakConcurrentArgon2 = Math.max(peakConcurrentArgon2, insideArgon2);
              if (insideArgon2 === VALID_CONCURRENCY) {
                allFourInsideArgon2.resolve();
              }
              try {
                await releaseArgon2.promise;
              } finally {
                insideArgon2 -= 1;
              }
            };

            const validPromises = validUsernames.map((username) =>
              callLoginSafe(authService, { username, password: sharedPassword }),
            );

            try {
              await awaitWithTimeout(
                allFourInsideArgon2.promise,
                5_000,
                'all 4 valid logins simultaneously inside Argon2 slots while 20 failures sleep',
              );
              expect(peakConcurrentArgon2).toBe(VALID_CONCURRENCY);
            } finally {
              releaseArgon2.resolve();
              onArgon2VerifyEnter = null;
            }

            const validOutcomes = await awaitWithTimeout(
              Promise.all(validPromises),
              15_000,
              '4 concurrent valid logins finishing while 20 failures sleep',
            );
            expect(validOutcomes.length).toBe(VALID_CONCURRENCY);
            for (const outcome of validOutcomes) {
              expectSafe(
                outcome.ok && outcome.hasToken,
                'valid login while failures sleep must succeed with a token',
              );
            }

            // Still 0 failed logins settled while sleep gate is held
            expect(settledFailedCount).toBe(0);

            releaseSleeps.resolve();
            const failedOutcomes = await Promise.all(failedPromises);
            expect(failedOutcomes.length).toBe(TARGET_FAILED);
            for (const outcome of failedOutcomes) {
              expectSafeApiError(outcome, 401, 'INVALID_CREDENTIALS', 'T11-03 failed login');
            }
          } finally {
            onArgon2VerifyEnter = null;
            releaseSleeps.resolve();
            testApp.db.transaction = origTransaction;
          }
        } finally {
          await testApp.close();
        }
      });
    });

    describe.runIf(HAS_POSTGRES)(
      'Task 11A PostgreSQL timing evidence (500 ms step, 5 branches x 50 runs, p50 spread <= 5 ms)',
      { timeout: 90_000 },
      () => {
        it('S7-PG: measures p50 and p95 at real 500 ms step across 5 failure branches and asserts unrounded p50 spread <= 5 ms', async () => {
          const RUNS = 50;
          // Empty override -> uses production default LOGIN_FAILURE_STEP_MS (500 ms), performance.now, setTimeout(Math.ceil)
          const testApp = await createTestApp({
            loginTiming: {},
          });

          try {
            const authService = testApp.app.get(AuthService);
            const wrongUser = await insertTestUser(testApp.db, { username: 'pg.s7.wrong' });
            const lockoutUser = await insertTestUser(testApp.db, { username: 'pg.s7.lockout' });
            const lockedUntilUser = await insertTestUser(testApp.db, {
              username: 'pg.s7.locked.until',
            });
            await testApp.db
              .update(users)
              .set({ locked_until: new Date(Date.now() + 30 * 60 * 1000) })
              .where(eq(users.id, lockedUntilUser.id));
            const disabledUser = await insertTestUser(testApp.db, {
              username: 'pg.s7.disabled',
              locked: true,
            });

            const readLockState = async (userId: number) => {
              const [row] = await testApp.db
                .select({
                  failed_login_count: users.failed_login_count,
                  locked_until: users.locked_until,
                  updated_at: users.updated_at,
                })
                .from(users)
                .where(eq(users.id, userId));
              expect(row).toBeDefined();
              return row!;
            };

            const measureBranch = async (
              name: string,
              expectedCode: string,
              staggerMs: number,
              prepare: () => Promise<void>,
              runOne: () => Promise<SafeLoginOutcome>,
              verifyAfter?: () => Promise<void>,
            ): Promise<{ name: string; count: number; p50: number; p95: number }> => {
              if (staggerMs > 0) {
                await new Promise((resolve) => setTimeout(resolve, staggerMs));
              }
              const samples: number[] = [];
              for (let i = 0; i < RUNS; i += 1) {
                await prepare();
                const t0 = performance.now();
                const outcome = await runOne();
                const elapsed = performance.now() - t0;
                expectSafeApiError(
                  outcome,
                  401,
                  expectedCode,
                  'S7 branch sample must return expected 401 ApiError code',
                );
                if (verifyAfter) {
                  await verifyAfter();
                }
                samples.push(elapsed);
              }
              samples.sort((a, b) => a - b);
              return {
                name,
                count: samples.length,
                p50: percentile(samples, 50),
                p95: percentile(samples, 95),
              };
            };

            // Clock readings right before and right after each `lockout_trigger` login. Both are taken
            // outside the measured interval, from the same clock that `AuthService` uses.
            let lockoutBeforeMs = 0;

            // Run all 5 branches in parallel (1 sample at a time per branch, separate users),
            // staggered by 80 ms so their ~20-40 ms Argon2 calls do not contend for CPU/slots.
            const results = await Promise.all([
              measureBranch(
                'not_found',
                'INVALID_CREDENTIALS',
                0,
                async () => {},
                () =>
                  callLoginSafe(authService, {
                    username: 'pg.s7.missing',
                    password: 'WrongPassword123!',
                  }),
              ),
              measureBranch(
                'wrong_password',
                'INVALID_CREDENTIALS',
                80,
                async () => {
                  await testApp.db
                    .update(users)
                    .set({ failed_login_count: 0, locked_until: null })
                    .where(eq(users.id, wrongUser.id));
                  const before = await readLockState(wrongUser.id);
                  expect(before.failed_login_count).toBe(0);
                  expect(before.locked_until).toBeNull();
                },
                () =>
                  callLoginSafe(authService, {
                    username: wrongUser.username,
                    password: 'WrongPassword123!',
                  }),
                async () => {
                  const after = await readLockState(wrongUser.id);
                  expect(after.failed_login_count).toBe(1);
                  expect(after.locked_until).toBeNull();
                },
              ),
              measureBranch(
                'lockout_trigger',
                'INVALID_CREDENTIALS',
                160,
                async () => {
                  // An hour old, so a lockout stamped from the stored row cannot look fresh
                  const staleUpdatedAt = new Date(Date.now() - 60 * 60 * 1000);
                  await testApp.db
                    .update(users)
                    .set({ failed_login_count: 4, locked_until: null, updated_at: staleUpdatedAt })
                    .where(eq(users.id, lockoutUser.id));
                  const before = await readLockState(lockoutUser.id);
                  expect(before.failed_login_count).toBe(4);
                  expect(before.locked_until).toBeNull();
                  expect(before.updated_at.getTime()).toBe(staleUpdatedAt.getTime());
                  lockoutBeforeMs = Date.now();
                },
                () =>
                  callLoginSafe(authService, {
                    username: lockoutUser.username,
                    password: 'WrongPassword123!',
                  }),
                async () => {
                  const lockoutAfterMs = Date.now();
                  const after = await readLockState(lockoutUser.id);
                  const updatedAtMs = after.updated_at.getTime();
                  expect(after.failed_login_count).toBe(0);
                  expect(updatedAtMs).toBeGreaterThanOrEqual(lockoutBeforeMs);
                  expect(updatedAtMs).toBeLessThanOrEqual(lockoutAfterMs);
                  expect(after.locked_until?.getTime()).toBe(updatedAtMs + 15 * 60 * 1000);
                },
              ),
              measureBranch(
                'locked_until',
                'INVALID_CREDENTIALS',
                240,
                async () => {},
                () =>
                  callLoginSafe(authService, {
                    username: lockedUntilUser.username,
                    password: lockedUntilUser.password,
                  }),
              ),
              measureBranch(
                'disabled',
                'ACCOUNT_DISABLED',
                320,
                async () => {},
                () =>
                  callLoginSafe(authService, {
                    username: disabledUser.username,
                    password: disabledUser.password,
                  }),
              ),
            ]);

            expect(results.map((r) => r.name)).toEqual([
              'not_found',
              'wrong_password',
              'lockout_trigger',
              'locked_until',
              'disabled',
            ]);
            for (const r of results) {
              expect(r.count).toBe(50);
            }
            const rawP50s = results.map((r) => r.p50);
            const rawSpreadMs = Math.max(...rawP50s) - Math.min(...rawP50s);
            console.info(
              `[T11-A PG measurement] stepMs=500 runs=50 spread_p50_ms=${rawSpreadMs.toFixed(3)} ` +
                results
                  .map((r) => `${r.name}(p50=${r.p50.toFixed(2)}ms,p95=${r.p95.toFixed(2)}ms)`)
                  .join(' '),
            );
            expect(Math.min(...rawP50s)).toBeGreaterThanOrEqual(495);
            expect(rawSpreadMs).toBeLessThanOrEqual(5);
          } finally {
            await testApp.close();
          }
        }, 90_000);
      },
    );
  },
);
