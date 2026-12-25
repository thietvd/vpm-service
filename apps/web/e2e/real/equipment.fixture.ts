import type { Browser, Page as PwPage, Request, Response } from '@playwright/test';
import type {
  EquipmentDetailDto,
  EquipmentListItemDto,
  EquipmentLookupResponse,
  Page,
  SlaLevelDto,
} from '@vpm/shared';
import { expectSafe } from '../helpers';
import { buildMinimalTextXlsx } from './audit.fixture';
import { readJson } from './customers.fixture';
import { expect, fillSecret, type RealSession, WEB_ORIGIN } from './fixture';
import {
  createUserViaApi,
  type ApiCallFn,
  type CreateTestUserInput,
  type LoginSessionFn,
} from './teams.fixture';
import { clickSafely, expectState, expectText, newPassword, safely } from './users.fixture';

export const EQUIPMENT_PAGE_SIZE = 50;
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export type EquipmentFilter = Readonly<Record<string, string>>;

export interface EquipmentSeed {
  serial_no: string;
  customer_id: number;
  station_id: number;
  terminal_no?: string | null;
  equipment_type?: string;
  branch_id?: number | null;
  equipment_status?: string | null;
  service_status?: string | null;
  sla_level_id?: number | null;
  contract_no?: string | null;
  list_price?: number;
}

export async function createEquipmentViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
  seed: EquipmentSeed,
): Promise<EquipmentDetailDto> {
  const res = await apiCall(session, 'POST', '/equipment', {
    data: { equipment_type: 'CM200', ...seed },
  });
  expect(res.status(), 'POST /equipment phải trả 201').toBe(201);
  return readJson<EquipmentDetailDto>(res, 'POST /equipment');
}

export async function listEquipmentViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
  filter: EquipmentFilter,
  page: number,
): Promise<Page<EquipmentListItemDto>> {
  const params = new URLSearchParams(listParams(filter, page));
  const res = await apiCall(session, 'GET', `/equipment?${params.toString()}`);
  expect(res.status(), 'GET /equipment phải trả 200').toBe(200);
  return readJson<Page<EquipmentListItemDto>>(res, 'GET /equipment');
}

export async function lookupViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
  noType: 1 | 2,
  code: string,
): Promise<EquipmentLookupResponse> {
  const params = new URLSearchParams({ no_type: String(noType), code });
  const res = await apiCall(session, 'GET', `/equipment/lookup?${params.toString()}`);
  expect(res.status(), 'GET /equipment/lookup phải trả 200').toBe(200);
  return readJson<EquipmentLookupResponse>(res, 'GET /equipment/lookup');
}

/** Mỗi máy trong danh sách nhận đúng một module. */
export async function importModulesViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
  serials: readonly string[],
): Promise<void> {
  const res = await apiCall(session, 'POST', '/equipment/import-modules', {
    multipart: {
      file: {
        name: 'modules.xlsx',
        mimeType: XLSX_MIME,
        buffer: buildMinimalTextXlsx([
          ['Số seri thiết bị', 'Mã linh kiện', 'Mô tả'],
          ...serials.map((serial, index) => [serial, `PART-${index}`, 'Module mẫu']),
        ]),
      },
      mode: 'ALL_OR_NOTHING',
      dry_run: 'false',
    },
  });
  expect(res.status(), 'POST /equipment/import-modules phải trả 200').toBe(200);
}

/** Hai mức SLA đầu của dữ liệu gốc. */
export async function readSlaLevels(
  apiCall: ApiCallFn,
  session: RealSession,
): Promise<[SlaLevelDto, SlaLevelDto]> {
  const res = await apiCall(session, 'GET', '/sla/levels');
  expect(res.status(), 'GET /sla/levels phải trả 200').toBe(200);
  const [first, second] = await readJson<SlaLevelDto[]>(res, 'GET /sla/levels');
  if (first === undefined || second === undefined) {
    throw new Error('Thiếu mức SLA trong dữ liệu gốc');
  }
  return [first, second];
}

export async function setLocale(
  apiCall: ApiCallFn,
  session: RealSession,
  locale: 'vi' | 'en',
): Promise<void> {
  const { full_name, email, phone } = session.me;
  const res = await apiCall(session, 'PUT', '/me', { data: { full_name, email, phone, locale } });
  expect(res.status(), 'PUT /me phải trả 200').toBe(200);
}

/** Người dùng đã đổi mật khẩu tạm, để đăng nhập bằng tay trên trang đang mở. */
export async function createReadyUser(
  browser: Browser,
  apiCall: ApiCallFn,
  loginSession: LoginSessionFn,
  adminSession: RealSession,
  input: CreateTestUserInput,
): Promise<{ username: string; password: string }> {
  const created = await safely(
    () => createUserViaApi(apiCall, adminSession, input),
    'Không dựng được người dùng',
  );
  const { username } = created.user;
  const password = newPassword();
  const context = await browser.newContext({ baseURL: WEB_ORIGIN });
  try {
    const session = await loginSession(context, { username, password: created.temp_password });
    const res = await apiCall(session, 'POST', '/auth/password', {
      data: { current_password: created.temp_password, new_password: password },
    });
    expect(res.status(), 'POST /auth/password phải trả 204').toBe(204);
  } finally {
    await context.close();
  }
  return { username, password };
}

/** Điền thẳng vào màn đăng nhập đang mở. Không tải lại trang, vì tải lại sẽ xóa bộ nhớ của ứng dụng. */
export async function signInOnOpenPage(
  page: PwPage,
  { username, password }: { username: string; password: string },
): Promise<void> {
  await fillSecret(page.getByLabel('Tên đăng nhập', { exact: true }), username, 'Tên đăng nhập');
  await fillSecret(page.getByLabel('Mật khẩu', { exact: true }), password, 'Mật khẩu');
  await clickSafely(page.getByRole('button', { name: 'Đăng nhập', exact: true }), 'Đăng nhập');
  await expectState(page.getByTestId('header-user-name'), 'visible', 'Tên người đăng nhập');
}

export async function openEquipmentPage(page: PwPage): Promise<void> {
  await page.goto('/thiet-bi');
  await expectText(page.getByRole('heading', { level: 1 }), 'Thiết bị', 'Tiêu đề trang');
  await expectState(page.getByTestId('equipment-total'), 'visible', 'Tổng số thiết bị');
}

async function readIds(page: PwPage, prefix: string): Promise<number[]> {
  return safely(
    () =>
      page
        .locator(`[data-testid^="${prefix}"]`)
        .evaluateAll(
          (rows, start) =>
            rows.map((row) => Number(row.getAttribute('data-testid')?.slice(start.length))),
          prefix,
        ),
    'Không đọc được các dòng thiết bị',
  );
}

export const readEquipmentRowIds = (page: PwPage): Promise<number[]> =>
  readIds(page, 'equipment-row-');

export const readLookupIds = (page: PwPage): Promise<number[]> => readIds(page, 'lookup-item-');

/** Tổng số trong câu "Tổng N thiết bị". */
export async function readEquipmentTotal(page: PwPage): Promise<number> {
  const text = await safely(
    async () => (await page.getByTestId('equipment-total').textContent({ timeout: 5_000 })) ?? '',
    'Không đọc được tổng số thiết bị',
  );
  return Number(/\d+/.exec(text)?.[0] ?? Number.NaN);
}

/** Đủ tham số mà màn phải gửi khi đọc một trang danh sách. */
export function listParams(filter: EquipmentFilter, page: number): Record<string, string> {
  return { ...filter, page: String(page), page_size: String(EQUIPMENT_PAGE_SIZE) };
}

export function sameParams(
  actual: EquipmentFilter | undefined,
  expected: EquipmentFilter,
): boolean {
  if (actual === undefined) {
    return false;
  }
  const keys = Object.keys(expected);
  return (
    Object.keys(actual).length === keys.length && keys.every((key) => actual[key] === expected[key])
  );
}

function getParams(req: Request, path: string): Record<string, string> | null {
  const url = new URL(req.url());
  return req.method() === 'GET' && url.pathname === `/api/v1${path}`
    ? Object.fromEntries(url.searchParams)
    : null;
}

/** Tham số của từng GET tới đúng một đường dẫn, theo thứ tự gửi. Chỉ so trong `expectSafe`. */
export function trackParams(page: PwPage, path: string): Record<string, string>[] {
  const seen: Record<string, string>[] = [];
  page.on('request', (req) => {
    const params = getParams(req, path);
    if (params !== null) {
      seen.push(params);
    }
  });
  return seen;
}

/** Làm một thao tác rồi chờ đúng GET danh sách mà thao tác đó phải gửi. */
export async function afterEquipmentList(
  page: PwPage,
  filter: EquipmentFilter,
  number: number,
  action: () => Promise<void>,
): Promise<void> {
  const wanted = listParams(filter, number);
  const [response] = await safely(
    () =>
      Promise.all([
        page.waitForResponse(
          (res: Response) => {
            const params = getParams(res.request(), '/equipment');
            return params !== null && sameParams(params, wanted);
          },
          { timeout: 15_000 },
        ),
        action(),
      ]),
    'Màn phải gửi GET /equipment đúng trang và bộ lọc',
  );
  expectSafe(response.status() === 200, 'GET /equipment của màn phải trả 200');
}
