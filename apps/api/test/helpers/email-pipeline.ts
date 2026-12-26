import { Test, type TestingModule } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import { vi } from 'vitest';
import {
  testSender,
  TMS_SENDER,
} from '../../../../packages/shared/test/fixtures/email-template.js';
import { ENV, type Env } from '../../src/config/env.js';
import type { Db, DbHandle } from '../../src/db/client.js';
import { extractRows } from '../../src/db/pg-utils.js';
import { DB_HANDLE, DbModule } from '../../src/db/db.module.js';
import { JOB_QUEUE, type JobQueue } from '../../src/jobs/job-queue.js';
import { CoreModule } from '../../src/modules/m1-platform/core/core.module.js';
import { EmailModule } from '../../src/modules/m5-tickets/email/email.module.js';
import { splitHeaderBlock } from '../../src/modules/m5-tickets/email/file-mail-source.js';
import type { SourceMail } from '../../src/modules/m5-tickets/email/mail-source.js';
import { EML_STORE, type EmlStore } from '../../src/storage/eml-store.js';
import { CONTACT_LINES, MAIL_ADDRESS, PROBLEM, TERMINAL } from './email-fixtures.js';

export const RECEIVED_AT = new Date('2026-12-09T03:00:05Z');

export class MemoryEmlStore implements EmlStore {
  readonly stored = new Map<string, Buffer>();
  puts = 0;
  gets = 0;
  failing = false;
  /** Runs before each `get` returns, which is between the analysis and the customer lock. */
  duringGet: (() => Promise<unknown>) | null = null;

  put(key: string, eml: Buffer): Promise<void> {
    this.puts += 1;
    if (this.failing) {
      return Promise.reject(new Error(`cannot write ${key} of ${TMS_SENDER}`));
    }
    this.stored.set(key, eml);
    return Promise.resolve();
  }

  async get(key: string): Promise<Buffer> {
    this.gets += 1;
    if (this.failing) {
      throw new Error(`cannot read ${key} of ${TMS_SENDER}`);
    }
    await this.duringGet?.();
    return this.stored.get(key)!;
  }
}

/** Writes one `test_job` row through the `tx` it is given, so a job shares the fate of that `tx`. */
export class MemoryQueue implements JobQueue {
  readonly ids: number[] = [];
  error: Error | null = null;
  duringEnqueue: ((tx: Db) => Promise<unknown>) | null = null;

  constructor(private readonly baseDb: Db) {}

  async enqueueEmail(tx: Db, emailId: number): Promise<void> {
    if (tx === this.baseDb) {
      // On PGlite a write outside the open transaction would wait for it forever.
      throw new Error('enqueued outside the transaction');
    }
    await tx.execute(sql`INSERT INTO test_job (email_id) VALUES (${emailId})`);
    await this.duringEnqueue?.(tx);
    if (this.error) {
      throw this.error;
    }
    this.ids.push(emailId);
  }
}

/** What the two fakes hold now. The files are copied, so a later change of a byte shows as well. */
export async function captureFakes(db: Db, store: MemoryEmlStore, queue: MemoryQueue) {
  return {
    gets: store.gets,
    puts: store.puts,
    files: [...store.stored].map(([key, eml]) => ({ key, eml: Buffer.from(eml) })),
    queued: [...queue.ids],
    jobs: extractRows(await db.execute(sql`SELECT email_id FROM test_job ORDER BY email_id`)),
  };
}

/** Creates the `test_job` table and the module. Both fakes are read on each call. */
export async function createEmailModule(
  db: Db,
  env: Env,
  fakes: { store: () => EmlStore; queue: () => JobQueue },
): Promise<TestingModule> {
  await db.execute(sql`CREATE TABLE test_job (email_id integer NOT NULL)`);
  const handle: DbHandle = {
    db,
    migrate: async () => {},
    close: async () => {},
    pendingMigrations: () => Promise.resolve(0),
    bossOptions: () => {
      throw new Error('bossOptions is not available on fakeHandle');
    },
  };
  return Test.createTestingModule({ imports: [DbModule, CoreModule, EmailModule] })
    .overrideProvider(ENV)
    .useValue(env)
    .overrideProvider(DB_HANDLE)
    .useValue(handle)
    .overrideProvider(EML_STORE)
    .useFactory({
      factory: (): EmlStore => ({
        put: (key, eml) => fakes.store().put(key, eml),
        get: (key) => fakes.store().get(key),
      }),
    })
    .overrideProvider(JOB_QUEUE)
    .useFactory({
      factory: (): JobQueue => ({
        enqueueEmail: (tx, id) => fakes.queue().enqueueEmail(tx, id),
      }),
    })
    .compile();
}

export interface MailOptions {
  from?: string;
  subject?: string;
  messageId?: string | null;
  dmarc?: string;
  headers?: string[];
  body?: string[];
  receivedAt?: Date;
  /** Runs while the message is being downloaded, before `fetchRaw` returns or throws. */
  duringFetch?: () => Promise<unknown>;
  fetchError?: Error;
}

export function mailOf(sourceId: string, opts: MailOptions = {}) {
  const messageId = opts.messageId === undefined ? `<${sourceId}@example.invalid>` : opts.messageId;
  const raw = Buffer.from(
    [
      `Authentication-Results: mx.example.com; spf=pass; dkim=pass; dmarc=${opts.dmarc ?? 'pass'}`,
      `From: ${opts.from ?? `TMS Sender <${TMS_SENDER}>`}`,
      `To: Alerts <${testSender('ALERTS')}>, ${testSender('second')}`,
      `Cc: ${testSender('alerts')}, ${testSender('copy')}`,
      `Subject: ${opts.subject ?? 'TPBank KPSC VTM 00900001'}`,
      ...(messageId === null ? [] : [`Message-ID: ${messageId}`]),
      ...(opts.headers ?? ['Date: Wed, 09 Dec 2026 10:00:00 +0700']),
      ...(opts.body ?? ['Content-Type: text/plain', '', 'body']),
    ].join('\r\n'),
    'utf8',
  );
  return {
    sourceId,
    threadId: 'thread-1',
    receivedAt: opts.receivedAt ?? RECEIVED_AT,
    headerBlock: splitHeaderBlock(raw),
    fetchRaw: vi.fn(async () => {
      await opts.duringFetch?.();
      if (opts.fetchError) {
        throw opts.fetchError;
      }
      return raw;
    }),
  } satisfies SourceMail;
}

export interface TmsMailOptions extends MailOptions {
  /** Twelve digits after `INC`. */
  inc?: string;
  /** The whole `Reference number` cell, instead of `inc`. */
  reference?: string;
  step?: string;
  terminal?: string;
  /** `Start Date` cell, `+07:00`; an empty string leaves the cell empty. */
  start?: string;
  problem?: string;
  /** Lines of the `Contact` cell. */
  contacts?: string[];
  addressColumn?: string;
}

/** A mail with the nine-column table of TMS. `Date` is the same time as `receivedAt`. */
export function tmsMailOf(sourceId: string, opts: TmsMailOptions = {}) {
  const cells: [string, string][] = [
    ['ATM ID', opts.terminal ?? TERMINAL],
    ['ATM NAME', 'VTM HN'],
    ['Reference number', opts.reference ?? `INC${opts.inc ?? '000000000001'}`],
    ['Problem', opts.problem ?? PROBLEM],
    ['Tower', 'Left'],
    ['Start Date', opts.start ?? '09-Dec-2026 09:00:00'],
    [opts.addressColumn ?? 'Address', MAIL_ADDRESS],
    ['Contact', (opts.contacts ?? CONTACT_LINES.person).join('<br>')],
    ['Step', opts.step ?? 'Assigned'],
  ];
  const row = (tag: string, values: string[]) =>
    `<tr>${values.map((value) => `<${tag}>${value}</${tag}>`).join('')}</tr>`;
  const html = [
    '<p>Dear all</p><table>',
    row(
      'th',
      cells.map(([name]) => name),
    ),
    row(
      'td',
      cells.map(([, value]) => value),
    ),
    '</table>',
  ].join('');
  const date = (opts.receivedAt ?? RECEIVED_AT).toUTCString();
  return mailOf(sourceId, {
    headers: [`Date: ${date}`],
    body: ['Content-Type: text/html; charset=utf-8', '', html],
    ...opts,
  });
}
