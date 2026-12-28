import { z } from 'zod';
import { normalizeText } from '../text.js';

const PG_INT_MAX = 2_147_483_647;

export const CALENDAR_SCOPES = ['CUSTOMER_STATION', 'CUSTOMER', 'STATION', 'DEFAULT'] as const;
export type CalendarScope = (typeof CALENDAR_SCOPES)[number];

export const SLA_CONFIG_DEFAULTS = {
  feedback_threshold_minutes: 30,
  early_arrival_warn_minutes: 180,
  subtract_pause: false,
  running_hours_per_day: 13,
} as const;

const HHMM_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;
const YMD_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function isValidYmd(value: string): boolean {
  if (!YMD_REGEX.test(value)) {
    return false;
  }
  const [yStr, mStr, dStr] = value.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() + 1 === m && dt.getUTCDate() === d;
}

function isExactPositiveTwoDecimals(value: number): boolean {
  const rounded = Math.round(value * 100) / 100;
  return rounded === value && rounded > 0;
}

const requiredNormalizedText = (maxLen: number) =>
  z
    .string()
    .transform((val) => normalizeText(val) ?? '')
    .pipe(z.string().min(1).max(maxLen));

const positiveIntId = z.number().int().min(1).max(PG_INT_MAX);

const baseVersionSchema = z.number().int().min(1).max(PG_INT_MAX).nullable();

const hhmmSchema = z.string().regex(HHMM_REGEX, 'Time must be HH:MM between 00:00 and 23:59');

const isoDateSchema = z
  .string()
  .regex(YMD_REGEX, 'Date must be in YYYY-MM-DD format')
  .refine(isValidYmd, 'Date must be a valid calendar date');

const isoDatetimeWithOffsetSchema = z.iso
  .datetime({ offset: true })
  .refine((val) => Number.isFinite(Date.parse(val)), 'Invalid ISO 8601 timestamp with timezone');

const commitmentHoursSchema = z
  .number()
  .finite()
  .gt(0, 'Hours must be greater than 0')
  .lte(1000, 'Hours must not exceed 1000')
  .refine(isExactPositiveTwoDecimals, 'Hours must be positive with at most 2 decimal places');

const runningHoursPerDaySchema = z
  .number()
  .finite()
  .gt(0, 'Running hours per day must be greater than 0')
  .lte(24, 'Running hours per day must not exceed 24')
  .refine(
    isExactPositiveTwoDecimals,
    'Running hours per day must be positive with at most 2 decimal places',
  );

const positiveMinutesSchema = z.number().int().min(1).max(60_000);

// --- SLA Levels & Commitments ---

export const createSlaLevelSchema = z.strictObject({
  name: requiredNormalizedText(200),
  active: z.boolean().optional().default(true),
});

export type CreateSlaLevelInput = z.infer<typeof createSlaLevelSchema>;

export const slaCommitmentInputSchema = z.strictObject({
  with_part: z.boolean(),
  response_hours: commitmentHoursSchema,
  handling_hours: commitmentHoursSchema,
  tat_hours: commitmentHoursSchema,
  early_arrival_warn_minutes: positiveMinutesSchema.nullable(),
  base_version: baseVersionSchema,
});

export type SlaCommitmentInput = z.infer<typeof slaCommitmentInputSchema>;

export const updateSlaLevelSchema = z
  .strictObject({
    name: requiredNormalizedText(200).optional(),
    active: z.boolean().optional(),
    commitments: z.array(slaCommitmentInputSchema).max(2).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.commitments && data.commitments.length > 1) {
      const seen = new Set<boolean>();
      for (let i = 0; i < data.commitments.length; i++) {
        const item = data.commitments[i]!;
        if (seen.has(item.with_part)) {
          ctx.addIssue({
            code: 'custom',
            path: ['commitments', i, 'with_part'],
            message: 'Duplicate with_part entry in commitments',
          });
        }
        seen.add(item.with_part);
      }
    }
  });

export type UpdateSlaLevelInput = z.infer<typeof updateSlaLevelSchema>;

export interface SlaCommitmentDto {
  id: number;
  sla_level_id: number;
  with_part: boolean;
  response_hours: number;
  handling_hours: number;
  tat_hours: number;
  early_arrival_warn_minutes: number | null;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface SlaLevelDto {
  id: number;
  name: string;
  active: boolean;
  commitments: {
    without_part: SlaCommitmentDto | null;
    with_part: SlaCommitmentDto | null;
  };
  created_at: string;
  updated_at: string;
}

// --- Work Calendars & Holidays ---

export const holidayInputSchema = z.strictObject({
  date: isoDateSchema,
  name: requiredNormalizedText(200),
});

export type HolidayInput = z.infer<typeof holidayInputSchema>;

const holidaysArraySchema = z
  .array(holidayInputSchema)
  .max(500)
  .superRefine((items, ctx) => {
    const seen = new Set<string>();
    for (let i = 0; i < items.length; i++) {
      const item = items[i]!;
      if (seen.has(item.date)) {
        ctx.addIssue({
          code: 'custom',
          path: [i, 'date'],
          message: `Duplicate holiday date: ${item.date}`,
        });
      }
      seen.add(item.date);
    }
  });

function validateCalendarHours(
  data: {
    weekday_start: string;
    weekday_end: string;
    saturday_start: string | null;
    saturday_end: string | null;
    sunday_start: string | null;
    sunday_end: string | null;
  },
  ctx: z.RefinementCtx,
): void {
  if (data.weekday_end <= data.weekday_start) {
    ctx.addIssue({
      code: 'custom',
      path: ['weekday_end'],
      message: 'weekday_end must be greater than weekday_start',
    });
  }

  const satStartNull = data.saturday_start === null;
  const satEndNull = data.saturday_end === null;
  if (satStartNull !== satEndNull) {
    ctx.addIssue({
      code: 'custom',
      path: [satStartNull ? 'saturday_start' : 'saturday_end'],
      message: 'saturday_start and saturday_end must both be null or both be provided',
    });
  } else if (data.saturday_start !== null && data.saturday_end !== null) {
    if (data.saturday_end <= data.saturday_start) {
      ctx.addIssue({
        code: 'custom',
        path: ['saturday_end'],
        message: 'saturday_end must be greater than saturday_start',
      });
    }
  }

  const sunStartNull = data.sunday_start === null;
  const sunEndNull = data.sunday_end === null;
  if (sunStartNull !== sunEndNull) {
    ctx.addIssue({
      code: 'custom',
      path: [sunStartNull ? 'sunday_start' : 'sunday_end'],
      message: 'sunday_start and sunday_end must both be null or both be provided',
    });
  } else if (data.sunday_start !== null && data.sunday_end !== null) {
    if (data.sunday_end <= data.sunday_start) {
      ctx.addIssue({
        code: 'custom',
        path: ['sunday_end'],
        message: 'sunday_end must be greater than sunday_start',
      });
    }
  }
}

export const createCalendarSchema = z
  .strictObject({
    customer_id: positiveIntId.nullable(),
    station_id: positiveIntId.nullable(),
    weekday_start: hhmmSchema,
    weekday_end: hhmmSchema,
    saturday_start: hhmmSchema.nullable(),
    saturday_end: hhmmSchema.nullable(),
    sunday_start: hhmmSchema.nullable(),
    sunday_end: hhmmSchema.nullable(),
    timezone: z.literal('+07:00').optional().default('+07:00'),
    effective_from: isoDatetimeWithOffsetSchema.optional(),
    holidays: holidaysArraySchema.optional().default([]),
  })
  .superRefine(validateCalendarHours);

export type CreateCalendarInput = z.infer<typeof createCalendarSchema>;

export const updateCalendarSchema = z
  .strictObject({
    customer_id: positiveIntId.nullable().optional(),
    station_id: positiveIntId.nullable().optional(),
    weekday_start: hhmmSchema,
    weekday_end: hhmmSchema,
    saturday_start: hhmmSchema.nullable(),
    saturday_end: hhmmSchema.nullable(),
    sunday_start: hhmmSchema.nullable(),
    sunday_end: hhmmSchema.nullable(),
    timezone: z.literal('+07:00').optional().default('+07:00'),
    effective_from: isoDatetimeWithOffsetSchema.optional(),
    holidays: holidaysArraySchema.optional(),
    base_version: baseVersionSchema,
  })
  .superRefine(validateCalendarHours);

export type UpdateCalendarInput = z.infer<typeof updateCalendarSchema>;

export const listHolidaysQuerySchema = z.strictObject({
  calendar_id: z
    .string()
    .regex(/^[1-9]\d*$/, 'calendar_id must be a positive integer')
    .transform((val) => Number(val))
    .refine((num) => Number.isSafeInteger(num) && num >= 1 && num <= PG_INT_MAX, {
      message: 'calendar_id must be a valid 32-bit positive integer',
    }),
});

export type ListHolidaysQuery = z.infer<typeof listHolidaysQuerySchema>;

export const updateHolidaysSchema = z.strictObject({
  calendar_id: positiveIntId,
  base_version: baseVersionSchema,
  effective_from: isoDatetimeWithOffsetSchema.optional(),
  holidays: holidaysArraySchema,
});

export type UpdateHolidaysInput = z.infer<typeof updateHolidaysSchema>;

export interface HolidayDto {
  id: number;
  calendar_id: number;
  date: string;
  name: string;
  created_at: string;
  updated_at: string;
}

export interface WorkCalendarDto {
  id: number;
  customer_id: number | null;
  station_id: number | null;
  weekday_start: string;
  weekday_end: string;
  saturday_start: string | null;
  saturday_end: string | null;
  sunday_start: string | null;
  sunday_end: string | null;
  timezone: '+07:00';
  version: number;
  effective_from: string;
  holidays: HolidayDto[];
  /** Whether the caller may change the calendar. It follows the station scope, not the version. */
  can_edit: boolean;
  created_at: string;
  updated_at: string;
}

export interface ResolvedCalendar {
  calendarId: number;
  version: number;
  scope: CalendarScope;
  stationId: number | null;
  weekday: [string, string];
  saturday: [string, string] | null;
  sunday: [string, string] | null;
  holidays: string[];
}

// --- SLA Config ---

export const updateSlaConfigSchema = z.strictObject({
  feedback_threshold_minutes: positiveMinutesSchema,
  early_arrival_warn_minutes: positiveMinutesSchema,
  subtract_pause: z.boolean(),
  running_hours_per_day: runningHoursPerDaySchema,
  base_version: baseVersionSchema,
});

export type UpdateSlaConfigInput = z.infer<typeof updateSlaConfigSchema>;

export interface SlaConfigDto {
  customer_id: number;
  feedback_threshold_minutes: number;
  early_arrival_warn_minutes: number;
  subtract_pause: boolean;
  running_hours_per_day: number;
  rule_version: number | null;
  is_default: boolean;
}
