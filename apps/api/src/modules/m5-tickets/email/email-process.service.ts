import { Inject, Injectable } from '@nestjs/common';
import {
  filterSource,
  introLines,
  matchesReviewRules,
  ownQueueReason,
  parseIntro,
  parserConfigFrom,
  parseTableFields,
  parseTower,
  readEml,
  resolveFaultName,
  trialStateOf,
  type RawMail,
  type SourceFilterResult,
} from '@vpm/email-parser';
import type { EmailLastError, ParsedEmailV1 } from '@vpm/shared';
import { and, asc, eq, gt, gte, inArray, isNotNull, lt, sql } from 'drizzle-orm';
import { ApiError } from '../../../common/errors.js';
import { AppLogger } from '../../../common/mask-pii.js';
import { ENV, type Env } from '../../../config/env.js';
import type { Db } from '../../../db/client.js';
import { DB } from '../../../db/db.module.js';
import { acquireAdvisoryXactLock, ADVISORY_LOCKS } from '../../../db/pg-utils.js';
import { JOB_QUEUE, type JobQueue } from '../../../jobs/job-queue.js';
import { EML_STORE, EmlStoreError, isEmlKeyOf, type EmlStore } from '../../../storage/eml-store.js';
import { CustomerConfigService } from '../../m2-customers/customer-config.service.js';
import { chainPointOf, EmailChainService } from './email-chain.service.js';
import { loggableSqlState } from './email-ingest.service.js';
import { EmailTemplateService } from './email-template.service.js';
import { MAX_STORED_EML_BYTES } from './mail-source.js';
import { firstProblemLine, incidentSourceOf, isAssignment, toParsedEmail } from './parsed-email.js';
import { emailMessages, type EmailMessageRow, type EmailTemplateRow } from './schema.js';

type ProcessErrorCode = Extract<
  EmailLastError,
  'EML_READ_FAILED' | 'PARSE_FAILED' | 'PROCESS_FAILED'
>;

/** Internal: which step failed. It never keeps the original error, which may hold the mail. */
class StepFailure extends Error {
  constructor(
    readonly code: ProcessErrorCode,
    readonly isFileMissing = false,
  ) {
    super(code);
  }
}

/**
 * The file store says that the file is gone, for example because it has just expired. The queue sees
 * the same code as for any other file that cannot be read.
 */
export class EmailFileMissingError extends Error {
  constructor() {
    super('EML_READ_FAILED' satisfies ProcessErrorCode);
  }
}

/** Internal: carries an error of `beforeBatch` out of the transaction, so that it is not hidden. */
class BatchRefused extends Error {
  constructor(readonly refusal: ApiError) {
    super('BATCH_REFUSED');
  }
}

/**
 * A stored mail that may be processed now. The two ids never change once stored. `eml_path` only
 * changes to null, when the file is deleted at the end of its retention time.
 */
interface Target {
  mail: EmailMessageRow;
  emlPath: string;
  customerId: number;
  template: EmailTemplateRow;
}

interface Analysis {
  hasAttachment: boolean;
  filter: SourceFilterResult;
  /** Null when the filter skips the mail. */
  parsed: ParsedEmailV1 | null;
}

/** How many times a run starts over because the template changed while the mail was analysed. */
const MAX_RESTARTS = 3;
const REPROCESS_BATCH_SIZE = 500;

@Injectable()
export class EmailProcessService {
  private readonly logger = new AppLogger('EmailProcessService');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ENV) private readonly env: Env,
    private readonly templates: EmailTemplateService,
    private readonly chain: EmailChainService,
    private readonly customerConfig: CustomerConfigService,
    @Inject(EML_STORE) private readonly emlStore: EmlStore,
    @Inject(JOB_QUEUE) private readonly jobs: JobQueue,
  ) {}

  /**
   * Safe to repeat: the result does not depend on how often or in which order mails are processed.
   * Returns false when there was nothing to do (see `findTarget`), so nothing was written. Throws
   * `EmailFileMissingError` when the file is gone.
   */
  async process(emailId: number): Promise<boolean> {
    return this.withSafeErrors(emailId, async () => {
      for (let restarts = 0; restarts <= MAX_RESTARTS; restarts += 1) {
        const target = await this.findTarget(emailId, this.db);
        if (target === null) {
          return false;
        }
        // Outside the transaction: the customer lock must not wait for the file store.
        const analysis = await this.analyse(target);
        const saved = await this.save(target, analysis);
        if (saved !== 'TEMPLATE_CHANGED') {
          return saved === 'SAVED';
        }
      }
      throw new StepFailure('PROCESS_FAILED');
    });
  }

  /** The queue has given up on this mail. A mail that already has a result keeps it. */
  async markExhausted(emailId: number): Promise<void> {
    await this.withSafeErrors(emailId, async () => {
      const target = await this.findTarget(emailId, this.db);
      if (target === null) {
        return;
      }
      await this.db.transaction(async (tx) => {
        await this.lockCustomer(tx, target.customerId);
        const current = await this.findTarget(emailId, tx);
        if (current?.mail.state !== 'MOI') {
          return;
        }
        const now = new Date();
        await tx
          .update(emailMessages)
          .set({
            state: 'HANG_DOI_TAY',
            reason: 'LOI_HE_THONG',
            processed_at: now,
            first_processed_at: current.mail.first_processed_at ?? now,
            updated_at: now,
          })
          .where(eq(emailMessages.id, emailId));
      });
    });
  }

  /**
   * Queues the stored mails of one template received in `[from, to)`, until the template turns `OFF`.
   * Returns the number of these mails. A mail that already has a waiting job gets no second one.
   *
   * `beforeBatch` runs first in the transaction of every batch, so before the lock of the customer.
   * An `ApiError` from it stops the run and is thrown as it is; the batches before it stay queued.
   */
  async reprocess(
    range: { templateId: number; from: Date; to: Date },
    beforeBatch?: (tx: Db) => Promise<void>,
  ): Promise<number> {
    return this.withSafeErrors(null, async () => {
      const template = await this.templates.getById(range.templateId);
      if (template === null) {
        return 0;
      }
      let queued = 0;
      let lastId = 0;
      for (;;) {
        const ids = await this.db.transaction(async (tx) => {
          try {
            await beforeBatch?.(tx);
          } catch (err) {
            throw err instanceof ApiError ? new BatchRefused(err) : err;
          }
          // The same single lock as `setMode` and `ingest`: no mail stored after `OFF` gets a job.
          await this.lockCustomer(tx, template.customer_id);
          const current = await this.templates.getById(range.templateId, tx);
          return current === null || current.mode === 'OFF'
            ? []
            : this.queueBatch(tx, range, lastId);
        });
        queued += ids.length;
        lastId = ids.at(-1) ?? lastId;
        if (ids.length < REPROCESS_BATCH_SIZE) {
          return queued;
        }
      }
    });
  }

  private async queueBatch(
    tx: Db,
    range: { templateId: number; from: Date; to: Date },
    afterId: number,
  ): Promise<number[]> {
    const rows = await tx
      .select({ id: emailMessages.id })
      .from(emailMessages)
      .where(
        and(
          eq(emailMessages.template_id, range.templateId),
          gte(emailMessages.received_at, range.from),
          lt(emailMessages.received_at, range.to),
          isNotNull(emailMessages.eml_path),
          // BO_QUA as well: a wrong edit of the template may have skipped the mail.
          inArray(emailMessages.state, ['MOI', 'DA_PHAN_TICH', 'HANG_DOI_TAY', 'BO_QUA']),
          sql`${emailMessages.reason} IS DISTINCT FROM 'TU_CHOI_THU_CONG'`,
          gt(emailMessages.id, afterId),
        ),
      )
      .orderBy(asc(emailMessages.id))
      .limit(REPROCESS_BATCH_SIZE);
    for (const { id } of rows) {
      // `lockCustomer` serializes two runs of the same template.
      await this.jobs.enqueueEmailOnce(tx, id);
    }
    return rows.map(({ id }) => id);
  }

  /**
   * Only an error that holds nothing but its code leaves this service: a Drizzle error holds the SQL
   * and its parameters, and pg-boss stores `message` and `stack`.
   */
  private async withSafeErrors<T>(emailId: number | null, run: () => Promise<T>): Promise<T> {
    let code: ProcessErrorCode;
    let isFileMissing = false;
    try {
      return await run();
    } catch (err) {
      if (err instanceof BatchRefused) {
        throw err.refusal;
      }
      code = 'PROCESS_FAILED';
      if (err instanceof StepFailure) {
        ({ code, isFileMissing } = err);
      }
      const mail = emailId === null ? '' : `email_message.id=${emailId}, `;
      this.logger.warn(
        `Email processing failed (${mail}code=${code}, sqlstate=${loggableSqlState(err)})`,
      );
    }
    if (emailId !== null) {
      await this.recordFailure(emailId, code);
    }
    throw isFileMissing ? new EmailFileMissingError() : new Error(code);
  }

  /**
   * Runs after the transaction has been rolled back, so that the count is kept. A mail that a person
   * refused in the meantime stays as it is.
   */
  private async recordFailure(emailId: number, code: ProcessErrorCode): Promise<void> {
    try {
      await this.db
        .update(emailMessages)
        .set({
          retry_count: sql`${emailMessages.retry_count} + 1`,
          last_error: code,
          updated_at: new Date(),
        })
        .where(
          and(
            eq(emailMessages.id, emailId),
            sql`${emailMessages.reason} IS DISTINCT FROM 'TU_CHOI_THU_CONG'`,
          ),
        );
    } catch (err) {
      this.logger.warn(
        `Email failure not recorded (email_message.id=${emailId}, sqlstate=${loggableSqlState(err)})`,
      );
    }
  }

  private lockCustomer(tx: Db, customerId: number): Promise<void> {
    return acquireAdvisoryXactLock(tx, [ADVISORY_LOCKS.M5_EMAIL_CUSTOMER_NS, customerId]);
  }

  /** Null when there is nothing to do: no file, no template, template `OFF`, or refused by a person. */
  private async findTarget(emailId: number, tx: Db): Promise<Target | null> {
    const [mail] = await tx
      .select()
      .from(emailMessages)
      .where(eq(emailMessages.id, emailId))
      .limit(1);
    if (
      mail === undefined ||
      mail.eml_path === null ||
      mail.customer_id === null ||
      mail.template_id === null ||
      mail.reason === 'TU_CHOI_THU_CONG'
    ) {
      return null;
    }
    const template = await this.templates.getById(mail.template_id, tx);
    if (template === null || template.mode === 'OFF') {
      return null;
    }
    return { mail, emlPath: mail.eml_path, customerId: mail.customer_id, template };
  }

  private async analyse({ mail, emlPath, template }: Target): Promise<Analysis> {
    if (!isEmlKeyOf(emlPath, mail.gmail_message_id)) {
      throw new StepFailure('EML_READ_FAILED', true);
    }
    let raw: RawMail;
    try {
      raw = await readEml(await this.emlStore.get(emlPath, { maxBytes: MAX_STORED_EML_BYTES }));
    } catch (err) {
      throw new StepFailure('EML_READ_FAILED', err instanceof EmlStoreError && err.isMissing);
    }
    const { hasAttachment } = raw;
    try {
      const config = parserConfigFrom(template, {
        systemSenders: this.env.emailSystemSenders,
        // The D10 rules are read later, under the customer lock.
        reviewRules: [],
      });
      const filter = filterSource(raw.headers, config);
      if (filter.action === 'BO_QUA') {
        return { hasAttachment, filter, parsed: null };
      }
      const table = parseTableFields(raw.html, config.fields);
      const intro = parseIntro(introLines(raw.html));
      const parsed = toParsedEmail({
        subjectOk: filter.subjectOk,
        table,
        tower: parseTower(table.towerCell, table.problemLines),
        intro,
        faultName: resolveFaultName(table.problemFirstLine, intro),
      });
      return { hasAttachment, filter, parsed };
    } catch {
      throw new StepFailure('PARSE_FAILED');
    }
  }

  /** Nothing is written unless it returns `SAVED`. The template may have changed since `analysed`. */
  private async save(
    analysed: Target,
    analysis: Analysis,
  ): Promise<'SAVED' | 'NOTHING_TO_DO' | 'TEMPLATE_CHANGED'> {
    return this.db.transaction(async (tx) => {
      await this.lockCustomer(tx, analysed.customerId);
      const target = await this.findTarget(analysed.mail.id, tx);
      if (target === null) {
        return 'NOTHING_TO_DO';
      }
      if (target.template.version !== analysed.template.version) {
        return 'TEMPLATE_CHANGED';
      }

      const { mail, customerId } = target;
      const now = new Date();
      await this.saveOwn(tx, target, analysis, now);
      await this.chain.replay(tx, {
        customerId,
        emailId: mail.id,
        before: chainPointOf(mail),
        now,
      });
      return 'SAVED';
    });
  }

  /** Writes what this mail says on its own; `replay` then adds what its incident says. */
  private async saveOwn(
    tx: Db,
    { mail, customerId, template }: Target,
    { hasAttachment, filter, parsed: analysed }: Analysis,
    now: Date,
  ): Promise<void> {
    const parsed = analysed && (await this.withCustomerData(tx, customerId, analysed));
    const values = {
      ...this.ownResult(filter, parsed),
      parsed,
      reference_no: parsed?.reference_no ?? null,
      step: parsed?.step ?? null,
      fault_start_time: parsed?.fault_start_time ? new Date(parsed.fault_start_time) : null,
      equipment_id: parsed?.enrich?.equipment_id ?? null,
      head_email_id: null,
      // Null when the mail could not be read while it was stored.
      has_attachment: mail.has_attachment ?? hasAttachment,
      template_version: template.version,
      auth_result: filter.auth,
      processed_at: now,
      first_processed_at: mail.first_processed_at ?? now,
      last_error: null,
      updated_at: now,
    };
    await tx.update(emailMessages).set(values).where(eq(emailMessages.id, mail.id));
  }

  private ownResult(
    filter: SourceFilterResult,
    parsed: ParsedEmailV1 | null,
  ): Pick<EmailMessageRow, 'state' | 'reason' | 'lifecycle'> {
    if (parsed === null) {
      return { state: 'BO_QUA', reason: filter.reason, lifecycle: null };
    }
    const filterReason = filter.reason === 'XAC_THUC_THAT_BAI' ? filter.reason : null;
    const ownReason = ownQueueReason(incidentSourceOf(parsed));
    // A mail that failed DMARC never joins an incident, so it gets no lifecycle at all.
    const lifecycle = filterReason === null ? ownReason : null;
    const { state, reason } = trialStateOf({
      filterReason,
      ownReason,
      step: parsed.step,
      lifecycle,
      matchReason: parsed.match?.reason ?? null,
    });
    return { state, reason, lifecycle };
  }

  private async withCustomerData(
    tx: Db,
    customerId: number,
    parsed: ParsedEmailV1,
  ): Promise<ParsedEmailV1> {
    const rules = await this.customerConfig.getReviewRulesInTx(customerId, tx);
    const reviewed = {
      ...parsed,
      is_review_fault: matchesReviewRules(firstProblemLine(parsed), rules),
    };
    return isAssignment(parsed) ? this.chain.matchDevice(tx, customerId, reviewed) : reviewed;
  }
}
