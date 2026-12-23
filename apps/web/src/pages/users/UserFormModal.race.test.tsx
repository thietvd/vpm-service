import { onlineManager } from '@tanstack/react-query';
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
  bodyHas,
  BRANCHES,
  check,
  chooseCustomer,
  dialog,
  errorTextOf,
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
  pageShows,
  RAW_CANARY,
  renderTab,
  saveButton,
  setupUserForm,
  SIGNER,
  type,
  USER_A,
  USER_B,
} from '../../../test/helpers/users-form';
import i18n from '../../i18n';
import * as userQueries from '../../queries/users';
import type { UserFormModalProps, UserFormSubmitPayload } from './UserFormModal';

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

const DETAIL_A = ['org', 'getUser', ME_ID, 101];

const INPUT = {
  full_name: 'Lượt Cũ',
  email: null,
  phone: null,
  locale: 'vi' as const,
  role_codes: ['ENG'],
  station_ids: [10],
  all_stations: false,
  customer_id: null,
};

function editPayload(base: UserDto): UserFormSubmitPayload {
  const { openSeq } = modalSpy.latest!.target;
  return {
    kind: 'edit',
    openSeq,
    id: base.id,
    base,
    input: { ...INPUT, locked: false, base_version: base.version },
  };
}

function createPayload(): UserFormSubmitPayload {
  const { openSeq } = modalSpy.latest!.target;
  return { kind: 'create', openSeq, input: { ...INPUT, username: 'moi.a' } };
}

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
    const oldPayload = editPayload(USER_A);
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Hủy' }));
    await waitForSafe(noDialog, 'Hộp phải đóng');
    await openEditReady(USER_A);
    await waitFor(() =>
      expect(queryClient.getQueryState(['org', 'getUser', ME_ID, 101])?.fetchStatus).toBe('idle'),
    );
    await act(async () => {
      oldSubmit(oldPayload);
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

  it('08-S1a.4: bản gốc bị đánh dấu cũ mà không tải lại thì khóa Lưu, có Tải lại, gọi thẳng cũng 0 PUT', async () => {
    const { writes } = mockApi();
    const { queryClient } = renderTab();
    await screen.findByTestId('user-row-101');
    await openEditReady(USER_A);
    const { onSubmit } = modalSpy.latest!;
    const payload = editPayload(USER_A);
    await act(() => queryClient.invalidateQueries({ queryKey: DETAIL_A, refetchType: 'none' }));
    await waitForSafe(() => saveButton().disabled, 'Bản gốc cũ thì phải khóa Lưu');
    act(() => onSubmit(payload));
    expect(writes().length).toBe(0);
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Tải lại' }));
    await waitForSafe(() => !saveButton().disabled, 'Tải lại xong phải lưu được');
    fireEvent.click(saveButton());
    await waitFor(() => expect(writes().length).toBe(1));
  });

  it('08-S1a.6: cache của A chứa người khác thì không dựng nháp, GET đúng A về thì dựng A', async () => {
    mockApi();
    const queryClient = createTestQueryClient();
    queryClient.setQueryDefaults(['org', 'getUser'], { staleTime: Infinity });
    queryClient.setQueryData(DETAIL_A, USER_B);
    renderTab(adminSession(), queryClient);
    await screen.findByTestId('user-row-101');
    await openEdit(USER_A);
    expectSafe(
      within(dialog()).queryByRole('textbox', { name: 'Họ và tên' }) === null &&
        saveButton().disabled,
      'Không được dựng nháp bằng dữ liệu của người khác',
    );
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Tải lại' }));
    await waitForSafe(
      () => field('Họ và tên').value === USER_A.full_name && !saveButton().disabled,
      'GET đúng người về thì phải dựng nháp của người đó',
    );
  });

  it('08-S1a.7: GET chi tiết bị tạm dừng thì khóa Lưu, có Tải lại, không quay vô hạn', async () => {
    mockApi();
    renderTab();
    await screen.findByTestId('user-row-101');
    try {
      act(() => onlineManager.setOnline(false));
      await openEdit(USER_A);
      expectSafe(
        within(dialog()).queryByRole('button', { name: 'Tải lại' }) !== null &&
          saveButton().disabled,
        'Truy vấn tạm dừng phải có đường tải lại',
      );
    } finally {
      act(() => onlineManager.setOnline(true));
    }
    await waitForSafe(() => !saveButton().disabled, 'Có mạng lại thì phải dựng được nháp');
  });

  it('08-S1a.8: cache đúng người nhưng đã cũ, mở hộp khi ngoại tuyến thì không dựng nháp cũ, có mạng thì dựng bản mới', async () => {
    mockApi([{ ...USER_A, full_name: 'Tên Mới' }]);
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(DETAIL_A, makeUser({ full_name: 'Tên Cũ Trong Cache' }), {
      updatedAt: 1,
    });
    renderTab(adminSession(), queryClient);
    await screen.findByTestId('user-row-101');
    try {
      act(() => onlineManager.setOnline(false));
      await openEdit({ ...USER_A, full_name: 'Tên Mới' });
      expectSafe(
        within(dialog()).queryByRole('textbox', { name: 'Họ và tên' }) === null &&
          within(dialog()).queryByRole('button', { name: 'Tải lại' }) !== null &&
          saveButton().disabled,
        'Ngoại tuyến thì không được dựng nháp bằng bản cũ',
      );
    } finally {
      act(() => onlineManager.setOnline(true));
    }
    await waitForSafe(
      () => field('Họ và tên').value === 'Tên Mới' && !saveButton().disabled,
      'Nháp đầu tiên phải dùng bản mới',
    );
  });

  const CONFLICTS: readonly [string, Partial<UserDto>][] = [
    ['họ tên', { full_name: 'Tên Nơi Khác' }],
    ['email', { email: 'khac@example.com' }],
    ['điện thoại', { phone: '0900000009' }],
    ['ngôn ngữ', { locale: 'vi' }],
    ['khóa', { locked: true }],
    ['vai trò', { roles: ['ENG'] }],
    ['trạm', { station_ids: [11] }],
    ['tất cả trạm', { all_stations: true }],
    ['nhóm', { team_id: null }],
    ['khách hàng', { customer_id: 2 }],
    ['chi nhánh', { branch_ids: [21] }],
  ];
  it.each(CONFLICTS)(
    '08-BM01.1: nơi khác vừa đổi %s thì 0 PUT, giữ nháp, Tải bản mới dựng lại nháp',
    async (_label, patch) => {
      const { writes, store } = mockApi();
      const { queryClient } = renderTab();
      await screen.findByTestId('user-row-101');
      await openEditReady(USER_A);
      type('Họ và tên', 'Nháp Của Tôi');
      store.set(101, { ...USER_A, ...patch, version: 2 });
      await act(() => queryClient.refetchQueries({ queryKey: DETAIL_A }));
      fireEvent.click(saveButton());
      const load = await within(dialog()).findByRole('button', { name: 'Tải bản mới' });
      expect(writes().length).toBe(0);
      expectSafe(field('Họ và tên').value === 'Nháp Của Tôi', 'Phải giữ nguyên nháp đang hiện');
      expectSafe(saveButton().disabled, 'Còn xung đột thì phải khóa Lưu');
      fireEvent.click(load);
      expectSafe(
        field('Họ và tên').value === (patch.full_name ?? USER_A.full_name) &&
          !saveButton().disabled,
        'Phải dựng lại nháp từ bản mới',
      );
      expect(writes().length).toBe(0);
      fireEvent.click(saveButton());
      await waitFor(() => expect(writes().length).toBe(1));
    },
  );

  it('08-BM01.2: chỉ khác lần đăng nhập, giờ cập nhật hay thứ tự danh sách thì vẫn lưu được', async () => {
    const { writes, store } = mockApi();
    const { queryClient } = renderTab();
    await screen.findByTestId('user-row-101');
    await openEditReady(USER_A);
    store.set(101, {
      ...USER_A,
      last_login_at: '2026-12-21T08:00:00Z',
      updated_at: '2026-12-21T08:00:00Z',
      roles: [...USER_A.roles].reverse(),
    });
    await act(() => queryClient.refetchQueries({ queryKey: DETAIL_A }));
    fireEvent.click(saveButton());
    await waitFor(() => expect(writes().length).toBe(1));
  });

  /** Bản mà nơi khác vừa lưu. Cache của hộp vẫn giữ bản cũ. */
  const SAVED_ELSEWHERE = makeUser({ phone: '0900000009', version: 2 });
  const loadLatestButton = () =>
    within(dialog()).queryByRole<HTMLButtonElement>('button', { name: 'Tải bản mới' });

  /** Mở A, nơi khác lưu, rồi bấm Lưu. GET chi tiết sau lần đầu đi qua `nextDetail`. */
  async function submitStaleEdit(nextDetail: (call: number) => unknown) {
    let detailCalls = 0;
    const api = mockApi(undefined, (method, path) => {
      if (method !== 'GET' || path !== '/users/101') return NOT_HANDLED;
      detailCalls += 1;
      return detailCalls === 1 ? NOT_HANDLED : nextDetail(detailCalls - 1);
    });
    renderTab();
    await screen.findByTestId('user-row-101');
    await openEditReady(USER_A);
    type('Họ và tên', 'Nháp Của Tôi');
    api.store.set(101, SAVED_ELSEWHERE);
    fireEvent.click(saveButton());
    return api;
  }

  it('V-W2: máy chủ báo lệch phiên bản thì cảnh báo xung đột, giữ nháp, chờ bản mới rồi lưu được', async () => {
    const pending = createDeferred<UserDto>();
    const { writes } = await submitStaleEdit(() => pending.promise);
    await waitForSafe(
      () => pageShows(i18n.t('users:users.form.conflict')),
      'Phải hiện cảnh báo xung đột',
    );
    expect(writes().length).toBe(1);
    expectSafe(field('Họ và tên').value === 'Nháp Của Tôi', 'Phải giữ nguyên nháp đang hiện');
    expectSafe(saveButton().disabled, 'Còn xung đột thì phải khóa Lưu');
    expectSafe(!pageShows(RAW_CANARY), 'Không được hiện chuỗi lỗi gốc');
    expectSafe(loadLatestButton()?.disabled === true, 'Bản mới chưa về thì phải khóa Tải bản mới');

    await act(async () => {
      pending.resolve(SAVED_ELSEWHERE);
      await Promise.resolve();
    });
    await waitForSafe(
      () => loadLatestButton()?.disabled === false,
      'Bản mới về thì phải mở Tải bản mới',
    );
    fireEvent.click(loadLatestButton()!);
    expectSafe(
      field('Họ và tên').value === USER_A.full_name &&
        field('Số điện thoại').value === SAVED_ELSEWHERE.phone,
      'Nháp phải là bản mới',
    );
    type('Họ và tên', 'Tên Sau Khi Tải');
    fireEvent.click(saveButton());
    await waitForSafe(noDialog, 'Lưu lại trên bản mới phải thành công');
    expect(writes().length).toBe(2);
    const { body } = writes()[1]!;
    expect(body['base_version']).toBe(2);
    expectSafe(
      body['full_name'] === 'Tên Sau Khi Tải' && body['phone'] === SAVED_ELSEWHERE.phone,
      'PUT phải mang cả hai thay đổi',
    );
  });

  it('V-W3: tải bản mới sau khi lệch phiên bản bị lỗi 500 thì giữ nháp, Tải lại đưa về luồng thường', async () => {
    const { writes } = await submitStaleEdit((call) => {
      if (call === 1) throw new ApiRequestError(500, 'INTERNAL_ERROR', RAW_CANARY);
      return NOT_HANDLED;
    });
    const reload = () =>
      within(dialog()).queryByRole<HTMLButtonElement>('button', { name: 'Tải lại' });
    await waitForSafe(() => reload() !== null, 'Tải bản mới lỗi thì phải có Tải lại');
    expectSafe(field('Họ và tên').value === 'Nháp Của Tôi', 'Phải giữ nguyên nháp đang hiện');
    expectSafe(saveButton().disabled, 'Chưa có bản mới thì phải khóa Lưu');
    expectSafe(!pageShows(RAW_CANARY), 'Không được hiện chuỗi lỗi gốc');
    fireEvent.click(reload()!);
    await waitForSafe(
      () => loadLatestButton()?.disabled === false,
      'Tải lại xong phải mở Tải bản mới',
    );
    fireEvent.click(loadLatestButton()!);
    expectSafe(
      field('Số điện thoại').value === SAVED_ELSEWHERE.phone && !saveButton().disabled,
      'Phải dựng lại nháp từ bản mới',
    );
    expect(writes().length).toBe(1);
  });

  it('V-W3: tải bản mới sau khi lệch phiên bản trả 404 thì đóng hộp', async () => {
    const { writes } = await submitStaleEdit(() => {
      throw new ApiRequestError(404, 'NOT_FOUND', RAW_CANARY);
    });
    await waitForSafe(noDialog, 'Người dùng không còn thì phải đóng hộp');
    expect(writes().length).toBe(1);
    expectSafe(!pageShows(RAW_CANARY), 'Không được hiện chuỗi lỗi gốc');
  });

  it('V-W4: tải nền mang về phiên bản mới có nội dung giống hệt thì vẫn là xung đột, 0 PUT', async () => {
    const { writes, store } = mockApi();
    const { queryClient } = renderTab();
    await screen.findByTestId('user-row-101');
    await openEditReady(USER_A);
    store.set(101, { ...USER_A, version: 3 });
    await act(() => queryClient.refetchQueries({ queryKey: DETAIL_A }));
    fireEvent.click(saveButton());
    await waitForSafe(
      () => pageShows(i18n.t('users:users.form.conflict')),
      'Phải hiện cảnh báo xung đột',
    );
    expect(writes().length).toBe(0);
  });

  it('V-W5: 409 khác lệch phiên bản thì hiện lỗi chung, không hiện cảnh báo xung đột', async () => {
    const { writes } = mockApi(undefined, (method) => {
      if (method === 'PUT') throw new ApiRequestError(409, 'CONFLICT', RAW_CANARY);
      return NOT_HANDLED;
    });
    renderTab();
    await screen.findByTestId('user-row-101');
    await openEditReady(USER_A);
    fireEvent.click(saveButton());
    await waitForSafe(() => pageShows(i18n.t('errors:CONFLICT')), 'Phải hiện lỗi chung');
    expect(writes().length).toBe(1);
    expectSafe(
      !pageShows(i18n.t('users:users.form.conflict')) && !saveButton().disabled,
      'Lỗi khác không được thành xung đột phiên bản',
    );
    expectSafe(!pageShows(RAW_CANARY), 'Không được hiện chuỗi lỗi gốc');
  });

  it.each([
    ['nội bộ', USER_A, { locked: true, roles: ['ENG'], phone: '0900000009', station_ids: [11] }],
    ['người ký', SIGNER, { customer_id: 2, branch_ids: [21], email: 'khac@example.com' }],
  ] as const)(
    '08-BM01.3: %s bị 422 rồi nơi khác đổi, Tải bản mới bỏ lỗi cũ, lần lưu sau gửi giá trị mới của máy chủ',
    async (_label, target, patch) => {
      let reject = true;
      const { writes, store } = mockApi(undefined, (method) => {
        if (method === 'PUT' && reject)
          throw new ApiRequestError(422, 'ROLE_NOT_FOUND', RAW_CANARY);
        return NOT_HANDLED;
      });
      const { queryClient } = renderTab();
      await screen.findByTestId('user-row-101');
      await openEditReady(target);
      const oldError = i18n.t('errors:ROLE_NOT_FOUND');
      fireEvent.click(saveButton());
      await waitForSafe(() => pageShows(oldError), 'Lỗi 422 phải hiện');
      expect(writes().length).toBe(1);

      const latest = { ...target, ...patch, version: 2 } as unknown as UserDto;
      store.set(target.id, latest);
      await act(() =>
        queryClient.refetchQueries({ queryKey: ['org', 'getUser', ME_ID, target.id] }),
      );
      fireEvent.click(saveButton());
      fireEvent.click(await within(dialog()).findByRole('button', { name: 'Tải bản mới' }));
      expectSafe(!pageShows(oldError), 'Tải bản mới phải bỏ lỗi của lần lưu trước');
      expect(writes().length).toBe(1);

      reject = false;
      type('Họ và tên', 'Tên Sau Khi Tải');
      fireEvent.click(saveButton());
      await waitForSafe(() => writes().length === 2, 'Phải lưu được sau khi tải bản mới');
      const { body } = writes()[1]!;
      expectSafe(
        body['full_name'] === 'Tên Sau Khi Tải' &&
          body['email'] === latest.email &&
          body['phone'] === latest.phone &&
          body['locale'] === latest.locale &&
          body['locked'] === latest.locked &&
          body['all_stations'] === latest.all_stations &&
          body['customer_id'] === latest.customer_id &&
          bodyHas(body, 'role_codes', latest.roles) &&
          bodyHas(body, 'station_ids', latest.station_ids),
        'PUT phải mang giá trị mới của máy chủ ở mọi trường không sửa',
      );
      expectSafe(
        body['team_id'] === undefined && body['branch_ids'] === undefined,
        'Nhóm và chi nhánh không đổi so với bản mới thì không gửi',
      );
    },
  );

  it.each(['create', 'edit'] as const)(
    '08-S3a.3: giữ callback %s, gỡ thẻ rồi gọi thì hook ghi không được gọi',
    async (kind) => {
      mockApi();
      const calls = vi.fn(() => new Promise<never>(() => {}));
      const real = userQueries.useUserMutations;
      vi.spyOn(userQueries, 'useUserMutations').mockImplementation(() => ({
        ...real(),
        create: calls,
        update: calls,
      }));
      const { setTabVisible } = renderTab();
      await screen.findByTestId('user-row-101');
      if (kind === 'create') {
        await openCreate();
      } else {
        await openEditReady(USER_A);
      }
      const { onSubmit } = modalSpy.latest!;
      const payload = kind === 'create' ? createPayload() : editPayload(USER_A);
      setTabVisible(false);
      onSubmit(payload);
      expectSafe(calls.mock.calls.length === 0, 'Đã gỡ thẻ thì không được gọi hook ghi');
    },
  );

  it('08-S2.3: lỗi máy chủ của khách hàng A mất ngay khi đổi sang B, lỗi ô khác còn', async () => {
    let code = 'BRANCH_NOT_OF_CUSTOMER';
    mockApi(undefined, (method) => {
      if (method === 'PUT') throw new ApiRequestError(422, code, RAW_CANARY);
      return NOT_HANDLED;
    });
    renderTab();
    await screen.findByTestId('user-row-103');
    await openEditReady(SIGNER);
    await waitForSafe(() => check('Chi nhánh 11').checked, 'Chi nhánh của A phải hiện');
    for (const [next, label, target] of [
      ['BRANCH_NOT_OF_CUSTOMER', 'Chi nhánh', 'Khách 2'],
      ['SIGNER_CUSTOMER_REQUIRED', 'Khách hàng', 'Khách 1'],
    ] as const) {
      code = next;
      const message = i18n.t(`errors:${next}`);
      fireEvent.click(saveButton());
      await waitForSafe(() => errorTextOf(label).includes(message), 'Lỗi phải hiện tại ô');
      type('Họ và tên', `Nháp ${label}`);
      expectSafe(errorTextOf(label).includes(message), 'Sửa ô khác không được bỏ lỗi này');
      chooseCustomer(target);
      expectSafe(!pageShows(message), 'Đổi khách hàng phải bỏ lỗi của khách hàng cũ');
    }

    code = 'ROLE_NOT_FOUND';
    const roleError = i18n.t('errors:ROLE_NOT_FOUND');
    fireEvent.click(saveButton());
    await waitForSafe(() => errorTextOf('Vai trò').includes(roleError), 'Lỗi phải hiện tại ô');
    chooseCustomer('Khách 2');
    expectSafe(errorTextOf('Vai trò').includes(roleError), 'Lỗi ô khác phải còn');
    fireEvent.click(check('Vai KTV'));
    expectSafe(!pageShows(roleError), 'Sửa đúng ô thì bỏ lỗi của ô đó');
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
    const { onSubmit } = modalSpy.latest!;
    const payload = createPayload();
    act(() => {
      onSubmit(payload);
      onSubmit(payload);
    });
    expect(create).toHaveBeenCalledTimes(1);
    const cancel = within(dialog()).getByRole<HTMLButtonElement>('button', { name: 'Hủy' });
    expect(cancel.disabled).toBe(true);
  });
});
