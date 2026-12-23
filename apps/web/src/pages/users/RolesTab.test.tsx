import { MantineProvider } from '@mantine/core';
import { hashKey, type QueryClient } from '@tanstack/react-query';
import { ApiRequestError } from '@vpm/api-client';
import type { RoleDto } from '@vpm/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

/** Giờ giả đứng yên, chỉ tăng khi GET trả về, để bản tải sau ghi luôn mới hơn mốc ghi. */
const advanceClock = () => vi.setSystemTime(Date.now() + 1);

/** Làm như máy chủ: lệch phiên bản thì 409, đúng thì lưu và chỉ tăng khi có trường đổi thật. */
function applyPut(current: RoleDto, body: Record<string, unknown>): RoleDto {
  const { base_version: baseVersion, ...rest } = body;
  if (baseVersion !== current.version) {
    throw new ApiRequestError(409, 'STALE_VERSION', RAW_CANARY);
  }
  const next = { ...current, ...rest };
  return JSON.stringify(next) === JSON.stringify(current)
    ? current
    : { ...next, version: current.version + 1 };
}

/** `serve` trả lời như máy chủ, để ca giữ phản hồi lại rồi mới cho chạy. Không tự tăng giờ. */
type RolesHandler = (method: string, path: string, serve: () => unknown) => unknown;

function mockRoles(handler?: RolesHandler, preference: Record<string, unknown> = {}) {
  const roles = new Map([ADMIN, KHO, PHU].map((item) => [item.id, item]));
  const api = mockApi([USER_A], (method, path, body) => {
    const serve = () => {
      if (method === 'GET' && path === '/roles') return [...roles.values()];
      if (method === 'GET' && path === '/me/preferences') {
        return { screen_code: 'AD-01', columns_json: null, filters_json: null, ...preference };
      }
      if (method === 'PUT' && path === '/me/preferences') return body;
      if (method === 'POST' && path === '/roles') {
        const created = { ...role(30, '', ''), ...body };
        roles.set(30, created);
        return created;
      }
      const id = Number(/^\/roles\/(\d+)$/.exec(path)?.[1]);
      if (method === 'PUT' && roles.has(id)) {
        const next = applyPut(roles.get(id)!, body);
        roles.set(id, next);
        return next;
      }
      return NOT_HANDLED;
    };
    const handled = handler ? handler(method, path, serve) : NOT_HANDLED;
    if (handled !== NOT_HANDLED) return handled;
    if (method === 'GET' && path === '/roles') advanceClock();
    return serve();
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

const deniedError = (status: 403 | 404) =>
  new ApiRequestError(status, status === 403 ? 'FORBIDDEN' : 'NOT_FOUND', RAW_CANARY);

async function openCreate(): Promise<void> {
  await waitForSafe(() => !createButton().disabled, 'Nút Tạo phải bấm được');
  fireEvent.click(createButton());
  expectSafe(!noDialog(), 'Hộp tạo phải mở');
}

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

function createPayload(): RoleFormSubmitPayload {
  const { target } = modalSpy.latest!;
  return {
    kind: 'create',
    openSeq: target.openSeq,
    input: { code: 'QL_CU', name_vi: 'Lượt Cũ', name_en: 'Old Round', permissions: [] },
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

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-20T08:00:00Z') });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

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
    const { writes } = mockRoles((method, path, serve) =>
      method === 'PUT' && path === '/roles/20' ? pending.promise.then(serve) : NOT_HANDLED,
    );
    renderIn(<UsersPage />);
    const openTab = (name: string) =>
      fireEvent.click(screen.getByRole('tab', { name, hidden: true }));
    openTab('Vai trò');
    await screen.findByTestId('role-row-20');
    await openEdit('Vai Kho');
    type('Tên tiếng Việt', 'Vai Kho Mới');
    fireEvent.click(saveButton());
    await waitForSafe(() => writes().length === 1, 'Phải gửi PUT vai trò');
    const { body } = writes()[0]!;
    expectSafe(
      body['name_vi'] === 'Vai Kho Mới' && body['base_version'] === 1,
      'PUT phải mang tên vừa sửa và phiên bản lúc mở',
    );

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

  it('08-S5b.3: danh sách tải về đúng bằng mốc ghi thì còn chờ và cho tải lại, mới hơn thì mở khóa', async () => {
    let sameMoment = false;
    const { writes, roleGets } = mockRoles((method, path, serve) =>
      method === 'GET' && path === '/roles' && sameMoment ? serve() : NOT_HANDLED,
    );
    const { queryClient } = renderIn(<RolesTab />);
    await screen.findByTestId('role-row-20');
    await openEdit('Vai Kho');
    type('Tên tiếng Việt', 'Vai Kho Mới');
    sameMoment = true;
    const writtenAt = Date.now();
    fireEvent.click(saveButton());
    await waitForSafe(
      () => screen.queryByTestId('role-row-20')?.textContent?.includes('Vai Kho Mới') === true,
      'GET sau ghi phải về',
    );
    expect(queryClient.getQueryState(ROLES_KEY)?.dataUpdatedAt).toBe(writtenAt);
    expectSafe(
      createButton().disabled && pageShows('nhưng chưa tải lại được danh sách.'),
      'Bằng mốc ghi thì chưa được mở khóa, phải cho tải lại',
    );
    sameMoment = false;
    const before = roleGets();
    fireEvent.click(screen.getByRole('button', { name: 'Tải lại' }));
    await waitForSafe(() => !createButton().disabled, 'Mới hơn mốc ghi thì phải mở khóa');
    expect(roleGets()).toBe(before + 1);
    expect(writes().length).toBe(1);
  });

  it.each([
    [403, 'tạo'],
    [404, 'tạo'],
    [403, 'sửa'],
    [404, 'sửa'],
  ] as const)(
    '08-S6b.1: GET /roles trả %i khi hộp %s đang mở thì đóng hộp, xóa cache và bảng, callback cũ không ghi, khóa Tạo đến khi đọc lại được',
    async (status, kind) => {
      let gets = 0;
      const pending = createDeferred<void>();
      const { writes } = mockRoles((method, path, serve) => {
        if (method !== 'GET' || path !== '/roles') return NOT_HANDLED;
        gets += 1;
        if (gets === 2) throw deniedError(status);
        return gets === 3 ? pending.promise.then(serve) : NOT_HANDLED;
      });
      const { queryClient } = renderIn(<RolesTab />);
      await screen.findByTestId('role-row-20');
      if (kind === 'tạo') {
        await openCreate();
      } else {
        await openEdit('Vai Kho');
      }
      type('Tên tiếng Việt', 'Nháp Bí Mật');
      const { onSubmit } = modalSpy.latest!;
      const payload = kind === 'tạo' ? createPayload() : editPayload();
      await act(() => queryClient.refetchQueries({ queryKey: ROLES_KEY }));
      await waitForSafe(noDialog, 'Nguồn bị từ chối thì phải đóng hộp');
      expectSafe(queryClient.getQueryData(ROLES_KEY) === undefined, 'Cache vai trò phải được xóa');
      expectSafe(
        !pageShows('Vai Kho') && !pageShows('Nháp Bí Mật') && !pageShows(RAW_CANARY),
        'Không được còn bảng, nhãn cũ hay nháp',
      );
      const submitOld = () =>
        act(async () => {
          onSubmit(payload);
          await Promise.resolve();
        });
      await submitOld();
      expectSafe(writes().length === 0, 'Callback cũ không được gửi lệnh ghi');
      expectSafe(createButton().disabled, 'Bị từ chối thì khóa nút Tạo');

      fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
      await waitForSafe(() => gets === 3, 'Thử lại phải gọi GET đúng một lần');
      await submitOld();
      expectSafe(
        writes().length === 0 && createButton().disabled && noDialog(),
        'Đang đọc lại thì vẫn khóa, callback cũ không được ghi',
      );
      await act(async () => {
        pending.resolve();
        await Promise.resolve();
      });
      await screen.findByTestId('role-row-20');
      await waitForSafe(() => !createButton().disabled, 'Đọc lại được thì mở nút Tạo');
      expect(gets).toBe(3);
      expectSafe(
        noDialog() && !pageShows('Nháp Bí Mật') && writes().length === 0,
        'Hộp và nháp cũ không được tự mở lại',
      );
    },
  );

  const SAVED_GENERIC = 'Đã lưu, nhưng chưa tải lại được danh sách vai trò.';

  /** Nguồn đã bị từ chối sau ghi. Bấm thử lại, giữ GET rồi cho lỗi 500, rồi đọc lại được. */
  async function expectNameStaysHidden(
    retryGate: PromiseWithResolvers<void>,
    writes: () => readonly unknown[],
  ): Promise<void> {
    const hidden = () => !pageShows('Vai Kho') && !pageShows('Vai Mới') && !pageShows(RAW_CANARY);
    await waitForSafe(
      () => noDialog() && pageShows(SAVED_GENERIC),
      'Phải phân biệt đã lưu với chưa tải lại được',
    );
    expectSafe(hidden(), 'Bị từ chối thì không được còn tên vai trò');
    fireEvent.click(screen.getByRole('button', { name: 'Tải lại' }));
    await waitForSafe(
      () => screen.queryByRole('button', { name: 'Thử lại' }) === null,
      'GET thử lại phải đang chờ',
    );
    expectSafe(hidden(), 'Đang thử lại thì tên vai trò không được hiện lại');
    await act(async () => {
      retryGate.reject(new ApiRequestError(500, 'INTERNAL_ERROR', RAW_CANARY));
      await Promise.resolve();
    });
    await waitForSafe(() => pageShows(SAVED_GENERIC), 'Thử lại lỗi thì vẫn báo đã lưu');
    expectSafe(
      hidden() && createButton().disabled,
      'Thử lại lỗi thì tên vai trò không được hiện lại',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Tải lại' }));
    await screen.findByTestId('role-row-20');
    await waitForSafe(() => !createButton().disabled, 'Đọc lại được thì mở nút Tạo');
    expectSafe(writes().length === 1, 'Thử lại không được gửi lại lệnh ghi');
  }

  /** Ghi xong thì GET bị từ chối, GET thử lại bị giữ, các GET sau đọc được. */
  function mockDeniedAfterWrite(denyGate: Promise<void>) {
    const retryGate = createDeferred<void>();
    let gets = 0;
    const api = mockRoles((method, path, serve) => {
      if (method !== 'GET' || path !== '/roles') return NOT_HANDLED;
      gets += 1;
      if (gets === 2) return denyGate.then(serve);
      return gets === 3 ? retryGate.promise.then(serve) : NOT_HANDLED;
    });
    return { ...api, retryGate };
  }

  it.each([403, 404] as const)(
    '08-S6b.2: ghi xong mà GET trả %i thì báo đã lưu không kèm tên, thử lại đang chờ hay lỗi 500 cũng không hiện lại tên',
    async (status) => {
      const denyGate = createDeferred<void>();
      const { writes, retryGate } = mockDeniedAfterWrite(denyGate.promise);
      renderIn(<RolesTab />);
      await screen.findByTestId('role-row-20');
      await openEdit('Vai Kho');
      type('Tên tiếng Việt', 'Vai Kho Mới');
      fireEvent.click(saveButton());
      await waitForSafe(noDialog, 'Lưu xong phải đóng hộp');
      await act(async () => {
        denyGate.reject(deniedError(status));
        await Promise.resolve();
      });
      await expectNameStaysHidden(retryGate, writes);
    },
  );

  it.each([
    [403, 'sửa', 'trước'],
    [404, 'sửa', 'trước'],
    [403, 'tạo', 'sau'],
    [404, 'tạo', 'sau'],
  ] as const)(
    '08-S6b.3: GET trả %i về trước, hàm lưu của hộp %s nhận kết quả %s khi màn dựng lại thì tên cũng không hiện lại',
    async (status, kind, order) => {
      const denyGate = createDeferred<void>();
      const saveGate = createDeferred<void>();
      const { writes, retryGate } = mockDeniedAfterWrite(denyGate.promise);
      const real = roleQueries.useRoleMutations;
      vi.spyOn(roleQueries, 'useRoleMutations').mockImplementation(() => {
        const handle = real();
        return {
          ...handle,
          create: (params) => handle.create(params).finally(() => saveGate.promise),
          update: (params) => handle.update(params).finally(() => saveGate.promise),
        };
      });
      const { queryClient } = renderIn(<RolesTab />);
      await screen.findByTestId('role-row-20');
      if (kind === 'tạo') {
        await openCreate();
        type('Mã', 'QL_MOI');
        type('Tên tiếng Việt', 'Vai Mới');
        type('Tên tiếng Anh', 'Vai Mới');
      } else {
        await openEdit('Vai Kho');
        type('Tên tiếng Việt', 'Vai Kho Mới');
      }
      fireEvent.click(saveButton());
      await waitForSafe(
        () => queryClient.getQueryState(ROLES_KEY)?.fetchStatus === 'fetching',
        'Ghi xong phải GET lại',
      );
      if (order === 'trước') {
        // Nhả kết quả ghi ngay lúc nguồn bị xóa, khi React chưa kịp dựng lại màn.
        queryClient.getQueryCache().subscribe((event) => {
          if (event.type === 'removed') saveGate.resolve();
        });
      }
      await act(async () => {
        denyGate.reject(deniedError(status));
        if (order === 'trước') await saveGate.promise;
        await Promise.resolve();
      });
      await waitForSafe(
        () => pageShows(SAVED_GENERIC),
        'Bị từ chối thì chỉ báo đã lưu, không kèm tên',
      );
      await act(async () => {
        saveGate.resolve();
        await Promise.resolve();
      });
      await expectNameStaysHidden(retryGate, writes);
    },
  );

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
    const pending = createDeferred<void>();
    const { writes } = mockRoles((method, path, serve) =>
      method === 'PUT' && path === '/roles/20' ? pending.promise.then(serve) : NOT_HANDLED,
    );
    const { queryClient, setShown } = renderIn(<RolesTab />);
    await screen.findByTestId('role-row-20');
    await openEdit('Vai Kho');
    type('Tên tiếng Việt', 'Vai Kho Mới');
    fireEvent.click(saveButton());
    await waitForSafe(() => writes().length === 1, 'Phải gửi PUT');
    expectSafe(writes()[0]!.body['name_vi'] === 'Vai Kho Mới', 'PUT phải mang tên vừa sửa');
    setShown(false);
    const [stations, candidates, users, user, teams, equipment, sla, audit] = seedK7Cache(
      queryClient,
      ME_ID,
    );
    await act(async () => {
      pending.resolve();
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

  it('08-S3b.5: callback đóng và tải bản mới của lượt trước không đụng hộp và xung đột của lượt sau', async () => {
    mockRoles((method) => {
      if (method === 'PUT') throw new ApiRequestError(409, 'STALE_VERSION', RAW_CANARY);
      return NOT_HANDLED;
    });
    renderIn(<RolesTab />);
    await screen.findByTestId('role-row-20');
    await openEdit('Vai Kho');
    const { onClose, onLatestLoaded } = modalSpy.latest!;
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Hủy' }));
    await waitForSafe(noDialog, 'Hộp phải đóng');
    await openEdit('Vai Kho');
    type('Tên tiếng Việt', 'Vai Kho Mới');
    fireEvent.click(saveButton());
    const hasConflict = () => pageShows(i18n.t('users:roles.form.conflict'));
    await waitForSafe(hasConflict, 'Cảnh dựng: lượt sau phải có xung đột');
    act(() => onLatestLoaded());
    expectSafe(
      hasConflict() && saveButton().disabled,
      'Callback cũ không được xóa xung đột của lượt sau',
    );
    act(() => onClose());
    expectSafe(
      !noDialog() && field('Tên tiếng Việt').value === 'Vai Kho Mới',
      'Callback cũ không được đóng hộp của lượt sau',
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
    await waitForSafe(
      () =>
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

  it.each([
    [403, 'tạo'],
    [404, 'tạo'],
    [403, 'sửa'],
    [404, 'sửa'],
  ] as const)(
    '08-S6b.4: GET trả %i, callback gửi của hộp %s chạy trước khi màn dựng lại thì hook ghi không được gọi',
    async (status, kind) => {
      const calls = spyWrites();
      let gets = 0;
      mockRoles((method, path) => {
        if (method !== 'GET' || path !== '/roles') return NOT_HANDLED;
        gets += 1;
        if (gets === 2) throw deniedError(status);
        return NOT_HANDLED;
      });
      const { queryClient } = renderIn(<RolesTab />);
      await screen.findByTestId('role-row-20');
      if (kind === 'tạo') {
        await openCreate();
      } else {
        await openEdit('Vai Kho');
      }
      const { onSubmit } = modalSpy.latest!;
      const payload = kind === 'tạo' ? createPayload() : editPayload();
      let wasDialogOpen = false;
      const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
        if (event.type === 'removed' && event.query.queryHash === hashKey(ROLES_KEY)) {
          wasDialogOpen = !noDialog();
          onSubmit(payload);
        }
      });
      await act(() => queryClient.refetchQueries({ queryKey: ROLES_KEY }));
      unsubscribe();
      expectSafe(wasDialogOpen, 'Callback phải chạy lúc hộp chưa kịp đóng');
      expectSafe(calls.mock.calls.length === 0, 'Callback cũ không được gọi hook ghi');
      await waitForSafe(noDialog, 'Nguồn bị từ chối thì phải đóng hộp');
    },
  );
});
