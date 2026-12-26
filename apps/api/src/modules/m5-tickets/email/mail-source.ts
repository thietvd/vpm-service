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
