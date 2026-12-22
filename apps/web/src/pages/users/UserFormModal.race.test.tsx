import { ApiRequestError } from '@vpm/api-client';
import type { BranchDto, UserDto } from '@vpm/shared';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import { createDeferred } from '../../../test/helpers/deferred';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import { createTestQueryClient } from '../../../test/helpers/query';
import {
  adminSession,
  BRANCHES,
  check,
  chooseCustomer,
  dialog,
  field,
  fillInternal,
  ME_ID,
  makeUser,
  mockApi,
  noDialog,
  NOT_HANDLED,
  openCreate,
  openEdit,
  openEditReady,
  RAW_CANARY,
  renderTab,
  saveButton,
  setupUserForm,
  type,
  USER_A,
  USER_B,
} from '../../../test/helpers/users-form';
import * as userQueries from '../../queries/users';
import type { UserFormModalProps } from './UserFormModal';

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

describe('AD-01 UserFormModal: thứ tự phản hồi', () => {
  setupUserForm();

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
    await waitForSafe(
      () => field('Họ và tên').value === 'Tên Mới',
      'Ô họ tên phải đúng dữ liệu mới',
    );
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
    await waitForSafe(noDialog, 'Hộp phải đóng');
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
    expectSafe(field('Họ và tên').value === 'Nháp Của B', 'Giá trị ô phải đúng');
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
    await waitForSafe(() => !saveButton().disabled, 'Nút phải bấm được');
    fireEvent.click(saveButton());
    await waitFor(() => expect(writes().length).toBe(1));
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
      await waitForSafe(() => check('Chi nhánh 21') !== null, 'Ô trong hộp phải hiện');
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
});
