import { MantineProvider } from '@mantine/core';
import type { QueryClient } from '@tanstack/react-query';
import { ApiRequestError } from '@vpm/api-client';
import type { RoleDto } from '@vpm/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import { createDeferred } from '../../../test/helpers/deferred';
import { expectK7Invalidated, expectK7Untouched, seedK7Cache } from '../../../test/helpers/k7';
import { createTestQueryClient } from '../../../test/helpers/query';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import {
  adminSession,
  dialog,
  field,
  ME_ID,
  mockApi,
  noDialog,
  NOT_HANDLED,
  pageShows,
  RAW_CANARY,
  role,
  saveButton,
  setupUserForm,
  type,
  USER_A,
  type Handler,
} from '../../../test/helpers/users-form';
import type {
  ResponsiveRecordAction,
  ResponsiveRecordsProps,
} from '../../components/admin/ResponsiveRecords';
import i18n from '../../i18n';
import * as roleQueries from '../../queries/roles';
import type { FakeSessionController } from '../../../test/helpers/session';
import { vpmTheme } from '../../theme/theme';
import type { RoleFormModalProps, RoleFormSubmitPayload } from './RoleFormModal';
import { RolesTab } from './RolesTab';
import { UsersPage } from './UsersPage';

const recordsSpy: { actions: readonly ResponsiveRecordAction<RoleDto>[] } = { actions: [] };
const modalSpy: { latest: RoleFormModalProps | null } = { latest: null };

vi.mock('../../components/admin/ResponsiveRecords', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../components/admin/ResponsiveRecords')>();
  return {
    ...actual,
    ResponsiveRecords: function Wrapped(props: ResponsiveRecordsProps<RoleDto>) {
      recordsSpy.actions = props.actions ?? [];
      return <actual.ResponsiveRecords {...props} />;
    },
  };
});

vi.mock('./RoleFormModal', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./RoleFormModal')>();
  return {
    ...actual,
    RoleFormModal: function Wrapped(props: RoleFormModalProps) {
      modalSpy.latest = props;
      return <actual.RoleFormModal {...props} />;
    },
  };
});

const ROLES_KEY = ['roles', 'listRoles', ME_ID];
const ADMIN = role(1, 'ADMIN', 'Vai Quản Trị', ['role.manage']);
const KHO = role(20, 'QL_KHO', 'Vai Kho', ['customer.view']);
const PHU = role(21, 'QL_PHU', 'Vai Phụ', ['team.view']);

/** Chờ sang mili giây kế, để bản tải sau ghi luôn mới hơn mốc ghi. */
async function nextTick(): Promise<void> {
  const at = Date.now();
  while (Date.now() === at) await Promise.resolve();
}

function mockRoles(handler?: Handler, preference: Record<string, unknown> = {}) {
  let roles = [ADMIN, KHO, PHU];
  const api = mockApi([USER_A], (method, path, body) => {
    const handled = handler ? handler(method, path, body) : NOT_HANDLED;
    if (handled !== NOT_HANDLED) return handled;
    if (method === 'GET' && path === '/roles') return nextTick().then(() => roles);
    if (method === 'GET' && path === '/me/preferences') {
      return { screen_code: 'AD-01', columns_json: null, filters_json: null, ...preference };
    }
    if (method === 'PUT' && path === '/me/preferences') {
      return body;
    }
    const id = Number(/^\/roles\/(\d+)$/.exec(path)?.[1]);
    const current = roles.find((item) => item.id === id);
    if (method === 'PUT' && current) {
      const { base_version: baseVersion, ...rest } = body;
      if (baseVersion !== current.version) {
        throw new ApiRequestError(409, 'STALE_VERSION', RAW_CANARY);
      }
      const next = { ...current, ...rest, version: current.version + 1 };
      roles = roles.map((item) => (item.id === id ? next : item));
      return next;
    }
    return NOT_HANDLED;
  });
  const roleGets = () =>
    api.requests.filter((item) => item.method === 'GET' && item.path === '/roles').length;
  return { ...api, roleGets };
}

function renderIn(
  element: ReactElement,
  session: FakeSessionController = adminSession(),
  queryClient: QueryClient = createTestQueryClient(),
) {
  const Wrapper = session.createWrapper(queryClient);
  const tree = (shown: boolean) => (
    <MemoryRouter initialEntries={['/nguoi-dung']}>
      <I18nextProvider i18n={i18n}>
        <MantineProvider env="test" theme={vpmTheme}>
          <Wrapper>{shown ? element : null}</Wrapper>
        </MantineProvider>
      </I18nextProvider>
    </MemoryRouter>
  );
  const view = render(tree(true));
  return { session, queryClient, setShown: (shown: boolean) => view.rerender(tree(shown)) };
}

const createButton = () =>
  screen.getByRole<HTMLButtonElement>('button', { name: 'Tạo vai trò', hidden: true });
const editButton = (name: string) =>
  screen.getByRole<HTMLButtonElement>('button', { name: `Sửa vai trò ${name}` });

async function openEdit(name: string): Promise<void> {
  await waitForSafe(() => !editButton(name).disabled, 'Nút Sửa phải bấm được');
  fireEvent.click(editButton(name));
  expectSafe(!noDialog(), 'Hộp sửa phải mở');
}

function editPayload(): RoleFormSubmitPayload {
  const { target } = modalSpy.latest!;
  return {
    kind: 'edit',
    openSeq: target.openSeq,
    id: 20,
    code: 'QL_KHO',
    input: {
      name_vi: 'Lượt Cũ',
      name_en: 'Old Round',
      permissions: ['customer.view'],
      base_version: 1,
    },
  };
}

/** Thay hai lệnh ghi bằng hàm không bao giờ xong, để đếm số lần màn gọi hook. */
function spyWrites() {
  const calls = vi.fn(() => new Promise<never>(() => {}));
  const real = roleQueries.useRoleMutations;
  vi.spyOn(roleQueries, 'useRoleMutations').mockImplementation(() => ({
    ...real(),
    create: calls,
    update: calls,
  }));
  return calls;
}

describe('AD-01 RolesTab', () => {
  setupUserForm();

  it('08-19.1: dòng ADMIN khóa Sửa, có chú thích, gọi thẳng hàm xử lý cũng không mở hộp', async () => {
    mockRoles();
    renderIn(<RolesTab />);
    const row = await screen.findByTestId('role-row-1');
    await waitForSafe(() => !editButton('Vai Kho').disabled, 'Vai trò thường phải sửa được');
    expect(within(row).getByRole<HTMLButtonElement>('button').disabled).toBe(true);
    expectSafe(
      row.textContent?.includes('Vai trò được bảo vệ') === true &&
        screen.getByTestId('role-row-20').textContent?.includes('Vai trò được bảo vệ') === false,
      'Chỉ dòng ADMIN có chú thích được bảo vệ',
    );
    act(() => recordsSpy.actions[0]?.onClick(ADMIN));
    expectSafe(noDialog(), 'Không được mở hộp sửa ADMIN');
    await act(() => i18n.changeLanguage('en'));
    expectSafe(
      screen.getByTestId('role-row-1').textContent?.includes('Protected role') === true,
      'Chú thích phải theo ngôn ngữ',
    );
  });

  it('08-13b.1: lưu cột ở thẻ Vai trò giữ cột users.*, bộ lọc locked và role của thẻ Người dùng', async () => {
    const { writes } = mockRoles(undefined, {
      columns_json: ['users.username', 'users.roles', 'roles.code', 'roles.updated_at'],
      filters_json: { locked: false, role: 'QL_KHO' },
    });
    renderIn(<RolesTab />);
    const row = await screen.findByTestId('role-row-20');
    await waitForSafe(
      () => row.textContent?.includes('1 quyền') === false,
      'Cột đã bỏ chọn phải ẩn',
    );
    expectSafe(row.textContent?.includes('QL_KHO') === true, 'Cột đang chọn phải hiện');

    fireEvent.click(screen.getByRole('button', { name: 'Cột hiển thị' }));
    fireEvent.click(await within(dialog()).findByRole('checkbox', { name: 'Mã' }));
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Lưu tùy chọn' }));
    await waitForSafe(() => writes().length === 1, 'Phải gửi PUT tùy chọn');
    const { columns_json: columns, filters_json: filters } = writes()[0]!.body as {
      columns_json: string[];
      filters_json: Record<string, unknown>;
    };
    expectExactIdSet(columns, ['users.username', 'users.roles', 'roles.updated_at'], 'Cột đã lưu');
    expectExactIdSet(Object.keys(filters), ['locked', 'role'], 'Khóa bộ lọc đã lưu');
    expectSafe(
      filters['locked'] === false && filters['role'] === 'QL_KHO',
      'Giá trị bộ lọc đã lưu phải giữ nguyên',
    );
    await waitForSafe(
      () => screen.getByTestId('role-row-20').textContent?.includes('QL_KHO') === false,
      'Cột vừa bỏ phải ẩn',
    );
  });

  it('08-S5b.1: lệnh ghi vai trò đang chờ không khóa thẻ Người dùng, quay lại thì tải mới và thoát pha chờ', async () => {
    const pending = createDeferred<void>();
    const { writes } = mockRoles((method, path) => {
      if (method === 'PUT' && path === '/roles/20') {
        return pending.promise.then(() => ({ ...KHO, name_vi: 'Vai Kho Mới', version: 2 }));
      }
      if (method === 'GET' && path === '/roles' && released) {
        return nextTick().then(() => [ADMIN, { ...KHO, name_vi: 'Vai Kho Mới', version: 2 }, PHU]);
      }
      return NOT_HANDLED;
    });
    let released = false;
    renderIn(<UsersPage />);
    const openTab = (name: string) =>
      fireEvent.click(screen.getByRole('tab', { name, hidden: true }));
    openTab('Vai trò');
    await screen.findByTestId('role-row-20');
    await openEdit('Vai Kho');
    fireEvent.click(saveButton());
    await waitForSafe(() => writes().length === 1, 'Phải gửi PUT vai trò');

    openTab('Người dùng');
    await screen.findByTestId('user-row-101');
    const editUser = () =>
      screen.getByRole<HTMLButtonElement>('button', {
        name: `Sửa người dùng ${USER_A.full_name}`,
      });
    await waitForSafe(() => !editUser().disabled, 'Thẻ Người dùng không được bị khóa');
    fireEvent.click(editUser());
    await waitForSafe(() => field('Họ và tên') !== null, 'Hộp người dùng phải mở');
    type('Họ và tên', 'Tên Đã Sửa');
    fireEvent.click(saveButton());
    await waitForSafe(() => writes().length === 2 && noDialog(), 'Phải lưu được người dùng');

    released = true;
    await act(async () => {
      pending.resolve();
      await Promise.resolve();
    });
    openTab('Vai trò');
    await waitForSafe(
      () => screen.queryByTestId('role-row-20')?.textContent?.includes('Vai Kho Mới') === true,
      'Quay lại phải thấy dữ liệu mới',
    );
    await waitForSafe(() => !createButton().disabled, 'Phải thoát pha chờ tải lại');
    expect(writes().filter((item) => item.path === '/roles/20').length).toBe(1);
  });

  it('08-S5b.2: ghi xong mà GET lỗi thì báo đã lưu nhưng chưa tải lại được, chỉ thử lại GET', async () => {
    let fail = false;
    const { writes, roleGets } = mockRoles((method, path) => {
      if (method === 'GET' && path === '/roles' && fail) {
        throw new ApiRequestError(500, 'INTERNAL_ERROR', RAW_CANARY);
      }
      return NOT_HANDLED;
    });
    renderIn(<RolesTab />);
    await screen.findByTestId('role-row-20');
    await openEdit('Vai Kho');
    type('Tên tiếng Việt', 'Vai Kho Mới');
    fail = true;
    fireEvent.click(saveButton());
    const text = 'Đã lưu vai trò "Vai Kho Mới", nhưng chưa tải lại được danh sách.';
    await waitForSafe(() => noDialog() && pageShows(text), 'Phải phân biệt đã lưu với chưa tải');
    expectSafe(createButton().disabled, 'Đang chờ tải lại thì khóa thao tác ghi');
    fail = false;
    const before = roleGets();
    fireEvent.click(screen.getByRole('button', { name: 'Tải lại' }));
    await waitForSafe(() => !createButton().disabled, 'Tải lại xong phải mở thao tác');
    expect(roleGets()).toBe(before + 1);
    expect(writes().length).toBe(1);
  });

  it.each([403, 404] as const)(
    '08-S6b.1: GET /roles trả %i khi hộp sửa đang mở thì đóng hộp, xóa cache và bảng, khóa Tạo, thử lại được',
    async (status) => {
      let denied = false;
      const { roleGets } = mockRoles((method, path) => {
        if (method === 'GET' && path === '/roles' && denied) {
          throw new ApiRequestError(status, status === 403 ? 'FORBIDDEN' : 'NOT_FOUND', RAW_CANARY);
        }
        return NOT_HANDLED;
      });
      const { queryClient } = renderIn(<RolesTab />);
      await screen.findByTestId('role-row-20');
      await openEdit('Vai Kho');
      type('Tên tiếng Việt', 'Nháp Bí Mật');
      denied = true;
      await act(() => queryClient.refetchQueries({ queryKey: ROLES_KEY }));
      await waitForSafe(noDialog, 'Nguồn bị từ chối thì phải đóng hộp sửa');
      expectSafe(queryClient.getQueryData(ROLES_KEY) === undefined, 'Cache vai trò phải được xóa');
      expectSafe(
        !pageShows('Vai Kho') && !pageShows('Nháp Bí Mật') && !pageShows(RAW_CANARY),
        'Không được còn bảng, nhãn cũ hay nháp',
      );
      expectSafe(createButton().disabled, 'Chưa đọc lại được thì khóa nút Tạo');
      const count = roleGets();
      denied = false;
      fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
      await screen.findByTestId('role-row-20');
      expect(roleGets()).toBe(count + 1);
      await waitForSafe(() => !createButton().disabled, 'Đọc lại được thì mở nút Tạo');
      expectSafe(noDialog(), 'Hộp cũ không được tự mở lại');
    },
  );

  it('08-S6b.2: ghi xong mà GET trả 403 thì vẫn báo đã lưu nhưng không còn tên vai trò', async () => {
    let denied = false;
    const { writes } = mockRoles((method, path) => {
      if (method === 'GET' && path === '/roles' && denied) {
        throw new ApiRequestError(403, 'FORBIDDEN', RAW_CANARY);
      }
      return NOT_HANDLED;
    });
    renderIn(<RolesTab />);
    await screen.findByTestId('role-row-20');
    await openEdit('Vai Kho');
    denied = true;
    fireEvent.click(saveButton());
    await waitForSafe(
      () => noDialog() && pageShows('Đã lưu, nhưng chưa tải lại được danh sách vai trò.'),
      'Phải phân biệt đã lưu với chưa tải lại được',
    );
    expectSafe(!pageShows('Vai Kho'), 'Không được còn nhãn của nguồn bị từ chối');
    expect(writes().length).toBe(1);
  });

  it('08-S3b.1: callback của lượt mở trước không gửi lệnh cho lượt mở sau của cùng vai trò', async () => {
    const { writes } = mockRoles();
    renderIn(<RolesTab />);
    await screen.findByTestId('role-row-20');
    await openEdit('Vai Kho');
    const oldSubmit = modalSpy.latest!.onSubmit;
    const oldPayload = editPayload();
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Hủy' }));
    await waitForSafe(noDialog, 'Hộp phải đóng');
    await openEdit('Vai Kho');
    await act(async () => {
      oldSubmit(oldPayload);
      await Promise.resolve();
    });
    expect(writes().length).toBe(0);
  });

  it('08-S3b.2: gửi hai lần liền chỉ gọi hook ghi một lần, đang ghi thì không đóng được hộp', async () => {
    mockRoles();
    const calls = spyWrites();
    renderIn(<RolesTab />);
    await screen.findByTestId('role-row-20');
    await openEdit('Vai Kho');
    const { onSubmit, onClose } = modalSpy.latest!;
    const payload = editPayload();
    act(() => {
      onSubmit(payload);
      onSubmit(payload);
    });
    expectSafe(calls.mock.calls.length === 1, 'Gửi hai lần liền chỉ được gọi hook ghi một lần');
    expect(within(dialog()).getByRole<HTMLButtonElement>('button', { name: 'Hủy' }).disabled).toBe(
      true,
    );
    fireEvent.keyDown(dialog(), { key: 'Escape' });
    act(() => onClose());
    expectSafe(!noDialog(), 'Đang ghi thì hộp phải còn mở');
  });

  it('08-S3b.3: giữ callback gửi, gỡ thẻ rồi gọi thì hook ghi không được gọi', async () => {
    mockRoles();
    const calls = spyWrites();
    const { setShown } = renderIn(<RolesTab />);
    await screen.findByTestId('role-row-20');
    await openEdit('Vai Kho');
    const { onSubmit } = modalSpy.latest!;
    const payload = editPayload();
    setShown(false);
    onSubmit(payload);
    expectSafe(calls.mock.calls.length === 0, 'Đã gỡ thẻ thì không được gọi hook ghi');
  });

  it('08-S3b.4: rời thẻ khi đang ghi thì ghi xong vẫn làm mới đủ khóa', async () => {
    const pending = createDeferred<RoleDto>();
    const { writes } = mockRoles((method, path) =>
      method === 'PUT' && path === '/roles/20' ? pending.promise : NOT_HANDLED,
    );
    const { queryClient, setShown } = renderIn(<RolesTab />);
    await screen.findByTestId('role-row-20');
    await openEdit('Vai Kho');
    fireEvent.click(saveButton());
    await waitForSafe(() => writes().length === 1, 'Phải gửi PUT');
    setShown(false);
    const [stations, candidates, users, user, teams, equipment, sla, audit] = seedK7Cache(
      queryClient,
      ME_ID,
    );
    await act(async () => {
      pending.resolve({ ...KHO, version: 2 });
      await Promise.resolve();
    });
    await waitForSafe(
      () => queryClient.getQueryState(ROLES_KEY)?.isInvalidated === true,
      'Danh sách vai trò phải được làm mới',
    );
    expectK7Invalidated(
      queryClient,
      [candidates!, users!, user!, teams!, audit!],
      'Khóa liên quan phải được làm mới dù đã rời thẻ',
    );
    expectK7Untouched(
      queryClient,
      [stations!, equipment!, sla!],
      'Khóa không liên quan phải giữ nguyên',
    );
  });

  /** ADMIN kiêm vai trò phụ, vì người thường sửa vai trò mình giữ sẽ bị 403. */
  async function saveOwnRole(refreshSession: () => Promise<never>) {
    const api = mockRoles();
    const session = adminSession({ roles: ['ADMIN', 'QL_PHU'] });
    session.setLiveState({ refreshSession });
    const view = renderIn(<RolesTab />, session);
    await screen.findByTestId('role-row-21');
    const keys = [ROLES_KEY, ...seedK7Cache(view.queryClient, ME_ID)];
    await openEdit('Vai Phụ');
    type('Tên tiếng Việt', 'Vai Phụ Mới');
    fireEvent.click(saveButton());
    return { ...api, ...view, keys };
  }

  it('08-S4b.1: sửa vai trò mình đang giữ thì chờ /me xong mới làm mới dữ liệu', async () => {
    const pending = createDeferred<never>();
    const refreshSession = vi.fn(() => pending.promise);
    const { keys, queryClient, session, writes } = await saveOwnRole(refreshSession);
    await waitForSafe(() => writes().length === 1, 'Phải gửi PUT');
    await waitForSafe(
      () =>
        refreshSession.mock.calls.length > 0 ||
        keys.some((key) => queryClient.getQueryState(key)?.isInvalidated === true),
      'Ghi xong phải đọc lại phiên hoặc làm mới',
    );
    expectK7Untouched(queryClient, keys, 'Đang đọc lại phiên thì chưa được làm mới khóa nào');
    expect(refreshSession).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.resolve(session.getValue().me as never);
      await Promise.resolve();
    });
    await waitForSafe(
      () => pageShows('Đã lưu vai trò "Vai Phụ Mới".') && noDialog(),
      'Đọc phiên xong phải báo đã lưu',
    );
    const [, , candidates, users, user, teams, , , audit] = keys;
    expectK7Invalidated(
      queryClient,
      [candidates!, users!, user!, teams!, audit!],
      'Đọc phiên xong phải làm mới đủ khóa',
    );
    expect(refreshSession).toHaveBeenCalledTimes(1);
    expect(writes().length).toBe(1);
  });

  it('08-S4b.2: /me lỗi thì báo đã lưu, chỉ thử lại đọc phiên, không gửi lại PUT', async () => {
    const refreshSession = vi.fn<() => Promise<never>>();
    refreshSession.mockRejectedValueOnce(new ApiRequestError(500, 'INTERNAL_ERROR', RAW_CANARY));
    const { session, writes } = await saveOwnRole(refreshSession);
    const retry = await screen.findByRole('button', { name: 'Thử lại cập nhật phiên' });
    expectSafe(
      noDialog() &&
        pageShows('Đã lưu vai trò "Vai Phụ Mới", nhưng chưa cập nhật được phiên làm việc.') &&
        createButton().disabled,
      'Phải nêu đã lưu và khóa thao tác ghi',
    );
    refreshSession.mockResolvedValueOnce(session.getValue().me as never);
    fireEvent.click(retry);
    await screen.findByTestId('role-row-21');
    await waitForSafe(() => !createButton().disabled, 'Đọc lại phiên xong phải mở thao tác');
    expect(refreshSession).toHaveBeenCalledTimes(2);
    expect(writes().length).toBe(1);
  });

  it('08-S4b.3: quyền đổi làm tăng thế hệ thì không báo đã lưu trên phiên mới', async () => {
    const pending = createDeferred<never>();
    const { session, writes } = await saveOwnRole(() => pending.promise);
    await waitForSafe(() => writes().length === 1, 'Phải gửi PUT');
    await act(async () => {
      session.bumpScopeGeneration();
      pending.resolve(session.getValue().me as never);
      await Promise.resolve();
    });
    act(() => session.update({ scopeSeq: 1 }));
    await waitForSafe(noDialog, 'Đổi phạm vi thì phải bỏ hộp cũ');
    expectSafe(!pageShows('Đã lưu'), 'Không được báo đã lưu trên phiên mới');
  });
});
