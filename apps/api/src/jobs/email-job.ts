import { sql } from 'drizzle-orm';
import { fromDrizzle, type DrizzleTransactionLike, type PgBoss } from 'pg-boss';
import type { Db } from '../db/client.js';
import { QUEUES } from './job-queue.js';

/** The key only finds the jobs of a mail: this queue does not refuse a second job with the same key. */
const keyOf = (emailId: number) => String(emailId);

const inTx = (tx: Db) => fromDrizzle(tx as unknown as DrizzleTransactionLike, sql);

/** Null: pg-boss created no job. */
export function sendEmailJob(boss: PgBoss, tx: Db, emailId: number): Promise<string | null> {
  return boss.send(
    QUEUES.EMAIL_PROCESS,
    { email_id: emailId },
    { db: inTx(tx), singletonKey: keyOf(emailId) },
  );
}

/** Whether a job that has not started, or that waits for its next attempt, will process the mail. */
export async function hasWaitingEmailJob(boss: PgBoss, tx: Db, emailId: number): Promise<boolean> {
  const jobs = await boss.findJobs(QUEUES.EMAIL_PROCESS, {
    db: inTx(tx),
    key: keyOf(emailId),
    queued: true,
    limit: 1,
  });
  return jobs.length > 0;
}
