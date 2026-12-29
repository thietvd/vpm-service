import { readHeaders } from '@vpm/email-parser';
import { ENCRYPTION_OVERHEAD_BYTES } from '../../../common/crypto.js';
import type { IngestResult } from './email-ingest.service.js';

export interface SourceMail {
  /** Stored as `gmail_message_id`. */
  sourceId: string;
  threadId: string | null;
  receivedAt: Date;
  /** Every byte up to and including the first blank line. */
  headerBlock: Buffer;
  /**
   * Downloads the whole message, so it is only called for mail that will be stored. Rejects with
   * `MailTooLargeError` as soon as the message is known to be longer than `maxBytes`, and never holds
   * more than that in memory.
   */
  fetchRaw(maxBytes: number): Promise<Buffer>;
}

/** The message is over the limit, so another download would end the same way. */
export class MailTooLargeError extends Error {
  constructor() {
    super('MAIL_TOO_LARGE');
    this.name = 'MailTooLargeError';
  }
}

/** `THAT_BAI`: `ingest` threw an error or took too long. */
export type MailOutcome = IngestResult['outcome'] | 'THAT_BAI';

export interface MailSource {
  list(): AsyncIterable<SourceMail>;
  /**
   * Called after each mail. The source may count the mail as read only when `outcome` is neither
   * `LOI` nor `THAT_BAI`; otherwise it must list the mail again.
   */
  settle?(mail: SourceMail, outcome: MailOutcome): Promise<void>;
}

/** `name` is the key of `mail_source_state`: `^[a-z0-9][a-z0-9-]{0,30}$`, never an address. */
export interface NamedMailSource {
  readonly name: string;
  source: MailSource;
}

/** Token of a `NamedMailSource`, or of null while no mailbox is connected. */
export const MAIL_SOURCE = Symbol('MAIL_SOURCE');

export const MAIL_SOURCE_ERRORS = [
  'MAILBOX_AUTH_FAILED',
  'MAILBOX_UNREACHABLE',
  'MAILBOX_LIST_FAILED',
  'MAILBOX_SETTLE_FAILED',
  'MAIL_INGEST_FAILED',
] as const;
export type MailSourceErrorCode = (typeof MAIL_SOURCE_ERRORS)[number];

/** Holds only the code: the original error may name the mailbox, its server or its password. */
export class MailSourceError extends Error {
  constructor(readonly code: MailSourceErrorCode) {
    super(code);
    this.name = 'MailSourceError';
  }
}

/**
 * Null when the block cannot be read, for example over the size limit of the parser. Anyone can send
 * such a mail, so an error here would hide it and hold up the mails behind it.
 */
export async function readHeadersOrNull(
  headerBlock: Buffer,
): Promise<Awaited<ReturnType<typeof readHeaders>> | null> {
  try {
    return await readHeaders(headerBlock);
  } catch {
    return null;
  }
}

/** The largest message that is downloaded and stored: all of it is held in memory. */
export const MAX_EML_BYTES = 50_000_000;

/** The file of the largest message. The store compares the limit with the encrypted file. */
export const MAX_STORED_EML_BYTES = MAX_EML_BYTES + ENCRYPTION_OVERHEAD_BYTES;

/** A forged `Date` can name a year that the ISO text sent to PostgreSQL cannot express. */
export function storableDate(value: Date | null): Date | null {
  const year = value?.getUTCFullYear() ?? 0;
  return year >= 1 && year <= 9999 ? value : null;
}

/**
 * PostgreSQL rejects NUL in `text`, and NUL and lone surrogates in `jsonb`. Anyone can send them, and
 * a message that can never be written would be retried forever.
 */
export function storableText(value: string): string {
  return value.replaceAll('\0', '').toWellFormed();
}
