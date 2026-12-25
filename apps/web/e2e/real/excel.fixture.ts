import type { APIResponse, Locator, Page as PwPage } from '@playwright/test';
import type { ImportKind } from '@vpm/api-client';
import type {
  BranchDto,
  ContactDto,
  CustomerDto,
  EquipmentListItemDto,
  EquipmentModuleNodeDto,
  Page,
} from '@vpm/shared';
import en from '../../src/i18n/en/excel.json' with { type: 'json' };
import vi from '../../src/i18n/vi/excel.json' with { type: 'json' };
import { expectSafe } from '../helpers';
import { expect, readJson, type RealSession } from './fixture';
import type { ApiCallFn } from './teams.fixture';
import {
  clickSafely,
  expectState,
  expectText,
  safely,
  setCheckedSafely,
  waitModalReady,
} from './users.fixture';

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** Bản dịch thật của màn. */
export const EXCEL_TEXTS = { vi, en } as const;

/** Tải tệp và chạy một lượt nhập trên máy CI chậm hơn nhiều so với thao tác thường. */
const IMPORT_TIMEOUT = 45_000;

const IMPORT_PATHS: Readonly<Record<ImportKind, string>> = {
  equipment: '/equipment/import',
  modules: '/equipment/import-modules',
  contacts: '/equipment/import-contacts',
};

type ExcelTexts = (typeof EXCEL_TEXTS)['vi' | 'en'];

/** Nút theo nhãn của ngôn ngữ đang hiện. */
const importButton = (scope: PwPage | Locator, pick: (texts: ExcelTexts) => string): Locator =>
  scope
    .getByRole('button', { name: pick(EXCEL_TEXTS.vi), exact: true })
    .or(scope.getByRole('button', { name: pick(EXCEL_TEXTS.en), exact: true }));

export const checkButton = (page: PwPage) =>
  importButton(page.getByRole('main'), (texts) => texts.actions.check);

/** Nút của trang. Nút gửi trong hộp xác nhận mang cùng nhãn. */
export const commitButton = (page: PwPage) =>
  importButton(page.getByRole('main'), (texts) => texts.actions.commit);

export const resultPanel = (page: PwPage, stage: 'check' | 'commit') =>
  page.locator(`[data-testid="import-result"][data-stage="${stage}"]`);

/** Chờ tới khi các ô của màn dùng được. */
export async function expectImportPage(page: PwPage): Promise<void> {
  await expectState(checkButton(page), 'visible', 'Nút Chạy thử');
  await expectState(page.locator('input[type="radio"][value="equipment"]'), 'enabled', 'Ô loại');
}

export async function openImportPage(page: PwPage): Promise<void> {
  await page.goto('/thiet-bi/nhap');
  await expectImportPage(page);
}

export async function chooseKind(page: PwPage, kind: ImportKind): Promise<void> {
  const radio = page.locator(`input[type="radio"][value="${kind}"]`);
  await clickSafely(
    page.locator(`input[type="radio"][value="${kind}"] + label`),
    'Chọn loại dữ liệu',
  );
  await expectState(radio, 'checked', 'Loại dữ liệu');
}

export async function chooseMode(
  page: PwPage,
  mode: 'ALL_OR_NOTHING' | 'VALID_ONLY',
): Promise<void> {
  await setCheckedSafely(
    page.locator(`input[type="radio"][value="${mode}"]`),
    true,
    'Khi có dòng lỗi',
  );
}

/** Nạp thẳng từ bộ nhớ, không ghi tệp ra đĩa. */
export async function uploadWorkbook(page: PwPage, name: string, file: Buffer): Promise<void> {
  await safely(
    () =>
      page
        .locator('input[type="file"]')
        .setInputFiles({ name, mimeType: XLSX_MIME, buffer: file }, { timeout: IMPORT_TIMEOUT }),
    'Không chọn được tệp',
  );
}

/** Làm một thao tác rồi chờ phản hồi POST nhập mà thao tác đó gửi, trả mã trạng thái. */
async function afterImportPost(page: PwPage, action: () => Promise<void>): Promise<number> {
  const paths = Object.values(IMPORT_PATHS).map((path) => `/api/v1${path}`);
  const [response] = await safely(
    () =>
      Promise.all([
        page.waitForResponse(
          (res) => res.request().method() === 'POST' && paths.includes(new URL(res.url()).pathname),
          { timeout: IMPORT_TIMEOUT },
        ),
        action(),
      ]),
    'Màn phải gửi POST nhập',
  );
  return response.status();
}

/** Bấm Chạy thử, trả mã trạng thái máy chủ đã trả. */
export const sendCheck = (page: PwPage): Promise<number> =>
  afterImportPost(page, () => clickSafely(checkButton(page), 'Chạy thử'));

export async function runCheck(page: PwPage): Promise<void> {
  expectSafe((await sendCheck(page)) === 200, 'Chạy thử phải trả 200');
  await expectState(resultPanel(page, 'check'), 'visible', 'Kết quả chạy thử');
}

/** Mở hộp xác nhận. Loại module thì tích luôn ô xác nhận. */
export async function openImportConfirm(page: PwPage): Promise<Locator> {
  await clickSafely(commitButton(page), 'Nhập thật');
  const dialog = page.getByRole('dialog');
  await waitModalReady(dialog);
  const ack = dialog.getByRole('checkbox');
  if ((await ack.count()) > 0) {
    await setCheckedSafely(ack, true, 'Đã gom đủ module');
  }
  return dialog;
}

export async function confirmImport(page: PwPage): Promise<void> {
  const dialog = await openImportConfirm(page);
  const status = await afterImportPost(page, () =>
    clickSafely(dialog.locator('button[type="submit"]'), 'Nhập thật trong hộp'),
  );
  expectSafe(status === 200, 'Nhập thật phải trả 200');
  await expectState(resultPanel(page, 'commit'), 'visible', 'Kết quả nhập thật');
  await expectState(dialog, 'hidden', 'Hộp xác nhận');
}

/** Một con số của khối kết quả. */
export async function expectStat(
  page: PwPage,
  field: 'total_rows' | 'valid_rows' | 'imported_rows' | 'created' | 'updated',
  value: number,
): Promise<void> {
  await expectText(
    page.getByTestId(`import-stat-${field}`).locator('dd'),
    String(value),
    `Số liệu ${field}`,
  );
}

/** Đúng các câu lỗi hoặc cảnh báo, đúng thứ tự. Khi sai không in câu nào. */
export async function expectIssues(
  page: PwPage,
  group: 'errors' | 'warnings',
  wanted: readonly string[],
): Promise<void> {
  const actual = await safely(
    () => page.getByTestId(`import-${group}`).getByRole('listitem').allTextContents(),
    'Không đọc được danh sách của khối kết quả',
  );
  expectSafe(
    actual.length === wanted.length && wanted.every((text, index) => actual[index] === text),
    'Danh sách lỗi hoặc cảnh báo phải đúng từng câu, đúng thứ tự',
  );
}

export interface ImportCounts {
  equipment: number;
  customers: number;
}

async function getPage<T>(
  apiCall: ApiCallFn,
  session: RealSession,
  path: string,
  size: number,
): Promise<Page<T>> {
  const res = await apiCall(session, 'GET', `${path}?page=1&page_size=${size}`);
  expect(res.status(), 'GET danh sách phải trả 200').toBe(200);
  return readJson<Page<T>>(res, 'GET danh sách');
}

export async function readCountsViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
): Promise<ImportCounts> {
  const equipment = await getPage<EquipmentListItemDto>(apiCall, session, '/equipment', 1);
  const customers = await getPage<CustomerDto>(apiCall, session, '/customers', 1);
  return { equipment: equipment.total, customers: customers.total };
}

export interface DetailedCounts extends ImportCounts {
  branches: number;
  contacts: number;
  modules: number;
}

/** Đếm cả hệ thống. Cơ sở dữ liệu dựng lại ở mỗi ca nên một trang 200 dòng là đủ. */
export async function readDetailedCounts(
  apiCall: ApiCallFn,
  session: RealSession,
): Promise<DetailedCounts> {
  const equipment = await getPage<EquipmentListItemDto>(apiCall, session, '/equipment', 200);
  const customers = await getPage<CustomerDto>(apiCall, session, '/customers', 200);
  expectSafe(
    equipment.total === equipment.items.length && customers.total === customers.items.length,
    'Dữ liệu của ca phải nằm gọn trong một trang',
  );
  let branches = 0;
  let contacts = 0;
  for (const { id } of customers.items) {
    branches += (await listBranchesOf(apiCall, session, id)).length;
    contacts += (await getPage<ContactDto>(apiCall, session, `/customers/${id}/contacts`, 1)).total;
  }
  return {
    equipment: equipment.total,
    customers: customers.total,
    branches,
    contacts,
    modules: equipment.items.reduce((sum, item) => sum + item.module_count, 0),
  };
}

async function listBranchesOf(
  apiCall: ApiCallFn,
  session: RealSession,
  customerId: number,
): Promise<BranchDto[]> {
  const res = await apiCall(session, 'GET', `/customers/${customerId}/branches`);
  expect(res.status(), 'GET chi nhánh phải trả 200').toBe(200);
  return readJson<BranchDto[]>(res, 'GET chi nhánh');
}

/** So mọi số đếm với lúc đầu, cộng phần được phép tăng. */
export async function expectCountsChanged(
  apiCall: ApiCallFn,
  session: RealSession,
  before: DetailedCounts,
  delta: Partial<DetailedCounts>,
  label: string,
): Promise<void> {
  const after = await readDetailedCounts(apiCall, session);
  for (const key of ['equipment', 'customers', 'branches', 'contacts', 'modules'] as const) {
    expect(after[key] - before[key], `${label}: số ${key} tăng thêm`).toBe(delta[key] ?? 0);
  }
}

export async function listModulesViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
  equipmentId: number,
): Promise<EquipmentModuleNodeDto[]> {
  const res = await apiCall(session, 'GET', `/equipment/${equipmentId}/modules`);
  expect(res.status(), 'GET /equipment/:id/modules phải trả 200').toBe(200);
  return readJson<EquipmentModuleNodeDto[]>(res, 'GET /equipment/:id/modules');
}

/** `form` gồm `mode`, `dry_run` và, với thiết bị, `create_missing_branches`. */
export function importViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
  kind: ImportKind,
  file: Buffer,
  form: Readonly<Record<string, string>>,
): Promise<APIResponse> {
  return apiCall(session, 'POST', IMPORT_PATHS[kind], {
    multipart: { file: { name: 'mau.xlsx', mimeType: XLSX_MIME, buffer: file }, ...form },
  });
}
