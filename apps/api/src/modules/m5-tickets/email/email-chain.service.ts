import { isDeepStrictEqual } from 'node:util';
import { Injectable } from '@nestjs/common';
import {
  checkRepeat,
  incidentMailOf,
  ownQueueReason,
  replayIncident,
  trialStateOf,
  type Lifecycle,
  type PriorTicket,
} from '@vpm/email-parser';
import type { ParsedEmailV1 } from '@vpm/shared';
import { and, eq, isNotNull, ne, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.js';
import { EmailMatchService } from './email-match.service.js';
import { firstProblemLine, incidentSourceOf, NO_REPEAT, toStoredRepeat } from './parsed-email.js';
import { emailMessages, emailTemplates, type EmailMessageRow } from './schema.js';

/** Everything about one mail that a repeat warning depends on. */
export interface RepeatPoint extends PriorTicket {
  equipmentId: number;
}

/** Everything about one mail that the results of other mails depend on. */
export interface ChainPoint {
  referenceNo: string | null;
  /** Null when the mail takes no part in the repeat warnings. */
  repeat: RepeatPoint | null;
}

interface PointChange {
  id: number;
  before: RepeatPoint | null;
  after: RepeatPoint | null;
}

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

export function chainPointOf(mail: EmailMessageRow): ChainPoint {
  return { referenceNo: mail.reference_no, repeat: repeatPointOf(mail) };
}

/** Same order as `replayIncident`. PostgreSQL would compare the ids by its own collation. */
function byArrival(a: EmailMessageRow, b: EmailMessageRow): number {
  return (
    a.received_at.getTime() - b.received_at.getTime() ||
    (a.gmail_message_id < b.gmail_message_id ? -1 : a.gmail_message_id > b.gmail_message_id ? 1 : 0)
  );
}

/**
 * Computes what mails say about each other: the lifecycle of an incident and the repeat warnings. The
 * caller of every method holds the lock of the customer.
 */
@Injectable()
export class EmailChainService {
  constructor(private readonly matcher: EmailMatchService) {}

  /** The point of a mail as it is stored now. */
  async pointOf(tx: Db, emailId: number): Promise<ChainPoint> {
    const [mail] = await tx
      .select()
      .from(emailMessages)
      .where(eq(emailMessages.id, emailId))
      .limit(1);
    if (!mail) {
      throw new Error('EMAIL_MESSAGE_GONE');
    }
    return chainPointOf(mail);
  }

  /**
   * Call it after the mail `emailId` has been written, with its point from before that. Computes its
   * old and its new incident again, then every repeat warning that the changes can affect.
   */
  async replay(
    tx: Db,
    {
      customerId,
      emailId,
      before,
      now,
    }: { customerId: number; emailId: number; before: ChainPoint; now: Date },
  ): Promise<void> {
    const own = await this.pointOf(tx, emailId);
    const changes = new Map<number, PointChange>([
      [emailId, { id: emailId, before: before.repeat, after: own.repeat }],
    ]);
    // The old code too: the mail may have left that incident.
    for (const referenceNo of new Set([before.referenceNo, own.referenceNo])) {
      if (referenceNo === null) {
        continue;
      }
      for (const change of await this.replayChain(tx, customerId, referenceNo, emailId, now)) {
        // The first `before` is the one from before this run.
        const first = changes.has(change.id) ? changes.get(change.id)!.before : change.before;
        changes.set(change.id, { ...change, before: first });
      }
    }

    const points = [...changes.values()].flatMap(({ id, before: old, after }) =>
      // The caller may have reset the warning of this mail, so it is always computed again.
      id !== emailId && isDeepStrictEqual(old, after) ? [] : [old, after],
    );
    const changed = points.filter((point) => point !== null);
    if (changed.length > 0) {
      const reach = await this.widestWindow(tx, customerId);
      for (const point of changed) {
        await this.refreshRepeats(tx, customerId, point, reach, now);
      }
    }
  }

  async matchDevice(tx: Db, customerId: number, parsed: ParsedEmailV1): Promise<ParsedEmailV1> {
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
  private async widestWindow(tx: Db, customerId: number): Promise<number> {
    const rows = await tx
      .select({ options: emailTemplates.options })
      .from(emailTemplates)
      .where(eq(emailTemplates.customer_id, customerId));
    return Math.max(...rows.map(({ options }) => options.repeat_window_hours));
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
