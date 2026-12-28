import { z } from 'zod';
import { pageQuerySchema } from '../api.js';
import {
  EMAIL_MODES,
  EMAIL_STATES,
  MANUAL_QUEUE_REASONS,
  SKIP_REASONS,
  type EmailMode,
  type EmailState,
  type ManualQueueReason,
  type SkipReason,
  type TicketWarningFlag,
} from '../email-codes.js';
import type { EquipmentLookupResult } from '../equipment.js';
import { columnKey, normalizeText } from '../text.js';
import { baseVersionSchema } from './base-version.js';
import type { EmailTemplateDefinition, EmailTemplateFields } from './email-template.js';

const PG_INT_MAX = 2_147_483_647;
const DAY_MS = 24 * 60 * 60 * 1000;

// --- Parsed content ---

/**
 * Content of `email_message.parsed` (design §12.2). `v` is the version of this structure. The values
 * are written out because `@vpm/email-parser` depends on this package.
 */
export interface ParsedEmailV1 {
  v: 1;
  subject_ok: boolean;
  email_type: 'TU_DONG' | 'NGUOI_NHAP';
  has_field_table: boolean;
  terminal_no: string | null;
  reference_no: string | null;
  atm_name: { machine_type: string; location_tag: string };
  address: string;
  /** The last line that is not empty, also when TMS sends an unknown step. */
  step: string;
  step_valid: boolean;
  tms_step_raw: string;
  /** ISO 8601, `+07:00`. */
  fault_start_time: string | null;
  problem_lines: string[];
  fault_description: string;
  fault_name: string;
  intro_text: string;
  intro_fault_name: string;
  fault_category: string | null;
  /** Table, then row, then cell. */
  events: string[][][];
  tower: {
    tower: 'LEFT' | 'RIGHT';
    tower_note: string | null;
    tower_inferred: boolean;
    tower_key: string;
  };
  contacts: { raw: string; name: string; phone: string | null; email: string | null }[];
  is_review_fault: boolean;
  /** Null when the mail is not an assignment, or has no `ATM ID`. */
  match: {
    result: EquipmentLookupResult;
    no_type: 2;
    reason: 'KHONG_TIM_THAY_THIET_BI' | 'NHIEU_THIET_BI' | 'KHAC_KHACH_HANG' | null;
  } | null;
  /** Only when the device matched (`match.reason` is null). */
  enrich: {
    equipment_id: number;
    station_id: number;
    branch_id: number | null;
    equipment_type: string | null;
    equipment_line: string | null;
    sla_level_id: number | null;
    contact: { source: 'EMAIL' | 'DANH_BA'; name: string; phone: string } | null;
  } | null;
  warning_flags: TicketWarningFlag[];
  /** Assignment whose `header_date` is later than a Close already received. */
  after_close: boolean;
  repeat: { repeat: boolean; same_problem: boolean | null };
}

// --- Messages ---

export interface EmailEquipmentDto {
  id: number;
  serial_no: string;
  terminal_no: string | null;
  equipment_type: string | null;
  station: { id: number; name: string };
}

export interface EmailListItemDto {
  id: number;
  received_at: string;
  sender: string;
  subject: string;
  state: EmailState;
  reason: SkipReason | ManualQueueReason | null;
  /** A `Lifecycle` of `@vpm/email-parser`, which the web app does not import. */
  lifecycle: string | null;
  customer: { id: number; name: string } | null;
  reference_no: string | null;
  step: string | null;
  terminal_no: string | null;
  /** The device that decides who may see the mail. */
  equipment: EmailEquipmentDto | null;
  /** Chosen by hand on this mail, matched from this mail, or taken from the first assignment. */
  equipment_from: 'MANUAL' | 'MAIL' | 'INCIDENT' | null;
  has_manual_edit: boolean;
}

export interface EmailManualEditDto {
  equipment: EmailEquipmentDto | null;
  /** A device was chosen but is outside the scope of the viewer; `equipment` is null then. */
  equipment_hidden: boolean;
  reference_no: string | null;
  fault_start_time: string | null;
  fault_description: string | null;
  tower: 'LEFT' | 'RIGHT' | null;
  contact_name: string | null;
  contact_phone: string | null;
  edited_by: { id: number; full_name: string } | null;
  edited_at: string;
}

export const EMAIL_ACTIONS = ['EDIT', 'IGNORE', 'REPROCESS'] as const;
export type EmailAction = (typeof EMAIL_ACTIONS)[number];

export interface EmailDetailDto extends EmailListItemDto {
  header_date: string | null;
  auth_result: { spf: string | null; dkim: string | null; dmarc: string | null } | null;
  has_attachment: boolean | null;
  has_source: boolean;
  /** When the source was deleted at the end of its retention time. */
  source_deleted_at: string | null;
  template: { id: number; name: string; version: number | null } | null;
  parsed: ParsedEmailV1 | null;
  manual: EmailManualEditDto | null;
  ignored: { note: string; by: { id: number; full_name: string } | null; at: string } | null;
  retry_count: number;
  last_error: string | null;
  processed_at: string | null;
  version: number;
  allowed_actions: EmailAction[];
}

/** `email` is null when the change is saved but the mail has just left the scope of the caller. */
export interface EmailActionResultDto {
  email: EmailDetailDto | null;
}

/**
 * PostgreSQL has no year 0. `0001-01-01T00:00+07:00` is still in the year 0 of UTC, so a range starts
 * one day later at the earliest. The end of that day is in the year 1, so a range may end on it.
 */
const vnFirstDate = z.iso.date().refine((val) => val >= '0001-01-02', 'Date is out of range');
const vnLastDate = z.iso.date().refine((val) => val >= '0001-01-01', 'Date is out of range');

function isRangeInOrder(range: { from?: string | undefined; to?: string | undefined }): boolean {
  return range.from === undefined || range.to === undefined || range.from <= range.to;
}

const startOfVnDay = (day: string) => new Date(`${day}T00:00:00+07:00`);

/** The whole `+07:00` days `from` to `to` as instants in `[from, to)`. A missing bound stays open. */
export function vnDayRange(range: { from: string; to: string }): { from: Date; to: Date };
export function vnDayRange(range: { from?: string | undefined; to?: string | undefined }): {
  from: Date | undefined;
  to: Date | undefined;
};
export function vnDayRange(range: { from?: string | undefined; to?: string | undefined }) {
  return {
    from: range.from === undefined ? undefined : startOfVnDay(range.from),
    to: range.to === undefined ? undefined : new Date(startOfVnDay(range.to).getTime() + DAY_MS),
  };
}

/** An empty query parameter counts as missing, like in the other lists. Not for `q` and `handled`. */
const optionalQuery = <T extends z.ZodType>(schema: T) =>
  z.preprocess((val) => (val === '' ? undefined : val), schema.optional());

const searchQuery = z.string().normalize('NFC').trim().min(1).max(200).optional();

const reasonQuery = z.enum([...SKIP_REASONS, ...MANUAL_QUEUE_REASONS]);

export const listEmailMessagesQuerySchema = pageQuerySchema
  .extend({
    state: optionalQuery(z.enum(EMAIL_STATES)),
    reason: optionalQuery(reasonQuery),
    lifecycle: optionalQuery(z.string().trim().max(40)),
    customer_id: optionalQuery(
      z
        .string()
        .regex(/^[1-9]\d*$/, 'Must be a positive integer')
        .transform(Number)
        .pipe(z.number().max(PG_INT_MAX)),
    ),
    q: searchQuery,
    received_from: optionalQuery(vnFirstDate),
    received_to: optionalQuery(vnLastDate),
  })
  .refine((query) => isRangeInOrder({ from: query.received_from, to: query.received_to }), {
    path: ['received_to'],
    message: 'received_to must not be before received_from',
  });

export type ListEmailMessagesQuery = z.infer<typeof listEmailMessagesQuerySchema>;

export const listEmailQueueQuerySchema = pageQuerySchema.extend({
  reason: optionalQuery(z.enum(MANUAL_QUEUE_REASONS)),
  q: searchQuery,
  handled: z
    .enum(['true', 'false'])
    .optional()
    .transform((val) => val === 'true'),
});

export type ListEmailQueueQuery = z.infer<typeof listEmailQueueQuerySchema>;

const requiredNormalizedText = (maxLen: number) =>
  z
    .string()
    .transform((val) => normalizeText(val) ?? '')
    .pipe(z.string().min(1).max(maxLen));

/** D59, the same rule as `normalizePhone` of `@vpm/email-parser`. */
const phoneNumber = z
  .string()
  .transform((val) => val.replace(/[\s.]/g, '').replace(/^\+84/, '0'))
  .pipe(z.string().regex(/^0\d{8,10}$/, 'Phone number must have 9 to 11 digits and start with 0'));

/** Every key is required. Null means "use what the machine read". */
export const updateEmailManualSchema = z.strictObject({
  base_version: baseVersionSchema,
  equipment_id: z.number().int().min(1).max(PG_INT_MAX).nullable(),
  reference_no: requiredNormalizedText(60).nullable(),
  fault_start_time: z.iso
    .datetime({ offset: true })
    .refine((val) => Number.isFinite(Date.parse(val)), 'Invalid ISO 8601 timestamp with timezone')
    .nullable(),
  // Not `normalizeText`: it would drop an apostrophe that starts the text.
  fault_description: z.string().normalize('NFC').trim().min(1).max(4000).nullable(),
  tower: z.enum(['LEFT', 'RIGHT']).nullable(),
  contact_name: requiredNormalizedText(200).nullable(),
  contact_phone: phoneNumber.nullable(),
});

export type UpdateEmailManualInput = z.infer<typeof updateEmailManualSchema>;

export const ignoreEmailSchema = z.strictObject({
  base_version: baseVersionSchema,
  note: requiredNormalizedText(500),
});

export type IgnoreEmailInput = z.infer<typeof ignoreEmailSchema>;

export type EmailSourceBlock =
  | { kind: 'text'; lines: string[] }
  | { kind: 'table'; rows: string[][] }
  | { kind: 'hidden_table'; row_count: number };

export interface EmailSourceDto {
  blocks: EmailSourceBlock[];
  truncated: boolean;
}

// --- Templates ---

export const EMAIL_TEMPLATE_COLUMN_KEYS = [
  'terminal_no',
  'atm_name',
  'reference_no',
  'contacts',
  'step',
  'fault_start_time',
  'fault_description',
  'tower',
  'address',
] as const satisfies readonly (keyof EmailTemplateFields)[];

export type EmailTemplateColumnKey = (typeof EMAIL_TEMPLATE_COLUMN_KEYS)[number];

export interface EmailTemplateDto {
  id: number;
  customer: { id: number; name: string };
  code: string;
  name: string;
  mode: EmailMode;
  version: number;
  definition: EmailTemplateDefinition;
  updated_at: string;
}

const hasNoDuplicate = (values: readonly string[]) =>
  new Set(values.map((val) => val.toLowerCase())).size === values.length;

export const updateEmailTemplateSchema = z.strictObject({
  base_version: baseVersionSchema,
  name: requiredNormalizedText(100),
  senders: z
    .array(z.email().toLowerCase())
    .min(1)
    .max(20)
    .refine(hasNoDuplicate, 'Duplicate sender'),
  // A record of an enum needs every key and rejects any other.
  columns: z
    .record(z.enum(EMAIL_TEMPLATE_COLUMN_KEYS), z.string().normalize('NFC').trim().min(1).max(60))
    .refine(
      (columns) => hasNoDuplicate(Object.values(columns).map(columnKey)),
      'Duplicate column name',
    ),
  require_dmarc_pass: z.boolean(),
  repeat_window_hours: z.number().int().min(1).max(168),
});

export type UpdateEmailTemplateInput = z.infer<typeof updateEmailTemplateSchema>;

export const setEmailTemplateModeSchema = z.strictObject({
  base_version: baseVersionSchema,
  mode: z.enum(EMAIL_MODES),
});

export type SetEmailTemplateModeInput = z.infer<typeof setEmailTemplateModeSchema>;

export const EMAIL_REPROCESS_MAX_DAYS = 366;

export const reprocessEmailsSchema = z
  .strictObject({ from: vnFirstDate, to: vnLastDate })
  .refine(isRangeInOrder, { path: ['to'], message: 'to must not be before from' })
  .refine(
    (range) => {
      const { from, to } = vnDayRange(range);
      return to.getTime() - from.getTime() <= EMAIL_REPROCESS_MAX_DAYS * DAY_MS;
    },
    { path: ['to'], message: `Date range must not exceed ${EMAIL_REPROCESS_MAX_DAYS} days` },
  );

export type ReprocessEmailsInput = z.infer<typeof reprocessEmailsSchema>;

// --- Monitoring ---

/** Counts only, no content of any mail. "Last 24 hours" ends at `generated_at`, both ends included. */
export interface EmailHealthDto {
  generated_at: string;
  /** The state of the mailbox connection. Always null until a mailbox can be connected. */
  connection: null;
  /** Of every mail, also the skipped ones: it tells whether the mailbox still receives anything. */
  last_received_at: string | null;
  /** `HANG_DOI_TAY`. `waiting` and `oldest_received_at` leave out mails already edited by hand. */
  queue: {
    waiting: number;
    oldest_received_at: string | null;
    edited: number;
    over_limit: boolean;
  };
  pending: { new_count: number; error_count: number; system_error_count: number };
  last_24h: {
    received: number;
    skipped: number;
    /** From the receipt of a mail to its first result. The times are null when `sample` is 0. */
    delay_ms: { sample: number; p50: number | null; p99: number | null; max: number | null };
  };
  /** Every template, by id. */
  templates: {
    id: number;
    name: string;
    mode: EmailMode;
    processed_24h: number;
    queued_24h: number;
    /** `queued_24h / processed_24h`, not rounded; null when nothing was processed. */
    queue_rate: number | null;
    over_rate: boolean;
  }[];
}
