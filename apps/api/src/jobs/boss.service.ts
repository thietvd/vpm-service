import { Inject, Injectable, type BeforeApplicationShutdown } from '@nestjs/common';
import { PgBoss } from 'pg-boss';
import { AppLogger } from '../common/mask-pii.js';
import { sqlStateOf, type Db, type DbHandle } from '../db/client.js';
import { DB_HANDLE } from '../db/db.module.js';
import { hasWaitingEmailJob, sendEmailJob } from './email-job.js';
import { QUEUES, type JobQueue, type QueueName } from './job-queue.js';

export const EMAIL_PROCESS_QUEUE_OPTIONS = {
  retryLimit: 5,
  retryDelay: 30,
  retryBackoff: true,
  expireInSeconds: 300,
  deadLetter: QUEUES.EMAIL_PROCESS_DEAD,
} as const;

/** Without a dead-letter queue: the next day starts over anyway. */
const EMAIL_RETENTION_QUEUE_OPTIONS = {
  retryLimit: 2,
  retryDelay: 300,
  expireInSeconds: 3_600,
} as const;

const SCHEDULE_TIME_ZONE = 'Asia/Ho_Chi_Minh';

const STOP_TIMEOUT_MS = 30_000;
const STARTUP_STOP_TIMEOUT_MS = 5_000;
const SAFE_JOB_ERROR_CODE_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
/** The only codes that a tick may store. */
const TICK_ERROR_CODES: ReadonlySet<string> = new Set(['EMAIL_RETENTION_INCOMPLETE']);

type BossState = 'idle' | 'starting' | 'running' | 'stopping' | 'stopped';

function extractEmailId(data: unknown): number | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return null;
  }
  const emailId = (data as Record<string, unknown>)['email_id'];
  if (typeof emailId !== 'number' || !Number.isSafeInteger(emailId) || emailId <= 0) {
    return null;
  }
  return emailId;
}

/** pg-boss stores the error of a job, so only a text that `isCode` accepts is kept, and no cause. */
function toSafeJobError(err: unknown, isCode: (message: string) => boolean): Error {
  return new Error(err instanceof Error && isCode(err.message) ? err.message : 'JOB_FAILED');
}

async function runJob(
  handler: () => Promise<void>,
  isCode: (message: string) => boolean,
): Promise<void> {
  try {
    await handler();
  } catch (err) {
    throw toSafeJobError(err, isCode);
  }
}

@Injectable()
export class BossService implements JobQueue, BeforeApplicationShutdown {
  private readonly logger = new AppLogger('BossService');
  private readonly stopController = new AbortController();
  private state: BossState = 'idle';
  private instance: PgBoss | null = null;
  private startPromise: Promise<void> | null = null;
  /** The startup work itself; may still be pending after startPromise rejects with BOSS_STOPPING. */
  private startupWork: Promise<void> | null = null;
  private stopPromise: Promise<void> | null = null;
  private shutdownRequested = false;

  constructor(@Inject(DB_HANDLE) private readonly dbHandle: DbHandle) {}

  get stopSignal(): AbortSignal {
    return this.stopController.signal;
  }

  start(): Promise<void> {
    if (this.shutdownRequested || this.state === 'stopping' || this.state === 'stopped') {
      return Promise.reject(new Error('BOSS_STOPPING'));
    }
    if (this.state === 'running') {
      return Promise.resolve();
    }
    if (this.startPromise !== null) {
      return this.startPromise;
    }

    const boss = new PgBoss(this.dbHandle.bossOptions());
    boss.on('error', (err) => {
      this.logger.warn(`pg-boss error (code=${sqlStateOf(err)})`);
    });

    // Store instance and promises before any await so concurrent stop() reaches the same instance.
    this.instance = boss;
    this.state = 'starting';

    const run = (async () => {
      try {
        await boss.start();
        if (this.shutdownRequested) {
          throw new Error('BOSS_STOPPING');
        }
        await boss.createQueue(QUEUES.EMAIL_PROCESS_DEAD);
        if (this.shutdownRequested) {
          throw new Error('BOSS_STOPPING');
        }
        await boss.createQueue(QUEUES.EMAIL_PROCESS, EMAIL_PROCESS_QUEUE_OPTIONS);
        if (this.shutdownRequested) {
          throw new Error('BOSS_STOPPING');
        }
        await boss.updateQueue(QUEUES.EMAIL_PROCESS, EMAIL_PROCESS_QUEUE_OPTIONS);
        if (this.shutdownRequested) {
          throw new Error('BOSS_STOPPING');
        }
        await boss.createQueue(QUEUES.EMAIL_RETENTION, EMAIL_RETENTION_QUEUE_OPTIONS);
        if (this.shutdownRequested) {
          throw new Error('BOSS_STOPPING');
        }
        // An option that is left out keeps the value that the queue already has.
        await boss.updateQueue(QUEUES.EMAIL_RETENTION, {
          ...EMAIL_RETENTION_QUEUE_OPTIONS,
          retryBackoff: false,
          deadLetter: null,
        });
        if (this.shutdownRequested) {
          throw new Error('BOSS_STOPPING');
        }
        this.state = 'running';
      } catch (err) {
        if (this.shutdownRequested) {
          throw err;
        }
        try {
          await boss.stop({ graceful: false }).catch(() => undefined);
        } finally {
          this.instance = null;
          if (!this.shutdownRequested) {
            this.state = 'idle';
          }
        }
        throw err;
      } finally {
        this.startPromise = null;
        this.startupWork = null;
      }
    })();

    this.startupWork = run;
    this.startPromise = this.rejectOnStop(run);
    return this.startPromise;
  }

  stop(): Promise<void> {
    if (this.stopPromise !== null) {
      return this.stopPromise;
    }
    this.shutdownRequested = true;
    this.stopController.abort();

    if (this.state === 'idle' || this.state === 'stopped') {
      this.state = 'stopped';
      this.stopPromise = Promise.resolve();
      return this.stopPromise;
    }

    this.state = 'stopping';
    const boss = this.instance;
    const startupWork = this.startupWork;

    this.stopPromise = (async () => {
      try {
        if (boss !== null && startupWork !== null) {
          await this.stopDuringStartup(boss, startupWork);
        } else if (boss !== null) {
          await boss.stop({ graceful: true, timeout: STOP_TIMEOUT_MS });
        }
      } finally {
        this.instance = null;
        this.state = 'stopped';
      }
    })();

    return this.stopPromise;
  }

  async beforeApplicationShutdown(signal?: string): Promise<void> {
    const shouldLog =
      this.state === 'starting' || this.state === 'running' || this.state === 'stopping';
    if (shouldLog) {
      this.logger.log(signal ? `Stopping pg-boss (signal=${signal})` : 'Stopping pg-boss');
    }
    await this.stop();
    if (shouldLog) {
      this.logger.log('pg-boss stopped');
    }
  }

  async enqueueEmail(tx: Db, emailId: number): Promise<void> {
    const boss = this.requireRunningBoss();
    const jobId = await sendEmailJob(boss, tx, emailId);
    // pg-boss reports an insert that wrote nothing only by this null. Without a job, the mail would
    // be stored and never processed.
    if (jobId === null) {
      this.logger.warn('Job not sent (code=JOB_NOT_CREATED)');
      throw new Error('JOB_NOT_CREATED');
    }
  }

  async enqueueEmailOnce(tx: Db, emailId: number): Promise<void> {
    if (!(await hasWaitingEmailJob(this.requireRunningBoss(), tx, emailId))) {
      await this.enqueueEmail(tx, emailId);
    }
  }

  async work(
    // A tick has no `email_id`, so every job of `email.retention` would fail here.
    queue: Exclude<QueueName, typeof QUEUES.EMAIL_RETENTION>,
    handler: (data: { email_id: number }) => Promise<void>,
  ): Promise<void> {
    const boss = this.requireRunningBoss();
    await boss.work(queue, { batchSize: 1 }, async (jobs) => {
      for (const job of jobs) {
        const emailId = extractEmailId(job.data);
        if (emailId === null) {
          throw new Error('JOB_DATA_INVALID');
        }
        await runJob(
          () => handler({ email_id: emailId }),
          (message) => SAFE_JOB_ERROR_CODE_RE.test(message),
        );
      }
    });
  }

  /**
   * For jobs without data, which `scheduleDaily` sends. The signal tells the handler to stop: pg-boss
   * has given up on the job, or this service is stopping. pg-boss alone would only abort its signal
   * once the time that `stop` waits is over.
   */
  async workTick(
    queue: typeof QUEUES.EMAIL_RETENTION,
    handler: (signal: AbortSignal) => Promise<void>,
  ): Promise<void> {
    await this.requireRunningBoss().work(queue, { batchSize: 1 }, async (jobs) => {
      for (const job of jobs) {
        const signal = AbortSignal.any([job.signal, this.stopSignal]);
        await runJob(
          () => handler(signal),
          (message) => TICK_ERROR_CODES.has(message),
        );
      }
    });
  }

  /** Replaces the schedule of the queue, so calling it at every start keeps exactly one. */
  async scheduleDaily(queue: typeof QUEUES.EMAIL_RETENTION, cron: string): Promise<void> {
    await this.requireRunningBoss().schedule(queue, cron, null, { tz: SCHEDULE_TIME_ZONE });
  }

  /** start() must settle as soon as stop() is requested, even when a database call never returns. */
  private async rejectOnStop(work: Promise<void>): Promise<void> {
    const signal = this.stopController.signal;
    let onAbort: () => void = () => undefined;
    const stopRequested = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(new Error('BOSS_STOPPING'));
      signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      await Promise.race([work, stopRequested]);
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  /**
   * Stops the instance without waiting for startup first: a hung query would block that wait forever.
   * PgBoss.stop() itself waits for an in-flight PgBoss.start(), so both waits share one time limit.
   */
  private async stopDuringStartup(boss: PgBoss, startupWork: Promise<void>): Promise<void> {
    const stopped = boss.stop({ graceful: false }).catch((err: unknown) => {
      this.logger.warn(`pg-boss stop during startup failed (code=${sqlStateOf(err)})`);
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), STARTUP_STOP_TIMEOUT_MS);
    });
    try {
      const outcome = await Promise.race([Promise.allSettled([stopped, startupWork]), timedOut]);
      if (outcome === 'timeout') {
        this.logger.warn('pg-boss stop during startup timed out (code=BOSS_STARTUP_STOP_TIMEOUT)');
      }
    } finally {
      clearTimeout(timer);
    }
  }

  private requireRunningBoss(): PgBoss {
    if (this.state !== 'running' || this.instance === null) {
      throw new Error('BOSS_NOT_STARTED');
    }
    return this.instance;
  }
}
