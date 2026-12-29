import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  filterSource,
  parserConfigFrom,
  readEml,
  TPBANK_TMS_CONFIG,
  type MailHeaders,
  type SourceFilterResult,
} from '@vpm/email-parser';
import type { EmailLastError } from '@vpm/shared';
import { and, asc, eq, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { AppLogger } from '../../../common/mask-pii.js';
import { ENV, type Env } from '../../../config/env.js';
import type { Db } from '../../../db/client.js';
import { DB } from '../../../db/db.module.js';
import {
  acquireAdvisoryXactLock,
  acquireSharedAdvisoryXactLock,
  ADVISORY_LOCKS,
} from '../../../db/pg-utils.js';
import { JOB_QUEUE, type JobQueue } from '../../../jobs/job-queue.js';
import { EML_STORE, emlKeyOf, type EmlStore } from '../../../storage/eml-store.js';
import { ORPHAN_MIN_AGE_MS } from './email-retention.service.js';
import {
  EmailTemplateService,
  EmailTemplateStoreError,
  postgresSqlState,
} from './email-template.service.js';
import { EmlFilesInUse } from './eml-files-in-use.js';
import {
  MailTooLargeError,
  MAX_EML_BYTES,
  readHeadersOrNull,
  storableDate,
  storableText,
  type SourceMail,
} from './mail-source.js';
import { emailMessages, type EmailTemplateRow } from './schema.js';

export interface IngestResult {
  outcome: 'DA_CO' | 'BO_QUA' | 'DA_LUU' | 'LOI' | 'TRUNG_RFC';
  /** For `TRUNG_RFC`: the id of the message already stored. */
  emailId: number;
}

/**
 * The only error that leaves `ingest`. It carries nothing of the original: a Drizzle error holds
 * the SQL parameters (addresses, subject), and pg-boss stores `message` and `stack`.
 */
export class EmailIngestError extends Error {
  constructor() {
    super('EMAIL_INGEST_FAILED');
    this.name = 'EmailIngestError';
  }
}

/** What the headers and the template say about one message. */
interface Selection {
  template: EmailTemplateRow | null;
  filter: SourceFilterResult;
}

/**
 * Every column except the ones `save` sets and the ones only a person changes, so a new column
 * cannot be forgotten in the update.
 */
type EmailValues = Required<
  Omit<
    typeof emailMessages.$inferInsert,
    | 'id'
    | 'gmail_message_id'
    | 'retry_count'
    | 'created_at'
    | 'updated_at'
    | 'version'
    | 'manual_equipment_id'
    | 'manual_edit'
    | 'manual_edited_by'
    | 'manual_edited_at'
    | 'ignored_note'
    | 'ignored_by'
    | 'ignored_at'
  >
>;

type HeaderValues = Pick<
  EmailValues,
  | 'rfc_message_id'
  | 'gmail_thread_id'
  | 'sender'
  | 'recipients'
  | 'subject'
  | 'received_at'
  | 'header_date'
  | 'auth_result'
>;

type OutcomeValues = Pick<EmailValues, 'state'> &
  Partial<
    Pick<EmailValues, 'reason' | 'eml_path' | 'has_attachment' | 'last_error' | 'processed_at'>
  >;

/**
 * `raw` is null for a message over the size limit: it has no file, and never will. `putAt` is the time
 * just before the file was written.
 */
type Download = { raw: Buffer; putAt: number } | { raw: null } | { error: EmailLastError };

/** A row may name a file only this long after the file was written, by the clock of this server. */
const EML_ROW_DEADLINE_MS = 3_600_000;

/**
 * A row may name a file only up to this age by the clock of the file store, which is the one that the
 * nightly clean-up goes by. So a file that gets a row was never old enough to be deleted, however far
 * behind that clock is. The other half makes up for the clocks of the two processes.
 */
const EML_ROW_MAX_STORE_AGE_MS = ORPHAN_MIN_AGE_MS / 2;

/**
 * For a transaction that waits, for a lock or for the file store, and then reads what another one wrote
 * meanwhile. A higher level, which a server may have as its default, reads as of its first statement.
 */
const READ_COMMITTED = { isolationLevel: 'read committed' } as const;

type EmlRowRefusedReason =
  'EML_ROW_TOO_LATE' | 'EML_FILE_NOT_THERE' | 'EML_FILE_NOT_CHECKED' | 'EML_FILE_TOO_OLD';

/** Thrown before the row is written, so it is certain that no row has the file. */
class EmlRowRefusedError extends Error {
  constructor(readonly reason: EmlRowRefusedReason) {
    super(reason);
  }
}

/** The last check before the row: a run that stood still may have lost its file to the clean-up. */
function assertFileIsRecent(putAt: number): void {
  const age = Date.now() - putAt;
  // Below zero the clock went back, and the age is not known.
  if (age < 0 || age > EML_ROW_DEADLINE_MS) {
    throw new EmlRowRefusedError('EML_ROW_TOO_LATE');
  }
}

/**
 * A message over the size limit goes to a person at once. As a `LOI` it would be downloaded again at
 * every scan. The log tells it from a download that failed.
 */
const tooLargeOutcome = (): OutcomeValues => ({
  state: 'HANG_DOI_TAY',
  reason: 'LOI_HE_THONG',
  last_error: 'EML_FETCH_FAILED',
  processed_at: new Date(),
});

/** Like `postgresSqlState`, and also reads the state that `EmailTemplateStoreError` has kept. */
export function loggableSqlState(err: unknown): string {
  return err instanceof EmailTemplateStoreError ? (err.code ?? 'UNKNOWN') : postgresSqlState(err);
}

/**
 * PostgreSQL has answered that the statement failed, so it wrote nothing. Not so when the connection
 * was lost (class 08), the server went down (57P0x) or the result is unknown (40003).
 */
function isCertainFailure(err: unknown): boolean {
  return !/^(?:UNKNOWN|08...|57P0.|40003)$/.test(loggableSqlState(err));
}

/** RFC 5322 line limit. */
const MAX_MESSAGE_ID_BYTES = 998;
/** The index on `gmail_message_id` rejects a value of about 2,700 bytes or more. */
const MAX_SOURCE_ID_BYTES = 2_600;
const HASH_PREFIX = 'sha256:';

/**
 * `email_message` still waits for its first successful download. A failure whose file was deleted at
 * the end of the retention time had one.
 */
const IS_UNSTORED_FAILURE = sql<boolean>`(${and(
  eq(emailMessages.state, 'LOI'),
  isNull(emailMessages.eml_path),
  isNull(emailMessages.eml_deleted_at),
)})`;

/**
 * An id that cannot be stored as it is becomes its hash: equal ids stay equal and different ids stay
 * different.
 */
function storableId(id: string, maxBytes: number): string {
  if (
    Buffer.byteLength(id) <= maxBytes &&
    !id.includes('\0') &&
    id.isWellFormed() &&
    // Otherwise a sender could write the hash of another id.
    !id.startsWith(HASH_PREFIX)
  ) {
    return id;
  }
  // UTF-8 would turn every lone surrogate into the same bytes.
  return `${HASH_PREFIX}${createHash('sha256').update(id, 'utf16le').digest('hex')}`;
}

/** The value decides which message is a copy of another. */
function storableMessageId(value: string | null): string | null {
  const id = value?.trim() ?? '';
  return id === '' ? null : storableId(id, MAX_MESSAGE_ID_BYTES);
}

interface StorableMail extends SourceMail {
  /** Of this run only: no other run, of this message or of another one, ever writes or deletes it. */
  emlKey: string;
}

/**
 * What the source says about the message, in a form that PostgreSQL accepts. Without this, no scan
 * could ever write the row. A time that cannot be stored becomes now, the time at which this system
 * received the message.
 */
function storableSource(mail: SourceMail): StorableMail {
  const sourceId = storableId(mail.sourceId, MAX_SOURCE_ID_BYTES);
  const receivedAt = storableDate(mail.receivedAt) ?? new Date();
  return {
    sourceId,
    threadId: mail.threadId === null ? null : storableId(mail.threadId, MAX_SOURCE_ID_BYTES),
    receivedAt,
    emlKey: emlKeyOf(sourceId, receivedAt),
    headerBlock: mail.headerBlock,
    fetchRaw: (maxBytes) => mail.fetchRaw(maxBytes),
  };
}

@Injectable()
export class EmailIngestService {
  private readonly logger = new AppLogger('EmailIngestService');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ENV) private readonly env: Env,
    private readonly templates: EmailTemplateService,
    @Inject(EML_STORE) private readonly emlStore: EmlStore,
    @Inject(JOB_QUEUE) private readonly jobs: JobQueue,
    private readonly filesInUse: EmlFilesInUse,
  ) {}

  /** Safe to repeat and to run concurrently for the same message. */
  async ingest(mail: SourceMail): Promise<IngestResult> {
    let result: IngestResult;
    try {
      result = await this.runInUse(storableSource(mail));
    } catch (err) {
      const code = err instanceof EmlRowRefusedError ? err.reason : loggableSqlState(err);
      this.logger.error(`Email ingest failed (code=${code})`);
      throw new EmailIngestError();
    }
    if (result.outcome === 'TRUNG_RFC') {
      this.logger.log(`Duplicate email skipped (stored email_message.id=${result.emailId})`);
    }
    return result;
  }

  /** Whatever the end of the run is, after it nothing writes a row for its file any more. */
  private async runInUse(mail: StorableMail): Promise<IngestResult> {
    try {
      return await this.run(mail);
    } finally {
      this.filesInUse.keys.delete(mail.emlKey);
    }
  }

  private async run(mail: StorableMail): Promise<IngestResult> {
    const existing = await this.findBySourceId(mail.sourceId, this.db);
    if (existing?.settled) {
      return { outcome: 'DA_CO', emailId: existing.id };
    }

    const read = await readHeadersOrNull(mail.headerBlock);
    if (read === null) {
      return this.storeUnreadable(mail);
    }
    const { headers, recipients } = read;
    const { template, filter } = await this.select(headers, this.db);
    const header: HeaderValues = {
      rfc_message_id: storableMessageId(headers.messageId),
      gmail_thread_id: mail.threadId,
      sender: filter.sender,
      recipients,
      subject: storableText(headers.subject),
      received_at: mail.receivedAt,
      header_date: storableDate(headers.date),
      auth_result: filter.auth,
    };

    if (template === null || filter.action === 'BO_QUA') {
      const id = await this.save(this.db, mail, header, template, {
        state: 'BO_QUA',
        reason: filter.reason,
        processed_at: new Date(),
      });
      return id === null
        ? this.alreadyDone(mail.sourceId, this.db)
        : { outcome: 'BO_QUA', emailId: id };
    }

    const customerId = template.customer_id;
    const messageId = header.rfc_message_id;
    if ((await this.findStoredCopy(mail.sourceId, customerId, messageId, this.db)) !== null) {
      // Another run may have written a failed row for this message since step 1, so look again.
      const settled = await this.db.transaction(async (tx) => {
        await acquireAdvisoryXactLock(tx, [ADVISORY_LOCKS.M5_EMAIL_CUSTOMER_NS, customerId]);
        return this.settleWithoutStoring(mail.sourceId, customerId, messageId, tx);
      }, READ_COMMITTED);
      if (settled) {
        return settled;
      }
    }

    const download = await this.downloadAndStore(mail);
    if ('error' in download) {
      const id = await this.save(this.db, mail, header, template, {
        state: 'LOI',
        last_error: download.error,
      });
      if (id === null) {
        return this.alreadyDone(mail.sourceId, this.db);
      }
      this.logger.warn(`Email not stored (email_message.id=${id}, code=${download.error})`);
      return { outcome: 'LOI', emailId: id };
    }
    // A mail that cannot be read is stored all the same: `process` fails on it, and it ends up with a
    // person. An error here would bring it back at every scan, and nobody would see it.
    const { raw } = download;
    const putAt = download.raw === null ? null : download.putAt;
    const hasAttachment =
      raw === null
        ? null
        : await readEml(raw).then(
            (read) => read.hasAttachment,
            () => null,
          );

    // Everything read above may have changed during the download. Only this transaction decides.
    const store = async (tx: Db): Promise<IngestResult> => {
      if (raw !== null) {
        await this.lockFile(mail, tx);
      }
      await acquireAdvisoryXactLock(tx, [ADVISORY_LOCKS.M5_EMAIL_CUSTOMER_NS, customerId]);
      const settled = await this.settleWithoutStoring(mail.sourceId, customerId, messageId, tx);
      if (settled) {
        return settled;
      }

      const current = await this.select(headers, tx);
      if (current.template !== null && current.template.customer_id !== customerId) {
        // This transaction holds the lock of the other customer. The next scan starts over.
        throw new Error('EMAIL_TEMPLATE_CUSTOMER_CHANGED');
      }
      const skipped = current.filter.action === 'BO_QUA';
      const waiting: OutcomeValues = raw === null ? tooLargeOutcome() : { state: 'MOI' };
      if (putAt !== null) {
        assertFileIsRecent(putAt);
      }
      const id = await this.save(tx, mail, header, current.template, {
        eml_path: raw === null ? null : mail.emlKey,
        has_attachment: hasAttachment,
        ...(skipped
          ? { state: 'BO_QUA', reason: current.filter.reason, processed_at: new Date() }
          : waiting),
      });
      if (id === null) {
        return this.alreadyDone(mail.sourceId, tx);
      }
      if (skipped) {
        return { outcome: 'BO_QUA', emailId: id };
      }
      if (raw !== null && current.template !== null && current.template.mode !== 'OFF') {
        await this.jobs.enqueueEmail(tx, id);
      }
      return { outcome: 'DA_LUU', emailId: id };
    };
    let result: IngestResult;
    try {
      result = await this.db.transaction(store, READ_COMMITTED);
    } catch (err) {
      if (err instanceof EmlRowRefusedError) {
        await this.discardFile(mail);
      } else if (raw !== null) {
        await this.discardFileUnlessSaved(mail, customerId);
      }
      throw err;
    }
    if (raw === null) {
      if (result.outcome === 'DA_LUU') {
        this.warnTooLarge(result.emailId);
      }
    } else if (result.outcome === 'TRUNG_RFC' || result.outcome === 'DA_CO') {
      await this.discardFile(mail, result.emailId);
    } else if (hasAttachment === null) {
      this.logger.warn(
        `Email stored but not readable (email_message.id=${result.emailId}, code=EML_READ_FAILED)`,
      );
    }
    return result;
  }

  /**
   * Without headers the sender is not known, so there is no customer, no template and nothing to
   * process: the mail goes to a person at once. Nothing in it is guessed.
   */
  private async storeUnreadable(mail: StorableMail): Promise<IngestResult> {
    const header: HeaderValues = {
      rfc_message_id: null,
      gmail_thread_id: mail.threadId,
      sender: '',
      recipients: [],
      subject: '',
      received_at: mail.receivedAt,
      header_date: null,
      auth_result: null,
    };
    const download = await this.downloadAndStore(mail);
    const failed = 'error' in download;
    const isTooLarge = !failed && download.raw === null;
    /** Null without a file. */
    const putAt = failed || download.raw === null ? null : download.putAt;
    const code: EmailLastError = failed ? download.error : 'EML_READ_FAILED';
    const stored: OutcomeValues = isTooLarge
      ? tooLargeOutcome()
      : {
          state: 'HANG_DOI_TAY',
          reason: 'LOI_HE_THONG',
          eml_path: mail.emlKey,
          last_error: code,
          processed_at: new Date(),
        };
    let id: number | null;
    try {
      if (putAt === null) {
        const outcome: OutcomeValues = failed ? { state: 'LOI', last_error: code } : stored;
        id = await this.save(this.db, mail, header, null, outcome);
      } else {
        id = await this.db.transaction(async (tx) => {
          await this.lockFile(mail, tx);
          assertFileIsRecent(putAt);
          return this.save(tx, mail, header, null, stored);
        }, READ_COMMITTED);
      }
    } catch (err) {
      if (putAt !== null) {
        // No customer, so no lock that tells when the write has ended: a row that is not there yet
        // may still come. Only an answer of PostgreSQL is certain, or a write that was never tried.
        if (err instanceof EmlRowRefusedError || isCertainFailure(err)) {
          await this.discardFile(mail);
        } else {
          this.logger.warn(
            `Email file kept (code=EML_RESULT_UNKNOWN, sqlstate=${loggableSqlState(err)})`,
          );
        }
      }
      throw err;
    }
    if (id === null) {
      if (putAt !== null) {
        await this.discardFile(mail);
      }
      return this.alreadyDone(mail.sourceId, this.db);
    }
    if (isTooLarge) {
      this.warnTooLarge(id);
      return { outcome: 'DA_LUU', emailId: id };
    }
    const what = failed ? 'not stored' : 'stored but not readable';
    this.logger.warn(`Email ${what} (email_message.id=${id}, code=${code})`);
    return { outcome: failed ? 'LOI' : 'DA_LUU', emailId: id };
  }

  /** `settled` is false only for a failed message whose `.eml` was never stored. */
  private async findBySourceId(
    sourceId: string,
    tx: Db,
  ): Promise<{ id: number; settled: boolean } | null> {
    const [row] = await tx
      .select({ id: emailMessages.id, settled: sql<boolean>`NOT ${IS_UNSTORED_FAILURE}` })
      .from(emailMessages)
      .where(eq(emailMessages.gmail_message_id, sourceId))
      .limit(1);
    return row ?? null;
  }

  /** Without a template the filter still tells `RE_FW`, `VONG_LAP` and `NGUOI_GUI_LA` apart. */
  private async select(headers: MailHeaders, tx: Db): Promise<Selection> {
    const systemSenders = this.env.emailSystemSenders;
    const unknown = filterSource(headers, {
      ...TPBANK_TMS_CONFIG,
      systemSenders: [...systemSenders],
      allowedSenders: [],
    });
    const template = await this.templates.findBySender(unknown.sender, tx);
    if (template === null) {
      return { template, filter: unknown };
    }
    const config = parserConfigFrom(template, { systemSenders, reviewRules: [] });
    return { template, filter: filterSource(headers, config) };
  }

  /**
   * Another message with the same `Message-ID` that was stored and passed DMARC. A forged message can
   * reuse the `Message-ID` of a real one, so one that did not pass never hides the real message. A
   * message still counts after its file has been deleted at the end of the retention time.
   */
  private async findStoredCopy(
    sourceId: string,
    customerId: number,
    messageId: string | null,
    tx: Db,
  ): Promise<number | null> {
    if (messageId === null) {
      return null;
    }
    const [row] = await tx
      .select({ id: emailMessages.id })
      .from(emailMessages)
      .where(
        and(
          eq(emailMessages.customer_id, customerId),
          eq(emailMessages.rfc_message_id, messageId),
          ne(emailMessages.gmail_message_id, sourceId),
          or(isNotNull(emailMessages.eml_path), isNotNull(emailMessages.eml_deleted_at)),
          ne(emailMessages.state, 'BO_QUA'),
          sql`${emailMessages.auth_result} ->> 'dmarc' = 'pass'`,
        ),
      )
      .orderBy(asc(emailMessages.id))
      .limit(1);
    return row?.id ?? null;
  }

  /** The caller holds the customer lock. Returns null when the message still has to be stored. */
  private async settleWithoutStoring(
    sourceId: string,
    customerId: number,
    messageId: string | null,
    tx: Db,
  ): Promise<IngestResult | null> {
    const existing = await this.findBySourceId(sourceId, tx);
    if (existing?.settled) {
      return { outcome: 'DA_CO', emailId: existing.id };
    }
    const copyId = await this.findStoredCopy(sourceId, customerId, messageId, tx);
    if (copyId === null) {
      return null;
    }
    await tx
      .delete(emailMessages)
      .where(and(eq(emailMessages.gmail_message_id, sourceId), IS_UNSTORED_FAILURE));
    return { outcome: 'TRUNG_RFC', emailId: copyId };
  }

  private warnTooLarge(emailId: number): void {
    this.logger.warn(`Email too large (email_message.id=${emailId}, code=EML_TOO_LARGE)`);
  }

  private async downloadAndStore(mail: StorableMail): Promise<Download> {
    let raw: Buffer;
    try {
      raw = await mail.fetchRaw(MAX_EML_BYTES);
    } catch (err) {
      return err instanceof MailTooLargeError ? { raw: null } : { error: 'EML_FETCH_FAILED' };
    }
    if (raw.byteLength > MAX_EML_BYTES) {
      return { raw: null };
    }
    const putAt = Date.now();
    // Right before `put`: a hanging download stays out of the set, and a file can exist from here on.
    this.filesInUse.keys.add(mail.emlKey);
    try {
      await this.emlStore.put(mail.emlKey, raw);
    } catch {
      // The store may have written the file all the same, for example when only its answer was lost.
      await this.discardFile(mail);
      return { error: 'EML_STORE_FAILED' };
    }
    return { raw, putAt };
  }

  /**
   * For a transaction that writes the file name, before any other lock. The clean-up needs the same
   * lock alone, so it cannot ask for a file to be deleted until the end of `tx`. It may have done so
   * already, and the store may still carry that out later. Then the file was over 24 hours old by the
   * clock of the store, and is still: such a file gets no row.
   */
  private async lockFile(mail: StorableMail, tx: Db): Promise<void> {
    await acquireSharedAdvisoryXactLock(tx, ADVISORY_LOCKS.M5_EMAIL_FILES);
    let modifiedAt: Date | null;
    try {
      modifiedAt = await this.emlStore.modifiedAt(mail.emlKey);
    } catch {
      throw new EmlRowRefusedError('EML_FILE_NOT_CHECKED');
    }
    if (modifiedAt === null) {
      throw new EmlRowRefusedError('EML_FILE_NOT_THERE');
    }
    // Below zero the clock of the store is ahead, and the file only gets old later.
    if (Date.now() - modifiedAt.getTime() > EML_ROW_MAX_STORE_AGE_MS) {
      throw new EmlRowRefusedError('EML_FILE_TOO_OLD');
    }
  }

  /**
   * Deletes the file of this run, which no row points at. A failure only leaves the file behind, until
   * the clean-up at the end of the retention time. `storedId` is the message stored instead.
   */
  private async discardFile(mail: StorableMail, storedId?: number): Promise<void> {
    try {
      await this.emlStore.delete(mail.emlKey);
    } catch {
      const stored = storedId === undefined ? '' : `stored email_message.id=${storedId}, `;
      this.logger.warn(`Unused email file not deleted (${stored}code=EML_DELETE_FAILED)`);
    }
  }

  /**
   * After an error of the write that names the file of this run. The error may have come after the
   * commit, so the file goes only when no row has it. `customerId` is the customer whose lock that
   * transaction took: once this one holds it, that transaction has ended.
   */
  private async discardFileUnlessSaved(mail: StorableMail, customerId: number): Promise<void> {
    let storedId: number | null;
    try {
      storedId = await this.db.transaction(async (tx) => {
        await acquireAdvisoryXactLock(tx, [ADVISORY_LOCKS.M5_EMAIL_CUSTOMER_NS, customerId]);
        return this.findByFile(mail, tx);
      }, READ_COMMITTED);
    } catch (err) {
      this.logger.warn(
        `Email file kept (code=EML_CHECK_FAILED, sqlstate=${loggableSqlState(err)})`,
      );
      return;
    }
    if (storedId === null) {
      await this.discardFile(mail);
    } else {
      this.logger.warn(`Email file kept (stored email_message.id=${storedId}, code=EML_IN_USE)`);
    }
  }

  private async findByFile(mail: StorableMail, tx: Db): Promise<number | null> {
    const [row] = await tx
      .select({ id: emailMessages.id })
      .from(emailMessages)
      .where(
        and(
          eq(emailMessages.gmail_message_id, mail.sourceId),
          eq(emailMessages.eml_path, mail.emlKey),
        ),
      )
      .limit(1);
    return row?.id ?? null;
  }

  /**
   * Inserts the message, or overwrites its row while that row is a failure without a stored file.
   * Returns null when another run already settled this message; nothing is written then.
   */
  private async save(
    tx: Db,
    mail: SourceMail,
    header: HeaderValues,
    template: EmailTemplateRow | null,
    outcome: OutcomeValues,
  ): Promise<number | null> {
    const now = new Date();
    const values: EmailValues = {
      ...header,
      customer_id: template?.customer_id ?? null,
      template_id: template?.id ?? null,
      template_version: template?.version ?? null,
      reason: null,
      eml_path: null,
      eml_deleted_at: null,
      has_attachment: null,
      last_error: null,
      processed_at: null,
      // Only a row that never had a result is overwritten, so there is no earlier time to keep.
      first_processed_at: outcome.processed_at ?? null,
      reference_no: null,
      step: null,
      lifecycle: null,
      head_email_id: null,
      equipment_id: null,
      fault_start_time: null,
      parsed: null,
      ...outcome,
    };
    const failures = outcome.state === 'LOI' ? 1 : 0;
    const [row] = await tx
      .insert(emailMessages)
      .values({
        ...values,
        gmail_message_id: mail.sourceId,
        retry_count: failures,
        created_at: now,
        updated_at: now,
      })
      .onConflictDoUpdate({
        target: emailMessages.gmail_message_id,
        set: {
          ...values,
          retry_count: sql`${emailMessages.retry_count} + ${failures}`,
          updated_at: now,
        },
        setWhere: IS_UNSTORED_FAILURE,
      })
      .returning({ id: emailMessages.id });
    return row?.id ?? null;
  }

  private async alreadyDone(sourceId: string, tx: Db): Promise<IngestResult> {
    const existing = await this.findBySourceId(sourceId, tx);
    if (!existing) {
      // The row was removed between the two statements. The next scan starts over.
      throw new Error('EMAIL_MESSAGE_GONE');
    }
    return { outcome: 'DA_CO', emailId: existing.id };
  }
}
