import type { EmailReviewItemDto } from '../../src/index.js';

/**
 * Made-up readings for `readingHashInput`. They live here and not next to the assertions, because
 * Vitest prints the lines around an assertion that fails.
 */
type Reading = EmailReviewItemDto['reading'];

const CONTACT = { name: 'Test Person', phone: '0900000001', source: 'EMAIL' } as const;
const DEVICE = {
  id: 7,
  serial_no: 'SN-7',
  terminal_no: '00900001',
  equipment_type: 'I60XL',
  station: { id: 1, name: 'Station A' },
};

export const READING: Reading = {
  reference_no: 'INC000000000001',
  equipment: DEVICE,
  fault_start_time: '2026-12-09T09:00:00+07:00',
  fault_description: 'Lỗi đầu đọc thẻ\nline 2',
  tower: 'LEFT',
  tower_inferred: false,
  contact: CONTACT,
  lifecycle: 'TAO_MOI',
};

export const READING_HASH_INPUT =
  '[1,"INC000000000001",7,"2026-12-09T02:00:00.000Z","Lỗi đầu đọc thẻ\\nline 2","LEFT",false,["Test Person","0900000001","EMAIL"],"TAO_MOI"]'.normalize(
    'NFC',
  );

export const EMPTY_READING: Reading = {
  reference_no: null,
  equipment: null,
  fault_start_time: null,
  fault_description: '',
  tower: 'RIGHT',
  tower_inferred: true,
  contact: null,
  lifecycle: null,
};

export const EMPTY_READING_HASH_INPUT = '[1,null,null,null,"","RIGHT",true,null,null]';

/** Each is another reading. */
export const CHANGES: [field: string, change: Partial<Reading>][] = [
  ['reference_no', { reference_no: 'INC000000000002' }],
  ['equipment', { equipment: { ...DEVICE, id: 8 } }],
  ['fault_start_time', { fault_start_time: '2026-12-09T09:00:01+07:00' }],
  ['fault_description', { fault_description: 'Other' }],
  ['tower', { tower: 'RIGHT' }],
  ['tower_inferred', { tower_inferred: true }],
  ['contact.name', { contact: { ...CONTACT, name: 'Other' } }],
  ['contact.phone', { contact: { ...CONTACT, phone: '0900000002' } }],
  ['contact.source', { contact: { ...CONTACT, source: 'DANH_BA' } }],
  ['lifecycle', { lifecycle: 'BO_SUNG' }],
];

/** The same device with another name, at another station. */
export const RENAMED_DEVICE: Partial<Reading> = {
  equipment: {
    id: 7,
    serial_no: 'SN-8',
    terminal_no: null,
    equipment_type: null,
    station: { id: 2, name: 'Station B' },
  },
};

export const SAME_INSTANT: Partial<Reading> = { fault_start_time: '2026-12-09T02:00:00Z' };

export const OTHER_KEY_ORDER: Partial<Reading> = {
  contact: { source: CONTACT.source, phone: CONTACT.phone, name: CONTACT.name },
};

/** The same texts with their accents in this form. */
export const inForm = (form: 'NFC' | 'NFD'): Partial<Reading> => ({
  fault_description: READING.fault_description.normalize(form),
  contact: { ...CONTACT, name: 'Người'.normalize(form) },
});
