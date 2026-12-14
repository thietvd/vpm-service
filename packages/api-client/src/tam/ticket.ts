// TẠM: chốt lại khi máy chủ có module ticket M5 (GĐ3). Không dùng ở apps/api.

import {
  FAULT_CAUSES,
  FIELD_SOLUTION_STATUSES,
  TICKET_STATUSES,
  TICKET_TYPE,
  pageQuerySchema,
  type DupFlag,
  type FaultCause,
  type FieldSolutionStatus,
  type SignatureStage,
  type StepSource,
  type TicketSource,
  type TicketStatus,
  type TicketType,
} from '@vpm/shared';
import { z } from 'zod';

const PG_INT_MAX = 2_147_483_647;
const pgIntIdSchema = z.number().int().min(1).max(PG_INT_MAX);

export const TICKET_TOWERS = ['LEFT', 'RIGHT'] as const;
export type TicketTower = (typeof TICKET_TOWERS)[number];

export const TICKET_PART_KINDS = ['FAULTY', 'REPLACE'] as const;
export type TicketPartKind = (typeof TICKET_PART_KINDS)[number];

export const DEMO_PHOTO_SAMPLES = ['anh-1', 'anh-2', 'anh-3', 'anh-4'] as const;
export type DemoPhotoSample = (typeof DEMO_PHOTO_SAMPLES)[number];

export const TRANSITION_TARGET_STATUSES = [
  'RECEIVING',
  'STARTOFF',
  'ARRIVED',
  'SOLVING',
  'SOLVED',
  'APPROVAL',
] as const;
export type TransitionTargetStatus = (typeof TRANSITION_TARGET_STATUSES)[number];

export const MASKED_PHONE_RE = /^09xx xxx \d{3}$/;
export const SIGNATURE_PATH_RE = /^[MLQCZmlqcz0-9.,\s-]+$/;
export const MAX_SIGNATURE_PATH_LENGTH = 20_000;

const UNMASKED_PHONE_DIGITS_RE = /(?<!\d)\d{10,11}(?!\d)/;
const HOST_PREFIX_RE = /^[\p{L}\p{N}.-]+/u;
const DOMAIN_HOST_RE = /^[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+$/u;

export function hasForbiddenContactData(text: string): boolean {
  if (UNMASKED_PHONE_DIGITS_RE.test(text)) {
    return true;
  }
  let atIdx = text.indexOf('@');
  while (atIdx !== -1) {
    const hostMatch = HOST_PREFIX_RE.exec(text.slice(atIdx + 1));
    if (hostMatch) {
      const host = hostMatch[0].replace(/\.+$/, '');
      if (DOMAIN_HOST_RE.test(host) && host.toLowerCase() !== 'example.com') {
        return true;
      }
    }
    atIdx = text.indexOf('@', atIdx + 1);
  }
  return false;
}

const ISO_DATETIME_TZ_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))$/;

export function isValidIsoDateTimeWithTz(value: string): boolean {
  const m = ISO_DATETIME_TZ_RE.exec(value);
  if (!m) {
    return false;
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return false;
  }
  if (m[8] !== 'Z') {
    const tzH = Number(m[10]);
    const tzM = Number(m[11]);
    if (tzH > 23 || tzM > 59) {
      return false;
    }
  }
  const checkDate = new Date(Date.UTC(year, month - 1, day));
  if (
    checkDate.getUTCFullYear() !== year ||
    checkDate.getUTCMonth() !== month - 1 ||
    checkDate.getUTCDate() !== day
  ) {
    return false;
  }
  return !Number.isNaN(Date.parse(value));
}

const NUMBER_RE = /^-?(?:\d+(?:\.\d+)?|\.\d+)/;

export function isValidSignaturePath(pathD: string): boolean {
  if (pathD.length === 0 || pathD.length > MAX_SIGNATURE_PATH_LENGTH) {
    return false;
  }
  const trimmed = pathD.trim();
  if (trimmed.length === 0 || !SIGNATURE_PATH_RE.test(trimmed)) {
    return false;
  }
  if (trimmed[0] !== 'M' && trimmed[0] !== 'm') {
    return false;
  }

  let pos = 0;
  const len = trimmed.length;
  let hasMove = false;
  let hasNonZeroLine = false;
  let curX = 0;
  let curY = 0;
  let cmd = '';

  const skipWs = (): void => {
    while (pos < len && /\s/.test(trimmed[pos]!)) {
      pos += 1;
    }
  };

  const skipCoordSep = (): boolean => {
    skipWs();
    if (pos < len && trimmed[pos] === ',') {
      pos += 1;
      skipWs();
      if (pos >= len || trimmed[pos] === ',') {
        return false;
      }
    }
    return true;
  };

  const readNumber = (): number | null => {
    if (!skipCoordSep()) {
      return null;
    }
    if (pos >= len) {
      return null;
    }
    const slice = trimmed.slice(pos);
    const match = NUMBER_RE.exec(slice);
    if (!match) {
      return null;
    }
    const rawNum = match[0];
    pos += rawNum.length;
    // Reject malformed trailing decimal like "1.2.3" without separator
    if (pos < len && trimmed[pos] === '.') {
      return null;
    }
    const num = Number(rawNum);
    return Number.isFinite(num) ? num : null;
  };

  while (pos < len) {
    skipWs();
    if (pos >= len) {
      break;
    }
    const ch = trimmed[pos]!;
    if (/^[MLQCZmlqcz]$/.test(ch)) {
      cmd = ch;
      pos += 1;
      if (cmd === 'Z' || cmd === 'z') {
        if (!hasMove) {
          return false;
        }
        continue;
      }
      // Comma immediately after a command letter is invalid SVG path syntax
      skipWs();
      if (pos < len && trimmed[pos] === ',') {
        return false;
      }
    } else if (!cmd || cmd === 'Z' || cmd === 'z') {
      return false;
    }

    if (cmd === 'M' || cmd === 'm') {
      const x = readNumber();
      const y = readNumber();
      if (x === null || y === null) {
        return false;
      }
      curX = cmd === 'M' ? x : curX + x;
      curY = cmd === 'M' ? y : curY + y;
      hasMove = true;
      cmd = cmd === 'M' ? 'L' : 'l';
    } else if (cmd === 'L' || cmd === 'l') {
      if (!hasMove) {
        return false;
      }
      const x = readNumber();
      const y = readNumber();
      if (x === null || y === null) {
        return false;
      }
      const nextX = cmd === 'L' ? x : curX + x;
      const nextY = cmd === 'L' ? y : curY + y;
      if (nextX !== curX || nextY !== curY) {
        hasNonZeroLine = true;
      }
      curX = nextX;
      curY = nextY;
    } else if (cmd === 'Q' || cmd === 'q') {
      if (!hasMove) {
        return false;
      }
      const cx = readNumber();
      const cy = readNumber();
      const x = readNumber();
      const y = readNumber();
      if (cx === null || cy === null || x === null || y === null) {
        return false;
      }
      curX = cmd === 'Q' ? x : curX + x;
      curY = cmd === 'Q' ? y : curY + y;
    } else if (cmd === 'C' || cmd === 'c') {
      if (!hasMove) {
        return false;
      }
      const x1 = readNumber();
      const y1 = readNumber();
      const x2 = readNumber();
      const y2 = readNumber();
      const x = readNumber();
      const y = readNumber();
      if (x1 === null || y1 === null || x2 === null || y2 === null || x === null || y === null) {
        return false;
      }
      curX = cmd === 'C' ? x : curX + x;
      curY = cmd === 'C' ? y : curY + y;
    } else {
      return false;
    }
  }

  return hasMove && hasNonZeroLine;
}

function requiredSafeText(maxLen: number) {
  return z
    .string()
    .trim()
    .min(1)
    .max(maxLen)
    .refine((v) => !hasForbiddenContactData(v), {
      message: 'Text must not contain unmasked phone numbers or non-@example.com emails',
    });
}

function nullableSafeText(maxLen: number) {
  return z
    .union([
      z
        .string()
        .trim()
        .max(maxLen)
        .transform((v) => (v.length === 0 ? null : v)),
      z.null(),
    ])
    .refine((v) => v === null || !hasForbiddenContactData(v), {
      message: 'Text must not contain unmasked phone numbers or non-@example.com emails',
    });
}

const requiredMaskedPhoneSchema = z
  .string()
  .trim()
  .regex(MASKED_PHONE_RE, 'Phone must match masked format 09xx xxx 123');

const nullableMaskedPhoneSchema = z
  .union([
    z
      .string()
      .trim()
      .transform((v) => (v.length === 0 ? null : v)),
    z.null(),
  ])
  .refine((v) => v === null || MASKED_PHONE_RE.test(v), {
    message: 'Phone must match masked format 09xx xxx 123',
  });

const signaturePathSchema = z
  .string()
  .min(1)
  .max(MAX_SIGNATURE_PATH_LENGTH)
  .refine(isValidSignaturePath, {
    message: 'Invalid SVG signature path',
  })
  .transform((v) => v.trim());

const ticketTypeSchema = z.union([
  z.literal(TICKET_TYPE.CORRECTIVE),
  z.literal(TICKET_TYPE.PREVENTIVE),
]);

const satisfactionSchema = z.number().int().min(1).max(5);

// ---- Data transfer interfaces ----

export interface TicketPart {
  id: number;
  kind: TicketPartKind;
  sparepart_code: string;
  description: string;
  serial_no: string | null;
  qty: number;
  module_level: string | null;
}

export interface TicketFile {
  id: number;
  kind: 'PHOTO';
  sample: DemoPhotoSample;
  url: string;
}

export interface TicketSign {
  id: number;
  stage: 'SOLVED' | 'APPROVAL';
  signer_type: 'ENG' | 'CUSTOMER';
  submission_no: number;
  signer_name: string | null;
  signer_phone: string | null;
  signer_position: string | null;
  path_d: string;
  signed_at: string;
  invalidated_at: string | null;
}

export interface TicketStep {
  status: TicketStatus;
  at: string;
  user_id: number | null;
  user_name: string | null;
  source: StepSource;
  note: string | null;
}

export interface TicketLogEntry {
  field: string;
  old_value: string | null;
  new_value: string | null;
  user_id: number | null;
  user_name: string | null;
  source: StepSource;
  at: string;
}

export interface TicketHistoryItem {
  id: number;
  ticket_no: string;
  reference_no: string | null;
  tower: TicketTower | null;
  call_in_time: string;
  status: TicketStatus;
  fault_description: string;
  fault_cause: FaultCause | null;
  solution_status: FieldSolutionStatus | null;
  parts: TicketPart[];
  engineer_name: string | null;
  dup_flags: DupFlag[];
}

export interface TicketListItem {
  id: number;
  ticket_no: string;
  status: TicketStatus;
  source: TicketSource;
  ticket_type: TicketType;
  customer_id: number;
  customer_name: string;
  station_id: number;
  branch_id: number | null;
  branch_name: string;
  equipment_id: number;
  equipment_type: string;
  terminal_no: string | null;
  serial_no: string;
  engineer_id: number | null;
  engineer_name: string | null;
  tms_closed_at: string | null;
  call_in_time: string;
  slm_appointment_time: string | null;
  due_at: string | null;
  is_overtime: boolean;
}

export interface TicketDetail extends TicketListItem {
  signature_stage: SignatureStage;
  submission_no: number;
  reference_no: string | null;
  branch_address: string;
  contact_name: string | null;
  contact_phone: string | null;
  tower: TicketTower | null;
  warranty_end: string | null;
  fault_level: number | null;
  fault_description: string;
  cit_appointment_time: string | null;
  email_message_id: number | null;
  assigned_at: string | null;
  receiving_time: string | null;
  setoff_time: string | null;
  arrive_time: string | null;
  start_time: string | null;
  completion_time: string | null;
  submitted_at: string | null;
  approved_at: string | null;
  problem_description: string | null;
  service_details: string | null;
  fault_cause: FaultCause | null;
  solution_status: FieldSolutionStatus | null;
  pauses: never[];
  parts: TicketPart[];
  files: TicketFile[];
  signs: TicketSign[];
  satisfaction: number | null;
  customer_review_comment: string | null;
  review_comment: string | null;
  history: TicketHistoryItem[];
  steps: TicketStep[];
  log: TicketLogEntry[];
  appointments: never[];
  notes: never[];
  sla: null;
}

export interface BankTicketView {
  id: number;
  ticket_no: string;
  status: TicketStatus;
  is_overtime: boolean;
  signature_stage: SignatureStage;
  submission_no: number;
  customer_name: string;
  branch_name: string;
  branch_address: string;
  contact_name: string | null;
  contact_phone: string | null;
  equipment_type: string;
  serial_no: string;
  terminal_no: string | null;
  tower: TicketTower | null;
  warranty_end: string | null;
  ticket_type: TicketType;
  fault_level: number | null;
  fault_description: string;
  call_in_time: string;
  slm_appointment_time: string | null;
  cit_appointment_time: string | null;
  engineer_id: number | null;
  engineer_name: string | null;
  receiving_time: string | null;
  setoff_time: string | null;
  arrive_time: string | null;
  start_time: string | null;
  completion_time: string | null;
  submitted_at: string | null;
  approved_at: string | null;
  problem_description: string | null;
  service_details: string | null;
  fault_cause: FaultCause | null;
  solution_status: FieldSolutionStatus | null;
  parts: TicketPart[];
  files: TicketFile[];
  signs: TicketSign[];
  satisfaction: number | null;
  customer_review_comment: string | null;
}

export interface BankTicketListItem {
  id: number;
  ticket_no: string;
  status: TicketStatus;
  branch_name: string;
  terminal_no: string | null;
  serial_no: string;
  call_in_time: string;
}

// ---- Query schemas ----

const optionalPositiveIntQuery = z.preprocess(
  (val) => (val === '' || val === undefined ? undefined : val),
  z.coerce.number().int().min(1).max(PG_INT_MAX).optional(),
);

const optionalIsoQuery = z.preprocess(
  (val) => (val === '' || val === undefined ? undefined : val),
  z
    .string()
    .trim()
    .refine(isValidIsoDateTimeWithTz, { message: 'Invalid ISO 8601 datetime with timezone' })
    .optional(),
);

const optionalTicketTypeQuery = z.preprocess(
  (val) => (val === '' || val === undefined ? undefined : Number(val)),
  ticketTypeSchema.optional(),
);

const optionalOvertimeQuery = z.preprocess(
  (val) => (val === '' || val === undefined ? undefined : val),
  z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
);

export const ticketQuerySchema = pageQuerySchema.extend({
  status: z.array(z.enum(TICKET_STATUSES)).optional(),
  station_id: optionalPositiveIntQuery,
  customer_id: optionalPositiveIntQuery,
  equipment_id: optionalPositiveIntQuery,
  engineer_id: optionalPositiveIntQuery,
  ticket_type: optionalTicketTypeQuery,
  q: z
    .string()
    .trim()
    .max(200)
    .transform((v) => (v.length === 0 ? undefined : v))
    .optional(),
  overtime: optionalOvertimeQuery,
  call_in_from: optionalIsoQuery,
  call_in_to: optionalIsoQuery,
});

export interface TicketQuery {
  status?: TicketStatus[];
  station_id?: number;
  customer_id?: number;
  equipment_id?: number;
  engineer_id?: number;
  ticket_type?: TicketType;
  q?: string;
  overtime?: boolean;
  call_in_from?: string;
  call_in_to?: string;
  page?: number;
  page_size?: number;
}

// ---- Write body schemas ----

export const createTicketSchema = z.strictObject({
  equipment_id: pgIntIdSchema,
  contact_name: requiredSafeText(200),
  contact_phone: nullableMaskedPhoneSchema.optional(),
  ticket_type: ticketTypeSchema,
  fault_description: requiredSafeText(2000),
  tower: z.enum(TICKET_TOWERS).nullable().optional(),
  source: z.enum(['MANUAL', 'PHONE']),
});

export type CreateTicketInput = z.input<typeof createTicketSchema>;

export const assignTicketSchema = z.strictObject({
  engineer_id: pgIntIdSchema,
});

export type AssignTicketInput = z.input<typeof assignTicketSchema>;

export const transitionTicketSchema = z.strictObject({
  to: z.enum(TRANSITION_TARGET_STATUSES),
  note: nullableSafeText(1000).optional(),
});

export type TransitionTicketInput = z.input<typeof transitionTicketSchema>;

export const updateTicketSchema = z.strictObject({
  problem_description: nullableSafeText(4000),
  service_details: nullableSafeText(4000),
  fault_cause: z.enum(FAULT_CAUSES).nullable(),
  solution_status: z.enum(FIELD_SOLUTION_STATUSES).nullable(),
});

export type UpdateTicketInput = z.input<typeof updateTicketSchema>;

export const addPartSchema = z.strictObject({
  kind: z.enum(TICKET_PART_KINDS),
  sparepart_code: requiredSafeText(100),
  description: requiredSafeText(500),
  serial_no: nullableSafeText(100).optional(),
  qty: z.number().int().min(1).max(PG_INT_MAX),
  module_level: nullableSafeText(100).optional(),
});

export type AddPartInput = z.input<typeof addPartSchema>;

export const addPhotoSchema = z.strictObject({
  kind: z.literal('PHOTO'),
  sample: z.enum(DEMO_PHOTO_SAMPLES),
});

export type AddPhotoInput = z.input<typeof addPhotoSchema>;

export const signFieldSchema = z
  .strictObject({
    stage: z.literal('SOLVED'),
    signer_type: z.enum(['ENG', 'CUSTOMER']),
    signer_name: nullableSafeText(200).optional(),
    signer_phone: nullableMaskedPhoneSchema.optional(),
    signer_position: nullableSafeText(200).optional(),
    path_d: signaturePathSchema,
  })
  .superRefine((val, ctx) => {
    if (val.signer_type === 'CUSTOMER') {
      if (!val.signer_name) {
        ctx.addIssue({
          code: 'custom',
          path: ['signer_name'],
          message: 'signer_name is required for CUSTOMER field signature',
        });
      }
      if (!val.signer_position) {
        ctx.addIssue({
          code: 'custom',
          path: ['signer_position'],
          message: 'signer_position is required for CUSTOMER field signature',
        });
      }
    }
  });

export type SignFieldInput = z.input<typeof signFieldSchema>;

export const signBankSchema = z.strictObject({
  stage: z.literal('APPROVAL'),
  signer_type: z.literal('CUSTOMER'),
  signer_name: requiredSafeText(200),
  signer_phone: requiredMaskedPhoneSchema,
  signer_position: requiredSafeText(200),
  path_d: signaturePathSchema,
  satisfaction: satisfactionSchema.nullable().optional(),
  customer_review_comment: nullableSafeText(2000).optional(),
});

export type SignBankInput = z.input<typeof signBankSchema>;

export const signTicketSchema = z
  .strictObject({
    stage: z.enum(['SOLVED', 'APPROVAL']),
    signer_type: z.enum(['ENG', 'CUSTOMER']),
    signer_name: nullableSafeText(200).optional(),
    signer_phone: nullableMaskedPhoneSchema.optional(),
    signer_position: nullableSafeText(200).optional(),
    path_d: signaturePathSchema,
    satisfaction: satisfactionSchema.nullable().optional(),
    customer_review_comment: nullableSafeText(2000).optional(),
  })
  .superRefine((val, ctx) => {
    if (val.stage === 'SOLVED') {
      if (val.satisfaction !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['satisfaction'],
          message: 'satisfaction is only allowed for APPROVAL signature',
        });
      }
      if (val.customer_review_comment !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['customer_review_comment'],
          message: 'customer_review_comment is only allowed for APPROVAL signature',
        });
      }
      if (val.signer_type === 'CUSTOMER') {
        if (!val.signer_name) {
          ctx.addIssue({
            code: 'custom',
            path: ['signer_name'],
            message: 'signer_name is required for CUSTOMER field signature',
          });
        }
        if (!val.signer_position) {
          ctx.addIssue({
            code: 'custom',
            path: ['signer_position'],
            message: 'signer_position is required for CUSTOMER field signature',
          });
        }
      }
    } else {
      if (val.signer_type !== 'CUSTOMER') {
        ctx.addIssue({
          code: 'custom',
          path: ['signer_type'],
          message: 'APPROVAL signature only accepts signer_type CUSTOMER',
        });
      }
      if (!val.signer_name) {
        ctx.addIssue({
          code: 'custom',
          path: ['signer_name'],
          message: 'signer_name is required for APPROVAL signature',
        });
      }
      if (!val.signer_position) {
        ctx.addIssue({
          code: 'custom',
          path: ['signer_position'],
          message: 'signer_position is required for APPROVAL signature',
        });
      }
      if (!val.signer_phone) {
        ctx.addIssue({
          code: 'custom',
          path: ['signer_phone'],
          message: 'signer_phone is required for APPROVAL signature',
        });
      }
    }
  });

export type SignTicketInput = z.input<typeof signTicketSchema>;

export const approveTicketSchema = z.strictObject({
  satisfaction: satisfactionSchema,
  customer_review_comment: nullableSafeText(2000).optional(),
  review_comment: nullableSafeText(2000).optional(),
});

export type ApproveTicketInput = z.input<typeof approveTicketSchema>;

export const saveReviewCommentSchema = z.strictObject({
  review_comment: nullableSafeText(2000),
});

export type SaveReviewCommentInput = z.input<typeof saveReviewCommentSchema>;

export const rejectTicketSchema = z.strictObject({
  comment: nullableSafeText(2000).optional(),
});

export type RejectTicketInput = z.input<typeof rejectTicketSchema>;

export const rejectBankTicketSchema = rejectTicketSchema;
export type RejectBankTicketInput = RejectTicketInput;
