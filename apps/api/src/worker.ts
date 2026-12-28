import 'reflect-metadata';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppLogger, sanitizeForLog } from './common/mask-pii.js';
import type { DbHandle } from './db/client.js';
import { DB_HANDLE } from './db/db.module.js';
import { BossService } from './jobs/boss.service.js';
import { QUEUES } from './jobs/job-queue.js';
import { EmailProcessService } from './modules/m5-tickets/email/email-process.service.js';
import {
  EMAIL_RETENTION_CRON,
  EmailRetentionService,
} from './modules/m5-tickets/email/email-retention.service.js';
import { MailSweepService } from './modules/m5-tickets/email/mail-sweep.service.js';
import { WorkerModule } from './worker.module.js';

const DEFAULT_MIGRATION_TIMEOUT_MS = 60_000;
const DEFAULT_MIGRATION_INTERVAL_MS = 2_000;
const ERROR_CLOSE_TIMEOUT_MS = 5_000;
const SHUTDOWN_HARD_LIMIT_MS = 40_000;

type RaceResult<T> =
  | { kind: 'value'; value: T }
  | { kind: 'error'; error: unknown }
  | { kind: 'timeout' }
  | { kind: 'aborted' };

async function waitForMigrationsInternal(
  h: Pick<DbHandle, 'pendingMigrations'>,
  opts?: { timeoutMs?: number; intervalMs?: number },
  signal?: AbortSignal,
): Promise<boolean> {
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_MIGRATION_TIMEOUT_MS;
  const intervalMs = opts?.intervalMs ?? DEFAULT_MIGRATION_INTERVAL_MS;
  const deadline = Date.now() + timeoutMs;

  if (signal?.aborted) {
    return false;
  }

  let timedOut = false;
  const waiters = new Set<(outcome: 'timeout' | 'aborted') => void>();

  const notify = (outcome: 'timeout' | 'aborted'): void => {
    for (const cb of [...waiters]) {
      waiters.delete(cb);
      cb(outcome);
    }
  };

  const onAbort = (): void => {
    notify('aborted');
  };

  signal?.addEventListener('abort', onAbort, { once: true });
  const deadlineTimer = setTimeout(
    () => {
      timedOut = true;
      notify('timeout');
    },
    Math.max(0, timeoutMs),
  );

  const racePending = <T>(fn: () => Promise<T>): Promise<RaceResult<T>> => {
    if (signal?.aborted) {
      return Promise.resolve({ kind: 'aborted' });
    }
    if (timedOut || Date.now() > deadline) {
      return Promise.resolve({ kind: 'timeout' });
    }
    const query = Promise.resolve().then(fn);
    // Prevent losing query rejections from becoming unhandled rejections after timeout/abort.
    query.catch(() => undefined);

    return new Promise<RaceResult<T>>((resolve) => {
      let settled = false;
      const finish = (result: RaceResult<T>): void => {
        if (settled) {
          return;
        }
        settled = true;
        waiters.delete(onStop);
        resolve(result);
      };
      const onStop = (outcome: 'timeout' | 'aborted'): void => {
        finish({ kind: outcome });
      };
      waiters.add(onStop);
      query.then(
        (value) => finish({ kind: 'value', value }),
        (error: unknown) => finish({ kind: 'error', error }),
      );
    });
  };

  const sleep = (ms: number): Promise<'ok' | 'timeout' | 'aborted'> => {
    if (signal?.aborted) {
      return Promise.resolve('aborted');
    }
    if (timedOut || Date.now() >= deadline) {
      return Promise.resolve('timeout');
    }
    return new Promise<'ok' | 'timeout' | 'aborted'>((resolve) => {
      let settled = false;
      const finish = (outcome: 'ok' | 'timeout' | 'aborted'): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        waiters.delete(onStop);
        resolve(outcome);
      };
      const onStop = (outcome: 'timeout' | 'aborted'): void => {
        finish(outcome);
      };
      waiters.add(onStop);
      const timer = setTimeout(() => finish('ok'), Math.max(0, ms));
    });
  };

  try {
    while (true) {
      const outcome = await racePending(() => h.pendingMigrations());
      if (outcome.kind === 'aborted' || signal?.aborted) {
        return false;
      }
      // Checked before the query error: an error arriving after the deadline is still a timeout.
      if (outcome.kind === 'timeout' || timedOut || Date.now() > deadline) {
        throw new Error('MIGRATIONS_PENDING_TIMEOUT');
      }
      if (outcome.kind === 'error') {
        throw outcome.error;
      }
      if (outcome.value === 0) {
        return true;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error('MIGRATIONS_PENDING_TIMEOUT');
      }
      const slept = await sleep(Math.min(intervalMs, remaining));
      if (slept === 'aborted') {
        return false;
      }
      if (slept === 'timeout' || timedOut || Date.now() >= deadline) {
        throw new Error('MIGRATIONS_PENDING_TIMEOUT');
      }
    }
  } finally {
    clearTimeout(deadlineTimer);
    signal?.removeEventListener('abort', onAbort);
    waiters.clear();
  }
}

export async function waitForMigrations(
  h: Pick<DbHandle, 'pendingMigrations'>,
  opts?: { timeoutMs?: number; intervalMs?: number },
): Promise<void> {
  await waitForMigrationsInternal(h, opts);
}

async function closeAppWithTimeout(
  app: Pick<INestApplicationContext, 'close'>,
  timeoutMs: number,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const closePromise = app.close().catch(() => undefined);
  const timeoutPromise = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
    timer.unref?.();
  });
  try {
    await Promise.race([closePromise, timeoutPromise]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/**
 * Last resort when shutdown hangs, e.g. pool.end() waiting on a query that never returns.
 * The timer is unref-ed so it never keeps the process alive, and cleared once app.close() succeeds.
 */
function armShutdownHardLimit(
  app: INestApplicationContext,
  stopSignal: AbortSignal,
  logger: AppLogger,
  limitMs: number,
  exitProcess: (code: number) => void,
): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  stopSignal.addEventListener(
    'abort',
    () => {
      timer = setTimeout(() => {
        logger.error('Worker shutdown exceeded limit (code=WORKER_SHUTDOWN_HARD_LIMIT)');
        exitProcess(1);
      }, limitMs);
      timer.unref();
    },
    { once: true },
  );

  const closeApp = app.close.bind(app);
  app.close = async (): Promise<void> => {
    await closeApp();
    clearTimeout(timer);
  };
}

export interface BootstrapWorkerOptions {
  logger?: AppLogger;
  createContext?: () => Promise<INestApplicationContext>;
  migrationOpts?: { timeoutMs?: number; intervalMs?: number };
  errorCloseTimeoutMs?: number;
  shutdownHardLimitMs?: number;
  exitProcess?: (code: number) => void;
}

export async function bootstrapWorker(
  opts?: BootstrapWorkerOptions,
): Promise<INestApplicationContext | null> {
  const logger = opts?.logger ?? new AppLogger('WorkerBootstrap');
  const app = opts?.createContext
    ? await opts.createContext()
    : await NestFactory.createApplicationContext(WorkerModule, { logger });
  app.enableShutdownHooks();

  const boss = app.get(BossService);
  armShutdownHardLimit(
    app,
    boss.stopSignal,
    logger,
    opts?.shutdownHardLimitMs ?? SHUTDOWN_HARD_LIMIT_MS,
    opts?.exitProcess ?? ((code) => process.exit(code)),
  );
  try {
    const dbHandle = app.get<DbHandle>(DB_HANDLE);
    const completed = await waitForMigrationsInternal(
      dbHandle,
      opts?.migrationOpts,
      boss.stopSignal,
    );
    if (!completed || boss.stopSignal.aborted) {
      return null;
    }

    await boss.start();
    if (boss.stopSignal.aborted) {
      return null;
    }

    const emails = app.get(EmailProcessService);
    await boss.work(QUEUES.EMAIL_PROCESS, async ({ email_id }) => {
      await emails.process(email_id);
    });
    if (boss.stopSignal.aborted) {
      return null;
    }
    await boss.work(QUEUES.EMAIL_PROCESS_DEAD, ({ email_id }) => emails.markExhausted(email_id));
    if (boss.stopSignal.aborted) {
      return null;
    }

    const retention = app.get(EmailRetentionService);
    await boss.workTick(QUEUES.EMAIL_RETENTION, async (signal) => {
      await retention.purge(new Date(), signal);
    });
    if (boss.stopSignal.aborted) {
      return null;
    }
    await boss.scheduleDaily(QUEUES.EMAIL_RETENTION, EMAIL_RETENTION_CRON);
    if (boss.stopSignal.aborted) {
      return null;
    }

    // After the queues, because the sweep sends jobs. It does nothing when it was stopped before.
    app.get(MailSweepService).start();
    logger.log('VPM worker started');
    return app;
  } catch (err) {
    if (boss.stopSignal.aborted) {
      return null;
    }
    await closeAppWithTimeout(app, opts?.errorCloseTimeoutMs ?? ERROR_CLOSE_TIMEOUT_MS);
    throw err;
  }
}

const invokedPath = process.argv[1];
if (
  invokedPath !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(invokedPath)).href
) {
  const logger = new AppLogger('WorkerBootstrap');
  bootstrapWorker({ logger }).catch((err: unknown) => {
    logger.error(sanitizeForLog(err));
    process.exit(1);
  });
}
