import { sql } from 'drizzle-orm';
import { vi } from 'vitest';
import {
  testSender,
  TMS_SENDER,
} from '../../../../packages/shared/test/fixtures/email-template.js';
import type { Db } from '../../src/db/client.js';
import { extractRows } from '../../src/db/pg-utils.js';
import { splitHeaderBlock } from '../../src/modules/m5-tickets/email/file-mail-source.js';
import type { SourceMail } from '../../src/modules/m5-tickets/email/mail-source.js';
import { CONTACT_LINES, MAIL_ADDRESS, PROBLEM, TERMINAL } from './email-fixtures.js';
import type { MemoryQueue } from './email-module.js';
import type { MemoryEmlStore } from './memory-eml-store.js';

export { createEmailModule, MemoryQueue } from './email-module.js';
export { MemoryEmlStore } from './memory-eml-store.js';

export const RECEIVED_AT = new Date('2026-12-09T03:00:05Z');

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

/** The body of a mail with 101 parts; the parser reads 100 at most. */
export const TOO_MANY_PARTS = [
  'Content-Type: multipart/mixed; boundary=b',
  '',
  ...Array.from({ length: 100 }, () => ['--b', 'Content-Type: text/plain', '', 'part']).flat(),
  '--b--',
  '',
];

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
  /** HTML after the table. */
  after?: string;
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
    opts.after ?? '',
  ].join('');
  const date = (opts.receivedAt ?? RECEIVED_AT).toUTCString();
  return mailOf(sourceId, {
    headers: [`Date: ${date}`],
    body: ['Content-Type: text/html; charset=utf-8', '', html],
    ...opts,
  });
}
