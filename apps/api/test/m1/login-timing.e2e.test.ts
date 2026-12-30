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
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { insertTestUser } from '../helpers/test-user.js';
import {
  awaitSensitiveRequest,
  awaitWithTimeout,
  HAS_POSTGRES,
} from '../helpers/writer-verification.js';

const META: LoginRequestMeta = {
  ip: '127.0.0.1',
  userAgent: 'vitest',
  oldSessionToken: undefined,
  source: 'WEB',
};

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
      vi.restoreAllMocks();
    });

    describe('T11-01 & T11-02: all failure branches pad to multiples of 500 ms; success, 400 and 429 do not sleep', () => {
      let clockMs = 0;
      const sleepCalls: number[] = [];
      const sleep = vi.fn((ms: number) => {
        sleepCalls.push(ms);
        clockMs += ms;
        return Promise.resolve();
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
        // 4 previous failures -> 5th wrong password triggers lockout (default max_failed_logins = 5)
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

      async function measureFailure(
        workMs: number,
        run: () => Promise<unknown>,
      ): Promise<{ err: unknown; elapsedMs: number; sleeps: number[] }> {
        sleepCalls.length = 0;
        sleep.mockClear();
        const start = clockMs;

        // Advance fake clock during DB/Argon2 work so elapsed is a realistic non-multiple of 500 ms.
        let err: unknown = null;
        try {
          clockMs += workMs;
          await run();
        } catch (caught) {
          err = caught;
        }
        return { err, elapsedMs: clockMs - start, sleeps: [...sleepCalls] };
      }

      it('T11-01: non-existent user -> 401 INVALID_CREDENTIALS at exact 500 ms', async () => {
        sleepCalls.length = 0;
        sleep.mockClear();
        const start = clockMs;
        // Simulate 34 ms elapsed inside login before throw by advancing inside db.select
        const origSelect = testApp.db.select.bind(testApp.db);
        vi.spyOn(testApp.db, 'select').mockImplementationOnce(
          (...args: Parameters<typeof origSelect>) => {
            clockMs += 34;
            return origSelect(...args);
          },
        );

        let err: unknown;
        try {
          await authService.login(
            { username: 'timing.does.not.exist', password: 'WrongPassword123!' },
            META,
          );
        } catch (caught) {
          err = caught;
        }

        expect(err).toBeInstanceOf(ApiError);
        const apiErr = err as ApiError;
        expect(apiErr.status).toBe(401);
        expect(apiErr.code).toBe('INVALID_CREDENTIALS');
        expect(sleepCalls).toEqual([466]);
        expect(clockMs - start).toBe(500);
      });

      it('T11-01: wrong password (below lockout threshold) -> 401 INVALID_CREDENTIALS at exact 500 ms', async () => {
        sleepCalls.length = 0;
        sleep.mockClear();
        const start = clockMs;
        const origSelect = testApp.db.select.bind(testApp.db);
        vi.spyOn(testApp.db, 'select').mockImplementationOnce(
          (...args: Parameters<typeof origSelect>) => {
            clockMs += 38;
            return origSelect(...args);
          },
        );

        let err: unknown;
        try {
          await authService.login(
            { username: activeUser.username, password: 'WrongPassword123!' },
            META,
          );
        } catch (caught) {
          err = caught;
        }

        expect(err).toBeInstanceOf(ApiError);
        expect((err as ApiError).status).toBe(401);
        expect((err as ApiError).code).toBe('INVALID_CREDENTIALS');
        expect(sleepCalls).toEqual([462]);
        expect(clockMs - start).toBe(500);
      });

      it('T11-01: wrong password that triggers lockout -> 401 INVALID_CREDENTIALS at exact 500 ms', async () => {
        sleepCalls.length = 0;
        sleep.mockClear();
        const start = clockMs;
        const origSelect = testApp.db.select.bind(testApp.db);
        vi.spyOn(testApp.db, 'select').mockImplementationOnce(
          (...args: Parameters<typeof origSelect>) => {
            clockMs += 45;
            return origSelect(...args);
          },
        );

        let err: unknown;
        try {
          await authService.login(
            { username: lockoutUser.username, password: 'WrongPassword123!' },
            META,
          );
        } catch (caught) {
          err = caught;
        }

        expect(err).toBeInstanceOf(ApiError);
        expect((err as ApiError).status).toBe(401);
        expect((err as ApiError).code).toBe('INVALID_CREDENTIALS');
        expect(sleepCalls).toEqual([455]);
        expect(clockMs - start).toBe(500);

        const [lockedRow] = await testApp.db
          .select({
            locked_until: users.locked_until,
            failed_login_count: users.failed_login_count,
          })
          .from(users)
          .where(eq(users.id, lockoutUser.id));
        expect(lockedRow?.locked_until).toBeInstanceOf(Date);
        expect(lockedRow?.failed_login_count).toBe(0);
      });

      it('T11-01: temporarily locked account -> 401 INVALID_CREDENTIALS at exact 500 ms', async () => {
        sleepCalls.length = 0;
        sleep.mockClear();
        const start = clockMs;
        const origSelect = testApp.db.select.bind(testApp.db);
        vi.spyOn(testApp.db, 'select').mockImplementationOnce(
          (...args: Parameters<typeof origSelect>) => {
            clockMs += 36;
            return origSelect(...args);
          },
        );

        let err: unknown;
        try {
          await authService.login(
            { username: lockedUntilUser.username, password: lockedUntilUser.password },
            META,
          );
        } catch (caught) {
          err = caught;
        }

        expect(err).toBeInstanceOf(ApiError);
        expect((err as ApiError).status).toBe(401);
        expect((err as ApiError).code).toBe('INVALID_CREDENTIALS');
        expect(sleepCalls).toEqual([464]);
        expect(clockMs - start).toBe(500);
      });

      it('T11-01: correct password on disabled account (locked = true) -> 401 ACCOUNT_DISABLED at exact 500 ms', async () => {
        sleepCalls.length = 0;
        sleep.mockClear();
        const start = clockMs;
        const origSelect = testApp.db.select.bind(testApp.db);
        vi.spyOn(testApp.db, 'select').mockImplementationOnce(
          (...args: Parameters<typeof origSelect>) => {
            clockMs += 41;
            return origSelect(...args);
          },
        );

        let err: unknown;
        try {
          await authService.login(
            { username: disabledUser.username, password: disabledUser.password },
            META,
          );
        } catch (caught) {
          err = caught;
        }

        expect(err).toBeInstanceOf(ApiError);
        expect((err as ApiError).status).toBe(401);
        expect((err as ApiError).code).toBe('ACCOUNT_DISABLED');
        expect(sleepCalls).toEqual([459]);
        expect(clockMs - start).toBe(500);
      });

      it('T11-01: DB error BEFORE okOutcome pads to exact 500 ms and rethrows original error', async () => {
        sleepCalls.length = 0;
        sleep.mockClear();
        const start = clockMs;
        const dbErr = new Error('DB_SELECT_DOWN');
        vi.spyOn(testApp.db, 'select').mockImplementationOnce(() => {
          clockMs += 12;
          throw dbErr;
        });

        let err: unknown;
        try {
          await authService.login(
            { username: activeUser.username, password: activeUser.password },
            META,
          );
        } catch (caught) {
          err = caught;
        }

        expect(err).toBe(dbErr);
        expect(sleepCalls).toEqual([488]);
        expect(clockMs - start).toBe(500);
      });

      it('T11-01: DB error INSIDE okOutcome transaction pads to exact 500 ms and rethrows original error', async () => {
        sleepCalls.length = 0;
        sleep.mockClear();
        const start = clockMs;
        const txErr = new Error('DB_OK_OUTCOME_DOWN');
        vi.spyOn(sessionService, 'create').mockImplementationOnce(() => {
          clockMs += 55;
          return Promise.reject(txErr);
        });

        let err: unknown;
        try {
          await authService.login(
            { username: activeUser.username, password: activeUser.password },
            META,
          );
        } catch (caught) {
          err = caught;
        }

        expect(err).toBe(txErr);
        expect(sleepCalls).toEqual([445]);
        expect(clockMs - start).toBe(500);
      });

      it('T11-02: successful AuthService.login returns immediately without calling sleep', async () => {
        sleepCalls.length = 0;
        sleep.mockClear();
        const start = clockMs;

        const result = await authService.login(
          { username: activeUser.username, password: activeUser.password },
          META,
        );

        expectSafe(result.user.id === activeUser.id, 'login must return the authenticated user id');
        expectSafe(result.token.length > 0, 'login must return a non-empty session token');
        expect(sleep).not.toHaveBeenCalled();
        expect(clockMs - start).toBe(0);
      });

      it('T11-01 (HTTP): 400 VALIDATION_FAILED and 429 RATE_LIMITED never call sleep', async () => {
        sleepCalls.length = 0;
        sleep.mockClear();

        // 400 invalid body -> rejected by ZodValidationPipe before AuthService.login
        const res400 = await awaitSensitiveRequest(
          'POST /api/v1/auth/login (400)',
          request(testApp.app.getHttpServer())
            .post('/api/v1/auth/login')
            .set('Connection', 'close')
            .send({ username: '', password: '' }),
        );
        expect(res400.status).toBe(400);
        expect(res400.body).toMatchObject({ code: 'VALIDATION_FAILED' });
        expect(sleep).not.toHaveBeenCalled();

        // Consume the remaining 1 allowed request (the 400 request above already counted toward the IP rate limit of 2/min)
        const okRes = await awaitSensitiveRequest(
          'POST /api/v1/auth/login (ok #1)',
          request(testApp.app.getHttpServer())
            .post('/api/v1/auth/login')
            .set('Connection', 'close')
            .send({ username: activeUser.username, password: activeUser.password }),
        );
        expect(okRes.status).toBe(200);
        expect(sleep).not.toHaveBeenCalled();

        // 3rd request hits 429 RATE_LIMITED -> LoginRateLimitGuard rejects before AuthService.login
        const res429 = await awaitSensitiveRequest(
          'POST /api/v1/auth/login (429)',
          request(testApp.app.getHttpServer())
            .post('/api/v1/auth/login')
            .set('Connection', 'close')
            .send({ username: activeUser.username, password: 'WrongPassword123!' }),
        );
        expect(res429.status).toBe(429);
        expect(res429.body).toMatchObject({ code: 'RATE_LIMITED' });
        expect(sleep).not.toHaveBeenCalled();
      });

      // Reference helper so TS does not flag unused
      it('T11-01: failure taking > 500 ms (510 ms) rounds up to 1000 ms through AuthService.login', async () => {
        const result = await measureFailure(0, async () => {
          const origSelect = testApp.db.select.bind(testApp.db);
          vi.spyOn(testApp.db, 'select').mockImplementationOnce(
            (...args: Parameters<typeof origSelect>) => {
              clockMs += 510;
              return origSelect(...args);
            },
          );
          await authService.login(
            { username: 'timing.slow.missing', password: 'WrongPassword123!' },
            META,
          );
        });
        expect(result.err).toBeInstanceOf(ApiError);
        expect((result.err as ApiError).code).toBe('INVALID_CREDENTIALS');
        expect(result.sleeps).toEqual([490]);
        expect(result.elapsedMs).toBe(1000);
      });
    });

    describe('T11-03: sleeping failed logins hold 0 db.transactions and 0 Argon2 slots', () => {
      it('T11-03: 20 concurrent failed logins waiting in sleep hold 0 open db.transaction and allow 4 concurrent valid logins to finish', async () => {
        const TARGET_FAILED = 20;
        const VALID_CONCURRENCY = 4; // MAX_CONCURRENT_ARGON2 = 4 (hardcoded expectation)

        let sleepingCount = 0;
        const allSleeping = createDeferred<void>();
        const releaseSleeps = createDeferred<void>();
        const openTxAtSleepEntry: number[] = [];
        let openTransactions = 0;

        const testApp = await createTestApp({
          loginTiming: {
            stepMs: 500,
            now: () => 0,
            sleep: async () => {
              openTxAtSleepEntry.push(openTransactions);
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

          // Insert 20 users for failed logins + 4 users for concurrent valid logins (all share one Argon2 hash for fast setup)
          const now = new Date();
          const failUsernames: string[] = [];
          const validUsernames: string[] = [];
          const rowsToInsert = [];

          for (let i = 1; i <= TARGET_FAILED; i += 1) {
            const username = `t1103.fail.${i}`;
            failUsernames.push(username);
            rowsToInsert.push({
              username,
              password_hash: sharedHash,
              full_name: `Fail User ${i}`,
              locale: 'vi',
              must_change_password: false,
              locked: false,
              all_stations: false,
              created_at: now,
              updated_at: now,
            });
          }
          for (let i = 1; i <= VALID_CONCURRENCY; i += 1) {
            const username = `t1103.ok.${i}`;
            validUsernames.push(username);
            rowsToInsert.push({
              username,
              password_hash: sharedHash,
              full_name: `Ok User ${i}`,
              locale: 'vi',
              must_change_password: false,
              locked: false,
              all_stations: false,
              created_at: now,
              updated_at: now,
            });
          }
          await testApp.db.insert(users).values(rowsToInsert);

          // Wrap db.transaction to count concurrently open transactions
          const origTransaction = testApp.db.transaction.bind(testApp.db);
          let totalTxStarted = 0;
          testApp.db.transaction = (async (...args: Parameters<typeof origTransaction>) => {
            totalTxStarted += 1;
            openTransactions += 1;
            try {
              return await origTransaction(...args);
            } finally {
              openTransactions -= 1;
            }
          }) as typeof testApp.db.transaction;

          try {
            // Launch 20 concurrent failed logins directly on AuthService.login (bypassing 429 guard)
            const failedPromises = failUsernames.map((username) =>
              authService.login({ username, password: 'WrongPassword999!' }, META).then(
                () => ({ ok: true as const }),
                (err: unknown) => ({ ok: false as const, err }),
              ),
            );

            await awaitWithTimeout(
              allSleeping.promise,
              15_000,
              `all 20 failed logins entering sleep (sleeping=${sleepingCount}, openTx=${openTransactions})`,
            );

            // Every single one of the 20 failed logins ran its DB transaction and closed it BEFORE sleep
            expect(totalTxStarted).toBe(TARGET_FAILED);
            expect(openTransactions).toBe(0);
            expect(openTxAtSleepEntry).toHaveLength(TARGET_FAILED);
            expect(openTxAtSleepEntry.every((n) => n === 0)).toBe(true);

            // While all 20 failed logins are STILL blocked in sleep, 4 concurrent valid logins must all succeed
            const validResults = await awaitWithTimeout(
              Promise.all(
                validUsernames.map((username) =>
                  authService.login({ username, password: sharedPassword }, META),
                ),
              ),
              15_000,
              '4 concurrent valid logins while 20 failed logins sleep',
            );
            expect(validResults).toHaveLength(VALID_CONCURRENCY);
            for (const res of validResults) {
              expectSafe(
                res.token.length > 0,
                'valid login while failures sleep must issue a token',
              );
            }

            // Now release all 20 sleeping failures and verify every one rejects with 401 INVALID_CREDENTIALS
            releaseSleeps.resolve();
            const failedOutcomes = await Promise.all(failedPromises);
            expect(failedOutcomes).toHaveLength(TARGET_FAILED);
            for (const outcome of failedOutcomes) {
              expect(outcome.ok).toBe(false);
              if (!outcome.ok) {
                expect(outcome.err).toBeInstanceOf(ApiError);
                expect((outcome.err as ApiError).status).toBe(401);
                expect((outcome.err as ApiError).code).toBe('INVALID_CREDENTIALS');
              }
            }
          } finally {
            releaseSleeps.resolve();
            testApp.db.transaction = origTransaction;
          }
        } finally {
          await testApp.close();
        }
      });
    });

    describe.runIf(HAS_POSTGRES)(
      'Task 11A PostgreSQL timing measurement (50 runs per failure branch, report only)',
      { timeout: 60_000 },
      () => {
        it('measures p50 and p95 across failure branches on PostgreSQL without asserting the 5 ms threshold', async () => {
          const RUNS = 50;
          const STEP_MS = 100;
          const testApp = await createTestApp({
            loginTiming: { stepMs: STEP_MS },
          });

          try {
            const authService = testApp.app.get(AuthService);
            const existingUser = await insertTestUser(testApp.db, { username: 'pg.measure.wrong' });
            const lockedUntilUser = await insertTestUser(testApp.db, {
              username: 'pg.measure.locked',
            });
            await testApp.db
              .update(users)
              .set({ locked_until: new Date(Date.now() + 30 * 60 * 1000) })
              .where(eq(users.id, lockedUntilUser.id));
            const disabledUser = await insertTestUser(testApp.db, {
              username: 'pg.measure.disabled',
              locked: true,
            });

            const measureBranch = async (
              name: string,
              runOne: () => Promise<unknown>,
            ): Promise<{ name: string; p50: number; p95: number }> => {
              const samples: number[] = [];
              for (let i = 0; i < RUNS; i += 1) {
                const t0 = performance.now();
                try {
                  await runOne();
                } catch {
                  // Expected login failure
                }
                samples.push(performance.now() - t0);
              }
              samples.sort((a, b) => a - b);
              return {
                name,
                p50: Number(percentile(samples, 50).toFixed(2)),
                p95: Number(percentile(samples, 95).toFixed(2)),
              };
            };

            const results = [
              await measureBranch('not_found', () =>
                authService.login(
                  { username: 'pg.measure.missing', password: 'WrongPassword123!' },
                  META,
                ),
              ),
              await measureBranch('wrong_password', async () => {
                await testApp.db
                  .update(users)
                  .set({ failed_login_count: 0, locked_until: null })
                  .where(eq(users.id, existingUser.id));
                return authService.login(
                  { username: existingUser.username, password: 'WrongPassword123!' },
                  META,
                );
              }),
              await measureBranch('locked_until', () =>
                authService.login(
                  { username: lockedUntilUser.username, password: lockedUntilUser.password },
                  META,
                ),
              ),
              await measureBranch('disabled', () =>
                authService.login(
                  { username: disabledUser.username, password: disabledUser.password },
                  META,
                ),
              ),
            ];

            const p50s = results.map((r) => r.p50);
            const spreadMs = Number((Math.max(...p50s) - Math.min(...p50s)).toFixed(2));
            console.info(
              `[T11-A PG measurement] stepMs=${STEP_MS} runs=${RUNS} spread_p50_ms=${spreadMs} ` +
                results.map((r) => `${r.name}(p50=${r.p50}ms,p95=${r.p95}ms)`).join(' '),
            );
            expect(results).toHaveLength(4);
          } finally {
            await testApp.close();
          }
        });
      },
    );
  },
);
