import { MantineProvider } from '@mantine/core';
import type { QueryClient } from '@tanstack/react-query';
import { ApiRequestError, type RequestOptions } from '@vpm/api-client';
import type {
  BranchDto,
  CustomerDto,
  Permission,
  RoleDto,
  StationDto,
  TeamDto,
  UserDto,
} from '@vpm/shared';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, beforeEach, vi } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { http } from '../../src/api/http';
import i18n from '../../src/i18n';
import { UsersTab } from '../../src/pages/users/UsersTab';
import { clearScopedWriteState } from '../../src/queries/scoped-write';
import { vpmTheme } from '../../src/theme/theme';
import { mockMediaWidth, type MockMediaController } from './media';
import { createTestQueryClient } from './query';
import { waitForSafe } from './safe-dom';
import { createFakeSession, makeMe, type FakeSessionController } from './session';

export const ME_ID = 5;
export const TIMES = { created_at: '2026-12-20T08:00:00Z', updated_at: '2026-12-20T08:00:00Z' };
export const RAW_CANARY = 'CANARY_USER_RAW';
export const ID_CANARY = 776655;

export function makeUser(overrides: Partial<UserDto> = {}): UserDto {
  return {
    ...TIMES,
    id: 101,
    username: 'ktv.a',
    full_name: 'Người Mẫu A',
    email: 'a@example.com',
    phone: '0900000001',
    locale: 'en',
    must_change_password: false,
    locked: false,
    all_stations: false,
    team_id: 61,
    customer_id: null,
    last_login_at: null,
    roles: ['ENG', 'TEAM_LEAD'],
    station_ids: [10],
    branch_ids: [],
    version: 1,
    ...overrides,
  };
}

export const USER_A = makeUser();
export const USER_B = makeUser({
  id: 102,
  username: 'ktv.b',
  full_name: 'Người Mẫu B',
  team_id: null,
});
export const SIGNER = makeUser({
  id: 103,
  username: 'ky.a',
  full_name: 'Người Ký Mẫu',
  roles: ['CUSTOMER_SIGNER'],
  station_ids: [],
  team_id: null,
  customer_id: 1,
  branch_ids: [11, 12],
});

export function role(
  id: number,
  code: string,
  name: string,
  permissions: Permission[] = [],
): RoleDto {
  return { ...TIMES, id, code, name_vi: name, name_en: name, permissions, version: 1 };
}
export const ROLES = [
  role(1, 'ADMIN', 'Vai Quản Trị'),
  role(2, 'ENG', 'Vai KTV'),
  role(3, 'TEAM_LEAD', 'Vai Trưởng Nhóm', ['team.view']),
  role(4, 'CUSTOMER_SIGNER', 'Vai Người Ký'),
];
export const STATIONS: StationDto[] = [10, 11].map((id) => ({
  ...TIMES,
  id,
  parent_id: null,
  name: `Trạm ${id}`,
  type: 'BRANCH',
  province: 'Hà Nội',
  city: 'Cầu Giấy',
  active: true,
  version: 1,
}));
export const TEAMS: TeamDto[] = [
  {
    ...TIMES,
    id: 61,
    station_id: 10,
    name: 'Nhóm Mẫu',
    lead_user_id: 9,
    lead_full_name: 'Trưởng Mẫu',
    active: true,
    members: [],
    version: 1,
  },
];
export const CUSTOMERS: CustomerDto[] = [1, 2].map((id) => ({
  ...TIMES,
  id,
  name: `Khách ${id}`,
  alias: null,
  register_address: 'Địa chỉ mẫu',
  email: null,
  level: null,
  active: true,
  version: 1,
}));
export function branch(id: number, customerId: number): BranchDto {
  return {
    ...TIMES,
    id,
    customer_id: customerId,
    name: `Chi nhánh ${id}`,
    address: null,
    type: null,
    cit_company: null,
    latitude: null,
    longitude: null,
    version: 1,
  };
}
export const BRANCHES: Record<string, BranchDto[]> = {
  '1': [branch(11, 1), branch(12, 1)],
  '2': [branch(21, 2)],
};

export type Handler = (method: string, path: string, body: Record<string, unknown>) => unknown;
export const NOT_HANDLED = Symbol('not-handled');

export interface Captured {
  method: string;
  path: string;
  body: Record<string, unknown>;
}

/** Như máy chủ: tập id, mã vai trò được bỏ trùng rồi sắp xếp trước khi so và lưu. */
function canonical(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return [...new Set(value as (number | string)[])].sort((a, b) =>
    typeof a === 'number' && typeof b === 'number' ? a - b : String(a) < String(b) ? -1 : 1,
  );
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

/** Như JSON thật: khóa có giá trị `undefined` không tới máy chủ. */
function withoutUndefined(body: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(body).filter(([, value]) => value !== undefined));
}

/** Làm như máy chủ: lệch phiên bản thì 409, đúng thì lưu và chỉ tăng khi có trường đổi thật. */
function applyPut(current: UserDto, body: Record<string, unknown>): UserDto {
  const { base_version: baseVersion, ...rest } = withoutUndefined(body);
  if (baseVersion !== current.version) {
    throw new ApiRequestError(409, 'STALE_VERSION', RAW_CANARY);
  }
  const changes = Object.entries(rest)
    .map(([key, value]) => [key === 'role_codes' ? 'roles' : key, value] as const)
    .filter(([key, value]) => !sameValue(value, current[key as keyof UserDto]));
  if (changes.length === 0) return current;
  const patch = Object.fromEntries(changes.map(([key, value]) => [key, canonical(value)]));
  return { ...current, ...patch, version: current.version + 1 };
}

export function mockApi(users: UserDto[] = [USER_A, USER_B, SIGNER], handler?: Handler) {
  const store = new Map(users.map((user) => [user.id, user]));
  const requests: Captured[] = [];
  const base: Handler = (method, path, body) => {
    const userId = Number(/^\/users\/(\d+)$/.exec(path)?.[1]);
    const branchOf = /^\/customers\/(\d+)\/branches$/.exec(path)?.[1];
    const customerId = Number(/^\/customers\/(\d+)$/.exec(path)?.[1]);
    if (method === 'GET' && path === '/users') {
      return { items: [...store.values()], total: store.size };
    }
    if (method === 'GET' && store.has(userId)) return store.get(userId);
    if (method === 'GET' && path === '/roles') return ROLES;
    if (method === 'GET' && path === '/stations') return STATIONS;
    if (method === 'GET' && path === '/teams') return TEAMS;
    if (method === 'GET' && path === '/customers') return { items: CUSTOMERS, total: 2 };
    if (method === 'GET' && branchOf) return BRANCHES[branchOf];
    if (method === 'GET' && customerId) return CUSTOMERS.find((item) => item.id === customerId);
    if (method === 'GET' && path === '/me/preferences') {
      return { screen_code: 'AD-01', columns_json: null, filters_json: null };
    }
    if (method === 'PUT' && store.has(userId)) {
      const next = applyPut(store.get(userId)!, body);
      store.set(userId, next);
      return next;
    }
    if (method === 'POST' && path === '/users') {
      return { user: makeUser({ id: 900 }), temp_password: 'tam-form-8a' };
    }
    throw new Error('Yêu cầu ngoài dự kiến');
  };
  vi.spyOn(http, 'request').mockImplementation(
    (method: string, path: string, opts?: RequestOptions) => {
      const body = (opts?.body ?? {}) as Record<string, unknown>;
      requests.push({ method, path, body });
      return Promise.resolve().then(() => {
        const handled = handler ? handler(method, path, body) : NOT_HANDLED;
        return handled === NOT_HANDLED ? base(method, path, body) : handled;
      });
    },
  );
  const writes = () => requests.filter((item) => item.method !== 'GET');
  return { requests, writes, store };
}

export function adminSession(overrides: Parameters<typeof makeMe>[0] = {}): FakeSessionController {
  return createFakeSession({
    me: makeMe({
      id: ME_ID,
      roles: ['ADMIN'],
      permissions: ['user.manage', 'role.manage', 'team.view', 'team.manage', 'customer.view'],
      ...overrides,
    }),
  });
}

export function renderTab(
  session: FakeSessionController = adminSession(),
  queryClient: QueryClient = createTestQueryClient(),
) {
  const Wrapper = session.createWrapper(queryClient);
  const tree = (showTab: boolean) => (
    <MemoryRouter initialEntries={['/nguoi-dung']}>
      <I18nextProvider i18n={i18n}>
        <MantineProvider env="test" theme={vpmTheme}>
          <Wrapper>{showTab ? <UsersTab /> : null}</Wrapper>
        </MantineProvider>
      </I18nextProvider>
    </MemoryRouter>
  );
  const view = render(tree(true));
  return {
    session,
    queryClient,
    setTabVisible: (visible: boolean) => view.rerender(tree(visible)),
  };
}

export const dialog = () => screen.getByRole('dialog');
export const noDialog = () => screen.queryByRole('dialog') === null;
export const field = (name: string) =>
  within(dialog()).getByRole<HTMLInputElement>('textbox', { name });
export const check = (name: string) =>
  within(dialog()).getByRole<HTMLInputElement>('checkbox', { name: new RegExp(`^${name}`) });
export const saveButton = () =>
  within(dialog()).getByRole<HTMLButtonElement>('button', {
    name: i18n.t('users:users.actions.save'),
  });
export const type = (name: string, value: string) =>
  fireEvent.change(field(name), { target: { value } });
export const bodyHas = (body: Record<string, unknown>, key: string, value: unknown) =>
  JSON.stringify(body[key]) === JSON.stringify(value);

export async function openCreate(): Promise<void> {
  await screen.findByTestId('user-row-101');
  fireEvent.click(await screen.findByRole('button', { name: 'Tạo người dùng' }));
  await waitForSafe(() => check('Vai KTV') !== null, 'Ô trong hộp phải hiện');
  await waitForSafe(() => check('Trạm 10') !== null, 'Ô trong hộp phải hiện');
}

export async function openEdit(user: UserDto): Promise<void> {
  const name = `Sửa người dùng ${user.full_name}`;
  await waitForSafe(
    () => !screen.getByRole<HTMLButtonElement>('button', { name }).disabled,
    'Nút sửa phải bấm được',
  );
  fireEvent.click(screen.getByRole('button', { name }));
}

export async function openEditReady(user: UserDto): Promise<void> {
  await openEdit(user);
  await waitForSafe(() => field('Họ và tên') !== null, 'Ô trong hộp phải hiện');
}

export function chooseCustomer(name: string): void {
  const combobox = within(dialog()).getByRole('combobox', { name: 'Khách hàng' });
  fireEvent.click(combobox);
  const listbox = document.getElementById(combobox.getAttribute('aria-controls') ?? '');
  const option = Array.from(listbox?.querySelectorAll<HTMLElement>('[role="option"]') ?? []).find(
    (item) => item.textContent?.trim() === name,
  );
  expectSafe(option !== undefined, 'Danh sách phải có khách hàng cần chọn');
  fireEvent.click(option!);
}

export async function fillInternal(): Promise<void> {
  await openCreate();
  type('Tên đăng nhập', 'moi.a');
  type('Họ và tên', 'Người Mới');
  fireEvent.click(check('Vai KTV'));
  fireEvent.click(check('Trạm 10'));
}

/** Trang có đang hiện chuỗi này không, tính cả giá trị trong ô nhập. */
export function pageShows(text: string): boolean {
  const values = Array.from(document.querySelectorAll('input'), (input) => input.value);
  return [document.body.textContent ?? '', ...values].some((item) => item.includes(text));
}

/** Chữ lỗi gắn với đúng ô qua aria-describedby. */
export function errorTextOf(label: string): string {
  const group = within(dialog()).queryByRole('group', { name: label });
  const control =
    group ??
    within(dialog()).queryByRole('textbox', { name: label }) ??
    within(dialog()).queryByRole('combobox', { name: label }) ??
    within(dialog()).queryByRole('checkbox', { name: new RegExp(`^${label}`) });
  const ids = control?.getAttribute('aria-describedby')?.split(' ') ?? [];
  return ids.map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
}

/** Dựng và dọn chung cho các tệp kiểm hộp tạo, sửa người dùng. */
export function setupUserForm(): void {
  let media: MockMediaController;

  beforeAll(() => {
    if (!Element.prototype.scrollIntoView) {
      Element.prototype.scrollIntoView = () => {};
    }
  });

  beforeEach(async () => {
    clearScopedWriteState();
    media = mockMediaWidth(80);
    await i18n.changeLanguage('vi');
  });

  afterEach(async () => {
    cleanup();
    media.restore();
    vi.restoreAllMocks();
    clearScopedWriteState();
    await i18n.changeLanguage('vi');
  });
}
