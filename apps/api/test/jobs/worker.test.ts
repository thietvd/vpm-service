import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { ConsoleLogger, type INestApplicationContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { eq, sql } from 'drizzle-orm';
import pg from 'pg';
import { PgBoss } from 'pg-boss';
import { afterEach, describe, it, vi } from 'vitest';
import {
  TMS_SENDER,
  tmsTemplateDefinition,
} from '../../../../packages/shared/test/fixtures/email-template.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { createDeferred } from '../../../web/test/helpers/deferred.js';
import { AppLogger } from '../../src/common/mask-pii.js';
import type { AuditActor } from '../../src/common/request-context.js';
import { ENV, loadEnv, resolveMigrationsDir } from '../../src/config/env.js';
import { countPendingMigrations, createDb, type Db, type DbHandle } from '../../src/db/client.js';
import { DB, DB_HANDLE } from '../../src/db/db.module.js';
import { extractRows } from '../../src/db/pg-utils.js';
import { BossService } from '../../src/jobs/boss.service.js';
import { JOB_QUEUE, QUEUES, type JobQueue } from '../../src/jobs/job-queue.js';
import { JobSenderService } from '../../src/jobs/job-sender.service.js';
import { equipment } from '../../src/modules/m3-equipment/schema.js';
import { EmailIngestService } from '../../src/modules/m5-tickets/email/email-ingest.service.js';
import { EmailProcessService } from '../../src/modules/m5-tickets/email/email-process.service.js';
import { EmailRetentionService } from '../../src/modules/m5-tickets/email/email-retention.service.js';
import { EmailTemplateService } from '../../src/modules/m5-tickets/email/email-template.service.js';
import { MAIL_SOURCE, type MailSource } from '../../src/modules/m5-tickets/email/mail-source.js';
import {
  MailSweepService,
  SWEEP_STOP_TIMEOUT_MS,
} from '../../src/modules/m5-tickets/email/mail-sweep.service.js';
import { emailMessages } from '../../src/modules/m5-tickets/email/schema.js';
import { EML_STORE } from '../../src/storage/eml-store.js';
import { WorkerModule } from '../../src/worker.module.js';
import { bootstrapWorker, waitForMigrations } from '../../src/worker.js';
import { TERMINAL } from '../helpers/email-fixtures.js';
import { mailOf, tmsMailOf } from '../helpers/email-pipeline.js';
import { MemoryEmlStore } from '../helpers/memory-eml-store.js';
import {
  buildMigrationsDirThrough,
  createIsolatedDb,
  type RawTestDb,
} from '../helpers/migration-db.js';
import { insertTestCustomer, insertTestStation } from '../helpers/rbac.js';
import { awaitSensitiveDb } from '../helpers/sensitive-db.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';

const UNREACHABLE_URL = 'postgres://vpm:unused@127.0.0.1:1/vpm_unused';
const HAS_POSTGRES = Boolean(process.env['TEST_DATABASE_URL']);

interface SingleCloseTestDb {
  handle: DbHandle;
  dbName?: string;
  targetUrl?: string;
  closeCount(): number;
  closeOnce(): Promise<void>;
  cleanup(): Promise<void>;
}

async function createSingleCloseMigratedDb(): Promise<SingleCloseTestDb> {
  const testDbUrl = process.env['TEST_DATABASE_URL'];
  let closed = false;
  let closes = 0;

  if (!testDbUrl) {
    const handle = await createDb({ kind: 'pglite' });
    await handle.migrate();
    const closeOnce = async (): Promise<void> => {
      if (closed) {
        return;
      }
      closed = true;
      closes += 1;
      await handle.close();
    };
    return {
      handle,
      closeCount: () => closes,
      closeOnce,
      cleanup: closeOnce,
    };
  }

  const dbName = `vpm_worker_${randomUUID().replace(/-/g, '')}`;
  const admin = new pg.Client({ connectionString: testDbUrl });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${dbName}"`);
  } finally {
    await admin.end();
  }

  const targetUrl = new URL(testDbUrl);
  targetUrl.pathname = `/${dbName}`;
  const urlString = targetUrl.toString();

  const handle = await createDb({
    kind: 'pg',
    url: urlString,
    connectionTimeoutMillis: 3000,
  });

  const dropDb = async (): Promise<void> => {
    const dropAdmin = new pg.Client({ connectionString: testDbUrl });
    await dropAdmin.connect();
    try {
      await dropAdmin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    } finally {
      await dropAdmin.end();
    }
  };

  const closeOnce = async (): Promise<void> => {
    if (closed) {
      return;
    }
    closed = true;
    closes += 1;
    await handle.close();
  };

  try {
    await handle.migrate();
  } catch (err) {
    try {
      await closeOnce();
    } finally {
      await dropDb();
    }
    throw err;
  }

  return {
    handle,
    dbName,
    targetUrl: urlString,
    closeCount: () => closes,
    closeOnce,
    cleanup: async () => {
      try {
        await closeOnce();
      } finally {
        await dropDb();
      }
    },
  };
}

describe(
  'Worker lifecycle & migrations (T02-04, T02-05, T02-07, T02-08)',
  { timeout: 30_000 },
  () => {
    let rawDb: RawTestDb | undefined;
    let singleDb: SingleCloseTestDb | undefined;
    let testApp: TestApp | undefined;
    let tempDirs: string[] = [];

    afterEach(async () => {
      // Mocks first: a spy on a fake timer function would otherwise put the fake back.
      vi.restoreAllMocks();
      vi.useRealTimers();
      await testApp?.close();
      testApp = undefined;
      await singleDb?.cleanup();
      singleDb = undefined;
      await rawDb?.cleanup();
      rawDb = undefined;
      for (const dir of tempDirs) {
        await rm(dir, { recursive: true, force: true });
      }
      tempDirs = [];
    }, 30_000);

    it('T02-04 & D: waitForMigrations enforces exact 2s ticks, 60s deadline, hung queries, late 0, and clean timers', async () => {
      vi.useFakeTimers();

      // 1) Sequence 2 -> 1 -> 0 checked at exact 2_000ms ticks
      const seq = [2, 1, 0];
      let idx = 0;
      let okResolved = false;
      const pendingOk = vi.fn(() => Promise.resolve(seq[idx++] ?? 0));
      const waitOk = waitForMigrations({ pendingMigrations: pendingOk }).then(() => {
        okResolved = true;
      });

      await vi.advanceTimersByTimeAsync(0);
      expectSafe(pendingOk.mock.calls.length === 1 && !okResolved, 't=0: 1st poll returns 2');

      await vi.advanceTimersByTimeAsync(1_999);
      expectSafe(pendingOk.mock.calls.length === 1 && !okResolved, 't=1999ms: must not poll early');

      await vi.advanceTimersByTimeAsync(1);
      expectSafe(pendingOk.mock.calls.length === 2 && !okResolved, 't=2000ms: 2nd poll returns 1');

      await vi.advanceTimersByTimeAsync(1_999);
      expectSafe(pendingOk.mock.calls.length === 2 && !okResolved, 't=3999ms: must not poll early');

      await vi.advanceTimersByTimeAsync(1);
      await waitOk;
      expectSafe(pendingOk.mock.calls.length === 3 && okResolved, 't=4000ms: 3rd poll returns 0');
      expectSafe(vi.getTimerCount() === 0, 'all timers must be cleared on resolution');

      // 2) Always 1 -> pending at 59_999ms, throws exactly at 60_000ms
      const pendingStuck = vi.fn(() => Promise.resolve(1));
      let stuckErr: unknown;
      const waitStuck = waitForMigrations({ pendingMigrations: pendingStuck }).catch(
        (err: unknown) => {
          stuckErr = err;
        },
      );

      await vi.advanceTimersByTimeAsync(59_999);
      expectSafe(stuckErr === undefined, 'must not time out before 60_000ms');

      await vi.advanceTimersByTimeAsync(1);
      await waitStuck;
      expectSafe(
        stuckErr instanceof Error && stuckErr.message === 'MIGRATIONS_PENDING_TIMEOUT',
        'must throw MIGRATIONS_PENDING_TIMEOUT at 60_000ms',
      );
      expectSafe(vi.getTimerCount() === 0, 'all timers must be cleared on timeout');

      // 3) Hung query that resolves 0 after deadline -> must reject at 60_000ms, late 0 ignored
      const hungResolve = createDeferred<number>();
      let hungResolveErr: unknown;
      const waitHungResolve = waitForMigrations({
        pendingMigrations: () => hungResolve.promise,
      }).catch((err: unknown) => {
        hungResolveErr = err;
      });

      await vi.advanceTimersByTimeAsync(59_999);
      expectSafe(hungResolveErr === undefined, 'hung query must not time out before 60_000ms');

      await vi.advanceTimersByTimeAsync(1);
      expectSafe(
        hungResolveErr instanceof Error && hungResolveErr.message === 'MIGRATIONS_PENDING_TIMEOUT',
        'hung query must time out with MIGRATIONS_PENDING_TIMEOUT at 60_000ms',
      );
      await waitHungResolve;
      expectSafe(vi.getTimerCount() === 0, 'hung query timeout must clear all timers');
      hungResolve.resolve(0);
      await Promise.resolve();
      expectSafe(
        hungResolveErr instanceof Error && hungResolveErr.message === 'MIGRATIONS_PENDING_TIMEOUT',
        'late 0 after deadline must not turn timeout into success',
      );

      // 4) Query returning 0 after wall clock moved past deadline -> must still reject
      const wallClockDeferred = createDeferred<number>();
      let lateWallClockErr: unknown;
      const waitWallClock = waitForMigrations({
        pendingMigrations: () => wallClockDeferred.promise,
      }).catch((err: unknown) => {
        lateWallClockErr = err;
      });
      vi.setSystemTime(Date.now() + 61_000);
      wallClockDeferred.resolve(0);
      await waitWallClock;
      expectSafe(
        lateWallClockErr instanceof Error &&
          lateWallClockErr.message === 'MIGRATIONS_PENDING_TIMEOUT',
        '0 returned after deadline must reject with MIGRATIONS_PENDING_TIMEOUT',
      );
      expectSafe(vi.getTimerCount() === 0, 'late-0 rejection must clear all timers');

      // 4b) Query rejecting after the deadline, before the deadline timer callback ran -> timeout wins
      const lateReject = createDeferred<number>();
      let lateRejectErr: unknown;
      const waitLateReject = waitForMigrations({
        pendingMigrations: () => lateReject.promise,
      }).catch((err: unknown) => {
        lateRejectErr = err;
      });
      vi.setSystemTime(Date.now() + 60_001);
      lateReject.reject(new Error('LATE_DB_ERROR'));
      await waitLateReject;
      expectSafe(
        lateRejectErr instanceof Error && lateRejectErr.message === 'MIGRATIONS_PENDING_TIMEOUT',
        'query error after deadline must reject with MIGRATIONS_PENDING_TIMEOUT',
      );
      expectSafe(vi.getTimerCount() === 0, 'late query error must clear all timers');

      // 4c) Query rejecting before the deadline -> the very same error is rethrown
      const earlyReject = createDeferred<number>();
      const earlyError = new Error('EARLY_DB_ERROR');
      let earlyRejectErr: unknown;
      const waitEarlyReject = waitForMigrations({
        pendingMigrations: () => earlyReject.promise,
      }).catch((err: unknown) => {
        earlyRejectErr = err;
      });
      vi.setSystemTime(Date.now() + 59_999);
      earlyReject.reject(earlyError);
      await waitEarlyReject;
      expectSafe(
        earlyRejectErr === earlyError,
        'query error before deadline must be rethrown as is',
      );
      expectSafe(vi.getTimerCount() === 0, 'early query error must clear all timers');

      // 5) Hung query that rejects after deadline -> no unhandled rejection
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown): void => {
        unhandled.push(reason);
      };
      process.on('unhandledRejection', onUnhandled);
      try {
        const hungReject = createDeferred<number>();
        let hungRejectErr: unknown;
        const waitHungReject = waitForMigrations({
          pendingMigrations: () => hungReject.promise,
        }).catch((err: unknown) => {
          hungRejectErr = err;
        });
        await vi.advanceTimersByTimeAsync(60_000);
        await waitHungReject;
        expectSafe(
          hungRejectErr instanceof Error && hungRejectErr.message === 'MIGRATIONS_PENDING_TIMEOUT',
          'hung rejecting query must time out at 60_000ms',
        );
        hungReject.reject(new Error('LATE_DB_ERROR'));
        await vi.advanceTimersByTimeAsync(0);
        expectSafe(
          unhandled.length === 0,
          'losing pendingMigrations rejection after timeout must not cause unhandledRejection',
        );
      } finally {
        process.off('unhandledRejection', onUnhandled);
      }
    });

    it('C-row2 & D: bootstrapWorker aborts migration wait on shutdown and caps hung app.close() at 5s on error', async () => {
      vi.useFakeTimers();

      // 1) Shutdown arrives while waiting for migrations -> stops immediately, no boss.start(), no "started" log
      const logs: string[] = [];
      const logger = new AppLogger('TestWorker', { write: (line) => logs.push(line) });
      const hungMig = createDeferred<number>();
      const pendingMigSpy = vi.fn(() => hungMig.promise);
      const fakeHandle = {
        pendingMigrations: pendingMigSpy,
        bossOptions: () => ({ connectionString: UNREACHABLE_URL }),
      } as unknown as DbHandle;
      const boss = new BossService(fakeHandle);
      const bossStartSpy = vi.spyOn(boss, 'start');

      const fakeApp: INestApplicationContext = {
        enableShutdownHooks: vi.fn(),
        get: vi.fn((token: unknown) => {
          if (token === DB_HANDLE) return fakeHandle;
          if (token === BossService) return boss;
          throw new Error('UNEXPECTED_TOKEN');
        }),
        close: vi.fn(async () => {
          await boss.beforeApplicationShutdown('SIGTERM');
        }),
      } as unknown as INestApplicationContext;

      const bootP = bootstrapWorker({
        logger,
        createContext: () => Promise.resolve(fakeApp),
      });

      await vi.advanceTimersByTimeAsync(0);
      expectSafe(pendingMigSpy.mock.calls.length === 1, 'migration wait must start');

      await fakeApp.close();
      const res = await bootP;
      expectSafe(res === null, 'bootstrapWorker must return null when shutdown interrupts wait');
      expectSafe(
        bossStartSpy.mock.calls.length === 0,
        'boss.start() must not be called on shutdown',
      );
      expectSafe(
        !logs.some((line) => line.includes('VPM worker started')),
        'must not log VPM worker started after shutdown signal',
      );
      expectSafe(vi.getTimerCount() === 0, 'migration wait timers must be cleared on abort');

      // 2) Hung pendingMigrations + hung app.close() -> rejects after 60s + 5s so process can exit 1
      const hungMig2 = createDeferred<number>();
      const hungClose = createDeferred<void>();
      const fakeHandle2 = {
        pendingMigrations: () => hungMig2.promise,
        bossOptions: () => ({ connectionString: UNREACHABLE_URL }),
      } as unknown as DbHandle;
      const boss2 = new BossService(fakeHandle2);
      const fakeApp2: INestApplicationContext = {
        enableShutdownHooks: vi.fn(),
        get: vi.fn((token: unknown) => {
          if (token === DB_HANDLE) return fakeHandle2;
          if (token === BossService) return boss2;
          throw new Error('UNEXPECTED_TOKEN');
        }),
        close: vi.fn(() => hungClose.promise),
      } as unknown as INestApplicationContext;

      let bootErr: unknown;
      const bootErrP = bootstrapWorker({
        logger,
        createContext: () => Promise.resolve(fakeApp2),
      }).catch((err: unknown) => {
        bootErr = err;
      });

      await vi.advanceTimersByTimeAsync(60_000);
      expectSafe(bootErr === undefined, 'error branch must still wait up to 5s for app.close()');
      await vi.advanceTimersByTimeAsync(4_999);
      expectSafe(bootErr === undefined, 'must not abandon app.close() before 5_000ms');
      await vi.advanceTimersByTimeAsync(1);
      expectSafe(
        bootErr instanceof Error && bootErr.message === 'MIGRATIONS_PENDING_TIMEOUT',
        'bootstrapWorker must reject with MIGRATIONS_PENDING_TIMEOUT after 5s app.close() cap',
      );
      await bootErrP;
      expectSafe(vi.getTimerCount() === 0, 'all timers must be cleared after capped close');

      // 3) Shutdown arriving during PgBoss.start() inside WorkerModule:
      //    PgBoss.stop() finishes BEFORE DbModule closes DB, and "VPM worker started" is not logged.
      vi.useRealTimers();
      const order: string[] = [];
      const startEntered = createDeferred<void>();
      const startRelease = createDeferred<void>();
      const stopEntered = createDeferred<void>();
      const stopRelease = createDeferred<void>();
      const logs3: string[] = [];
      const logger3 = new AppLogger('TestWorker3', { write: (line) => logs3.push(line) });

      vi.spyOn(PgBoss.prototype, 'start').mockImplementation(async function (this: PgBoss) {
        order.push('pgboss:start-enter');
        startEntered.resolve();
        await startRelease.promise;
        order.push('pgboss:start-exit');
        return this;
      });
      vi.spyOn(PgBoss.prototype, 'stop').mockImplementation(async () => {
        order.push('pgboss:stop-enter');
        stopEntered.resolve();
        await stopRelease.promise;
        order.push('pgboss:stop-exit');
      });

      const mockDbHandle: DbHandle = {
        db: {} as Db,
        migrate: () => Promise.resolve(),
        pendingMigrations: () => Promise.resolve(0),
        bossOptions: () => ({ connectionString: UNREACHABLE_URL }),
        bossSenderOptions: () => {
          throw new Error('bossSenderOptions is not available on fakeHandle');
        },
        close: () => {
          order.push('db:close');
          return Promise.resolve();
        },
      };
      const env3 = loadEnv({ NODE_ENV: 'test', LOGIN_RATE_LIMIT_PER_MIN: '0' });
      const modRef3 = await Test.createTestingModule({ imports: [WorkerModule] })
        .overrideProvider(ENV)
        .useValue(env3)
        .overrideProvider(DB_HANDLE)
        .useValue(mockDbHandle)
        .compile();

      const boot3P = bootstrapWorker({
        logger: logger3,
        createContext: () => Promise.resolve(modRef3),
      });

      const boss3 = modRef3.get(BossService);
      const shutdownHookEntered = createDeferred<void>();
      boss3.stopSignal.addEventListener('abort', () => shutdownHookEntered.resolve(), {
        once: true,
      });

      await startEntered.promise;
      const close3P = modRef3.close();
      await shutdownHookEntered.promise;
      // PgBoss.start() stays pending until PgBoss.stop() has been called on it.
      await stopEntered.promise;
      expectSafe(
        !order.includes('pgboss:start-exit') && !order.includes('db:close'),
        'PgBoss.stop() must be called while PgBoss.start() is pending and before DB closes',
      );
      startRelease.resolve();
      await boot3P;
      expectSafe(
        !order.includes('db:close'),
        'DB must not close while PgBoss.stop() is still running',
      );
      stopRelease.resolve();
      await close3P;
      const boot3Res = await boot3P;

      expectSafe(boot3Res === null, 'bootstrapWorker must return null when stopped during start()');
      expectSafe(
        !logs3.some((line) => line.includes('VPM worker started')),
        'must not log VPM worker started when stopped during PgBoss.start()',
      );
      expectSafe(
        order.join(',') ===
          'pgboss:start-enter,pgboss:stop-enter,pgboss:start-exit,pgboss:stop-exit,db:close',
        'PgBoss.stop() must complete before DbModule closes the DB pool',
      );
    });

    for (const phase of ['PgBoss.start()', 'createQueue'] as const) {
      it(`C-hang: shutdown while ${phase} never settles closes DB after PgBoss.stop() within 5s`, async () => {
        const order: string[] = [];
        const entered = createDeferred<void>();
        const never = createDeferred<void>();
        const logs: string[] = [];
        const logger = new AppLogger('TestWorkerHang', { write: (line) => logs.push(line) });
        vi.spyOn(ConsoleLogger.prototype, 'warn').mockImplementation(() => undefined);
        vi.spyOn(PgBoss.prototype, 'start').mockImplementation(async function (this: PgBoss) {
          if (phase === 'PgBoss.start()') {
            entered.resolve();
            await never.promise;
          }
          return this;
        });
        vi.spyOn(PgBoss.prototype, 'createQueue').mockImplementation(async () => {
          entered.resolve();
          await never.promise;
        });
        vi.spyOn(PgBoss.prototype, 'stop').mockImplementation(() => {
          order.push('pgboss:stop');
          return Promise.resolve();
        });

        const handle: DbHandle = {
          db: {} as Db,
          migrate: () => Promise.resolve(),
          pendingMigrations: () => Promise.resolve(0),
          bossOptions: () => ({ connectionString: UNREACHABLE_URL }),
          bossSenderOptions: () => {
            throw new Error('bossSenderOptions is not available on fakeHandle');
          },
          close: () => {
            order.push('db:close');
            return Promise.resolve();
          },
        };
        const modRef = await Test.createTestingModule({ imports: [WorkerModule] })
          .overrideProvider(ENV)
          .useValue(loadEnv({ NODE_ENV: 'test', LOGIN_RATE_LIMIT_PER_MIN: '0' }))
          .overrideProvider(DB_HANDLE)
          .useValue(handle)
          .compile();

        vi.useFakeTimers();
        const exitProcess = vi.fn<(code: number) => void>();
        const bootP = bootstrapWorker({
          logger,
          createContext: () => Promise.resolve(modRef),
          exitProcess,
        });
        await entered.promise;

        let closed = false;
        const closeP = modRef.close().then(() => {
          closed = true;
        });
        await vi.advanceTimersByTimeAsync(4_999);
        expectSafe(
          order.join(',') === 'pgboss:stop',
          'PgBoss.stop() must be called first, DB must stay open before 5_000ms',
        );
        expectSafe(!closed, 'app.close() must still wait for startup before 5_000ms');
        await vi.advanceTimersByTimeAsync(1);
        expectSafe(closed, 'app.close() must finish at 5_000ms when startup hangs');
        await closeP;
        expectSafe(
          order.join(',') === 'pgboss:stop,db:close',
          'DB must close only after PgBoss.stop() was called',
        );
        expectSafe((await bootP) === null, 'bootstrapWorker must return null when interrupted');
        expectSafe(
          !logs.some((line) => line.includes('VPM worker started')),
          'must not log VPM worker started when startup hangs',
        );
        expectSafe(vi.getTimerCount() === 0, 'hard limit timer must be cleared after close');
        expectSafe(exitProcess.mock.calls.length === 0, 'hard limit must not fire after close');
      });
    }

    it('C-hard-limit: exits once with code 1 after 40s when shutdown hangs, never when close finishes', async () => {
      vi.useFakeTimers();
      const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');

      const boot = (
        closeApp: Promise<void>,
        limitMs?: number,
      ): {
        app: INestApplicationContext;
        bootP: Promise<INestApplicationContext | null>;
        exitProcess: ReturnType<typeof vi.fn<(code: number) => void>>;
        logs: string[];
      } => {
        const logs: string[] = [];
        const hungMigration = createDeferred<number>();
        const handle = {
          pendingMigrations: () => hungMigration.promise,
          bossOptions: () => ({ connectionString: UNREACHABLE_URL }),
        } as unknown as DbHandle;
        const boss = new BossService(handle);
        const app = {
          enableShutdownHooks: vi.fn(),
          get: (token: unknown) => (token === DB_HANDLE ? handle : boss),
          close: async () => {
            await boss.beforeApplicationShutdown('SIGTERM');
            await closeApp;
          },
        } as unknown as INestApplicationContext;
        const exitProcess = vi.fn<(code: number) => void>();
        const bootP = bootstrapWorker({
          logger: new AppLogger('TestHardLimit', { write: (line) => logs.push(line) }),
          createContext: () => Promise.resolve(app),
          exitProcess,
          ...(limitMs !== undefined ? { shutdownHardLimitMs: limitMs } : {}),
        });
        return { app, bootP, exitProcess, logs };
      };

      // 1) Hung migration query + hung app.close() after the signal -> exit(1) exactly once at 40s
      const hung = boot(createDeferred<void>().promise);
      await vi.advanceTimersByTimeAsync(0);
      hung.app.close().catch(() => undefined);
      expectSafe((await hung.bootP) === null, 'signal must interrupt the migration wait');
      const hardTimerIdx = setTimeoutSpy.mock.calls.findIndex((call) => call[1] === 40_000);
      const hardTimer = setTimeoutSpy.mock.results[hardTimerIdx]?.value as
        NodeJS.Timeout | undefined;
      expectSafe(hardTimer?.hasRef() === false, 'hard limit timer must be unref-ed');
      await vi.advanceTimersByTimeAsync(39_999);
      expectSafe(hung.exitProcess.mock.calls.length === 0, 'must not exit before 40_000ms');
      await vi.advanceTimersByTimeAsync(1);
      expectSafe(
        hung.exitProcess.mock.calls.length === 1 && hung.exitProcess.mock.calls[0]?.[0] === 1,
        'must exit with code 1 at 40_000ms when shutdown hangs',
      );
      await vi.advanceTimersByTimeAsync(80_000);
      expectSafe(hung.exitProcess.mock.calls.length === 1, 'must exit exactly once');
      expectSafe(
        hung.logs.filter((line) => line.includes('code=WORKER_SHUTDOWN_HARD_LIMIT')).length === 1,
        'hard limit must log exactly one line with WORKER_SHUTDOWN_HARD_LIMIT',
      );

      // 2) app.close() finishes in time -> timer cleared, no exit
      const clean = boot(Promise.resolve());
      await vi.advanceTimersByTimeAsync(0);
      await clean.app.close();
      expectSafe((await clean.bootP) === null, 'signal must interrupt the migration wait');
      expectSafe(vi.getTimerCount() === 0, 'hard limit timer must be cleared after close');
      await vi.advanceTimersByTimeAsync(80_000);
      expectSafe(clean.exitProcess.mock.calls.length === 0, 'must not exit after a clean close');

      // 3) Injected limit is honoured
      const short = boot(createDeferred<void>().promise, 100);
      await vi.advanceTimersByTimeAsync(0);
      short.app.close().catch(() => undefined);
      await vi.advanceTimersByTimeAsync(99);
      expectSafe(short.exitProcess.mock.calls.length === 0, 'must not exit before injected limit');
      await vi.advanceTimersByTimeAsync(1);
      expectSafe(short.exitProcess.mock.calls.length === 1, 'must exit at the injected limit');
    });

    it('T02-05 & E: pendingMigrations handles empty, partial, full, >journal rows, 3F000, 42P01, and rethrows exact error', async () => {
      const migrationsDir = resolveMigrationsDir();
      const journalRaw = await readFile(join(migrationsDir, 'meta', '_journal.json'), 'utf8');
      const journal = JSON.parse(journalRaw) as { entries: unknown[] };
      const totalEntries = journal.entries.length;
      expectSafe(totalEntries > 3, 'migration journal must contain > 3 entries');

      // 1) Unit checks for 3F000, 42P01, and exact error passthrough
      const makePgError = (code: string): Error => {
        const err = new Error(`pg error ${code}`);
        (err as Error & { cause?: unknown }).cause = { code };
        return err;
      };

      const count3F000 = await countPendingMigrations(
        { execute: () => Promise.reject(makePgError('3F000')) },
        migrationsDir,
      );
      expectSafe(
        count3F000 === totalEntries,
        '3F000 (invalid_schema_name) must be treated as 0 applied migrations',
      );

      const count42P01 = await countPendingMigrations(
        { execute: () => Promise.reject(makePgError('42P01')) },
        migrationsDir,
      );
      expectSafe(
        count42P01 === totalEntries,
        '42P01 (undefined_table) must be treated as 0 applied migrations',
      );

      const otherErr = makePgError('08006');
      let caughtOther: unknown;
      try {
        await countPendingMigrations({ execute: () => Promise.reject(otherErr) }, migrationsDir);
      } catch (err) {
        caughtOther = err;
      }
      expectSafe(
        caughtOther === otherErr,
        'countPendingMigrations must rethrow non-3F000/42P01 errors unchanged',
      );

      // 2) Real DB: empty -> partial (3 applied) -> full (0) -> rows > journal (clamped to 0)
      const partialDir = await buildMigrationsDirThrough(2);
      tempDirs.push(partialDir);

      rawDb = await createIsolatedDb(migrationsDir);
      const before = await rawDb.handle.pendingMigrations();
      expectSafe(
        before === totalEntries,
        'pendingMigrations on empty DB must equal journal entries count',
      );

      const partialHandle = await rawDb.reopenWithMigrations(partialDir);
      await partialHandle.migrate();
      const fullHandle = await rawDb.reopenWithMigrations(migrationsDir);
      const partialPending = await fullHandle.pendingMigrations();
      expectSafe(
        partialPending === totalEntries - 3,
        'pendingMigrations after partial migration must equal total - applied',
      );

      await fullHandle.migrate();
      const after = await fullHandle.pendingMigrations();
      expectSafe(after === 0, 'pendingMigrations after full migrate() must be 0');

      await fullHandle.db.execute(
        sql`INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('extra-test-hash', 1)`,
      );
      const overApplied = await fullHandle.pendingMigrations();
      expectSafe(
        overApplied === 0,
        'pendingMigrations must clamp to 0 when applied rows exceed journal entries',
      );
    });

    it('T02-07 & G: shutdown waits for in-flight handler SELECT 1 before closing DB pool once and drops DB cleanly', async () => {
      singleDb = await createSingleCloseMigratedDb();

      const events: string[] = [];
      const handlerStarted = createDeferred<void>();
      const shutdownEntered = createDeferred<void>();

      const baseHandle = singleDb.handle;
      const trackedHandle: DbHandle = {
        db: baseHandle.db,
        migrate: () => baseHandle.migrate(),
        pendingMigrations: () => baseHandle.pendingMigrations(),
        bossOptions: () => baseHandle.bossOptions(),
        bossSenderOptions: () => baseHandle.bossSenderOptions(),
        close: async () => {
          events.push('db:close');
          await singleDb!.closeOnce();
          shutdownEntered.resolve();
        },
      };

      const env = loadEnv({ NODE_ENV: 'test', LOGIN_RATE_LIMIT_PER_MIN: '0' });
      const moduleRef = await Test.createTestingModule({
        imports: [WorkerModule],
      })
        .overrideProvider(ENV)
        .useValue(env)
        .overrideProvider(DB_HANDLE)
        .useValue(trackedHandle)
        .compile();

      const boss = moduleRef.get(BossService);
      const jobQueue = moduleRef.get<JobQueue>(JOB_QUEUE);
      expectSafe(jobQueue === boss, 'JOB_QUEUE token must resolve to BossService instance');

      await boss.start();

      const origStop = boss.stop.bind(boss);
      boss.stop = () => {
        shutdownEntered.resolve();
        return origStop();
      };

      const db = moduleRef.get<Db>(DB);
      let selectSucceeded = false;

      await boss.work(QUEUES.EMAIL_PROCESS, async () => {
        events.push('handler:start');
        handlerStarted.resolve();
        await shutdownEntered.promise;
        const res = await db.execute(sql`SELECT 1 AS ok`);
        const ok = Number(extractRows<{ ok?: unknown }>(res)[0]?.ok ?? 0);
        if (ok === 1) {
          selectSucceeded = true;
          events.push('handler:select-ok');
        }
        events.push('handler:end');
      });

      await db.transaction(async (tx) => {
        await boss.enqueueEmail(tx, 99);
      });

      await handlerStarted.promise;
      events.push('shutdown:start');
      await moduleRef.close();

      expectSafe(selectSucceeded, 'handler SELECT 1 must succeed after shutdown starts');
      expectSafe(
        events.join(',') === 'handler:start,shutdown:start,handler:select-ok,handler:end,db:close',
        'handler must complete SELECT 1 and finish before DB pool closes',
      );
      expectSafe(singleDb.closeCount() === 1, 'DB handle must be closed exactly once');

      const dbName = singleDb.dbName;
      await singleDb.cleanup();
      expectSafe(
        singleDb.closeCount() === 1,
        'cleanup must not double-close already closed DB handle',
      );
      singleDb = undefined;

      if (HAS_POSTGRES && dbName) {
        const admin = new pg.Client({ connectionString: process.env['TEST_DATABASE_URL']! });
        await admin.connect();
        try {
          const res = await admin.query<{ count: number }>(
            `SELECT COUNT(*)::int AS count FROM pg_database WHERE datname = $1`,
            [dbName],
          );
          expectSafe(
            res.rows[0]?.count === 0,
            'isolated PostgreSQL test database must be dropped after cleanup',
          );
        } finally {
          await admin.end();
        }
      }
    });

    /** Long enough for a step that does not wait for the one before it to overtake it. */
    const passTurns = async () => {
      for (let turn = 0; turn < 20; turn += 1) {
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    };

    /** A worker with this mailbox on `singleDb`, which stays open: `afterEach` closes it. */
    async function bootSweepWorker(source: MailSource, store: MemoryEmlStore, onDbClose = vi.fn()) {
      const base = singleDb!.handle;
      const moduleRef = await Test.createTestingModule({ imports: [WorkerModule] })
        .overrideProvider(ENV)
        .useValue(loadEnv({ NODE_ENV: 'test', LOGIN_RATE_LIMIT_PER_MIN: '0' }))
        .overrideProvider(DB_HANDLE)
        .useValue({
          db: base.db,
          bossOptions: () => base.bossOptions(),
          close: () => Promise.resolve(onDbClose()),
        })
        .overrideProvider(EML_STORE)
        .useValue(store)
        .overrideProvider(MAIL_SOURCE)
        .useValue({ name: 'test-box', source })
        .compile();
      const boss = moduleRef.get(BossService);
      await boss.start();
      return { moduleRef, boss, sweep: moduleRef.get(MailSweepService) };
    }

    async function addSweepTemplate({ moduleRef }: Awaited<ReturnType<typeof bootSweepWorker>>) {
      const templates = moduleRef.get(EmailTemplateService);
      const actor = { userId: null, source: 'SYSTEM' } as const;
      const { id } = await templates.create(actor, {
        customerId: (await insertTestCustomer(singleDb!.handle.db, { name: 'Shutdown Bank' })).id,
        code: 'tms',
        name: 'Template',
        definition: tmsTemplateDefinition([TMS_SENDER]),
      });
      await templates.setMode(actor, id, 'CHAY_THU');
    }

    /** The mail is stored once, its file is the only one, and the only job is the one of the mail. */
    async function expectOneMailWithJob(sourceId: string, store: MemoryEmlStore) {
      const { db } = singleDb!.handle;
      const mails = await awaitSensitiveDb('stored mail', db.select().from(emailMessages));
      const jobs = extractRows<{ name: string; data: string }>(
        await db.execute(sql`SELECT name, data::text AS data FROM pgboss.job`),
      );
      const [mail] = mails;
      expectSafe(
        mails.length === 1 && mail?.gmail_message_id === sourceId && mail.state === 'MOI',
        'the mail must be stored exactly once',
      );
      expectSafe(
        [...store.stored.keys()].join() === mail?.eml_path,
        'the file of the mail must be the only one',
      );
      expectSafe(
        jobs.length === 1 &&
          jobs[0]?.name === QUEUES.EMAIL_PROCESS &&
          JSON.stringify(JSON.parse(jobs[0].data)) === `{"email_id":${mail?.id}}`,
        'the only job must be the one of the mail, with only its email_id',
      );
    }

    it('#287 T02-09: shutdown during ingest stores the mail and its job, then stops the sweep, pg-boss and the DB', async () => {
      singleDb = await createSingleCloseMigratedDb();
      const events: string[] = [];
      const [fetching, release, sweepStopping] = [
        createDeferred<void>(),
        createDeferred<void>(),
        createDeferred<void>(),
      ];
      const mail = mailOf('shutdown', {
        duringFetch: () => {
          fetching.resolve();
          return release.promise;
        },
      });
      const source: MailSource = {
        async *list() {
          yield await Promise.resolve(mail);
          events.push('second mail');
        },
        settle: ({ sourceId }, outcome) => {
          events.push(`${sourceId} ${outcome}`);
          return Promise.resolve();
        },
      };
      const store = new MemoryEmlStore();
      const worker = await bootSweepWorker(
        source,
        store,
        vi.fn(() => events.push('db:close')),
      );
      await addSweepTemplate(worker);
      const { moduleRef, boss, sweep } = worker;
      const stopBoss = boss.stop.bind(boss);
      boss.stop = async () => {
        events.push('boss:stop-enter');
        await stopBoss();
        await passTurns();
        events.push('boss:stop-exit');
      };
      const stopSweep = sweep.stop.bind(sweep);
      sweep.stop = () => {
        sweepStopping.resolve();
        return stopSweep();
      };
      sweep.start();
      await fetching.promise;

      const closed = moduleRef.close();
      // `closed` comes first only when the shutdown forgets the sweep.
      await Promise.race([sweepStopping.promise, closed]);
      await passTurns();
      events.push('release');
      release.resolve();
      await closed;

      expectSafe(
        events.join() === 'release,shutdown DA_LUU,boss:stop-enter,boss:stop-exit,db:close',
        'the mail must be done before pg-boss stops, and the DB must close after that',
      );
      await expectOneMailWithJob('shutdown', store);
    });

    it.each(['before', 'after'])(
      '#287 T02-09: [Hồi quy] a worker gives up on a mail, and its ingest ends %s the next worker stores it: one mail, one job',
      async (lateEnd) => {
        singleDb = await createSingleCloseMigratedDb();
        const { db } = singleDb.handle;
        const [fetching, release] = [createDeferred<void>(), createDeferred<void>()];
        let fetches = 0;
        const mail = mailOf('again', {
          duringFetch: () => {
            fetches += 1;
            fetching.resolve();
            return fetches === 1 ? release.promise : Promise.resolve();
          },
        });
        // Like a mailbox: it lists the mail until a worker reports that it is done.
        let isRead = false;
        const settled: string[] = [];
        const sourceOf = (worker: string): MailSource => ({
          async *list() {
            if (!isRead) {
              yield await Promise.resolve(mail);
            }
          },
          settle: async ({ sourceId }, outcome) => {
            const rows = await db.select({ id: emailMessages.id }).from(emailMessages);
            settled.push(`${worker} ${sourceId} ${outcome} stored=${rows.length}`);
            isRead = outcome !== 'LOI' && outcome !== 'THAT_BAI';
          },
        });
        const store = new MemoryEmlStore();

        const first = await bootSweepWorker(sourceOf('first'), store);
        await addSweepTemplate(first);
        const ingest = vi.spyOn(first.moduleRef.get(EmailIngestService), 'ingest');
        first.sweep.start();
        await fetching.promise;
        // Only the 8 seconds of `stop` are left out.
        const realSetTimeout = globalThis.setTimeout;
        const timers = vi
          .spyOn(globalThis, 'setTimeout')
          .mockImplementation((run, ms, ...args) =>
            realSetTimeout(run, ms === SWEEP_STOP_TIMEOUT_MS ? 0 : ms, ...args),
          );
        await first.moduleRef.close();
        timers.mockRestore();
        expectSafe(settled.length === 0 && !isRead, 'a mail that was given up is not reported');

        const endLate = async () => {
          release.resolve();
          await Promise.allSettled(ingest.mock.results.map(({ value }): unknown => value));
        };
        if (lateEnd === 'before') {
          await endLate();
          const rows = await db.select({ id: emailMessages.id }).from(emailMessages);
          expectSafe(rows.length === 0, 'without pg-boss the mail must not be stored');
        }
        const second = await bootSweepWorker(sourceOf('second'), store);
        const result = await awaitSensitiveDb('second sweep', second.sweep.sweepOnce());
        expectSafe(result.saved === 1 && result.error === null, 'the second worker must store it');
        if (lateEnd === 'after') {
          await endLate();
        }
        const next = await awaitSensitiveDb('next sweep', second.sweep.sweepOnce());
        expectSafe(next.seen === 0, 'the mailbox must not list the mail again');
        await second.moduleRef.close();

        expectSafe(
          settled.join() === 'second again DA_LUU stored=1',
          'the mailbox must be told once, after the mail is stored',
        );
        expectSafe(fetches === 2, 'each worker must have downloaded the mail');
        await expectOneMailWithJob('again', store);
      },
    );

    it('T02-08: [Hồi quy] AppModule starts without BossService and WorkerModule configures pool max=5', async () => {
      testApp = await createTestApp();

      let hasBoss = true;
      try {
        testApp.app.get(BossService, { strict: false });
      } catch {
        hasBoss = false;
      }
      expectSafe(!hasBoss, 'AppModule must not instantiate BossService');

      // #235: the API has a queue of its own, which only sends.
      const jobQueue = testApp.app.get<JobQueue>(JOB_QUEUE, { strict: false });
      expectSafe(
        jobQueue instanceof JobSenderService,
        'JOB_QUEUE of AppModule must be JobSenderService',
      );

      const workerEnv = loadEnv({
        NODE_ENV: 'test',
        DATABASE_URL: UNREACHABLE_URL,
        LOGIN_RATE_LIMIT_PER_MIN: '0',
      });
      const workerRef = await Test.createTestingModule({
        imports: [WorkerModule],
      })
        .overrideProvider(ENV)
        .useValue(workerEnv)
        .compile();

      try {
        const handle = workerRef.get<DbHandle>(DB_HANDLE);
        const pool = (handle.db as unknown as { $client: pg.Pool }).$client;
        expectSafe(pool.options.max === 5, 'DbModule.forWorker() must set pg pool max to 5');
      } finally {
        await workerRef.close();
      }
    });

    it('T01-09: two starts of the worker keep one schedule, and a job sent by hand runs purge', async () => {
      singleDb = await createSingleCloseMigratedDb();
      const base = singleDb.handle;
      // The database outlives each worker.
      const handle: DbHandle = {
        db: base.db,
        migrate: () => base.migrate(),
        pendingMigrations: () => base.pendingMigrations(),
        bossOptions: () => base.bossOptions(),
        bossSenderOptions: () => base.bossSenderOptions(),
        close: () => Promise.resolve(),
      };
      const purge = vi
        .spyOn(EmailRetentionService.prototype, 'purge')
        .mockResolvedValue({ deleted: 0, failed: 0, orphans: 0 });
      for (const start of ['first', 'second']) {
        const app = await bootstrapWorker({
          logger: new AppLogger('TestRetention', { write: () => undefined }),
          createContext: () =>
            Test.createTestingModule({ imports: [WorkerModule] })
              .overrideProvider(ENV)
              .useValue(loadEnv({ NODE_ENV: 'test', LOGIN_RATE_LIMIT_PER_MIN: '0' }))
              .overrideProvider(DB_HANDLE)
              .useValue(handle)
              .compile(),
        });
        try {
          const schedules = extractRows<{ name: string; cron: string; timezone: string }>(
            await handle.db.execute(sql`SELECT name, cron, timezone FROM pgboss.schedule`),
          );
          expectSafe(
            schedules.map((row) => [row.name, row.cron, row.timezone].join('|')).join() ===
              'email.retention|0 2 * * *|Asia/Ho_Chi_Minh',
            'each start must leave exactly one schedule',
          );
          if (start === 'second') {
            const boss = app!.get<{ instance: PgBoss }>(BossService).instance;
            await boss.send(QUEUES.EMAIL_RETENTION);
            await vi.waitFor(
              () => expectSafe(purge.mock.calls.length === 1, 'the job must run purge once'),
              { timeout: 10_000, interval: 50 },
            );
            const [now, signal] = purge.mock.calls[0]!;
            expectSafe(
              now instanceof Date && Math.abs(Date.now() - now.getTime()) < 60_000,
              'purge must use the current time',
            );
            expectSafe(signal instanceof AbortSignal, 'purge must know when to stop');
          }
        } finally {
          await app?.close();
        }
      }
    });

    describe('T08: email jobs', () => {
      type Handler = Parameters<BossService['work']>[1];
      const STEPS = [
        'start',
        'work:email.process',
        'work:email.process.dead',
        'workTick:email.retention',
        'scheduleDaily:email.retention:0 2 * * *',
      ];

      /** Lets every callback that is ready run, so that a missing `await` shows. */
      const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

      /** Each registration and each handler call stays open until the test completes it. */
      const bootWithEmailJobs = () => {
        const events: string[] = [];
        const handlers = new Map<string, Handler>();
        const pending = new Map<string, ReturnType<typeof createDeferred<void>>>();
        const open = (event: string) => {
          events.push(event);
          const deferred = createDeferred<void>();
          pending.set(event, deferred);
          return deferred.promise;
        };
        const complete = async (event: string) => {
          pending.get(event)?.resolve();
          await settle();
        };
        const handle = {
          pendingMigrations: () => Promise.resolve(0),
          bossOptions: () => ({ connectionString: UNREACHABLE_URL }),
        } as unknown as DbHandle;
        const boss = new BossService(handle);
        vi.spyOn(boss, 'start').mockImplementation(() => open('start'));
        vi.spyOn(boss, 'work').mockImplementation((queue, handler) => {
          handlers.set(queue, handler);
          return open(`work:${queue}`);
        });
        let tick: Parameters<BossService['workTick']>[1] | undefined;
        vi.spyOn(boss, 'workTick').mockImplementation((queue, handler) => {
          tick = handler;
          return open(`workTick:${queue}`);
        });
        vi.spyOn(boss, 'scheduleDaily').mockImplementation((queue, cron) =>
          open(`scheduleDaily:${queue}:${cron}`),
        );
        const purge = vi.fn<EmailRetentionService['purge']>(() =>
          open('purge').then(() => ({ deleted: 1, failed: 0, orphans: 0 })),
        );
        const retention = { purge };
        const startSweep = vi.fn(() => {
          events.push('sweep');
        });
        const emails = {
          process: (id: number) => open(`process:${id}`),
          markExhausted: (id: number) => open(`markExhausted:${id}`),
        };
        const app = {
          enableShutdownHooks: vi.fn(),
          get: (token: unknown) => {
            if (token === DB_HANDLE) return handle;
            if (token === BossService) return boss;
            if (token === EmailProcessService) return emails;
            if (token === EmailRetentionService) return retention;
            if (token === MailSweepService) return { start: startSweep };
            throw new Error('UNEXPECTED_TOKEN');
          },
          close: () => Promise.resolve(),
        } as unknown as INestApplicationContext;
        const booted = bootstrapWorker({
          logger: new AppLogger('TestWorkerJobs', { write: (line) => events.push(line) }),
          createContext: () => Promise.resolve(app),
        });
        return {
          boss,
          booted,
          complete,
          events,
          handlers,
          purge,
          startSweep,
          tick: (signal: AbortSignal) => tick!(signal),
        };
      };

      it('reports a start only after boss.start(), every registration and the schedule', async () => {
        const { booted, complete, events, startSweep } = bootWithEmailJobs();
        await settle();
        for (const [i, step] of STEPS.entries()) {
          expectSafe(
            events.join() === STEPS.slice(0, i + 1).join(),
            'each step must wait for the one before it',
          );
          await complete(step);
        }
        expectSafe((await booted) !== null, 'the worker must start');
        expectSafe(
          events.join() === [...STEPS, 'sweep', 'VPM worker started'].join(),
          'the sweep must start after the schedule, and the start log must come last',
        );
        expectSafe(startSweep.mock.calls.length === 1, 'the sweep must start once');
      });

      it('#275: the tick calls purge and stays open until purge is done', async () => {
        const { booted, complete, events, purge, tick } = bootWithEmailJobs();
        await settle();
        for (const step of STEPS) {
          await complete(step);
        }
        await booted;
        let done = false;
        const { signal } = new AbortController();
        const job = tick(signal).then(() => {
          done = true;
        });
        await settle();
        expectSafe(events.at(-1) === 'purge' && !done, 'the tick must wait for purge');
        expectSafe(
          purge.mock.calls.length === 1 && purge.mock.calls[0]![1] === signal,
          'purge must get the signal of the job',
        );
        await complete('purge');
        await job;
      });

      it('each queue calls its own method and the job stays open until that method is done', async () => {
        const { booted, complete, events, handlers } = bootWithEmailJobs();
        await settle();
        for (const step of STEPS) {
          await complete(step);
        }
        await booted;
        for (const [queue, id, call] of [
          [QUEUES.EMAIL_PROCESS, 11, 'process:11'],
          [QUEUES.EMAIL_PROCESS_DEAD, 12, 'markExhausted:12'],
        ] as const) {
          let done = false;
          const job = handlers.get(queue)!({ email_id: id }).then(() => {
            done = true;
          });
          await settle();
          expectSafe(events.at(-1) === call, 'the queue must call its own method with the job id');
          expectSafe(!done, 'the job must not complete before the method does');
          await complete(call);
          await job;
        }
      });

      it.each([
        ['first registration', STEPS.slice(0, 2)],
        ['second registration', STEPS.slice(0, 3)],
        ['registration of the tick', STEPS.slice(0, 4)],
        ['schedule', STEPS],
      ])('a shutdown during the %s ends the start quietly', async (_name, steps) => {
        const { boss, booted, complete, events, startSweep } = bootWithEmailJobs();
        await settle();
        for (const step of steps.slice(0, -1)) {
          await complete(step);
        }
        await boss.stop();
        await complete(steps.at(-1)!);
        // Before `booted`, which never settles when one more registration is open.
        expectSafe(
          events.join() === steps.join(),
          'nothing may be registered or logged after the shutdown',
        );
        expectSafe((await booted) === null, 'bootstrapWorker must return null');
        expectSafe(startSweep.mock.calls.length === 0, 'the sweep must not start');
      });
    });

    describe.skipIf(!HAS_POSTGRES)(
      'PostgreSQL worker startup/shutdown & idle connection count',
      () => {
        it('boots WorkerModule like worker.ts, verifies idle pg_stat_activity <= 8, and logs startup/shutdown', async () => {
          singleDb = await createSingleCloseMigratedDb();
          const targetUrl = singleDb.targetUrl!;
          const dbName = singleDb.dbName!;
          // Close the migration handle so only WorkerModule's pools are counted in pg_stat_activity.
          await singleDb.closeOnce();

          const logSpy = vi.spyOn(ConsoleLogger.prototype, 'log');

          const workerUrl = new URL(targetUrl);
          workerUrl.searchParams.set('application_name', 'worker-drizzle-test');
          const workerEnv = loadEnv({
            NODE_ENV: 'test',
            DATABASE_URL: workerUrl.toString(),
            LOGIN_RATE_LIMIT_PER_MIN: '0',
          });

          const logger = new AppLogger('WorkerPgMetric');
          let app: INestApplicationContext | null = null;
          const admin = new pg.Client({ connectionString: process.env['TEST_DATABASE_URL']! });
          await admin.connect();
          try {
            app = await bootstrapWorker({
              logger,
              createContext: async () => {
                const modRef = await Test.createTestingModule({
                  imports: [WorkerModule],
                })
                  .overrideProvider(ENV)
                  .useValue(workerEnv)
                  .compile();
                modRef.useLogger(logger);
                return modRef;
              },
            });

            expectSafe(
              app !== null,
              'bootstrapWorker must start cleanly on migrated PostgreSQL DB',
            );

            const IDLE_OBSERVE_MS = 3_000;
            await new Promise<void>((resolve) => {
              setTimeout(resolve, IDLE_OBSERVE_MS);
            });

            const res = await admin.query<{ application_name: string; count: number }>(
              `SELECT application_name, COUNT(*)::int AS count
           FROM pg_stat_activity
           WHERE datname = $1 AND pid <> pg_backend_pid()
           GROUP BY application_name
           ORDER BY application_name`,
              [dbName],
            );
            const total = res.rows.reduce((sum, row) => sum + row.count, 0);
            const pgBossCount =
              res.rows.find((row) => row.application_name === 'vpm-worker-jobs')?.count ?? 0;
            const summary = res.rows
              .map((row) => `${row.application_name || '(empty)'}=${row.count}`)
              .join(', ');
            process.stdout.write(
              `[worker-pg-metrics] idle pg_stat_activity total=${total} (${summary})\n`,
            );

            expectSafe(
              pgBossCount >= 1 && pgBossCount <= 3,
              'pg-boss idle connections (vpm-worker-jobs) must be between 1 and 3',
            );
            expectSafe(total <= 8, 'total worker PostgreSQL connections when idle must be <= 8');

            const runningApp = app!;
            app = null;
            await runningApp.close();

            const capturedLogs = logSpy.mock.calls.map((call) => call.map(String).join(' '));
            expectSafe(
              capturedLogs.some((line) => line.includes('VPM worker started')),
              'startup log must include VPM worker started',
            );
            expectSafe(
              capturedLogs.some((line) => line.includes('Stopping pg-boss')) &&
                capturedLogs.some((line) => line.includes('pg-boss stopped')),
              'shutdown logs must include Stopping pg-boss and pg-boss stopped',
            );
          } finally {
            if (app !== null) {
              await app.close();
            }
            await admin.end();
          }
        });
      },
    );
  },
);

class ControllableEmlStore extends MemoryEmlStore {
  failGet = false;
  readonly failingGetKeys = new Set<string>();

  override async get(key: string, opts?: { maxBytes?: number }): Promise<Buffer> {
    if (this.failGet || this.failingGetKeys.has(key)) {
      throw new Error(`cannot read ${key} of tms.alerts@example.com`);
    }
    return super.get(key, opts);
  }
}

describe(
  'Worker real pg-boss dead-letter email handling (T03-01, T03-02)',
  { timeout: 60_000 },
  () => {
    const SYSTEM_ACTOR: AuditActor = { userId: null, source: 'SYSTEM' };
    const POLL_TIMEOUT_MS = 10_000;
    const POLL_INTERVAL_MS = 50;
    const POLL_OPTS = { timeout: POLL_TIMEOUT_MS, interval: POLL_INTERVAL_MS } as const;
    let singleDb: SingleCloseTestDb | undefined;
    let workerApp: INestApplicationContext | null = null;

    afterEach(async () => {
      vi.restoreAllMocks();
      const appToClose = workerApp;
      const dbToCleanup = singleDb;
      workerApp = null;
      singleDb = undefined;
      try {
        if (appToClose !== null) {
          await appToClose.close();
        }
      } finally {
        await dbToCleanup?.cleanup();
      }
    }, 30_000);

    async function bootRealEmailWorker() {
      singleDb = await createSingleCloseMigratedDb();
      const base = singleDb.handle;
      const handle: DbHandle = {
        db: base.db,
        migrate: () => base.migrate(),
        pendingMigrations: () => base.pendingMigrations(),
        bossOptions: () => base.bossOptions(),
        bossSenderOptions: () => base.bossSenderOptions(),
        close: () => Promise.resolve(),
      };
      const store = new ControllableEmlStore();

      const app = await bootstrapWorker({
        logger: new AppLogger('TestWorkerT03', { write: () => undefined }),
        createContext: () =>
          Test.createTestingModule({ imports: [WorkerModule] })
            .overrideProvider(ENV)
            .useValue(loadEnv({ NODE_ENV: 'test', LOGIN_RATE_LIMIT_PER_MIN: '0' }))
            .overrideProvider(DB_HANDLE)
            .useValue(handle)
            .overrideProvider(EML_STORE)
            .useValue(store)
            .compile(),
      });
      expectSafe(app !== null, 'bootstrapWorker must start cleanly');
      workerApp = app;

      // boss.start() resets retry_limit to 5, so override it after bootstrapWorker() finishes.
      await handle.db.execute(
        sql`UPDATE pgboss.queue SET retry_limit = 0 WHERE name = ${QUEUES.EMAIL_PROCESS}`,
      );

      const customer = await insertTestCustomer(handle.db, { name: 'Worker T03 Bank' });
      const station = await insertTestStation(handle.db, { name: 'Worker T03 Station' });
      await handle.db.insert(equipment).values({
        serial_no: 'SN-WORKER-T03-01',
        terminal_no: TERMINAL,
        equipment_type: 'I60XL',
        customer_id: customer.id,
        station_id: station.id,
        equipment_status: 'IN_USE',
      });

      const templates = app!.get(EmailTemplateService);
      const createdTpl = await templates.create(SYSTEM_ACTOR, {
        customerId: customer.id,
        code: 'tms-t03',
        name: 'Worker T03 Template',
        definition: tmsTemplateDefinition([TMS_SENDER]),
      });
      await templates.setMode(SYSTEM_ACTOR, createdTpl.id, 'CHAY_THU');

      const ingest = app!.get(EmailIngestService);
      const pgBoss = app!.get<{ instance: PgBoss }>(BossService).instance;

      const readMailRow = async (emailId: number) => {
        const [row] = await handle.db
          .select({
            id: emailMessages.id,
            state: emailMessages.state,
            reason: emailMessages.reason,
            eml_path: emailMessages.eml_path,
            processed_at_text: sql<string | null>`${emailMessages.processed_at}::text`,
          })
          .from(emailMessages)
          .where(eq(emailMessages.id, emailId))
          .limit(1);
        return row;
      };

      const readMailJobStates = async (emailId: number) => {
        const res = await handle.db.execute(
          sql`SELECT COUNT(*) FILTER (WHERE name = ${QUEUES.EMAIL_PROCESS} AND state = 'failed')::int AS primary_failed,
                     COUNT(*) FILTER (WHERE name = ${QUEUES.EMAIL_PROCESS} AND state = 'completed')::int AS primary_completed,
                     COUNT(*) FILTER (WHERE name = ${QUEUES.EMAIL_PROCESS_DEAD} AND state = 'completed')::int AS dead_completed
              FROM pgboss.job
              WHERE data->>'email_id' = ${String(emailId)}`,
        );
        const row = extractRows<{
          primary_failed?: unknown;
          primary_completed?: unknown;
          dead_completed?: unknown;
        }>(res)[0];
        return {
          primaryFailed: Number(row?.primary_failed ?? -1),
          primaryCompleted: Number(row?.primary_completed ?? -1),
          deadCompleted: Number(row?.dead_completed ?? -1),
        };
      };

      const readDeadQueueWaiting = async () => {
        const res = await handle.db.execute(
          sql`SELECT COUNT(*) FILTER (WHERE state IN ('created', 'retry', 'active'))::int AS waiting
              FROM pgboss.job
              WHERE name = ${QUEUES.EMAIL_PROCESS_DEAD}`,
        );
        const row = extractRows<{ waiting?: unknown }>(res)[0];
        return Number(row?.waiting ?? -1);
      };

      return {
        db: handle.db,
        store,
        ingest,
        pgBoss,
        readMailRow,
        readMailJobStates,
        readDeadQueueWaiting,
      };
    }

    it('T03-01: exhausted mail moves via dead-letter to HANG_DOI_TAY/LOI_HE_THONG while another mail still processes', async () => {
      const { store, ingest, readMailRow, readMailJobStates, readDeadQueueWaiting } =
        await bootRealEmailWorker();

      store.failGet = true;
      const failIngest = await awaitSensitiveDb(
        'ingest failing mail',
        ingest.ingest(tmsMailOf('t03-01-fail', { inc: '000000000101' })),
      );
      expectSafe(failIngest.outcome === 'DA_LUU', 'failing mail must be ingested');
      const failId = failIngest.emailId;

      await vi.waitFor(async () => {
        const row = await readMailRow(failId);
        const jobs = await readMailJobStates(failId);
        const deadWaiting = await readDeadQueueWaiting();
        expectSafe(
          row?.state === 'HANG_DOI_TAY' &&
            row.reason === 'LOI_HE_THONG' &&
            row.processed_at_text !== null &&
            jobs.primaryFailed === 1 &&
            jobs.primaryCompleted === 0 &&
            jobs.deadCompleted === 1 &&
            deadWaiting === 0,
          'exhausted mail must have failed email.process, completed dead-letter job, HANG_DOI_TAY/LOI_HE_THONG with processed_at set, and no waiting dead-letter jobs',
        );
      }, POLL_OPTS);

      const exhaustedRow = await readMailRow(failId);
      expectSafe(
        exhaustedRow?.eml_path !== null && exhaustedRow?.eml_path !== undefined,
        'exhausted mail must keep its eml_path',
      );
      store.failingGetKeys.add(exhaustedRow!.eml_path!);
      store.failGet = false;

      const okIngest = await awaitSensitiveDb(
        'ingest healthy mail',
        ingest.ingest(tmsMailOf('t03-01-ok', { inc: '000000000102' })),
      );
      expectSafe(okIngest.outcome === 'DA_LUU', 'second mail must be ingested');
      const okId = okIngest.emailId;

      await vi.waitFor(async () => {
        const row = await readMailRow(okId);
        expectSafe(
          row?.state === 'DA_PHAN_TICH' && row.reason === null && row.processed_at_text !== null,
          'second mail must still be processed to DA_PHAN_TICH after dead-letter handling',
        );
      }, POLL_OPTS);

      const finalDeadWaiting = await readDeadQueueWaiting();
      expectSafe(finalDeadWaiting === 0, 'dead-letter queue must have no waiting jobs');
    });

    it('T03-02: late dead-letter for DA_PHAN_TICH and duplicate dead-letter for HANG_DOI_TAY leave state, reason, and processed_at unchanged', async () => {
      const { db, store, ingest, pgBoss, readMailRow, readMailJobStates, readDeadQueueWaiting } =
        await bootRealEmailWorker();

      // 1) Mail already DA_PHAN_TICH receives a late dead-letter job
      const parsedIngest = await awaitSensitiveDb(
        'ingest parsed mail',
        ingest.ingest(tmsMailOf('t03-02-parsed', { inc: '000000000201' })),
      );
      expectSafe(parsedIngest.outcome === 'DA_LUU', 'parsed mail must be ingested');
      const parsedId = parsedIngest.emailId;

      await vi.waitFor(async () => {
        const row = await readMailRow(parsedId);
        expectSafe(
          row?.state === 'DA_PHAN_TICH' && row.reason === null && row.processed_at_text !== null,
          'first mail must finish as DA_PHAN_TICH',
        );
      }, POLL_OPTS);

      await db.execute(
        sql`UPDATE email_message
            SET processed_at = processed_at - INTERVAL '1 hour'
            WHERE id = ${parsedId}`,
      );
      const parsedBefore = await readMailRow(parsedId);
      expectSafe(
        parsedBefore?.processed_at_text !== null && parsedBefore?.processed_at_text !== undefined,
        'parsed mail must have backdated processed_at',
      );

      const lateDeadJobId = await pgBoss.send(QUEUES.EMAIL_PROCESS_DEAD, { email_id: parsedId });
      expectSafe(lateDeadJobId !== null, 'late dead-letter job must be enqueued');

      await vi.waitFor(async () => {
        const res = await db.execute(sql`SELECT state FROM pgboss.job WHERE id = ${lateDeadJobId}`);
        const state = extractRows<{ state?: unknown }>(res)[0]?.state;
        expectSafe(state === 'completed', 'late dead-letter job must complete');
      }, POLL_OPTS);

      const parsedAfter = await readMailRow(parsedId);
      expectSafe(
        parsedAfter?.state === 'DA_PHAN_TICH' &&
          parsedAfter.reason === null &&
          parsedAfter.processed_at_text === parsedBefore!.processed_at_text,
        'late dead-letter job must not alter state, reason, or processed_at of DA_PHAN_TICH mail',
      );

      // 2) Mail already HANG_DOI_TAY receives a second dead-letter job after backdating processed_at by 1 hour
      store.failGet = true;
      const exhaustedIngest = await awaitSensitiveDb(
        'ingest exhausted mail',
        ingest.ingest(tmsMailOf('t03-02-exhausted', { inc: '000000000202' })),
      );
      expectSafe(exhaustedIngest.outcome === 'DA_LUU', 'exhausted mail must be ingested');
      const exhaustedId = exhaustedIngest.emailId;

      await vi.waitFor(async () => {
        const row = await readMailRow(exhaustedId);
        const jobs = await readMailJobStates(exhaustedId);
        const deadWaiting = await readDeadQueueWaiting();
        expectSafe(
          row?.state === 'HANG_DOI_TAY' &&
            row.reason === 'LOI_HE_THONG' &&
            row.processed_at_text !== null &&
            jobs.primaryFailed === 1 &&
            jobs.primaryCompleted === 0 &&
            jobs.deadCompleted === 1 &&
            deadWaiting === 0,
          'second mail must fail email.process and reach HANG_DOI_TAY/LOI_HE_THONG via its dead-letter job',
        );
      }, POLL_OPTS);

      await db.execute(
        sql`UPDATE email_message
            SET processed_at = processed_at - INTERVAL '1 hour'
            WHERE id = ${exhaustedId}`,
      );
      const exhaustedBefore = await readMailRow(exhaustedId);
      expectSafe(
        exhaustedBefore?.processed_at_text !== null &&
          exhaustedBefore?.processed_at_text !== undefined,
        'HANG_DOI_TAY mail must have backdated processed_at',
      );

      const dupDeadJobId = await pgBoss.send(QUEUES.EMAIL_PROCESS_DEAD, {
        email_id: exhaustedId,
      });
      expectSafe(dupDeadJobId !== null, 'second dead-letter job must be enqueued');

      await vi.waitFor(async () => {
        const res = await db.execute(sql`SELECT state FROM pgboss.job WHERE id = ${dupDeadJobId}`);
        const state = extractRows<{ state?: unknown }>(res)[0]?.state;
        expectSafe(state === 'completed', 'second dead-letter job must complete');
      }, POLL_OPTS);

      const exhaustedAfter = await readMailRow(exhaustedId);
      expectSafe(
        exhaustedAfter?.state === 'HANG_DOI_TAY' &&
          exhaustedAfter.reason === 'LOI_HE_THONG' &&
          exhaustedAfter.processed_at_text === exhaustedBefore!.processed_at_text,
        'second dead-letter job must not alter state, reason, or processed_at of HANG_DOI_TAY mail',
      );
    });
  },
);
