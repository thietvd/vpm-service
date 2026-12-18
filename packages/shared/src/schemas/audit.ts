import { z } from 'zod';
import { pageQuerySchema } from '../api.js';

const PG_INT_MAX = 2_147_483_647;
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export const AUDIT_DEFAULT_RANGE_DAYS = 30;
export const AUDIT_MAX_RANGE_DAYS = 366;

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME_WITH_TZ_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|([+-])(\d{2}):(\d{2}))$/;

interface ParsedAuditBoundary {
  date: Date;
  dateOnly: boolean;
  vnDayIndex: number;
}

export interface AuditDateRange {
  from: Date;
  to: Date;
  toExclusive: boolean;
  calendarDays: number;
}

export type AuditDateRangeResult =
  | { ok: true; range: AuditDateRange }
  | {
      ok: false;
      code: 'AUDIT_RANGE_INVALID';
      field: 'to';
      reason: 'INVERTED' | 'EXCEEDS_MAX_DAYS';
    };

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function toVnDayIndex(d: Date): number {
  return Math.floor((d.getTime() + VN_OFFSET_MS) / DAY_MS);
}

function startOfVnDay(vnDayIndex: number): Date {
  return new Date(vnDayIndex * DAY_MS - VN_OFFSET_MS);
}

function parseBoundaryDate(raw: string): ParsedAuditBoundary | null {
  const dateOnly = DATE_ONLY_RE.exec(raw);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    if (!isValidCalendarDate(year, month, day)) {
      return null;
    }
    const vnDayIndex = Math.floor(Date.UTC(year, month - 1, day) / DAY_MS);
    return {
      date: startOfVnDay(vnDayIndex),
      dateOnly: true,
      vnDayIndex,
    };
  }

  const isoMatch = ISO_DATETIME_WITH_TZ_RE.exec(raw);
  if (!isoMatch) {
    return null;
  }

  const year = Number(isoMatch[1]);
  const month = Number(isoMatch[2]);
  const day = Number(isoMatch[3]);
  const hour = Number(isoMatch[4]);
  const minute = Number(isoMatch[5]);
  const second = Number(isoMatch[6]);
  if (!isValidCalendarDate(year, month, day) || hour > 23 || minute > 59 || second > 59) {
    return null;
  }

  if (isoMatch[7] !== undefined) {
    const tzHour = Number(isoMatch[8]);
    const tzMinute = Number(isoMatch[9]);
    if (tzHour > 23 || tzMinute > 59) {
      return null;
    }
  }

  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }
  return {
    date: parsed,
    dateOnly: false,
    vnDayIndex: toVnDayIndex(parsed),
  };
}

function createBoundaryDateSchema(bound: 'from' | 'to') {
  return z.preprocess(
    (val) => (typeof val === 'string' && val.trim().length === 0 ? undefined : val),
    z
      .string()
      .trim()
      .superRefine((val, ctx) => {
        if (parseBoundaryDate(val) === null) {
          ctx.addIssue({
            code: 'custom',
            message: `${bound} must be a valid YYYY-MM-DD or ISO 8601 datetime with timezone`,
          });
        }
      })
      .optional(),
  );
}

export function resolveAuditDateRange(
  input: { from?: string; to?: string },
  now: Date = new Date(),
): AuditDateRangeResult {
  if (Number.isNaN(now.getTime())) {
    throw new RangeError('Invalid reference timestamp');
  }

  const rawFrom = input.from?.trim() || undefined;
  const rawTo = input.to?.trim() || undefined;

  const parsedFrom = rawFrom !== undefined ? parseBoundaryDate(rawFrom) : null;
  if (rawFrom !== undefined && parsedFrom === null) {
    throw new RangeError('Invalid audit from boundary');
  }

  const parsedTo = rawTo !== undefined ? parseBoundaryDate(rawTo) : null;
  if (rawTo !== undefined && parsedTo === null) {
    throw new RangeError('Invalid audit to boundary');
  }

  let fromDay: number;
  let toDay: number;
  let fromDate: Date;
  let toDate: Date;
  let toExclusive: boolean;

  if (parsedFrom === null && parsedTo === null) {
    toDay = toVnDayIndex(now);
    fromDay = toDay - (AUDIT_DEFAULT_RANGE_DAYS - 1);
    fromDate = startOfVnDay(fromDay);
    toDate = startOfVnDay(toDay + 1);
    toExclusive = true;
  } else if (parsedFrom !== null && parsedTo === null) {
    fromDay = parsedFrom.vnDayIndex;
    toDay = fromDay + (AUDIT_DEFAULT_RANGE_DAYS - 1);
    fromDate = parsedFrom.date;
    toDate = startOfVnDay(toDay + 1);
    toExclusive = true;
  } else if (parsedFrom === null && parsedTo !== null) {
    toDay = parsedTo.vnDayIndex;
    fromDay = toDay - (AUDIT_DEFAULT_RANGE_DAYS - 1);
    fromDate = startOfVnDay(fromDay);
    toDate = parsedTo.dateOnly ? startOfVnDay(toDay + 1) : parsedTo.date;
    toExclusive = parsedTo.dateOnly;
  } else {
    fromDay = parsedFrom!.vnDayIndex;
    toDay = parsedTo!.vnDayIndex;
    fromDate = parsedFrom!.date;
    toDate = parsedTo!.dateOnly ? startOfVnDay(toDay + 1) : parsedTo!.date;
    toExclusive = parsedTo!.dateOnly;

    const isInverted = toExclusive
      ? fromDate.getTime() >= toDate.getTime()
      : fromDate.getTime() > toDate.getTime();
    if (isInverted) {
      return {
        ok: false,
        code: 'AUDIT_RANGE_INVALID',
        field: 'to',
        reason: 'INVERTED',
      };
    }

    const calendarDays = toDay - fromDay + 1;
    if (calendarDays > AUDIT_MAX_RANGE_DAYS) {
      return {
        ok: false,
        code: 'AUDIT_RANGE_INVALID',
        field: 'to',
        reason: 'EXCEEDS_MAX_DAYS',
      };
    }
  }

  return {
    ok: true,
    range: {
      from: fromDate,
      to: toDate,
      toExclusive,
      calendarDays: toDay - fromDay + 1,
    },
  };
}

const optionalTrimmedString = z
  .string()
  .trim()
  .max(100)
  .transform((val) => (val.length === 0 ? undefined : val))
  .optional();

const optionalPositiveInt = z.preprocess(
  (val) => (val === '' || val === undefined ? undefined : val),
  z.coerce.number().int().min(1).max(PG_INT_MAX).optional(),
);

export const listAuditQuerySchema = pageQuerySchema.extend({
  entity: optionalTrimmedString,
  entity_id: optionalTrimmedString,
  user_id: optionalPositiveInt,
  from: createBoundaryDateSchema('from'),
  to: createBoundaryDateSchema('to'),
});

export type ListAuditQuery = z.infer<typeof listAuditQuerySchema>;

export interface AuditLogDto {
  id: number;
  entity: string;
  entity_id: string;
  field: string | null;
  old_value: string | null;
  new_value: string | null;
  user_id: number | null;
  at: string;
  source: 'WEB' | 'APP' | 'SYSTEM' | 'EMAIL';
}
