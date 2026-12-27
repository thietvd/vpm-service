import { isDeepStrictEqual } from 'node:util';
import { Inject, Injectable } from '@nestjs/common';
import {
  checkRepeat,
  filterSource,
  incidentMailOf,
  introLines,
  matchesReviewRules,
  ownQueueReason,
  parseIntro,
  parserConfigFrom,
  parseTableFields,
  parseTower,
  readEml,
  replayIncident,
  resolveFaultName,
  trialStateOf,
  type Lifecycle,
  type PriorTicket,
  type RawMail,
  type SourceFilterResult,
} from '@vpm/email-parser';
import type { EmailLastError, ParsedEmailV1 } from '@vpm/shared';
import { and, asc, eq, gt, gte, inArray, isNotNull, lt, ne, sql } from 'drizzle-orm';
import { ApiError } from '../../../common/errors.js';
import { AppLogger } from '../../../common/mask-pii.js';
import { ENV, type Env } from '../../../config/env.js';
import type { Db } from '../../../db/client.js';
import { DB } from '../../../db/db.module.js';
import { acquireAdvisoryXactLock, ADVISORY_LOCKS } from '../../../db/pg-utils.js';
import { JOB_QUEUE, type JobQueue } from '../../../jobs/job-queue.js';
import { EML_STORE, type EmlStore } from '../../../storage/eml-store.js';
import { CustomerConfigService } from '../../m2-customers/customer-config.service.js';
import { loggableSqlState } from './email-ingest.service.js';
import { EmailMatchService } from './email-match.service.js';
import { EmailTemplateService } from './email-template.service.js';
import {
  firstProblemLine,
  incidentSourceOf,
  isAssignment,
  NO_REPEAT,
  toParsedEmail,
  toStoredRepeat,
} from './parsed-email.js';
import {
  emailMessages,
  emailTemplates,
  type EmailMessageRow,
  type EmailTemplateRow,
} from './schema.js';

type ProcessErrorCode = Extract<
  EmailLastError,
  'EML_READ_FAILED' | 'PARSE_FAILED' | 'PROCESS_FAILED'
>;

/** Internal: which step failed. It never keeps the original error, which may hold the mail. */
class StepFailure extends Error {
  constructor(readonly code: ProcessErrorCode) {
    super(code);
  }
}

/** Internal: carries an error of `beforeBatch` out of the transaction, so that it is not hidden. */
class BatchRefused extends Error {
  constructor(readonly refusal: ApiError) {
    super('BATCH_REFUSED');
  }
}

/** A stored mail that may be processed now. `eml_path` and the two ids never change once stored. */
interface Target {
  mail: EmailMessageRow;
  emlPath: string;
  customerId: number;
  template: EmailTemplateRow;
}

interface Analysis {
  filter: SourceFilterResult;
  /** Null when the filter skips the mail. */
  parsed: ParsedEmailV1 | null;
}

/** Everything about one mail that a repeat warning depends on. */
interface RepeatPoint extends PriorTicket {
  equipmentId: number;
}

interface PointChange {
  id: number;
  before: RepeatPoint | null;
  after: RepeatPoint | null;
}

/** How many times a run starts over because the template changed while the mail was analysed. */
const MAX_RESTARTS = 3;
const REPROCESS_BATCH_SIZE = 500;

/** Null when the mail takes no part in the repeat warnings. */
function repeatPointOf(mail: EmailMessageRow): RepeatPoint | null {
  const { parsed, equipment_id: equipmentId, reference_no: referenceNo } = mail;
  const faultStartTime = parsed?.fault_start_time ?? null;
  if (
    mail.lifecycle !== 'TAO_MOI' ||
    mail.state !== 'DA_PHAN_TICH' ||
    parsed === null ||
    equipmentId === null ||
    referenceNo === null ||
    faultStartTime === null
  ) {
    return null;
  }
  return { equipmentId, referenceNo, faultStartTime, problemFirstLine: firstProblemLine(parsed) };
}

/** Same order as `replayIncident`. PostgreSQL would compare the ids by its own collation. */
function byArrival(a: EmailMessageRow, b: EmailMessageRow): number {
  return (
    a.received_at.getTime() - b.received_at.getTime() ||
    (a.gmail_message_id < b.gmail_message_id ? -1 : a.gmail_message_id > b.gmail_message_id ? 1 : 0)
  );
}

@Injectable()
export class EmailProcessService {
  private readonly logger = new AppLogger('EmailProcessService');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ENV) private readonly env: Env,
    private readonly templates: EmailTemplateService,
    private readonly matcher: EmailMatchService,
    private readonly customerConfig: CustomerConfigService,
    @Inject(EML_STORE) private readonly emlStore: EmlStore,
    @Inject(JOB_QUEUE) private readonly jobs: JobQueue,
  ) {}

  /** Safe to repeat: the result does not depend on how often or in which order mails are processed. */
  async process(emailId: number): Promise<void> {
    await this.withSafeErrors(emailId, async () => {
      for (let restarts = 0; restarts <= MAX_RESTARTS; restarts += 1) {
        const target = await this.findTarget(emailId, this.db);
        if (target === null) {
          return;
        }
        // Outside the transaction: the customer lock must not wait for the file store.
        const analysis = await this.analyse(target);
        if (await this.save(target, analysis)) {
          return;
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
   * Returns the number of jobs.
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
      await this.jobs.enqueueEmail(tx, id);
    }
    return rows.map(({ id }) => id);
  }

  /**
   * Only an error that holds nothing but its code leaves this service: a Drizzle error holds the SQL
   * and its parameters, and pg-boss stores `message` and `stack`.
   */
  private async withSafeErrors<T>(emailId: number | null, run: () => Promise<T>): Promise<T> {
    let code: ProcessErrorCode;
    try {
      return await run();
    } catch (err) {
      if (err instanceof BatchRefused) {
        throw err.refusal;
      }
      code = err instanceof StepFailure ? err.code : 'PROCESS_FAILED';
      const mail = emailId === null ? '' : `email_message.id=${emailId}, `;
      this.logger.warn(
        `Email processing failed (${mail}code=${code}, sqlstate=${loggableSqlState(err)})`,
      );
    }
    if (emailId !== null) {
      await this.recordFailure(emailId, code);
    }
    throw new Error(code);
  }

  /** Runs after the transaction has been rolled back, so that the count is kept. */
  private async recordFailure(emailId: number, code: ProcessErrorCode): Promise<void> {
    try {
      await this.db
        .update(emailMessages)
        .set({
          retry_count: sql`${emailMessages.retry_count} + 1`,
          last_error: code,
          updated_at: new Date(),
        })
        .where(eq(emailMessages.id, emailId));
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

  private async analyse({ emlPath, template }: Target): Promise<Analysis> {
    let raw: RawMail;
    try {
      raw = await readEml(await this.emlStore.get(emlPath));
    } catch {
      throw new StepFailure('EML_READ_FAILED');
    }
    try {
      const config = parserConfigFrom(template, {
        systemSenders: this.env.emailSystemSenders,
        // The D10 rules are read later, under the customer lock.
        reviewRules: [],
      });
      const filter = filterSource(raw.headers, config);
      if (filter.action === 'BO_QUA') {
        return { filter, parsed: null };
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
      return { filter, parsed };
    } catch {
      throw new StepFailure('PARSE_FAILED');
    }
  }

  /** Returns false, with nothing written, when the template changed since `analysed` was read. */
  private async save(analysed: Target, analysis: Analysis): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      await this.lockCustomer(tx, analysed.customerId);
      const target = await this.findTarget(analysed.mail.id, tx);
      if (target === null) {
        return true;
      }
      if (target.template.version !== analysed.template.version) {
        return false;
      }

      const { mail, customerId, template } = target;
      const now = new Date();
      const own = await this.saveOwn(tx, target, analysis, now);

      const changes = new Map<number, PointChange>([
        [mail.id, { id: mail.id, before: repeatPointOf(mail), after: repeatPointOf(own) }],
      ]);
      // The old code too: the mail may have left that incident.
      for (const referenceNo of new Set([mail.reference_no, own.reference_no])) {
        if (referenceNo === null) {
          continue;
        }
        for (const change of await this.replayChain(tx, customerId, referenceNo, mail.id, now)) {
          // The first `before` is the one from before this run.
          const before = changes.has(change.id) ? changes.get(change.id)!.before : change.before;
          changes.set(change.id, { ...change, before });
        }
      }

      const points = [...changes.values()].flatMap(({ id, before, after }) =>
        // `saveOwn` has just reset the warning of this mail, so it is always computed again.
        id !== mail.id && isDeepStrictEqual(before, after) ? [] : [before, after],
      );
      const changed = points.filter((point) => point !== null);
      if (changed.length > 0) {
        const reach = await this.widestWindow(tx, customerId, template);
        for (const point of changed) {
          await this.refreshRepeats(tx, customerId, point, reach, now);
        }
      }
      return true;
    });
  }

  /** Writes what this mail says on its own; `replayChain` then adds what its incident says. */
  private async saveOwn(
    tx: Db,
    { mail, customerId, template }: Target,
    { filter, parsed: analysed }: Analysis,
    now: Date,
  ): Promise<EmailMessageRow> {
    const parsed = analysed && (await this.withCustomerData(tx, customerId, analysed));
    const values = {
      ...this.ownResult(filter, parsed),
      parsed,
      reference_no: parsed?.reference_no ?? null,
      step: parsed?.step ?? null,
      fault_start_time: parsed?.fault_start_time ? new Date(parsed.fault_start_time) : null,
      equipment_id: parsed?.enrich?.equipment_id ?? null,
      head_email_id: null,
      template_version: template.version,
      auth_result: filter.auth,
      processed_at: now,
      first_processed_at: mail.first_processed_at ?? now,
      last_error: null,
      updated_at: now,
    };
    await tx.update(emailMessages).set(values).where(eq(emailMessages.id, mail.id));
    return { ...mail, ...values };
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
    return isAssignment(parsed) ? this.matchDevice(tx, customerId, reviewed) : reviewed;
  }

  private async matchDevice(
    tx: Db,
    customerId: number,
    parsed: ParsedEmailV1,
  ): Promise<ParsedEmailV1> {
    if (parsed.terminal_no === null) {
      return parsed;
    }
    const outcome = await this.matcher.match(tx, {
      customerId,
      terminalNo: parsed.terminal_no,
      contacts: parsed.contacts,
    });
    return { ...parsed, ...outcome };
  }

  /**
   * K5: computes the whole incident again and writes the mails whose result changed, so the order in
   * which mails are processed does not matter. Returns the mails it wrote.
   */
  private async replayChain(
    tx: Db,
    customerId: number,
    referenceNo: string,
    ownId: number,
    now: Date,
  ): Promise<PointChange[]> {
    const rows = await tx
      .select()
      .from(emailMessages)
      .where(
        and(
          eq(emailMessages.customer_id, customerId),
          eq(emailMessages.reference_no, referenceNo),
          isNotNull(emailMessages.parsed),
          ne(emailMessages.state, 'BO_QUA'),
          sql`${emailMessages.reason} IS DISTINCT FROM 'XAC_THUC_THAT_BAI'`,
        ),
      );

    const mails: { row: EmailMessageRow; parsed: ParsedEmailV1 }[] = [];
    for (const row of rows) {
      if (row.parsed !== null) {
        // A device that matched is kept: its code may have changed since then.
        const retry = row.id !== ownId && (row.parsed.match?.reason ?? null) !== null;
        const parsed = retry ? await this.matchDevice(tx, customerId, row.parsed) : row.parsed;
        mails.push({ row, parsed });
      }
    }

    const steps = replayIncident(
      mails.flatMap(({ row, parsed }) => {
        const mail = incidentMailOf(incidentSourceOf(parsed), parsed.tower.tower_key, {
          key: row.gmail_message_id,
          receivedAt: row.received_at.getTime(),
          headerDate: row.header_date?.getTime() ?? null,
          isReviewFault: parsed.is_review_fault,
          blocked: (parsed.match?.reason ?? null) !== null,
        });
        return mail === null ? [] : [mail];
      }),
    );
    const stepByKey = new Map(steps.map((step) => [step.key, step]));
    const idByKey = new Map(rows.map((row) => [row.gmail_message_id, row.id]));

    const changes: PointChange[] = [];
    for (const { row, parsed } of mails) {
      const step = stepByKey.get(row.gmail_message_id);
      const ownReason = ownQueueReason(incidentSourceOf(parsed));
      // A mail with an unknown step carries the code but is not part of the incident.
      const lifecycle: Lifecycle | null = step?.lifecycle ?? ownReason;
      const headKey = step?.headKey ?? null;
      const next: EmailMessageRow = {
        ...row,
        ...trialStateOf({
          filterReason: null,
          ownReason,
          step: parsed.step,
          lifecycle,
          matchReason: parsed.match?.reason ?? null,
        }),
        lifecycle,
        head_email_id: headKey === null ? null : (idByKey.get(headKey) ?? null),
        equipment_id: parsed.enrich?.equipment_id ?? null,
        parsed: { ...parsed, after_close: step?.afterClose ?? false },
      };
      const after = repeatPointOf(next);
      if (after === null && next.parsed !== null) {
        next.parsed = { ...next.parsed, repeat: NO_REPEAT };
      }
      // Not by JSON text: PostgreSQL changes the key order of `jsonb`.
      if (isDeepStrictEqual(next, row)) {
        continue;
      }
      await tx
        .update(emailMessages)
        .set({
          state: next.state,
          reason: next.reason,
          lifecycle: next.lifecycle,
          head_email_id: next.head_email_id,
          equipment_id: next.equipment_id,
          parsed: next.parsed,
          updated_at: now,
        })
        .where(eq(emailMessages.id, row.id));
      changes.push({ id: row.id, before: repeatPointOf(row), after });
    }
    return changes;
  }

  /** The widest repeat window, in hours, of the templates of one customer. */
  private async widestWindow(tx: Db, customerId: number, own: EmailTemplateRow): Promise<number> {
    const rows = await tx
      .select({ options: emailTemplates.options })
      .from(emailTemplates)
      .where(eq(emailTemplates.customer_id, customerId));
    return Math.max(
      own.options.repeat_window_hours,
      ...rows.map(({ options }) => options.repeat_window_hours),
    );
  }

  /**
   * Computes the repeat warning (D20) of every mail of one device that `around` can affect. Each mail
   * uses the window of its own template, so `reach` must be the widest window of the customer.
   */
  private async refreshRepeats(
    tx: Db,
    customerId: number,
    around: RepeatPoint,
    reach: number,
    now: Date,
  ): Promise<void> {
    const near = (hours: number) => {
      const start = sql`${around.faultStartTime}::timestamptz`;
      const margin = sql`make_interval(hours => ${hours}::int)`;
      return sql`${emailMessages.fault_start_time} BETWEEN ${start} - ${margin} AND ${start} + ${margin}`;
    };
    const loaded = await tx
      .select({
        mail: emailMessages,
        options: emailTemplates.options,
        affected: sql<boolean>`${near(reach)}`,
      })
      .from(emailMessages)
      .innerJoin(emailTemplates, eq(emailMessages.template_id, emailTemplates.id))
      .where(
        and(
          eq(emailMessages.customer_id, customerId),
          eq(emailMessages.equipment_id, around.equipmentId),
          eq(emailMessages.lifecycle, 'TAO_MOI'),
          eq(emailMessages.state, 'DA_PHAN_TICH'),
          // Twice as far: a mail at the edge compares with mails one more window away.
          near(2 * reach),
        ),
      );
    loaded.sort((a, b) => byArrival(a.mail, b.mail));

    const earlier: RepeatPoint[] = [];
    for (const { mail, options, affected } of loaded) {
      const point = repeatPointOf(mail);
      if (point === null || mail.parsed === null) {
        continue;
      }
      if (affected) {
        const repeat = toStoredRepeat(checkRepeat(point, earlier, options.repeat_window_hours));
        if (!isDeepStrictEqual(repeat, mail.parsed.repeat)) {
          await tx
            .update(emailMessages)
            .set({ parsed: { ...mail.parsed, repeat }, updated_at: now })
            .where(eq(emailMessages.id, mail.id));
        }
      }
      earlier.push(point);
    }
  }
}
