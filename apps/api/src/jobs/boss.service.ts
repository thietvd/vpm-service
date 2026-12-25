import { Inject, Injectable, type BeforeApplicationShutdown } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { PgBoss, fromDrizzle, type DrizzleTransactionLike } from 'pg-boss';
import { AppLogger } from '../common/mask-pii.js';
import { sqlStateOf, type Db, type DbHandle } from '../db/client.js';
import { DB_HANDLE } from '../db/db.module.js';
import { QUEUES, type JobQueue, type QueueName } from './job-queue.js';

export const EMAIL_PROCESS_QUEUE_OPTIONS = {
  retryLimit: 5,
  retryDelay: 30,
  retryBackoff: true,
  expireInSeconds: 300,
  deadLetter: QUEUES.EMAIL_PROCESS_DEAD,
} as const;

const STOP_TIMEOUT_MS = 30_000;
const SAFE_JOB_ERROR_CODE_RE = /^[A-Z][A-Z0-9_]{0,63}$/;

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

function toSafeJobError(err: unknown): Error {
  if (err instanceof Error && SAFE_JOB_ERROR_CODE_RE.test(err.message)) {
    return new Error(err.message);
  }
  return new Error('JOB_FAILED');
}

@Injectable()
export class BossService implements JobQueue, BeforeApplicationShutdown {
  private readonly logger = new AppLogger('BossService');
  private readonly stopController = new AbortController();
  private state: BossState = 'idle';
  private instance: PgBoss | null = null;
  private startPromise: Promise<void> | null = null;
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

    // Store instance and startPromise before any await so concurrent stop() reaches the same instance.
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
      }
    })();

    this.startPromise = run;
    return run;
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
    const pendingStart = this.startPromise;

    this.stopPromise = (async () => {
      try {
        if (pendingStart !== null) {
          await pendingStart.catch(() => undefined);
        }
        const boss = this.instance;
        if (boss !== null) {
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
    await boss.send(
      QUEUES.EMAIL_PROCESS,
      { email_id: emailId },
      { db: fromDrizzle(tx as unknown as DrizzleTransactionLike, sql) },
    );
  }

  async work(
    queue: QueueName,
    handler: (data: { email_id: number }) => Promise<void>,
  ): Promise<void> {
    const boss = this.requireRunningBoss();
    await boss.work(queue, { batchSize: 1 }, async (jobs) => {
      for (const job of jobs) {
        const emailId = extractEmailId(job.data);
        if (emailId === null) {
          throw new Error('JOB_DATA_INVALID');
        }
        const payload = { email_id: emailId };
        try {
          await handler(payload);
        } catch (err) {
          throw toSafeJobError(err);
        }
      }
    });
  }

  private requireRunningBoss(): PgBoss {
    if (this.state !== 'running' || this.instance === null) {
      throw new Error('BOSS_NOT_STARTED');
    }
    return this.instance;
  }
}
