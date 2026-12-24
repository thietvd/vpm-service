import { toEquipmentExportQuery, type EquipmentExportQuery } from '@vpm/api-client';
import type { CatalogItemDto, ListEquipmentQuery } from '@vpm/shared';
import type { ListFilters } from '../../queries/preferences';

export const EQUIPMENT_PAGE_SIZE = 50;

export const EQUIPMENT_CATALOG_GROUPS = [
  'EQUIPMENT_STATUS',
  'SERVICE_STATUS',
  'EQUIPMENT_TYPE',
  'EQUIPMENT_LINE',
] as const;
export type EquipmentCatalogGroup = (typeof EQUIPMENT_CATALOG_GROUPS)[number];

/** Cột `serial_no` luôn hiện nên không nằm trong tùy chọn cột. */
export const EQ01_COLUMNS = [
  'terminal_no',
  'equipment_type',
  'equipment_line',
  'model',
  'customer',
  'branch',
  'station',
  'equipment_status',
  'service_status',
  'sla_level',
  'contract_no',
  'module_count',
  'warranty_end',
  'updated_at',
] as const;
export type Eq01Column = (typeof EQ01_COLUMNS)[number];

export type EquipmentTextDraft = Record<'serial_no' | 'terminal_no' | 'contract_no', string>;
export const EMPTY_TEXT_DRAFT: EquipmentTextDraft = {
  serial_no: '',
  terminal_no: '',
  contract_no: '',
};

export interface FilterOption {
  value: string;
  label: string;
}

/** Q5: chỉ sáu lọc này được lưu vào tùy chọn. */
const PREFERENCE_FILTER_KEYS = [
  'equipment_status',
  'service_status',
  'equipment_type',
  'equipment_line',
  'has_sla',
  'has_modules',
] as const satisfies readonly (keyof EquipmentExportQuery)[];

function pickPreferenceKeys(
  source: Readonly<Record<string, string | number | boolean | undefined>>,
): ListFilters {
  const picked: ListFilters = {};
  for (const key of PREFERENCE_FILTER_KEYS) {
    const value = source[key];
    if (typeof value === 'string' || typeof value === 'boolean') {
      picked[key] = value;
    }
  }
  return picked;
}

export function buildEq01Filters(
  catalogs: Record<EquipmentCatalogGroup, readonly CatalogItemDto[] | undefined>,
): Readonly<Record<string, 'boolean' | readonly string[]>> {
  const codesOf = (group: EquipmentCatalogGroup) => (catalogs[group] ?? []).map(({ code }) => code);
  return {
    equipment_status: codesOf('EQUIPMENT_STATUS'),
    service_status: codesOf('SERVICE_STATUS'),
    equipment_type: codesOf('EQUIPMENT_TYPE'),
    equipment_line: codesOf('EQUIPMENT_LINE'),
    has_sla: 'boolean',
    has_modules: 'boolean',
  };
}

export function initialEquipmentQuery(saved: ListFilters): Partial<ListEquipmentQuery> {
  return { ...pickPreferenceKeys(saved), page: 1, page_size: EQUIPMENT_PAGE_SIZE };
}

/** Khóa có giá trị `undefined` trong `patch` nghĩa là bỏ lọc đó. */
export function applyEquipmentFilters(
  current: Partial<ListEquipmentQuery>,
  patch: EquipmentExportQuery,
): Partial<ListEquipmentQuery> {
  const next = toEquipmentExportQuery({ ...current, ...patch });
  if (Object.hasOwn(patch, 'customer_id') && patch.customer_id !== current.customer_id) {
    delete next.branch_id;
  }
  return { ...next, page: 1, page_size: EQUIPMENT_PAGE_SIZE };
}

export function textDraftOf(query: Partial<ListEquipmentQuery>): EquipmentTextDraft {
  return {
    serial_no: query.serial_no ?? '',
    terminal_no: query.terminal_no ?? '',
    contract_no: query.contract_no ?? '',
  };
}

export function textPatchOf(draft: EquipmentTextDraft): EquipmentExportQuery {
  return {
    serial_no: draft.serial_no.trim() || undefined,
    terminal_no: draft.terminal_no.trim() || undefined,
    contract_no: draft.contract_no.trim() || undefined,
  };
}

export function pickPreferenceFilters(query: Partial<ListEquipmentQuery>): ListFilters {
  return pickPreferenceKeys(query);
}

export function hasEquipmentFilters(query: Partial<ListEquipmentQuery>): boolean {
  return Object.keys(toEquipmentExportQuery(query)).length > 0;
}

/** So mã không phân biệt hoa thường (đặc tả 5.3.1, quy tắc 4). Không thấy thì trả nguyên mã. */
export function catalogLabel(
  items: readonly CatalogItemDto[] | undefined,
  code: string,
  language: string,
): string {
  const wanted = code.toLowerCase();
  const found = items?.find((item) => item.code.toLowerCase() === wanted);
  if (found === undefined) {
    return code;
  }
  return language.toLowerCase().startsWith('en') ? found.label_en : found.label_vi;
}

/** Giá trị đang lọc không có trong nguồn thì hiện bằng nhãn trung tính, không hiện id. */
export function withCurrentOption(
  options: readonly FilterOption[],
  value: string | null,
  fallbackLabel: string,
): FilterOption[] {
  if (value === null || options.some((option) => option.value === value)) {
    return [...options];
  }
  return [...options, { value, label: fallbackLabel }];
}

/** 'YYYY-MM-DD' ra 'DD/MM/YYYY'. Không qua `Date` để không lệch ngày theo múi giờ (K9). */
export function formatDateOnly(value: string | null, fallback: string): string {
  if (value === null) {
    return fallback;
  }
  return value.split('-').reverse().join('/');
}
