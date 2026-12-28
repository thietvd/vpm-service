import type { Db } from '../db/client.js';

export const JOB_QUEUE = Symbol('JOB_QUEUE');

export const QUEUES = {
  EMAIL_PROCESS: 'email.process',
  EMAIL_PROCESS_DEAD: 'email.process.dead',
  EMAIL_RETENTION: 'email.retention',
} as const;

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

export interface JobQueue {
  enqueueEmail(tx: Db, emailId: number): Promise<void>;
  /**
   * Adds no job when one is already waiting for the mail: that job reads the mail and its template
   * when it starts. A job that is running does not count, since it may have read them before. Calls
   * for one mail have to be serialized by the caller.
   */
  enqueueEmailOnce(tx: Db, emailId: number): Promise<void>;
}
