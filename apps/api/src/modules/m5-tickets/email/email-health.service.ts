import { Inject, Injectable } from '@nestjs/common';
import { toVnIso, type EmailHealthDto } from '@vpm/shared';
import {
  and,
  asc,
  between,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  max,
  ne,
  notInArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { ApiError } from '../../../common/errors.js';
import type { WriteCaller } from '../../../common/request-context.js';
import type { Db } from '../../../db/client.js';
import { DB } from '../../../db/db.module.js';
import { PermissionService } from '../../m1-platform/core/permission.service.js';
import { SessionService } from '../../m1-platform/core/session.service.js';
import { EmailAlertService } from './email-alert.service.js';
import { withSafeErrors } from './email-template.service.js';
import { MailSourceStateService } from './mail-source-state.service.js';
import { emailMessages, emailTemplates } from './schema.js';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Design §13. */
const MAX_QUEUE_RATE_PERCENT = 5;

const { state, reason, received_at, first_processed_at, manual_edit } = emailMessages;

const isQueued = eq(state, 'HANG_DOI_TAY');
const isWaiting = and(isQueued, isNull(manual_edit));
const isIgnoredByPerson = eq(reason, 'TU_CHOI_THU_CONG');
const isProcessed = and(
  notInArray(state, ['MOI', 'LOI']),
  or(ne(state, 'BO_QUA'), isIgnoredByPerson),
);
const hasDelay = and(ne(state, 'BO_QUA'), isNotNull(first_processed_at));
/** The clock of the mailbox may run ahead of ours, which is not a negative delay. */
const delayMs = sql`greatest(extract(epoch FROM ${first_processed_at} - ${received_at}) * 1000, 0)::double precision`;

const countWhere = (condition: SQL | undefined) =>
  sql<unknown>`count(*) FILTER (WHERE ${condition})`;
const delayPercentile = (fraction: 0.5 | 0.99) =>
  sql<unknown>`percentile_cont(${sql.raw(String(fraction))}) WITHIN GROUP (ORDER BY ${delayMs}) FILTER (WHERE ${hasDelay})`;

/** Both ends count. */
const receivedInLastDay = (now: Date) =>
  between(received_at, new Date(now.getTime() - DAY_MS), now);

/** The driver may send a `bigint` or a `double precision` as text. */
function toNumber(value: unknown): number | null {
  return value === null ? null : Number(value);
}

const toCount = (value: unknown): number => toNumber(value) ?? 0;

function toWholeMs(value: unknown): number | null {
  const ms = toNumber(value);
  return ms === null ? null : Math.round(ms);
}

const toNullableIso = (date: Date | null): string | null => (date === null ? null : toVnIso(date));

/** The numbers of the monitoring screen `EM-05`. The number of queries does not depend on the data. */
@Injectable()
export class EmailHealthService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly sessionService: SessionService,
    private readonly permissionService: PermissionService,
    private readonly alerts: EmailAlertService,
    private readonly mailSourceState: MailSourceStateService,
  ) {}

  async get(caller: WriteCaller, at: Date = new Date()): Promise<EmailHealthDto> {
    // `toVnIso` stops at the second. Without this, `generated_at` is not the end of the 24 hours.
    const now = new Date(Math.floor(at.getTime() / 1000) * 1000);
    return withSafeErrors(() =>
      this.db.transaction(
        async (tx) => {
          // In the same snapshot as the numbers: the session or right may be gone since the guard ran.
          if (!(await this.sessionService.isLiveById(caller.sessionId, caller.userId, tx))) {
            throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
          }
          const permissions = await this.permissionService.permissionsOf(caller.userId, tx);
          if (!permissions.includes('email_template.manage')) {
            throw new ApiError(403, 'FORBIDDEN', 'Insufficient permissions');
          }
          const sourceState = await this.mailSourceState.get(tx);
          return {
            generated_at: toVnIso(now),
            connection: await this.alerts.connection(tx, at, sourceState),
            last_received_at: await this.readLastReceivedAt(tx),
            ...(await this.readBacklog(tx)),
            queue_alert: await this.alerts.queueAlert(tx, undefined, at),
            silence: await this.alerts.silence(tx, at, sourceState),
            last_24h: await this.readLastDay(now, tx),
            templates: await this.readTemplates(now, tx),
          };
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      ),
    );
  }

  private async readLastReceivedAt(tx: Db): Promise<string | null> {
    const [row] = await tx.select({ at: max(received_at) }).from(emailMessages);
    return toNullableIso(row!.at);
  }

  private async readBacklog(tx: Db): Promise<Pick<EmailHealthDto, 'queue' | 'pending'>> {
    const [row] = await tx
      .select({
        waiting: countWhere(isWaiting),
        oldest: sql<Date | null>`min(${received_at}) FILTER (WHERE ${isWaiting})`.mapWith(
          received_at,
        ),
        edited: countWhere(and(isQueued, isNotNull(manual_edit))),
        // `mode` is null for a mail without a template, so that mail does not count.
        fresh: countWhere(and(eq(state, 'MOI'), ne(emailTemplates.mode, 'OFF'))),
        failed: countWhere(eq(state, 'LOI')),
        systemError: countWhere(and(isQueued, eq(reason, 'LOI_HE_THONG'))),
      })
      .from(emailMessages)
      .leftJoin(emailTemplates, eq(emailTemplates.id, emailMessages.template_id))
      // Nothing else is counted here. This lets the index on `state` skip the finished mails.
      .where(inArray(state, ['HANG_DOI_TAY', 'MOI', 'LOI']));
    const waiting = toCount(row!.waiting);
    return {
      queue: {
        waiting,
        oldest_received_at: toNullableIso(row!.oldest),
        edited: toCount(row!.edited),
      },
      pending: {
        new_count: toCount(row!.fresh),
        error_count: toCount(row!.failed),
        system_error_count: toCount(row!.systemError),
      },
    };
  }

  private async readLastDay(now: Date, tx: Db): Promise<EmailHealthDto['last_24h']> {
    const [row] = await tx
      .select({
        received: sql<unknown>`count(*)`,
        skipped: countWhere(eq(state, 'BO_QUA')),
        sample: countWhere(hasDelay),
        p50: delayPercentile(0.5),
        p99: delayPercentile(0.99),
        max: sql<unknown>`max(${delayMs}) FILTER (WHERE ${hasDelay})`,
      })
      .from(emailMessages)
      .where(receivedInLastDay(now));
    return {
      received: toCount(row!.received),
      skipped: toCount(row!.skipped),
      delay_ms: {
        sample: toCount(row!.sample),
        p50: toWholeMs(row!.p50),
        p99: toWholeMs(row!.p99),
        max: toWholeMs(row!.max),
      },
    };
  }

  private async readTemplates(now: Date, tx: Db): Promise<EmailHealthDto['templates']> {
    const rows = await tx
      .select({
        id: emailTemplates.id,
        name: emailTemplates.name,
        mode: emailTemplates.mode,
        processed: countWhere(isProcessed),
        queued: countWhere(or(isQueued, isIgnoredByPerson)),
      })
      .from(emailTemplates)
      .leftJoin(
        emailMessages,
        and(eq(emailMessages.template_id, emailTemplates.id), lte(received_at, now)),
      )
      .groupBy(emailTemplates.id)
      .orderBy(asc(emailTemplates.id));
    return rows.map(({ id, name, mode, ...counts }) => {
      const processed = toCount(counts.processed);
      const queued = toCount(counts.queued);
      return {
        id,
        name,
        mode,
        processed_24h: processed,
        queued_24h: queued,
        queue_rate: processed === 0 ? null : queued / processed,
        // Whole numbers: a rate of exactly 5% must not be over the limit through a rounding error.
        over_rate: queued * 100 > processed * MAX_QUEUE_RATE_PERCENT,
      };
    });
  }
}
