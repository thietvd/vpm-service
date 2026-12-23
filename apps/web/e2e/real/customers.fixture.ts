import type { APIResponse, Locator, Page as PwPage, Request } from '@playwright/test';
import type {
  BranchDto,
  CustomerDto,
  Page,
  UpdateBranchInput,
  UpdateCustomerInput,
} from '@vpm/shared';
import { expectSafe } from '../helpers';
import { createCustomer as createCustomerRaw } from './audit.fixture';
import { expect, type RealSession } from './fixture';
import type { ApiCallFn } from './teams.fixture';
import {
  clickSafely,
  createBranchViaApi,
  expectEventually,
  expectState,
  expectText,
  readErrorCode,
  safely,
  waitModalReady,
} from './users.fixture';

export const CUSTOMER_PAGE_SIZE = 50;

/** Đọc thân phản hồi. Lỗi giải mã của Playwright kèm nội dung thô, nên thay bằng câu cố định. */
export function readJson<T>(res: APIResponse, label: string): Promise<T> {
  return safely(async () => (await res.json()) as T, `Không đọc được phản hồi: ${label}`);
}

export async function expectForbidden(res: APIResponse, label: string): Promise<void> {
  expect(res.status(), label).toBe(403);
  const code = await safely(() => readErrorCode(res), 'Không đọc được mã lỗi');
  expectSafe(code === 'FORBIDDEN', 'Phải trả đúng mã FORBIDDEN');
}

/** Hàm gốc đưa tên khách hàng vào câu lỗi, nên phải bọc lại. */
export const createCustomer = (
  apiCall: ApiCallFn,
  session: RealSession,
  name: string,
): Promise<CustomerDto> =>
  safely(() => createCustomerRaw(apiCall, session, name), 'Không dựng được khách hàng');

export const createBranch = (
  apiCall: ApiCallFn,
  session: RealSession,
  customerId: number,
  name: string,
): Promise<BranchDto> =>
  safely(() => createBranchViaApi(apiCall, session, customerId, name), 'Không dựng được chi nhánh');

export async function getCustomer(
  apiCall: ApiCallFn,
  session: RealSession,
  id: number,
): Promise<CustomerDto> {
  const res = await apiCall(session, 'GET', `/customers/${id}`);
  expect(res.status(), 'GET /customers/:id phải trả 200').toBe(200);
  return readJson<CustomerDto>(res, 'GET /customers/:id');
}

export async function listBranches(
  apiCall: ApiCallFn,
  session: RealSession,
  customerId: number,
): Promise<BranchDto[]> {
  const res = await apiCall(session, 'GET', `/customers/${customerId}/branches`);
  expect(res.status(), 'GET chi nhánh phải trả 200').toBe(200);
  return readJson<BranchDto[]>(res, 'GET chi nhánh');
}

/** Một trang danh sách theo tiền tố tên và trạng thái, cùng bộ lọc với màn. */
export async function listFilteredCustomers(
  apiCall: ApiCallFn,
  session: RealSession,
  filter: { q: string; active: boolean },
  page: number,
): Promise<Page<CustomerDto>> {
  const params = new URLSearchParams({
    q: filter.q,
    active: String(filter.active),
    page: String(page),
    page_size: String(CUSTOMER_PAGE_SIZE),
  });
  const res = await apiCall(session, 'GET', `/customers?${params.toString()}`);
  expect(res.status(), 'GET /customers có lọc phải trả 200').toBe(200);
  return readJson<Page<CustomerDto>>(res, 'GET /customers');
}

/** Thân PUT giữ nguyên mọi giá trị, trừ phần được sửa. */
export function customerPutBody(
  customer: CustomerDto,
  patch: Partial<UpdateCustomerInput> = {},
): UpdateCustomerInput {
  return {
    name: customer.name,
    alias: customer.alias,
    register_address: customer.register_address,
    email: customer.email,
    level: customer.level,
    active: customer.active,
    base_version: customer.version,
    ...patch,
  };
}

export function branchPutBody(branch: BranchDto): UpdateBranchInput {
  return {
    name: branch.name,
    address: branch.address,
    type: branch.type,
    cit_company: branch.cit_company,
    latitude: branch.latitude,
    longitude: branch.longitude,
    base_version: branch.version,
  };
}

/** Đúng một endpoint, không chỉ theo phương thức. */
export const isWrite = (req: Request, method: 'POST' | 'PUT', path: string): boolean =>
  req.method() === method && new URL(req.url()).pathname === `/api/v1${path}`;

export async function openCustomersPage(page: PwPage): Promise<void> {
  await page.goto('/khach-hang');
  await expectText(page.getByRole('heading', { level: 1 }), 'Khách hàng', 'Tiêu đề trang');
  await expectState(page.getByTestId('customers-total'), 'visible', 'Tổng số khách hàng');
}

export async function openCustomerDetail(page: PwPage, id: number): Promise<void> {
  await page.goto(`/khach-hang/${id}`);
  await expectState(page.getByTestId('customer-info'), 'visible', 'Khối thông tin');
  await expectState(page.getByTestId('customer-branches'), 'visible', 'Khối chi nhánh');
}

export async function readCustomerRowIds(page: PwPage): Promise<number[]> {
  return safely(
    () =>
      page
        .locator('[data-testid^="customer-row-"]')
        .evaluateAll((rows) =>
          rows.map((row) => Number(row.getAttribute('data-testid')?.replace('customer-row-', ''))),
        ),
    'Không đọc được các dòng khách hàng',
  );
}

/** Tổng số trong câu "Tổng N khách hàng". */
export async function readCustomersTotal(page: PwPage): Promise<number> {
  const text = await safely(
    async () => (await page.getByTestId('customers-total').textContent({ timeout: 5_000 })) ?? '',
    'Không đọc được tổng số khách hàng',
  );
  return Number(/\d+/.exec(text)?.[0] ?? Number.NaN);
}

export async function openDialogBy(page: PwPage, button: Locator, label: string): Promise<Locator> {
  await clickSafely(button, label);
  const dialog = page.getByRole('dialog');
  await waitModalReady(dialog);
  return dialog;
}

export async function saveAndClose(dialog: Locator): Promise<void> {
  await clickSafely(dialog.getByRole('button', { name: 'Lưu', exact: true }), 'Lưu');
  await expectState(dialog, 'hidden', 'Hộp');
}

/** Ô có lỗi và câu lỗi gắn đúng vào ô đó. */
export async function expectFieldError(
  dialog: Locator,
  label: string,
  text: string,
): Promise<void> {
  const input = dialog.getByRole('textbox', { name: label, exact: true });
  await expectEventually(async () => {
    const ids = ((await input.getAttribute('aria-describedby')) ?? '').split(' ').filter(Boolean);
    const id = await dialog.getByText(text, { exact: true }).getAttribute('id');
    return id !== null && ids.includes(id);
  }, `Lỗi phải gắn vào ô ${label}`);
}
