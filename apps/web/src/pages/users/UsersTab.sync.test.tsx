import { ApiRequestError } from '@vpm/api-client';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import { createDeferred } from '../../../test/helpers/deferred';
import { createTestQueryClient } from '../../../test/helpers/query';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import {
  choose,
  FIRST_PAGE,
  lastOf,
  makeSession,
  makeUser,
  ME_ID,
  mockApi,
  nameField,
  noDialog,
  openEdit,
  pageOf,
  phase,
  renderTab,
  ROLES,
  setupUsersTab,
  STATION,
  writeSomething,
} from '../../../test/helpers/users-tab';
import i18n from '../../i18n';
import { orgKeys } from '../../queries/org';

describe('AD-01 UsersTab: nguồn, từ chối và đồng bộ', () => {
  setupUsersTab();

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

  const FILTER_SOURCES = [
    ['roles', ['roles', 'listRoles', ME_ID], 'Lọc theo vai trò', 'KTV mẫu', 'role', 'ENG'],
    ['stations', ['org', 'listStations', ME_ID], 'Lọc theo trạm', 'Trạm Mẫu', 'station_id', 10],
  ] as const;
  it.each(FILTER_SOURCES.flatMap((row) => [[...row, 403] as const, [...row, 404] as const]))(
    '08-S6.6: đang lọc theo %s mà nguồn bị từ chối thì ô lọc hết nhãn cũ, giữ giá trị lọc, thử lại hiện đúng nhãn',
    async (source, key, filterLabel, label, param, value, status) => {
      let denied = false;
      const guard = <T,>(name: string, data: T): T => {
        if (denied && name === source) {
          throw new ApiRequestError(status, status === 403 ? 'FORBIDDEN' : 'NOT_FOUND', 'x');
        }
        return data;
      };
      const { listQueries } = mockApi({
        roles: () => guard('roles', ROLES),
        stations: () => guard('stations', [STATION]),
      });
      const queryClient = createTestQueryClient();
      renderTab(makeSession(), queryClient);
      await screen.findByTestId('user-row-101');
      const select = () => screen.getByRole<HTMLInputElement>('combobox', { name: filterLabel });
      const everywhere = () =>
        [
          document.body.textContent ?? '',
          ...Array.from(document.querySelectorAll('input'), (input) => input.value),
        ].join('|');
      await waitForSafe(() => !select().disabled, 'Ô lọc phải dùng được');
      choose(filterLabel, label);
      expectSafe(select().value === label, 'Ô lọc phải hiện nhãn đã chọn');
      await waitForSafe(() => lastOf(listQueries())?.[param] === value, 'Phải lọc theo giá trị');
      await screen.findByTestId('user-row-101');
      const queries = listQueries().length;

      denied = true;
      await act(() => queryClient.refetchQueries({ queryKey: [...key], exact: true }));
      await waitForSafe(() => !everywhere().includes(label), 'Nhãn cũ phải mất cả trong ô lọc');
      expectSafe(select().value !== '' && select().disabled, 'Ô lọc phải khóa, có nhãn trung tính');
      expectSafe(queryClient.getQueryData([...key]) === undefined, 'Cache đúng khóa phải rỗng');
      expectSafe(
        listQueries().length === queries && lastOf(listQueries())?.[param] === value,
        'Giá trị lọc và truy vấn phải giữ nguyên',
      );

      denied = false;
      const error = screen.getByTestId(`filter-error-${source}`);
      fireEvent.click(within(error).getByRole('button', { name: 'Thử lại' }));
      await waitForSafe(
        () => select().value === label && !select().disabled,
        'Thử lại xong phải hiện đúng nhãn',
      );
      expectSafe(listQueries().length === queries, 'Thử lại nguồn không được đổi truy vấn');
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
