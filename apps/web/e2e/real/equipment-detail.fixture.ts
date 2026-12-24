import type { Page as PwPage } from '@playwright/test';
import type {
  ContactDto,
  EquipmentDetailDto,
  EquipmentSensitiveField,
  ImportResult,
  UpdateEquipmentContactsInput,
  UpdateEquipmentInput,
} from '@vpm/shared';
import { expectSafe } from '../helpers';
import { buildMinimalTextXlsx } from './audit.fixture';
import { expect, readJson, type RealSession } from './fixture';
import type { ApiCallFn } from './teams.fixture';
import { expectState } from './users.fixture';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export async function getEquipmentViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
  id: number,
): Promise<EquipmentDetailDto> {
  const res = await apiCall(session, 'GET', `/equipment/${id}`);
  expect(res.status(), 'GET /equipment/:id phải trả 200').toBe(200);
  return readJson<EquipmentDetailDto>(res, 'GET /equipment/:id');
}

/**
 * Thân PUT giữ nguyên mọi giá trị thường, trừ phần được sửa. Giá và BIOS chỉ có khi nằm trong `patch`:
 * chép từ DTO thì khóa giá lọt vào sẽ gây 403 hoặc ghi đè giá mới bằng giá cũ.
 */
export function putBodyOfEquipment(
  dto: EquipmentDetailDto,
  patch: Partial<UpdateEquipmentInput> = {},
): UpdateEquipmentInput {
  return {
    serial_no: dto.serial_no,
    terminal_no: dto.terminal_no,
    equipment_type: dto.equipment_type,
    model: dto.model,
    manufacturer: dto.manufacturer,
    distributor: dto.distributor,
    customer_id: dto.customer_id,
    branch_id: dto.branch_id,
    station_id: dto.station_id,
    equipment_status: dto.equipment_status,
    service_status: dto.service_status,
    sla_level_id: dto.sla_level_id,
    contract_no: dto.contract_no,
    install_date: dto.install_date,
    service_date: dto.service_date,
    relocation_date: dto.relocation_date,
    manufacture_date: dto.manufacture_date,
    ship_date: dto.ship_date,
    warranty_start: dto.warranty_start,
    warranty_end: dto.warranty_end,
    software_version: dto.software_version,
    firmware_version: dto.firmware_version,
    os: dto.os,
    os_version: dto.os_version,
    note: dto.note,
    base_version: dto.version,
    ...patch,
  };
}

export async function putEquipmentViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
  id: number,
  body: UpdateEquipmentInput,
): Promise<EquipmentDetailDto> {
  const res = await apiCall(session, 'PUT', `/equipment/${id}`, { data: body });
  expect(res.status(), 'PUT /equipment/:id phải trả 200').toBe(200);
  return readJson<EquipmentDetailDto>(res, 'PUT /equipment/:id');
}

/** `base_contact_ids` lấy từ `getEquipmentViaApi(...).contacts`. */
export async function putContactsViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
  id: number,
  body: UpdateEquipmentContactsInput,
): Promise<ContactDto[]> {
  const res = await apiCall(session, 'PUT', `/equipment/${id}/contacts`, { data: body });
  expect(res.status(), 'PUT /equipment/:id/contacts phải trả 200').toBe(200);
  return readJson<ContactDto[]>(res, 'PUT /equipment/:id/contacts');
}

export async function openEquipmentDetail(page: PwPage, id: number): Promise<void> {
  await page.goto(`/thiet-bi/${id}`);
  await expectState(page.getByTestId('equipment-basic'), 'visible', 'Khối thông tin cơ bản');
  await expectState(page.getByTestId('equipment-log'), 'visible', 'Khối nhật ký');
}

/** Máy chủ trả 200 cả khi dòng bị từ chối, nên phải xét số dòng đã nhập và danh sách lỗi. */
export async function importPricesViaExcel(
  apiCall: ApiCallFn,
  session: RealSession,
  row: {
    serial_no: string;
    customer_name: string;
    station_name: string;
    prices: Readonly<Record<EquipmentSensitiveField, string>>;
  },
): Promise<void> {
  const { prices } = row;
  const res = await apiCall(session, 'POST', '/equipment/import', {
    multipart: {
      file: {
        name: 'equipment.xlsx',
        mimeType: XLSX_MIME,
        buffer: buildMinimalTextXlsx([
          [
            'Số seri (S/N)',
            'Khách hàng',
            'Trạm dịch vụ',
            'Giá niêm yết',
            'Giá bán',
            'Giá quyết toán',
            'Giá vốn',
          ],
          [
            row.serial_no,
            row.customer_name,
            row.station_name,
            prices.list_price,
            prices.sales_price,
            prices.settlement_price,
            prices.cost_price,
          ],
        ]),
      },
      mode: 'ALL_OR_NOTHING',
      dry_run: 'false',
    },
  });
  expect(res.status(), 'POST /equipment/import phải trả 200').toBe(200);
  const result = await readJson<ImportResult>(res, 'POST /equipment/import');
  expectSafe(
    result.imported_rows === 1 && result.errors.length === 0,
    'Nhập giá bằng Excel phải nhận đúng một dòng và không có lỗi',
  );
}
