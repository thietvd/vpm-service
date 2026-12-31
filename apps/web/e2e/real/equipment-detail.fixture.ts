import type { Locator, Page as PwPage } from '@playwright/test';
import type {
  ContactDto,
  EquipmentDetailDto,
  EquipmentModuleNodeDto,
  EquipmentSensitiveField,
  ImportResult,
  UpdateEquipmentContactsInput,
  UpdateEquipmentInput,
} from '@vpm/shared';
import { expectSafe } from '../helpers';
import { buildMinimalTextXlsx } from './audit.fixture';
import { createEquipmentViaApi, type EquipmentSeed } from './equipment.fixture';
import { expect, readJson, type RealSession } from './fixture';
import type { ApiCallFn } from './teams.fixture';
import { expectEventually, expectState } from './users.fixture';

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

/** Tạo máy với cả các trường mà `EquipmentSeed` không có. */
export const createEquipmentWith = (
  apiCall: ApiCallFn,
  session: RealSession,
  seed: EquipmentSeed & Partial<Omit<UpdateEquipmentInput, keyof EquipmentSeed | 'base_version'>>,
): Promise<EquipmentDetailDto> => createEquipmentViaApi(apiCall, session, seed);

/** Nhãn và giá trị, theo thứ tự trên màn. */
export type Facts = readonly (readonly [label: string, value: string])[];

/**
 * Các ô của một khối EQ-02: mỗi ô là hai đoạn chữ, nhãn trước, giá trị sau. Với một module thì chỉ lấy
 * ô của chính nó, không lấy ô của module con nằm bên trong.
 */
export function readPanelFacts(scope: Locator): Promise<Facts> {
  return scope.evaluate((root) => {
    const owner = root.closest('[data-module-id]');
    const texts = Array.from(root.querySelectorAll('p'))
      .filter((item) => item.closest('[data-module-id]') === owner)
      .map((item) => item.textContent ?? '');
    return Array.from({ length: Math.ceil(texts.length / 2) }, (_, index): [string, string] => [
      texts[index * 2] ?? '',
      texts[index * 2 + 1] ?? '',
    ]);
  });
}

/** Các ô của một dòng ở bảng khổ máy tính, nhãn là tiêu đề cột. */
export function readRowFacts(panel: Locator, rowTestId: string): Promise<Facts> {
  return panel.evaluate((root, testId) => {
    const headers = Array.from(root.querySelectorAll('thead th'), (item) => item.textContent ?? '');
    const cells = Array.from(
      root.querySelectorAll(`[data-testid="${testId}"] > td`),
      (item) => item.textContent ?? '',
    );
    return Array.from(
      { length: Math.max(headers.length, cells.length) },
      (_, index): [string, string] => [headers[index] ?? '', cells[index] ?? ''],
    );
  }, rowTestId);
}

/**
 * Mỗi ô đúng giá trị của nó, và không thừa, thiếu hay đổi chỗ ô nào. Chờ từng ô, vì tên trong danh mục
 * tải sau dữ liệu máy. Câu lỗi chỉ có tên ô.
 */
export async function expectFacts(
  read: () => Promise<Facts>,
  expected: Facts,
  label: string,
): Promise<void> {
  const values = expected.map(([, value]) => value);
  expectSafe(new Set(values).size === values.length, 'Các giá trị mong đợi phải khác nhau hết');
  for (const [name, value] of expected) {
    await expectEventually(async () => {
      const found = (await read()).filter(([shown]) => shown === name);
      return found.length === 1 && found[0]?.[1] === value;
    }, `${label}: ô ${name} sai giá trị`);
  }
  await expectEventually(
    async () =>
      JSON.stringify((await read()).map(([name]) => name)) ===
      JSON.stringify(expected.map(([name]) => name)),
    `${label}: sai tập ô hoặc sai thứ tự ô`,
  );
}

export async function getModulesViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
  equipmentId: number,
): Promise<EquipmentModuleNodeDto[]> {
  const res = await apiCall(session, 'GET', `/equipment/${equipmentId}/modules`);
  expect(res.status(), 'GET /equipment/:id/modules phải trả 200').toBe(200);
  return readJson<EquipmentModuleNodeDto[]>(res, 'GET /equipment/:id/modules');
}

/** Các trường của module mà tệp Excel mang theo và màn hiển thị. */
export type ModuleFields = Record<
  | 'sparepart_code'
  | 'description'
  | 'brand'
  | 'model_type'
  | 'serial_no'
  | 'factory_serial_no'
  | 'hardware_version'
  | 'software_version'
  | 'made_date'
  | 'warranty_start'
  | 'warranty_end',
  string
>;

/** Nhập module với đủ các cột. Máy chủ chỉ tạo một tầng. */
export async function importModuleFieldsViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
  rows: readonly { equipment_serial_no: string; fields: ModuleFields }[],
): Promise<void> {
  const res = await apiCall(session, 'POST', '/equipment/import-modules', {
    multipart: {
      file: {
        name: 'modules.xlsx',
        mimeType: XLSX_MIME,
        buffer: buildMinimalTextXlsx([
          [
            'Số seri thiết bị',
            'Mã linh kiện',
            'Mô tả',
            'Hãng',
            'Loại module',
            'Số seri module',
            'Số seri nhà máy',
            'Phiên bản phần cứng',
            'Phiên bản phần mềm',
            'Ngày sản xuất',
            'Ngày bắt đầu bảo hành',
            'Ngày kết thúc bảo hành',
          ],
          ...rows.map(({ equipment_serial_no, fields }) => [
            equipment_serial_no,
            fields.sparepart_code,
            fields.description,
            fields.brand,
            fields.model_type,
            fields.serial_no,
            fields.factory_serial_no,
            fields.hardware_version,
            fields.software_version,
            fields.made_date,
            fields.warranty_start,
            fields.warranty_end,
          ]),
        ]),
      },
      mode: 'ALL_OR_NOTHING',
      dry_run: 'false',
    },
  });
  expect(res.status(), 'POST /equipment/import-modules phải trả 200').toBe(200);
  const result = await readJson<ImportResult>(res, 'POST /equipment/import-modules');
  expectSafe(
    result.imported_rows === rows.length && result.errors.length === 0,
    'Nhập module phải nhận đủ các dòng và không có lỗi',
  );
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
