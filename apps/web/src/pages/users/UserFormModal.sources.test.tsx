import { ApiRequestError } from '@vpm/api-client';
import type { Permission } from '@vpm/shared';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import {
  adminSession,
  bodyHas,
  CUSTOMERS,
  dialog,
  field,
  ME_ID,
  mockApi,
  NOT_HANDLED,
  openEditReady,
  pageShows,
  RAW_CANARY,
  renderTab,
  saveButton,
  setupUserForm,
  SIGNER,
  type,
  USER_A,
} from '../../../test/helpers/users-form';

function comboboxLocked(name: string): boolean {
  return within(dialog()).getByRole<HTMLInputElement>('combobox', { name }).disabled;
}

/** Nhóm rỗng không có mục để bấm, nên kiểm cả trạng thái khóa của nhóm. */
function groupLocked(name: string): boolean {
  const group = within(dialog()).getByRole('group', { name });
  const items = within(group).queryAllByRole<HTMLInputElement>('checkbox');
  return group.getAttribute('aria-disabled') === 'true' && items.every((item) => item.disabled);
}

describe('AD-01 UserFormModal: nguồn chọn', () => {
  setupUserForm();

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
        expectSafe(
          screen.queryByRole('button', { name: 'Tạo người dùng' }) === null,
          'Không được có nút này',
        );
      }
      await openEditReady(target);
      expectSafe(
        dialog().textContent?.includes(`Thiếu quyền ${permissionLabel}`) === true,
        'Hộp phải nêu quyền còn thiếu',
      );
      const locks: Record<string, () => boolean> = {
        'role.manage': () => groupLocked('Vai trò'),
        'team.view': () => comboboxLocked('Nhóm KTV'),
        'customer.view': () => comboboxLocked('Khách hàng') && groupLocked('Chi nhánh'),
      };
      expectSafe(locks[missing]!(), 'Ô thiếu quyền nguồn phải bị khóa');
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
    await waitForSafe(
      () =>
        within(dialog()).getByRole<HTMLInputElement>('combobox', { name: 'Nhóm KTV' }).value ===
        'Nhóm Mẫu – Trạm 10',
      'Ô chọn phải hiện đúng tên',
    );
    expect(requests.filter((item) => item.path === '/teams').length).toBe(before + 1);
    expectSafe(field('Họ và tên').value === 'Tên Nháp', 'Giá trị ô phải đúng');
  });

  const SIGNER_OUTSIDE = (method: string, path: string) =>
    method === 'GET' && path === '/customers' ? { items: [CUSTOMERS[1]], total: 1 } : NOT_HANDLED;

  it('08-10.3: GET khách hàng đang gán lỗi thì báo lỗi, thử lại đúng GET đó, vẫn lưu được trường khác', async () => {
    let fail = true;
    const { requests, writes } = mockApi(undefined, (method, path) => {
      if (method === 'GET' && path === '/customers/1' && fail) {
        throw new ApiRequestError(500, 'INTERNAL_ERROR', RAW_CANARY);
      }
      return SIGNER_OUTSIDE(method, path);
    });
    renderTab();
    await screen.findByTestId('user-row-103');
    await openEditReady(SIGNER);
    const retry = await within(dialog()).findByTestId('source-error-customer');
    type('Họ và tên', 'Tên Đã Sửa');
    const countOf = (path: string) => requests.filter((item) => item.path === path).length;
    const before = [countOf('/customers'), countOf('/customers/1')];
    fail = false;
    fireEvent.click(within(retry).getByRole('button', { name: 'Thử lại' }));
    await waitForSafe(() => pageShows('Khách 1'), 'Thử lại xong phải hiện tên khách hàng');
    expectSafe(
      countOf('/customers') === before[0] && countOf('/customers/1') === before[1]! + 1,
      'Chỉ được thử lại đúng GET chi tiết khách hàng',
    );
    fireEvent.click(saveButton());
    await waitFor(() => expect(writes().length).toBe(1));
    const { body } = writes()[0]!;
    expectSafe(
      body['full_name'] === 'Tên Đã Sửa' &&
        body['customer_id'] === 1 &&
        body['branch_ids'] === undefined,
      'Phải giữ khách hàng và chi nhánh',
    );
  });

  const DENIED = [
    ['roles', '/roles', ['roles', 'listRoles', ME_ID], 'Vai Trưởng Nhóm', USER_A, 403],
    ['stations', '/stations', ['org', 'listStations', ME_ID], 'Trạm 10', USER_A, 403],
    ['teams', '/teams', ['teams', 'listTeams', ME_ID, null], 'Nhóm Mẫu', USER_A, 403],
    [
      'customers',
      '/customers',
      ['customers', 'listCustomers', ME_ID, { page: 1, page_size: 50 }],
      'Khách 1',
      SIGNER,
      403,
    ],
    ['customer', '/customers/1', ['customers', 'getCustomer', ME_ID, 1], 'Khách 1', SIGNER, 404],
    [
      'branches',
      '/customers/1/branches',
      ['customers', 'listBranches', ME_ID, 1],
      'Chi nhánh 11',
      SIGNER,
      404,
    ],
  ] as const;
  it.each(DENIED)(
    '08-S6.3: nguồn %s bị từ chối sau khi có dữ liệu thì xóa cache và nhãn, giữ id, lưu được, thử lại được',
    async (source, path, key, label, target, status) => {
      let denied = false;
      const { requests, writes } = mockApi(undefined, (method, requested) => {
        if (method === 'GET' && requested === path && denied) {
          throw new ApiRequestError(status, status === 403 ? 'FORBIDDEN' : 'NOT_FOUND', RAW_CANARY);
        }
        return source === 'customer' ? SIGNER_OUTSIDE(method, requested) : NOT_HANDLED;
      });
      const { queryClient } = renderTab();
      await screen.findByTestId('user-row-101');
      await openEditReady(target);
      await waitForSafe(() => pageShows(label), 'Cảnh dựng phải hiện nhãn của nguồn');
      denied = true;
      await act(() => queryClient.refetchQueries({ queryKey: [...key], exact: true }));
      await waitForSafe(() => !pageShows(label), 'Nhãn của nguồn bị từ chối phải biến mất');
      expectSafe(queryClient.getQueryData([...key]) === undefined, 'Cache đúng khóa phải rỗng');
      const count = requests.filter((item) => item.path === path).length;
      await act(async () => Promise.resolve());
      expect(requests.filter((item) => item.path === path).length).toBe(count);

      type('Họ và tên', 'Tên Đã Sửa');
      denied = false;
      const error = within(dialog()).getByTestId(`source-error-${source}`);
      fireEvent.click(within(error).getByRole('button', { name: 'Thử lại' }));
      await waitForSafe(() => pageShows(label), 'Thử lại xong phải hiện lại nhãn');
      denied = true;
      await act(() => queryClient.refetchQueries({ queryKey: [...key], exact: true }));
      await waitForSafe(() => !pageShows(label), 'Bị từ chối lần nữa cũng phải mất nhãn');
      fireEvent.click(saveButton());
      await waitFor(() => expect(writes().length).toBe(1));
      const { body } = writes()[0]!;
      expectSafe(
        bodyHas(body, 'role_codes', target.roles) &&
          bodyHas(body, 'station_ids', target.station_ids) &&
          body['customer_id'] === target.customer_id &&
          body['team_id'] === undefined &&
          body['branch_ids'] === undefined,
        'Id đang gán phải được giữ khi lưu',
      );
    },
  );
});
