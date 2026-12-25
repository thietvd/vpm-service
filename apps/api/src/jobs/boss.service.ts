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

@Injectable()
export class BossService implements JobQueue, BeforeApplicationShutdown {
  private readonly logger = new AppLogger('BossService');
  private boss: PgBoss | null = null;
  private stopping: Promise<void> | null = null;
  private stopped = false;

  constructor(@Inject(DB_HANDLE) private readonly dbHandle: DbHandle) {}

  async start(): Promise<void> {
    if (this.boss !== null) {
      return;
    }
    const boss = new PgBoss(this.dbHandle.bossOptions());
    boss.on('error', (err) => {
      this.logger.warn(`pg-boss error (code=${sqlStateOf(err)})`);
    });

    this.stopped = false;
    this.stopping = null;
    await boss.start();
    try {
      await boss.createQueue(QUEUES.EMAIL_PROCESS_DEAD);
      await boss.createQueue(QUEUES.EMAIL_PROCESS, EMAIL_PROCESS_QUEUE_OPTIONS);
      await boss.updateQueue(QUEUES.EMAIL_PROCESS, EMAIL_PROCESS_QUEUE_OPTIONS);
    } catch (err) {
      await boss.stop({ graceful: false }).catch(() => undefined);
      throw err;
    }
    this.boss = boss;
  }

  async stop(): Promise<void> {
    if (this.stopping !== null) {
      return this.stopping;
    }
    if (this.boss === null || this.stopped) {
      return;
    }
    const boss = this.boss;
    this.stopping = boss.stop({ graceful: true, timeout: STOP_TIMEOUT_MS }).finally(() => {
      this.stopped = true;
      this.boss = null;
    });
    return this.stopping;
  }

  async beforeApplicationShutdown(signal?: string): Promise<void> {
    if (this.boss === null && this.stopping === null) {
      return;
    }
    this.logger.log(signal ? `Stopping pg-boss (signal=${signal})` : 'Stopping pg-boss');
    await this.stop();
    this.logger.log('pg-boss stopped');
  }

  async enqueueEmail(tx: Db, emailId: number): Promise<void> {
    const boss = this.requireBoss();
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
    const boss = this.requireBoss();
    await boss.work(queue, { batchSize: 1 }, async (jobs) => {
      for (const job of jobs) {
        const emailId = extractEmailId(job.data);
        if (emailId === null) {
          throw new Error('JOB_DATA_INVALID');
        }
        await handler({ email_id: emailId });
      }
    });
  }

  private requireBoss(): PgBoss {
    if (this.boss === null) {
      throw new Error('BOSS_NOT_STARTED');
    }
    return this.boss;
  }
}
