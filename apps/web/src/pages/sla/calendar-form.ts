import type { CreateCalendarBody, UpdateCalendarBody } from '@vpm/api-client';
import {
  normalizeText,
  type CalendarScope,
  type HolidayInput,
  type UpdateHolidaysInput,
  type WorkCalendarDto,
} from '@vpm/shared';
import type { MergeConflict, MergeResult } from './sla-form';

export type EffectiveChoice = { mode: 'now' } | { mode: 'keep' } | { mode: 'at'; local: string };

export interface HoursDraft {
  weekday_start: string;
  weekday_end: string;
  saturdayOff: boolean;
  saturday_start: string;
  saturday_end: string;
  sundayOff: boolean;
  sunday_start: string;
  sunday_end: string;
}

export interface HolidayRow {
  key: string;
  date: string;
  name: string;
}

export interface CreateScope {
  scope: Exclude<CalendarScope, 'DEFAULT'>;
  customer_id: number | null;
  station_id: number | null;
}

export type BuildResult<I> =
  { ok: true; input: I; changed: boolean } | { ok: false; errors: Record<string, string> };

const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const LOCAL_DT_RE = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d)$/;
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
export const MAX_HOLIDAYS = 500;
const MAX_HOLIDAY_NAME_LEN = 200;

function isValidYmd(ymd: string): boolean {
  const match = YMD_RE.exec(ymd);
  if (!match) {
    return false;
  }
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() + 1 === m && dt.getUTCDate() === d;
}

function isValidLocalDateTime(local: string): boolean {
  const match = LOCAL_DT_RE.exec(local);
  if (!match) {
    return false;
  }
  const ymd = `${match[1]}-${match[2]}-${match[3]}`;
  return isValidYmd(ymd);
}

export function calendarScope(
  c: Pick<WorkCalendarDto, 'customer_id' | 'station_id'>,
): CalendarScope {
  if (c.customer_id !== null && c.station_id !== null) {
    return 'CUSTOMER_STATION';
  }
  if (c.customer_id !== null) {
    return 'CUSTOMER';
  }
  if (c.station_id !== null) {
    return 'STATION';
  }
  return 'DEFAULT';
}

export function scopeKey(c: Pick<WorkCalendarDto, 'customer_id' | 'station_id'>): string {
  return `${c.customer_id ?? '-'}:${c.station_id ?? '-'}`;
}

export function isPendingEffective(base: WorkCalendarDto | null, now: Date): boolean {
  if (base === null) {
    return false;
  }
  const baseMs = Date.parse(base.effective_from);
  return Number.isFinite(baseMs) && baseMs > now.getTime();
}

export function defaultEffectiveChoice(base: WorkCalendarDto | null, now: Date): EffectiveChoice {
  return isPendingEffective(base, now) ? { mode: 'keep' } : { mode: 'now' };
}

export function resolveEffectiveFrom(
  choice: EffectiveChoice,
  base: WorkCalendarDto | null,
  now: Date,
): { ok: true; value: string | undefined } | { ok: false; error: string } {
  if (choice.mode === 'now') {
    if (isPendingEffective(base, now)) {
      return { ok: false, error: 'validation.effectiveNowNotAllowed' };
    }
    return { ok: true, value: undefined };
  }

  if (choice.mode === 'keep') {
    if (base === null) {
      return { ok: false, error: 'validation.effectiveRequired' };
    }
    return { ok: true, value: base.effective_from };
  }

  const trimmed = choice.local.trim();
  if (trimmed === '') {
    return { ok: false, error: 'validation.effectiveRequired' };
  }
  if (!isValidLocalDateTime(trimmed)) {
    return { ok: false, error: 'validation.effectiveInvalid' };
  }

  const iso = `${trimmed}:00+07:00`;
  const chosenMs = Date.parse(iso);
  if (!Number.isFinite(chosenMs)) {
    return { ok: false, error: 'validation.effectiveInvalid' };
  }

  if (base !== null) {
    const baseMs = Date.parse(base.effective_from);
    if (Number.isFinite(baseMs) && chosenMs < baseMs) {
      return { ok: false, error: 'validation.effectiveEarlierThanBase' };
    }
  }

  return { ok: true, value: iso };
}

/** "Giữ thời điểm đã hẹn" hết nghĩa khi bản gốc đã tới mốc hẹn. */
export function isKeepExpired(
  choice: EffectiveChoice,
  base: WorkCalendarDto | null,
  now: Date,
): boolean {
  return choice.mode === 'keep' && !isPendingEffective(base, now);
}

/** Đưa lựa chọn "giữ" đã hết hạn của nháp về mặc định và báo. Mọi phần khác của nháp giữ nguyên. */
export function expireKeep<
  S extends { choice: EffectiveChoice; choiceReset: boolean; base: WorkCalendarDto | null },
>(draft: S, now: Date): S {
  return isKeepExpired(draft.choice, draft.base, now)
    ? { ...draft, choice: defaultEffectiveChoice(draft.base, now), choiceReset: true }
    : draft;
}

/**
 * Chuyển lựa chọn thời điểm sang bản mới khi ghép hoặc bỏ. "Giữ" chỉ còn giữ khi bản mới vẫn hẹn
 * đúng mốc của bản gốc cũ, so bằng timestamp; mốc khác hoặc đã hiệu lực thì về mặc định và báo.
 */
export function carryEffectiveChoice(
  choice: EffectiveChoice,
  oldBase: WorkCalendarDto,
  latest: WorkCalendarDto,
  now: Date,
): { choice: EffectiveChoice; reset: boolean } {
  const usable =
    choice.mode === 'keep'
      ? isPendingEffective(latest, now) &&
        Date.parse(latest.effective_from) === Date.parse(oldBase.effective_from)
      : resolveEffectiveFrom(choice, latest, now).ok;
  return usable
    ? { choice, reset: false }
    : { choice: defaultEffectiveChoice(latest, now), reset: true };
}

/** Phút sớm nhất được chọn theo giờ +07:00, làm tròn lên khi bản gốc có giây lẻ. */
export function earliestEffectiveLocal(base: WorkCalendarDto): string {
  const minutes = Math.ceil(Date.parse(base.effective_from) / 60_000);
  return new Date(minutes * 60_000 + VN_OFFSET_MS).toISOString().slice(0, 16);
}

/** Ngày thuần, đổi chỗ chữ chứ không qua `Date` để không lệch múi giờ. */
export function formatYmd(ymd: string): string {
  const match = YMD_RE.exec(ymd);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : ymd;
}

interface ParsedHours {
  weekday_start: string;
  weekday_end: string;
  saturday_start: string | null;
  saturday_end: string | null;
  sunday_start: string | null;
  sunday_end: string | null;
}

function validateDayPair(
  startRaw: string,
  endRaw: string,
  startField: string,
  endField: string,
  errors: Record<string, string>,
): { start: string; end: string } | null {
  const start = startRaw.trim();
  const end = endRaw.trim();
  let ok = true;

  if (start === '') {
    errors[startField] = 'validation.timeRequired';
    ok = false;
  } else if (!HHMM_RE.test(start)) {
    errors[startField] = 'validation.timeInvalid';
    ok = false;
  }

  if (end === '') {
    errors[endField] = 'validation.timeRequired';
    ok = false;
  } else if (!HHMM_RE.test(end)) {
    errors[endField] = 'validation.timeInvalid';
    ok = false;
  }

  if (!ok) {
    return null;
  }
  if (end <= start) {
    errors[endField] = 'validation.endAfterStart';
    return null;
  }
  return { start, end };
}

function parseHoursDraft(hours: HoursDraft, errors: Record<string, string>): ParsedHours | null {
  const weekday = validateDayPair(
    hours.weekday_start,
    hours.weekday_end,
    'weekday_start',
    'weekday_end',
    errors,
  );

  const saturday = hours.saturdayOff
    ? { start: null, end: null }
    : validateDayPair(
        hours.saturday_start,
        hours.saturday_end,
        'saturday_start',
        'saturday_end',
        errors,
      );

  const sunday = hours.sundayOff
    ? { start: null, end: null }
    : validateDayPair(hours.sunday_start, hours.sunday_end, 'sunday_start', 'sunday_end', errors);

  if (weekday === null || saturday === null || sunday === null) {
    return null;
  }

  return {
    weekday_start: weekday.start,
    weekday_end: weekday.end,
    saturday_start: saturday.start,
    saturday_end: saturday.end,
    sunday_start: sunday.start,
    sunday_end: sunday.end,
  };
}

function isEffectiveChanged(
  choice: EffectiveChoice,
  resolvedEffective: string | undefined,
  base: WorkCalendarDto,
): boolean {
  if (choice.mode !== 'at' || resolvedEffective === undefined) {
    return false;
  }
  return Date.parse(resolvedEffective) !== Date.parse(base.effective_from);
}

export function buildCalendarCreate(
  scope: CreateScope,
  hours: HoursDraft,
  choice: EffectiveChoice,
  now: Date,
): BuildResult<CreateCalendarBody> {
  const errors: Record<string, string> = {};

  let customerId: number | null = null;
  let stationId: number | null = null;

  if (scope.scope === 'CUSTOMER_STATION' || scope.scope === 'CUSTOMER') {
    if (
      scope.customer_id === null ||
      !Number.isSafeInteger(scope.customer_id) ||
      scope.customer_id < 1
    ) {
      errors['customer_id'] = 'validation.customerRequired';
    } else {
      customerId = scope.customer_id;
    }
  }
  if (scope.scope === 'CUSTOMER_STATION' || scope.scope === 'STATION') {
    if (
      scope.station_id === null ||
      !Number.isSafeInteger(scope.station_id) ||
      scope.station_id < 1
    ) {
      errors['station_id'] = 'validation.stationRequired';
    } else {
      stationId = scope.station_id;
    }
  }

  const parsedHours = parseHoursDraft(hours, errors);
  const effective = resolveEffectiveFrom(choice, null, now);
  if (!effective.ok) {
    errors['effective_from'] = effective.error;
  }

  if (Object.keys(errors).length > 0 || parsedHours === null || !effective.ok) {
    return { ok: false, errors };
  }

  const input: CreateCalendarBody = {
    customer_id: customerId,
    station_id: stationId,
    weekday_start: parsedHours.weekday_start,
    weekday_end: parsedHours.weekday_end,
    saturday_start: parsedHours.saturday_start,
    saturday_end: parsedHours.saturday_end,
    sunday_start: parsedHours.sunday_start,
    sunday_end: parsedHours.sunday_end,
  };
  if (effective.value !== undefined) {
    input.effective_from = effective.value;
  }

  return { ok: true, input, changed: true };
}

export function buildCalendarUpdate(
  hours: HoursDraft,
  base: WorkCalendarDto,
  choice: EffectiveChoice,
  now: Date,
): BuildResult<UpdateCalendarBody> {
  const errors: Record<string, string> = {};

  const parsedHours = parseHoursDraft(hours, errors);
  const effective = resolveEffectiveFrom(choice, base, now);
  if (!effective.ok) {
    errors['effective_from'] = effective.error;
  }

  if (Object.keys(errors).length > 0 || parsedHours === null || !effective.ok) {
    return { ok: false, errors };
  }

  const input: UpdateCalendarBody = {
    weekday_start: parsedHours.weekday_start,
    weekday_end: parsedHours.weekday_end,
    saturday_start: parsedHours.saturday_start,
    saturday_end: parsedHours.saturday_end,
    sunday_start: parsedHours.sunday_start,
    sunday_end: parsedHours.sunday_end,
    base_version: base.version,
  };
  if (effective.value !== undefined) {
    input.effective_from = effective.value;
  }

  const hoursChanged =
    parsedHours.weekday_start !== base.weekday_start ||
    parsedHours.weekday_end !== base.weekday_end ||
    parsedHours.saturday_start !== base.saturday_start ||
    parsedHours.saturday_end !== base.saturday_end ||
    parsedHours.sunday_start !== base.sunday_start ||
    parsedHours.sunday_end !== base.sunday_end;

  const changed = hoursChanged || isEffectiveChanged(choice, effective.value, base);
  return { ok: true, input, changed };
}

export function buildHolidaysUpdate(
  rows: readonly HolidayRow[],
  base: WorkCalendarDto,
  choice: EffectiveChoice,
  now: Date,
): BuildResult<UpdateHolidaysInput> {
  const errors: Record<string, string> = {};

  if (rows.length > MAX_HOLIDAYS) {
    errors['holidays'] = 'validation.holidaysMax';
  }

  const seenDates = new Set<string>();
  const holidays: HolidayInput[] = [];

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!;
    const date = row.date.trim();
    let rowValid = true;

    if (date === '') {
      errors[`holidays.${i}.date`] = 'validation.holidayDateRequired';
      rowValid = false;
    } else if (!isValidYmd(date)) {
      errors[`holidays.${i}.date`] = 'validation.holidayDateInvalid';
      rowValid = false;
    } else if (seenDates.has(date)) {
      errors[`holidays.${i}.date`] = 'validation.holidayDateDuplicate';
      rowValid = false;
    } else {
      seenDates.add(date);
    }

    const normalizedName = normalizeText(row.name);
    if (normalizedName === null) {
      errors[`holidays.${i}.name`] = 'validation.holidayNameRequired';
      rowValid = false;
    } else if (normalizedName.length > MAX_HOLIDAY_NAME_LEN) {
      errors[`holidays.${i}.name`] = 'validation.holidayNameTooLong';
      rowValid = false;
    }

    if (rowValid && normalizedName !== null) {
      holidays.push({ date, name: normalizedName });
    }
  }

  const effective = resolveEffectiveFrom(choice, base, now);
  if (!effective.ok) {
    errors['effective_from'] = effective.error;
  }

  if (Object.keys(errors).length > 0 || !effective.ok) {
    return { ok: false, errors };
  }

  const input: UpdateHolidaysInput = {
    calendar_id: base.id,
    base_version: base.version,
    holidays,
  };
  if (effective.value !== undefined) {
    input.effective_from = effective.value;
  }

  const baseMap = new Map<string, string>();
  for (const h of base.holidays) {
    baseMap.set(h.date, normalizeText(h.name) ?? h.name);
  }
  let holidaysChanged = holidays.length !== baseMap.size;
  if (!holidaysChanged) {
    for (const h of holidays) {
      if (baseMap.get(h.date) !== h.name) {
        holidaysChanged = true;
        break;
      }
    }
  }

  const changed = holidaysChanged || isEffectiveChanged(choice, effective.value, base);
  return { ok: true, input, changed };
}

export function draftFromHours(base: WorkCalendarDto): HoursDraft {
  return {
    weekday_start: base.weekday_start,
    weekday_end: base.weekday_end,
    saturdayOff: base.saturday_start === null && base.saturday_end === null,
    saturday_start: base.saturday_start ?? '',
    saturday_end: base.saturday_end ?? '',
    sundayOff: base.sunday_start === null && base.sunday_end === null,
    sunday_start: base.sunday_start ?? '',
    sunday_end: base.sunday_end ?? '',
  };
}

interface DayUnit {
  off: boolean;
  start: string;
  end: string;
}

function readDayUnit(draft: HoursDraft, day: 'weekday' | 'saturday' | 'sunday'): DayUnit {
  if (day === 'weekday') {
    return { off: false, start: draft.weekday_start.trim(), end: draft.weekday_end.trim() };
  }
  if (day === 'saturday') {
    return draft.saturdayOff
      ? { off: true, start: '', end: '' }
      : { off: false, start: draft.saturday_start.trim(), end: draft.saturday_end.trim() };
  }
  return draft.sundayOff
    ? { off: true, start: '', end: '' }
    : { off: false, start: draft.sunday_start.trim(), end: draft.sunday_end.trim() };
}

function sameDayUnit(a: DayUnit, b: DayUnit): boolean {
  if (a.off && b.off) {
    return true;
  }
  return a.off === b.off && a.start === b.start && a.end === b.end;
}

function formatDayUnit(u: DayUnit): string | null {
  if (u.off) {
    return null;
  }
  return `${u.start}–${u.end}`;
}

export function mergeHoursDraft(
  mine: HoursDraft,
  oldBase: HoursDraft,
  newBase: HoursDraft,
): MergeResult<HoursDraft> {
  const conflicts: MergeConflict[] = [];

  const pickDay = (day: 'weekday' | 'saturday' | 'sunday'): 'mine' | 'new' => {
    const mineU = readDayUnit(mine, day);
    const oldU = readDayUnit(oldBase, day);
    const newU = readDayUnit(newBase, day);

    const mineChanged = !sameDayUnit(mineU, oldU);
    if (!mineChanged) {
      return 'new';
    }
    const newChanged = !sameDayUnit(newU, oldU);
    if (!newChanged || sameDayUnit(mineU, newU)) {
      return 'mine';
    }
    conflicts.push({
      path: day,
      mine: formatDayUnit(mineU),
      theirs: formatDayUnit(newU),
    });
    return 'new';
  };

  const weekdaySource = pickDay('weekday') === 'mine' ? mine : newBase;
  const saturdaySource = pickDay('saturday') === 'mine' ? mine : newBase;
  const sundaySource = pickDay('sunday') === 'mine' ? mine : newBase;

  const merged: HoursDraft = {
    weekday_start: weekdaySource.weekday_start,
    weekday_end: weekdaySource.weekday_end,
    saturdayOff: saturdaySource.saturdayOff,
    saturday_start: saturdaySource.saturday_start,
    saturday_end: saturdaySource.saturday_end,
    sundayOff: sundaySource.sundayOff,
    sunday_start: sundaySource.sunday_start,
    sunday_end: sundaySource.sunday_end,
  };

  return { merged, conflicts };
}

export function mergeHolidays(
  mine: readonly HolidayRow[],
  oldBase: readonly HolidayInput[],
  newBase: readonly HolidayInput[],
): MergeResult<HolidayRow[]> {
  const oldMap = new Map<string, { raw: string; normalized: string }>();
  for (const h of oldBase) {
    const normalized = normalizeText(h.name) ?? h.name.trim();
    oldMap.set(h.date, { raw: h.name, normalized });
  }

  const newMap = new Map<string, { raw: string; normalized: string }>();
  for (const h of newBase) {
    const normalized = normalizeText(h.name) ?? h.name.trim();
    newMap.set(h.date, { raw: h.name, normalized });
  }

  const mineMap = new Map<string, { key: string; raw: string; normalized: string }>();
  for (const row of mine) {
    const date = row.date.trim();
    if (date === '' || mineMap.has(date)) {
      continue;
    }
    const normalized = normalizeText(row.name) ?? row.name.trim();
    mineMap.set(date, { key: row.key, raw: row.name, normalized });
  }

  const allDates = Array.from(
    new Set<string>([...oldMap.keys(), ...newMap.keys(), ...mineMap.keys()]),
  ).sort((a, b) => a.localeCompare(b));

  const merged: HolidayRow[] = [];
  const conflicts: MergeConflict[] = [];
  const usedKeys = new Set<string>();
  const allocateKey = (preferred: string | undefined, date: string): string => {
    const base = preferred !== undefined && preferred !== '' ? preferred : `h-${date}`;
    if (!usedKeys.has(base)) {
      usedKeys.add(base);
      return base;
    }
    let suffix = 1;
    let candidate = `h-${date}-${suffix}`;
    while (usedKeys.has(candidate)) {
      suffix += 1;
      candidate = `h-${date}-${suffix}`;
    }
    usedKeys.add(candidate);
    return candidate;
  };

  for (const date of allDates) {
    const oldEntry = oldMap.get(date) ?? null;
    const newEntry = newMap.get(date) ?? null;
    const mineEntry = mineMap.get(date) ?? null;

    const oldNorm = oldEntry?.normalized ?? null;
    const newNorm = newEntry?.normalized ?? null;
    const mineNorm = mineEntry?.normalized ?? null;

    const mineChanged = mineNorm !== oldNorm;
    const newChanged = newNorm !== oldNorm;

    if (!mineChanged) {
      if (newEntry !== null) {
        merged.push({
          key: allocateKey(mineEntry?.key, date),
          date,
          name: newEntry.raw,
        });
      }
      continue;
    }

    if (!newChanged || mineNorm === newNorm) {
      if (mineEntry !== null) {
        merged.push({
          key: allocateKey(mineEntry.key, date),
          date,
          name: mineEntry.raw,
        });
      }
      continue;
    }

    conflicts.push({
      path: date,
      mine: mineEntry !== null ? mineEntry.raw : null,
      theirs: newEntry !== null ? newEntry.raw : null,
    });

    if (newEntry !== null) {
      merged.push({
        key: allocateKey(mineEntry?.key, date),
        date,
        name: newEntry.raw,
      });
    }
  }

  return { merged, conflicts };
}
