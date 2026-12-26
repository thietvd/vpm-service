import type { Db } from '../db/client.js';

export const JOB_QUEUE = Symbol('JOB_QUEUE');

export const QUEUES = {
  EMAIL_PROCESS: 'email.process',
  EMAIL_PROCESS_DEAD: 'email.process.dead',
} as const;

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

export interface JobQueue {
  enqueueEmail(tx: Db, emailId: number): Promise<void>;
}
