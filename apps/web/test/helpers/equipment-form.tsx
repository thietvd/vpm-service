import type { QueryClient } from '@tanstack/react-query';
import type { CatalogItemDto, EquipmentDetailDto, EquipmentSensitiveField } from '@vpm/shared';
import type { EquipmentCatalogs } from '../../src/pages/equipment/useEquipmentCatalogs';
import type { SourceState } from '../../src/pages/users/useDeniedQuery';
import { CATALOG_ITEMS, makeEquipment } from './equipment';

/** Số tự dựng, có số 0 và số lẻ. Chỉ so qua `expectSafe`, không in ra. */
export const PRICES: Readonly<Record<EquipmentSensitiveField, number>> = {
  list_price: 100,
  sales_price: 0,
  settlement_price: 99.5,
  cost_price: 12.25,
};

/** Không có khóa giá, như máy chủ trả cho phiên thiếu `equipment.view_sensitive`. */
export function makeEquipmentDetail(
  overrides: Partial<EquipmentDetailDto> = {},
): EquipmentDetailDto {
  return { ...makeEquipment(), contacts: [], ...overrides };
}

/** Đủ bốn khóa giá, như máy chủ trả cho phiên được xem phần nhạy cảm. */
export function makeSensitiveDetail(
  overrides: Partial<EquipmentDetailDto> = {},
): EquipmentDetailDto {
  return makeEquipmentDetail({ ...PRICES, ...overrides });
}

const osItem = (
  id: number,
  code: string,
  label_vi: string,
  label_en: string,
  active: boolean,
): CatalogItemDto => ({
  id,
  group: 'OS',
  code,
  parent_code: null,
  label_vi,
  label_en,
  sort: id,
  active,
  created_at: '2026-12-20T08:00:00Z',
  updated_at: '2026-12-20T08:00:00Z',
});

/** Mục cuối đã ngừng dùng. */
export const OS_ITEMS: CatalogItemDto[] = [
  osItem(1, 'WIN10', 'Hệ Mười', 'System Ten', true),
  osItem(2, 'WIN7', 'Hệ Bảy', 'System Seven', true),
  osItem(3, 'WINXP', 'Hệ cũ', 'Old system', false),
];

const readySource = (data: CatalogItemDto[]): SourceState<CatalogItemDto[]> => ({
  data,
  isPending: false,
  isReady: true,
  isFailed: false,
  retry: () => {},
});

/** Danh mục như trang truyền xuống hộp khi mọi nguồn đã tải xong. */
export function readyCatalogs(): {
  catalogs: EquipmentCatalogs;
  os: SourceState<CatalogItemDto[]>;
} {
  return {
    catalogs: {
      EQUIPMENT_STATUS: readySource(CATALOG_ITEMS.EQUIPMENT_STATUS),
      SERVICE_STATUS: readySource(CATALOG_ITEMS.SERVICE_STATUS),
      EQUIPMENT_TYPE: readySource(CATALOG_ITEMS.EQUIPMENT_TYPE),
      EQUIPMENT_LINE: readySource(CATALOG_ITEMS.EQUIPMENT_LINE),
    },
    os: readySource(OS_ITEMS),
  };
}

/** Mật khẩu giả, khác nhau mỗi lần gọi, có khoảng trắng hai đầu. */
export function biosCanary(): string {
  return `  canary-${crypto.randomUUID()} `;
}

/** `JSON.stringify` bỏ mất lời của lỗi, mà lỗi cũng nằm trong cache. */
function dump(value: unknown): string {
  return (
    JSON.stringify(value, (_key, item: unknown) =>
      item instanceof Error ? { ...item, message: item.message } : item,
    ) ?? ''
  );
}

/** Tìm trong khóa, dữ liệu và lỗi của cả query cache lẫn mutation cache. */
export function cacheHolds(client: QueryClient, text: string): boolean {
  const needle = JSON.stringify(text).slice(1, -1);
  const queries = client.getQueryCache().getAll();
  const mutations = client.getMutationCache().getAll();
  return [
    ...queries.map((item) => dump([item.queryKey, item.state])),
    ...mutations.map((item) => dump([item.options.mutationKey, item.state])),
  ].some((entry) => entry.includes(needle));
}
