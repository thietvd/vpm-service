import { MantineProvider } from '@mantine/core';
import type { QueryClient } from '@tanstack/react-query';
import { ApiRequestError, type RequestOptions } from '@vpm/api-client';
import type {
  Page,
  Permission,
  RoleDto,
  StationDto,
  UpdateUserInput,
  UserDto,
  UserPreferenceDto,
} from '@vpm/shared';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import { createDeferred } from '../../../test/helpers/deferred';
import { mockMediaWidth, type MockMediaController } from '../../../test/helpers/media';
import { createTestQueryClient } from '../../../test/helpers/query';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import {
  createFakeSession,
  makeMe,
  type FakeSessionController,
} from '../../../test/helpers/session';
import { http } from '../../api/http';
import type {
  ResponsiveRecordAction,
  ResponsiveRecordsProps,
} from '../../components/admin/ResponsiveRecords';
import i18n from '../../i18n';
import { orgKeys } from '../../queries/org';
import { clearScopedWriteState } from '../../queries/scoped-write';
import { useUserMutations, type UserMutationsHandle } from '../../queries/users';
import { vpmTheme } from '../../theme/theme';
import { UsersTab } from './UsersTab';

const recordsSpy: { actions: readonly ResponsiveRecordAction<UserDto>[] } = { actions: [] };

vi.mock('../../components/admin/ResponsiveRecords', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../components/admin/ResponsiveRecords')>();
  return {
    ...actual,
    ResponsiveRecords: function Wrapped(props: ResponsiveRecordsProps<UserDto>) {
      recordsSpy.actions = props.actions ?? [];
      return <actual.ResponsiveRecords {...props} />;
    },
  };
});

const ME_ID = 5;
const FIRST_PAGE = { page: 1, page_size: 50 };

function makeUser(overrides: Partial<UserDto> = {}): UserDto {
  return {
    id: 101,
    username: 'ktv.a',
    full_name: 'Người Mẫu A',
    email: null,
    phone: null,
    locale: 'vi',
    must_change_password: false,
    locked: false,
    all_stations: false,
    team_id: null,
    customer_id: null,
    last_login_at: null,
    roles: ['ENG'],
    station_ids: [10],
    branch_ids: [],
    created_at: '2026-12-20T08:00:00Z',
    updated_at: '2026-12-20T08:00:00Z',
    ...overrides,
  };
}

const ROLE_BASE = { created_at: '2026-12-20T08:00:00Z', updated_at: '2026-12-20T08:00:00Z' };
const ROLES: RoleDto[] = [
  { ...ROLE_BASE, id: 1, code: 'ENG', name_vi: 'KTV mẫu', name_en: 'Engineer', permissions: [] },
  { ...ROLE_BASE, id: 2, code: 'COORD', name_vi: 'ĐP mẫu', name_en: 'Coord', permissions: [] },
];
const STATION: StationDto = {
  ...ROLE_BASE,
  id: 10,
  parent_id: null,
  name: 'Trạm Mẫu',
  type: 'BRANCH',
  province: 'Hà Nội',
  city: 'Cầu Giấy',
  active: true,
};

interface ApiState {
  users: (query: Record<string, unknown>) => Page<UserDto> | Promise<Page<UserDto>>;
  roles: () => RoleDto[] | Promise<RoleDto[]>;
  stations: () => StationDto[] | Promise<StationDto[]>;
  detail: (id: number) => UserDto;
  preference: UserPreferenceDto;
}

interface CapturedRequest {
  method: string;
  path: string;
  query: Record<string, unknown>;
  body: unknown;
}

function pageOf(items: UserDto[], total = items.length): Page<UserDto> {
  return { items, total };
}

function mockApi(overrides: Partial<ApiState> = {}) {
  const state: ApiState = {
    users: () => pageOf([makeUser(), makeUser({ id: ME_ID, full_name: 'Chính Tôi' })]),
    roles: () => ROLES,
    stations: () => [STATION],
    detail: (id) => makeUser({ id }),
    preference: { screen_code: 'AD-01', columns_json: null, filters_json: null },
    ...overrides,
  };
  const requests: CapturedRequest[] = [];
  vi.spyOn(http, 'request').mockImplementation(
    (method: string, path: string, opts?: RequestOptions) => {
      requests.push({ method, path, query: { ...opts?.query }, body: opts?.body });
      const run = (): unknown => {
        if (method === 'GET' && path === '/users') return state.users({ ...opts?.query });
        const detailId = /^\/users\/(\d+)$/.exec(path)?.[1];
        if (method === 'GET' && detailId) return state.detail(Number(detailId));
        if (method === 'GET' && path === '/roles') return state.roles();
        if (method === 'GET' && path === '/stations') return state.stations();
        if (method === 'GET' && path === '/teams') return [];
        if (method === 'GET' && path === '/me/preferences') return state.preference;
        if (method === 'PUT' && path.startsWith('/me/preferences')) {
          state.preference = {
            ...state.preference,
            ...(opts?.body as Partial<UserPreferenceDto>),
          };
          return state.preference;
        }
        if (method === 'PUT') return makeUser();
        throw new Error('Yêu cầu ngoài dự kiến');
      };
      return Promise.resolve().then(run);
    },
  );
  const listQueries = () =>
    requests.filter((r) => r.method === 'GET' && r.path === '/users').map((r) => r.query);
  return { state, requests, listQueries };
}

function makeSession(
  permissions: Permission[] = ['user.manage', 'role.manage', 'team.view', 'customer.view'],
): FakeSessionController {
  return createFakeSession({ me: makeMe({ id: ME_ID, roles: ['QL_MAU'], permissions }) });
}

const probe: { mutations: UserMutationsHandle | null } = { mutations: null };
function MutationProbe() {
  const handle = useUserMutations();
  useLayoutEffect(() => {
    probe.mutations = handle;
  });
  return <output data-testid="phase">{handle.syncState.phase}</output>;
}

function renderTab(session: FakeSessionController, queryClient: QueryClient) {
  const Wrapper = session.createWrapper(queryClient);
  const tree = (showTab: boolean) => (
    <MemoryRouter initialEntries={['/nguoi-dung']}>
      <I18nextProvider i18n={i18n}>
        <MantineProvider env="test" theme={vpmTheme}>
          <Wrapper>
            <MutationProbe />
            {showTab ? <UsersTab /> : null}
          </Wrapper>
        </MantineProvider>
      </I18nextProvider>
    </MemoryRouter>
  );
  const view = render(tree(true));
  return { ...view, setTabVisible: (visible: boolean) => view.rerender(tree(visible)) };
}

function phase(): string {
  return screen.getByTestId('phase').textContent ?? '';
}

async function writeSomething(): Promise<number> {
  const input: UpdateUserInput = {
    full_name: 'Người Mẫu A',
    email: null,
    phone: null,
    locale: 'vi',
    role_codes: ['ENG'],
    station_ids: [10],
    all_stations: false,
    customer_id: null,
    locked: false,
  };
  let completedAt = 0;
  await act(async () => {
    const { mutations } = probe;
    if (!mutations) throw new Error('Chưa dựng hook ghi');
    const result = await mutations.update({
      id: 101,
      input,
      expectedScope: mutations.scopeGenAtRender,
    });
    expectSafe(result.status === 'succeeded', 'Lệnh ghi dựng cảnh phải thành công');
    completedAt = result.status === 'succeeded' ? result.writeCompletedAt : 0;
  });
  return completedAt;
}

function choose(label: string, option: string): void {
  const combobox = screen.getByRole('combobox', { name: label });
  fireEvent.click(combobox);
  const listbox = document.getElementById(combobox.getAttribute('aria-controls') ?? '');
  const target = Array.from(listbox?.querySelectorAll<HTMLElement>('[role="option"]') ?? []).find(
    (item) => item.textContent?.trim() === option,
  );
  expectSafe(target !== undefined, 'Danh sách phải có lựa chọn cần chọn');
  fireEvent.click(target!);
}

function submitSearch(value: string): void {
  const input = screen.getByRole('textbox', { name: 'Tìm người dùng' });
  fireEvent.change(input, { target: { value } });
  fireEvent.submit(input);
}

async function openEdit(name: string): Promise<void> {
  const button = () =>
    screen.getByRole<HTMLButtonElement>('button', { name: `Sửa người dùng ${name}` });
  await waitForSafe(() => !button().disabled, 'Nút phải bấm được');
  fireEvent.click(button());
}

const nameField = () =>
  within(screen.getByRole('dialog')).getByRole<HTMLInputElement>('textbox', { name: 'Họ và tên' });

const noDialog = () => screen.queryByRole('dialog') === null;

function lastOf<T>(items: readonly T[]): T | undefined {
  return items[items.length - 1];
}

describe('AD-01 UsersTab', () => {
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

  afterEach(() => {
    cleanup();
    media.restore();
    vi.restoreAllMocks();
    clearScopedWriteState();
  });

  it.each([
    ['vai trò', () => choose('Lọc theo vai trò', 'ĐP mẫu'), 'role', 'COORD'],
    ['trạm', () => choose('Lọc theo trạm', 'Trạm Mẫu'), 'station_id', 10],
    ['trạng thái', () => choose('Lọc theo trạng thái', 'Đang hoạt động'), 'locked', false],
    ['từ khóa', () => submitSearch('  mẫu  '), 'q', 'mẫu'],
  ] as const)(
    '08-3.1: từ trang 2 đổi bộ lọc %s về trang 1, giá trị (kể cả false) có trong truy vấn',
    async (_label, change, key, value) => {
      const { listQueries } = mockApi({ users: () => pageOf([makeUser()], 120) });
      renderTab(makeSession(), createTestQueryClient());
      await screen.findByTestId('user-row-101');
      fireEvent.click(screen.getByRole('button', { name: 'Trang 2' }));
      await waitFor(() => expect(lastOf(listQueries())?.['page']).toBe(2));
      await screen.findByTestId('user-row-101');
      const before = listQueries().length;
      change();
      await waitFor(() => expect(listQueries().length).toBe(before + 1));
      const query = lastOf(listQueries()) ?? {};
      expect(query['page']).toBe(1);
      expectSafe(query[key] === value, 'Bộ lọc vừa đổi phải có trong truy vấn');
    },
  );

  it('08-3.2: gõ ô tìm chưa gửi truy vấn, trang vượt tổng thì lùi về trang cuối', async () => {
    let total = 120;
    const { listQueries } = mockApi({ users: () => pageOf([makeUser()], total) });
    renderTab(makeSession(), createTestQueryClient());
    await screen.findByTestId('user-row-101');
    const before = listQueries().length;
    fireEvent.change(screen.getByRole('textbox', { name: 'Tìm người dùng' }), {
      target: { value: 'abc' },
    });
    expect(listQueries().length).toBe(before);
    total = 60;
    fireEvent.click(screen.getByRole('button', { name: 'Trang 3' }));
    await waitFor(() => expect(lastOf(listQueries())?.['page']).toBe(2));
  });

  it('08-3.3: dòng người dùng hiện tên vai trò, trạm, trạng thái và ẩn id ngoài danh sách', async () => {
    mockApi({
      users: () => pageOf([makeUser({ locked: true, station_ids: [10, 998877] })]),
    });
    renderTab(makeSession(), createTestQueryClient());
    const row = await screen.findByTestId('user-row-101');
    await waitForSafe(
      () =>
        ['Người Mẫu A', 'ktv.a', 'KTV mẫu', 'Trạm Mẫu', 'Đang khóa'].every((text) =>
          row.textContent?.includes(text),
        ),
      'Dòng phải đủ thông tin',
    );
    expectSafe(!row.textContent?.includes('998877'), 'Không hiện id trạm ngoài phạm vi');
  });

  it('08-12.1: thiếu role.manage và quyền nhóm thì không GET hai nguồn đó, ô lọc vai trò khóa và nêu quyền', async () => {
    const { requests } = mockApi();
    renderTab(makeSession(['user.manage']), createTestQueryClient());
    await screen.findByTestId('user-row-101');
    expectSafe(
      requests.every((r) => r.path !== '/roles' && r.path !== '/teams'),
      'Không được GET nguồn thiếu quyền',
    );
    expect(
      screen.getByRole<HTMLInputElement>('combobox', { name: 'Lọc theo vai trò' }).disabled,
    ).toBe(true);
    expectSafe(
      document.body.textContent?.includes('Thiếu quyền Quản lý vai trò') === true,
      'Phải nêu quyền còn thiếu',
    );
  });

  it('08-13a.1: áp bộ lọc đã lưu, lưu cột người dùng vẫn giữ cột roles.* và chỉ lưu locked, role', async () => {
    const { requests, listQueries } = mockApi({
      preference: {
        screen_code: 'AD-01',
        columns_json: ['users.username', 'users.roles', 'roles.code', 'roles.updated_at'],
        filters_json: { locked: false, role: 'COORD', q: 'cu', la: 'x' },
      },
    });
    renderTab(makeSession(), createTestQueryClient());
    await screen.findByTestId('user-row-101');
    expectSafe(
      listQueries().length === 1 &&
        listQueries()[0]?.['locked'] === false &&
        listQueries()[0]?.['role'] === 'COORD' &&
        listQueries()[0]?.['q'] === undefined,
      'Truy vấn đầu tiên phải dùng ngay bộ lọc đã lưu',
    );
    choose('Lọc theo trạm', 'Trạm Mẫu');
    const input = screen.getByRole('textbox', { name: 'Tìm người dùng' });
    fireEvent.change(input, { target: { value: 'abc' } });
    fireEvent.submit(input);
    await waitForSafe(() => lastOf(listQueries())?.['q'] === 'abc', 'Phải tìm theo từ khóa');

    fireEvent.click(screen.getByRole('button', { name: 'Cột hiển thị' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Tên đăng nhập' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu tùy chọn' }));
    await waitForSafe(() => requests.some((r) => r.method === 'PUT'), 'Phải gửi PUT tùy chọn');
    const body = requests.find((r) => r.method === 'PUT')?.body as {
      columns_json: string[];
      filters_json: Record<string, unknown>;
    };
    expectExactIdSet(
      body.columns_json,
      ['roles.code', 'roles.updated_at', 'users.roles'],
      'Cột đã lưu',
    );
    expectExactIdSet(Object.keys(body.filters_json), ['locked', 'role'], 'Khóa bộ lọc đã lưu');
    expectSafe(
      body.filters_json['locked'] === false && body.filters_json['role'] === 'COORD',
      'Giá trị bộ lọc đã lưu phải đúng',
    );
  });

  it('08-13a.2: đặt lại tùy chọn xóa cả bốn bộ lọc', async () => {
    const { listQueries } = mockApi({
      preference: {
        screen_code: 'AD-01',
        columns_json: null,
        filters_json: { locked: true, role: 'ENG' },
      },
    });
    renderTab(makeSession(), createTestQueryClient());
    await screen.findByTestId('user-row-101');
    choose('Lọc theo trạm', 'Trạm Mẫu');
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Tìm người dùng' });
    fireEvent.change(input, { target: { value: 'abc' } });
    fireEvent.submit(input);
    await waitForSafe(
      () =>
        ['q', 'role', 'station_id', 'locked'].every(
          (key) => lastOf(listQueries())?.[key] !== undefined,
        ),
      'Cảnh dựng phải có đủ bốn bộ lọc',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Cột hiển thị' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Đặt lại mặc định' }));
    await waitForSafe(
      () =>
        ['q', 'role', 'station_id', 'locked'].every(
          (key) => lastOf(listQueries())?.[key] === undefined,
        ),
      'Đặt lại phải xóa cả bốn bộ lọc',
    );
    expectSafe(input.value === '', 'Giá trị ô phải đúng');
  });

  it('08-13a.3: GET vai trò lỗi thì vẫn tải danh sách người, bỏ bộ lọc đã lưu', async () => {
    const { listQueries } = mockApi({
      roles: () => Promise.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'x')),
      preference: {
        screen_code: 'AD-01',
        columns_json: null,
        filters_json: { locked: true, role: 'ENG' },
      },
    });
    renderTab(makeSession(), createTestQueryClient());
    await screen.findByTestId('user-row-101');
    expectSafe(
      listQueries().length === 1 &&
        listQueries()[0]?.['locked'] === undefined &&
        listQueries()[0]?.['role'] === undefined,
      'Danh sách phải tải với bộ lọc rỗng',
    );
  });

  it('08-16.1: dòng của chính mình khóa cấp lại, gọi thẳng hàm xử lý cũng gửi 0 POST', async () => {
    const { requests } = mockApi();
    renderTab(makeSession(), createTestQueryClient());
    const own = await screen.findByTestId(`user-row-${ME_ID}`);
    const other = screen.getByTestId('user-row-101');
    const resetOf = (row: HTMLElement) =>
      within(row).getByRole<HTMLButtonElement>('button', { name: /cấp lại mật khẩu/i });
    await waitForSafe(() => !resetOf(other).disabled, 'Nút phải bấm được');
    expect(resetOf(own).disabled).toBe(true);

    const action = recordsSpy.actions.find((item) => item.key === 'reset');
    expectSafe(action !== undefined, 'Phải có thao tác cấp lại');
    act(() => action?.onClick(makeUser({ id: ME_ID })));
    expectSafe(noDialog(), 'Không được còn hộp nào mở');
    expect(requests.filter((item) => item.method === 'POST').length).toBe(0);
  });

  it('08-S5a.1: cache cũ hơn mốc ghi xong thì chưa xác nhận, mới hơn thì xác nhận, kể cả lúc mở lại', async () => {
    mockApi();
    const queryClient = createTestQueryClient();
    // Không tự tải lại, để chỉ mốc thời gian quyết định.
    queryClient.setQueryDefaults(['org', 'listUsers'], { staleTime: Infinity });
    const view = renderTab(makeSession(), queryClient);
    await screen.findByTestId('user-row-101');
    view.setTabVisible(false);
    const completedAt = await writeSomething();
    const key = orgKeys.listUsers(ME_ID, FIRST_PAGE);
    queryClient.setQueryData(key, pageOf([makeUser()]), { updatedAt: completedAt });

    view.setTabVisible(true);
    await screen.findByTestId('user-row-101');
    expect(queryClient.getQueryState(key)?.fetchStatus).toBe('idle');
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(false);
    expect(phase()).toBe('awaiting_reload');

    view.setTabVisible(false);
    queryClient.setQueryData(key, pageOf([makeUser()]), { updatedAt: completedAt + 1 });
    view.setTabVisible(true);
    await waitFor(() => expect(phase()).toBe('idle'));
  });

  it('08-S5a.2: ghi xong mà tải lại lỗi thì báo chưa tải lại được, chỉ thử lại GET', async () => {
    let failList = false;
    const { requests, listQueries } = mockApi({
      users: () => {
        if (failList) throw new ApiRequestError(500, 'INTERNAL_ERROR', 'x');
        return pageOf([makeUser()]);
      },
    });
    renderTab(makeSession(), createTestQueryClient());
    await screen.findByTestId('user-row-101');
    failList = true;
    await writeSomething();
    await screen.findByText('Đã lưu, nhưng chưa tải lại được danh sách người dùng.');
    expect(phase()).toBe('awaiting_reload');
    failList = false;
    const before = listQueries().length;
    fireEvent.click(screen.getByRole('button', { name: 'Tải lại' }));
    await waitFor(() => expect(phase()).toBe('idle'));
    expect(listQueries().length).toBe(before + 1);
    expect(requests.filter((r) => r.method === 'PUT').length).toBe(1);
  });

  it('08-S6.1: danh sách trả 403 sau khi đã có dữ liệu thì xóa đúng cache và DOM, chờ bấm thử lại', async () => {
    let next: 'ok' | 'denied' = 'ok';
    const pending = createDeferred<void>();
    const { listQueries } = mockApi({
      users: async () => {
        if (next === 'denied') {
          await pending.promise;
          throw new ApiRequestError(403, 'FORBIDDEN', 'x');
        }
        return pageOf([makeUser()]);
      },
    });
    const queryClient = createTestQueryClient();
    renderTab(makeSession(), queryClient);
    await screen.findByTestId('user-row-101');
    const key = orgKeys.listUsers(ME_ID, FIRST_PAGE);
    expectSafe(queryClient.getQueryData(key) !== undefined, 'Cảnh dựng phải có cache');

    next = 'denied';
    act(() => void queryClient.invalidateQueries({ queryKey: key }));
    pending.resolve();
    await waitForSafe(() => screen.queryByTestId('user-row-101') === null, 'Dòng cũ phải biến mất');
    expectSafe(queryClient.getQueryData(key) === undefined, 'Cache bị từ chối phải được xóa');
    const count = listQueries().length;
    await act(async () => Promise.resolve());
    expect(listQueries().length).toBe(count);

    next = 'ok';
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    await screen.findByTestId('user-row-101');
    expect(listQueries().length).toBe(count + 1);
  });

  it('08-S1a.5: GET chi tiết lỗi thì có Tải lại trong hộp và không cho lưu', async () => {
    let fail = true;
    mockApi({
      detail: () => {
        if (fail) throw new ApiRequestError(500, 'INTERNAL_ERROR', 'x');
        return makeUser();
      },
    });
    renderTab(makeSession(), createTestQueryClient());
    await screen.findByTestId('user-row-101');
    await openEdit('Người Mẫu A');
    const dialog = screen.getByRole('dialog');
    const reload = await within(dialog).findByRole('button', { name: 'Tải lại' });
    expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled).toBe(
      true,
    );
    fail = false;
    fireEvent.click(reload);
    await waitForSafe(() => nameField().value === 'Người Mẫu A', 'Ô họ tên phải đúng dữ liệu mới');
  });

  it('08-S6.2: GET chi tiết trả 404 thì đóng hộp sửa, xóa đúng cache, báo lỗi và mở lại được', async () => {
    let denied = false;
    mockApi({
      detail: () => {
        if (denied) throw new ApiRequestError(404, 'NOT_FOUND', 'x');
        return makeUser();
      },
    });
    const queryClient = createTestQueryClient();
    const key = ['org', 'getUser', ME_ID, 101];
    renderTab(makeSession(), queryClient);
    await screen.findByTestId('user-row-101');
    await openEdit('Người Mẫu A');
    await waitForSafe(() => nameField() !== null, 'Ô trong hộp phải hiện');
    denied = true;
    await act(() => queryClient.refetchQueries({ queryKey: key }));
    await waitForSafe(noDialog, 'Hộp phải đóng');
    expectSafe(
      queryClient.getQueryData(key) === undefined,
      'Cache chi tiết bị từ chối phải được xóa',
    );
    expectSafe(
      document.body.textContent?.includes(i18n.t('errors:NOT_FOUND')) === true,
      'Phải báo lỗi không tìm thấy',
    );
    denied = false;
    await openEdit('Người Mẫu A');
    await waitForSafe(() => nameField() !== null, 'Ô trong hộp phải hiện');
  });

  it('08-S4a.2: sửa chính mình đọc lại phiên đúng một lần, lỗi thì chỉ thử lại phiên', async () => {
    const { requests } = mockApi();
    const session = makeSession();
    const refreshSession = vi.fn(() => Promise.resolve(session.getValue().me));
    refreshSession.mockRejectedValueOnce(new ApiRequestError(500, 'INTERNAL_ERROR', 'x'));
    session.setLiveState({ refreshSession });
    renderTab(session, createTestQueryClient());
    await screen.findByTestId(`user-row-${ME_ID}`);
    await openEdit('Chính Tôi');
    await waitForSafe(() => nameField() !== null, 'Ô trong hộp phải hiện');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Lưu' }));
    const retry = await screen.findByRole('button', { name: 'Thử lại cập nhật phiên' });
    expect(refreshSession).toHaveBeenCalledTimes(1);
    expectSafe(noDialog(), 'Không được còn hộp nào mở');
    fireEvent.click(retry);
    await screen.findByTestId(`user-row-${ME_ID}`);
    expect(refreshSession).toHaveBeenCalledTimes(2);
    expect(requests.filter((item) => item.method === 'PUT').length).toBe(1);
  });

  it('08-3.4: vai trò có mã ALL lọc được như vai trò khác, chọn Tất cả thì bỏ tham số', async () => {
    const { listQueries } = mockApi({
      roles: () => [...ROLES, { ...ROLES[0]!, id: 3, code: 'ALL', name_vi: 'Vai mã ALL' }],
    });
    renderTab(makeSession(), createTestQueryClient());
    await screen.findByTestId('user-row-101');
    choose('Lọc theo vai trò', 'Vai mã ALL');
    await waitForSafe(() => lastOf(listQueries())?.['role'] === 'ALL', 'Phải lọc theo mã ALL');
    await screen.findByTestId('user-row-101');
    choose('Lọc theo vai trò', 'Tất cả vai trò');
    expectSafe(
      screen.getByRole<HTMLInputElement>('combobox', { name: 'Lọc theo vai trò' }).value ===
        'Tất cả vai trò',
      'Ô lọc phải về Tất cả',
    );
    await screen.findByTestId('user-row-101');
    submitSearch('mẫu');
    await waitForSafe(() => lastOf(listQueries())?.['q'] === 'mẫu', 'Phải tìm theo từ khóa');
    expectSafe(lastOf(listQueries())?.['role'] === undefined, 'Tất cả thì bỏ tham số vai trò');
  });

  it('08-13a.4: vai trò đã lưu không còn tồn tại thì bỏ khỏi truy vấn và khỏi lần lưu sau', async () => {
    const { requests, listQueries } = mockApi({
      preference: {
        screen_code: 'AD-01',
        columns_json: ['users.username', 'users.roles', 'roles.code'],
        filters_json: { locked: false, role: 'DA_XOA' },
      },
    });
    renderTab(makeSession(), createTestQueryClient());
    await screen.findByTestId('user-row-101');
    expectSafe(
      listQueries().every((query) => query['role'] === undefined && query['locked'] === false),
      'Không được gửi mã vai trò lạ',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Cột hiển thị' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu tùy chọn' }));
    await waitForSafe(() => requests.some((r) => r.method === 'PUT'), 'Phải gửi PUT tùy chọn');
    const body = requests.find((r) => r.method === 'PUT')?.body as {
      columns_json: string[];
      filters_json: Record<string, unknown>;
    };
    expectSafe(
      JSON.stringify(body.filters_json) === '{"locked":false}' &&
        body.columns_json.includes('roles.code'),
      'Chỉ lưu bộ lọc còn hợp lệ, giữ cột của thẻ Vai trò',
    );
  });

  it.each([
    ['roles', '/roles', 'Lọc theo vai trò'],
    ['stations', '/stations', 'Lọc theo trạm'],
  ] as const)(
    '08-3.5: nguồn lọc %s đang tải, lỗi rồi thử lại được, danh sách người vẫn dùng được',
    async (source, path, label) => {
      let pending = createDeferred<void>();
      let fail = true;
      const reply = async <T,>(value: T): Promise<T> => {
        await pending.promise;
        if (fail) throw new ApiRequestError(500, 'INTERNAL_ERROR', 'x');
        return value;
      };
      const { requests } = mockApi(
        source === 'roles' ? { roles: () => reply(ROLES) } : { stations: () => reply([STATION]) },
      );
      renderTab(makeSession(), createTestQueryClient());
      const select = () => screen.getByRole<HTMLInputElement>('combobox', { name: label });
      expectSafe(
        select().disabled && document.body.textContent?.includes('Đang tải danh sách...') === true,
        'Đang tải thì khóa ô lọc và nêu lý do',
      );
      await act(async () => {
        pending.resolve();
        await Promise.resolve();
      });
      const error = await screen.findByTestId(`filter-error-${source}`);
      const row = await screen.findByTestId('user-row-101');
      expectSafe(select().disabled, 'Nguồn lỗi thì ô lọc phải khóa');
      await waitForSafe(
        () => !within(row).getByRole<HTMLButtonElement>('button', { name: /^Sửa/ }).disabled,
        'Danh sách người vẫn phải dùng được',
      );
      pending = createDeferred<void>();
      pending.resolve();
      fail = false;
      const count = requests.filter((r) => r.path === path).length;
      fireEvent.click(within(error).getByRole('button', { name: 'Thử lại' }));
      await waitForSafe(() => !select().disabled, 'Thử lại xong ô lọc phải dùng được');
      expect(requests.filter((r) => r.path === path).length).toBe(count + 1);
      expectSafe(
        screen.queryByTestId(`filter-error-${source}`) === null,
        'Thử lại xong phải hết báo lỗi',
      );
    },
  );

  it.each([
    ['roles', ['roles', 'listRoles', ME_ID], 'KTV mẫu'],
    ['stations', ['org', 'listStations', ME_ID], 'Trạm Mẫu'],
  ] as const)(
    '08-S6.5: nguồn %s bị từ chối thì bảng và bộ lọc hết nhãn cũ, cache rỗng',
    async (source, key, label) => {
      let denied = false;
      const deny = () => {
        if (denied) throw new ApiRequestError(403, 'FORBIDDEN', 'x');
      };
      mockApi({
        roles: () => {
          if (source === 'roles') deny();
          return ROLES;
        },
        stations: () => {
          if (source === 'stations') deny();
          return [STATION];
        },
      });
      const queryClient = createTestQueryClient();
      renderTab(makeSession(), queryClient);
      const row = await screen.findByTestId('user-row-101');
      await waitForSafe(
        () => row.textContent?.includes(label) === true,
        'Cảnh dựng phải hiện nhãn của nguồn',
      );
      denied = true;
      await act(() => queryClient.refetchQueries({ queryKey: [...key], exact: true }));
      await waitForSafe(
        () => document.body.textContent?.includes(label) === false,
        'Nhãn của nguồn bị từ chối phải biến mất',
      );
      expectSafe(queryClient.getQueryData([...key]) === undefined, 'Cache đúng khóa phải rỗng');
      screen.getByTestId(`filter-error-${source}`);
    },
  );

  it('08-S5a.3: GET xong nhưng trùng mốc ghi thì có Tải lại, tải xong mới xác nhận', async () => {
    const { requests } = mockApi();
    const queryClient = createTestQueryClient();
    queryClient.setQueryDefaults(['org', 'listUsers'], { staleTime: Infinity });
    const view = renderTab(makeSession(), queryClient);
    await screen.findByTestId('user-row-101');
    view.setTabVisible(false);
    const completedAt = await writeSomething();
    const key = orgKeys.listUsers(ME_ID, FIRST_PAGE);
    queryClient.setQueryData(key, pageOf([makeUser()]), { updatedAt: completedAt });
    view.setTabVisible(true);
    const reload = await screen.findByRole('button', { name: 'Tải lại' });
    expect(phase()).toBe('awaiting_reload');
    vi.spyOn(Date, 'now').mockReturnValue(completedAt + 1);
    fireEvent.click(reload);
    await waitFor(() => expect(phase()).toBe('idle'));
    expect(requests.filter((r) => r.method === 'PUT').length).toBe(1);
  });
});
