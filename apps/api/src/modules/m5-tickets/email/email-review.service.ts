import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Inject, Injectable } from '@nestjs/common';
import {
  readingHashInput,
  REQUIRED_REVIEW_FIELDS,
  REVIEW_FIELDS,
  REVIEW_LINES,
  REVIEW_TARGET,
  toVnIso,
  vnDayRange,
  type EmailReviewItemDto,
  type EmailReviewSummaryDto,
  type EmailReviewSummaryQuery,
  type ListEmailReviewsQuery,
  type ManualQueueReason,
  type Page,
  type ReviewField,
  type ReviewLine,
  type ReviewStatus,
  type SaveEmailReviewInput,
} from '@vpm/shared';
import { and, desc, eq, gte, inArray, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { ApiError } from '../../../common/errors.js';
import { assertBaseVersion } from '../../../common/record-version.js';
import type { WriteCaller } from '../../../common/request-context.js';
import type { Db } from '../../../db/client.js';
import { DB } from '../../../db/db.module.js';
import { acquireAdvisoryXactLock, ADVISORY_LOCKS } from '../../../db/pg-utils.js';
import { auditDiff } from '../../m1-platform/core/audit-diff.js';
import { AuditService } from '../../m1-platform/core/audit.service.js';
import { CallerVerificationService } from '../../m1-platform/core/caller-verification.service.js';
import { inScope, ScopeService, type UserScope } from '../../m1-platform/core/scope.service.js';
import { UsersService } from '../../m1-platform/users.service.js';
import { EquipmentScopeService } from '../../m3-equipment/equipment-scope.service.js';
import { assertStorable, stateNotAllowed } from './email-action.service.js';
import { EmailQueryService, notFound } from './email-query.service.js';
import { withSafeErrors } from './email-template.service.js';
import { EmailVisibilityService } from './email-visibility.service.js';
import { emailMessages, emailReviews, type EmailReviewRow } from './schema.js';

const m = emailMessages;
/** The first assignment of the incident, which `visibleCondition` needs. */
const h = alias(emailMessages, 'h');

/** The status depends on the hash, so every mail of the period is read before a page is cut. */
export const REVIEW_MAX_MAILS = 5_000;

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_PERIOD_DAYS = 7;

const DEVICE_NOT_FOUND: ManualQueueReason[] = [
  'KHONG_TIM_THAY_THIET_BI',
  'NHIEU_THIET_BI',
  'KHAC_KHACH_HANG',
];

const vnDay = (date: Date) => toVnIso(date).slice(0, 10);

/** The days of the query, or the last seven days at `+07:00`, today included. */
function periodOf(
  query: { from?: string | undefined; to?: string | undefined },
  now: Date,
): { from: string; to: string } {
  return query.from !== undefined && query.to !== undefined
    ? { from: query.from, to: query.to }
    : {
        from: vnDay(new Date(now.getTime() - (DEFAULT_PERIOD_DAYS - 1) * DAY_MS)),
        to: vnDay(now),
      };
}

function receivedIn(period: { from: string; to: string }): SQL | undefined {
  const { from, to } = vnDayRange(period);
  return and(gte(m.received_at, from), lt(m.received_at, to));
}

const isAssignment = inArray(m.step, ['Assigned', 'In Progress']);
const equipmentLine = sql<string | null>`${m.parsed} #>> '{enrich,equipment_line}'`;

/** An analysed assignment whose device, as the machine matched it, is of one of these lines. */
function isReviewable(lines: readonly ReviewLine[]): SQL | undefined {
  return and(eq(m.state, 'DA_PHAN_TICH'), isAssignment, inArray(equipmentLine, [...lines]));
}

/** Like `isReviewable`, but the catalogue gives no line for the device. */
const hasUnknownLine = and(
  eq(m.state, 'DA_PHAN_TICH'),
  isAssignment,
  sql`jsonb_typeof(${m.parsed} -> 'enrich') = 'object'`,
  sql`${equipmentLine} IS NULL`,
);

/** A CHECK allows these reasons in this state only. The state is here for the index on it. */
const isUnmatched = and(
  eq(m.state, 'HANG_DOI_TAY'),
  isAssignment,
  inArray(m.reason, DEVICE_NOT_FOUND),
);

type Reading = EmailReviewItemDto['reading'];

/** Only what the review needs: `parsed` also holds the whole text of the mail. */
const READING_COLUMNS = {
  id: m.id,
  reference_no: sql<string | null>`${m.parsed} ->> 'reference_no'`,
  equipment_id: m.equipment_id,
  fault_start_time: sql<string | null>`${m.parsed} ->> 'fault_start_time'`,
  fault_description: sql<string>`${m.parsed} ->> 'fault_description'`,
  tower: sql<Reading['tower']>`${m.parsed} #>> '{tower,tower}'`,
  tower_inferred: sql<boolean>`(${m.parsed} #>> '{tower,tower_inferred}')::boolean`,
  contact: sql<Reading['contact']>`${m.parsed} #> '{enrich,contact}'`,
  lifecycle: m.lifecycle,
  review: emailReviews,
};

interface ReadingRow extends Omit<Reading, 'equipment'> {
  id: number;
  equipment_id: number | null;
  review: EmailReviewRow | null;
}

const hashOf = (row: ReadingRow): string =>
  createHash('sha256')
    .update(
      readingHashInput({
        ...row,
        equipment: row.equipment_id === null ? null : { id: row.equipment_id },
      }),
    )
    .digest('hex');

function statusOf(row: ReadingRow): ReviewStatus {
  if (row.review === null) {
    return 'TODO';
  }
  return row.review.reading_hash === hashOf(row) ? 'DONE' : 'STALE';
}

/** In the order of `REVIEW_FIELDS`, which `jsonb` does not keep. */
function inFieldOrder(correct: Record<ReviewField, boolean>): Record<ReviewField, boolean> {
  return Object.fromEntries(REVIEW_FIELDS.map((field) => [field, correct[field]])) as Record<
    ReviewField,
    boolean
  >;
}

type ReviewContent = Pick<EmailReviewRow, 'reading_hash' | 'correct' | 'note'>;

const contentOf = ({ reading_hash, correct, note }: ReviewContent): ReviewContent => ({
  reading_hash,
  correct: inFieldOrder(correct),
  note,
});

/** People compare what the machine read with the mail (D28, D39). Nothing here changes a mail. */
@Injectable()
export class EmailReviewService {
  /** A test lowers it. */
  maxMails = REVIEW_MAX_MAILS;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly callerVerification: CallerVerificationService,
    private readonly scopeService: ScopeService,
    private readonly auditService: AuditService,
    private readonly usersService: UsersService,
    private readonly equipmentScope: EquipmentScopeService,
    private readonly visibility: EmailVisibilityService,
    private readonly emailQuery: EmailQueryService,
  ) {}

  /** Newest first. */
  async list(
    query: ListEmailReviewsQuery,
    caller: WriteCaller,
    now = new Date(),
  ): Promise<Page<EmailReviewItemDto>> {
    return this.emailQuery.inReadTx(caller, async (tx, scope) => {
      const mails = await this.readReviewable(query.line, periodOf(query, now), scope, tx);
      const rows = mails.filter((row) => statusOf(row) === query.status);
      const start = (query.page - 1) * query.page_size;
      return {
        total: rows.length,
        items: await this.toItems(rows.slice(start, start + query.page_size), tx),
      };
    });
  }

  async summary(
    query: EmailReviewSummaryQuery,
    caller: WriteCaller,
    now = new Date(),
  ): Promise<EmailReviewSummaryDto> {
    return this.emailQuery.inReadTx(caller, async (tx, scope) => {
      const period = periodOf(query, now);
      const received = receivedIn(period);
      const mails = await this.readReviewable(query.line, period, scope, tx);
      const statuses = mails.map(statusOf);
      const countOf = (status: ReviewStatus) => statuses.filter((one) => one === status).length;
      const answers = mails.flatMap((row, index) =>
        row.review !== null && statuses[index] === 'DONE' ? [row.review.correct] : [],
      );
      const required: readonly ReviewField[] = REQUIRED_REVIEW_FIELDS;
      const fields = REVIEW_FIELDS.map((field) => {
        const correct = answers.filter((answer) => answer[field]).length;
        return {
          field,
          required: required.includes(field),
          correct,
          wrong: answers.length - correct,
          rate: answers.length === 0 ? null : correct / answers.length,
        };
      });
      return {
        line: query.line,
        ...period,
        total: mails.length,
        reviewed: answers.length,
        stale: countOf('STALE'),
        unreviewed: countOf('TODO'),
        unmatched: await this.countVisible(and(isUnmatched, received), scope, tx),
        unknown_line: await this.countNeverReviewed(and(hasUnknownLine, received), scope, tx),
        fields,
        meets_target:
          answers.length === 0
            ? null
            : fields.every((field) => !field.required || (field.rate ?? 0) >= REVIEW_TARGET),
      };
    });
  }

  async save(
    emailId: number,
    input: SaveEmailReviewInput,
    caller: WriteCaller,
  ): Promise<EmailReviewItemDto> {
    return withSafeErrors(async () => {
      assertStorable({ note: input.note });
      return this.callerVerification.runAdminTx(this.db, async (tx) => {
        const { callerScope } = await this.callerVerification.verifyWriterInTx(
          tx,
          caller,
          'email.handle',
        );
        const found = await this.requireInScope(emailId, callerScope, tx);
        if (found.customer_id === null) {
          // Such a mail was never analysed, so it has no review and no lock to take.
          assertBaseVersion('Email review', input.base_version, 0);
          throw stateNotAllowed();
        }
        await acquireAdvisoryXactLock(tx, [ADVISORY_LOCKS.M5_EMAIL_CUSTOMER_NS, found.customer_id]);

        // The mail, its review, the station of its device and the scope may all have changed during
        // the wait. One statement reads them, so they are of one moment.
        const scope = await this.scopeService.forUser(caller.userId, tx);
        const { customer_id, is_reviewable, ...row } = await this.requireInScope(
          emailId,
          scope,
          tx,
        );
        assertBaseVersion('Email review', input.base_version, row.review?.version ?? 0);
        // The lock of another customer protects nothing here.
        if (customer_id !== found.customer_id || is_reviewable !== true) {
          throw stateNotAllowed();
        }
        if (input.reading_hash !== hashOf(row)) {
          throw new ApiError(409, 'EMAIL_READING_CHANGED', 'The reading of the email has changed');
        }

        const review = await this.write(row, input, caller, tx);
        const [item] = await this.toItems([{ ...row, review }], tx);
        // M3 does not take the lock of the customer, so the device may just have left the scope.
        // The error undoes the change, as if the device had left before it.
        const device = item!.email.equipment;
        if (device && !inScope(scope, device.station.id)) {
          throw notFound();
        }
        return item!;
      });
    });
  }

  /** Returns the review as it is stored after the call. The caller holds the customer lock. */
  private async write(
    { id, review: before }: ReadingRow,
    input: SaveEmailReviewInput,
    caller: WriteCaller,
    tx: Db,
  ): Promise<EmailReviewRow> {
    const content = contentOf(input);
    // `reading_hash` is a part of the content: the same answers for a new reading are a new review.
    if (before !== null && isDeepStrictEqual(contentOf(before), content)) {
      return before;
    }
    const now = new Date();
    const values = {
      ...content,
      version: (before?.version ?? 0) + 1,
      reviewed_by: caller.userId,
      reviewed_at: now,
      updated_at: now,
    };
    const [saved] =
      before === null
        ? await tx
            .insert(emailReviews)
            .values({ email_id: id, ...values, created_at: now })
            .returning()
        : await tx
            .update(emailReviews)
            .set(values)
            .where(eq(emailReviews.email_id, id))
            .returning();
    if (!saved) {
      throw new Error('EMAIL_REVIEW_GONE');
    }
    await this.auditService.write(
      tx,
      caller.actor,
      auditDiff('email_review', id, before && { ...contentOf(before) }, content, {
        // The hash is made from a phone number, among other values, and the log has more readers.
        secretFields: ['reading_hash', 'note'],
      }),
    );
    return saved;
  }

  /**
   * Who may see the reading of a mail. `enrich` holds the contact that was looked up for the station
   * where the device was then. So it needs that station and the one where the matched device is now,
   * like `visibleParsed` in `EmailQueryService`: a device chosen by hand can make the mail itself
   * visible to more people. An `enrich` without a station is only for someone who sees all of them.
   * The contact cannot be left out instead: it is a part of the hash.
   */
  private visibleReading(scope: UserScope): SQL | undefined {
    if (scope.allStations) {
      return undefined;
    }
    const hasNoEnrich = sql`COALESCE(jsonb_typeof(${m.parsed} -> 'enrich'), 'null') = 'null'`;
    const isAtStationNow = this.equipmentScope.inStations(sql`${m.equipment_id}`, scope.stationIds);
    const wasAtStationThen =
      scope.stationIds.length === 0
        ? sql`false`
        : inArray(sql`${m.parsed} #>> '{enrich,station_id}'`, scope.stationIds.map(String));
    return and(
      this.visibility.visibleCondition(scope, m, h),
      or(hasNoEnrich, and(isAtStationNow, wasAtStationThen)),
    );
  }

  /** The same 404 for a mail that does not exist and for one outside the scope. */
  private async requireInScope(id: number, scope: UserScope, tx: Db) {
    const [row] = await tx
      .select({
        ...READING_COLUMNS,
        customer_id: m.customer_id,
        is_reviewable: sql<boolean | null>`(${isReviewable(REVIEW_LINES)})`,
      })
      .from(m)
      .leftJoin(h, eq(h.id, m.head_email_id))
      .leftJoin(emailReviews, eq(emailReviews.email_id, m.id))
      .where(and(eq(m.id, id), this.visibleReading(scope)))
      .limit(1);
    if (!row) {
      throw notFound();
    }
    return row;
  }

  /** Every mail of the period that has to be reviewed, newest first; 422 when there are too many. */
  private async readReviewable(
    line: ReviewLine,
    period: { from: string; to: string },
    scope: UserScope,
    tx: Db,
  ): Promise<ReadingRow[]> {
    const rows = await tx
      .select(READING_COLUMNS)
      .from(m)
      .leftJoin(h, eq(h.id, m.head_email_id))
      .leftJoin(emailReviews, eq(emailReviews.email_id, m.id))
      .where(and(isReviewable([line]), receivedIn(period), this.visibleReading(scope)))
      .orderBy(desc(m.received_at), desc(m.id))
      .limit(this.maxMails + 1);
    if (rows.length > this.maxMails) {
      throw new ApiError(
        422,
        'EMAIL_REVIEW_RANGE_TOO_LARGE',
        `The period has more than ${this.maxMails} emails to review`,
      );
    }
    return rows;
  }

  /** Every matching mail visible to the caller, including ones that already have a review (Q10). */
  private async countVisible(where: SQL | undefined, scope: UserScope, tx: Db): Promise<number> {
    const [row] = await tx
      .select({ total: sql<number>`COUNT(*)::int` })
      .from(m)
      .leftJoin(h, eq(h.id, m.head_email_id))
      .where(and(where, this.visibleReading(scope)));
    return row?.total ?? 0;
  }

  /** A mail that already has a review is not counted here when its device later loses its line. */
  private async countNeverReviewed(
    where: SQL | undefined,
    scope: UserScope,
    tx: Db,
  ): Promise<number> {
    const [row] = await tx
      .select({ total: sql<number>`COUNT(*)::int` })
      .from(m)
      .leftJoin(h, eq(h.id, m.head_email_id))
      .leftJoin(emailReviews, eq(emailReviews.email_id, m.id))
      .where(and(where, isNull(emailReviews.email_id), this.visibleReading(scope)));
    return row?.total ?? 0;
  }

  /** `rows` must already be limited to the mails that the reader may see. */
  private async toItems(rows: readonly ReadingRow[], tx: Db): Promise<EmailReviewItemDto[]> {
    const emails = await this.emailQuery.findItemsByIds(
      rows.map((row) => row.id),
      tx,
    );
    const people = await this.usersService.findNamesByIds(
      rows.flatMap((row) => row.review?.reviewed_by ?? []),
      tx,
    );
    const emailById = new Map(emails.map((email) => [email.id, email]));
    const personById = new Map(people.map((person) => [person.id, person]));

    return rows.map((row) => {
      const email = emailById.get(row.id);
      if (!email) {
        throw new Error('EMAIL_MESSAGE_GONE');
      }
      // The device of an analysed mail is the one it matched. It is read once for both places: M3 may
      // move it between two reads, and the answer would name two stations.
      const equipment = row.equipment_id === null ? null : email.equipment;
      if (equipment && equipment.id !== row.equipment_id) {
        throw new Error('EMAIL_DEVICE_CHANGED');
      }
      const { contact, review } = row;
      return {
        email,
        reading: {
          reference_no: row.reference_no,
          equipment,
          fault_start_time: row.fault_start_time && toVnIso(new Date(row.fault_start_time)),
          fault_description: row.fault_description,
          tower: row.tower,
          tower_inferred: row.tower_inferred,
          contact: contact && {
            name: contact.name,
            phone: contact.phone,
            source: contact.source,
          },
          lifecycle: row.lifecycle,
        },
        reading_hash: hashOf(row),
        review: review && {
          version: review.version,
          stale: statusOf(row) === 'STALE',
          correct: inFieldOrder(review.correct),
          note: review.note,
          reviewed_by: personById.get(review.reviewed_by) ?? null,
          reviewed_at: toVnIso(review.reviewed_at),
        },
      };
    });
  }
}
