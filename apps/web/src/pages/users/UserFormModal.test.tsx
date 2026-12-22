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
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import { createDeferred } from '../../../test/helpers/deferred';
import { mockMediaWidth, type MockMediaController } from '../../../test/helpers/media';
import { createTestQueryClient } from '../../../test/helpers/query';
import {
  createFakeSession,
  makeMe,
  type FakeSessionController,
} from '../../../test/helpers/session';
import { http } from '../../api/http';
import i18n from '../../i18n';
import { clearScopedWriteState } from '../../queries/scoped-write';
import * as userQueries from '../../queries/users';
import { vpmTheme } from '../../theme/theme';
import type { UserFormModalProps } from './UserFormModal';
import { UsersTab } from './UsersTab';

const modalSpy: { latest: UserFormModalProps | null } = { latest: null };

vi.mock('./UserFormModal', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./UserFormModal')>();
  return {
    ...actual,
    UserFormModal: function WrappedUserFormModal(props: UserFormModalProps) {
      modalSpy.latest = props;
      return <actual.UserFormModal {...props} />;
    },
  };
});

const ME_ID = 5;
const TIMES = { created_at: '2026-12-20T08:00:00Z', updated_at: '2026-12-20T08:00:00Z' };
const RAW_CANARY = 'CANARY_USER_RAW';
const ID_CANARY = 776655;

function makeUser(overrides: Partial<UserDto> = {}): UserDto {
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
    ...overrides,
  };
}

const USER_A = makeUser();
const USER_B = makeUser({ id: 102, username: 'ktv.b', full_name: 'Người Mẫu B', team_id: null });
const SIGNER = makeUser({
  id: 103,
  username: 'ky.a',
  full_name: 'Người Ký Mẫu',
  roles: ['CUSTOMER_SIGNER'],
  station_ids: [],
  team_id: null,
  customer_id: 1,
  branch_ids: [11, 12],
});

function role(id: number, code: string, name: string, permissions: Permission[] = []): RoleDto {
  return { ...TIMES, id, code, name_vi: name, name_en: name, permissions };
}
const ROLES = [
  role(1, 'ADMIN', 'Vai Quản Trị'),
  role(2, 'ENG', 'Vai KTV'),
  role(3, 'TEAM_LEAD', 'Vai Trưởng Nhóm', ['team.view']),
  role(4, 'CUSTOMER_SIGNER', 'Vai Người Ký'),
];
const STATIONS: StationDto[] = [10, 11].map((id) => ({
  ...TIMES,
  id,
  parent_id: null,
  name: `Trạm ${id}`,
  type: 'BRANCH',
  province: 'Hà Nội',
  city: 'Cầu Giấy',
  active: true,
}));
const TEAMS: TeamDto[] = [
  {
    ...TIMES,
    id: 61,
    station_id: 10,
    name: 'Nhóm Mẫu',
    lead_user_id: 9,
    active: true,
    members: [],
  },
];
const CUSTOMERS: CustomerDto[] = [1, 2].map((id) => ({
  ...TIMES,
  id,
  name: `Khách ${id}`,
  alias: null,
  register_address: 'Địa chỉ mẫu',
  email: null,
  level: null,
  active: true,
}));
function branch(id: number, customerId: number): BranchDto {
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
  };
}
const BRANCHES: Record<string, BranchDto[]> = {
  '1': [branch(11, 1), branch(12, 1)],
  '2': [branch(21, 2)],
};

type Handler = (method: string, path: string, body: Record<string, unknown>) => unknown;
const NOT_HANDLED = Symbol('not-handled');

interface Captured {
  method: string;
  path: string;
  body: Record<string, unknown>;
}

function mockApi(users: UserDto[] = [USER_A, USER_B, SIGNER], handler?: Handler) {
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
      const { role_codes: roleCodes, ...rest } = body;
      const next = { ...store.get(userId), ...rest, roles: roleCodes } as UserDto;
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

function adminSession(overrides: Parameters<typeof makeMe>[0] = {}): FakeSessionController {
  return createFakeSession({
    me: makeMe({
      id: ME_ID,
      roles: ['ADMIN'],
      permissions: ['user.manage', 'role.manage', 'team.view', 'team.manage', 'customer.view'],
      ...overrides,
    }),
  });
}

function renderTab(
  session: FakeSessionController = adminSession(),
  queryClient: QueryClient = createTestQueryClient(),
) {
  const Wrapper = session.createWrapper(queryClient);
  render(
    <I18nextProvider i18n={i18n}>
      <MantineProvider env="test" theme={vpmTheme}>
        <Wrapper>
          <UsersTab />
        </Wrapper>
      </MantineProvider>
    </I18nextProvider>,
  );
  return { session, queryClient };
}

const dialog = () => screen.getByRole('dialog');
const field = (name: string) => within(dialog()).getByRole<HTMLInputElement>('textbox', { name });
const check = (name: string) =>
  within(dialog()).getByRole<HTMLInputElement>('checkbox', { name: new RegExp(`^${name}`) });
const saveButton = () =>
  within(dialog()).getByRole<HTMLButtonElement>('button', {
    name: i18n.t('users:users.actions.save'),
  });
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const bodyHas = (body: Record<string, unknown>, key: string, value: unknown) =>
  JSON.stringify(body[key]) === JSON.stringify(value);

async function openCreate(): Promise<void> {
  await screen.findByTestId('user-row-101');
  fireEvent.click(await screen.findByRole('button', { name: 'Tạo người dùng' }));
  await waitFor(() => expect(check('Vai KTV')).toBeTruthy());
  await waitFor(() => expect(check('Trạm 10')).toBeTruthy());
}

async function openEdit(user: UserDto): Promise<void> {
  const name = `Sửa người dùng ${user.full_name}`;
  await waitFor(() =>
    expect(screen.getByRole<HTMLButtonElement>('button', { name }).disabled).toBe(false),
  );
  fireEvent.click(screen.getByRole('button', { name }));
}

async function openEditReady(user: UserDto): Promise<void> {
  await openEdit(user);
  await waitFor(() => expect(field('Họ và tên')).toBeTruthy());
}

function chooseCustomer(name: string): void {
  const combobox = within(dialog()).getByRole('combobox', { name: 'Khách hàng' });
  fireEvent.click(combobox);
  const listbox = document.getElementById(combobox.getAttribute('aria-controls') ?? '');
  const option = Array.from(listbox?.querySelectorAll<HTMLElement>('[role="option"]') ?? []).find(
    (item) => item.textContent?.trim() === name,
  );
  expectSafe(option !== undefined, 'Danh sách phải có khách hàng cần chọn');
  fireEvent.click(option!);
}

async function fillInternal(): Promise<void> {
  await openCreate();
  type('Tên đăng nhập', 'moi.a');
  type('Họ và tên', 'Người Mới');
  fireEvent.click(check('Vai KTV'));
  fireEvent.click(check('Trạm 10'));
}

describe('AD-01 UserFormModal', () => {
  let media: MockMediaController;

  beforeAll(() => {
    if (!Element.prototype.scrollIntoView) {
      Element.prototype.scrollIntoView = () => {};
    }
  });

  beforeEach(async () => {
    clearScopedWriteState();
    modalSpy.latest = null;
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

  it('08-5.1: chọn ADMIN thì ô tất cả trạm bật và khóa, bỏ ADMIN thì trở lại, POST và PUT đều gửi true', async () => {
    const { writes } = mockApi();
    renderTab();
    await fillInternal();
    expect(check('Tất cả trạm').checked).toBe(false);
    fireEvent.click(check('Vai Quản Trị'));
    expect(check('Tất cả trạm').checked).toBe(true);
    expect(check('Tất cả trạm').disabled).toBe(true);
    fireEvent.click(check('Vai Quản Trị'));
    expect(check('Tất cả trạm').checked).toBe(false);
    expect(check('Tất cả trạm').disabled).toBe(false);
    fireEvent.click(check('Vai Quản Trị'));
    fireEvent.click(saveButton());
    await waitFor(() => expect(writes().length).toBe(1));
    expectSafe(
      writes()[0]!.body['all_stations'] === true &&
        bodyHas(writes()[0]!.body, 'role_codes', ['ENG', 'ADMIN']),
      'POST có ADMIN phải gửi all_stations true',
    );
    cleanup();
    clearScopedWriteState();
    renderTab();
    await screen.findByTestId('user-row-102');
    await openEditReady(USER_B);
    fireEvent.click(check('Vai Quản Trị'));
    fireEvent.click(saveButton());
    await waitFor(() => expect(writes().length).toBe(2));
    expectSafe(
      writes()[1]!.method === 'PUT' && writes()[1]!.body['all_stations'] === true,
      'PUT có ADMIN phải gửi all_stations true',
    );
  });

  it('08-8.1: chỉ sửa tên thì PUT giữ đủ giá trị gốc và không có khóa team_id, branch_ids', async () => {
    const { writes } = mockApi();
    renderTab();
    await screen.findByTestId('user-row-101');
    await openEditReady(USER_A);
    type('Họ và tên', 'Tên Đã Sửa');
    fireEvent.click(saveButton());
    await waitFor(() => expect(writes().length).toBe(1));
    const { path, body } = writes()[0]!;
    expect(path).toBe('/users/101');
    expectSafe(body['email'] === 'a@example.com', 'PUT phải giữ email gốc');
    expectSafe(
      body['full_name'] === 'Tên Đã Sửa' &&
        body['phone'] === '0900000001' &&
        body['locale'] === 'en' &&
        body['locked'] === false &&
        body['all_stations'] === false &&
        body['customer_id'] === null &&
        bodyHas(body, 'role_codes', ['ENG', 'TEAM_LEAD']) &&
        bodyHas(body, 'station_ids', [10]),
      'PUT phải giữ đủ giá trị gốc còn lại',
    );
    expectSafe(
      body['team_id'] === undefined && body['branch_ids'] === undefined,
      'PUT không được gửi team_id, branch_ids khi không đổi',
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expectSafe(
      document.body.textContent?.includes('Đã lưu người dùng "Tên Đã Sửa"') === true,
      'Phải báo đã lưu',
    );
  });

  it('08-10.1: đổi khách hàng xóa chi nhánh cũ, gửi chi nhánh của khách hàng mới', async () => {
    const { writes } = mockApi();
    renderTab();
    await screen.findByTestId('user-row-103');
    await openEditReady(SIGNER);
    expect(within(dialog()).queryByRole('checkbox', { name: 'Trạm 10' })).toBeNull();
    await waitFor(() => expect(check('Chi nhánh 11').checked).toBe(true));
    await waitFor(() =>
      expect(
        within(dialog()).getByRole<HTMLInputElement>('combobox', { name: 'Khách hàng' }).value,
      ).toBe('Khách 1'),
    );
    chooseCustomer('Khách 2');
    await waitFor(() => expect(check('Chi nhánh 21').checked).toBe(false));
    fireEvent.click(check('Chi nhánh 21'));
    fireEvent.click(saveButton());
    await waitFor(() => expect(writes().length).toBe(1));
    expectSafe(writes()[0]!.body['customer_id'] === 2, 'PUT phải gửi khách hàng mới');
    expectSafe(
      bodyHas(writes()[0]!.body, 'branch_ids', [21]),
      'PUT chỉ được gửi chi nhánh của khách hàng mới',
    );
  });

  it('08-10.2: tạo người ký không chọn chi nhánh gửi mảng rỗng, thiếu khách hàng thì chặn tại ô', async () => {
    const { writes } = mockApi();
    renderTab();
    await openCreate();
    type('Tên đăng nhập', 'ky.moi');
    type('Họ và tên', 'Người Ký Mới');
    fireEvent.click(check('Vai Người Ký'));
    fireEvent.click(saveButton());
    await within(dialog()).findByText(i18n.t('errors:SIGNER_CUSTOMER_REQUIRED'));
    expect(writes().length).toBe(0);
    await waitFor(() => chooseCustomer('Khách 1'));
    fireEvent.click(saveButton());
    await waitFor(() => expect(writes().length).toBe(1));
    expectSafe(
      bodyHas(writes()[0]!.body, 'branch_ids', []) &&
        bodyHas(writes()[0]!.body, 'station_ids', []) &&
        writes()[0]!.body['customer_id'] === 1,
      'POST người ký phải gửi mảng chi nhánh rỗng',
    );
  });

  it.each([
    ['role.manage', '/roles', USER_A, 'Quản lý vai trò'],
    ['team.view', '/teams', USER_A, 'Xem nhóm KTV'],
    ['customer.view', '/customers', SIGNER, 'Xem khách hàng'],
  ] as const)(
    '08-12.2: thiếu %s thì không GET nguồn, khóa ô, nêu quyền và giữ giá trị khi lưu',
    async (missing, source, target, permissionLabel) => {
      const { requests, writes } = mockApi();
      const permissions = (
        ['user.manage', 'role.manage', 'team.view', 'customer.view'] as Permission[]
      ).filter((item) => item !== missing);
      renderTab(adminSession({ roles: ['QL_MAU'], permissions }));
      await screen.findByTestId('user-row-101');
      if (missing === 'role.manage') {
        expect(screen.queryByRole('button', { name: 'Tạo người dùng' })).toBeNull();
      }
      await openEditReady(target);
      expectSafe(
        dialog().textContent?.includes(`Thiếu quyền ${permissionLabel}`) === true,
        'Hộp phải nêu quyền còn thiếu',
      );
      type('Họ và tên', 'Tên Đã Sửa');
      fireEvent.click(saveButton());
      await waitFor(() => expect(writes().length).toBe(1));
      const { body } = writes()[0]!;
      expectSafe(
        bodyHas(body, 'role_codes', target.roles) &&
          body['customer_id'] === target.customer_id &&
          body['team_id'] === undefined &&
          body['branch_ids'] === undefined,
        'PUT phải giữ vai trò, nhóm, khách hàng và chi nhánh',
      );
      expectSafe(
        requests.every((item) => !item.path.startsWith(source)),
        'Không được GET nguồn thiếu quyền',
      );
    },
  );

  it('08-12.3: nguồn chọn tải lỗi thì có Thử lại trong hộp, giữ giá trị nháp', async () => {
    let failTeams = true;
    const { requests } = mockApi(undefined, (method, path) => {
      if (method === 'GET' && path === '/teams' && failTeams) {
        throw new ApiRequestError(500, 'INTERNAL_ERROR', RAW_CANARY);
      }
      return NOT_HANDLED;
    });
    renderTab();
    await screen.findByTestId('user-row-101');
    await openEditReady(USER_A);
    type('Họ và tên', 'Tên Nháp');
    failTeams = false;
    const before = requests.filter((item) => item.path === '/teams').length;
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Thử lại' }));
    await waitFor(() =>
      expect(
        within(dialog()).getByRole<HTMLInputElement>('combobox', { name: 'Nhóm KTV' }).value,
      ).toBe('Nhóm Mẫu – Trạm 10'),
    );
    expect(requests.filter((item) => item.path === '/teams').length).toBe(before + 1);
    expect(field('Họ và tên').value).toBe('Tên Nháp');
  });

  it('08-17.1: khóa rồi mở khóa gửi locked lần lượt true, false', async () => {
    const { writes } = mockApi();
    renderTab();
    await screen.findByTestId('user-row-101');
    for (const expected of [true, false]) {
      await openEditReady(USER_A);
      expect(check('Khóa tài khoản').checked).toBe(!expected);
      fireEvent.click(check('Khóa tài khoản'));
      fireEvent.click(saveButton());
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expectSafe(
        writes()[writes().length - 1]?.body['locked'] === expected,
        'PUT phải gửi đúng trạng thái khóa',
      );
    }
    expect(writes().length).toBe(2);
  });

  const FIELD_BY_CODE: readonly [string, number, string | null, Record<string, unknown>?][] = [
    ['ADMIN_REQUIRES_ALL_STATIONS', 422, 'Tất cả trạm'],
    ['TEAM_MEMBER_OUT_OF_SCOPE', 422, 'Nhóm KTV', { user_ids: [ID_CANARY] }],
    ['TEAM_LEAD_NOT_ELIGIBLE', 422, 'Vai trò', { team_ids: [ID_CANARY] }],
    ['TEAM_LEAD_OUT_OF_SCOPE', 422, 'Trạm dịch vụ', { team_ids: [ID_CANARY] }],
    ['SIGNER_NO_STATIONS', 422, 'Trạm dịch vụ'],
    ['SIGNER_ROLE_EXCLUSIVE', 422, 'Vai trò'],
    ['ROLE_NOT_FOUND', 422, 'Vai trò', { role_codes: [RAW_CANARY] }],
    ['CONFLICT', 409, 'Tên đăng nhập', { field: 'username' }],
    // Ô khách hàng, chi nhánh đang ẩn với người nội bộ nên lỗi về thông báo chung.
    ['SIGNER_CUSTOMER_REQUIRED', 422, null],
    ['BRANCH_NOT_OF_CUSTOMER', 422, null],
    ['CUSTOMER_ONLY_FOR_SIGNER', 422, null],
    ['LAST_ADMIN', 422, null],
    ['CONFLICT', 409, null, { user_id: ID_CANARY }],
    ['RATE_LIMITED', 429, null, { reason: 'LOCK_TIMEOUT' }],
  ];

  function errorTextOf(label: string): string {
    const group = within(dialog()).queryByRole('group', { name: label });
    const control =
      group ??
      within(dialog()).queryByRole('textbox', { name: label }) ??
      within(dialog()).queryByRole('combobox', { name: label }) ??
      within(dialog()).queryByRole('checkbox', { name: new RegExp(`^${label}`) });
    const ids = control?.getAttribute('aria-describedby')?.split(' ') ?? [];
    return ids.map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
  }

  it.each(FIELD_BY_CODE)(
    '08-E1: %s (%i) hiện đúng chỗ %s, giữ nháp, mở lại nút, không lộ dữ liệu thô',
    async (code, status, label, details) => {
      mockApi(undefined, (method) => {
        if (method === 'POST') {
          throw new ApiRequestError(status, code, RAW_CANARY, details);
        }
        return NOT_HANDLED;
      });
      renderTab();
      await fillInternal();
      fireEvent.click(saveButton());
      const messageKey = details?.['reason'] === 'LOCK_TIMEOUT' ? 'LOCK_TIMEOUT' : code;
      const expected = i18n.t(`errors:${messageKey}`);
      expectSafe(expected !== messageKey, 'Mã lỗi phải có bản dịch');
      await within(dialog()).findByText(expected);
      const alertText = within(dialog())
        .queryAllByRole('alert')
        .map((item) => item.textContent ?? '')
        .join(' ');
      if (label === null) {
        expectSafe(alertText.includes(expected), 'Lỗi phải hiện ở thông báo chung');
      } else {
        expectSafe(errorTextOf(label).includes(expected), 'Lỗi phải hiện tại đúng ô');
        expectSafe(!alertText.includes(expected), 'Lỗi của ô không được hiện ở thông báo chung');
      }
      expect(saveButton().disabled).toBe(false);
      expectSafe(
        field('Tên đăng nhập').value === 'moi.a' && check('Vai KTV').checked,
        'Phải giữ nguyên nháp',
      );
      const text = document.body.textContent ?? '';
      expectSafe(
        !text.includes(RAW_CANARY) && !text.includes(String(ID_CANARY)),
        'Không được hiện dữ liệu thô của lỗi',
      );
      const english = i18n.getFixedT('en')(`errors:${messageKey}`);
      await act(() => i18n.changeLanguage('en'));
      await within(dialog()).findByText(english);
    },
  );

  it.each([
    ['SIGNER_CUSTOMER_REQUIRED', 'Khách hàng'],
    ['BRANCH_NOT_OF_CUSTOMER', 'Chi nhánh'],
  ])('08-E1: %s khi sửa người ký hiện tại ô %s', async (code, label) => {
    mockApi(undefined, (method) => {
      if (method === 'PUT') {
        throw new ApiRequestError(422, code, RAW_CANARY);
      }
      return NOT_HANDLED;
    });
    renderTab();
    await screen.findByTestId('user-row-103');
    await openEditReady(SIGNER);
    fireEvent.click(saveButton());
    const expected = i18n.t(`errors:${code}`);
    await within(dialog()).findByText(expected);
    expectSafe(errorTextOf(label).includes(expected), 'Lỗi phải hiện tại đúng ô');
  });

  it('08-S1a.1: cache cũ đang tải lại lúc mở thì chờ bản mới, không dựng nháp bằng tên cũ', async () => {
    const pending = createDeferred<UserDto>();
    mockApi(undefined, (method, path) =>
      method === 'GET' && path === '/users/101' ? pending.promise : NOT_HANDLED,
    );
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(
      ['org', 'getUser', ME_ID, 101],
      makeUser({ full_name: 'Tên Cũ Trong Cache' }),
      { updatedAt: 1 },
    );
    renderTab(adminSession(), queryClient);
    await screen.findByTestId('user-row-101');
    await openEdit(USER_A);
    expectSafe(
      within(dialog()).queryByRole('textbox', { name: 'Họ và tên' }) === null,
      'Chưa được dựng nháp khi GET chi tiết đang chạy',
    );
    expect(saveButton().disabled).toBe(true);
    pending.resolve(makeUser({ full_name: 'Tên Mới' }));
    await waitFor(() => expect(field('Họ và tên').value).toBe('Tên Mới'));
  });

  it('08-S1a.2: callback của lượt mở trước không gửi lệnh cho lượt mở sau của cùng người', async () => {
    const { writes } = mockApi();
    const queryClient = createTestQueryClient();
    renderTab(adminSession(), queryClient);
    await screen.findByTestId('user-row-101');
    await openEditReady(USER_A);
    const oldSubmit = modalSpy.latest!.onSubmit;
    const oldPayload = {
      kind: 'edit',
      openSeq: modalSpy.latest!.target.openSeq,
      id: 101,
      input: {
        full_name: 'Lượt Cũ',
        email: null,
        phone: null,
        locale: 'vi',
        role_codes: ['ENG'],
        station_ids: [10],
        all_stations: false,
        customer_id: null,
        locked: false,
      },
    } as const;
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Hủy' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await openEditReady(USER_A);
    await waitFor(() =>
      expect(queryClient.getQueryState(['org', 'getUser', ME_ID, 101])?.fetchStatus).toBe('idle'),
    );
    await act(async () => {
      oldSubmit({
        ...oldPayload,
        input: { ...oldPayload.input, role_codes: ['ENG'], station_ids: [10] },
      });
      await Promise.resolve();
    });
    expect(writes().length).toBe(0);
  });

  it('08-S1a.3: mở A rồi B khi GET A chưa về thì B dùng dữ liệu của B, GET nền không ghi đè nháp', async () => {
    const pendingA = createDeferred<UserDto>();
    mockApi(undefined, (method, path) =>
      method === 'GET' && path === '/users/101' ? pendingA.promise : NOT_HANDLED,
    );
    const { queryClient } = renderTab();
    await screen.findByTestId('user-row-101');
    await openEdit(USER_A);
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Hủy' }));
    await openEditReady(USER_B);
    pendingA.resolve(USER_A);
    type('Họ và tên', 'Nháp Của B');
    await act(() => queryClient.refetchQueries({ queryKey: ['org', 'getUser', ME_ID, 102] }));
    expect(field('Họ và tên').value).toBe('Nháp Của B');
  });

  it('08-S1a.4: bản gốc không còn mới ngay trước khi gửi thì 0 PUT, có Tải lại trong hộp', async () => {
    const { writes } = mockApi();
    const { queryClient } = renderTab();
    await screen.findByTestId('user-row-101');
    await openEditReady(USER_A);
    await act(() =>
      queryClient.invalidateQueries({
        queryKey: ['org', 'getUser', ME_ID, 101],
        refetchType: 'none',
      }),
    );
    fireEvent.click(saveButton());
    const reload = await within(dialog()).findByRole('button', { name: 'Tải lại' });
    expect(writes().length).toBe(0);
    fireEvent.click(reload);
    await waitFor(() => expect(saveButton().disabled).toBe(false));
    fireEvent.click(saveButton());
    await waitFor(() => expect(writes().length).toBe(1));
  });

  it('08-S1a.5: GET chi tiết lỗi thì có Tải lại trong hộp và không cho lưu', async () => {
    let fail = true;
    mockApi(undefined, (method, path) => {
      if (method === 'GET' && path === '/users/101' && fail) {
        throw new ApiRequestError(500, 'INTERNAL_ERROR', RAW_CANARY);
      }
      return NOT_HANDLED;
    });
    renderTab();
    await screen.findByTestId('user-row-101');
    await openEdit(USER_A);
    const reload = await within(dialog()).findByRole('button', { name: 'Tải lại' });
    expect(saveButton().disabled).toBe(true);
    fail = false;
    fireEvent.click(reload);
    await waitFor(() => expect(field('Họ và tên').value).toBe('Người Mẫu A'));
  });

  it('08-S6.2: GET chi tiết trả 404 thì đóng hộp sửa, xóa đúng cache và báo lỗi', async () => {
    let denied = false;
    mockApi(undefined, (method, path) => {
      if (method === 'GET' && path === '/users/101' && denied) {
        throw new ApiRequestError(404, 'NOT_FOUND', RAW_CANARY);
      }
      return NOT_HANDLED;
    });
    const { queryClient } = renderTab();
    await screen.findByTestId('user-row-101');
    await openEditReady(USER_A);
    denied = true;
    await act(() => queryClient.refetchQueries({ queryKey: ['org', 'getUser', ME_ID, 101] }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expectSafe(
      queryClient.getQueryData(['org', 'getUser', ME_ID, 101]) === undefined,
      'Cache chi tiết bị từ chối phải được xóa',
    );
    expect(screen.getByText(i18n.t('errors:NOT_FOUND'))).toBeTruthy();
    denied = false;
    await openEditReady(USER_A);
  });

  it.each([['dữ liệu'], ['lỗi']])(
    '08-S2: chọn B khi GET chi nhánh A chưa về, sau đó A trả %s thì chỉ hiện chi nhánh của B',
    async (outcome) => {
      const pendingA = createDeferred<BranchDto[]>();
      mockApi(undefined, (method, path) =>
        method === 'GET' && path === '/customers/1/branches' ? pendingA.promise : NOT_HANDLED,
      );
      renderTab();
      await openCreate();
      fireEvent.click(check('Vai Người Ký'));
      await waitFor(() => chooseCustomer('Khách 1'));
      chooseCustomer('Khách 2');
      await act(async () => {
        if (outcome === 'lỗi') {
          pendingA.reject(new ApiRequestError(500, 'INTERNAL_ERROR', RAW_CANARY));
        } else {
          pendingA.resolve(BRANCHES['1']!);
        }
        await Promise.resolve();
      });
      await waitFor(() => expect(check('Chi nhánh 21')).toBeTruthy());
      expectSafe(
        within(dialog()).queryByRole('checkbox', { name: 'Chi nhánh 11' }) === null &&
          within(dialog()).queryByRole('button', { name: 'Thử lại' }) === null,
        'Không được hiện chi nhánh hay lỗi của khách hàng trước',
      );
    },
  );

  it('08-S3a.1: gửi biểu mẫu hai lần liền chỉ gọi hook ghi một lần', async () => {
    mockApi();
    const create = vi.fn(() => new Promise<never>(() => {}));
    const real = userQueries.useUserMutations;
    vi.spyOn(userQueries, 'useUserMutations').mockImplementation(() => ({ ...real(), create }));
    renderTab();
    await fillInternal();
    const { onSubmit, target } = modalSpy.latest!;
    const payload = {
      kind: 'create' as const,
      openSeq: target.openSeq,
      input: {
        username: 'moi.a',
        full_name: 'Người Mới',
        email: null,
        phone: null,
        locale: 'vi' as const,
        role_codes: ['ENG'],
        station_ids: [10],
        all_stations: false,
        customer_id: null,
      },
    };
    act(() => {
      onSubmit(payload);
      onSubmit(payload);
    });
    expect(create).toHaveBeenCalledTimes(1);
    const cancel = within(dialog()).getByRole<HTMLButtonElement>('button', { name: 'Hủy' });
    expect(cancel.disabled).toBe(true);
  });

  it('08-S4a.1: đổi phạm vi cùng người khi lệnh tạo đang chờ thì bỏ hộp, lỗi và mật khẩu của lệnh cũ', async () => {
    for (const outcome of ['ok', 'error'] as const) {
      const pending = createDeferred<unknown>();
      const { writes } = mockApi(undefined, (method) =>
        method === 'POST' ? pending.promise : NOT_HANDLED,
      );
      const { session } = renderTab();
      await fillInternal();
      fireEvent.click(saveButton());
      await waitFor(() => expect(writes().length).toBe(1));
      act(() => {
        session.bumpScopeGeneration();
        session.update({
          me: makeMe({
            id: ME_ID,
            roles: ['QL_MAU'],
            permissions: ['user.manage', 'role.manage'],
            stations: { all: false, ids: [10] },
          }),
        });
      });
      await act(async () => {
        if (outcome === 'ok') {
          pending.resolve({ user: makeUser({ id: 900 }), temp_password: 'tam-pham-vi-cu' });
        } else {
          pending.reject(new ApiRequestError(422, 'LAST_ADMIN', RAW_CANARY));
        }
        await Promise.resolve();
      });
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      const text = document.body.textContent ?? '';
      expectSafe(!text.includes('tam-pham-vi-cu'), 'Không được hiện mật khẩu của phạm vi cũ');
      expectSafe(!text.includes(i18n.t('errors:LAST_ADMIN')), 'Không được hiện lỗi của phạm vi cũ');
      cleanup();
      clearScopedWriteState();
      vi.restoreAllMocks();
    }
  });

  it('08-S4a.2: sửa chính mình đọc lại phiên đúng một lần, lỗi thì chỉ thử lại phiên', async () => {
    const me = makeUser({ id: ME_ID, full_name: 'Chính Tôi' });
    const { writes } = mockApi([USER_A, me]);
    const refreshSession = vi
      .fn<() => Promise<ReturnType<typeof makeMe>>>()
      .mockRejectedValueOnce(new ApiRequestError(500, 'INTERNAL_ERROR', RAW_CANARY));
    const session = adminSession();
    refreshSession.mockImplementation(() => Promise.resolve(session.getValue().me!));
    session.setLiveState({ refreshSession });
    renderTab(session);
    await screen.findByTestId(`user-row-${ME_ID}`);
    await openEditReady(me);
    fireEvent.click(saveButton());
    const retry = await screen.findByRole('button', { name: 'Thử lại cập nhật phiên' });
    expect(refreshSession).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(retry);
    await screen.findByTestId(`user-row-${ME_ID}`);
    expect(refreshSession).toHaveBeenCalledTimes(2);
    expect(writes().length).toBe(1);
  });

  it('08-12.4: chưa chọn vai trò hay trạm thì chặn trước khi gửi và báo tại từng ô', async () => {
    const { writes } = mockApi();
    renderTab();
    await openCreate();
    type('Tên đăng nhập', 'moi.a');
    type('Họ và tên', 'Người Mới');
    fireEvent.click(saveButton());
    await within(dialog()).findByText('Vui lòng chọn ít nhất một vai trò.');
    expectSafe(
      errorTextOf('Trạm dịch vụ').includes('Vui lòng chọn ít nhất một trạm'),
      'Ô trạm phải báo lỗi',
    );
    expect(writes().length).toBe(0);
    expectExactIdSet(
      within(dialog())
        .getAllByRole<HTMLInputElement>('checkbox')
        .filter((item) => item.checked)
        .map((item) => item.name),
      [],
      'Không tự chọn mục nào',
    );
  });
});
