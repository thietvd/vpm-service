import type { Page as PwPage, Locator } from '@playwright/test';
import {
  PERMISSIONS,
  type AuditLogDto,
  type CreateRoleInput,
  type MeDto,
  type Page,
  type RoleDto,
  type UpdateRoleInput,
  type UserPreferenceDto,
} from '@vpm/shared';
import { expectExactIdSet, expectNoOverflowInPageAndDialogs, expectSafe } from '../helpers';
import { expect, test, type RealSession } from './fixture';
import { createAndLoginRoleUser, type ApiCallFn } from './teams.fixture';
import {
  blankPages,
  clickSafely,
  expectCount,
  expectEventually,
  expectMobileInputFont,
  expectState,
  expectText,
  fillField,
  fitsWidth,
  getUserViaApi,
  inViewportSafely,
  listRolesViaApi,
  maybeCaptureScreenshot,
  openEditDialog,
  openUsersPage,
  readChecked,
  readErrorCode,
  readInputValue,
  safely,
  scrollDialogToEnd,
  scrollSafely,
  searchUser,
  setCheckedSafely,
  setViewportAndWaitLayout,
  touchTargetsSafely,
  uniqueSuffix,
  VIEWPORTS,
  waitModalReady,
} from './users.fixture';

const VIEW_CUSTOMER = 'Xem khách hàng';
const VIEW_EQUIPMENT = 'Xem thiết bị';
const MANAGE_SLA = 'Quản lý SLA và lịch làm việc';

async function createRoleViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
  input: CreateRoleInput,
): Promise<RoleDto> {
  const res = await apiCall(session, 'POST', '/roles', { data: input });
  expect(res.status(), 'POST /roles phải trả 201').toBe(201);
  return (await res.json()) as RoleDto;
}

/** Không có GET /roles/:id, nên đọc một vai trò từ danh sách. */
async function getRoleViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
  match: (role: RoleDto) => boolean,
): Promise<RoleDto> {
  const role = (await listRolesViaApi(apiCall, session)).find(match);
  if (!role) {
    throw new Error('Không tìm thấy vai trò cần đọc');
  }
  return role;
}

function rolePutBody(role: RoleDto, patch: Partial<UpdateRoleInput> = {}): UpdateRoleInput {
  return {
    name_vi: role.name_vi,
    name_en: role.name_en,
    permissions: [...role.permissions],
    base_version: role.version,
    ...patch,
  };
}

async function expectMePermissions(
  apiCall: ApiCallFn,
  session: RealSession,
  expected: readonly string[],
): Promise<void> {
  const res = await apiCall(session, 'GET', '/me');
  expect(res.status(), 'GET /me phải trả 200').toBe(200);
  expectExactIdSet(((await res.json()) as MeDto).permissions, expected, 'Quyền trong /me');
}

async function openRolesTab(page: PwPage): Promise<void> {
  await clickSafely(page.getByRole('tab', { name: 'Vai trò', exact: true }), 'Thẻ Vai trò');
  await expectState(page.getByTestId('roles-total'), 'visible', 'Tổng số vai trò');
}

const roleEditButton = (page: PwPage, id: number): Locator =>
  page.getByTestId(`role-row-${id}`).getByRole('button');

async function openRoleDialog(page: PwPage, id: number): Promise<Locator> {
  await clickSafely(roleEditButton(page, id), 'Nút Sửa trên dòng vai trò');
  const dialog = page.getByRole('dialog');
  await waitModalReady(dialog);
  return dialog;
}

const permissionBox = (dialog: Locator, name: string): Locator =>
  dialog.getByTestId('role-permissions').getByRole('checkbox', { name, exact: true });

const saveIn = (dialog: Locator): Locator =>
  dialog.getByRole('button', { name: 'Lưu', exact: true });

test.describe('Real API E2E — AD-01 Vai trò', () => {
  // Ca hỏng thì Playwright chụp cây ARIA của trang còn mở vào error-context.md.
  test.afterEach(async ({ browser }) => {
    await Promise.all(browser.contexts().map(blankPages));
  });

  test('08-18, 08-20b: tạo vai trò, trùng mã giữ nháp, gán cho một người, sửa quyền thì /me và nhật ký đúng', async ({
    adminSession,
    apiCall,
    browser,
    loginSession,
    withLiveServers,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix();
    const code = `QL_${suffix.toUpperCase()}`;
    const holder = await createAndLoginRoleUser(browser, apiCall, loginSession, adminSession, {
      username: `giu.${suffix}`,
      full_name: `Người Giữ ${suffix}`,
      role_codes: ['ENG'],
      station_ids: [],
      all_stations: true,
    });
    try {
      const page = await adminSession.context.newPage();
      await withLiveServers(() => openUsersPage(page));
      await openRolesTab(page);
      await clickSafely(
        page.getByRole('button', { name: 'Tạo vai trò', exact: true }),
        'Tạo vai trò',
      );
      const dialog = page.getByRole('dialog');
      await waitModalReady(dialog);
      await fillField(dialog, 'Mã', 'COORD');
      await fillField(dialog, 'Tên tiếng Việt', `Vai Mới ${suffix}`);
      await fillField(dialog, 'Tên tiếng Anh', `New Role ${suffix}`);
      await setCheckedSafely(permissionBox(dialog, VIEW_CUSTOMER), true, VIEW_CUSTOMER);
      await setCheckedSafely(permissionBox(dialog, VIEW_EQUIPMENT), true, VIEW_EQUIPMENT);
      const duplicate = page.waitForResponse((res) => res.request().method() === 'POST');
      await clickSafely(saveIn(dialog), 'Lưu');
      expect((await duplicate).status(), 'Trùng mã phải trả 409').toBe(409);
      const codeInput = dialog.getByRole('textbox', { name: 'Mã', exact: true });
      await expectEventually(
        async () => (await codeInput.getAttribute('aria-invalid')) === 'true',
        'Lỗi trùng mã phải gắn vào ô mã',
      );
      const nameInput = dialog.getByRole('textbox', { name: 'Tên tiếng Việt', exact: true });
      expectSafe(
        (await readInputValue(nameInput, 'Tên tiếng Việt')) === `Vai Mới ${suffix}` &&
          (await readChecked(permissionBox(dialog, VIEW_CUSTOMER), VIEW_CUSTOMER)) &&
          (await readChecked(permissionBox(dialog, VIEW_EQUIPMENT), VIEW_EQUIPMENT)),
        'Phải giữ nháp sau lỗi 409',
      );
      await fillField(dialog, 'Mã', code);
      await clickSafely(saveIn(dialog), 'Lưu');
      await expectState(dialog, 'hidden', 'Hộp tạo');
      const created = await getRoleViaApi(apiCall, adminSession, (role) => role.code === code);
      expectExactIdSet(
        created.permissions,
        ['customer.view', 'equipment.view'],
        'Quyền sau khi tạo',
      );
      await expectState(page.getByTestId(`role-row-${created.id}`), 'visible', 'Dòng vai trò mới');

      // Gán ngay ở thẻ Người dùng.
      await clickSafely(page.getByRole('tab', { name: 'Người dùng', exact: true }), 'Người dùng');
      await searchUser(page, holder.user.username);
      const userDialog = await openEditDialog(page, holder.user.id);
      const roleBox = (name: string) =>
        userDialog.getByTestId('user-roles').getByRole('checkbox', { name, exact: true });
      const engineer = await getRoleViaApi(apiCall, adminSession, (role) => role.code === 'ENG');
      await setCheckedSafely(roleBox(created.name_vi), true, 'Vai trò vừa tạo');
      await setCheckedSafely(roleBox(engineer.name_vi), false, 'Vai trò kỹ thuật');
      await clickSafely(saveIn(userDialog), 'Lưu');
      await expectState(userDialog, 'hidden', 'Hộp sửa người dùng');
      const assigned = await getUserViaApi(apiCall, adminSession, holder.user.id);
      expectExactIdSet(assigned.roles, [code], 'Vai trò của người vừa gán');
      await expectMePermissions(apiCall, holder.session, ['customer.view', 'equipment.view']);

      // Thêm một quyền và bỏ một quyền.
      await openRolesTab(page);
      const edit = await openRoleDialog(page, created.id);
      await setCheckedSafely(permissionBox(edit, MANAGE_SLA), true, MANAGE_SLA);
      await setCheckedSafely(permissionBox(edit, VIEW_CUSTOMER), false, VIEW_CUSTOMER);
      await clickSafely(saveIn(edit), 'Lưu');
      await expectState(edit, 'hidden', 'Hộp sửa vai trò');
      const updated = await getRoleViaApi(apiCall, adminSession, (role) => role.id === created.id);
      expectExactIdSet(updated.permissions, ['equipment.view', 'sla.manage'], 'Quyền sau khi sửa');
      expectSafe(
        updated.code === code &&
          updated.name_vi === created.name_vi &&
          updated.name_en === created.name_en &&
          updated.version === created.version + 1,
        'Sửa quyền phải giữ mã, hai tên và tăng phiên bản đúng một',
      );
      await expectMePermissions(apiCall, holder.session, ['equipment.view', 'sla.manage']);

      const auditRes = await apiCall(
        adminSession,
        'GET',
        `/audit?entity=role&entity_id=${created.id}&page=1&page_size=200`,
      );
      expect(auditRes.status(), 'GET /audit phải trả 200').toBe(200);
      const changes = ((await auditRes.json()) as Page<AuditLogDto>).items.filter(
        (row) => row.field === 'permissions' && row.old_value !== null,
      );
      expect(changes.length, 'Phải có đúng một dòng nhật ký đổi quyền').toBe(1);
      const [change] = changes;
      expectSafe(
        change?.entity === 'role' &&
          change.entity_id === String(created.id) &&
          change.user_id === adminSession.me.id,
        'Nhật ký phải đúng vai trò và người sửa',
      );
      const listOf = (value: string | null | undefined) =>
        safely(
          () => Promise.resolve(JSON.parse(value ?? '') as string[]),
          'Nhật ký quyền phải là danh sách',
        );
      expectExactIdSet(
        await listOf(change?.old_value),
        ['customer.view', 'equipment.view'],
        'Quyền trước trong nhật ký',
      );
      expectExactIdSet(
        await listOf(change?.new_value),
        ['equipment.view', 'sla.manage'],
        'Quyền sau trong nhật ký',
      );
      await page.close();
    } finally {
      await holder.close();
    }
  });

  test('08-19: ADMIN khóa Sửa, CUSTOMER_SIGNER đổi tên được trên màn, API chặn vai trò được bảo vệ', async ({
    adminSession,
    apiCall,
    withLiveServers,
  }) => {
    const suffix = uniqueSuffix();
    const admin = await getRoleViaApi(apiCall, adminSession, (role) => role.code === 'ADMIN');
    const signer = await getRoleViaApi(
      apiCall,
      adminSession,
      (role) => role.code === 'CUSTOMER_SIGNER',
    );
    const page = await adminSession.context.newPage();
    await withLiveServers(() => openUsersPage(page));
    await openRolesTab(page);
    await expectState(roleEditButton(page, signer.id), 'enabled', 'Nút Sửa của người ký');
    await expectState(roleEditButton(page, admin.id), 'disabled', 'Nút Sửa của ADMIN');
    await expectState(
      page.getByTestId(`role-row-${admin.id}`).getByText('Vai trò được bảo vệ', { exact: true }),
      'visible',
      'Chú thích vai trò được bảo vệ',
    );
    const dialog = await openRoleDialog(page, signer.id);
    await expectState(permissionBox(dialog, VIEW_CUSTOMER), 'disabled', VIEW_CUSTOMER);
    await fillField(dialog, 'Tên tiếng Việt', `Người Ký ${suffix}`);
    const put = page.waitForRequest((req) => req.method() === 'PUT');
    await clickSafely(saveIn(dialog), 'Lưu');
    const body = (await put).postDataJSON() as UpdateRoleInput;
    expectSafe(
      Array.isArray(body.permissions) && body.permissions.length === 0,
      'PUT người ký phải gửi quyền rỗng',
    );
    await expectState(dialog, 'hidden', 'Hộp sửa vai trò');
    const renamed = await getRoleViaApi(apiCall, adminSession, (role) => role.id === signer.id);
    expectSafe(
      renamed.name_vi === `Người Ký ${suffix}` && renamed.permissions.length === 0,
      'Tên người ký phải đổi, quyền vẫn rỗng',
    );
    await page.close();

    // [Hồi quy] API chặn vai trò được bảo vệ, dữ liệu không đổi.
    const before = JSON.stringify(await listRolesViaApi(apiCall, adminSession));
    const attempts = [
      { id: admin.id, data: rolePutBody(admin, { name_vi: `Quản Trị ${suffix}` }) },
      { id: signer.id, data: rolePutBody(renamed, { permissions: ['customer.view'] }) },
    ];
    for (const { id, data } of attempts) {
      const res = await apiCall(adminSession, 'PUT', `/roles/${id}`, { data });
      expect(res.status(), 'Vai trò được bảo vệ phải trả 422').toBe(422);
      expect(await readErrorCode(res)).toBe('ROLE_PROTECTED');
    }
    expectSafe(
      JSON.stringify(await listRolesViaApi(apiCall, adminSession)) === before,
      'Bị từ chối thì dữ liệu vai trò phải giữ nguyên',
    );
  });

  test('08-2b, 08-4b [Hồi quy]: phiên APP không ghi được vai trò, người không phải ADMIN không vượt quyền', async ({
    adminSession,
    apiCall,
    loginWithPermissions,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix().toUpperCase();
    const target = await createRoleViaApi(apiCall, adminSession, {
      code: `DICH_${suffix}`,
      name_vi: `Đích ${suffix}`,
      name_en: `Target ${suffix}`,
      permissions: ['customer.view', 'sla.manage'],
    });
    const newRole = (permissions: CreateRoleInput['permissions']): CreateRoleInput => ({
      code: `MOI_${suffix}`,
      name_vi: `Mới ${suffix}`,
      name_en: `New ${suffix}`,
      permissions,
    });
    const app = await loginWithPermissions({
      permissions: ['role.manage', 'customer.view'],
      clientType: 'APP',
    });
    const manager = await loginWithPermissions({ permissions: ['role.manage', 'customer.view'] });
    const own = await getRoleViaApi(
      apiCall,
      adminSession,
      (role) => role.code === manager.me.roles[0],
    );

    const before = JSON.stringify(await listRolesViaApi(apiCall, adminSession));
    const rejected = [
      {
        code: 'WEB_SESSION_REQUIRED',
        call: () => apiCall(app, 'POST', '/roles', { data: newRole([]) }),
      },
      {
        code: 'WEB_SESSION_REQUIRED',
        call: () => apiCall(app, 'PUT', `/roles/${target.id}`, { data: rolePutBody(target) }),
      },
      {
        code: 'FORBIDDEN',
        call: () => apiCall(manager, 'POST', '/roles', { data: newRole(['audit.view']) }),
      },
      {
        code: 'FORBIDDEN',
        call: () =>
          apiCall(manager, 'PUT', `/roles/${target.id}`, {
            data: rolePutBody(target, { permissions: [...target.permissions, 'audit.view'] }),
          }),
      },
      {
        code: 'FORBIDDEN',
        call: () =>
          apiCall(manager, 'PUT', `/roles/${own.id}`, {
            data: rolePutBody(own, { name_vi: `Tự Sửa ${suffix}` }),
          }),
      },
    ];
    for (const { code, call } of rejected) {
      const res = await call();
      expect(res.status(), 'Lệnh ghi vượt quyền phải trả 403').toBe(403);
      expect(await readErrorCode(res)).toBe(code);
    }
    expectSafe(
      JSON.stringify(await listRolesViaApi(apiCall, adminSession)) === before,
      'Bị từ chối thì dữ liệu vai trò phải giữ nguyên',
    );

    // Quyền vai trò đang có mà người gọi thiếu thì được giữ lại.
    const kept = await apiCall(manager, 'PUT', `/roles/${target.id}`, {
      data: rolePutBody(target, { name_vi: `Đích Mới ${suffix}` }),
    });
    expect(kept.status(), 'Giữ quyền đang có phải lưu được').toBe(200);
    expectExactIdSet(
      ((await kept.json()) as RoleDto).permissions,
      ['customer.view', 'sla.manage'],
      'Quyền được giữ lại',
    );
  });

  test('08-13b: lưu cột ở thẻ Vai trò giữ cột và bộ lọc của thẻ Người dùng sau tải lại', async ({
    apiCall,
    loginWithPermissions,
    withLiveServers,
  }) => {
    const session = await loginWithPermissions({ permissions: ['user.manage', 'role.manage'] });
    // Lọc theo vai trò của chính mình, để danh sách người luôn có ít nhất một dòng.
    const ownRole = session.me.roles[0]!;
    const seeded = await apiCall(session, 'PUT', '/me/preferences', {
      data: {
        screen_code: 'AD-01',
        columns_json: ['users.username', 'users.roles', 'roles.code', 'roles.updated_at'],
        filters_json: { locked: false, role: ownRole },
      },
    });
    expect(seeded.status(), 'Dựng tùy chọn phải thành công').toBe(200);
    const page = await session.context.newPage();
    await withLiveServers(() => openUsersPage(page));
    await openRolesTab(page);
    const header = (name: string) => page.getByRole('columnheader', { name, exact: true });
    await expectCount(header('Mã'), 1, 'Cột mã');
    await expectCount(header('Số quyền'), 0, 'Cột số quyền');
    await clickSafely(
      page.getByRole('button', { name: 'Cột hiển thị', exact: true }),
      'Cột hiển thị',
    );
    const prefs = page.getByRole('dialog');
    await waitModalReady(prefs);
    await setCheckedSafely(
      prefs.getByRole('checkbox', { name: 'Mã', exact: true }),
      false,
      'Cột mã',
    );
    await clickSafely(
      prefs.getByRole('button', { name: 'Lưu tùy chọn', exact: true }),
      'Lưu tùy chọn',
    );
    await expectState(prefs, 'hidden', 'Hộp tùy chọn cột');

    const res = await apiCall(session, 'GET', '/me/preferences?screen_code=AD-01');
    expect(res.status()).toBe(200);
    const stored = (await res.json()) as UserPreferenceDto;
    expectExactIdSet(
      stored.columns_json ?? [],
      ['users.username', 'users.roles', 'roles.updated_at'],
      'Cột đã lưu',
    );
    const filters = stored.filters_json ?? {};
    expectExactIdSet(Object.keys(filters), ['locked', 'role'], 'Khóa bộ lọc đã lưu');
    expectSafe(
      filters['locked'] === false && filters['role'] === ownRole,
      'Bộ lọc của thẻ Người dùng phải còn nguyên',
    );

    const listed = page.waitForRequest((req) => new URL(req.url()).pathname === '/api/v1/users');
    await withLiveServers(() => page.reload());
    const params = new URL((await listed).url()).searchParams;
    expect(params.get('locked')).toBe('false');
    expectSafe(params.get('role') === ownRole, 'Bộ lọc vai trò phải còn sau tải lại');
    await expectState(page.getByTestId('users-total'), 'visible', 'Tổng số người dùng');
    await expectCount(header('Tên đăng nhập'), 1, 'Cột tên đăng nhập');
    await expectCount(header('Trạm'), 0, 'Cột trạm');
    await openRolesTab(page);
    await expectCount(header('Cập nhật lúc'), 1, 'Cột cập nhật');
    await expectCount(header('Mã'), 0, 'Cột mã');
    await page.close();
  });

  test('08-BM1b: nơi khác đổi tên và quyền trong lúc hộp đang mở thì cảnh báo, tải bản mới rồi lưu giữ cả hai', async ({
    adminSession,
    apiCall,
    browser,
    loginSession,
    withLiveServers,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix();
    const role = await createRoleViaApi(apiCall, adminSession, {
      code: `PB_${suffix.toUpperCase()}`,
      name_vi: `Phiên Bản ${suffix}`,
      name_en: `Version ${suffix}`,
      permissions: ['customer.view'],
    });
    // Người B ở nơi khác: tài khoản và phiên đăng nhập riêng, không dùng chung với trang của A.
    const other = await createAndLoginRoleUser(browser, apiCall, loginSession, adminSession, {
      username: `quantri.b.${suffix}`,
      full_name: `Quản Trị B ${suffix}`,
      role_codes: ['ADMIN'],
      station_ids: [],
      all_stations: true,
    });
    try {
      const page = await adminSession.context.newPage();
      await withLiveServers(() => openUsersPage(page));
      await openRolesTab(page);
      const dialog = await openRoleDialog(page, role.id);
      const loadLatest = dialog.getByRole('button', { name: 'Tải bản mới', exact: true });

      const changed = await apiCall(other.session, 'PUT', `/roles/${role.id}`, {
        data: rolePutBody(role, {
          name_vi: `Nơi Khác ${suffix}`,
          permissions: ['equipment.view'],
        }),
      });
      expect(changed.status()).toBe(200);
      const saved = await getRoleViaApi(apiCall, adminSession, (item) => item.id === role.id);
      expect(saved.version).toBe(role.version + 1);

      await fillField(dialog, 'Tên tiếng Anh', `Old Draft ${suffix}`);
      const stale = page.waitForResponse((res) => res.request().method() === 'PUT');
      await clickSafely(saveIn(dialog), 'Lưu');
      expect((await stale).status(), 'Lưu trên bản cũ phải trả 409').toBe(409);
      await expectState(loadLatest, 'enabled', 'Tải bản mới');
      await expectState(saveIn(dialog), 'disabled', 'Lưu');
      expectSafe(
        (await readInputValue(
          dialog.getByRole('textbox', { name: 'Tên tiếng Anh', exact: true }),
          'Tên tiếng Anh',
        )) === `Old Draft ${suffix}` &&
          (await readChecked(permissionBox(dialog, VIEW_CUSTOMER), VIEW_CUSTOMER)),
        'Phải giữ nguyên nháp khi có xung đột',
      );
      const untouched = await getRoleViaApi(apiCall, adminSession, (item) => item.id === role.id);
      expectSafe(
        JSON.stringify(untouched) === JSON.stringify(saved),
        'Lần lưu bị từ chối không được ghi đè thay đổi của nơi khác',
      );

      await clickSafely(loadLatest, 'Tải bản mới');
      await expectState(loadLatest, 'hidden', 'Tải bản mới');
      await expectState(permissionBox(dialog, VIEW_EQUIPMENT), 'checked', VIEW_EQUIPMENT);
      await expectState(permissionBox(dialog, VIEW_CUSTOMER), 'unchecked', VIEW_CUSTOMER);
      await fillField(dialog, 'Tên tiếng Anh', `Latest ${suffix}`);
      await clickSafely(saveIn(dialog), 'Lưu');
      await expectState(dialog, 'hidden', 'Hộp sửa vai trò');
      const both = await getRoleViaApi(apiCall, adminSession, (item) => item.id === role.id);
      expectExactIdSet(both.permissions, ['equipment.view'], 'Quyền của nơi khác');
      expectSafe(
        both.name_vi === `Nơi Khác ${suffix}` &&
          both.name_en === `Latest ${suffix}` &&
          both.version === saved.version + 1,
        'Phải có cả hai thay đổi và phiên bản tăng một',
      );
      await page.close();
    } finally {
      await other.close();
    }
  });

  test('08-22b [Bố cục]: thẻ Vai trò, hộp tạo và hộp sửa đủ 16 quyền ở bốn khổ', async ({
    adminSession,
    apiCall,
    withLiveServers,
  }) => {
    test.setTimeout(240_000);
    const suffix = uniqueSuffix().toUpperCase();
    const full = await createRoleViaApi(apiCall, adminSession, {
      code: `DU_QUYEN_${suffix}`,
      name_vi: `Đủ Quyền ${suffix}`,
      name_en: `Every Permission ${suffix}`,
      permissions: [...PERMISSIONS],
    });
    // Tên dài 200 ký tự liền nhau, để đo dòng trên điện thoại.
    const long = await createRoleViaApi(apiCall, adminSession, {
      code: `TEN_DAI_${suffix}`,
      name_vi: 'N'.repeat(200),
      name_en: 'N'.repeat(200),
      permissions: [],
    });
    const signer = await getRoleViaApi(
      apiCall,
      adminSession,
      (role) => role.code === 'CUSTOMER_SIGNER',
    );
    const page = await adminSession.context.newPage();
    await withLiveServers(() => openUsersPage(page));
    await openRolesTab(page);
    const dialog = page.getByRole('dialog');
    const boxes = dialog.getByTestId('role-permissions').getByRole('checkbox');

    const checkDialog = async (mobile: boolean) => {
      await expectCount(boxes, PERMISSIONS.length, 'Danh sách quyền');
      await expectNoOverflowInPageAndDialogs(page);
      await scrollSafely(boxes.last(), 'Quyền cuối');
      await inViewportSafely(page, boxes.last(), 'Quyền cuối');
      const submit = dialog.locator('button[type="submit"]');
      await scrollSafely(submit, 'Nút Lưu');
      await inViewportSafely(page, submit, 'Nút Lưu');
      if (mobile) {
        await touchTargetsSafely(dialog, 'Hộp vai trò');
        await expectMobileInputFont(dialog);
      }
    };
    const cancel = async (label: string) => {
      await clickSafely(dialog.getByRole('button', { name: label, exact: true }), label);
      await expectState(dialog, 'hidden', 'Hộp');
    };
    const captureAt = (language: string, width: number, height: number) => (name: string) =>
      width === 1440 || width === 390
        ? maybeCaptureScreenshot(page, `ad01-${name}-${language}-${width}x${height}.png`)
        : Promise.resolve();

    for (const { width, height, mobile } of VIEWPORTS) {
      await setViewportAndWaitLayout(page, width, height);
      await expectNoOverflowInPageAndDialogs(page);
      const row = page.getByTestId(`role-row-${long.id}`);
      await scrollSafely(row, 'Dòng tên dài');
      if (mobile) {
        await touchTargetsSafely(page.getByRole('main'), 'Thẻ Vai trò');
        const fits = await fitsWidth(row, 'Dòng tên dài');
        expectSafe(fits, 'Tên dài phải xuống dòng trong thẻ');
      }

      await clickSafely(
        page.getByRole('button', { name: 'Tạo vai trò', exact: true }),
        'Tạo vai trò',
      );
      await waitModalReady(dialog);
      await checkDialog(mobile);
      await cancel('Hủy');

      await openRoleDialog(page, full.id);
      await expectEventually(
        async () =>
          (await dialog
            .getByTestId('role-permissions')
            .getByRole('checkbox', { checked: true })
            .count()) === PERMISSIONS.length,
        'Hộp sửa phải chọn sẵn đủ 16 quyền',
      );
      await checkDialog(mobile);
      await cancel('Hủy');

      await openRoleDialog(page, signer.id);
      await checkDialog(mobile);
      await cancel('Hủy');
    }

    // Báo đã lưu với tên dài không được tràn trang.
    await openRoleDialog(page, long.id);
    await fillField(dialog, 'Tên tiếng Anh', 'M'.repeat(200));
    await clickSafely(saveIn(dialog), 'Lưu');
    await expectState(dialog, 'hidden', 'Hộp sửa vai trò');
    const status = page.getByRole('main').getByRole('status');
    await expectState(status, 'visible', 'Thông báo đã lưu');
    const noticeFits = await fitsWidth(status, 'Thông báo đã lưu');
    expectSafe(noticeFits, 'Tên dài phải xuống dòng trong thông báo');
    await expectNoOverflowInPageAndDialogs(page);

    // Ảnh: đặt lại tên ngắn, rồi chụp bản vi và en.
    const current = await getRoleViaApi(apiCall, adminSession, (role) => role.id === long.id);
    const shortened = await apiCall(adminSession, 'PUT', `/roles/${long.id}`, {
      data: rolePutBody(current, { name_vi: `Kho Mẫu ${suffix}`, name_en: `Sample ${suffix}` }),
    });
    expect(shortened.status()).toBe(200);
    const { me } = adminSession;
    const texts = {
      vi: {
        heading: 'Người dùng và vai trò',
        tab: 'Vai trò',
        create: 'Tạo vai trò',
        cancel: 'Hủy',
      },
      en: { heading: 'Users and roles', tab: 'Roles', create: 'Create role', cancel: 'Cancel' },
    } as const;
    for (const language of ['vi', 'en'] as const) {
      const text = texts[language];
      const changed = await apiCall(adminSession, 'PUT', '/me', {
        data: { full_name: me.full_name, email: me.email, phone: me.phone, locale: language },
      });
      expect(changed.status()).toBe(200);
      await withLiveServers(() => page.reload());
      await expectText(page.getByRole('heading', { level: 1 }), text.heading, 'Tiêu đề trang');
      await clickSafely(page.getByRole('tab', { name: text.tab, exact: true }), 'Thẻ Vai trò');
      await expectState(page.getByTestId(`role-row-${signer.id}`), 'visible', 'Dòng người ký');
      for (const { width, height } of [VIEWPORTS[0], VIEWPORTS[2]]) {
        await setViewportAndWaitLayout(page, width, height);
        const capture = captureAt(language, width, height);
        await safely(() => page.evaluate(() => window.scrollTo(0, 0)), 'Không cuộn được trang');
        await expectNoOverflowInPageAndDialogs(page);
        await capture('vai-tro-danh-sach');
        await clickSafely(page.getByRole('button', { name: text.create, exact: true }), 'Tạo');
        await waitModalReady(dialog);
        await expectNoOverflowInPageAndDialogs(page);
        await capture('vai-tro-tao');
        await cancel(text.cancel);
        await openRoleDialog(page, signer.id);
        await expectNoOverflowInPageAndDialogs(page);
        await capture('vai-tro-nguoi-ky');
        await scrollDialogToEnd(dialog);
        await capture('vai-tro-nguoi-ky-cuoi');
        await cancel(text.cancel);
      }
    }
    await page.close();
  });
});
