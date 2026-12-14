import { z } from 'zod';
import { pageQuerySchema } from '../api.js';

const PG_INT_MAX = 2_147_483_647;

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME_WITH_TZ_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function parseBoundaryDate(raw: string, bound: 'from' | 'to'): Date | null {
  const dateOnly = DATE_ONLY_RE.exec(raw);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    if (!isValidCalendarDate(year, month, day)) {
      return null;
    }
    const iso = bound === 'from' ? `${raw}T00:00:00.000+07:00` : `${raw}T23:59:59.999+07:00`;
    const parsed = new Date(iso);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  if (!ISO_DATETIME_WITH_TZ_RE.test(raw)) {
    return null;
  }
  const datePart = raw.slice(0, 10);
  const match = DATE_ONLY_RE.exec(datePart);
  if (!match || !isValidCalendarDate(Number(match[1]), Number(match[2]), Number(match[3]))) {
    return null;
  }
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function createBoundaryDateSchema(bound: 'from' | 'to') {
  return z.preprocess(
    (val) => (typeof val === 'string' && val.trim().length === 0 ? undefined : val),
    z
      .string()
      .trim()
      .superRefine((val, ctx) => {
        if (parseBoundaryDate(val, bound) === null) {
          ctx.addIssue({
            code: 'custom',
            message: `${bound} must be a valid YYYY-MM-DD or ISO 8601 datetime with timezone`,
          });
        }
      })
      .transform((val) => parseBoundaryDate(val, bound)!)
      .optional(),
  );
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
