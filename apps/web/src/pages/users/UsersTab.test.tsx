import { ApiRequestError } from '@vpm/api-client';
import type { UserDto } from '@vpm/shared';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import { createTestQueryClient } from '../../../test/helpers/query';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import {
  ROLES,
  ME_ID,
  makeUser,
  pageOf,
  mockApi,
  makeSession,
  renderTab,
  choose,
  submitSearch,
  noDialog,
  lastOf,
  setupUsersTab,
} from '../../../test/helpers/users-tab';
import type {
  ResponsiveRecordAction,
  ResponsiveRecordsProps,
} from '../../components/admin/ResponsiveRecords';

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

describe('AD-01 UsersTab', () => {
  setupUsersTab();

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
});
