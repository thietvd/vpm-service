import {
  createBranchSchema,
  type BranchDto,
  type BranchType,
  type CreateBranchInput,
  type UpdateBranchInput,
} from '@vpm/shared';

/** Tọa độ giữ dạng chữ để người dùng gõ dở vẫn còn nguyên. */
export interface BranchDraft {
  name: string;
  address: string;
  type: BranchType | null;
  cit_company: string;
  latitude: string;
  longitude: string;
}

export type BranchFormField = keyof BranchDraft;

export const BRANCH_FORM_FIELDS: readonly BranchFormField[] = [
  'name',
  'address',
  'type',
  'cit_company',
  'latitude',
  'longitude',
];

const COORDINATE_FIELDS = ['latitude', 'longitude'] as const;
const DECIMAL_RE = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;

/** Chỉ đổi chữ sang số. Biên của vĩ độ, kinh độ do `validateBranchDraft` kiểm. */
export function parseCoordinate(text: string): { ok: true; value: number | null } | { ok: false } {
  const trimmed = text.trim();
  if (trimmed === '') {
    return { ok: true, value: null };
  }
  return DECIMAL_RE.test(trimmed) ? { ok: true, value: Number(trimmed) } : { ok: false };
}

export function emptyBranchDraft(): BranchDraft {
  return { name: '', address: '', type: null, cit_company: '', latitude: '', longitude: '' };
}

export function draftFromBranch(branch: BranchDto): BranchDraft {
  return {
    name: branch.name,
    address: branch.address ?? '',
    type: branch.type,
    cit_company: branch.cit_company ?? '',
    latitude: branch.latitude === null ? '' : String(branch.latitude),
    longitude: branch.longitude === null ? '' : String(branch.longitude),
  };
}

function textOrNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function coordinateOf(text: string): number | null {
  const parsed = parseCoordinate(text);
  if (!parsed.ok) {
    throw new Error('Invalid coordinate');
  }
  return parsed.value;
}

/** PUT thay toàn bộ, nên luôn gửi đủ khóa. Chỉ gọi khi `validateBranchDraft` không có lỗi. */
export function buildBranchInput(draft: BranchDraft): CreateBranchInput {
  return {
    name: draft.name.trim(),
    address: textOrNull(draft.address),
    type: draft.type,
    cit_company: textOrNull(draft.cit_company),
    latitude: coordinateOf(draft.latitude),
    longitude: coordinateOf(draft.longitude),
  };
}

/** `base` là bản gốc của nháp: lấy phiên bản từ cache sẽ ghi đè lần sửa của người khác. */
export function buildBranchUpdate(draft: BranchDraft, base: BranchDto): UpdateBranchInput {
  return { ...buildBranchInput(draft), base_version: base.version };
}

function schemaErrorKey(field: BranchFormField, code: string): string {
  if (field === 'latitude' || field === 'longitude') {
    return `customers:errors.${field}Range`;
  }
  if (code === 'too_small') {
    return 'customers:errors.required';
  }
  return code === 'too_big' ? 'customers:errors.tooLong' : 'customers:errors.invalid';
}

/** Giá trị trả về là khóa i18n. */
export function validateBranchDraft(draft: BranchDraft): Partial<Record<BranchFormField, string>> {
  const errors: Partial<Record<BranchFormField, string>> = {};
  const readable = { ...draft };
  for (const field of COORDINATE_FIELDS) {
    if (!parseCoordinate(draft[field]).ok) {
      errors[field] = 'customers:errors.coordinateInvalid';
      // Bỏ trống ô chưa đọc được, để các ô khác vẫn được kiểm trong cùng một lượt.
      readable[field] = '';
    }
  }
  const parsed = createBranchSchema.safeParse(buildBranchInput(readable));
  for (const issue of parsed.error?.issues ?? []) {
    const field = BRANCH_FORM_FIELDS.find((item) => item === issue.path[0]);
    if (field !== undefined) {
      errors[field] ??= schemaErrorKey(field, issue.code);
    }
  }
  return errors;
}
