import { MantineProvider } from '@mantine/core';
import type { QueryClient } from '@tanstack/react-query';
import { ApiRequestError, type RequestOptions } from '@vpm/api-client';
import type { RoleDto, StationDto, UserDto } from '@vpm/shared';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, useNavigate, type NavigateFunction } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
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
import i18n from '../../i18n';
import { clearScopedWriteState } from '../../queries/scoped-write';
import * as userQueries from '../../queries/users';
import { vpmTheme } from '../../theme/theme';
import type { ResetPasswordModalProps } from './ResetPasswordModal';
import { UsersTab } from './UsersTab';

const ME_ID = 5;
const TIMES = { created_at: '2026-12-20T08:00:00Z', updated_at: '2026-12-20T08:00:00Z' };
// Giá trị tự dựng, chỉ so trong bộ nhớ.
const TEMP_VALUE = 'tam-thoi-8a-kiem-thu';
const RAW_CANARY = 'CANARY_TEMP_RAW';

const USER: UserDto = {
  ...TIMES,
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
};
const ROLE: RoleDto = {
  ...TIMES,
  id: 2,
  code: 'ENG',
  name_vi: 'Vai KTV',
  name_en: 'Engineer role',
  permissions: [],
  version: 1,
};
const STATION: StationDto = {
  ...TIMES,
  id: 10,
  parent_id: null,
  name: 'Trạm 10',
  type: 'BRANCH',
  province: 'Hà Nội',
  city: 'Cầu Giấy',
  active: true,
  version: 1,
};

interface Captured {
  method: string;
  path: string;
  body: unknown;
}

function mockApi(opts: { onPost?: (path: string) => unknown; onList?: () => unknown } = {}): {
  posts: () => Captured[];
  requests: Captured[];
} {
  const requests: Captured[] = [];
  const reply = (method: string, path: string): unknown => {
    if (method === 'POST') {
      if (opts.onPost) return opts.onPost(path);
      return path === '/users'
        ? { user: { ...USER, id: 900, username: 'moi.a' }, temp_password: TEMP_VALUE }
        : { temp_password: TEMP_VALUE };
    }
    if (path === '/users') return opts.onList ? opts.onList() : { items: [USER], total: 1 };
    if (path === '/roles') return [ROLE];
    if (path === '/stations') return [STATION];
    if (path === '/teams') return [];
    if (path === '/me/preferences') {
      return { screen_code: 'AD-01', columns_json: null, filters_json: null };
    }
    throw new Error('Yêu cầu ngoài dự kiến');
  };
  vi.spyOn(http, 'request').mockImplementation(
    (method: string, path: string, options?: RequestOptions) => {
      requests.push({ method, path, body: options?.body });
      return Promise.resolve().then(() => reply(method, path));
    },
  );
  return { posts: () => requests.filter((item) => item.method === 'POST'), requests };
}

const probe: { navigate: NavigateFunction | null; onConfirm: (() => void) | null } = {
  navigate: null,
  onConfirm: null,
};

vi.mock('./ResetPasswordModal', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./ResetPasswordModal')>();
  return {
    ...actual,
    ResetPasswordModal: function Wrapped(props: ResetPasswordModalProps) {
      probe.onConfirm = props.onConfirm;
      return <actual.ResetPasswordModal {...props} />;
    },
  };
});

function NavigateProbe() {
  const navigate = useNavigate();
  useLayoutEffect(() => {
    probe.navigate = navigate;
  });
  return null;
}

async function go(delta: number): Promise<void> {
  await act(async () => {
    await probe.navigate?.(delta);
  });
}

function renderTab(queryClient: QueryClient = createTestQueryClient()) {
  const session: FakeSessionController = createFakeSession({
    me: makeMe({
      id: ME_ID,
      roles: ['ADMIN'],
      permissions: ['user.manage', 'role.manage', 'team.view', 'customer.view'],
    }),
  });
  const Wrapper = session.createWrapper(queryClient);
  // Hai mục lịch sử cùng route, khác phần tìm kiếm.
  const tree = (showTab: boolean) => (
    <MemoryRouter initialEntries={['/nguoi-dung?tu=1', '/nguoi-dung']} initialIndex={1}>
      <NavigateProbe />
      <I18nextProvider i18n={i18n}>
        <MantineProvider env="test" theme={vpmTheme}>
          <Wrapper>{showTab ? <UsersTab /> : null}</Wrapper>
        </MantineProvider>
      </I18nextProvider>
    </MemoryRouter>
  );
  const view = render(tree(true));
  const setTabVisible = (visible: boolean) => view.rerender(tree(visible));
  return { ...view, session, queryClient, setTabVisible };
}

function secretShown(): boolean {
  return screen.queryByTestId('temp-password')?.textContent === TEMP_VALUE;
}

function pageHasSecret(): boolean {
  return document.documentElement.outerHTML.includes(TEMP_VALUE);
}

function storesHaveSecret(queryClient: QueryClient): boolean {
  const cached = [
    ...queryClient
      .getQueryCache()
      .getAll()
      .map((query) => [query.queryKey, query.state]),
    ...queryClient
      .getMutationCache()
      .getAll()
      .map((mutation) => [mutation.options.mutationKey, mutation.state]),
  ];
  return [
    JSON.stringify(cached),
    JSON.stringify({ ...localStorage }),
    JSON.stringify({ ...sessionStorage }),
    window.location.href,
    JSON.stringify(window.history.state),
  ].some((text) => text.includes(TEMP_VALUE));
}

const noDialog = () => screen.queryByRole('dialog') === null;
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });

async function openReset(): Promise<void> {
  const name = 'Cấp lại mật khẩu cho Người Mẫu A';
  await screen.findByTestId('user-row-101', {}, { timeout: 4000 });
  await waitForSafe(() => !button(name).disabled, 'Nút phải bấm được');
  fireEvent.click(button(name));
  await screen.findByRole('dialog');
}

async function submitCreate(): Promise<void> {
  await screen.findByTestId('user-row-101');
  await waitForSafe(() => !button('Tạo người dùng').disabled, 'Nút phải bấm được');
  fireEvent.click(button('Tạo người dùng'));
  const dialog = await screen.findByRole('dialog');
  fireEvent.change(within(dialog).getByRole('textbox', { name: 'Tên đăng nhập' }), {
    target: { value: 'moi.a' },
  });
  fireEvent.change(within(dialog).getByRole('textbox', { name: 'Họ và tên' }), {
    target: { value: 'Người Mới' },
  });
  fireEvent.click(await within(dialog).findByRole('checkbox', { name: 'Vai KTV' }));
  fireEvent.click(await within(dialog).findByRole('checkbox', { name: 'Trạm 10' }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));
}

describe('AD-01 mật khẩu tạm', () => {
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

  it('08-14.1: mở rồi hủy hộp xác nhận gửi 0 POST, xác nhận gửi đúng một POST {} tới đúng id', async () => {
    const { posts } = mockApi();
    renderTab();
    await openReset();
    expectSafe(
      screen.getByRole('dialog').textContent?.includes('ktv.a') === true,
      'Hộp xác nhận phải nêu người được cấp lại',
    );
    await act(async () => Promise.resolve());
    expect(posts().length).toBe(0);
    fireEvent.click(button('Hủy'));
    await waitForSafe(noDialog, 'Hộp phải đóng');
    expect(posts().length).toBe(0);

    await openReset();
    fireEvent.click(button('Xác nhận cấp lại'));
    await waitForSafe(() => secretShown(), 'Hộp kết quả phải hiện mật khẩu tạm');
    expect(posts().length).toBe(1);
    expect(posts()[0]?.path).toBe('/users/101/reset-password');
    expectSafe(JSON.stringify(posts()[0]?.body) === '{}', 'Thân cấp lại phải rỗng');
    expectSafe(
      screen.getByRole('dialog').textContent?.includes('ktv.a') === true,
      'Hộp kết quả phải nêu tên đăng nhập',
    );
  });

  it('08-14.2: hộp xác nhận giữ mở và khóa trong lúc gửi, lỗi thì hiện trong hộp và gửi lại được', async () => {
    let pending = createDeferred<unknown>();
    const { posts } = mockApi({ onPost: () => pending.promise });
    renderTab();
    await openReset();
    fireEvent.click(button('Xác nhận cấp lại'));
    await waitFor(() => expect(posts().length).toBe(1));
    expect(button('Hủy').disabled).toBe(true);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expectSafe(!noDialog(), 'Hộp phải còn mở');
    await act(async () => {
      pending.reject(
        new ApiRequestError(429, 'RATE_LIMITED', RAW_CANARY, { reason: 'LOCK_TIMEOUT' }),
      );
      await Promise.resolve();
    });
    await screen.findByText(i18n.t('errors:LOCK_TIMEOUT'));
    expectSafe(!document.body.textContent?.includes(RAW_CANARY), 'Không hiện thông báo thô');
    pending = createDeferred<unknown>();
    fireEvent.click(button('Xác nhận cấp lại'));
    pending.resolve({ temp_password: TEMP_VALUE });
    await waitForSafe(() => secretShown(), 'Gửi lại thành công phải hiện mật khẩu tạm');
    expect(posts().length).toBe(2);
  });

  it('08-15.3: tạo xong mật khẩu chỉ có trong hộp kết quả, không đóng bằng Esc, đóng là mất', async () => {
    mockApi();
    const { queryClient } = renderTab();
    await submitCreate();
    await waitForSafe(() => secretShown(), 'Hộp kết quả phải hiện mật khẩu tạm');
    expect(screen.getAllByRole('dialog').length).toBe(1);
    expectSafe(!storesHaveSecret(queryClient), 'Cache, URL, storage không được có mật khẩu tạm');
    expect(within(screen.getByRole('dialog')).getAllByRole('button').length).toBe(1);

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expectSafe(secretShown(), 'Esc không được đóng hộp kết quả');
    fireEvent.click(button('Đã ghi lại, đóng'));
    expectSafe(!pageHasSecret(), 'Đóng hộp thì mật khẩu tạm phải biến khỏi DOM');
    expectSafe(!storesHaveSecret(queryClient), 'Đóng hộp xong vẫn không được có ở nơi lưu nào');
  });

  it.each([
    ['cùng người', ME_ID],
    ['người khác', ME_ID + 1],
  ])(
    '08-15.4: đổi phạm vi (%s) khi hộp kết quả đang mở thì mật khẩu biến mất, không hiện lại',
    async (_label, nextId) => {
      mockApi();
      const { session, queryClient } = renderTab();
      await openReset();
      fireEvent.click(button('Xác nhận cấp lại'));
      await waitForSafe(secretShown, 'Hộp kết quả phải hiện mật khẩu tạm');
      const me = session.getValue().me!;
      act(() => {
        session.bumpScopeGeneration();
        session.update({ me: { ...me, id: nextId } });
      });
      expectSafe(!pageHasSecret(), 'Đổi phạm vi phải bỏ mật khẩu tạm');
      act(() => {
        session.setScopeGeneration(0);
        session.update({ me });
      });
      expectSafe(!pageHasSecret(), 'Quay về phạm vi cũ cũng không được hiện lại');
      expectSafe(!storesHaveSecret(queryClient), 'Không nơi lưu nào được có mật khẩu tạm');
    },
  );

  it.each(['create', 'reset'] as const)(
    '08-15.6: Back về mục lịch sử cùng route khi hộp kết quả của %s đang mở thì mất mật khẩu',
    async (kind) => {
      mockApi();
      const { queryClient } = renderTab();
      if (kind === 'create') {
        await submitCreate();
      } else {
        await openReset();
        fireEvent.click(button('Xác nhận cấp lại'));
      }
      await waitForSafe(secretShown, 'Hộp kết quả phải hiện mật khẩu tạm');
      await go(-1);
      expectSafe(!pageHasSecret(), 'Back phải bỏ mật khẩu tạm');
      await go(1);
      expectSafe(!pageHasSecret(), 'Tiến lại cũng không được hiện lại');
      expectSafe(!storesHaveSecret(queryClient), 'Không nơi lưu nào được có mật khẩu tạm');
    },
  );

  it('08-15.7: rời màn khi hộp kết quả đang mở rồi quay lại thì không còn mật khẩu', async () => {
    mockApi();
    const { queryClient, setTabVisible } = renderTab();
    await openReset();
    fireEvent.click(button('Xác nhận cấp lại'));
    await waitForSafe(secretShown, 'Hộp kết quả phải hiện mật khẩu tạm');
    setTabVisible(false);
    expectSafe(!pageHasSecret(), 'Rời màn phải bỏ mật khẩu tạm');
    setTabVisible(true);
    await screen.findByTestId('user-row-101');
    expectSafe(
      !pageHasSecret() && !storesHaveSecret(queryClient),
      'Quay lại không được hiện mật khẩu tạm',
    );
  });

  it('08-S3a.4: giữ callback xác nhận cấp lại, gỡ thẻ rồi gọi thì hook ghi không được gọi', async () => {
    const { posts } = mockApi();
    const resetPassword = vi.fn(() => new Promise<never>(() => {}));
    const real = userQueries.useUserMutations;
    vi.spyOn(userQueries, 'useUserMutations').mockImplementation(() => ({
      ...real(),
      resetPassword,
    }));
    const { setTabVisible } = renderTab();
    await openReset();
    const onConfirm = probe.onConfirm!;
    setTabVisible(false);
    onConfirm();
    await act(async () => Promise.resolve());
    expect(resetPassword).toHaveBeenCalledTimes(0);
    expect(posts().length).toBe(0);
  });

  it('08-15.5: danh sách sau ghi trả 403 không đóng hộp kết quả và không gửi lại lệnh ghi', async () => {
    let denied = false;
    const { posts } = mockApi({
      onPost: () => {
        denied = true;
        return { temp_password: TEMP_VALUE };
      },
      onList: () => {
        if (denied) throw new ApiRequestError(403, 'FORBIDDEN', RAW_CANARY);
        return { items: [USER], total: 1 };
      },
    });
    renderTab();
    await openReset();
    fireEvent.click(button('Xác nhận cấp lại'));
    await waitForSafe(() => screen.queryByTestId('user-row-101') === null, 'Dòng cũ phải biến mất');
    expectSafe(secretShown(), 'Hộp kết quả phải còn mở');
    expect(posts().length).toBe(1);
  });

  it.each(['ok', 'error'] as const)(
    '08-S4a.1: rút quyền cùng người khi lệnh tạo đang chờ, kết quả %s bị bỏ cùng hộp cũ',
    async (outcome) => {
      const pending = createDeferred<unknown>();
      const { posts } = mockApi({ onPost: () => pending.promise });
      const { session } = renderTab();
      await submitCreate();
      await waitFor(() => expect(posts().length).toBe(1));
      act(() => {
        session.bumpScopeGeneration();
        session.update({
          me: makeMe({
            id: ME_ID,
            roles: ['QL_MAU'],
            permissions: ['user.manage'],
            stations: { all: false, ids: [10] },
          }),
        });
      });
      await act(async () => {
        if (outcome === 'ok') {
          pending.resolve({ user: USER, temp_password: TEMP_VALUE });
        } else {
          pending.reject(new ApiRequestError(422, 'LAST_ADMIN', RAW_CANARY));
        }
        await Promise.resolve();
      });
      await waitForSafe(noDialog, 'Hộp phải đóng');
      expectSafe(!pageHasSecret(), 'Không được hiện mật khẩu của phạm vi cũ');
      expectSafe(
        !document.body.textContent?.includes(i18n.t('errors:LAST_ADMIN')),
        'Không được hiện lỗi của phạm vi cũ',
      );
    },
  );

  it.each(['create', 'reset'] as const)(
    '08-S3a.2: rời màn trước khi có kết quả %s thì không hiện mật khẩu, vẫn làm mới đủ khóa',
    async (kind) => {
      const pending = createDeferred<unknown>();
      const { posts } = mockApi({ onPost: () => pending.promise });
      const { queryClient, unmount } = renderTab();
      if (kind === 'create') {
        await submitCreate();
      } else {
        await openReset();
        fireEvent.click(button('Xác nhận cấp lại'));
      }
      await waitFor(() => expect(posts().length).toBe(1));
      unmount();
      const keys = [
        ['org', 'listUsers', 'x'],
        ['org', 'getUser', 'x'],
        ['org', 'listCandidates', 'x'],
        ['teams', 'x'],
        ['roles', 'x'],
        ['audit', 'x'],
      ];
      for (const key of keys) queryClient.setQueryData(key, 1);
      await act(async () => {
        pending.resolve({ user: USER, temp_password: TEMP_VALUE });
        await Promise.resolve();
      });
      await waitForSafe(
        () => keys.every((key) => queryClient.getQueryState(key)?.isInvalidated === true),
        'Rời màn vẫn phải làm mới đủ khóa',
      );
      expectSafe(!pageHasSecret(), 'Rời màn thì không được hiện mật khẩu tạm');
      expectSafe(!storesHaveSecret(queryClient), 'Rời màn thì không được lưu mật khẩu tạm');
    },
  );
});
