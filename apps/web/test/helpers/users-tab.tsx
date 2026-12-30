import { MantineProvider } from '@mantine/core';
import type { QueryClient } from '@tanstack/react-query';
import type { RequestOptions } from '@vpm/api-client';
import type {
  Page,
  Permission,
  RoleDto,
  StationDto,
  UpdateUserInput,
  UserDto,
  UserPreferenceDto,
} from '@vpm/shared';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, beforeEach, vi } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { http } from '../../src/api/http';
import i18n from '../../src/i18n';
import { UsersTab } from '../../src/pages/users/UsersTab';
import { clearScopedWriteState } from '../../src/queries/scoped-write';
import { useUserMutations, type UserMutationsHandle } from '../../src/queries/users';
import { vpmTheme } from '../../src/theme/theme';
import { mockMediaWidth, type MockMediaController } from './media';
import { waitForSafe } from './safe-dom';
import { createFakeSession, makeMe, type FakeSessionController } from './session';

export const ME_ID = 5;
export const FIRST_PAGE = { page: 1, page_size: 50 };

export function makeUser(overrides: Partial<UserDto> = {}): UserDto {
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
    version: 1,
    created_at: '2026-12-20T08:00:00Z',
    updated_at: '2026-12-20T08:00:00Z',
    ...overrides,
  };
}

export const ROLE_BASE = { created_at: '2026-12-20T08:00:00Z', updated_at: '2026-12-20T08:00:00Z' };
export const ROLES: RoleDto[] = [
  {
    ...ROLE_BASE,
    id: 1,
    code: 'ENG',
    name_vi: 'KTV mẫu',
    name_en: 'Engineer',
    permissions: [],
    version: 1,
  },
  {
    ...ROLE_BASE,
    id: 2,
    code: 'COORD',
    name_vi: 'ĐP mẫu',
    name_en: 'Coord',
    permissions: [],
    version: 1,
  },
];
export const STATION: StationDto = {
  ...ROLE_BASE,
  id: 10,
  parent_id: null,
  name: 'Trạm Mẫu',
  type: 'BRANCH',
  province: 'Hà Nội',
  city: 'Cầu Giấy',
  active: true,
  version: 1,
};

export interface ApiState {
  users: (query: Record<string, unknown>) => Page<UserDto> | Promise<Page<UserDto>>;
  roles: () => RoleDto[] | Promise<RoleDto[]>;
  stations: () => StationDto[] | Promise<StationDto[]>;
  detail: (id: number) => UserDto;
  preference: UserPreferenceDto;
}

export interface CapturedRequest {
  method: string;
  path: string;
  query: Record<string, unknown>;
  body: unknown;
}

export function pageOf(items: UserDto[], total = items.length): Page<UserDto> {
  return { items, total };
}

export function mockApi(overrides: Partial<ApiState> = {}) {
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

export function makeSession(
  permissions: Permission[] = ['user.manage', 'role.manage', 'team.view', 'customer.view'],
): FakeSessionController {
  return createFakeSession({ me: makeMe({ id: ME_ID, roles: ['QL_MAU'], permissions }) });
}

export const probe: { mutations: UserMutationsHandle | null } = { mutations: null };
export function MutationProbe() {
  const handle = useUserMutations();
  useLayoutEffect(() => {
    probe.mutations = handle;
  });
  return <output data-testid="phase">{handle.syncState.phase}</output>;
}

export function renderTab(session: FakeSessionController, queryClient: QueryClient) {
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

export function phase(): string {
  return screen.getByTestId('phase').textContent ?? '';
}

export async function writeSomething(): Promise<number> {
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
    base_version: 1,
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

export function choose(label: string, option: string): void {
  const combobox = screen.getByRole('combobox', { name: label });
  fireEvent.click(combobox);
  const listbox = document.getElementById(combobox.getAttribute('aria-controls') ?? '');
  const target = Array.from(listbox?.querySelectorAll<HTMLElement>('[role="option"]') ?? []).find(
    (item) => item.textContent?.trim() === option,
  );
  expectSafe(target !== undefined, 'Danh sách phải có lựa chọn cần chọn');
  fireEvent.click(target!);
}

export function submitSearch(value: string): void {
  const input = screen.getByRole('textbox', { name: 'Tìm người dùng' });
  fireEvent.change(input, { target: { value } });
  fireEvent.submit(input);
}

export async function openEdit(name: string): Promise<void> {
  const button = () =>
    screen.getByRole<HTMLButtonElement>('button', { name: `Sửa người dùng ${name}` });
  await waitForSafe(() => !button().disabled, 'Nút phải bấm được');
  fireEvent.click(button());
}

export const nameField = () =>
  within(screen.getByRole('dialog')).getByRole<HTMLInputElement>('textbox', { name: 'Họ và tên' });

export const noDialog = () => screen.queryByRole('dialog') === null;

export function lastOf<T>(items: readonly T[]): T | undefined {
  return items[items.length - 1];
}

export function setupUsersTab(): void {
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
}
