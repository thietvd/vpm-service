import { ApiRequestError } from '@vpm/api-client';
import {
  createEquipmentSchema,
  EQUIPMENT_SENSITIVE_FIELDS,
  type CreateEquipmentInput,
  type EquipmentDetailDto,
  type EquipmentListItemDto,
  type UpdateEquipmentContactsInput,
  type UpdateEquipmentInput,
} from '@vpm/shared';
import { isStaleVersionError } from '../../api/stale-version';

export const EQUIPMENT_TEXT_FIELDS = [
  'serial_no',
  'terminal_no',
  'model',
  'manufacturer',
  'distributor',
  'contract_no',
  'software_version',
  'firmware_version',
  'os_version',
  'note',
] as const;

export const EQUIPMENT_DATE_FIELDS = [
  'install_date',
  'service_date',
  'relocation_date',
  'manufacture_date',
  'ship_date',
  'warranty_start',
  'warranty_end',
] as const;

export const EQUIPMENT_CATALOG_FIELDS = [
  'equipment_type',
  'equipment_status',
  'service_status',
  'os',
] as const;

export const EQUIPMENT_REF_FIELDS = [
  'customer_id',
  'branch_id',
  'station_id',
  'sla_level_id',
] as const;

export type EquipmentTextField = (typeof EQUIPMENT_TEXT_FIELDS)[number];
export type EquipmentDateField = (typeof EQUIPMENT_DATE_FIELDS)[number];
export type EquipmentCatalogField = (typeof EQUIPMENT_CATALOG_FIELDS)[number];
export type EquipmentRefField = (typeof EQUIPMENT_REF_FIELDS)[number];
export type EquipmentFormField =
  | EquipmentTextField
  | EquipmentDateField
  | EquipmentCatalogField
  | EquipmentRefField
  | 'bios_password';

/** Không có bốn ô giá: màn không bao giờ hiện hay gửi giá. */
export const EQUIPMENT_FORM_FIELDS: readonly EquipmentFormField[] = [
  ...EQUIPMENT_TEXT_FIELDS,
  ...EQUIPMENT_DATE_FIELDS,
  ...EQUIPMENT_CATALOG_FIELDS,
  ...EQUIPMENT_REF_FIELDS,
  'bios_password',
];

export type BiosDraft =
  { mode: 'keep' } | { mode: 'set'; value: string } | { mode: 'clear'; confirmed: boolean };

export interface EquipmentDraft {
  text: Record<EquipmentTextField, string>;
  /** `''` hoặc `YYYY-MM-DD`. */
  dates: Record<EquipmentDateField, string>;
  codes: Record<EquipmentCatalogField, string | null>;
  refs: Record<EquipmentRefField, number | null>;
  /** `null`: không được dùng phần BIOS, nên không bao giờ gửi khóa. */
  bios: BiosDraft | null;
}

const BIOS_MAX_LENGTH = 256;

function recordOf<K extends string, V>(keys: readonly K[], valueOf: (key: K) => V): Record<K, V> {
  return Object.fromEntries(keys.map((key) => [key, valueOf(key)])) as Record<K, V>;
}

/**
 * Máy chủ chỉ đưa khóa giá vào DTO khi phiên này được xem phần nhạy cảm. Chỉ xét quyền thì phiên
 * APP vẫn lọt, và gửi khóa BIOS sẽ nhận 403.
 */
export function hasSensitiveAccess(canViewSensitive: boolean, dto: EquipmentListItemDto): boolean {
  return canViewSensitive && EQUIPMENT_SENSITIVE_FIELDS.every((key) => Object.hasOwn(dto, key));
}

export function emptyEquipmentDraft(canViewSensitive: boolean): EquipmentDraft {
  return {
    text: recordOf(EQUIPMENT_TEXT_FIELDS, () => ''),
    dates: recordOf(EQUIPMENT_DATE_FIELDS, () => ''),
    codes: recordOf(EQUIPMENT_CATALOG_FIELDS, () => null),
    refs: recordOf(EQUIPMENT_REF_FIELDS, () => null),
    bios: canViewSensitive ? { mode: 'keep' } : null,
  };
}

export function draftFromEquipment(
  dto: EquipmentDetailDto,
  canViewSensitive: boolean,
): EquipmentDraft {
  return {
    text: recordOf(EQUIPMENT_TEXT_FIELDS, (field) => dto[field] ?? ''),
    dates: recordOf(EQUIPMENT_DATE_FIELDS, (field) => dto[field] ?? ''),
    codes: recordOf(EQUIPMENT_CATALOG_FIELDS, (field) => dto[field]),
    refs: recordOf(EQUIPMENT_REF_FIELDS, (field) => dto[field]),
    bios: hasSensitiveAccess(canViewSensitive, dto) ? { mode: 'keep' } : null,
  };
}

/** Chi nhánh thuộc khách cũ, nên đổi khách thì phải bỏ. */
export function changeCustomer(draft: EquipmentDraft, customerId: number | null): EquipmentDraft {
  if (customerId === draft.refs.customer_id) {
    return draft;
  }
  return { ...draft, refs: { ...draft.refs, customer_id: customerId, branch_id: null } };
}

/** Không dùng cho BIOS: khoảng trắng là một phần của mật khẩu. */
function textOrNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Chỉ gọi khi `validateEquipmentDraft` không có lỗi. */
export function buildEquipmentCreate(draft: EquipmentDraft): CreateEquipmentInput {
  const { equipment_type } = draft.codes;
  const { customer_id, station_id } = draft.refs;
  if (equipment_type === null || customer_id === null || station_id === null) {
    throw new Error('Missing required field');
  }
  return {
    ...recordOf(EQUIPMENT_TEXT_FIELDS, (field) => textOrNull(draft.text[field])),
    ...recordOf(EQUIPMENT_DATE_FIELDS, (field) => draft.dates[field] || null),
    ...draft.codes,
    ...draft.refs,
    // Trống thì giữ `''` để lược đồ báo lỗi tại ô.
    serial_no: textOrNull(draft.text.serial_no) ?? '',
    equipment_type,
    customer_id,
    station_id,
    ...(draft.bios?.mode === 'set' ? { bios_password: draft.bios.value } : {}),
  };
}

/**
 * PUT thay toàn bộ, nên luôn gửi đủ 25 ô thường. Giá không có mặt thì máy chủ giữ. `base` là bản
 * gốc của nháp: lấy phiên bản từ cache sẽ ghi đè lần sửa của người khác.
 */
export function buildEquipmentUpdate(
  draft: EquipmentDraft,
  base: EquipmentDetailDto,
): UpdateEquipmentInput {
  return {
    ...buildEquipmentCreate(draft),
    ...(draft.bios?.mode === 'clear' ? { bios_password: null } : {}),
    base_version: base.version,
  };
}

function biosErrorKey(bios: BiosDraft | null, kind: 'create' | 'edit'): string | null {
  if (bios === null || bios.mode === 'keep') {
    return null;
  }
  if (bios.mode === 'clear') {
    if (kind === 'create') {
      return 'equipment-form:errors.invalid';
    }
    return bios.confirmed ? null : 'equipment-form:errors.biosConfirm';
  }
  if (bios.value === '') {
    return kind === 'create'
      ? 'equipment-form:errors.biosRequiredCreate'
      : 'equipment-form:errors.biosRequired';
  }
  return bios.value.length > BIOS_MAX_LENGTH ? 'equipment-form:errors.biosTooLong' : null;
}

function schemaErrorKey(field: EquipmentFormField, code: string): string {
  if (code === 'too_small') {
    return 'equipment-form:errors.required';
  }
  if (code === 'too_big') {
    return 'equipment-form:errors.tooLong';
  }
  return (EQUIPMENT_DATE_FIELDS as readonly string[]).includes(field)
    ? 'equipment-form:errors.dateInvalid'
    : 'equipment-form:errors.invalid';
}

/** Giá trị trả về là khóa i18n. `badDates` là các ô ngày trình duyệt báo đang nhập dở. */
export function validateEquipmentDraft(
  draft: EquipmentDraft,
  kind: 'create' | 'edit',
  badDates: ReadonlySet<EquipmentDateField>,
): Partial<Record<EquipmentFormField, string>> {
  const errors: Partial<Record<EquipmentFormField, string>> = {};
  if (draft.codes.equipment_type === null) {
    errors.equipment_type = 'equipment-form:errors.required';
  }
  for (const field of ['customer_id', 'station_id'] as const) {
    if (draft.refs[field] === null) {
      errors[field] = 'equipment-form:errors.required';
    }
  }
  for (const field of badDates) {
    errors[field] = 'equipment-form:errors.dateInvalid';
  }
  const biosError = biosErrorKey(draft.bios, kind);
  if (biosError !== null) {
    errors.bios_password = biosError;
  }

  // Thay ô đã lỗi bằng giá trị giữ chỗ hợp lệ, để các ô khác vẫn được kiểm trong cùng một lượt.
  const readable: EquipmentDraft = {
    text: draft.text,
    dates: recordOf(EQUIPMENT_DATE_FIELDS, (field) =>
      badDates.has(field) ? '' : draft.dates[field],
    ),
    codes: { ...draft.codes, equipment_type: draft.codes.equipment_type ?? 'X' },
    refs: {
      ...draft.refs,
      customer_id: draft.refs.customer_id ?? 1,
      station_id: draft.refs.station_id ?? 1,
    },
    bios: biosError === null ? draft.bios : null,
  };
  const parsed = createEquipmentSchema.safeParse(buildEquipmentCreate(readable));
  for (const issue of parsed.error?.issues ?? []) {
    const field = EQUIPMENT_FORM_FIELDS.find((item) => item === issue.path[0]);
    if (field !== undefined) {
      errors[field] ??= schemaErrorKey(field, issue.code);
    }
  }
  return errors;
}

const sortedIds = (ids: Iterable<number>): number[] => [...new Set(ids)].sort((a, b) => a - b);

/**
 * `base_contact_ids` là tập người dùng thấy lúc mở hộp. Lấy theo lựa chọn đang sửa hay theo cache
 * thì phép kiểm của máy chủ mất tác dụng, và liên hệ người khác vừa gắn sẽ bị xóa.
 */
export function buildContactsInput(
  selectedIds: readonly number[],
  base: EquipmentDetailDto,
): UpdateEquipmentContactsInput {
  return {
    contact_ids: sortedIds(selectedIds),
    base_contact_ids: sortedIds(base.contacts.map((contact) => contact.id)),
  };
}

/**
 * `CONTACT_NOT_OF_CUSTOMER` nghĩa là khách của máy vừa đổi, nên danh sách đang chọn cũng không còn
 * dùng được, như khi lệch bản gốc.
 */
export function isContactsConflict(error: unknown): boolean {
  return (
    isStaleVersionError(error) ||
    (error instanceof ApiRequestError && error.code === 'CONTACT_NOT_OF_CUSTOMER')
  );
}
