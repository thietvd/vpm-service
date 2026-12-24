import type { EquipmentListItemDto, LookupItem, Permission } from '@vpm/shared';
import { createFakeSession, makeMe, type FakeSessionController } from './session';

export {
  apiError,
  choose,
  NOT_HANDLED,
  pageShows,
  queryIs,
  refetchInBackground,
  settle,
  type Captured,
  type CustomerHandler,
} from './customers';

export const ME_ID = 5;

/** Không có khóa giá, như máy chủ trả cho phiên thiếu `equipment.view_sensitive`. */
export function makeEquipment(overrides: Partial<EquipmentListItemDto> = {}): EquipmentListItemDto {
  return {
    id: 101,
    serial_no: 'SN-0101',
    terminal_no: '00101',
    equipment_type: 'I60XL',
    equipment_line: 'VTM',
    model: 'Model Mẫu',
    manufacturer: null,
    distributor: null,
    customer_id: 20,
    customer: { id: 20, name: 'Khách Hai Mươi' },
    branch_id: 31,
    branch: { id: 31, name: 'Nhánh Một', address: 'Số 31 Đường Mẫu' },
    station_id: 1,
    station: { id: 1, name: 'Trạm Cha' },
    equipment_status: 'IN_USE',
    service_status: 'IN_SERVICE',
    sla_level_id: 4,
    sla_level: { id: 4, name: 'Mức Bốn' },
    contract_no: 'HD-0101',
    install_date: null,
    service_date: null,
    relocation_date: null,
    manufacture_date: null,
    ship_date: null,
    warranty_start: '2025-12-05',
    warranty_end: '2026-12-05',
    software_version: null,
    firmware_version: null,
    os: null,
    os_version: null,
    note: null,
    has_bios_password: false,
    module_count: 3,
    version: 1,
    created_at: '2026-12-20T08:00:00Z',
    updated_at: '2026-12-20T08:00:00Z',
    ...overrides,
  };
}

export function makeLookupItem(overrides: Partial<LookupItem> = {}): LookupItem {
  return {
    equipment_id: 101,
    serial_no: 'SN-0101',
    terminal_no: '00101',
    customer: { id: 20, name: 'Khách Hai Mươi' },
    branch: { id: 31, name: 'Nhánh Một', address: 'Số 31 Đường Mẫu' },
    equipment_type: 'I60XL',
    model: 'Model Mẫu',
    station: { id: 1, name: 'Trạm Cha' },
    equipment_status: 'IN_USE',
    warranty_start: '2025-12-05',
    warranty_end: '2026-12-05',
    sla_level: { id: 4, name: 'Mức Bốn' },
    ...overrides,
  };
}

export function equipmentSession(
  permissions: Permission[] = ['equipment.view', 'customer.view', 'sla.manage'],
): FakeSessionController {
  return createFakeSession({ me: makeMe({ id: ME_ID, roles: ['QL_MAU'], permissions }) });
}
