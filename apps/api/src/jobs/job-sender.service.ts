import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { PgBoss } from 'pg-boss';
import { ApiError } from '../common/errors.js';
import { AppLogger } from '../common/mask-pii.js';
import { sqlStateOf, type Db, type DbHandle } from '../db/client.js';
import { DB_HANDLE } from '../db/db.module.js';
import { hasWaitingEmailJob, sendEmailJob } from './email-job.js';
import { QUEUES, type JobQueue } from './job-queue.js';

const STOP_TIMEOUT_MS = 5_000;
/** No job has this id. */
const NO_JOB_ID = '00000000-0000-0000-0000-000000000000';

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
  /** The start itself, which may still run after a shutdown has rejected `startup`. */
  private startupWork: Promise<void> | null = null;
  private readonly stopController = new AbortController();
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
      this.startupWork = this.start();
      const startup = this.rejectOnStop(this.startupWork);
      this.startup = startup;
      // `start` has already stopped the failed instance here, so a retry never leaves one open.
      startup.catch(() => {
        this.startup = null;
      });
    }
    return this.startup;
  }

  async enqueueEmail(tx: Db, emailId: number): Promise<void> {
    const jobId = await this.useBoss((boss) => sendEmailJob(boss, tx, emailId));
    // pg-boss reports an insert that wrote nothing only by this null.
    if (jobId === null) {
      this.logger.warn('Job not sent (code=JOB_NOT_CREATED)');
      throw queueUnavailable();
    }
  }

  async enqueueEmailOnce(tx: Db, emailId: number): Promise<void> {
    if (!(await this.useBoss((boss) => hasWaitingEmailJob(boss, tx, emailId)))) {
      await this.enqueueEmail(tx, emailId);
    }
  }

  private async useBoss<T>(run: (boss: PgBoss) => Promise<T>): Promise<T> {
    if (!this.isReady || this.boss === null) {
      throw queueUnavailable();
    }
    try {
      return await run(this.boss);
    } catch (err) {
      this.logger.warn(`Job not sent (code=${loggableCode(err)})`);
      throw queueUnavailable();
    }
  }

  /** Runs before `DbModule` closes the database. */
  async onModuleDestroy(): Promise<void> {
    this.isClosed = true;
    this.isReady = false;
    this.stopController.abort();
    if (this.boss === null) {
      return;
    }
    // `stop` waits for a start that is still running, and a database that hangs can hold that start.
    const stopped = Promise.allSettled([this.boss.stop({ graceful: false }), this.startupWork]);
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
      if (this.isClosed) {
        throw new Error('JOB_SENDER_CLOSED');
      }
      // Unless the queue is cached, `send` looks it up on pg-boss's own connection, which on PGlite
      // waits forever inside a transaction. pg-boss hides a failure to fill the cache when it starts,
      // so this reads through the cache; it throws while the worker has not created the queue.
      await boss.findJobs(QUEUES.EMAIL_PROCESS, { id: NO_JOB_ID, limit: 1 });
      if (this.isClosed) {
        throw new Error('JOB_SENDER_CLOSED');
      }
      this.isReady = true;
    } catch (err) {
      this.logger.warn(`Job sender not started (code=${loggableCode(err)})`);
      await boss?.stop({ graceful: false }).catch(() => undefined);
      this.boss = null;
      throw queueUnavailable();
    }
  }

  /** While the API shuts down, no caller waits for a database call that hangs. */
  private async rejectOnStop(work: Promise<void>): Promise<void> {
    const signal = this.stopController.signal;
    let onAbort: () => void = () => undefined;
    const stopRequested = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(queueUnavailable());
      signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      await Promise.race([work, stopRequested]);
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }
}
