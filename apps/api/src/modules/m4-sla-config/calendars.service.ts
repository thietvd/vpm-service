import { Inject, Injectable } from '@nestjs/common';
import {
  toVnIso,
  type CalendarScope,
  type CreateCalendarInput,
  type HolidayDto,
  type HolidayInput,
  type ResolvedCalendar,
  type UpdateCalendarInput,
  type UpdateHolidaysInput,
  type WorkCalendarDto,
} from '@vpm/shared';
import { and, asc, desc, eq, inArray, isNull, lte, sql } from 'drizzle-orm';
import { ApiError } from '../../common/errors.js';
import type { WriteCaller } from '../../common/request-context.js';
import type { Db } from '../../db/client.js';
import { DB } from '../../db/db.module.js';
import {
  ADVISORY_LOCKS,
  acquireAdvisoryXactLock,
  extractRows,
  getPgError,
} from '../../db/pg-utils.js';
import { auditDiff } from '../m1-platform/core/audit-diff.js';
import { AuditService } from '../m1-platform/core/audit.service.js';
import { CallerVerificationService } from '../m1-platform/core/caller-verification.service.js';
import { PermissionService } from '../m1-platform/core/permission.service.js';
import { ScopeService, type UserScope } from '../m1-platform/core/scope.service.js';
import { StationsService } from '../m1-platform/stations.service.js';
import { CustomersService } from '../m2-customers/customers.service.js';
import { holidays, workCalendars } from './schema.js';

type WorkCalendarRow = typeof workCalendars.$inferSelect;
type HolidayRow = typeof holidays.$inferSelect;

interface RawCalendarRow {
  id: number | string;
  customer_id: number | string | null;
  station_id: number | string | null;
  weekday_start: string;
  weekday_end: string;
  saturday_start: string | null;
  saturday_end: string | null;
  sunday_start: string | null;
  sunday_end: string | null;
  timezone: string;
  version: number | string;
  effective_from: Date | string;
  created_at: Date | string;
  updated_at: Date | string;
}

type CalendarAccess = 'edit' | 'view' | 'none';

interface CalendarScopeView {
  allStations: boolean;
  /** The assigned stations and everything below them (D37). */
  own: ReadonlySet<number>;
  /** Everything above `own`. Its calendars may apply to the own stations (D50). */
  ancestors: ReadonlySet<number>;
}

function calendarAccess(view: CalendarScopeView, stationId: number | null): CalendarAccess {
  if (view.allStations) {
    return 'edit';
  }
  if (stationId === null) {
    return 'view';
  }
  if (view.own.has(stationId)) {
    return 'edit';
  }
  return view.ancestors.has(stationId) ? 'view' : 'none';
}

const calendarNotFound = () => new ApiError(404, 'NOT_FOUND', 'Work calendar not found');
const stationNotFound = () => new ApiError(404, 'NOT_FOUND', 'Station not found');
const calendarReadOnly = () =>
  new ApiError(403, 'FORBIDDEN', 'Work calendar is read-only for this station scope');

function toDate(v: Date | string): Date {
  return v instanceof Date ? v : new Date(v);
}

function floorToSecond(d: Date): Date {
  return new Date(Math.floor(d.getTime() / 1000) * 1000);
}

function scopeLockKey(customerId: number | null, stationId: number | null): number {
  const c = customerId ?? 0;
  const s = stationId ?? 0;
  // Deterministic 32-bit signed int hash for pg_advisory_xact_lock(int4, int4)
  return (Math.imul(c, 2654435761) ^ Math.imul(s, 2246822519)) | 0;
}

function scopeWhere(customerId: number | null, stationId: number | null) {
  return and(
    customerId === null
      ? isNull(workCalendars.customer_id)
      : eq(workCalendars.customer_id, customerId),
    stationId === null ? isNull(workCalendars.station_id) : eq(workCalendars.station_id, stationId),
  );
}

function toHolidayDto(row: HolidayRow): HolidayDto {
  return {
    id: row.id,
    calendar_id: row.calendar_id,
    date: row.date,
    name: row.name,
    created_at: toVnIso(row.created_at),
    updated_at: toVnIso(row.updated_at),
  };
}

function toWorkCalendarDto(
  row: WorkCalendarRow | RawCalendarRow,
  holidayRows: HolidayRow[],
  canEdit: boolean,
): WorkCalendarDto {
  return {
    id: Number(row.id),
    customer_id: row.customer_id === null ? null : Number(row.customer_id),
    station_id: row.station_id === null ? null : Number(row.station_id),
    weekday_start: row.weekday_start,
    weekday_end: row.weekday_end,
    saturday_start: row.saturday_start,
    saturday_end: row.saturday_end,
    sunday_start: row.sunday_start,
    sunday_end: row.sunday_end,
    timezone: '+07:00',
    version: Number(row.version),
    effective_from: toVnIso(toDate(row.effective_from)),
    holidays: holidayRows.map(toHolidayDto),
    can_edit: canEdit,
    created_at: toVnIso(toDate(row.created_at)),
    updated_at: toVnIso(toDate(row.updated_at)),
  };
}

function sortHolidays(items: readonly HolidayInput[]): HolidayInput[] {
  return [...items].sort((a, b) => a.date.localeCompare(b.date));
}

function holidaysEqual(
  a: ReadonlyArray<{ date: string; name: string }>,
  b: ReadonlyArray<{ date: string; name: string }>,
): boolean {
  if (a.length !== b.length) {
    return false;
  }
  const sortedA = [...a].sort((x, y) => x.date.localeCompare(y.date));
  const sortedB = [...b].sort((x, y) => x.date.localeCompare(y.date));
  for (let i = 0; i < sortedA.length; i++) {
    const left = sortedA[i]!;
    const right = sortedB[i]!;
    if (left.date !== right.date || left.name !== right.name) {
      return false;
    }
  }
  return true;
}

function hoursEqual(
  a: {
    weekday_start: string;
    weekday_end: string;
    saturday_start: string | null;
    saturday_end: string | null;
    sunday_start: string | null;
    sunday_end: string | null;
    timezone: string;
  },
  b: {
    weekday_start: string;
    weekday_end: string;
    saturday_start: string | null;
    saturday_end: string | null;
    sunday_start: string | null;
    sunday_end: string | null;
    timezone: string;
  },
): boolean {
  return (
    a.weekday_start === b.weekday_start &&
    a.weekday_end === b.weekday_end &&
    a.saturday_start === b.saturday_start &&
    a.saturday_end === b.saturday_end &&
    a.sunday_start === b.sunday_start &&
    a.sunday_end === b.sunday_end &&
    a.timezone === b.timezone
  );
}

function toCalendarAuditSnapshot(
  cal: WorkCalendarRow,
  calHolidays: ReadonlyArray<{ date: string; name: string }>,
): Record<string, unknown> {
  return {
    customer_id: cal.customer_id,
    station_id: cal.station_id,
    weekday_start: cal.weekday_start,
    weekday_end: cal.weekday_end,
    saturday_start: cal.saturday_start,
    saturday_end: cal.saturday_end,
    sunday_start: cal.sunday_start,
    sunday_end: cal.sunday_end,
    timezone: cal.timezone,
    version: cal.version,
    effective_from: cal.effective_from,
    holidays: [...calHolidays]
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((h) => ({ date: h.date, name: h.name })),
  };
}

/** Bản gốc phải là phiên bản mới nhất: `base_version` mới kèm `id` cũ cũng là bản cũ (#154). */
function assertBaseIsLatest(
  baseId: number,
  baseVersion: number | null,
  latest: WorkCalendarRow,
): void {
  if (baseId !== latest.id || baseVersion !== latest.version) {
    throw new ApiError(
      409,
      'STALE_VERSION',
      'Work calendar version does not match latest version',
      { current_version: latest.version },
    );
  }
}

function isCalendarScopeConflict(err: unknown): boolean {
  const pgErr = getPgError(err);
  return pgErr?.code === '23505' && pgErr.constraint === 'work_calendar_scope_version_unique';
}

@Injectable()
export class CalendarsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly customersService: CustomersService,
    private readonly stationsService: StationsService,
    private readonly scopeService: ScopeService,
    private readonly permissionService: PermissionService,
    private readonly auditService: AuditService,
    private readonly callerVerification: CallerVerificationService,
  ) {}

  private async scopeView(scope: UserScope, tx: Db): Promise<CalendarScopeView> {
    return {
      allStations: scope.allStations,
      own: new Set(scope.stationIds),
      ancestors: new Set(
        scope.allStations ? [] : await this.scopeService.ancestorsOf(scope.stationIds, tx),
      ),
    };
  }

  /** Runs with the rights and the scope as they are now; 403 without `sla.manage`. */
  private async inReadTx<T>(
    caller: WriteCaller,
    run: (tx: Db, view: CalendarScopeView) => Promise<T>,
  ): Promise<T> {
    return this.db.transaction(
      async (tx) => {
        const permissions = await this.permissionService.permissionsOf(caller.userId, tx);
        if (!permissions.includes('sla.manage')) {
          throw new ApiError(403, 'FORBIDDEN', 'Insufficient permissions');
        }
        const scope = await this.scopeService.forUser(caller.userId, tx);
        return run(tx, await this.scopeView(scope, tx));
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  private async stationExists(stationId: number, tx: Db): Promise<boolean> {
    const ids = await this.scopeService.expandStations([stationId], tx);
    return ids.includes(stationId);
  }

  private async lockScopeAndGetLatest(
    tx: Db,
    customerId: number | null,
    stationId: number | null,
  ): Promise<WorkCalendarRow | null> {
    await acquireAdvisoryXactLock(tx, [
      ADVISORY_LOCKS.M4_CALENDAR_SCOPE_NS,
      scopeLockKey(customerId, stationId),
    ]);

    // Lock the immutable version=1 anchor row when present.
    await tx
      .select({ id: workCalendars.id })
      .from(workCalendars)
      .where(and(scopeWhere(customerId, stationId), eq(workCalendars.version, 1)))
      .limit(1)
      .for('update');

    const [latest] = await tx
      .select()
      .from(workCalendars)
      .where(scopeWhere(customerId, stationId))
      .orderBy(desc(workCalendars.version))
      .limit(1);

    return latest ?? null;
  }

  async list(caller: WriteCaller): Promise<WorkCalendarDto[]> {
    return this.inReadTx(caller, async (tx, view) => {
      const res = await tx.execute<RawCalendarRow & Record<string, unknown>>(sql`
        SELECT DISTINCT ON ("customer_id", "station_id")
          "id",
          "customer_id",
          "station_id",
          "weekday_start",
          "weekday_end",
          "saturday_start",
          "saturday_end",
          "sunday_start",
          "sunday_end",
          "timezone",
          "version",
          "effective_from",
          "created_at",
          "updated_at"
        FROM "work_calendar"
        ORDER BY "customer_id" ASC NULLS FIRST, "station_id" ASC NULLS FIRST, "version" DESC
      `);

      const accessTo = (row: RawCalendarRow) =>
        calendarAccess(view, row.station_id === null ? null : Number(row.station_id));
      const rows = extractRows<RawCalendarRow & Record<string, unknown>>(res).filter(
        (row) => accessTo(row) !== 'none',
      );
      if (rows.length === 0) {
        return [];
      }

      const ids = rows.map((r) => Number(r.id));
      const allHolidays = await tx
        .select()
        .from(holidays)
        .where(inArray(holidays.calendar_id, ids))
        .orderBy(asc(holidays.date));

      const byCalId = new Map<number, HolidayRow[]>();
      for (const h of allHolidays) {
        const list = byCalId.get(h.calendar_id) ?? [];
        list.push(h);
        byCalId.set(h.calendar_id, list);
      }

      return rows.map((r) =>
        toWorkCalendarDto(r, byCalId.get(Number(r.id)) ?? [], accessTo(r) === 'edit'),
      );
    });
  }

  async getById(id: number, caller: WriteCaller): Promise<WorkCalendarDto> {
    return this.inReadTx(caller, async (tx, view) => {
      const [row] = await tx.select().from(workCalendars).where(eq(workCalendars.id, id)).limit(1);

      const access = row ? calendarAccess(view, row.station_id) : 'none';
      if (!row || access === 'none') {
        throw calendarNotFound();
      }

      const calHolidays = await tx
        .select()
        .from(holidays)
        .where(eq(holidays.calendar_id, id))
        .orderBy(asc(holidays.date));

      return toWorkCalendarDto(row, calHolidays, access === 'edit');
    });
  }

  async listHolidays(calendarId: number, caller: WriteCaller): Promise<HolidayDto[]> {
    return this.inReadTx(caller, async (tx, view) => {
      const [cal] = await tx
        .select({ station_id: workCalendars.station_id })
        .from(workCalendars)
        .where(eq(workCalendars.id, calendarId))
        .limit(1);

      if (!cal || calendarAccess(view, cal.station_id) === 'none') {
        throw calendarNotFound();
      }

      const rows = await tx
        .select()
        .from(holidays)
        .where(eq(holidays.calendar_id, calendarId))
        .orderBy(asc(holidays.date));

      return rows.map(toHolidayDto);
    });
  }

  async create(input: CreateCalendarInput, caller: WriteCaller): Promise<WorkCalendarDto> {
    return this.callerVerification.runAdminTx(this.db, async (tx) => {
      const { callerScope } = await this.callerVerification.verifyWriterInTx(
        tx,
        caller,
        'sla.manage',
      );
      const view = await this.scopeView(callerScope, tx);
      const access = calendarAccess(view, input.station_id);
      if (access === 'none') {
        throw stationNotFound();
      }
      if (access === 'view') {
        throw calendarReadOnly();
      }

      if (
        input.customer_id !== null &&
        !(await this.customersService.exists(input.customer_id, tx))
      ) {
        throw new ApiError(404, 'NOT_FOUND', 'Customer not found');
      }
      if (input.station_id !== null && !(await this.stationExists(input.station_id, tx))) {
        throw stationNotFound();
      }

      const existing = await this.lockScopeAndGetLatest(tx, input.customer_id, input.station_id);
      if (existing) {
        throw new ApiError(409, 'CONFLICT', 'Work calendar already exists for this scope', {
          field: 'scope',
        });
      }

      const now = new Date();
      const effectiveFrom = floorToSecond(
        input.effective_from !== undefined ? new Date(input.effective_from) : now,
      );

      let created: WorkCalendarRow | undefined;
      try {
        [created] = await tx
          .insert(workCalendars)
          .values({
            customer_id: input.customer_id,
            station_id: input.station_id,
            weekday_start: input.weekday_start,
            weekday_end: input.weekday_end,
            saturday_start: input.saturday_start,
            saturday_end: input.saturday_end,
            sunday_start: input.sunday_start,
            sunday_end: input.sunday_end,
            timezone: input.timezone,
            version: 1,
            effective_from: effectiveFrom,
            created_at: now,
            created_by: caller.userId,
            updated_at: now,
            updated_by: caller.userId,
          })
          .returning();
      } catch (err) {
        if (isCalendarScopeConflict(err)) {
          throw new ApiError(409, 'CONFLICT', 'Work calendar already exists for this scope', {
            field: 'scope',
          });
        }
        throw err;
      }

      if (!created) {
        throw new Error('Failed to create work calendar');
      }

      const sortedHolidays = sortHolidays(input.holidays);
      let createdHolidays: HolidayRow[] = [];
      if (sortedHolidays.length > 0) {
        createdHolidays = await tx
          .insert(holidays)
          .values(
            sortedHolidays.map((h) => ({
              calendar_id: created.id,
              date: h.date,
              name: h.name,
              created_at: now,
              created_by: caller.userId,
              updated_at: now,
              updated_by: caller.userId,
            })),
          )
          .returning();
        createdHolidays.sort((a, b) => a.date.localeCompare(b.date));
      }

      const diff = auditDiff(
        'work_calendar',
        created.id,
        null,
        toCalendarAuditSnapshot(created, createdHolidays),
      );
      await this.auditService.write(tx, caller.actor, diff);
      await this.auditService.write(tx, caller.actor, diff);

      return toWorkCalendarDto(created, createdHolidays, access === 'edit');
    });
  }

  async update(
    id: number,
    input: UpdateCalendarInput,
    caller: WriteCaller,
  ): Promise<WorkCalendarDto> {
    return this.callerVerification.runAdminTx(this.db, async (tx) => {
      const { callerScope } = await this.callerVerification.verifyWriterInTx(
        tx,
        caller,
        'sla.manage',
      );
      const view = await this.scopeView(callerScope, tx);

      const [baseRow] = await tx
        .select()
        .from(workCalendars)
        .where(eq(workCalendars.id, id))
        .limit(1);

      const access = baseRow ? calendarAccess(view, baseRow.station_id) : 'none';
      if (!baseRow || access === 'none') {
        throw calendarNotFound();
      }
      if (access === 'view') {
        throw calendarReadOnly();
      }
      if (
        input.station_id !== undefined &&
        input.station_id !== null &&
        calendarAccess(view, input.station_id) === 'none'
      ) {
        throw stationNotFound();
      }

      if (
        input.customer_id !== undefined &&
        input.customer_id !== null &&
        !(await this.customersService.exists(input.customer_id, tx))
      ) {
        throw new ApiError(404, 'NOT_FOUND', 'Customer not found');
      }
      if (
        input.station_id !== undefined &&
        input.station_id !== null &&
        !(await this.stationExists(input.station_id, tx))
      ) {
        throw stationNotFound();
      }
      if (
        (input.customer_id !== undefined && input.customer_id !== baseRow.customer_id) ||
        (input.station_id !== undefined && input.station_id !== baseRow.station_id)
      ) {
        throw new ApiError(
          400,
          'VALIDATION_FAILED',
          'Cannot change customer_id or station_id of an existing calendar scope',
        );
      }

      const latest = await this.lockScopeAndGetLatest(tx, baseRow.customer_id, baseRow.station_id);
      if (!latest) {
        throw calendarNotFound();
      }

      assertBaseIsLatest(baseRow.id, input.base_version, latest);

      const latestHolidays = await tx
        .select()
        .from(holidays)
        .where(eq(holidays.calendar_id, latest.id))
        .orderBy(asc(holidays.date));

      const targetHolidays =
        input.holidays !== undefined
          ? sortHolidays(input.holidays)
          : latestHolidays.map((h) => ({ date: h.date, name: h.name }));

      const inputEffectiveFrom =
        input.effective_from !== undefined
          ? floorToSecond(new Date(input.effective_from))
          : undefined;
      const effectiveUnchanged =
        inputEffectiveFrom === undefined ||
        inputEffectiveFrom.getTime() === floorToSecond(latest.effective_from).getTime();

      if (
        hoursEqual(input, latest) &&
        holidaysEqual(targetHolidays, latestHolidays) &&
        effectiveUnchanged
      ) {
        return toWorkCalendarDto(latest, latestHolidays, access === 'edit');
      }

      const now = new Date();
      const effectiveFrom = inputEffectiveFrom ?? floorToSecond(now);

      let created: WorkCalendarRow | undefined;
      try {
        [created] = await tx
          .insert(workCalendars)
          .values({
            customer_id: latest.customer_id,
            station_id: latest.station_id,
            weekday_start: input.weekday_start,
            weekday_end: input.weekday_end,
            saturday_start: input.saturday_start,
            saturday_end: input.saturday_end,
            sunday_start: input.sunday_start,
            sunday_end: input.sunday_end,
            timezone: input.timezone,
            version: latest.version + 1,
            effective_from: effectiveFrom,
            created_at: now,
            created_by: caller.userId,
            updated_at: now,
            updated_by: caller.userId,
          })
          .returning();
      } catch (err) {
        if (isCalendarScopeConflict(err)) {
          throw new ApiError(409, 'STALE_VERSION', 'Work calendar was modified concurrently');
        }
        throw err;
      }

      if (!created) {
        throw new Error('Failed to create work calendar version');
      }

      let createdHolidays: HolidayRow[] = [];
      if (targetHolidays.length > 0) {
        createdHolidays = await tx
          .insert(holidays)
          .values(
            targetHolidays.map((h) => ({
              calendar_id: created.id,
              date: h.date,
              name: h.name,
              created_at: now,
              created_by: caller.userId,
              updated_at: now,
              updated_by: caller.userId,
            })),
          )
          .returning();
        createdHolidays.sort((a, b) => a.date.localeCompare(b.date));
      }

      const diff = auditDiff(
        'work_calendar',
        created.id,
        toCalendarAuditSnapshot(latest, latestHolidays),
        toCalendarAuditSnapshot(created, createdHolidays),
      );
      await this.auditService.write(tx, caller.actor, diff);
      await this.auditService.write(tx, caller.actor, diff);

      return toWorkCalendarDto(created, createdHolidays, access === 'edit');
    });
  }

  async updateHolidays(input: UpdateHolidaysInput, caller: WriteCaller): Promise<WorkCalendarDto> {
    return this.callerVerification.runAdminTx(this.db, async (tx) => {
      const { callerScope } = await this.callerVerification.verifyWriterInTx(
        tx,
        caller,
        'sla.manage',
      );
      const view = await this.scopeView(callerScope, tx);

      const [baseRow] = await tx
        .select()
        .from(workCalendars)
        .where(eq(workCalendars.id, input.calendar_id))
        .limit(1);

      const access = baseRow ? calendarAccess(view, baseRow.station_id) : 'none';
      if (!baseRow || access === 'none') {
        throw calendarNotFound();
      }
      if (access === 'view') {
        throw calendarReadOnly();
      }

      const latest = await this.lockScopeAndGetLatest(tx, baseRow.customer_id, baseRow.station_id);
      if (!latest) {
        throw calendarNotFound();
      }

      assertBaseIsLatest(baseRow.id, input.base_version, latest);

      const latestHolidays = await tx
        .select()
        .from(holidays)
        .where(eq(holidays.calendar_id, latest.id))
        .orderBy(asc(holidays.date));

      const targetHolidays = sortHolidays(input.holidays);
      const inputEffectiveFrom =
        input.effective_from !== undefined
          ? floorToSecond(new Date(input.effective_from))
          : undefined;
      const effectiveUnchanged =
        inputEffectiveFrom === undefined ||
        inputEffectiveFrom.getTime() === floorToSecond(latest.effective_from).getTime();

      if (
        hoursEqual(baseRow, latest) &&
        holidaysEqual(targetHolidays, latestHolidays) &&
        effectiveUnchanged
      ) {
        return toWorkCalendarDto(latest, latestHolidays, access === 'edit');
      }

      const now = new Date();
      const effectiveFrom = inputEffectiveFrom ?? floorToSecond(now);

      let created: WorkCalendarRow | undefined;
      try {
        [created] = await tx
          .insert(workCalendars)
          .values({
            customer_id: latest.customer_id,
            station_id: latest.station_id,
            weekday_start: baseRow.weekday_start,
            weekday_end: baseRow.weekday_end,
            saturday_start: baseRow.saturday_start,
            saturday_end: baseRow.saturday_end,
            sunday_start: baseRow.sunday_start,
            sunday_end: baseRow.sunday_end,
            timezone: baseRow.timezone,
            version: latest.version + 1,
            effective_from: effectiveFrom,
            created_at: now,
            created_by: caller.userId,
            updated_at: now,
            updated_by: caller.userId,
          })
          .returning();
      } catch (err) {
        if (isCalendarScopeConflict(err)) {
          throw new ApiError(409, 'STALE_VERSION', 'Work calendar was modified concurrently');
        }
        throw err;
      }

      if (!created) {
        throw new Error('Failed to create work calendar version');
      }

      let createdHolidays: HolidayRow[] = [];
      if (targetHolidays.length > 0) {
        createdHolidays = await tx
          .insert(holidays)
          .values(
            targetHolidays.map((h) => ({
              calendar_id: created.id,
              date: h.date,
              name: h.name,
              created_at: now,
              created_by: caller.userId,
              updated_at: now,
              updated_by: caller.userId,
            })),
          )
          .returning();
        createdHolidays.sort((a, b) => a.date.localeCompare(b.date));
      }

      const diff = auditDiff(
        'work_calendar',
        created.id,
        toCalendarAuditSnapshot(created, createdHolidays),
        toCalendarAuditSnapshot(latest, latestHolidays),
      );
      await this.auditService.write(tx, caller.actor, diff);

      return toWorkCalendarDto(created, createdHolidays, access === 'edit');
    });
  }

  private async resolveInTx(
    tx: Db,
    customerId: number | null,
    stationId: number | null,
    at: Date,
  ): Promise<ResolvedCalendar> {
    const chain =
      stationId === null
        ? []
        : [stationId, ...(await this.stationsService.ancestorIds(stationId, tx))];

    const candidates: Array<{
      scope: CalendarScope;
      customerId: number | null;
      stationId: number | null;
    }> = [];

    if (customerId !== null) {
      for (const s of chain) {
        candidates.push({ scope: 'CUSTOMER_STATION', customerId, stationId: s });
      }
      candidates.push({ scope: 'CUSTOMER', customerId, stationId: null });
    }

    for (const s of chain) {
      candidates.push({ scope: 'STATION', customerId: null, stationId: s });
    }

    candidates.push({ scope: 'DEFAULT', customerId: null, stationId: null });

    for (const candidate of candidates) {
      const [row] = await tx
        .select()
        .from(workCalendars)
        .where(
          and(
            scopeWhere(candidate.customerId, candidate.stationId),
            lte(workCalendars.effective_from, at),
          ),
        )
        .orderBy(desc(workCalendars.effective_from), desc(workCalendars.version))
        .limit(1);

      if (!row) {
        continue;
      }

      const holidayRows = await tx
        .select({ date: holidays.date })
        .from(holidays)
        .where(eq(holidays.calendar_id, row.id))
        .orderBy(asc(holidays.date));

      return {
        calendarId: row.id,
        version: row.version,
        scope: candidate.scope,
        stationId: row.station_id,
        weekday: [row.weekday_start, row.weekday_end],
        saturday:
          row.saturday_start !== null && row.saturday_end !== null
            ? [row.saturday_start, row.saturday_end]
            : null,
        sunday:
          row.sunday_start !== null && row.sunday_end !== null
            ? [row.sunday_start, row.sunday_end]
            : null,
        holidays: holidayRows.map((h) => h.date),
      };
    }

    throw new ApiError(500, 'INTERNAL_ERROR', 'Default work calendar not found');
  }

  async resolve(
    customerId: number | null,
    stationId: number | null,
    at: Date,
    tx?: Db,
  ): Promise<ResolvedCalendar> {
    if (tx !== undefined) {
      return this.resolveInTx(tx, customerId, stationId, at);
    }
    return this.db.transaction((innerTx) => this.resolveInTx(innerTx, customerId, stationId, at), {
      isolationLevel: 'repeatable read',
      accessMode: 'read only',
    });
  }
}
