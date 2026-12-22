import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { APIResponse, Locator, Page as PwPage } from '@playwright/test';
import type {
  AuditLogDto,
  BranchDto,
  CustomerDto,
  MeDto,
  Page,
  RoleDto,
  UpdateUserInput,
  UserDto,
} from '@vpm/shared';
import { expectSafe } from '../helpers';
import { expect, fillSecret, type RealSession } from './fixture';
import type { ApiCallFn } from './teams.fixture';

export const uniqueSuffix = () => randomBytes(3).toString('hex');
export const newPassword = () => `VpmUser!${randomBytes(10).toString('hex')}`;

export const VIEWPORTS = [
  { width: 1440, height: 900, mobile: false },
  { width: 1280, height: 800, mobile: false },
  { width: 390, height: 844, mobile: true },
  { width: 360, height: 740, mobile: true },
] as const;

export async function readErrorCode(res: APIResponse): Promise<string | undefined> {
  const body = (await res.json()) as { code?: unknown };
  return typeof body.code === 'string' ? body.code : undefined;
}

export async function getUserViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
  id: number,
): Promise<UserDto> {
  const res = await apiCall(session, 'GET', `/users/${id}`);
  expect(res.status(), 'GET /users/:id phải trả 200').toBe(200);
  return (await res.json()) as UserDto;
}

export async function findUserViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
  username: string,
): Promise<UserDto> {
  const res = await apiCall(session, 'GET', `/users?q=${encodeURIComponent(username)}`);
  expect(res.status(), 'GET /users phải trả 200').toBe(200);
  const page = (await res.json()) as Page<UserDto>;
  const user = page.items.find((item) => item.username === username);
  if (!user) {
    throw new Error('Không tìm thấy người dùng vừa tạo');
  }
  return user;
}

export async function listRolesViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
): Promise<RoleDto[]> {
  const res = await apiCall(session, 'GET', '/roles');
  expect(res.status(), 'GET /roles phải trả 200').toBe(200);
  return (await res.json()) as RoleDto[];
}

export async function roleNameOf(
  apiCall: ApiCallFn,
  session: RealSession,
): Promise<(code: string) => string> {
  const roles = await listRolesViaApi(apiCall, session);
  return (code) => {
    const role = roles.find((item) => item.code === code);
    if (!role) {
      throw new Error('Thiếu vai trò gốc trong dữ liệu mẫu');
    }
    return role.name_vi;
  };
}

export async function createBranchViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
  customerId: number,
  name: string,
): Promise<BranchDto> {
  const res = await apiCall(session, 'POST', `/customers/${customerId}/branches`, {
    data: {
      name,
      address: null,
      type: null,
      cit_company: null,
      latitude: null,
      longitude: null,
    },
  });
  expect(res.status(), 'POST chi nhánh phải trả 201').toBe(201);
  return (await res.json()) as BranchDto;
}

export async function listCustomersPage(
  apiCall: ApiCallFn,
  session: RealSession,
  page: number,
): Promise<Page<CustomerDto>> {
  const res = await apiCall(session, 'GET', `/customers?page=${page}&page_size=50`);
  expect(res.status(), 'GET /customers phải trả 200').toBe(200);
  return (await res.json()) as Page<CustomerDto>;
}

export async function listUserAudit(
  apiCall: ApiCallFn,
  session: RealSession,
  userId: number,
): Promise<AuditLogDto[]> {
  const res = await apiCall(
    session,
    'GET',
    `/audit?entity=user&entity_id=${userId}&page=1&page_size=200`,
  );
  expect(res.status(), 'GET /audit phải trả 200').toBe(200);
  return ((await res.json()) as Page<AuditLogDto>).items;
}

/** Thân PUT giữ nguyên mọi giá trị của người dùng, trừ phần được sửa. */
export function putBodyOf(user: UserDto, patch: Partial<UpdateUserInput> = {}): UpdateUserInput {
  return {
    full_name: user.full_name,
    email: user.email,
    phone: user.phone,
    locale: user.locale,
    role_codes: [...user.roles],
    station_ids: [...user.station_ids],
    all_stations: user.all_stations,
    customer_id: user.customer_id,
    locked: user.locked,
    ...patch,
  };
}

function comparable(user: UserDto): string {
  return JSON.stringify({
    ...user,
    roles: [...user.roles].sort(),
    station_ids: [...user.station_ids].sort((a, b) => a - b),
    branch_ids: [...(user.branch_ids ?? [])].sort((a, b) => a - b),
    updated_at: null,
    last_login_at: null,
  });
}

/** Gọi API phải bị từ chối đúng mã, rồi đọc lại để chắc dữ liệu không đổi. */
export async function expectRejectedUnchanged(
  apiCall: ApiCallFn,
  reader: RealSession,
  target: UserDto,
  call: () => Promise<APIResponse>,
  expected: { status: number; code: string },
  label: string,
): Promise<void> {
  const before = await getUserViaApi(apiCall, reader, target.id);
  const res = await call();
  expect(res.status(), label).toBe(expected.status);
  expect(await readErrorCode(res), label).toBe(expected.code);
  const after = await getUserViaApi(apiCall, reader, target.id);
  expectSafe(
    comparable(before) === comparable(after),
    'Dữ liệu phải giữ nguyên sau khi bị từ chối',
  );
}

export function sameUserExcept(before: UserDto, after: UserDto, fullName: string): boolean {
  return comparable({ ...before, full_name: fullName }) === comparable(after);
}

export async function openUsersPage(page: PwPage): Promise<void> {
  await page.goto('/nguoi-dung');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Người dùng và vai trò');
  await expect(page.getByTestId('users-total')).toBeVisible();
}

/** Ghi đường dẫn các GET của trang, chỉ để đếm. */
export function trackGets(page: PwPage): (prefix: string) => number {
  const paths: string[] = [];
  page.on('request', (req) => {
    if (req.method() === 'GET') {
      paths.push(new URL(req.url()).pathname);
    }
  });
  return (prefix) =>
    paths.filter((item) => item === `/api/v1${prefix}` || item.startsWith(`/api/v1${prefix}/`))
      .length;
}

export async function readRowIds(page: PwPage): Promise<number[]> {
  return page
    .locator('[data-testid^="user-row-"]')
    .evaluateAll((rows) =>
      rows.map((row) => Number(row.getAttribute('data-testid')?.replace('user-row-', ''))),
    );
}

export async function pickOption(
  page: PwPage,
  scope: Locator | PwPage,
  label: string,
  option: string,
): Promise<void> {
  await scope.getByRole('combobox', { name: label, exact: true }).click();
  await page
    .locator('[role="listbox"]:visible')
    .getByRole('option', { name: option, exact: true })
    .click();
}

export async function waitModalReady(dialog: Locator): Promise<void> {
  await expect(dialog).toBeVisible();
  await expect
    .poll(async () =>
      dialog.evaluate((el) => Number.parseFloat(window.getComputedStyle(el).opacity)),
    )
    .toBe(1);
}

/** Điền ô nhập. Khi hỏng chỉ báo nhãn ô, không in giá trị. */
export async function fillField(
  scope: Locator | PwPage,
  label: string,
  value: string,
): Promise<void> {
  await fillSecret(scope.getByRole('textbox', { name: label, exact: true }), value, label);
}

/** Chờ điều kiện bằng giá trị đúng/sai, để báo cáo không in nội dung phần tử. */
export async function expectEventually(
  check: () => Promise<boolean>,
  fixedMessage: string,
): Promise<void> {
  await expect.poll(check, { message: fixedMessage }).toBe(true);
}

/** Nút trên dòng của một người, tìm theo id để lỗi không in tên người. */
export function rowButton(page: PwPage, userId: number, action: RegExp): Locator {
  return page.getByTestId(`user-row-${userId}`).getByRole('button', { name: action });
}

export async function searchUser(page: PwPage, username: string): Promise<void> {
  await fillField(page, 'Tìm người dùng', username);
  await page.getByRole('button', { name: 'Tìm', exact: true }).click();
  await expect(page.getByTestId('users-total')).toHaveText('Tổng 1 người dùng');
}

export async function openEditDialog(page: PwPage, userId: number): Promise<Locator> {
  await rowButton(page, userId, /^Sửa người dùng /).click();
  const dialog = page.getByRole('dialog');
  await waitModalReady(dialog);
  await expect(dialog.getByRole('textbox', { name: 'Họ và tên', exact: true })).toBeVisible();
  return dialog;
}

async function tempPasswordCount(page: PwPage): Promise<number> {
  return page.getByTestId('temp-password').count();
}

/** Đọc mật khẩu tạm vào bộ nhớ, để hộp còn mở. Không bao giờ chụp hay in. */
export async function readTempPassword(page: PwPage): Promise<string> {
  await expectEventually(
    async () => (await tempPasswordCount(page)) === 1,
    'Hộp kết quả phải hiện mật khẩu tạm',
  );
  const value = (await page.getByTestId('temp-password').textContent()) ?? '';
  expectSafe(value.length >= 8, 'Hộp kết quả phải có mật khẩu tạm');
  return value;
}

export async function expectTempPasswordGone(page: PwPage, value: string): Promise<void> {
  await expectEventually(
    async () => (await tempPasswordCount(page)) === 0 && !(await pageKeepsText(page, value)),
    'Mật khẩu tạm phải biến khỏi trang',
  );
}

/** Đọc mật khẩu tạm rồi đóng hộp. */
export async function takeTempPassword(page: PwPage): Promise<string> {
  const value = await readTempPassword(page);
  await page.getByRole('button', { name: 'Đã ghi lại, đóng', exact: true }).click();
  await expectTempPasswordGone(page, value);
  return value;
}

/** Đăng nhập bằng mật khẩu tạm trên màn, bị buộc đổi, đổi xong thì cờ tắt. */
export async function loginAndChangeOnScreen(
  page: PwPage,
  username: string,
  temporary: string,
  next: string,
): Promise<MeDto> {
  await page.goto('/dang-nhap');
  await fillSecret(page.getByLabel('Tên đăng nhập', { exact: true }), username, 'Tên đăng nhập');
  await fillSecret(page.getByLabel('Mật khẩu', { exact: true }), temporary, 'Mật khẩu');
  await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Đổi mật khẩu bắt buộc');
  await fillSecret(
    page.getByLabel('Mật khẩu hiện tại', { exact: true }),
    temporary,
    'Mật khẩu hiện tại',
  );
  await fillSecret(page.getByLabel('Mật khẩu mới', { exact: true }), next, 'Mật khẩu mới');
  await fillSecret(
    page.getByLabel('Xác nhận mật khẩu mới', { exact: true }),
    next,
    'Xác nhận mật khẩu mới',
  );
  await page.getByRole('button', { name: 'Cập nhật mật khẩu', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).not.toHaveText('Đổi mật khẩu bắt buộc');
  const res = await page.request.get('/api/v1/me');
  expect(res.status(), 'GET /me phải trả 200 sau khi đổi mật khẩu').toBe(200);
  const me = (await res.json()) as MeDto;
  expect(me.must_change_password).toBe(false);
  return me;
}

export async function pageKeepsText(page: PwPage, text: string): Promise<boolean> {
  return page.evaluate(
    (needle) =>
      [
        document.documentElement.outerHTML,
        JSON.stringify({ ...localStorage }),
        JSON.stringify({ ...sessionStorage }),
        window.location.href,
        JSON.stringify(window.history.state),
      ].some((item) => item.includes(needle)),
    text,
  );
}

export async function setViewportAndWaitLayout(
  page: PwPage,
  width: number,
  height: number,
): Promise<void> {
  await page.setViewportSize({ width, height });
  const padding = () =>
    page
      .getByRole('main')
      .evaluate((el) => Number.parseFloat(window.getComputedStyle(el).paddingLeft));
  if (width < 768) {
    await expect.poll(padding).toBeLessThan(40);
  } else {
    await expect.poll(padding).toBeGreaterThanOrEqual(240);
  }
}

export async function expectMobileInputFont(container: Locator): Promise<void> {
  const smallest = await container
    .locator('input:not([type="checkbox"]):not([type="radio"])')
    .evaluateAll((inputs) =>
      Math.min(...inputs.map((el) => Number.parseFloat(window.getComputedStyle(el).fontSize))),
    );
  expectSafe(smallest >= 16, 'Cỡ chữ ô nhập trên điện thoại phải từ 16px');
}

/** Cuộn mọi khung trong hộp tới cuối, để ảnh có trọn nút và phần đệm. */
export async function scrollDialogToEnd(dialog: Locator): Promise<void> {
  await dialog.locator('button[type="submit"]').evaluate((el) => {
    const root = el.closest('[role="dialog"]');
    for (let item = el.parentElement; item; item = item.parentElement) {
      item.scrollTop = item.scrollHeight;
      if (item === root) {
        break;
      }
    }
  });
}

export async function maybeCaptureScreenshot(page: PwPage, filename: string): Promise<void> {
  const dir = process.env['VPM_SCREENSHOT_DIR'];
  if (!dir) {
    return;
  }
  // Không bao giờ chụp khi hộp mật khẩu tạm đang mở.
  expectSafe((await tempPasswordCount(page)) === 0, 'Không được chụp khi đang hiện mật khẩu tạm');
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, filename), fullPage: false });
}
