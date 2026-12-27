import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { PgBoss, fromDrizzle, type DrizzleTransactionLike } from 'pg-boss';
import { ApiError } from '../common/errors.js';
import { AppLogger } from '../common/mask-pii.js';
import { sqlStateOf, type Db, type DbHandle } from '../db/client.js';
import { DB_HANDLE } from '../db/db.module.js';
import { QUEUES, type JobQueue } from './job-queue.js';

const STOP_TIMEOUT_MS = 5_000;

function queueUnavailable(): ApiError {
  return new ApiError(503, 'JOB_QUEUE_UNAVAILABLE', 'Background jobs are not available');
}

/** Drizzle keeps the PostgreSQL error in `cause`. */
function loggableCode(err: unknown): string {
  return sqlStateOf(err instanceof Error && err.cause !== undefined ? err.cause : err);
}

/**
 * Sends jobs from the API process and never runs one. It does not start with the API: pg-boss cannot
 * start before the worker has created its schema, and the API must run without it.
 */
@Injectable()
export class JobSenderService implements JobQueue, OnModuleDestroy {
  private readonly logger = new AppLogger('JobSenderService');
  /** Set before the start is awaited, so that a shutdown also stops an instance that is starting. */
  private boss: PgBoss | null = null;
  private startup: Promise<void> | null = null;
  private isReady = false;
  private isClosed = false;

  constructor(@Inject(DB_HANDLE) private readonly dbHandle: DbHandle) {}

  /**
   * Can be called again at any time; a call after a failure tries again. Never call it inside a
   * transaction: PGlite has one connection, so the start would wait for that transaction forever.
   */
  ensureStarted(): Promise<void> {
    if (this.isClosed) {
      return Promise.reject(queueUnavailable());
    }
    if (this.startup === null) {
      const startup = this.start();
      this.startup = startup;
      // `start` has already stopped the failed instance here, so a retry never leaves one open.
      startup.catch(() => {
        this.startup = null;
      });
    }
    return this.startup;
  }

  async enqueueEmail(tx: Db, emailId: number): Promise<void> {
    if (!this.isReady || this.boss === null) {
      throw queueUnavailable();
    }
    try {
      await this.boss.send(
        QUEUES.EMAIL_PROCESS,
        { email_id: emailId },
        { db: fromDrizzle(tx as unknown as DrizzleTransactionLike, sql) },
      );
    } catch (err) {
      this.logger.warn(`Job not sent (code=${loggableCode(err)})`);
      throw queueUnavailable();
    }
  }

  /** Runs before `DbModule` closes the database. */
  async onModuleDestroy(): Promise<void> {
    this.isClosed = true;
    this.isReady = false;
    if (this.boss === null) {
      return;
    }
    // `stop` waits for a start that is still running, and a database that hangs can hold that start.
    const stopped = Promise.allSettled([this.boss.stop({ graceful: false }), this.startup]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), STOP_TIMEOUT_MS);
    });
    const outcome = await Promise.race([stopped, timedOut]);
    clearTimeout(timer);
    if (outcome === 'timeout') {
      this.logger.warn('Job sender not stopped in time (code=JOB_SENDER_STOP_TIMEOUT)');
    } else if (outcome[0].status === 'rejected') {
      this.logger.warn(`Job sender not stopped (code=${loggableCode(outcome[0].reason)})`);
    }
  }

  private async start(): Promise<void> {
    let boss: PgBoss | null = null;
    try {
      boss = new PgBoss(this.dbHandle.bossSenderOptions());
      // Without a listener, a connection lost in the background would end the API process.
      boss.on('error', (err) => {
        this.logger.warn(`pg-boss error (code=${loggableCode(err)})`);
      });
      this.boss = boss;
      await boss.start();
      // The worker creates the schema first and the queue after it.
      if ((await boss.getQueue(QUEUES.EMAIL_PROCESS)) === null || this.isClosed) {
        throw new Error('JOB_SENDER_NOT_READY');
      }
      this.isReady = true;
    } catch (err) {
      this.logger.warn(`Job sender not started (code=${loggableCode(err)})`);
      await boss?.stop({ graceful: false }).catch(() => undefined);
      this.boss = null;
      throw queueUnavailable();
    }
  }
}
