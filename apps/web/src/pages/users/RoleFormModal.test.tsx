import { MantineProvider } from '@mantine/core';
import { ApiRequestError } from '@vpm/api-client';
import type { Permission, RoleDto } from '@vpm/shared';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import { createDeferred } from '../../../test/helpers/deferred';
import { createTestQueryClient } from '../../../test/helpers/query';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import {
  adminSession,
  bodyHas,
  check,
  dialog,
  errorTextOf,
  field,
  ID_CANARY,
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
  type Handler,
} from '../../../test/helpers/users-form';
import i18n from '../../i18n';
import { vpmTheme } from '../../theme/theme';
import { RolesTab } from './RolesTab';

const ROLES_KEY = ['roles', 'listRoles', ME_ID];
const CALLER: Permission[] = ['user.manage', 'role.manage', 'customer.view', 'team.view'];
/** Có `sla.manage` mà người gọi không có. */
const KHO = role(20, 'QL_KHO', 'Vai Kho', ['customer.view', 'sla.manage']);
const SIGNER_ROLE = role(4, 'CUSTOMER_SIGNER', 'Vai Người Ký');

const VI_NAME = 'Tên tiếng Việt';
const EN_NAME = 'Tên tiếng Anh';
const VIEW_CUSTOMER = 'Xem khách hàng';
const MANAGE_SLA = 'Quản lý SLA và lịch làm việc';
const MANAGE_USER = 'Quản lý người dùng';

/** Giờ giả đứng yên, chỉ tăng khi GET trả về, để bản tải sau ghi luôn mới hơn mốc ghi. */
const advanceClock = () => vi.setSystemTime(Date.now() + 1);

/** Làm như máy chủ: lệch phiên bản thì 409, đúng thì lưu và chỉ tăng khi có trường đổi thật. */
function applyPut(current: RoleDto, body: Record<string, unknown>): RoleDto {
  const { base_version: baseVersion, ...rest } = body;
  if (baseVersion !== current.version) {
    throw new ApiRequestError(409, 'STALE_VERSION', RAW_CANARY, {
      current_version: ID_CANARY,
    });
  }
  const next = { ...current, ...rest };
  return JSON.stringify(next) === JSON.stringify(current)
    ? current
    : { ...next, version: current.version + 1 };
}

function mockRoles(handler?: Handler) {
  const store = new Map([KHO, SIGNER_ROLE].map((item) => [item.id, item]));
  const api = mockApi([], (method, path, body) => {
    const handled = handler ? handler(method, path, body) : NOT_HANDLED;
    if (handled !== NOT_HANDLED) return handled;
    if (method === 'GET' && path === '/roles') {
      advanceClock();
      return [...store.values()];
    }
    const id = Number(/^\/roles\/(\d+)$/.exec(path)?.[1]);
    if (method === 'PUT' && store.has(id)) {
      const next = applyPut(store.get(id)!, body);
      store.set(id, next);
      return next;
    }
    if (method === 'POST' && path === '/roles') {
      const created = { ...role(30, '', ''), ...body };
      store.set(30, created);
      return created;
    }
    return NOT_HANDLED;
  });
  return { ...api, store };
}

function renderRoles() {
  const queryClient = createTestQueryClient();
  const session = adminSession({ roles: ['QL_MAU'], permissions: CALLER });
  const Wrapper = session.createWrapper(queryClient);
  render(
    <MemoryRouter initialEntries={['/nguoi-dung']}>
      <I18nextProvider i18n={i18n}>
        <MantineProvider env="test" theme={vpmTheme}>
          <Wrapper>
            <RolesTab />
          </Wrapper>
        </MantineProvider>
      </I18nextProvider>
    </MemoryRouter>,
  );
  return queryClient;
}

async function clickReady(name: string): Promise<void> {
  const button = () => screen.queryByRole<HTMLButtonElement>('button', { name });
  await waitForSafe(() => button()?.disabled === false, 'Nút phải bấm được');
  fireEvent.click(button()!);
  expectSafe(!noDialog(), 'Hộp phải mở ngay khi bấm');
}

const openCreate = () => clickReady('Tạo vai trò');
const openEdit = (item: RoleDto) => clickReady(`Sửa vai trò ${item.name_vi}`);

function fillCreate(code = 'QL_MOI'): void {
  type('Mã', code);
  type(VI_NAME, 'Vai Mới');
  type(EN_NAME, 'New Role');
  fireEvent.click(check(VIEW_CUSTOMER));
}

const conflictText = () => i18n.t('users:roles.form.conflict');
const dialogButton = (name: string) =>
  within(dialog()).queryByRole<HTMLButtonElement>('button', { name });
const alertText = () =>
  within(dialog())
    .queryAllByRole('alert')
    .map((item) => item.textContent ?? '')
    .join(' ');

describe('AD-01 RoleFormModal', () => {
  setupUserForm();

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-20T08:00:00Z') });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('08-18.1: tạo vai trò gửi đúng bốn trường, đóng hộp, báo đã lưu và thấy dòng mới', async () => {
    const { writes } = mockRoles();
    renderRoles();
    await openCreate();
    expect(within(dialog()).getAllByRole('checkbox').length).toBe(18);
    fillCreate();
    fireEvent.click(saveButton());
    await waitForSafe(
      () => noDialog() && pageShows('Đã lưu vai trò "Vai Mới".'),
      'Phải báo đã lưu',
    );
    await screen.findByTestId('role-row-30');
    expect(writes().length).toBe(1);
    const { method, path, body } = writes()[0]!;
    expect(`${method} ${path}`).toBe('POST /roles');
    expectExactIdSet(
      Object.keys(body),
      ['code', 'name_vi', 'name_en', 'permissions'],
      'Khóa thân tạo vai trò',
    );
    expectSafe(
      body['code'] === 'QL_MOI' &&
        body['name_vi'] === 'Vai Mới' &&
        body['name_en'] === 'New Role' &&
        bodyHas(body, 'permissions', ['customer.view']),
      'Giá trị thân tạo vai trò phải đúng',
    );
  });

  it('#228 T01-10: hai quyền email có nhãn tiếng Việt và tiếng Anh', async () => {
    mockRoles();
    renderRoles();
    await openCreate();
    const labelsShown = (names: string[]) =>
      names.every(
        (name) =>
          within(dialog()).queryAllByRole('checkbox', { name: new RegExp(`^${name}`) }).length ===
          1,
      );
    expectSafe(
      labelsShown(['Xem và xử lý thư cảnh báo', 'Quản lý mẫu email và giám sát hộp thư']),
      'Hai quyền email phải có nhãn tiếng Việt',
    );
    await act(() => i18n.changeLanguage('en'));
    expectSafe(
      labelsShown([
        'View and handle alert emails',
        'Manage email templates and mailbox monitoring',
      ]),
      'Hai quyền email phải có nhãn tiếng Anh',
    );
  });

  it('08-18.2: sửa thêm một quyền và bỏ một quyền thì PUT đúng tập mới, giữ quyền người gọi thiếu', async () => {
    const { writes } = mockRoles();
    renderRoles();
    await openEdit(KHO);
    expectSafe(
      check(VIEW_CUSTOMER).checked && check(MANAGE_SLA).checked && !check(MANAGE_USER).checked,
      'Hộp phải hiện đúng quyền đang có',
    );
    fireEvent.click(check(MANAGE_USER));
    fireEvent.click(check(VIEW_CUSTOMER));
    fireEvent.click(saveButton());
    await waitForSafe(noDialog, 'Lưu xong phải đóng hộp');
    expect(writes().length).toBe(1);
    const { path, body } = writes()[0]!;
    expect(path).toBe('/roles/20');
    expectSafe(
      bodyHas(body, 'permissions', ['user.manage', 'sla.manage']),
      'PUT phải đúng tập quyền mới',
    );
    expectSafe(
      body['name_vi'] === 'Vai Kho' && body['base_version'] === 1 && !Object.hasOwn(body, 'code'),
      'PUT giữ tên, có phiên bản gốc, không có mã',
    );
  });

  it('08-18.3: quyền thiếu ở cả người gọi lẫn vai trò thì khóa và nêu lý do, quyền vai trò đang có thì không', async () => {
    mockRoles();
    renderRoles();
    await openEdit(KHO);
    expect(check('Xem nhật ký xác thực').disabled).toBe(true);
    expect(check(MANAGE_SLA).disabled).toBe(false);
    expect(check(VIEW_CUSTOMER).disabled).toBe(false);
    expectSafe(
      pageShows('Bạn không có quyền này nên không cấp được cho vai trò.'),
      'Mục bị khóa phải nêu lý do',
    );
    fireEvent.click(check(MANAGE_SLA));
    expectSafe(
      !check(MANAGE_SLA).checked && !check(MANAGE_SLA).disabled,
      'Bỏ chọn rồi vẫn chọn lại được quyền vai trò đang có',
    );
    fireEvent.click(dialogButton('Hủy')!);
    await openCreate();
    expect(check(MANAGE_SLA).disabled).toBe(true);
  });

  it('08-19.2: CUSTOMER_SIGNER đổi tên được, phần quyền khóa kèm chú thích, PUT gửi quyền rỗng', async () => {
    const { writes } = mockRoles();
    renderRoles();
    await openEdit(SIGNER_ROLE);
    expectSafe(
      within(dialog())
        .getAllByRole<HTMLInputElement>('checkbox')
        .every((item) => item.disabled && !item.checked),
      'Mọi quyền của người ký phải khóa',
    );
    expectSafe(
      pageShows('Vai trò Khách hàng ký xác nhận không được cấp quyền.'),
      'Phải nêu lý do khóa phần quyền',
    );
    type(VI_NAME, 'Người Ký Mới');
    fireEvent.click(saveButton());
    await waitForSafe(noDialog, 'Đổi tên người ký phải lưu được');
    const { body } = writes()[0]!;
    expectSafe(
      body['name_vi'] === 'Người Ký Mới' && bodyHas(body, 'permissions', []),
      'PUT người ký phải gửi tên mới và quyền rỗng',
    );
  });

  it('08-F4.6: mã sai mẫu, tên trống báo tại ô, không tự đổi sang chữ hoa, 0 POST', async () => {
    const { writes } = mockRoles();
    renderRoles();
    await openCreate();
    type('Mã', 'ql_moi');
    fireEvent.click(saveButton());
    expectSafe(
      errorTextOf('Mã').includes(i18n.t('users:roles.form.errors.code')) &&
        errorTextOf(VI_NAME).includes('Vui lòng nhập trường này.') &&
        errorTextOf(EN_NAME).includes('Vui lòng nhập trường này.'),
      'Lỗi phải hiện tại từng ô',
    );
    expectSafe(field('Mã').value === 'ql_moi', 'Không tự đổi mã người dùng nhập');
    expect(writes().length).toBe(0);
    type('Mã', 'QL_MOI');
    expectSafe(
      !errorTextOf('Mã').includes(i18n.t('users:roles.form.errors.code')),
      'Sửa ô nào thì bỏ lỗi ô đó',
    );
  });

  const ERRORS: readonly [string, number, 'create' | 'edit', string | null, object?][] = [
    ['CONFLICT', 409, 'create', 'Mã', { field: 'code' }],
    ['CONFLICT', 409, 'edit', null, { role_id: ID_CANARY }],
    ['FORBIDDEN', 403, 'create', null],
    ['FORBIDDEN', 403, 'edit', null],
    ['NOT_FOUND', 404, 'edit', null],
    ['ROLE_PROTECTED', 422, 'edit', null],
    ['RATE_LIMITED', 429, 'edit', null, { reason: 'LOCK_TIMEOUT' }],
  ];
  it.each(ERRORS)(
    '08-E2.1: %s (%i) khi %s hiện đúng chỗ %s, giữ nháp, mở lại nút, không lộ dữ liệu thô',
    async (code, status, kind, label, details) => {
      const { writes } = mockRoles((method) => {
        if (method !== 'GET') {
          throw new ApiRequestError(
            status,
            code,
            RAW_CANARY,
            details as Record<string, unknown> | undefined,
          );
        }
        return NOT_HANDLED;
      });
      renderRoles();
      if (kind === 'create') {
        await openCreate();
        fillCreate();
      } else {
        await openEdit(KHO);
        type(VI_NAME, 'Vai Mới');
      }
      fireEvent.click(saveButton());
      const messageKey = code === 'RATE_LIMITED' ? 'LOCK_TIMEOUT' : code;
      const expected = i18n.t(`errors:${messageKey}`);
      expectSafe(expected !== messageKey, 'Mã lỗi phải có bản dịch');
      await waitForSafe(() => pageShows(expected), 'Lỗi phải hiện');
      if (label === null) {
        expectSafe(alertText().includes(expected), 'Lỗi phải hiện ở thông báo chung');
      } else {
        expectSafe(errorTextOf(label).includes(expected), 'Lỗi phải hiện tại đúng ô');
        expectSafe(!alertText().includes(expected), 'Lỗi của ô không được ở thông báo chung');
      }
      expect(saveButton().disabled).toBe(false);
      expectSafe(
        field(VI_NAME).value === 'Vai Mới' && check(VIEW_CUSTOMER).checked,
        'Phải giữ nguyên nháp',
      );
      expectSafe(
        !pageShows(RAW_CANARY) && !pageShows(String(ID_CANARY)) && !pageShows(conflictText()),
        'Không được hiện dữ liệu thô hay câu xung đột phiên bản',
      );
      expect(writes().length).toBe(1);
      await act(() => i18n.changeLanguage('en'));
      expectSafe(
        pageShows(i18n.getFixedT('en')(`errors:${messageKey}`)),
        'Lỗi phải đổi theo ngôn ngữ',
      );
    },
  );

  it('08-S1b.1: GET nền mang về phiên bản mới thì nháp giữ nguyên, PUT vẫn gửi phiên bản lúc mở', async () => {
    const { writes, store } = mockRoles();
    const queryClient = renderRoles();
    await openEdit(KHO);
    type(VI_NAME, 'Nháp Của Tôi');
    fireEvent.click(check(MANAGE_USER));
    store.set(20, { ...KHO, name_vi: 'Tên Nơi Khác', permissions: [], version: 2 });
    await act(() => queryClient.refetchQueries({ queryKey: ROLES_KEY }));
    await waitForSafe(() => pageShows('Tên Nơi Khác'), 'Cảnh dựng: danh sách đã có bản mới');
    expectSafe(
      field(VI_NAME).value === 'Nháp Của Tôi' &&
        check(MANAGE_USER).checked &&
        check(MANAGE_SLA).checked &&
        !saveButton().disabled,
      'GET nền không được đụng nháp hay khóa Lưu',
    );
    fireEvent.click(saveButton());
    await waitForSafe(() => writes().length === 1, 'Phải gửi PUT');
    expect(writes()[0]!.body['base_version']).toBe(1);
  });

  it('08-S1b.2: GET nền lỗi 500 thì hộp và nháp còn nguyên, vẫn lưu được', async () => {
    let fail = false;
    const { writes } = mockRoles((method, path) => {
      if (method === 'GET' && path === '/roles' && fail) {
        throw new ApiRequestError(500, 'INTERNAL_ERROR', RAW_CANARY);
      }
      return NOT_HANDLED;
    });
    const queryClient = renderRoles();
    await openEdit(KHO);
    type(VI_NAME, 'Nháp Của Tôi');
    fail = true;
    await act(() => queryClient.refetchQueries({ queryKey: ROLES_KEY }));
    await waitForSafe(
      () => screen.queryByTestId('role-row-20') === null,
      'Cảnh dựng: danh sách phải báo lỗi',
    );
    expectSafe(
      !noDialog() && field(VI_NAME).value === 'Nháp Của Tôi' && !saveButton().disabled,
      'Danh sách lỗi không được gỡ hộp, xóa nháp hay khóa Lưu',
    );
    fail = false;
    fireEvent.click(saveButton());
    await waitForSafe(noDialog, 'Phải lưu được');
    expect(writes().length).toBe(1);
    expectSafe(writes()[0]!.body['name_vi'] === 'Nháp Của Tôi', 'PUT phải mang nháp');
  });

  it('08-S1b.3: danh sách đang tải nền vẫn mở được hộp, nháp dựng từ bản đang hiện', async () => {
    const pending = createDeferred<RoleDto[]>();
    let hold = false;
    mockRoles((method, path) =>
      method === 'GET' && path === '/roles' && hold ? pending.promise : NOT_HANDLED,
    );
    const queryClient = renderRoles();
    await screen.findByTestId('role-row-20');
    hold = true;
    act(() => void queryClient.invalidateQueries({ queryKey: ROLES_KEY }));
    expect(queryClient.getQueryState(ROLES_KEY)?.fetchStatus).toBe('fetching');
    await openEdit(KHO);
    expectSafe(
      field(VI_NAME).value === 'Vai Kho' && !saveButton().disabled,
      'Nháp phải dựng ngay từ bản đang hiện',
    );
    await act(async () => {
      pending.resolve([{ ...KHO, name_vi: 'Tên Nơi Khác', version: 2 }]);
      await Promise.resolve();
    });
    await waitForSafe(() => pageShows('Tên Nơi Khác'), 'Danh sách phải hiện bản mới');
    expectSafe(field(VI_NAME).value === 'Vai Kho', 'Bản về sau không được thay nháp');
  });

  /** Mở hộp, nơi khác lưu trên máy chủ, cache không bị đụng, rồi bấm Lưu. */
  async function submitStale(
    saved: Partial<RoleDto>,
    nextList: (call: number) => unknown = () => NOT_HANDLED,
  ) {
    let gets = 0;
    const api = mockRoles((method, path) => {
      if (method !== 'GET' || path !== '/roles') return NOT_HANDLED;
      gets += 1;
      return gets === 1 ? NOT_HANDLED : nextList(gets - 1);
    });
    renderRoles();
    await openEdit(KHO);
    type(EN_NAME, 'My Draft');
    api.store.set(20, { ...KHO, ...saved, version: 2 });
    fireEvent.click(saveButton());
    await waitForSafe(() => pageShows(conflictText()), 'Phải hiện câu xung đột');
    expect(api.writes().length).toBe(1);
    expectSafe(
      field(EN_NAME).value === 'My Draft' && saveButton().disabled,
      'Xung đột thì giữ nháp và khóa Lưu',
    );
    expectSafe(
      !pageShows(RAW_CANARY) && !pageShows(String(ID_CANARY)),
      'Không được hiện dữ liệu thô của lỗi',
    );
    return { ...api, listGets: () => gets };
  }

  it.each([
    ['tên', { name_vi: 'Tên Nơi Khác' }],
    ['quyền', { permissions: ['team.view'] }],
  ] as const)(
    '08-BM1b.1: nơi khác vừa đổi %s thì đúng 1 PUT, chờ bản mới, tải bản mới, sửa rồi lưu được',
    async (_label, saved) => {
      const pending = createDeferred<void>();
      const latest: RoleDto = {
        ...KHO,
        ...(saved as Partial<RoleDto>),
        version: 2,
      };
      const { writes } = await submitStale(saved as Partial<RoleDto>, (call) =>
        call === 1 ? pending.promise.then(() => [latest, SIGNER_ROLE]) : NOT_HANDLED,
      );
      expectSafe(
        dialogButton('Tải bản mới')?.disabled === true,
        'Bản mới chưa về thì phải khóa Tải bản mới',
      );
      await act(async () => {
        pending.resolve();
        await Promise.resolve();
      });
      await waitForSafe(
        () => dialogButton('Tải bản mới')?.disabled === false,
        'Bản mới về thì phải mở Tải bản mới',
      );
      expectSafe(field(EN_NAME).value === 'My Draft', 'Không tự thay nháp khi bản mới về');
      fireEvent.click(dialogButton('Tải bản mới')!);
      expectSafe(
        field(VI_NAME).value === latest.name_vi &&
          field(EN_NAME).value === KHO.name_en &&
          check(VIEW_CUSTOMER).checked === latest.permissions.includes('customer.view') &&
          check('Xem nhóm KTV').checked === latest.permissions.includes('team.view') &&
          !pageShows(conflictText()) &&
          !saveButton().disabled,
        'Nháp phải là bản mới, hết xung đột, mở lại Lưu',
      );
      expect(writes().length).toBe(1);

      type(EN_NAME, 'After Reload');
      fireEvent.click(saveButton());
      await waitForSafe(noDialog, 'Lưu lại trên bản mới phải thành công');
      expect(writes().length).toBe(2);
      const { body } = writes()[1]!;
      expect(body['base_version']).toBe(2);
      expectSafe(
        body['name_vi'] === latest.name_vi &&
          body['name_en'] === 'After Reload' &&
          bodyHas(body, 'permissions', latest.permissions),
        'PUT sau phải giữ thay đổi của nơi khác',
      );
    },
  );

  it('08-BM1b.2: GET sau 409 lỗi 500 thì giữ nháp, Tải lại chỉ gọi GET rồi mở Tải bản mới', async () => {
    const { writes, listGets } = await submitStale({ name_vi: 'Tên Nơi Khác' }, (call) => {
      if (call === 1) throw new ApiRequestError(500, 'INTERNAL_ERROR', RAW_CANARY);
      return NOT_HANDLED;
    });
    await waitForSafe(() => dialogButton('Tải lại') !== null, 'GET lỗi thì phải có Tải lại');
    expectSafe(
      field(EN_NAME).value === 'My Draft' && saveButton().disabled && !pageShows(RAW_CANARY),
      'GET lỗi vẫn giữ nháp, khóa Lưu',
    );
    const before = listGets();
    fireEvent.click(dialogButton('Tải lại')!);
    await waitForSafe(
      () => dialogButton('Tải bản mới')?.disabled === false,
      'Tải lại xong phải mở Tải bản mới',
    );
    expect(listGets()).toBe(before + 1);
    fireEvent.click(dialogButton('Tải bản mới')!);
    expectSafe(field(VI_NAME).value === 'Tên Nơi Khác', 'Nháp phải là bản mới');
    expect(writes().length).toBe(1);
  });

  it('08-BM1b.3: vai trò không còn trong danh sách thì báo rõ, chỉ còn Đóng', async () => {
    const { writes } = await submitStale({}, () => [SIGNER_ROLE]);
    await waitForSafe(
      () => pageShows('Vai trò này không còn trong danh sách đang xem.'),
      'Phải báo vai trò không còn',
    );
    expectSafe(
      dialogButton('Tải bản mới') === null &&
        dialogButton('Tải lại') === null &&
        saveButton().disabled,
      'Không còn bản ghi thì không cho tải hay lưu',
    );
    const close = within(dialog()).getAllByRole('button', { name: 'Đóng' });
    fireEvent.click(close[close.length - 1]!);
    await waitForSafe(noDialog, 'Phải đóng được hộp');
    expect(writes().length).toBe(1);
  });

  it('08-BM1b.4: câu xung đột, câu báo lỗi tải và nút đều đổi theo ngôn ngữ', async () => {
    await submitStale({ name_vi: 'Tên Nơi Khác' }, () => {
      throw new ApiRequestError(500, 'INTERNAL_ERROR', RAW_CANARY);
    });
    await waitForSafe(() => dialogButton('Tải lại') !== null, 'GET lỗi thì phải có Tải lại');
    const vietnamese = [conflictText(), i18n.t('users:roles.form.latestFailed')];
    await act(() => i18n.changeLanguage('en'));
    await waitFor(() => expect(dialogButton('Reload')).not.toBeNull());
    expectSafe(
      pageShows(conflictText()) && vietnamese.every((text) => !pageShows(text)),
      'Không được còn chữ của ngôn ngữ cũ',
    );
  });
});
