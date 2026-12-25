import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { APIResponse, BrowserContext, Locator, Page as PwPage } from '@playwright/test';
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
import { expectAllTouchTargets, expectInViewport, expectSafe } from '../helpers';
import { expect, fillSecret, type RealSession, type SessionFetch, WEB_ORIGIN } from './fixture';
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
    base_version: user.version,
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

/** Sau đúng một lần lưu: chỉ tên đổi và phiên bản tăng một. */
export function sameUserExcept(before: UserDto, after: UserDto, fullName: string): boolean {
  return (
    comparable({ ...before, full_name: fullName, version: before.version + 1 }) ===
    comparable(after)
  );
}

/** Chờ lâu hơn mức này là hỏng; không chờ tới hết giờ của ca, vì lúc đó lỗi gốc tự in ra. */
const ACTION_TIMEOUT = 15_000;

/**
 * Lỗi của Playwright kèm bản xem trước phần tử, gồm tên trong aria-label, giá trị ô và chữ con.
 * Thay hẳn bằng câu cố định, không giữ lỗi gốc trong `cause`.
 */
export async function safely<T>(action: () => Promise<T>, fixedMessage: string): Promise<T> {
  try {
    return await action();
  } catch {
    throw new Error(fixedMessage);
  }
}

/** Chờ điều kiện bằng giá trị đúng/sai, để báo cáo không in nội dung phần tử. */
export async function expectEventually(
  check: () => Promise<boolean>,
  fixedMessage: string,
): Promise<void> {
  await expect.poll(() => check().catch(() => false), { message: fixedMessage }).toBe(true);
}

export async function clickSafely(locator: Locator, label: string): Promise<void> {
  await safely(() => locator.click({ timeout: ACTION_TIMEOUT }), `Không bấm được: ${label}`);
}

export async function setCheckedSafely(
  locator: Locator,
  checked: boolean,
  label: string,
): Promise<void> {
  await safely(
    () => locator.setChecked(checked, { timeout: ACTION_TIMEOUT }),
    `Không đổi được ô chọn: ${label}`,
  );
}

export async function scrollSafely(locator: Locator, label: string): Promise<void> {
  await safely(
    () => locator.scrollIntoViewIfNeeded({ timeout: ACTION_TIMEOUT }),
    `Không cuộn tới được: ${label}`,
  );
}

/** Đọc trạng thái chọn đúng một lần, không thử lại. */
export async function readChecked(locator: Locator, label: string): Promise<boolean> {
  return safely(
    () => locator.isChecked({ timeout: ACTION_TIMEOUT }),
    `Không đọc được ô chọn: ${label}`,
  );
}

export async function readInputValue(locator: Locator, label: string): Promise<string> {
  return safely(
    () => locator.inputValue({ timeout: ACTION_TIMEOUT }),
    `Không đọc được ô: ${label}`,
  );
}

export async function fitsWidth(locator: Locator, label: string): Promise<boolean> {
  return safely(
    () =>
      locator.evaluate((el) => el.scrollWidth <= el.clientWidth, undefined, {
        timeout: ACTION_TIMEOUT,
      }),
    `Không đo được: ${label}`,
  );
}

export async function inViewportSafely(
  page: PwPage,
  locator: Locator,
  label: string,
): Promise<void> {
  await safely(() => expectInViewport(page, locator), `Phải nằm trọn trong màn hình: ${label}`);
}

export async function touchTargetsSafely(container: Locator, label: string): Promise<void> {
  await safely(() => expectAllTouchTargets(container), `Vùng bấm phải đủ 48px: ${label}`);
}

/** Đúng một phần tử và đang nhìn thấy. */
async function isShown(locator: Locator): Promise<boolean> {
  return (await locator.count()) === 1 && (await locator.isVisible());
}

const STATE_CHECKS = {
  visible: { check: isShown, text: 'phải hiện' },
  hidden: {
    check: async (locator: Locator) =>
      (await locator.count()) === 0 || !(await locator.isVisible()),
    text: 'phải ẩn',
  },
  enabled: { check: (locator: Locator) => locator.isEnabled(), text: 'phải dùng được' },
  disabled: { check: (locator: Locator) => locator.isDisabled(), text: 'phải bị khóa' },
  checked: { check: (locator: Locator) => locator.isChecked(), text: 'phải được chọn' },
  unchecked: {
    check: async (locator: Locator) => !(await locator.isChecked()),
    text: 'phải bỏ chọn',
  },
} as const;

/** Thay matcher của Playwright: matcher hỏng thì in phần tử và gắn cây ARIA của trang vào lỗi. */
export async function expectState(
  locator: Locator,
  state: keyof typeof STATE_CHECKS,
  label: string,
): Promise<void> {
  const { check, text } = STATE_CHECKS[state];
  await expectEventually(() => check(locator), `${label} ${text}`);
}

export async function expectCount(locator: Locator, count: number, label: string): Promise<void> {
  await expectEventually(
    async () => (await locator.count()) === count,
    `${label}: sai số lượng phần tử`,
  );
}

async function hasText(locator: Locator, text: string): Promise<boolean> {
  const actual = (await locator.textContent({ timeout: ACTION_TIMEOUT })) ?? '';
  return actual.replace(/\s+/g, ' ').trim() === text;
}

export async function expectText(locator: Locator, text: string, label: string): Promise<void> {
  await expectEventually(() => hasText(locator, text), `${label}: sai nội dung`);
}

/** So toàn bộ URL (origin, đường dẫn, query, fragment) như `toHaveURL`, chỉ báo câu cố định. */
export async function expectPath(page: PwPage, expected: string): Promise<void> {
  const url = `${WEB_ORIGIN}${expected}`;
  await expectEventually(() => Promise.resolve(page.url() === url), 'Sai đường dẫn trang');
}

/** Đưa mọi trang về trống, để ảnh chụp cây ARIA lúc ca hỏng không có dữ liệu. */
export async function blankPages(context: BrowserContext): Promise<void> {
  await Promise.all(
    context.pages().map(async (page) => {
      try {
        await page.goto('about:blank', { timeout: 5_000 });
      } catch {
        await page.close().catch(() => {});
      }
    }),
  );
}

export async function closeSafely(context: BrowserContext): Promise<void> {
  await blankPages(context);
  await context.close();
}

export async function openUsersPage(page: PwPage): Promise<void> {
  await page.goto('/nguoi-dung');
  await expectText(
    page.getByRole('heading', { level: 1 }),
    'Người dùng và vai trò',
    'Tiêu đề trang',
  );
  await expectState(page.getByTestId('users-total'), 'visible', 'Tổng số người dùng');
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
  await clickSafely(scope.getByRole('combobox', { name: label, exact: true }), label);
  await clickSafely(
    page.locator('[role="listbox"]:visible').getByRole('option', { name: option, exact: true }),
    `lựa chọn của ${label}`,
  );
}

export async function waitModalReady(dialog: Locator): Promise<void> {
  await expectState(dialog, 'visible', 'Hộp');
  await expectEventually(
    () => dialog.evaluate((el) => window.getComputedStyle(el).opacity === '1'),
    'Hộp phải mở xong',
  );
}

/** Điền ô nhập. Khi hỏng chỉ báo nhãn ô, không in giá trị. */
export async function fillField(
  scope: Locator | PwPage,
  label: string,
  value: string,
): Promise<void> {
  await fillSecret(scope.getByRole('textbox', { name: label, exact: true }), value, label);
}

/** Nút trên dòng của một người, tìm theo id để lỗi không in tên người. */
export function rowButton(page: PwPage, userId: number, action: RegExp): Locator {
  return page.getByTestId(`user-row-${userId}`).getByRole('button', { name: action });
}

export async function searchUser(page: PwPage, username: string): Promise<void> {
  await fillField(page, 'Tìm người dùng', username);
  await clickSafely(page.getByRole('button', { name: 'Tìm', exact: true }), 'Tìm');
  await expectText(page.getByTestId('users-total'), 'Tổng 1 người dùng', 'Tổng số người dùng');
}

export async function openEditDialog(page: PwPage, userId: number): Promise<Locator> {
  await clickSafely(rowButton(page, userId, /^Sửa người dùng /), 'Nút trên dòng người dùng');
  const dialog = page.getByRole('dialog');
  await waitModalReady(dialog);
  await expectState(
    dialog.getByRole('textbox', { name: 'Họ và tên', exact: true }),
    'visible',
    'Họ và tên',
  );
  return dialog;
}

async function tempPasswordCount(page: PwPage): Promise<number> {
  return page.getByTestId('temp-password').count();
}

/** Đọc mật khẩu tạm vào bộ nhớ, để hộp còn mở. Không bao giờ chụp hay in. */
export async function readTempPassword(page: PwPage): Promise<string> {
  await expectEventually(
    () => isShown(page.getByTestId('temp-password')),
    'Hộp kết quả phải hiện mật khẩu tạm',
  );
  const value = await safely(
    async () =>
      (await page.getByTestId('temp-password').textContent({ timeout: ACTION_TIMEOUT })) ?? '',
    'Không đọc được mật khẩu tạm',
  );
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
  await clickSafely(
    page.getByRole('button', { name: 'Đã ghi lại, đóng', exact: true }),
    'Đã ghi lại, đóng',
  );
  await expectTempPasswordGone(page, value);
  return value;
}

/** Đăng nhập bằng mật khẩu tạm trên màn, bị buộc đổi, đổi xong thì cờ tắt. */
export async function loginAndChangeOnScreen(
  sessionFetch: SessionFetch,
  page: PwPage,
  username: string,
  temporary: string,
  next: string,
): Promise<MeDto> {
  await page.goto('/dang-nhap');
  await fillSecret(page.getByLabel('Tên đăng nhập', { exact: true }), username, 'Tên đăng nhập');
  await fillSecret(page.getByLabel('Mật khẩu', { exact: true }), temporary, 'Mật khẩu');
  await clickSafely(page.getByRole('button', { name: 'Đăng nhập', exact: true }), 'Đăng nhập');
  await expectText(
    page.getByRole('heading', { level: 1 }),
    'Đổi mật khẩu bắt buộc',
    'Tiêu đề trang',
  );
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
  await clickSafely(
    page.getByRole('button', { name: 'Cập nhật mật khẩu', exact: true }),
    'Cập nhật mật khẩu',
  );
  await expectEventually(
    async () => !(await hasText(page.getByRole('heading', { level: 1 }), 'Đổi mật khẩu bắt buộc')),
    'Đổi mật khẩu xong phải rời màn đổi bắt buộc',
  );
  const res = await sessionFetch(page.request, 'GET', '/me');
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
  const isMobile = width < 768;
  await expectEventually(async () => {
    const padding = await page
      .getByRole('main')
      .evaluate((el) => Number.parseFloat(window.getComputedStyle(el).paddingLeft));
    return isMobile ? padding < 40 : padding >= 240;
  }, 'Bố cục phải theo khổ màn hình');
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
  const submit = dialog.locator('button[type="submit"]');
  const scroll = () =>
    submit.evaluate((el) => {
      const root = el.closest('[role="dialog"]');
      for (let item = el.parentElement; item; item = item.parentElement) {
        item.scrollTop = item.scrollHeight;
        if (item === root) {
          break;
        }
      }
    });
  await safely(scroll, 'Không cuộn được hộp tới cuối');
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
