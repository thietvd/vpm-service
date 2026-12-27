import {
  updateEmailManualSchema,
  type EmailDetailDto,
  type EmailManualEditDto,
  type UpdateEmailManualInput,
} from '@vpm/shared';

/** Ô trống nghĩa là dùng bản máy đọc. */
export interface ManualDraft {
  equipment_id: number | null;
  reference_no: string;
  /** Giá trị của ô `datetime-local`, theo giờ Việt Nam. */
  fault_start_time: string;
  fault_description: string;
  tower: 'LEFT' | 'RIGHT' | '';
  contact_name: string;
  contact_phone: string;
}

export type ManualField = keyof ManualDraft;

export const MANUAL_FIELDS = [
  'equipment_id',
  'reference_no',
  'fault_start_time',
  'fault_description',
  'tower',
  'contact_name',
  'contact_phone',
] as const satisfies readonly ManualField[];

export const EMPTY_MANUAL_DRAFT: ManualDraft = {
  equipment_id: null,
  reference_no: '',
  fault_start_time: '',
  fault_description: '',
  tower: '',
  contact_name: '',
  contact_phone: '',
};

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const LOCAL_TIME = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;

/** Bỏ giây, vì ô nhập chỉ tới phút. Tính thẳng trên UTC nên không theo múi giờ của máy. */
function toLocalTime(iso: string | null): string {
  const time = iso === null ? Number.NaN : Date.parse(iso);
  return Number.isNaN(time) ? '' : new Date(time + VN_OFFSET_MS).toISOString().slice(0, 16);
}

/** `null` khi không phải ngày giờ có thật trong năm 0001–9999. */
function toVnTime(local: string): string | null {
  const [, year, month, day, hour, minute, second = '00'] = LOCAL_TIME.exec(local) ?? [];
  if (year === undefined || year === '0000') {
    return null;
  }
  const date = `${year}-${month}-${day}`;
  const time = Date.parse(`${date}T00:00:00Z`);
  // Ngày 30/02 được tự đẩy sang tháng sau, nên phải so lại với ngày đã nhập.
  if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== date) {
    return null;
  }
  return `${date}T${hour}:${minute}:${second}+07:00`;
}

function draftOf(manual: EmailManualEditDto | null): ManualDraft {
  if (manual === null) {
    return EMPTY_MANUAL_DRAFT;
  }
  return {
    equipment_id: manual.equipment?.id ?? null,
    reference_no: manual.reference_no ?? '',
    fault_start_time: toLocalTime(manual.fault_start_time),
    fault_description: manual.fault_description ?? '',
    tower: manual.tower ?? '',
    contact_name: manual.contact_name ?? '',
    contact_phone: manual.contact_phone ?? '',
  };
}

export const draftFrom = (email: EmailDetailDto): ManualDraft => draftOf(email.manual);

const textOrNull = (value: string): string | null => (value.trim() === '' ? null : value);

const errorKey = (field: ManualField) => `mailbox:actions.edit.errors.${field}`;

const isManualField = (field: unknown): field is ManualField =>
  MANUAL_FIELDS.some((item) => item === field);

export type ManualInputResult =
  | { ok: true; input: UpdateEmailManualInput }
  | { ok: false; errors: Partial<Record<ManualField, string>> };

/** Lỗi trả về là khóa của tệp ngôn ngữ, theo từng ô. */
export function toManualInput(
  draft: ManualDraft,
  email: EmailDetailDto,
  { canViewEquipment }: { canViewEquipment: boolean },
): ManualInputResult {
  const original = email.manual?.fault_start_time ?? null;
  let faultStartTime: string | null;
  if (draft.fault_start_time === toLocalTime(original)) {
    // Không đụng tới ô giờ thì gửi lại đúng giá trị cũ, để không mất giây.
    faultStartTime = original;
  } else if (draft.fault_start_time.trim() === '') {
    faultStartTime = null;
  } else {
    // Chuỗi sai để nguyên, lần kiểm bằng schema bên dưới sẽ báo ở ô giờ.
    faultStartTime = toVnTime(draft.fault_start_time) ?? draft.fault_start_time;
  }

  const parsed = updateEmailManualSchema.safeParse({
    base_version: email.version,
    // Không xem được thiết bị thì không chọn được, nên giữ máy đang có.
    equipment_id: canViewEquipment ? draft.equipment_id : (email.manual?.equipment?.id ?? null),
    reference_no: textOrNull(draft.reference_no),
    fault_start_time: faultStartTime,
    fault_description: textOrNull(draft.fault_description),
    tower: draft.tower === '' ? null : draft.tower,
    contact_name: textOrNull(draft.contact_name),
    contact_phone: textOrNull(draft.contact_phone),
  });
  if (parsed.success) {
    return { ok: true, input: parsed.data };
  }
  const errors: Partial<Record<ManualField, string>> = {};
  for (const { path } of parsed.error.issues) {
    const [field] = path;
    if (isManualField(field)) {
      errors[field] = errorKey(field);
    }
  }
  return { ok: false, errors };
}
