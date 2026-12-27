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

/** pg-boss deletes a job that nobody has taken for weeks. One that is close to it does not count. */
const EXPIRY_MARGIN_MS = 24 * 60 * 60 * 1000;

/** Whether a job that has not started, or that waits for its next attempt, will process the mail. */
export async function hasWaitingEmailJob(boss: PgBoss, tx: Db, emailId: number): Promise<boolean> {
  const jobs = await boss.findJobs(QUEUES.EMAIL_PROCESS, {
    db: inTx(tx),
    key: keyOf(emailId),
    queued: true,
  });
  const safeUntil = Date.now() + EXPIRY_MARGIN_MS;
  // Drizzle gives pg-boss a text here, although its type says `Date`.
  return jobs.some(({ keepUntil }) => new Date(keepUntil).getTime() > safeUntil);
}
