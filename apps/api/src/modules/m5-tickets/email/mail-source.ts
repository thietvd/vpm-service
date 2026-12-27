export interface SourceMail {
  /** Stored as `gmail_message_id`. */
  sourceId: string;
  threadId: string | null;
  receivedAt: Date;
  /** Every byte up to and including the first blank line. */
  headerBlock: Buffer;
  /** Downloads the whole message, so it is only called for mail that will be stored. */
  fetchRaw(): Promise<Buffer>;
}

export interface MailSource {
  list(): AsyncIterable<SourceMail>;
}

/** The largest stored file that is read back: the store decrypts all of it, in memory. */
export const MAX_EML_BYTES = 50_000_000;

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
