import { createHash } from 'node:crypto';
import {
  REVIEW_FIELDS,
  type EmailEquipmentDto,
  type EmailReviewItemDto,
  type ParsedEmailV1,
  type ReviewField,
} from '@vpm/shared';
import type { emailMessages } from '../../src/modules/m5-tickets/email/schema.js';
import { NOTHING_CORRECTED } from './email-visibility-mails.js';

/**
 * Made-up mails for the review (#294). The texts live here and not next to the assertions, because
 * Vitest prints the lines around an assertion that fails.
 */
const PARSED_REFERENCE = 'INC000000000021';
const STARTS_AT = '2026-12-09T09:00:00+07:00';
/** The columns hold other values than `parsed`, so that a reading from the wrong place is seen. */
const COLUMN_REFERENCE = 'INC000000000022';
const COLUMN_STARTS_AT = '2026-12-09T09:30:00+07:00';
const DESCRIPTION = 'Lỗi đầu đọc thẻ\nReview line 2';
const CONTACT = { source: 'DANH_BA', name: 'Review Person', phone: '0900000021' } as const;
export const REVIEW_NOTE = 'Review note';
export const OTHER_NOTE = 'Another review note';
export const PRIVATE_TEXTS = [CONTACT.name, CONTACT.phone, REVIEW_NOTE, OTHER_NOTE];

type MailValues = typeof emailMessages.$inferInsert;

export interface ReviewMailSpec {
  customerId: number | null;
  /** The device that the machine matched. Null: `enrich` is null. */
  deviceId: number | null;
  /** The device named in `enrich`, when it is not `deviceId`. */
  enrichDeviceId?: number;
  /** The station of the device at that time. Undefined: `enrich` does not have the key. */
  stationThen: number | null | undefined;
  line: string | null;
  step?: string;
  tower?: 'LEFT' | 'RIGHT';
  receivedAt?: string;
  values?: Partial<MailValues>;
}

function parsedOf(spec: ReviewMailSpec): ParsedEmailV1 {
  return {
    v: 1,
    subject_ok: true,
    email_type: 'TU_DONG',
    has_field_table: true,
    terminal_no: '00900021',
    reference_no: PARSED_REFERENCE,
    atm_name: { machine_type: 'CRS', location_tag: 'HN' },
    address: '1 Test Street',
    step: spec.step ?? 'Assigned',
    step_valid: true,
    tms_step_raw: spec.step ?? 'Assigned',
    fault_start_time: STARTS_AT,
    problem_lines: DESCRIPTION.split('\n'),
    fault_description: DESCRIPTION,
    fault_name: 'Review line',
    intro_text: '',
    intro_fault_name: '',
    fault_category: null,
    events: [],
    tower: {
      tower: spec.tower ?? 'LEFT',
      tower_note: null,
      tower_inferred: true,
      tower_key: spec.tower ?? 'LEFT',
    },
    contacts: [],
    is_review_fault: false,
    match: spec.deviceId === null ? null : { result: 'TIM_THAY', no_type: 2, reason: null },
    enrich:
      spec.deviceId === null
        ? null
        : {
            equipment_id: spec.enrichDeviceId ?? spec.deviceId,
            // The type has no such values, but nothing in the database refuses them.
            station_id: spec.stationThen as number,
            branch_id: null,
            equipment_type: 'CRS',
            equipment_line: spec.line,
            sla_level_id: null,
            contact: { ...CONTACT },
          },
    warning_flags: [],
    after_close: false,
    repeat: { repeat: false, same_problem: null },
  };
}

let serial = 0;

export function reviewMailValues(spec: ReviewMailSpec): MailValues {
  serial += 1;
  return {
    gmail_message_id: `file:review-${serial}.eml`,
    sender: '',
    subject: 'Review alert',
    received_at: new Date(spec.receivedAt ?? '2026-12-09T10:00:00+07:00'),
    state: 'DA_PHAN_TICH',
    customer_id: spec.customerId,
    reference_no: COLUMN_REFERENCE,
    step: spec.step ?? 'Assigned',
    lifecycle: 'TAO_MOI',
    equipment_id: spec.deviceId,
    fault_start_time: new Date(COLUMN_STARTS_AT),
    parsed: parsedOf(spec),
    ...spec.values,
  };
}

/** `reading` of a mail with the values above. */
export function expectedReading(
  equipment: EmailEquipmentDto | null,
  tower: 'LEFT' | 'RIGHT' = 'LEFT',
): EmailReviewItemDto['reading'] {
  return {
    reference_no: PARSED_REFERENCE,
    equipment,
    fault_start_time: STARTS_AT,
    fault_description: DESCRIPTION,
    tower,
    tower_inferred: true,
    contact: { ...CONTACT },
    lifecycle: 'TAO_MOI',
  };
}

/** `reading_hash` of a mail with the values above, written out here and not made by the code. */
export function expectedHash(equipmentId: number, tower: 'LEFT' | 'RIGHT' = 'LEFT'): string {
  const contact = `["${CONTACT.name}","${CONTACT.phone}","${CONTACT.source}"]`;
  const text = `[1,"${PARSED_REFERENCE}",${equipmentId},"2026-12-09T02:00:00.000Z","Lỗi đầu đọc thẻ\\nReview line 2","${tower}",true,${contact},"TAO_MOI"]`;
  return createHash('sha256').update(text.normalize('NFC'), 'utf8').digest('hex');
}

/** What is left of the result when the mail is read again and no device is found. */
export function withoutDevice(spec: ReviewMailSpec): Partial<MailValues> {
  return {
    state: 'HANG_DOI_TAY',
    reason: 'KHONG_TIM_THAY_THIET_BI',
    equipment_id: null,
    parsed: parsedOf({ ...spec, deviceId: null }),
  };
}

/** A device chosen by hand. */
export function chosenByHand(deviceId: number): Partial<MailValues> {
  return {
    manual_equipment_id: deviceId,
    manual_edit: { ...NOTHING_CORRECTED, tower: 'RIGHT' },
    manual_edited_at: new Date('2026-12-09T05:00:00Z'),
  };
}

export const ignoredByHand: Partial<MailValues> = {
  state: 'BO_QUA',
  reason: 'TU_CHOI_THU_CONG',
  lifecycle: null,
  ignored_at: new Date('2026-12-09T05:00:00Z'),
  ignored_note: 'Test note',
};

/** Every field right, except these. */
export function answers(...wrong: ReviewField[]): Record<ReviewField, boolean> {
  return Object.fromEntries(
    REVIEW_FIELDS.map((field) => [field, !wrong.includes(field)]),
  ) as Record<ReviewField, boolean>;
}
