import { Injectable } from '@nestjs/common';
import {
  toVnIso,
  type EmailHealthDto,
  type EmailQueueAlertDto,
  type MailConnectionDto,
  type MailConnectionStatus,
  type MailSilenceLevel,
} from '@vpm/shared';
import { workingMillisBetween, type WorkCalendar } from '@vpm/sla-engine';
import { and, eq, isNotNull, isNull, max, ne, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Db } from '../../../db/client.js';
import type { UserScope } from '../../m1-platform/core/scope.service.js';
import { SettingsService } from '../../m1-platform/core/settings.service.js';
import { EquipmentScopeService } from '../../m3-equipment/equipment-scope.service.js';
import { CalendarsService } from '../../m4-sla-config/calendars.service.js';
import { EmailVisibilityService } from './email-visibility.service.js';
import { MailSourceStateService } from './mail-source-state.service.js';
import { emailMessages, type MailSourceStateRow } from './schema.js';

const MINUTE_MS = 60_000;
/** Twice the longest polling backoff (5 minutes). */
const STALE_AFTER_MS = 10 * MINUTE_MS;
/** D67: > 2 hours warning, > 4 hours critical. */
const SILENCE_WARNING_MS = 120 * MINUTE_MS;
const SILENCE_CRITICAL_MS = 240 * MINUTE_MS;
/** D67: 08:00–21:00 (+07:00) every day, including weekends and holidays. */
const SILENCE_CALENDAR: WorkCalendar = {
  weekday: ['08:00', '21:00'],
  saturday: ['08:00', '21:00'],
  sunday: ['08:00', '21:00'],
  holidays: [],
};

const m = emailMessages;
const h = alias(emailMessages, 'h');

const toNullableIso = (date: Date | null): string | null => (date === null ? null : toVnIso(date));

/** Computes queue, connection and silence alerts inside an existing read transaction. */
@Injectable()
export class EmailAlertService {
  constructor(
    private readonly settings: SettingsService,
    private readonly visibility: EmailVisibilityService,
    private readonly equipmentScope: EquipmentScopeService,
    private readonly calendars: CalendarsService,
    private readonly mailSourceState: MailSourceStateService,
  ) {}

  /** `scope` undefined means all stations (used by `EM-05`). Runs all reads inside `tx`. */
  async queueAlert(tx: Db, scope: UserScope | undefined, now: Date): Promise<EmailQueueAlertDto> {
    const maxWaiting = await this.settings.get('email.queue_max_waiting', tx);
    const waitMinutes = await this.settings.get('email.queue_wait_minutes', tx);

    const effectiveEquipmentId = this.visibility.effectiveEquipmentId(m, h);
    const rows = await tx
      .select({
        customerId: m.customer_id,
        equipmentId: effectiveEquipmentId,
        count: sql<number>`COUNT(*)::int`,
        oldest: sql<Date>`min(${m.received_at})`.mapWith(m.received_at),
      })
      .from(m)
      .leftJoin(h, eq(h.id, m.head_email_id))
      .where(
        and(
          eq(m.state, 'HANG_DOI_TAY'),
          isNull(m.manual_edit),
          scope === undefined ? undefined : this.visibility.visibleCondition(scope, m, h),
        ),
      )
      .groupBy(m.customer_id, effectiveEquipmentId);

    if (rows.length === 0) {
      return {
        waiting: 0,
        over_count: false,
        longest_wait_ms: null,
        over_wait: false,
        max_waiting: maxWaiting,
        wait_minutes: waitMinutes,
      };
    }

    const equipmentIds = rows
      .map((row) => row.equipmentId)
      .filter((id): id is number => id !== null);
    const devices = await this.equipmentScope.findSummariesByIds(equipmentIds, tx);
    const stationByEquipmentId = new Map(devices.map((device) => [device.id, device.station.id]));

    let waiting = 0;
    const groups = new Map<
      string,
      { customerId: number | null; stationId: number | null; oldest: Date }
    >();
    for (const row of rows) {
      waiting += row.count;
      const stationId =
        row.equipmentId === null ? null : (stationByEquipmentId.get(row.equipmentId) ?? null);
      const key = `${row.customerId ?? 'null'}:${stationId ?? 'null'}`;
      const existing = groups.get(key);
      if (existing === undefined || row.oldest.getTime() < existing.oldest.getTime()) {
        groups.set(key, { customerId: row.customerId, stationId, oldest: row.oldest });
      }
    }

    let longestWaitMs = 0;
    for (const group of groups.values()) {
      const calendar = await this.calendars.resolve(group.customerId, group.stationId, now, tx);
      const waitMs = workingMillisBetween(calendar, group.oldest, now);
      if (waitMs > longestWaitMs) {
        longestWaitMs = waitMs;
      }
    }

    return {
      waiting,
      over_count: waiting > maxWaiting,
      longest_wait_ms: longestWaitMs,
      over_wait: longestWaitMs > waitMinutes * MINUTE_MS,
      max_waiting: maxWaiting,
      wait_minutes: waitMinutes,
    };
  }

  async connection(
    tx: Db,
    now: Date,
    sourceState?: MailSourceStateRow | null,
  ): Promise<MailConnectionDto> {
    const row = sourceState === undefined ? await this.mailSourceState.get(tx) : sourceState;
    if (row === null) {
      return {
        status: 'NOT_CONFIGURED',
        last_success_at: null,
        last_error: null,
        last_error_at: null,
        failure_count: 0,
      };
    }
    let status: MailConnectionStatus;
    if (now.getTime() - row.last_started_at.getTime() > STALE_AFTER_MS) {
      status = 'STALE';
    } else if (row.last_error !== null) {
      status = 'ERROR';
    } else {
      status = 'OK';
    }
    return {
      status,
      last_success_at: toNullableIso(row.last_success_at),
      last_error: row.last_error,
      last_error_at: toNullableIso(row.last_error_at),
      failure_count: row.failure_count,
    };
  }

  async silence(
    tx: Db,
    now: Date,
    sourceState?: MailSourceStateRow | null,
  ): Promise<EmailHealthDto['silence']> {
    const resolvedState =
      sourceState === undefined ? await this.mailSourceState.get(tx) : sourceState;
    const [row] = await tx
      .select({ at: max(m.received_at) })
      .from(m)
      .where(and(isNotNull(m.template_id), ne(m.state, 'BO_QUA')));
    const lastMailAt = row?.at ?? null;

    if (resolvedState === null) {
      return {
        last_mail_at: toNullableIso(lastMailAt),
        quiet_ms: null,
        level: 'NONE',
      };
    }

    const since =
      lastMailAt !== null && lastMailAt.getTime() > resolvedState.first_started_at.getTime()
        ? lastMailAt
        : resolvedState.first_started_at;
    const quietMs = workingMillisBetween(SILENCE_CALENDAR, since, now);
    let level: MailSilenceLevel = 'NONE';
    if (quietMs > SILENCE_CRITICAL_MS) {
      level = 'CRITICAL';
    } else if (quietMs > SILENCE_WARNING_MS) {
      level = 'WARNING';
    }

    return {
      last_mail_at: toNullableIso(lastMailAt),
      quiet_ms: quietMs,
      level,
    };
  }
}
