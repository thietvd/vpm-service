import { ApiRequestError } from '@vpm/api-client';
import type { Permission } from '@vpm/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import {
  adminSession,
  bodyHas,
  dialog,
  field,
  mockApi,
  NOT_HANDLED,
  openEditReady,
  RAW_CANARY,
  renderTab,
  saveButton,
  setupUserForm,
  SIGNER,
  type,
  USER_A,
} from '../../../test/helpers/users-form';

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
});
