import type {
  EquipmentListItemDto,
  EquipmentLookupResponse,
  ListEquipmentQuery,
  LookupEquipmentQuery,
  Page,
} from '@vpm/shared';
import type { Http, QueryValue } from '../http.js';

export type EquipmentExportQuery = Omit<Partial<ListEquipmentQuery>, 'page' | 'page_size'>;

const EXPORT_QUERY_KEYS = [
  'serial_no',
  'terminal_no',
  'equipment_type',
  'equipment_line',
  'station_id',
  'customer_id',
  'branch_id',
  'equipment_status',
  'service_status',
  'has_modules',
  'sla_level_id',
  'has_sla',
  'contract_no',
] as const satisfies readonly (keyof EquipmentExportQuery)[];

/** Bộ lọc dùng chung cho danh sách và xuất Excel. Giữ `false` và giữ chuỗi nguyên dạng. */
export function toEquipmentExportQuery(filters: Partial<ListEquipmentQuery>): EquipmentExportQuery {
  return Object.fromEntries(
    EXPORT_QUERY_KEYS.filter((key) => filters[key] !== undefined).map((key) => [key, filters[key]]),
  );
}

export function listEquipment(
  http: Http,
  query?: Partial<ListEquipmentQuery>,
  signal?: AbortSignal,
): Promise<Page<EquipmentListItemDto>> {
  const q: Record<string, QueryValue> | undefined = query
    ? { ...toEquipmentExportQuery(query), page: query.page, page_size: query.page_size }
    : undefined;
  return http.request<Page<EquipmentListItemDto>>('GET', '/equipment', {
    ...(q ? { query: q } : {}),
    ...(signal ? { signal } : {}),
  });
}

/** `code` gửi nguyên dạng, máy chủ lo chuẩn hóa. */
export function lookupEquipment(
  http: Http,
  query: LookupEquipmentQuery,
  signal?: AbortSignal,
): Promise<EquipmentLookupResponse> {
  return http.request<EquipmentLookupResponse>('GET', '/equipment/lookup', {
    query: { no_type: query.no_type, code: query.code },
    ...(signal ? { signal } : {}),
  });
}
