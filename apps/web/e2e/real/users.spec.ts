import type { Page, RoleDto, UserDto, UserPreferenceDto } from '@vpm/shared';
import {
  expectExactIdSet,
  expectNoOverflowInPageAndDialogs,
  expectSafe,
  expectUiIdsMatchApi,
} from '../helpers';
import { createCustomer } from './audit.fixture';
import { expect, test, WEB_ORIGIN } from './fixture';
import {
  createAndLoginRoleUser,
  createFourLevelStationTree,
  createTeamViaApi,
  createUserViaApi,
} from './teams.fixture';
import {
  blankPages,
  clickSafely,
  closeSafely,
  createBranchViaApi,
  expectCount,
  expectEventually,
  expectMobileInputFont,
  expectPath,
  expectRejectedUnchanged,
  expectState,
  expectTempPasswordGone,
  expectText,
  fillField,
  findUserViaApi,
  fitsWidth,
  getUserViaApi,
  inViewportSafely,
  listCustomersPage,
  listUserAudit,
  loginAndChangeOnScreen,
  maybeCaptureScreenshot,
  newPassword,
  openEditDialog,
  openUsersPage,
  pageKeepsText,
  pickOption,
  putBodyOf,
  readErrorCode,
  readChecked,
  readInputValue,
  readRowIds,
  readTempPassword,
  roleNameOf,
  rowButton,
  safely,
  sameUserExcept,
  scrollDialogToEnd,
  scrollSafely,
  searchUser,
  setCheckedSafely,
  setViewportAndWaitLayout,
  takeTempPassword,
  touchTargetsSafely,
  trackGets,
  uniqueSuffix,
  VIEWPORTS,
  waitModalReady,
} from './users.fixture';

test.describe('Real API E2E — AD-01 Người dùng', () => {
  // Ca hỏng thì Playwright chụp cây ARIA của trang còn mở vào error-context.md.
  test.afterEach(async ({ browser }) => {
    await Promise.all(browser.contexts().map(blankPages));
  });

  test('08-8, 08-20a, 08-5: tạo người nội bộ trên màn, trùng tên giữ nháp, chỉ sửa tên giữ mọi liên kết, ADMIN luôn tất cả trạm', async ({
    adminSession,
    apiCall,
    withLiveServers,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const roleName = await roleNameOf(apiCall, adminSession);
    const lead = await createUserViaApi(apiCall, adminSession, {
      username: `lead.${suffix}`,
      full_name: `Trưởng Nhóm ${suffix}`,
      role_codes: ['TEAM_LEAD'],
      station_ids: [tree.level2.id],
      all_stations: false,
    });
    const team = await createTeamViaApi(apiCall, adminSession, {
      station_id: tree.level4.id,
      name: `Nhóm Tầng 4 ${suffix}`,
      lead_user_id: lead.user.id,
      active: true,
    });

    const page = await adminSession.context.newPage();
    await withLiveServers(() => openUsersPage(page));
    await clickSafely(
      page.getByRole('button', { name: 'Tạo người dùng', exact: true }),
      'Tạo người dùng',
    );
    const dialog = page.getByRole('dialog');
    await waitModalReady(dialog);
    const email = `ktv.${suffix}@example.com`;
    const username = dialog.getByRole('textbox', { name: 'Tên đăng nhập', exact: true });
    const duplicate = page.waitForResponse(
      (res) => res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/v1/users',
    );
    await fillField(dialog, 'Tên đăng nhập', lead.user.username);
    await fillField(dialog, 'Họ và tên', `KTV ${suffix}`);
    await fillField(dialog, 'Email', email);
    await fillField(dialog, 'Số điện thoại', '0900000003');
    for (const code of ['ENG', 'TEAM_LEAD']) {
      await setCheckedSafely(
        dialog.getByRole('checkbox', { name: roleName(code) }),
        true,
        'Vai trò',
      );
    }
    await setCheckedSafely(
      dialog.getByRole('checkbox', { name: tree.level2.name, exact: true }),
      true,
      'Trạm',
    );
    await pickOption(page, dialog, 'Nhóm KTV', `${team.name} – ${tree.level4.name}`);
    const save = dialog.getByRole('button', { name: 'Lưu', exact: true });
    await clickSafely(save, 'Lưu');
    expect((await duplicate).status(), 'Trùng tên đăng nhập phải trả 409').toBe(409);
    await expectEventually(
      async () => (await username.getAttribute('aria-invalid')) === 'true',
      'Lỗi trùng tên phải gắn vào ô tên đăng nhập',
    );
    const kept: readonly [string, string][] = [
      ['Tên đăng nhập', lead.user.username],
      ['Họ và tên', `KTV ${suffix}`],
      ['Email', email],
      ['Số điện thoại', '0900000003'],
    ];
    for (const [label, value] of kept) {
      const input = dialog.getByRole('textbox', { name: label, exact: true });
      expectSafe(
        (await readInputValue(input, label)) === value,
        'Ô đã nhập phải còn nguyên sau lỗi 409',
      );
    }
    for (const label of [roleName('ENG'), roleName('TEAM_LEAD'), tree.level2.name]) {
      expectSafe(
        await readChecked(dialog.getByRole('checkbox', { name: label }), 'Vai trò hoặc trạm'),
        'Vai trò và trạm đã chọn phải còn sau lỗi 409',
      );
    }
    expectSafe(
      (await readInputValue(
        dialog.getByRole('combobox', { name: 'Nhóm KTV', exact: true }),
        'Nhóm KTV',
      )) === `${team.name} – ${tree.level4.name}`,
      'Nhóm đã chọn phải còn sau lỗi 409',
    );
    await expectState(save, 'enabled', 'Lưu');
    await fillField(dialog, 'Tên đăng nhập', `ktv.${suffix}`);
    await clickSafely(save, 'Lưu');
    await takeTempPassword(page);

    const created = await findUserViaApi(apiCall, adminSession, `ktv.${suffix}`);
    const before = await getUserViaApi(apiCall, adminSession, created.id);
    expectExactIdSet(before.roles, ['ENG', 'TEAM_LEAD'], 'Vai trò sau tạo');
    expectExactIdSet(before.station_ids, [tree.level2.id], 'Chỉ đúng một trạm cha');
    expectSafe(
      before.team_id === team.id && before.email === email && before.phone === '0900000003',
      'Nhóm, email, điện thoại sau tạo phải đúng',
    );

    await withLiveServers(() => page.reload());
    await searchUser(page, `ktv.${suffix}`);
    const edit = await openEditDialog(page, created.id);
    await fillField(edit, 'Họ và tên', `KTV Sửa ${suffix}`);
    const putPromise = page.waitForRequest((req) => req.method() === 'PUT');
    await clickSafely(edit.getByRole('button', { name: 'Lưu', exact: true }), 'Lưu');
    const body = (await putPromise).postDataJSON() as Record<string, unknown>;
    expectSafe(
      !Object.hasOwn(body, 'team_id') && !Object.hasOwn(body, 'branch_ids'),
      'PUT không được có khóa team_id, branch_ids',
    );
    expectExactIdSet(body['station_ids'] as number[], [tree.level2.id], 'Trạm trong thân PUT');
    await expectState(edit, 'hidden', 'Hộp sửa');
    const after = await getUserViaApi(apiCall, adminSession, created.id);
    expectSafe(
      sameUserExcept(before, after, `KTV Sửa ${suffix}`),
      'Chỉ được đổi tên, mọi liên kết giữ nguyên',
    );

    // 08-5: thêm ADMIN thì ô tất cả trạm bật và khóa, lưu rồi tải lại còn đủ.
    await expectState(page.getByTestId(`user-row-${created.id}`), 'visible', 'Dòng người dùng');
    const adminEdit = await openEditDialog(page, created.id);
    await setCheckedSafely(
      adminEdit.getByRole('checkbox', { name: roleName('ADMIN') }),
      true,
      'Vai trò',
    );
    const all = adminEdit.getByRole('checkbox', { name: 'Tất cả trạm' });
    await expectState(all, 'checked', 'Tất cả trạm');
    await expectState(all, 'disabled', 'Tất cả trạm');
    await clickSafely(adminEdit.getByRole('button', { name: 'Lưu', exact: true }), 'Lưu');
    await expectState(adminEdit, 'hidden', 'Hộp sửa');
    const promoted = await getUserViaApi(apiCall, adminSession, created.id);
    expectExactIdSet(promoted.roles, ['ADMIN', 'ENG', 'TEAM_LEAD'], 'Vai trò sau khi thêm ADMIN');
    expectSafe(promoted.all_stations, 'ADMIN phải có tất cả trạm');
    await page.close();
  });

  test('08-10: người ký của khách hàng ở trang 2 lưu đúng hai chi nhánh, mở lại thấy tên, bỏ hết chi nhánh', async ({
    adminSession,
    apiCall,
    withLiveServers,
  }) => {
    test.setTimeout(180_000);
    const suffix = uniqueSuffix();
    const roleName = await roleNameOf(apiCall, adminSession);
    for (let index = 0; index < 51; index += 1) {
      await createCustomer(apiCall, adminSession, `Khách ${suffix} ${index}`);
    }
    const second = await listCustomersPage(apiCall, adminSession, 2);
    const customer = second.items[second.items.length - 1]!;
    const branches = [];
    for (const index of [1, 2, 3]) {
      branches.push(
        await createBranchViaApi(apiCall, adminSession, customer.id, `CN ${suffix} ${index}`),
      );
    }

    const page = await adminSession.context.newPage();
    await withLiveServers(() => openUsersPage(page));
    await clickSafely(
      page.getByRole('button', { name: 'Tạo người dùng', exact: true }),
      'Tạo người dùng',
    );
    const dialog = page.getByRole('dialog');
    await waitModalReady(dialog);
    await fillField(dialog, 'Tên đăng nhập', `ky.${suffix}`);
    await fillField(dialog, 'Họ và tên', `Ký ${suffix}`);
    await setCheckedSafely(
      dialog.getByRole('checkbox', { name: roleName('CUSTOMER_SIGNER') }),
      true,
      'Vai trò',
    );
    await expectCount(dialog.getByTestId('user-stations'), 0, 'Ô chọn trạm');
    await clickSafely(dialog.getByRole('button', { name: 'Trang 2', exact: true }), 'Trang 2');
    await expectState(
      dialog.getByRole('combobox', { name: 'Khách hàng', exact: true }),
      'enabled',
      'Khách hàng',
    );
    await pickOption(page, dialog, 'Khách hàng', customer.name);
    for (const branch of branches.slice(0, 2)) {
      await setCheckedSafely(
        dialog.getByRole('checkbox', { name: branch.name, exact: true }),
        true,
        'Chi nhánh',
      );
    }
    await clickSafely(dialog.getByRole('button', { name: 'Lưu', exact: true }), 'Lưu');
    await takeTempPassword(page);
    const signer = await findUserViaApi(apiCall, adminSession, `ky.${suffix}`);
    const saved = await getUserViaApi(apiCall, adminSession, signer.id);
    expect(saved.customer_id).toBe(customer.id);
    expectExactIdSet(
      saved.branch_ids ?? [],
      branches.slice(0, 2).map((branch) => branch.id),
      'Chi nhánh sau tạo',
    );

    await withLiveServers(() => page.reload());
    await searchUser(page, `ky.${suffix}`);
    const edit = await openEditDialog(page, signer.id);
    await expectEventually(
      async () =>
        (await edit.getByRole('combobox', { name: 'Khách hàng', exact: true }).inputValue()) ===
        customer.name,
      'Mở sửa lại phải thấy tên khách hàng đã lưu',
    );
    for (const branch of branches.slice(0, 2)) {
      await setCheckedSafely(
        edit.getByRole('checkbox', { name: branch.name, exact: true }),
        false,
        'Chi nhánh',
      );
    }
    await clickSafely(edit.getByRole('button', { name: 'Lưu', exact: true }), 'Lưu');
    await expectState(edit, 'hidden', 'Hộp sửa');
    const cleared = await getUserViaApi(apiCall, adminSession, signer.id);
    expectSafe(
      cleared.branch_ids?.length === 0 && cleared.customer_id === customer.id,
      'Bỏ hết chi nhánh phải trả mảng rỗng, giữ khách hàng',
    );
    await page.close();
  });

  test('08-14, 08-15: mật khẩu tạm một lần, buộc đổi, cấp lại đăng xuất phiên cũ, nhật ký không có mật khẩu', async ({
    adminSession,
    apiCall,
    browser,
    sessionFetch,
    withLiveServers,
  }) => {
    test.setTimeout(150_000);
    const suffix = uniqueSuffix();
    const name = `KTV Mật Khẩu ${suffix}`;
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const roleName = await roleNameOf(apiCall, adminSession);
    const page = await adminSession.context.newPage();
    await withLiveServers(() => openUsersPage(page));
    await clickSafely(
      page.getByRole('button', { name: 'Tạo người dùng', exact: true }),
      'Tạo người dùng',
    );
    const dialog = page.getByRole('dialog');
    await waitModalReady(dialog);
    await fillField(dialog, 'Tên đăng nhập', `mk.${suffix}`);
    await fillField(dialog, 'Họ và tên', name);
    await setCheckedSafely(
      dialog.getByRole('checkbox', { name: roleName('ENG') }),
      true,
      'Vai trò',
    );
    await setCheckedSafely(
      dialog.getByRole('checkbox', { name: tree.level3.name, exact: true }),
      true,
      'Trạm',
    );
    await clickSafely(dialog.getByRole('button', { name: 'Lưu', exact: true }), 'Lưu');
    const firstTemp = await takeTempPassword(page);
    expectSafe(!(await pageKeepsText(page, firstTemp)), 'Đóng hộp thì trang không còn mật khẩu');
    const user = await findUserViaApi(apiCall, adminSession, `mk.${suffix}`);

    const contexts = [
      await browser.newContext({ baseURL: WEB_ORIGIN }),
      await browser.newContext({ baseURL: WEB_ORIGIN }),
    ] as const;
    try {
      const userPage = await contexts[0].newPage();
      await withLiveServers(() =>
        loginAndChangeOnScreen(sessionFetch, userPage, `mk.${suffix}`, firstTemp, newPassword()),
      );

      const posts: { path: string; body: string | null }[] = [];
      page.on('request', (req) => {
        if (req.method() === 'POST') {
          posts.push({ path: new URL(req.url()).pathname, body: req.postData() });
        }
      });
      await searchUser(page, `mk.${suffix}`);
      const reset = rowButton(page, user.id, /^Cấp lại mật khẩu cho /);
      await clickSafely(reset, 'Cấp lại mật khẩu');
      await waitModalReady(page.getByRole('dialog'));
      await clickSafely(page.getByRole('button', { name: 'Hủy', exact: true }), 'Hủy');
      await expectState(page.getByRole('dialog'), 'hidden', 'Hộp');
      expect(posts.length).toBe(0);
      await clickSafely(reset, 'Cấp lại mật khẩu');
      await clickSafely(
        page.getByRole('button', { name: 'Xác nhận cấp lại', exact: true }),
        'Xác nhận cấp lại',
      );
      const secondTemp = await takeTempPassword(page);
      expectSafe(
        posts.length === 1 &&
          posts[0]?.path === `/api/v1/users/${user.id}/reset-password` &&
          posts[0].body === '{}',
        'Xác nhận gửi đúng một POST {} tới đúng người',
      );
      expectSafe(secondTemp !== firstTemp, 'Cấp lại phải ra mật khẩu mới');
      expectSafe(
        !(await pageKeepsText(page, secondTemp)),
        'Đóng hộp thì trang không còn mật khẩu mới',
      );

      const oldMe = await sessionFetch(contexts[0].request, 'GET', '/me');
      expect(oldMe.status()).toBe(401);
      const secondPage = await contexts[1].newPage();
      await withLiveServers(() =>
        loginAndChangeOnScreen(sessionFetch, secondPage, `mk.${suffix}`, secondTemp, newPassword()),
      );

      const audit = await listUserAudit(apiCall, adminSession, user.id);
      const flagOn = audit.filter(
        (row) =>
          row.field === 'must_change_password' &&
          row.old_value === 'false' &&
          row.new_value === 'true',
      );
      expectSafe(
        flagOn.length === 1 && flagOn[0]?.user_id === adminSession.me.id,
        'Nhật ký phải có đúng một lần bật lại cờ do ADMIN',
      );
      const auditText = JSON.stringify(audit);
      expectSafe(
        !auditText.includes(firstTemp) && !auditText.includes(secondTemp),
        'Nhật ký không được có mật khẩu tạm',
      );
    } finally {
      await Promise.all(contexts.map(closeSafely));
      await page.close();
    }
  });

  test('08-15.8: Back khi hộp mật khẩu tạm đang mở thì mất mật khẩu, tiến lại không hiện', async ({
    adminSession,
    apiCall,
    withLiveServers,
  }) => {
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const { user } = await createUserViaApi(apiCall, adminSession, {
      username: `back.${suffix}`,
      full_name: `KTV Back ${suffix}`,
      role_codes: ['ENG'],
      station_ids: [tree.level3.id],
      all_stations: false,
    });
    const page = await adminSession.context.newPage();
    const usersLink = page.getByRole('link', { name: 'Người dùng', exact: true });
    const resetThenGoBack = async (backPath: string) => {
      await expectPath(page, '/nguoi-dung');
      await clickSafely(
        rowButton(page, user.id, /^Cấp lại mật khẩu cho /),
        'Nút trên dòng người dùng',
      );
      await clickSafely(
        page.getByRole('button', { name: 'Xác nhận cấp lại', exact: true }),
        'Xác nhận cấp lại',
      );
      const secret = await readTempPassword(page);
      await page.goBack();
      await expectPath(page, backPath);
      await expectTempPasswordGone(page, secret);
      await page.goForward();
      await expectPath(page, '/nguoi-dung');
      await expectState(page.getByTestId(`user-row-${user.id}`), 'visible', 'Dòng người dùng');
      await expectTempPasswordGone(page, secret);
    };

    // Mục trước cùng route, chỉ khác phần tìm kiếm.
    await withLiveServers(() => page.goto('/nguoi-dung?tu=1'));
    await expectState(page.getByTestId('users-total'), 'visible', 'Tổng số người dùng');
    await clickSafely(usersLink, 'Người dùng');
    await resetThenGoBack('/nguoi-dung?tu=1');

    // Mục trước là màn khác.
    await clickSafely(page.getByRole('link', { name: 'Nhóm KTV', exact: true }), 'Nhóm KTV');
    await expectPath(page, '/nhom-ktv');
    await clickSafely(usersLink, 'Người dùng');
    await resetThenGoBack('/nhom-ktv');
    await page.close();
  });

  test('08-17: khóa đăng xuất phiên cũ và chặn đăng nhập, mở khóa thì vào lại được', async ({
    adminSession,
    apiCall,
    browser,
    sessionFetch,
    withLiveServers,
  }) => {
    const suffix = uniqueSuffix();
    const name = `KTV Khóa ${suffix}`;
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const created = await createUserViaApi(apiCall, adminSession, {
      username: `khoa.${suffix}`,
      full_name: name,
      role_codes: ['ENG'],
      station_ids: [tree.level3.id],
      all_stations: false,
    });
    const context = await browser.newContext({ baseURL: WEB_ORIGIN });
    const login = () =>
      sessionFetch(context.request, 'POST', '/auth/login', {
        headers: { Origin: WEB_ORIGIN },
        data: { username: created.user.username, password: created.temp_password },
      });
    try {
      expect((await login()).status()).toBe(200);
      const page = await adminSession.context.newPage();
      await withLiveServers(() => openUsersPage(page));
      await searchUser(page, created.user.username);
      for (const locked of [true, false]) {
        const dialog = await openEditDialog(page, created.user.id);
        await setCheckedSafely(
          dialog.getByRole('checkbox', { name: 'Khóa tài khoản' }),
          locked,
          'Khóa tài khoản',
        );
        await clickSafely(dialog.getByRole('button', { name: 'Lưu', exact: true }), 'Lưu');
        await expectState(dialog, 'hidden', 'Hộp');
        const stored = await getUserViaApi(apiCall, adminSession, created.user.id);
        expect(stored.locked).toBe(locked);
        if (locked) {
          expect((await sessionFetch(context.request, 'GET', '/me')).status()).toBe(401);
        }
        const attempt = await login();
        expect(attempt.status()).toBe(locked ? 401 : 200);
        if (locked) {
          expect(await readErrorCode(attempt)).toBe('ACCOUNT_DISABLED');
        }
        await expectState(
          rowButton(page, created.user.id, /^Sửa người dùng /),
          'enabled',
          'Nút trên dòng người dùng',
        );
      }
      await page.close();
    } finally {
      await closeSafely(context);
    }
  });

  test('08-3, 08-13a: quản lý hẹp có 51 người thấy đúng tập trong phạm vi, lọc về trang 1, tùy chọn còn sau tải lại', async ({
    adminSession,
    apiCall,
    loginWithPermissions,
    withLiveServers,
  }) => {
    test.setTimeout(180_000);
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const manager = await loginWithPermissions({
      permissions: ['user.manage', 'role.manage'],
      stationIds: [tree.level2.id],
    });
    const inside: number[] = [];
    for (let index = 0; index < 50; index += 1) {
      const { user } = await createUserViaApi(apiCall, adminSession, {
        username: `pv.${suffix}.${index}`,
        full_name: `Người Phạm Vi ${index}`,
        role_codes: ['ENG'],
        station_ids: [index % 2 === 0 ? tree.level3.id : tree.level4.id],
        all_stations: false,
      });
      inside.push(user.id);
    }
    await createUserViaApi(apiCall, adminSession, {
      username: `ngoai.${suffix}`,
      full_name: 'Người Ngoài Nhánh',
      role_codes: ['ENG'],
      station_ids: [tree.otherChild.id],
      all_stations: false,
    });
    await createUserViaApi(apiCall, adminSession, {
      username: `cao.${suffix}`,
      full_name: 'Người Quyền Cao',
      role_codes: ['COORD'],
      station_ids: [tree.level3.id],
      all_stations: false,
    });
    // Quản lý thấy cả chính mình.
    const expected = [manager.me.id, ...inside];

    const fetchPage = async (pageNumber: number) => {
      const res = await apiCall(manager, 'GET', `/users?page=${pageNumber}&page_size=50`);
      expect(res.status()).toBe(200);
      return (await res.json()) as Page<UserDto>;
    };
    const first = await fetchPage(1);
    const second = await fetchPage(2);
    expect(first.total).toBe(51);
    expectExactIdSet(
      [...first.items, ...second.items].map((user) => user.id),
      expected,
      'Tập người API trong phạm vi',
    );

    const page = await manager.context.newPage();
    await withLiveServers(() => openUsersPage(page));
    await expectText(page.getByTestId('users-total'), 'Tổng 51 người dùng', 'Tổng số người dùng');
    await expectUiIdsMatchApi(
      fetchPage,
      async (pageNumber) => {
        await clickSafely(
          page.getByRole('button', { name: `Trang ${pageNumber}`, exact: true }),
          'Nút chuyển trang',
        );
        const items = pageNumber === 1 ? 50 : 1;
        await expectCount(page.locator('[data-testid^="user-row-"]'), items, 'Dòng người dùng');
        return { total: 51, items: await readRowIds(page) };
      },
      'Danh sách người dùng trong phạm vi',
      { pageSize: 50, uiPageSize: 50 },
    );

    const listRequest = page.waitForRequest((req) => {
      const url = new URL(req.url());
      return url.pathname === '/api/v1/users' && url.searchParams.has('locked');
    });
    await pickOption(page, page, 'Lọc theo trạng thái', 'Đang hoạt động');
    const params = new URL((await listRequest).url()).searchParams;
    expect(params.get('locked')).toBe('false');
    expect(params.get('page')).toBe('1');

    // 08-13a: lưu cột và bộ lọc, tải lại vẫn còn.
    await clickSafely(
      page.getByRole('button', { name: 'Cột hiển thị', exact: true }),
      'Cột hiển thị',
    );
    const prefs = page.getByRole('dialog');
    await waitModalReady(prefs);
    await setCheckedSafely(
      prefs.getByRole('checkbox', { name: 'Nhóm KTV', exact: true }),
      false,
      'Nhóm KTV',
    );
    await clickSafely(
      prefs.getByRole('button', { name: 'Lưu tùy chọn', exact: true }),
      'Lưu tùy chọn',
    );
    await expectState(prefs, 'hidden', 'Hộp tùy chọn cột');
    const prefRes = await apiCall(manager, 'GET', '/me/preferences?screen_code=AD-01');
    expect(prefRes.status()).toBe(200);
    const stored = (await prefRes.json()) as UserPreferenceDto;
    expectSafe(JSON.stringify(stored.filters_json) === '{"locked":false}', 'Chỉ lưu bộ lọc hợp lệ');
    const reloaded = page.waitForRequest((req) => new URL(req.url()).pathname === '/api/v1/users');
    await withLiveServers(() => page.reload());
    expect(new URL((await reloaded).url()).searchParams.get('locked')).toBe('false');
    await expectState(page.getByTestId('users-total'), 'visible', 'Tổng số người dùng');
    await expectCount(
      page.getByRole('columnheader', { name: 'Nhóm KTV', exact: true }),
      0,
      'Nhóm KTV',
    );
    await expectCount(page.getByRole('columnheader', { name: 'Trạm', exact: true }), 1, 'Trạm');
    await page.close();
  });

  test('08-1: bốn vai chỉ dựng thẻ được phép và không GET nguồn của thẻ bị cấm', async ({
    adminSession,
    apiCall,
    browser,
    loginSession,
    loginWithPermissions,
    withLiveServers,
  }) => {
    test.setTimeout(120_000);
    const variants = [
      { permissions: ['user.manage'], tabs: ['Người dùng'], forbidden: '/roles' },
      { permissions: ['role.manage'], tabs: ['Vai trò'], forbidden: '/users' },
      { permissions: ['user.manage', 'role.manage'], tabs: ['Người dùng', 'Vai trò'] },
    ] as const;
    for (const variant of variants) {
      const session = await loginWithPermissions({ permissions: variant.permissions });
      const page = await session.context.newPage();
      const countGets = trackGets(page);
      await withLiveServers(() => page.goto('/nguoi-dung'));
      await expectCount(page.getByRole('tab'), variant.tabs.length, 'Thẻ');
      expectExactIdSet(
        await page.getByRole('tab').allTextContents(),
        variant.tabs,
        'Tập thẻ đang hiện',
      );
      await expectState(page.locator('[data-testid$="-total"]'), 'visible', 'Tổng số');
      if ('forbidden' in variant) {
        expect(countGets(variant.forbidden)).toBe(0);
      }
      await expectCount(
        page.getByRole('link', { name: 'Người dùng', exact: true }),
        1,
        'Người dùng',
      );
      await page.close();
    }

    const suffix = uniqueSuffix();
    const coord = await createAndLoginRoleUser(browser, apiCall, loginSession, adminSession, {
      username: `coord.${suffix}`,
      full_name: `Điều Phối ${suffix}`,
      role_codes: ['COORD'],
      station_ids: [],
      all_stations: true,
    });
    try {
      const page = await coord.session.context.newPage();
      await withLiveServers(() => page.goto('/nguoi-dung'));
      await expectText(page.getByRole('heading', { level: 1 }), 'Không có quyền', 'Tiêu đề trang');
      for (const path of ['/users', '/roles']) {
        expect((await apiCall(coord.session, 'GET', path)).status()).toBe(403);
      }
    } finally {
      await blankPages(coord.session.context);
      await coord.close();
    }
  });

  test('08-12: thiếu từng quyền nguồn thì không GET nguồn đó, sửa tên vẫn giữ nguyên liên kết', async ({
    adminSession,
    apiCall,
    loginWithPermissions,
    withLiveServers,
  }) => {
    test.setTimeout(150_000);
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const lead = await createUserViaApi(apiCall, adminSession, {
      username: `lead.${suffix}`,
      full_name: `Trưởng Nhóm ${suffix}`,
      role_codes: ['TEAM_LEAD'],
      station_ids: [tree.level2.id],
      all_stations: false,
    });
    const team = await createTeamViaApi(apiCall, adminSession, {
      station_id: tree.level3.id,
      name: `Nhóm ${suffix}`,
      lead_user_id: lead.user.id,
      active: true,
    });
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const branch = await createBranchViaApi(apiCall, adminSession, customer.id, `CN ${suffix}`);
    const internal = await createUserViaApi(apiCall, adminSession, {
      username: `noibo.${suffix}`,
      full_name: `Nội Bộ ${suffix}`,
      role_codes: ['ENG'],
      station_ids: [tree.level3.id],
      all_stations: false,
      team_id: team.id,
    });
    const signer = await createUserViaApi(apiCall, adminSession, {
      username: `ky.${suffix}`,
      full_name: `Người Ký ${suffix}`,
      role_codes: ['CUSTOMER_SIGNER'],
      station_ids: [],
      all_stations: false,
      customer_id: customer.id,
      branch_ids: [branch.id],
    });

    const variants = [
      {
        permissions: ['user.manage', 'team.view', 'customer.view'],
        target: internal.user,
        source: '/roles',
        label: 'Quản lý vai trò',
      },
      {
        permissions: ['user.manage', 'role.manage', 'customer.view'],
        target: internal.user,
        source: '/teams',
        label: 'Xem nhóm KTV',
      },
      {
        permissions: ['user.manage', 'role.manage', 'team.view'],
        target: signer.user,
        source: '/customers',
        label: 'Xem khách hàng',
      },
    ] as const;
    for (const [index, variant] of variants.entries()) {
      const before = await getUserViaApi(apiCall, adminSession, variant.target.id);
      const session = await loginWithPermissions({ permissions: variant.permissions });
      const page = await session.context.newPage();
      const countGets = trackGets(page);
      await withLiveServers(() => openUsersPage(page));
      await expectCount(
        page.getByRole('button', { name: 'Tạo người dùng', exact: true }),
        variant.source === '/roles' ? 0 : 1,
        'Tạo người dùng',
      );
      await searchUser(page, before.username);
      const dialog = await openEditDialog(page, before.id);
      await expectState(
        dialog.getByText(`Thiếu quyền ${variant.label}`).first(),
        'visible',
        'Lý do thiếu quyền',
      );
      const nextName = `Đã Sửa ${index} ${suffix}`;
      await fillField(dialog, 'Họ và tên', nextName);
      await clickSafely(dialog.getByRole('button', { name: 'Lưu', exact: true }), 'Lưu');
      await expectState(dialog, 'hidden', 'Hộp');
      const after = await getUserViaApi(apiCall, adminSession, variant.target.id);
      expectSafe(
        sameUserExcept(before, after, nextName),
        'Sửa tên phải giữ vai trò, nhóm, khách hàng và chi nhánh',
      );
      expect(countGets(variant.source)).toBe(0);
      await page.close();
    }
  });

  test('08-6, 08-9, 08-11, 08-19a [Hồi quy]: API từ chối đúng mã, dữ liệu không đổi', async ({
    adminSession,
    apiCall,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const make = async (
      key: string,
      extra: Partial<Parameters<typeof createUserViaApi>[2]>,
    ): Promise<UserDto> => {
      const { user } = await createUserViaApi(apiCall, adminSession, {
        username: `${key}.${suffix}`,
        full_name: `Mẫu ${key} ${suffix}`,
        role_codes: ['ENG'],
        station_ids: [tree.level3.id],
        all_stations: false,
        ...extra,
      });
      return user;
    };
    const put = (user: UserDto, patch: Parameters<typeof putBodyOf>[1]) => () =>
      apiCall(adminSession, 'PUT', `/users/${user.id}`, { data: putBodyOf(user, patch) });
    const rejected = (user: UserDto, patch: Parameters<typeof putBodyOf>[1], code: string) =>
      expectRejectedUnchanged(
        apiCall,
        adminSession,
        user,
        put(user, patch),
        { status: 422, code },
        `PUT phải bị từ chối với ${code}`,
      );

    const plain = await make('thuong', {});
    await rejected(
      plain,
      { role_codes: ['ADMIN'], all_stations: false },
      'ADMIN_REQUIRES_ALL_STATIONS',
    );
    await rejected(plain, { role_codes: ['KHONG_CO'] }, 'ROLE_NOT_FOUND');

    const lead = await make('truong', {
      role_codes: ['TEAM_LEAD'],
      station_ids: [tree.level3.id, tree.otherChild.id],
    });
    const teamA = await createTeamViaApi(apiCall, adminSession, {
      station_id: tree.level3.id,
      name: `Nhóm A ${suffix}`,
      lead_user_id: lead.id,
      active: true,
    });
    await createTeamViaApi(apiCall, adminSession, {
      station_id: tree.otherChild.id,
      name: `Nhóm B ${suffix}`,
      lead_user_id: lead.id,
      active: true,
    });
    await rejected(lead, { role_codes: ['ENG'] }, 'TEAM_LEAD_NOT_ELIGIBLE');
    await rejected(lead, { station_ids: [tree.level3.id] }, 'TEAM_LEAD_OUT_OF_SCOPE');

    const member = await make('thanhvien', { team_id: teamA.id });
    await rejected(member, { station_ids: [tree.otherChild.id] }, 'TEAM_MEMBER_OUT_OF_SCOPE');

    const customerA = await createCustomer(apiCall, adminSession, `Khách A ${suffix}`);
    const customerB = await createCustomer(apiCall, adminSession, `Khách B ${suffix}`);
    const branchB = await createBranchViaApi(apiCall, adminSession, customerB.id, `CN B ${suffix}`);
    const signer = await make('nguoiky', {
      role_codes: ['CUSTOMER_SIGNER'],
      station_ids: [],
      customer_id: customerA.id,
    });
    await rejected(signer, { customer_id: null }, 'SIGNER_CUSTOMER_REQUIRED');
    await rejected(signer, { station_ids: [tree.level3.id] }, 'SIGNER_NO_STATIONS');
    await rejected(signer, { role_codes: ['CUSTOMER_SIGNER', 'ENG'] }, 'SIGNER_ROLE_EXCLUSIVE');
    await rejected(signer, { branch_ids: [branchB.id] }, 'BRANCH_NOT_OF_CUSTOMER');
    await rejected(plain, { customer_id: customerA.id }, 'CUSTOMER_ONLY_FOR_SIGNER');

    const totalOf = async () => {
      const res = await apiCall(adminSession, 'GET', '/users?page=1&page_size=1');
      return ((await res.json()) as Page<UserDto>).total;
    };
    const totalBefore = await totalOf();
    const post = await apiCall(adminSession, 'POST', '/users', {
      data: {
        username: `admin2.${suffix}`,
        full_name: 'Quản Trị Mẫu',
        email: null,
        phone: null,
        locale: 'vi',
        role_codes: ['ADMIN'],
        station_ids: [tree.level3.id],
        all_stations: false,
        customer_id: null,
      },
    });
    expect(post.status()).toBe(422);
    expect(await readErrorCode(post)).toBe('ADMIN_REQUIRES_ALL_STATIONS');
    expect(await totalOf()).toBe(totalBefore);
  });

  test('V-E1: nơi khác lưu trong lúc hộp đang mở thì cảnh báo, tải bản mới rồi lưu giữ cả hai thay đổi', async ({
    adminSession,
    apiCall,
    browser,
    loginSession,
    withLiveServers,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix();
    const { user } = await createUserViaApi(apiCall, adminSession, {
      username: `phienban.${suffix}`,
      full_name: `Phiên Bản ${suffix}`,
      role_codes: ['COORD'],
      station_ids: [],
      all_stations: true,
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
      const otherPhone = '0900000077';
      const page = await adminSession.context.newPage();
      await withLiveServers(() => openUsersPage(page));
      await searchUser(page, user.username);
      const dialog = await openEditDialog(page, user.id);
      const save = dialog.getByRole('button', { name: 'Lưu', exact: true });
      const loadLatest = dialog.getByRole('button', { name: 'Tải bản mới', exact: true });

      const changed = await apiCall(other.session, 'PUT', `/users/${user.id}`, {
        data: putBodyOf(user, { phone: otherPhone }),
      });
      expect(changed.status()).toBe(200);
      const saved = await getUserViaApi(apiCall, adminSession, user.id);
      expect(saved.version).toBe(user.version + 1);

      await fillField(dialog, 'Họ và tên', `Nháp Cũ ${suffix}`);
      const stale = page.waitForResponse((res) => res.request().method() === 'PUT');
      await clickSafely(save, 'Lưu');
      expect((await stale).status(), 'Lưu trên bản cũ phải trả 409').toBe(409);
      await expectState(loadLatest, 'enabled', 'Tải bản mới');
      await expectState(save, 'disabled', 'Lưu');
      expectSafe(
        (await readInputValue(
          dialog.getByRole('textbox', { name: 'Họ và tên', exact: true }),
          'Họ và tên',
        )) === `Nháp Cũ ${suffix}`,
        'Phải giữ nguyên nháp khi có xung đột',
      );
      const untouched = await getUserViaApi(apiCall, adminSession, user.id);
      expectSafe(
        untouched.version === saved.version &&
          untouched.phone === otherPhone &&
          untouched.full_name === user.full_name,
        'Lần lưu bị từ chối không được ghi đè thay đổi của nơi khác',
      );

      await clickSafely(loadLatest, 'Tải bản mới');
      await expectState(loadLatest, 'hidden', 'Tải bản mới');
      await fillField(dialog, 'Họ và tên', `Tên Mới ${suffix}`);
      await clickSafely(save, 'Lưu');
      await expectState(dialog, 'hidden', 'Hộp sửa');
      const both = await getUserViaApi(apiCall, adminSession, user.id);
      expectSafe(
        sameUserExcept(saved, both, `Tên Mới ${suffix}`),
        'Phải có cả hai thay đổi và phiên bản tăng một',
      );

      // Cấp lại mật khẩu không phải là sửa hồ sơ, nên không gây xung đột cho hộp đang mở.
      await expectState(page.getByTestId(`user-row-${user.id}`), 'visible', 'Dòng người dùng');
      const again = await openEditDialog(page, user.id);
      const reset = await apiCall(other.session, 'POST', `/users/${user.id}/reset-password`, {
        data: {},
      });
      expect(reset.status()).toBe(200);
      await fillField(again, 'Họ và tên', `Tên Cuối ${suffix}`);
      await clickSafely(again.getByRole('button', { name: 'Lưu', exact: true }), 'Lưu');
      await expectState(again, 'hidden', 'Hộp sửa');
      const last = await getUserViaApi(apiCall, adminSession, user.id);
      expectSafe(
        last.full_name === `Tên Cuối ${suffix}` && last.version === both.version + 1,
        'Lưu sau khi cấp lại mật khẩu phải thành công',
      );
      await page.close();
    } finally {
      await other.close();
    }
  });

  test('08-7 [Hồi quy]: không khóa hay gỡ được ADMIN cuối, vẫn đăng nhập lại được', async ({
    adminCredentials,
    apiCall,
    browser,
    loginSession,
  }) => {
    const context = await browser.newContext({ baseURL: WEB_ORIGIN });
    try {
      const session = await loginSession(context, adminCredentials);
      const next = newPassword();
      const changed = await apiCall(session, 'POST', '/auth/password', {
        data: { current_password: adminCredentials.password, new_password: next },
      });
      expect(changed.status()).toBe(204);
      const admin = await getUserViaApi(apiCall, session, session.me.id);
      for (const patch of [{ locked: true }, { role_codes: ['COORD'] }]) {
        await expectRejectedUnchanged(
          apiCall,
          session,
          admin,
          () => apiCall(session, 'PUT', `/users/${admin.id}`, { data: putBodyOf(admin, patch) }),
          { status: 422, code: 'LAST_ADMIN' },
          'Phải chặn bỏ ADMIN cuối',
        );
      }
      const again = await loginSession(context, { username: admin.username, password: next });
      expect(again.me.id).toBe(admin.id);
    } finally {
      await context.close();
    }
  });

  test('08-2a, 08-4a, 08-16 [Hồi quy]: phiên APP chỉ đọc, ngoài phạm vi 404, vượt quyền 403, tự cấp lại 403', async ({
    adminSession,
    apiCall,
    loginWithPermissions,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const make = async (key: string, stationId: number): Promise<UserDto> => {
      const { user } = await createUserViaApi(apiCall, adminSession, {
        username: `${key}.${suffix}`,
        full_name: `Mẫu ${key} ${suffix}`,
        role_codes: ['ENG'],
        station_ids: [stationId],
        all_stations: false,
      });
      return user;
    };
    const inside = await make('trong', tree.level3.id);
    const outside = await make('ngoai', tree.otherChild.id);

    const app = await loginWithPermissions({
      permissions: ['user.manage', 'role.manage'],
      clientType: 'APP',
    });
    for (const path of ['/users', `/users/${inside.id}`, '/roles']) {
      expect((await apiCall(app, 'GET', path)).status()).toBe(200);
    }
    const webOnly = { status: 403, code: 'WEB_SESSION_REQUIRED' };
    const appWrites = [
      () =>
        apiCall(app, 'POST', '/users', {
          data: { username: `app.${suffix}`, ...putBodyWithoutLock(inside) },
        }),
      () => apiCall(app, 'PUT', `/users/${inside.id}`, { data: putBodyOf(inside) }),
      () => apiCall(app, 'POST', `/users/${inside.id}/reset-password`, { data: {} }),
    ];
    for (const call of appWrites) {
      await expectRejectedUnchanged(
        apiCall,
        adminSession,
        inside,
        call,
        webOnly,
        'Phiên APP không được ghi',
      );
    }

    const manager = await loginWithPermissions({
      permissions: ['user.manage', 'role.manage'],
      stationIds: [tree.level2.id],
    });
    const notFound = { status: 404, code: 'NOT_FOUND' };
    const outsideCalls = [
      () => apiCall(manager, 'GET', `/users/${outside.id}`),
      () => apiCall(manager, 'PUT', `/users/${outside.id}`, { data: putBodyOf(outside) }),
      () => apiCall(manager, 'POST', `/users/${outside.id}/reset-password`, { data: {} }),
    ];
    for (const call of outsideCalls) {
      await expectRejectedUnchanged(
        apiCall,
        adminSession,
        outside,
        call,
        notFound,
        'Ngoài phạm vi phải trả 404',
      );
    }
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const escalations = [
      { role_codes: ['ADMIN'], all_stations: true },
      { role_codes: ['CUSTOMER_SIGNER'], station_ids: [], customer_id: customer.id },
      { role_codes: ['COORD'] },
    ];
    for (const patch of escalations) {
      await expectRejectedUnchanged(
        apiCall,
        adminSession,
        inside,
        () => apiCall(manager, 'PUT', `/users/${inside.id}`, { data: putBodyOf(inside, patch) }),
        { status: 403, code: 'FORBIDDEN' },
        'Gán vai trò vượt quyền phải trả 403',
      );
    }

    const self = await getUserViaApi(apiCall, adminSession, manager.me.id);
    await expectRejectedUnchanged(
      apiCall,
      adminSession,
      self,
      () => apiCall(manager, 'POST', `/users/${self.id}/reset-password`, { data: {} }),
      { status: 403, code: 'SELF_RESET_FORBIDDEN' },
      'Tự cấp lại phải trả 403',
    );
    expect((await apiCall(manager, 'GET', '/me')).status()).toBe(200);
  });

  test('08-22a [Bố cục]: hai thẻ, hộp nội bộ, người ký, sửa và xác nhận cấp lại ở bốn khổ', async ({
    adminSession,
    apiCall,
    withLiveServers,
  }) => {
    test.setTimeout(240_000);
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const roleName = await roleNameOf(apiCall, adminSession);
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const branch = await createBranchViaApi(apiCall, adminSession, customer.id, `CN ${suffix}`);
    const { user } = await createUserViaApi(apiCall, adminSession, {
      username: `bocuc.${suffix}`,
      full_name: `KTV Bố Cục ${suffix}`,
      role_codes: ['ENG', 'TEAM_LEAD'],
      station_ids: [tree.level3.id],
      all_stations: false,
    });
    const page = await adminSession.context.newPage();
    await withLiveServers(() => openUsersPage(page));
    const dialog = page.getByRole('dialog');

    const checkDialog = async (mobile: boolean, last: ReturnType<typeof dialog.getByRole>) => {
      await expectNoOverflowInPageAndDialogs(page);
      await scrollSafely(last, 'Ô cuối của hộp');
      await inViewportSafely(page, last, 'Ô cuối của hộp');
      const submit = dialog.locator('button[type="submit"]');
      await scrollSafely(submit, 'Nút gửi');
      await inViewportSafely(page, submit, 'Nút gửi');
      if (mobile) {
        await touchTargetsSafely(dialog, 'Hộp');
        await expectMobileInputFont(dialog);
      }
    };
    const checkListbox = async (label: string) => {
      const combobox = dialog.getByRole('combobox', { name: label, exact: true });
      await scrollSafely(combobox, 'Ô chọn');
      await clickSafely(combobox, 'Ô chọn');
      const listbox = page.locator('[role="listbox"]:visible').first();
      await expectState(listbox, 'visible', 'Danh sách chọn');
      await touchTargetsSafely(listbox, 'Danh sách chọn');
      await expectMobileInputFont(dialog);
      const box = await safely(() => listbox.boundingBox(), 'Không đo được danh sách chọn');
      const size = page.viewportSize();
      expectSafe(
        box !== null &&
          size !== null &&
          box.x >= 0 &&
          box.y >= 0 &&
          box.x + box.width <= size.width &&
          box.y + box.height <= size.height,
        'Danh sách chọn đang mở phải nằm trọn trong màn hình',
      );
      await expectNoOverflowInPageAndDialogs(page);
      await safely(() => combobox.press('Escape'), 'Không đóng được danh sách chọn');
      await expectState(listbox, 'hidden', 'Danh sách chọn');
    };
    const cancel = async () => {
      await clickSafely(dialog.getByRole('button', { name: 'Hủy', exact: true }), 'Hủy');
      await expectState(dialog, 'hidden', 'Hộp');
    };

    for (const { width, height, mobile } of VIEWPORTS) {
      await setViewportAndWaitLayout(page, width, height);
      const main = page.getByRole('main');
      const capture = (name: string) =>
        width === 1440 || width === 390
          ? maybeCaptureScreenshot(page, `ad01-${name}-vi-${width}x${height}.png`)
          : Promise.resolve();
      await expectNoOverflowInPageAndDialogs(page);
      if (mobile) {
        await touchTargetsSafely(main, 'Màn người dùng');
        await expectMobileInputFont(main);
      }
      const badge = page
        .getByTestId(`user-row-${user.id}`)
        .getByText('Đang hoạt động', { exact: true });
      const badgeFits = await fitsWidth(badge, 'Nhãn trạng thái');
      expectSafe(badgeFits, 'Nhãn trạng thái không được bị cắt');
      await capture('nguoi-dung');

      await clickSafely(page.getByRole('tab', { name: 'Vai trò', exact: true }), 'Vai trò');
      await expectState(page.getByTestId('roles-total'), 'visible', 'Tổng số vai trò');
      await expectNoOverflowInPageAndDialogs(page);
      await capture('vai-tro');
      await clickSafely(page.getByRole('tab', { name: 'Người dùng', exact: true }), 'Người dùng');
      await expectState(page.getByTestId(`user-row-${user.id}`), 'visible', 'Dòng người dùng');

      // Hộp tạo nội bộ, chọn ADMIN thì khóa ô tất cả trạm.
      await clickSafely(
        page.getByRole('button', { name: 'Tạo người dùng', exact: true }),
        'Tạo người dùng',
      );
      await waitModalReady(dialog);
      const admin = dialog.getByRole('checkbox', { name: roleName('ADMIN') });
      await setCheckedSafely(admin, true, 'Vai trò quản trị');
      const all = dialog.getByRole('checkbox', { name: 'Tất cả trạm' });
      await expectState(all, 'disabled', 'Tất cả trạm');
      await scrollSafely(all, 'Tất cả trạm');
      await capture('admin-tat-ca-tram');
      await setCheckedSafely(admin, false, 'Vai trò quản trị');
      await expectState(
        dialog.getByRole('checkbox', { name: tree.level4.name, exact: true }),
        'visible',
        'Trạm',
      );
      await checkDialog(mobile, dialog.getByRole('combobox', { name: 'Nhóm KTV', exact: true }));
      if (mobile) {
        await checkListbox('Nhóm KTV');
      }

      // Người ký.
      await setCheckedSafely(
        dialog.getByRole('checkbox', { name: roleName('CUSTOMER_SIGNER') }),
        true,
        'Vai trò',
      );
      await pickOption(page, dialog, 'Khách hàng', customer.name);
      const branchBox = dialog.getByRole('checkbox', { name: branch.name, exact: true });
      await setCheckedSafely(branchBox, true, 'Chi nhánh');
      await checkDialog(mobile, branchBox);
      if (mobile) {
        await checkListbox('Khách hàng');
      }
      await scrollDialogToEnd(dialog);
      await capture('chon-chi-nhanh');
      await cancel();

      // Hộp sửa, bỏ chọn một vai trò.
      const edit = await openEditDialog(page, user.id);
      const leadBox = edit.getByRole('checkbox', { name: roleName('TEAM_LEAD') });
      await expectState(leadBox, 'checked', 'Vai trò trưởng nhóm');
      await setCheckedSafely(leadBox, false, 'Vai trò trưởng nhóm');
      await expectState(leadBox, 'unchecked', 'Vai trò trưởng nhóm');
      await checkDialog(mobile, edit.getByRole('checkbox', { name: 'Khóa tài khoản' }));
      await cancel();

      await clickSafely(
        rowButton(page, user.id, /^Cấp lại mật khẩu cho /),
        'Nút trên dòng người dùng',
      );
      await waitModalReady(dialog);
      await expectNoOverflowInPageAndDialogs(page);
      if (mobile) {
        await touchTargetsSafely(dialog, 'Hộp');
      }
      await inViewportSafely(
        page,
        dialog.getByRole('button', { name: 'Xác nhận cấp lại', exact: true }),
        'Xác nhận cấp lại',
      );
      await capture('xac-nhan-cap-lai');
      await cancel();
    }

    // Tên dài 200 ký tự liền nhau: đo trực tiếp phần tử trên điện thoại.
    const longName = 'N'.repeat(200);
    const renamed = await apiCall(adminSession, 'PUT', `/users/${user.id}`, {
      data: putBodyOf(await getUserViaApi(apiCall, adminSession, user.id), { full_name: longName }),
    });
    expect(renamed.status()).toBe(200);
    await withLiveServers(() => page.reload());
    const row = page.getByTestId(`user-row-${user.id}`);
    await expectState(row, 'visible', 'Dòng người dùng');
    const fits = await fitsWidth(row, 'Dòng người dùng');
    expectSafe(fits, 'Tên dài phải xuống dòng trong thẻ');

    // Bản tiếng Anh.
    const roles = (await (await apiCall(adminSession, 'GET', '/roles')).json()) as RoleDto[];
    const englishName = (code: string) => roles.find((role) => role.code === code)!.name_en;
    await apiCall(adminSession, 'PUT', `/users/${user.id}`, {
      data: putBodyOf(await getUserViaApi(apiCall, adminSession, user.id), {
        full_name: user.full_name,
      }),
    });
    const { me } = adminSession;
    const english = await apiCall(adminSession, 'PUT', '/me', {
      data: { full_name: me.full_name, email: me.email, phone: me.phone, locale: 'en' },
    });
    expect(english.status()).toBe(200);
    await withLiveServers(() => page.reload());
    for (const { width, height } of [VIEWPORTS[0], VIEWPORTS[2]]) {
      await setViewportAndWaitLayout(page, width, height);
      const capture = (name: string) =>
        maybeCaptureScreenshot(page, `ad01-${name}-en-${width}x${height}.png`);
      await expectText(page.getByRole('heading', { level: 1 }), 'Users and roles', 'Tiêu đề trang');
      await expectState(page.getByTestId(`user-row-${user.id}`), 'visible', 'Dòng người dùng');
      await expectNoOverflowInPageAndDialogs(page);
      await capture('nguoi-dung');
      await clickSafely(page.getByRole('tab', { name: 'Roles', exact: true }), 'Roles');
      await expectState(page.getByTestId('roles-total'), 'visible', 'Tổng số vai trò');
      await expectNoOverflowInPageAndDialogs(page);
      await capture('vai-tro');
      await clickSafely(page.getByRole('tab', { name: 'Users', exact: true }), 'Users');
      await clickSafely(
        page.getByRole('button', { name: 'Create user', exact: true }),
        'Create user',
      );
      await waitModalReady(dialog);
      const admin = dialog.getByRole('checkbox', { name: englishName('ADMIN') });
      await setCheckedSafely(admin, true, 'Vai trò quản trị');
      await scrollSafely(dialog.getByRole('checkbox', { name: 'All stations' }), 'All stations');
      await expectNoOverflowInPageAndDialogs(page);
      await capture('admin-tat-ca-tram');
      await setCheckedSafely(admin, false, 'Vai trò quản trị');
      await setCheckedSafely(
        dialog.getByRole('checkbox', { name: englishName('CUSTOMER_SIGNER') }),
        true,
        'Vai trò',
      );
      await pickOption(page, dialog, 'Customer', customer.name);
      const branchBox = dialog.getByRole('checkbox', { name: branch.name, exact: true });
      await setCheckedSafely(branchBox, true, 'Chi nhánh');
      await scrollDialogToEnd(dialog);
      await expectNoOverflowInPageAndDialogs(page);
      await capture('chon-chi-nhanh');
      await clickSafely(dialog.getByRole('button', { name: 'Cancel', exact: true }), 'Cancel');
      await expectState(dialog, 'hidden', 'Hộp');
      await clickSafely(
        rowButton(page, user.id, /^Reset password for /),
        'Nút trên dòng người dùng',
      );
      await waitModalReady(dialog);
      await expectNoOverflowInPageAndDialogs(page);
      await capture('xac-nhan-cap-lai');
      await clickSafely(dialog.getByRole('button', { name: 'Cancel', exact: true }), 'Cancel');
      await expectState(dialog, 'hidden', 'Hộp');
    }
    await page.close();
  });
});

function putBodyWithoutLock(user: UserDto) {
  const body: Partial<ReturnType<typeof putBodyOf>> = putBodyOf(user);
  delete body.locked;
  delete body.base_version;
  return body;
}
