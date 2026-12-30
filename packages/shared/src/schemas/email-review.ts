import { z } from 'zod';
import { pageQuerySchema } from '../api.js';
import { optionalQuery, requiredNormalizedText, vnFirstDate, vnLastDate } from './email-fields.js';
import { vnDayRange, type EmailEquipmentDto, type EmailListItemDto } from './email.js';

const PG_INT_MAX = 2_147_483_647;
const DAY_MS = 24 * 60 * 60 * 1000;

/** What a person marks as right or wrong in one mail, in the order of the screen. */
export const REVIEW_FIELDS = [
  'reference_no',
  'equipment',
  'fault_start_time',
  'fault_description',
  'tower',
  'contact',
  'lifecycle',
] as const;
export type ReviewField = (typeof REVIEW_FIELDS)[number];

/** Each of these has to reach `REVIEW_TARGET` on its own (D28). */
export const REQUIRED_REVIEW_FIELDS = [
  'reference_no',
  'equipment',
  'fault_start_time',
  'fault_description',
  'tower',
] as const satisfies readonly ReviewField[];
export const REVIEW_TARGET = 0.97;

export const REVIEW_LINES = ['CRS', 'VTM', 'CDM'] as const;
export type ReviewLine = (typeof REVIEW_LINES)[number];

/** `STALE`: the mail was read again with another result after the review. */
export const REVIEW_STATUSES = ['TODO', 'DONE', 'STALE'] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

export const EMAIL_REVIEW_MAX_DAYS = 366;

export const saveEmailReviewSchema = z.strictObject({
  /** 0 when nobody has reviewed the mail yet, so `baseVersionSchema` does not fit. */
  base_version: z.number().int().min(0).max(PG_INT_MAX),
  reading_hash: z.string().regex(/^[0-9a-f]{64}$/, 'Must be a SHA-256 in lowercase hex'),
  correct: z.strictObject({
    reference_no: z.boolean(),
    equipment: z.boolean(),
    fault_start_time: z.boolean(),
    fault_description: z.boolean(),
    tower: z.boolean(),
    contact: z.boolean(),
    lifecycle: z.boolean(),
  } satisfies Record<ReviewField, z.ZodBoolean>),
  note: requiredNormalizedText(500).nullable(),
});

export type SaveEmailReviewInput = z.infer<typeof saveEmailReviewSchema>;

const emptyAsMissing = (val: unknown) => (val === '' ? undefined : val);

/** The server fills in the last seven days when both dates are missing. */
const periodQuerySchema = z.object({
  line: z.preprocess(emptyAsMissing, z.enum(REVIEW_LINES).default('CRS')),
  from: optionalQuery(vnFirstDate),
  to: optionalQuery(vnLastDate),
});

interface Period {
  from?: string | undefined;
  to?: string | undefined;
}

function checkPeriod({ from, to }: Period, ctx: z.RefinementCtx): void {
  const refuse = (path: 'from' | 'to', message: string) =>
    ctx.addIssue({ code: 'custom', path: [path], message });
  if (from === undefined || to === undefined) {
    if (from !== to) {
      refuse(from === undefined ? 'from' : 'to', 'from and to must be given together');
    }
    return;
  }
  if (from > to) {
    refuse('to', 'to must not be before from');
    return;
  }
  const range = vnDayRange({ from, to });
  if (range.to.getTime() - range.from.getTime() > EMAIL_REVIEW_MAX_DAYS * DAY_MS) {
    refuse('to', `Date range must not exceed ${EMAIL_REVIEW_MAX_DAYS} days`);
  }
}

export const listEmailReviewsQuerySchema = pageQuerySchema
  .extend({
    ...periodQuerySchema.shape,
    status: z.preprocess(emptyAsMissing, z.enum(REVIEW_STATUSES).default('TODO')),
  })
  .superRefine(checkPeriod);

export type ListEmailReviewsQuery = z.infer<typeof listEmailReviewsQuerySchema>;

export const emailReviewSummaryQuerySchema = periodQuerySchema.superRefine(checkPeriod);

export type EmailReviewSummaryQuery = z.infer<typeof emailReviewSummaryQuerySchema>;

export interface EmailReviewItemDto {
  email: EmailListItemDto;
  /** What the machine read. `equipment` is the device it matched, never one chosen by hand. */
  reading: {
    reference_no: string | null;
    equipment: EmailEquipmentDto | null;
    fault_start_time: string | null;
    fault_description: string;
    tower: 'LEFT' | 'RIGHT';
    tower_inferred: boolean;
    contact: { name: string; phone: string; source: 'EMAIL' | 'DANH_BA' } | null;
    lifecycle: string | null;
  };
  /** Sent back with the review, so that nobody reviews a reading that has changed since. */
  reading_hash: string;
  review: {
    version: number;
    stale: boolean;
    correct: Record<ReviewField, boolean>;
    note: string | null;
    reviewed_by: { id: number; full_name: string } | null;
    reviewed_at: string;
  } | null;
}

export interface EmailReviewSummaryDto {
  line: ReviewLine;
  from: string;
  to: string;
  /** `reviewed + stale + unreviewed`. */
  total: number;
  reviewed: number;
  stale: number;
  unreviewed: number;
  /** Assignments of the period whose device was not found, including ones reviewed before (Q10). Their line is not known. */
  unmatched: number;
  /** Assignments of the period whose device has no line in the catalogue. */
  unknown_line: number;
  /** Every field, in the order of `REVIEW_FIELDS`. Only counts reviews that are not stale. */
  fields: {
    field: ReviewField;
    required: boolean;
    correct: number;
    wrong: number;
    /** `correct / (correct + wrong)`, not rounded; null when nothing was reviewed. */
    rate: number | null;
  }[];
  /** Null when nothing was reviewed. */
  meets_target: boolean | null;
}

/** The device counts by its id only, so that a new name or station does not end a review. */
type HashedReading = Omit<EmailReviewItemDto['reading'], 'equipment'> & {
  equipment: { id: number } | null;
};

const nfc = (text: string | null) => text && text.normalize('NFC');

/**
 * The text whose SHA-256 is `reading_hash`. The first value is the version of this calculation: a
 * change of the list ends every review made before.
 */
export function readingHashInput(r: HashedReading): string {
  const { contact } = r;
  return JSON.stringify([
    1,
    nfc(r.reference_no),
    r.equipment?.id ?? null,
    r.fault_start_time && new Date(r.fault_start_time).toISOString(),
    nfc(r.fault_description),
    r.tower,
    r.tower_inferred,
    contact && [nfc(contact.name), nfc(contact.phone), contact.source],
    nfc(r.lifecycle),
  ]);
}

/**
 * A rate as people see it, in percent, rounded down to one decimal: 96.96 % must not look like the
 * target of 97 %. From the counts, because `0.29 * 100` is less than 29.
 */
export function reviewRatePercent(correct: number, wrong: number): number | null {
  const reviewed = correct + wrong;
  return reviewed === 0 ? null : Math.floor((correct * 1000) / reviewed) / 10;
}
