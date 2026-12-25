import type { APIResponse, Page as PwPage, Request } from '@playwright/test';
import type { AuditLogDto, Page, Permission, UpdateUserInput } from '@vpm/shared';
import { expectSafe } from '../helpers';
import { expect, readJson, type RealSession } from './fixture';
import type { ApiCallFn } from './teams.fixture';
import {
  clickSafely,
  expectEventually,
  expectPath,
  getUserViaApi,
  listRolesViaApi,
  putBodyOf,
  safely,
} from './users.fixture';

export interface ApiEvent {
  method: string;
  path: string;
  /** `null`: chưa có phản hồi. */
  status: number | null;
  /** `finished`: đã nhận hết thân. `failed`: bị hủy hoặc lỗi mạng, kể cả sau khi có mã trả về. */
  end: 'pending' | 'finished' | 'failed';
}

export interface ApiTrace {
  events: () => ApiEvent[];
  clear: () => void;
}

/** Ghi phương thức, đường dẫn và mã trả về. Bỏ query, không đọc thân. */
export function traceApi(page: PwPage): ApiTrace {
  let events = new Map<Request, ApiEvent>();
  page.on('request', (req) => {
    const { pathname } = new URL(req.url());
    if (pathname.startsWith('/api/v1/')) {
      const path = pathname.slice('/api/v1'.length);
      events.set(req, { method: req.method(), path, status: null, end: 'pending' });
    }
  });
  page.on('response', (res) => {
    const event = events.get(res.request());
    if (event) {
      event.status = res.status();
    }
  });
  page.on('requestfinished', (req) => {
    const event = events.get(req);
    if (event) event.end = 'finished';
  });
  page.on('requestfailed', (req) => {
    const event = events.get(req);
    if (event) event.end = 'failed';
  });
  return {
    events: () => [...events.values()].map((event) => ({ ...event })),
    clear: () => {
      events = new Map();
    },
  };
}

/** GET đã trả 200 và trang đã nhận hết thân. */
export const isGetOk = ({ method, status, end }: ApiEvent): boolean =>
  method === 'GET' && status === 200 && end === 'finished';

/** Một yêu cầu được gửi (`status` là `null`) hoặc một phản hồi vừa tới. `id` nhận ra yêu cầu. */
export interface NetStep<T> {
  id: T;
  method: string;
  path: string;
  status: number | null;
}

/** Yêu cầu GET `/me` đầu tiên được GỬI sau khi `denied` nhận 403. Gửi trước mà về sau thì bỏ. */
export function firstMeAfterDenied<T>(
  steps: readonly NetStep<T>[],
  denied: { method: string; path: string },
): { denied: T | null; me: T | null } {
  const at = steps.findIndex(
    ({ method, path, status }) =>
      status === 403 && method === denied.method && path === denied.path,
  );
  if (at < 0) return { denied: null, me: null };
  const me = steps
    .slice(at + 1)
    .find(({ method, path, status }) => status === null && method === 'GET' && path === '/me');
  return { denied: steps[at]!.id, me: me?.id ?? null };
}

/** `:id` khớp một số nguyên dương, `*` khớp đúng một đoạn, còn lại so đúng chữ. */
export function matchesApi(pattern: string, path: string): boolean {
  const want = pattern.split('/');
  const got = path.split('/');
  return (
    want.length === got.length &&
    want.every((part, i) =>
      part === ':id' ? /^[1-9]\d*$/.test(got[i]!) : part === '*' ? got[i] !== '' : part === got[i],
    )
  );
}

export async function expectMenu(
  page: PwPage,
  labels: readonly string[],
  label: string,
): Promise<void> {
  await expectEventually(async () => {
    const links = await page.locator('nav').getByRole('link').allInnerTexts();
    return links.map((text) => text.trim()).join('|') === labels.join('|');
  }, `${label}: sai menu`);
}

export async function expectTabTitle(page: PwPage, prefix: string, label: string): Promise<void> {
  await expectEventually(
    async () => (await page.title()) === `${prefix} – VPM Service`,
    `${label}: sai tiêu đề tab`,
  );
}

export type HeldOutcome = 'delivered' | 'cancelled' | 'error';

/** Chỉ tính là trang tự hủy khi trình duyệt báo hủy và helper không tự hủy. */
export const failedOutcome = (
  errorText: string | undefined,
  helperAborted: boolean,
): HeldOutcome => (!helperAborted && errorText === 'net::ERR_ABORTED' ? 'cancelled' : 'error');

export interface HeldGet<T> {
  /** Thân phản hồi 200 của máy chủ thật, trang chưa nhận. */
  received: Promise<T>;
  /** Kết cục tới lúc này. `null`: vẫn đang giữ. */
  outcome: () => HeldOutcome | null;
  /** Thả phản hồi rồi chờ kết cục. */
  release: () => Promise<HeldOutcome>;
}

/** Giữ phản hồi THẬT của GET kế tiếp tới đúng `apiPath`. Gọi trước thao tác làm phát GET. */
export async function holdNextGet<T>(page: PwPage, apiPath: string): Promise<HeldGet<T>> {
  const received = Promise.withResolvers<T>();
  const gate = Promise.withResolvers<void>();
  let held: Request | null = null;
  let helperAborted = false;
  let outcome: HeldOutcome | null = null;
  received.promise.catch(() => undefined);
  page.on('requestfinished', (req) => {
    if (req === held) outcome ??= 'delivered';
  });
  page.on('requestfailed', (req) => {
    if (req === held) outcome ??= failedOutcome(req.failure()?.errorText, helperAborted);
  });
  await page.route(
    (url) => url.pathname === `/api/v1${apiPath}`,
    async (route) => {
      if (held !== null || route.request().method() !== 'GET') {
        await route.fallback();
        return;
      }
      held = route.request();
      let response: APIResponse;
      try {
        response = await route.fetch();
        if (response.status() !== 200) throw new Error();
        received.resolve(await readJson<T>(response, 'GET đang giữ'));
      } catch {
        received.reject(new Error('Phản hồi được giữ phải là 200 từ máy chủ thật'));
        helperAborted = true;
        await route.abort().catch(() => undefined);
        outcome ??= 'error';
        return;
      }
      await gate.promise;
      // Trang vừa hủy thì `fulfill` có thể lỗi. Kết cục do `requestfailed` của trình duyệt quyết định.
      if (outcome === null) await route.fulfill({ response }).catch(() => undefined);
    },
  );
  return {
    received: received.promise,
    outcome: () => outcome,
    release: async () => {
      gate.resolve();
      await expectEventually(
        () => Promise.resolve(outcome !== null),
        'Phản hồi được giữ phải tới trang hoặc bị trang hủy',
      );
      return outcome!;
    },
  };
}

/** Phải gọi `page.clock.install()` trước lần `goto` đầu tiên. Mốc kiểm lại phiên là 60 giây. */
export async function returnToTab(page: PwPage, afterMs: number): Promise<void> {
  await page.clock.fastForward(afterMs);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
}

export async function signOutFromHeader(page: PwPage): Promise<void> {
  await clickSafely(
    page.getByTestId('app-header').getByRole('button', { name: 'Đăng xuất', exact: true }),
    'Đăng xuất',
  );
  await expectPath(page, '/dang-nhap');
}

/** ADMIN sửa người dùng, chỉ đổi phần trong `patch`. */
export async function patchUserViaApi(
  apiCall: ApiCallFn,
  adminSession: RealSession,
  userId: number,
  patch: Partial<UpdateUserInput>,
): Promise<void> {
  const before = await safely(
    () => getUserViaApi(apiCall, adminSession, userId),
    'Không đọc được người dùng cần sửa',
  );
  const res = await apiCall(adminSession, 'PUT', `/users/${userId}`, {
    data: putBodyOf(before, patch),
  });
  expect(res.status(), 'PUT /users/:id phải trả 200').toBe(200);
}

/** ADMIN thay bộ quyền của một vai trò tự tạo. */
export async function setRolePermissionsViaApi(
  apiCall: ApiCallFn,
  adminSession: RealSession,
  roleCode: string,
  permissions: readonly Permission[],
): Promise<void> {
  const roles = await safely(
    () => listRolesViaApi(apiCall, adminSession),
    'Không đọc được danh sách vai trò',
  );
  const role = roles.find((item) => item.code === roleCode);
  if (role === undefined) {
    throw new Error('Không tìm thấy vai trò cần sửa');
  }
  const res = await apiCall(adminSession, 'PUT', `/roles/${role.id}`, {
    data: {
      name_vi: role.name_vi,
      name_en: role.name_en,
      permissions: [...permissions],
      base_version: role.version,
    },
  });
  expect(res.status(), 'PUT /roles/:id phải trả 200').toBe(200);
}

/** Lọc AD-05 theo thực thể và mã đối tượng, chờ đúng GET đó, rồi trả tổng mà màn đang hiện. */
export async function filterAuditOnScreen(
  page: PwPage,
  entity: { code: string; label: string },
  entityId: number,
): Promise<number> {
  await safely(async () => {
    await page.getByRole('combobox', { name: 'Thực thể', exact: true }).click();
    await page.getByRole('option', { name: entity.label, exact: true }).click();
    await page.getByLabel('Mã đối tượng', { exact: true }).fill(String(entityId));
  }, 'Không điền được bộ lọc nhật ký');
  const [response] = await safely(
    () =>
      Promise.all([
        page.waitForResponse((res) => {
          const { pathname, searchParams } = new URL(res.url());
          return (
            pathname === '/api/v1/audit' &&
            searchParams.get('entity') === entity.code &&
            searchParams.get('entity_id') === String(entityId)
          );
        }),
        page.getByRole('button', { name: 'Lọc', exact: true }).click(),
      ]),
    'Màn phải gửi GET /audit đúng bộ lọc',
  );
  expect(response.status(), 'GET /audit của màn phải trả 200').toBe(200);
  const { total } = await safely(
    async () => (await response.json()) as Page<AuditLogDto>,
    'Không đọc được nhật ký',
  );
  await expectEventually(
    async () =>
      (await page.getByTestId('audit-table-total').textContent())?.trim() ===
      `Tổng ${total} bản ghi`,
    'Tổng trên màn nhật ký phải khớp phản hồi',
  );
  return total;
}

/** Không chuỗi nào còn trong trang (kể cả giá trị ô nhập), kho trình duyệt, URL hay lịch sử. */
export async function expectNoTrace(
  page: PwPage,
  needles: readonly string[],
  label: string,
): Promise<void> {
  const kept = await safely(
    () =>
      page.evaluate(
        (items) => {
          const places = [
            document.documentElement.outerHTML,
            ...Array.from(
              document.querySelectorAll('input, textarea'),
              (el) => (el as HTMLInputElement | HTMLTextAreaElement).value,
            ),
            JSON.stringify({ ...localStorage }),
            JSON.stringify({ ...sessionStorage }),
            window.location.href,
            JSON.stringify(window.history.state),
          ];
          return items.some((item) => places.some((place) => place.includes(item)));
        },
        [...needles],
      ),
    'Không đọc được trang',
  );
  expectSafe(!kept, label);
}
