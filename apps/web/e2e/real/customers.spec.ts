import type { Page as PwPage, Request } from '@playwright/test';
import type { UserPreferenceDto } from '@vpm/shared';
import {
  expectExactIdSet,
  expectNoOverflowInPageAndDialogs,
  expectSafe,
  expectUiIdsMatchApi,
} from '../helpers';
import {
  branchPutBody,
  createBranch,
  createCustomer,
  CUSTOMER_PAGE_SIZE,
  customerPutBody,
  expectFieldError,
  expectForbidden,
  getCustomer,
  isWrite,
  listBranches,
  listFilteredCustomers,
  openCustomerDetail,
  openCustomersPage,
  openDialogBy,
  readCustomerRowIds,
  readCustomersTotal,
  readJson,
  saveAndClose,
} from './customers.fixture';
import { expect, test } from './fixture';
import { createAndLoginRoleUser } from './teams.fixture';
import {
  blankPages,
  clickSafely,
  expectCount,
  expectMobileInputFont,
  expectPath,
  expectState,
  expectText,
  fillField,
  fitsWidth,
  inViewportSafely,
  maybeCaptureScreenshot,
  openUsersPage,
  pickOption,
  readInputValue,
  roleNameOf,
  safely,
  scrollDialogToEnd,
  scrollSafely,
  setCheckedSafely,
  setViewportAndWaitLayout,
  touchTargetsSafely,
  trackGets,
  uniqueSuffix,
  VIEWPORTS,
  waitModalReady,
} from './users.fixture';

const CONFLICT_TEXT =
  'Dữ liệu này vừa được thay đổi ở nơi khác, nên chưa lưu. Tải bản mới sẽ bỏ phần bạn đang sửa.';

const button = (page: PwPage, name: string) => page.getByRole('button', { name, exact: true });
const rowOpenButton = (page: PwPage, id: number) =>
  page.getByTestId(`customer-row-${id}`).getByRole('button');
const branchEditButton = (page: PwPage, id: number) =>
  page.getByTestId(`branch-row-${id}`).getByRole('button');

/** Chờ GET danh sách của đúng trang, lọc và từ khóa trả về, rồi chờ bảng dựng xong. */
async function afterList(
  page: PwPage,
  expected: { page: number; active: string | null; q: string },
  action: () => Promise<void>,
): Promise<void> {
  const loaded = page.waitForResponse((res) => {
    const url = new URL(res.url());
    return (
      res.request().method() === 'GET' &&
      url.pathname === '/api/v1/customers' &&
      url.searchParams.get('page') === String(expected.page) &&
      url.searchParams.get('active') === expected.active &&
      url.searchParams.get('q') === expected.q
    );
  });
  await action();
  expect((await loaded).status(), 'GET /customers phải trả 200').toBe(200);
  await expectState(page.getByTestId('customers-total'), 'visible', 'Tổng số khách hàng');
}

test.describe('Real API E2E — CU-01, CU-02 Khách hàng và chi nhánh', () => {
  // Ca hỏng thì Playwright chụp cây ARIA của trang còn mở vào error-context.md.
  test.afterEach(async ({ browser }) => {
    await Promise.all(browser.contexts().map(blankPages));
  });

  test('10-3: 51 khách hàng đang dùng và 51 đã ngừng: lọc, phân trang, mở chi tiết rồi Back, URL sạch', async ({
    adminSession,
    apiCall,
    withLiveServers,
  }) => {
    test.setTimeout(180_000);
    const suffix = uniqueSuffix();
    const prefix = `Lọc ${suffix}`;
    for (let index = 0; index < 102; index += 1) {
      const created = await createCustomer(apiCall, adminSession, `${prefix} ${index}`);
      if (index >= 51) {
        const res = await apiCall(adminSession, 'PUT', `/customers/${created.id}`, {
          data: customerPutBody(created, { active: false }),
        });
        expect(res.status(), 'Ngừng dùng phải lưu được').toBe(200);
      }
    }

    const page = await adminSession.context.newPage();
    await withLiveServers(() => openCustomersPage(page));
    await afterList(page, { page: 1, active: null, q: prefix }, async () => {
      await fillField(page, 'Tìm khách hàng', `  ${prefix}  `);
      await clickSafely(button(page, 'Tìm'), 'Tìm');
    });
    await expectText(page.getByTestId('customers-total'), 'Tổng 102 khách hàng', 'Tổng số');
    await afterList(page, { page: 2, active: null, q: prefix }, () =>
      clickSafely(button(page, 'Trang 2'), 'Trang 2'),
    );
    // Đổi lọc từ trang 2 thì phải về trang 1.
    await afterList(page, { page: 1, active: 'false', q: prefix }, () =>
      pickOption(page, page, 'Lọc theo trạng thái', 'Ngừng hoạt động'),
    );
    await expectText(page.getByTestId('customers-total'), 'Tổng 51 khách hàng', 'Tổng số');
    await expectState(
      page
        .getByRole('button', { name: 'Trang 1', exact: true })
        .and(page.locator('[aria-current]')),
      'visible',
      'Trang đang xem là trang 1',
    );

    let shown = 1;
    await expectUiIdsMatchApi(
      (number) =>
        listFilteredCustomers(apiCall, adminSession, { q: prefix, active: false }, number),
      async (number) => {
        if (number !== shown) {
          await afterList(page, { page: number, active: 'false', q: prefix }, () =>
            clickSafely(button(page, `Trang ${number}`), `Trang ${number}`),
          );
          shown = number;
        }
        const expectedRows = number === 1 ? 50 : 1;
        await expectCount(
          page.locator('[data-testid^="customer-row-"]'),
          expectedRows,
          'Số dòng của trang',
        );
        return { total: await readCustomersTotal(page), items: await readCustomerRowIds(page) };
      },
      'Khách hàng đã ngừng',
      { ordered: true, pageSize: CUSTOMER_PAGE_SIZE, uiPageSize: CUSTOMER_PAGE_SIZE },
    );

    const onPageTwo = await readCustomerRowIds(page);
    await expectPath(page, '/khach-hang');
    await clickSafely(rowOpenButton(page, onPageTwo[0]!), 'Chi tiết');
    await expectPath(page, `/khach-hang/${onPageTwo[0]}`);
    await expectState(page.getByTestId('customer-info'), 'visible', 'Khối thông tin');
    await page.goBack();
    await expectPath(page, '/khach-hang');
    await expectState(page.getByTestId('customers-total'), 'visible', 'Tổng số khách hàng');
    await expectCount(page.locator('[data-testid^="customer-row-"]'), 1, 'Số dòng của trang 2');
    expectExactIdSet(await readCustomerRowIds(page), onPageTwo, 'Back về đúng trang 2 và lọc');
    const search = await readInputValue(
      page.getByRole('textbox', { name: 'Tìm khách hàng', exact: true }),
      'Tìm khách hàng',
    );
    expectSafe(search === prefix, 'Back về phải còn từ khóa');
    const historyState = await page.evaluate(() => JSON.stringify(window.history.state));
    expectSafe(!historyState.includes(prefix), 'Lịch sử không được chứa từ khóa');
    await page.close();
  });

  test('10-4: tạo có khoảng trắng và dấu nháy đơn đầu, sửa riêng mức giữ các ô khác, ngừng dùng rồi lọc thấy', async ({
    adminSession,
    apiCall,
    withLiveServers,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix();
    const name = `Khách Mẫu ${suffix}`;
    const page = await adminSession.context.newPage();
    await withLiveServers(() => openCustomersPage(page));
    const create = await openDialogBy(page, button(page, 'Tạo khách hàng'), 'Tạo khách hàng');
    await fillField(create, 'Tên khách hàng', `  '${name}  `);
    await fillField(create, 'Tên khác', `KM ${suffix}`);
    await fillField(create, 'Địa chỉ đăng ký', 'Số 9 Đường Mẫu');
    await fillField(create, 'Email', `khach.${suffix}@example.com`);
    await saveAndClose(create);
    await expectPath(page, '/khach-hang');
    await clickSafely(button(page, 'Mở khách hàng'), 'Mở khách hàng');
    await expectState(page.getByTestId('customer-info'), 'visible', 'Khối thông tin');
    const id = Number(new URL(page.url()).pathname.split('/').at(-1));
    expectSafe(Number.isInteger(id) && id > 0, 'Phải mở đúng trang chi tiết');

    await withLiveServers(() => page.reload());
    await expectText(page.getByRole('heading', { level: 1 }), name, 'Tên đã chuẩn hóa');
    const created = await getCustomer(apiCall, adminSession, id);
    expectSafe(created.name === name, 'Máy chủ phải lưu tên đã chuẩn hóa');

    const edit = await openDialogBy(page, button(page, 'Sửa thông tin'), 'Sửa thông tin');
    await pickOption(page, edit, 'Mức khách hàng', 'VIP');
    await saveAndClose(edit);
    const ranked = await getCustomer(apiCall, adminSession, id);
    expectSafe(
      ranked.level === 'VIP' &&
        ranked.name === name &&
        ranked.alias === `KM ${suffix}` &&
        ranked.register_address === 'Số 9 Đường Mẫu' &&
        ranked.email === `khach.${suffix}@example.com` &&
        ranked.active &&
        ranked.version === created.version + 1,
      'Sửa riêng mức phải giữ nguyên các ô khác',
    );

    await expectState(button(page, 'Sửa thông tin'), 'enabled', 'Sửa thông tin');
    const stop = await openDialogBy(page, button(page, 'Sửa thông tin'), 'Sửa thông tin');
    await setCheckedSafely(
      stop.getByRole('checkbox', { name: 'Đang hoạt động', exact: true }),
      false,
      'Đang hoạt động',
    );
    await saveAndClose(stop);
    await openCustomersPage(page);
    await fillField(page, 'Tìm khách hàng', name);
    await clickSafely(button(page, 'Tìm'), 'Tìm');
    await pickOption(page, page, 'Lọc theo trạng thái', 'Đang hoạt động');
    await expectState(
      page.getByText('Không có khách hàng nào khớp với bộ lọc.', { exact: true }),
      'visible',
      'Lọc đang hoạt động',
    );
    await pickOption(page, page, 'Lọc theo trạng thái', 'Ngừng hoạt động');
    await expectState(page.getByTestId(`customer-row-${id}`), 'visible', 'Khách hàng đã ngừng');
    await page.close();
  });

  test('10-5: chi nhánh không loại, chọn loại, xóa loại, tọa độ 0, 0 và lỗi biên tại ô', async ({
    adminSession,
    apiCall,
    withLiveServers,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix();
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const page = await adminSession.context.newPage();
    await withLiveServers(() => openCustomerDetail(page, customer.id));
    const create = await openDialogBy(page, button(page, 'Thêm chi nhánh'), 'Thêm chi nhánh');
    await fillField(create, 'Tên chi nhánh', `Nhánh ${suffix}`);
    await fillField(create, 'Vĩ độ', '90.0001');
    await fillField(create, 'Kinh độ', '0');
    await clickSafely(create.getByRole('button', { name: 'Lưu', exact: true }), 'Lưu');
    await expectFieldError(create, 'Vĩ độ', 'Vĩ độ phải từ -90 đến 90.');
    expect(
      (await listBranches(apiCall, adminSession, customer.id)).length,
      'Sai biên thì không được ghi',
    ).toBe(0);
    await fillField(create, 'Vĩ độ', '0');
    await saveAndClose(create);
    const [created] = await listBranches(apiCall, adminSession, customer.id);
    expectSafe(
      created !== undefined &&
        created.type === null &&
        created.latitude === 0 &&
        created.longitude === 0,
      'Chi nhánh mới phải không có loại và tọa độ đúng 0, 0',
    );
    const branchId = created!.id;
    await expectState(page.getByTestId(`branch-row-${branchId}`), 'visible', 'Dòng chi nhánh');

    for (const [option, expected] of [
      ['Tại chi nhánh', 'ONSITE'],
      ['Không chọn', null],
    ] as const) {
      await expectState(branchEditButton(page, branchId), 'enabled', 'Nút Sửa chi nhánh');
      const edit = await openDialogBy(page, branchEditButton(page, branchId), 'Sửa chi nhánh');
      await expectState(
        edit.getByRole('combobox', { name: 'Loại chi nhánh', exact: true }),
        'enabled',
        'Loại chi nhánh',
      );
      await pickOption(page, edit, 'Loại chi nhánh', option);
      await saveAndClose(edit);
      const [saved] = await listBranches(apiCall, adminSession, customer.id);
      expectSafe(
        saved !== undefined &&
          saved.type === expected &&
          saved.name === `Nhánh ${suffix}` &&
          saved.latitude === 0 &&
          saved.longitude === 0,
        'Chỉ loại chi nhánh được đổi',
      );
    }
    await page.close();
  });

  test('10-1, 10-1b, 10-2 [Hồi quy]: COORD chỉ xem, 0 GET cấu hình, gọi thẳng API ghi thì 403; thiếu customer.view thì 0 GET', async ({
    adminSession,
    apiCall,
    browser,
    loginSession,
    loginWithPermissions,
    withLiveServers,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix();
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const branch = await createBranch(apiCall, adminSession, customer.id, `Nhánh ${suffix}`);
    const coord = await safely(
      () =>
        createAndLoginRoleUser(browser, apiCall, loginSession, adminSession, {
          username: `dieuphoi.${suffix}`,
          full_name: `Điều Phối ${suffix}`,
          role_codes: ['COORD'],
          station_ids: [],
          all_stations: true,
        }),
      'Không dựng được tài khoản và phiên riêng',
    );
    try {
      const page = await coord.session.context.newPage();
      const countGets = trackGets(page);
      await withLiveServers(() => openCustomersPage(page));
      await expectState(
        page.getByRole('link', { name: 'Khách hàng', exact: true }),
        'visible',
        'Mục menu Khách hàng',
      );
      await expectCount(button(page, 'Tạo khách hàng'), 0, 'Nút Tạo khách hàng');
      await openCustomerDetail(page, customer.id);
      await expectState(page.getByTestId(`branch-row-${branch.id}`), 'visible', 'Dòng chi nhánh');
      await expectCount(button(page, 'Sửa thông tin'), 0, 'Nút Sửa thông tin');
      await expectCount(button(page, 'Thêm chi nhánh'), 0, 'Nút Thêm chi nhánh');
      await expectCount(branchEditButton(page, branch.id), 0, 'Nút Sửa chi nhánh');
      expect(countGets(`/customers/${customer.id}/config`), 'COORD không được đọc cấu hình').toBe(
        0,
      );
      expect(countGets(`/customers/${customer.id}/branches`)).toBeGreaterThan(0);
      await page.close();

      const newCustomer = {
        name: `Vượt Quyền ${suffix}`,
        alias: null,
        register_address: 'Số 1 Đường Mẫu',
        email: null,
        level: null,
        active: true,
      };
      const newBranch = {
        name: `Vượt Quyền ${suffix}`,
        address: null,
        type: null,
        cit_company: null,
        latitude: null,
        longitude: null,
      };
      const rejected = [
        ['POST', '/customers', newCustomer],
        ['PUT', `/customers/${customer.id}`, customerPutBody(customer, { level: 'NORMAL' })],
        ['POST', `/customers/${customer.id}/branches`, newBranch],
        [
          'PUT',
          `/customers/${customer.id}/branches/${branch.id}`,
          { ...branchPutBody(branch), address: 'Số 2 Đường Mẫu' },
        ],
      ] as const;
      for (const [method, path, data] of rejected) {
        await expectForbidden(
          await apiCall(coord.session, method, path, { data }),
          'COORD không được ghi khách hàng, chi nhánh',
        );
      }
      expectSafe(
        JSON.stringify(await getCustomer(apiCall, adminSession, customer.id)) ===
          JSON.stringify(customer) &&
          JSON.stringify(await listBranches(apiCall, adminSession, customer.id)) ===
            JSON.stringify([branch]),
        'Bị từ chối thì dữ liệu phải giữ nguyên',
      );
      const found = await listFilteredCustomers(
        apiCall,
        adminSession,
        { q: `Vượt Quyền ${suffix}`, active: true },
        1,
      );
      expect(found.total, 'Không được có khách hàng tạo vượt quyền').toBe(0);
    } finally {
      await coord.close();
    }

    const outsider = await safely(
      () => loginWithPermissions({ permissions: ['equipment.view'] }),
      'Không dựng được phiên thiếu customer.view',
    );
    const page = await outsider.context.newPage();
    const countGets = trackGets(page);
    await withLiveServers(async () => {
      await page.goto('/khach-hang');
      await expectText(page.getByRole('heading', { level: 1 }), 'Không có quyền', 'Tiêu đề trang');
      await page.goto(`/khach-hang/${customer.id}`);
      await expectText(page.getByRole('heading', { level: 1 }), 'Không có quyền', 'Tiêu đề trang');
    });
    await expectCount(
      page.getByRole('link', { name: 'Khách hàng', exact: true }),
      0,
      'Mục menu Khách hàng',
    );
    expect(countGets('/customers'), 'Thiếu customer.view thì 0 GET khách hàng').toBe(0);
    await page.close();
  });

  test('10-9 [Hồi quy]: Enter trong ô tìm khách hàng của hộp Người dùng không gửi biểu mẫu', async ({
    adminSession,
    apiCall,
    withLiveServers,
  }) => {
    const suffix = uniqueSuffix();
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    await createCustomer(apiCall, adminSession, `Đơn Vị ${suffix}`);
    const roleName = await safely(
      () => roleNameOf(apiCall, adminSession),
      'Không đọc được tên vai trò',
    );
    const page = await adminSession.context.newPage();
    await withLiveServers(() => openUsersPage(page));
    const writes: string[] = [];
    page.on('request', (req: Request) => {
      if (req.method() !== 'GET') writes.push(req.method());
    });
    const dialog = await openDialogBy(page, button(page, 'Tạo người dùng'), 'Tạo người dùng');
    await setCheckedSafely(
      dialog.getByRole('checkbox', { name: roleName('CUSTOMER_SIGNER') }),
      true,
      'Vai trò',
    );
    await fillField(dialog, 'Tìm khách hàng', customer.name);
    const listed = page.waitForResponse((res) => {
      const url = new URL(res.url());
      return url.pathname === '/api/v1/customers' && url.searchParams.get('q') === customer.name;
    });
    await safely(
      () => dialog.getByRole('textbox', { name: 'Tìm khách hàng', exact: true }).press('Enter'),
      'Không bấm được Enter trong ô tìm',
    );
    expect((await listed).status()).toBe(200);
    await clickSafely(
      dialog.getByRole('combobox', { name: 'Khách hàng', exact: true }),
      'Khách hàng',
    );
    await expectCount(
      page.locator('[role="listbox"]:visible').getByRole('option'),
      1,
      'Kết quả tìm khách hàng',
    );
    await expectState(dialog, 'visible', 'Hộp tạo người dùng');
    await expectCount(dialog.locator('[aria-invalid="true"]'), 0, 'Ô báo lỗi');
    expect(writes.length, 'Enter không được gửi lệnh ghi').toBe(0);
    await page.close();
  });

  test('10-15: lưu cột bảng chi nhánh giữ cột liên hệ sau tải lại, bộ lọc rỗng', async ({
    adminSession,
    apiCall,
    withLiveServers,
  }) => {
    const suffix = uniqueSuffix();
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    await createBranch(apiCall, adminSession, customer.id, `Nhánh ${suffix}`);
    const seeded = await apiCall(adminSession, 'PUT', '/me/preferences', {
      data: {
        screen_code: 'CU-02',
        columns_json: ['branches.address', 'branches.type', 'contacts.title', 'contacts.email'],
        filters_json: {},
      },
    });
    expect(seeded.status(), 'Dựng tùy chọn phải thành công').toBe(200);
    const page = await adminSession.context.newPage();
    await withLiveServers(() => openCustomerDetail(page, customer.id));
    const header = (name: string) => page.getByRole('columnheader', { name, exact: true });
    await expectCount(header('Loại chi nhánh'), 1, 'Cột loại');
    await expectCount(header('Công ty CIT'), 0, 'Cột CIT');
    const prefs = await openDialogBy(
      page,
      page
        .getByTestId('customer-branches')
        .getByRole('button', { name: 'Cột hiển thị', exact: true }),
      'Cột hiển thị',
    );
    await setCheckedSafely(
      prefs.getByRole('checkbox', { name: 'Loại chi nhánh', exact: true }),
      false,
      'Cột loại',
    );
    await clickSafely(prefs.getByRole('button', { name: 'Lưu tùy chọn', exact: true }), 'Lưu');
    await expectState(prefs, 'hidden', 'Hộp tùy chọn cột');

    const res = await apiCall(adminSession, 'GET', '/me/preferences?screen_code=CU-02');
    expect(res.status()).toBe(200);
    const stored = await readJson<UserPreferenceDto>(res, 'GET /me/preferences');
    expectExactIdSet(
      stored.columns_json ?? [],
      ['branches.address', 'contacts.title', 'contacts.email'],
      'Cột đã lưu',
    );
    expect(Object.keys(stored.filters_json ?? {}).length, 'Bộ lọc phải rỗng').toBe(0);

    await withLiveServers(() => page.reload());
    await expectCount(header('Địa chỉ'), 1, 'Cột địa chỉ');
    await expectCount(header('Loại chi nhánh'), 0, 'Cột loại');
    await page.close();
  });

  test('10-11.S3: hai phiên cùng sửa một khách hàng thì cảnh báo, tải bản mới rồi lưu giữ cả hai', async ({
    adminSession,
    apiCall,
    browser,
    loginSession,
    withLiveServers,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix();
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const path = `/customers/${customer.id}`;
    // Người B: tài khoản và phiên đăng nhập riêng, không dùng chung với trang của A.
    const other = await safely(
      () =>
        createAndLoginRoleUser(browser, apiCall, loginSession, adminSession, {
          username: `quantri.b.${suffix}`,
          full_name: `Quản Trị B ${suffix}`,
          role_codes: ['ADMIN'],
          station_ids: [],
          all_stations: true,
        }),
      'Không dựng được tài khoản và phiên riêng',
    );
    try {
      const page = await adminSession.context.newPage();
      await withLiveServers(() => openCustomerDetail(page, customer.id));
      const dialog = await openDialogBy(page, button(page, 'Sửa thông tin'), 'Sửa thông tin');
      const changed = await apiCall(other.session, 'PUT', path, {
        data: customerPutBody(customer, { register_address: `Nơi Khác ${suffix}` }),
      });
      expect(changed.status()).toBe(200);
      const saved = await getCustomer(apiCall, adminSession, customer.id);

      await fillField(dialog, 'Tên khác', `Nháp ${suffix}`);
      const stale = page.waitForResponse((res) => isWrite(res.request(), 'PUT', path));
      const save = dialog.getByRole('button', { name: 'Lưu', exact: true });
      await clickSafely(save, 'Lưu');
      expect((await stale).status(), 'Lưu trên bản cũ phải trả 409').toBe(409);
      const conflict = dialog.getByRole('alert').getByText(CONFLICT_TEXT, { exact: true });
      const loadLatest = dialog.getByRole('button', { name: 'Tải bản mới', exact: true });
      await expectState(conflict, 'visible', 'Câu báo xung đột');
      await expectState(loadLatest, 'enabled', 'Tải bản mới');
      await expectState(save, 'disabled', 'Lưu');
      const alias = dialog.getByRole('textbox', { name: 'Tên khác', exact: true });
      expectSafe(
        (await readInputValue(alias, 'Tên khác')) === `Nháp ${suffix}`,
        'Phải giữ nháp khi có xung đột',
      );
      expectSafe(
        JSON.stringify(await getCustomer(apiCall, adminSession, customer.id)) ===
          JSON.stringify(saved),
        'Lần lưu bị từ chối không được ghi đè thay đổi của nơi khác',
      );

      await clickSafely(loadLatest, 'Tải bản mới');
      await expectState(conflict, 'hidden', 'Câu báo xung đột');
      expectSafe(
        (await readInputValue(
          dialog.getByRole('textbox', { name: 'Địa chỉ đăng ký', exact: true }),
          'Địa chỉ đăng ký',
        )) === `Nơi Khác ${suffix}`,
        'Hộp phải theo bản mới',
      );
      await fillField(dialog, 'Tên khác', `Bản Mới ${suffix}`);
      await saveAndClose(dialog);
      const both = await getCustomer(apiCall, adminSession, customer.id);
      expectSafe(
        both.alias === `Bản Mới ${suffix}` &&
          both.register_address === `Nơi Khác ${suffix}` &&
          both.version === saved.version + 1,
        'Phải có cả hai thay đổi và phiên bản tăng một',
      );
      await page.close();
    } finally {
      await other.close();
    }
  });

  test('10-12 [Bố cục]: CU-01, CU-02 và ba hộp ở bốn khổ', async ({
    adminSession,
    apiCall,
    browser,
    loginSession,
    withLiveServers,
  }) => {
    test.setTimeout(240_000);
    const suffix = uniqueSuffix();
    // Tên dài liền nhau, để đo dòng và tiêu đề trên điện thoại.
    const long = await createCustomer(apiCall, adminSession, `Dai${suffix}${'N'.repeat(150)}`);
    const longBranch = await createBranch(apiCall, adminSession, long.id, 'M'.repeat(150));
    // Hộp sửa dùng bản ghi tên ngắn: ô nhập một dòng luôn cuộn ngang khi giá trị dài.
    const regular = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const regularBranch = await createBranch(apiCall, adminSession, regular.id, `Nhánh ${suffix}`);
    const page = await adminSession.context.newPage();
    await withLiveServers(() => openCustomersPage(page));
    const dialog = page.getByRole('dialog');
    const submit = dialog.locator('button[type="submit"]');
    const scrollInto = async (locator: ReturnType<PwPage['locator']>, label: string) => {
      await scrollSafely(locator, label);
      await inViewportSafely(page, locator, label);
    };
    const checkDialog = async (mobile: boolean, lastField: ReturnType<PwPage['locator']>) => {
      await waitModalReady(dialog);
      await expectNoOverflowInPageAndDialogs(page);
      await scrollInto(lastField, 'Ô cuối của hộp');
      await scrollInto(submit, 'Nút Lưu');
      if (mobile) {
        await touchTargetsSafely(dialog, 'Hộp');
        await expectMobileInputFont(dialog);
      }
      await clickSafely(dialog.getByRole('button', { name: 'Hủy', exact: true }), 'Hủy');
      await expectState(dialog, 'hidden', 'Hộp');
    };
    const activeBox = dialog.getByRole('checkbox', { name: 'Đang hoạt động', exact: true });
    const longitude = dialog.getByRole('textbox', { name: 'Kinh độ', exact: true });

    for (const { width, height, mobile } of VIEWPORTS) {
      await setViewportAndWaitLayout(page, width, height);
      await openCustomersPage(page);
      await expectState(page.getByTestId(`customer-row-${long.id}`), 'visible', 'Dòng tên dài');
      await expectNoOverflowInPageAndDialogs(page);
      await scrollInto(rowOpenButton(page, long.id), 'Nút Chi tiết của dòng tên dài');
      await scrollInto(button(page, 'Tạo khách hàng'), 'Nút Tạo khách hàng');
      if (mobile) {
        await touchTargetsSafely(page.getByRole('main'), 'CU-01');
        await expectMobileInputFont(page.getByRole('main'));
        const fits = await fitsWidth(page.getByTestId(`customer-row-${long.id}`), 'Dòng tên dài');
        expectSafe(fits, 'Tên dài phải xuống dòng trong thẻ');
      }
      await clickSafely(button(page, 'Tạo khách hàng'), 'Tạo khách hàng');
      await checkDialog(mobile, activeBox);

      await openCustomerDetail(page, long.id);
      await expectState(
        page.getByTestId(`branch-row-${longBranch.id}`),
        'visible',
        'Dòng chi nhánh',
      );
      await expectNoOverflowInPageAndDialogs(page);
      await scrollInto(branchEditButton(page, longBranch.id), 'Nút Sửa chi nhánh');
      await scrollInto(button(page, 'Thêm chi nhánh'), 'Nút Thêm chi nhánh');
      await scrollInto(button(page, 'Sửa thông tin'), 'Nút Sửa thông tin');
      if (mobile) {
        await touchTargetsSafely(page.getByRole('main'), 'CU-02');
      }
      await openCustomerDetail(page, regular.id);
      await clickSafely(button(page, 'Sửa thông tin'), 'Sửa thông tin');
      await checkDialog(mobile, activeBox);
      await clickSafely(branchEditButton(page, regularBranch.id), 'Sửa chi nhánh');
      await checkDialog(mobile, longitude);
    }

    // Báo đã lưu với tên dài không được tràn trang ở khổ nhỏ nhất.
    await openCustomerDetail(page, long.id);
    const notice = await openDialogBy(page, button(page, 'Sửa thông tin'), 'Sửa thông tin');
    await pickOption(page, notice, 'Mức khách hàng', 'Trung bình');
    await saveAndClose(notice);
    const status = page.getByRole('main').getByRole('status');
    await expectState(status, 'visible', 'Thông báo đã lưu');
    expectSafe(
      await fitsWidth(status, 'Thông báo đã lưu'),
      'Tên dài phải xuống dòng trong thông báo',
    );
    await expectNoOverflowInPageAndDialogs(page);
    await page.close();

    // Ảnh: danh sách có lọc, chưa có chi nhánh, chi nhánh trống loại, xung đột. Người khác sửa bằng phiên riêng.
    const samples = [];
    for (const [index, name] of ['Ngân hàng Mẫu A', 'Ngân hàng Mẫu B'].entries()) {
      const sample = await createCustomer(apiCall, adminSession, `${name} ${suffix}`);
      await createBranch(apiCall, adminSession, sample.id, `Chi nhánh Mẫu ${index + 1}`);
      samples.push(sample);
    }
    const sample = samples[0]!;
    const noBranch = await createCustomer(apiCall, adminSession, `Ngân hàng Mẫu C ${suffix}`);
    const other = await safely(
      () =>
        createAndLoginRoleUser(browser, apiCall, loginSession, adminSession, {
          username: `quantri.c.${suffix}`,
          full_name: `Quản Trị C ${suffix}`,
          role_codes: ['ADMIN'],
          station_ids: [],
          all_stations: true,
        }),
      'Không dựng được tài khoản và phiên riêng',
    );
    const texts = {
      vi: {
        search: 'Tìm khách hàng',
        apply: 'Tìm',
        filter: 'Lọc theo trạng thái',
        active: 'Đang hoạt động',
        edit: 'Sửa thông tin',
        alias: 'Tên khác',
        save: 'Lưu',
        cancel: 'Hủy',
        latest: 'Tải bản mới',
        noBranch:
          'Khách hàng này chưa có chi nhánh nào. Bấm "Thêm chi nhánh" để thêm chi nhánh đầu tiên.',
      },
      en: {
        search: 'Find a customer',
        apply: 'Search',
        filter: 'Filter by status',
        active: 'Active',
        edit: 'Edit details',
        alias: 'Alias',
        save: 'Save',
        cancel: 'Cancel',
        latest: 'Load latest version',
        noBranch: 'This customer has no branches yet. Select "Add branch" to add the first one.',
      },
    } as const;
    const { me } = adminSession;
    try {
      const shots = await adminSession.context.newPage();
      await withLiveServers(() => openCustomersPage(shots));
      const box = shots.getByRole('dialog');
      for (const language of ['vi', 'en'] as const) {
        const text = texts[language];
        const changed = await apiCall(adminSession, 'PUT', '/me', {
          data: { full_name: me.full_name, email: me.email, phone: me.phone, locale: language },
        });
        expect(changed.status()).toBe(200);
        for (const { width, height } of [VIEWPORTS[0], VIEWPORTS[2]]) {
          const capture = (name: string) =>
            maybeCaptureScreenshot(shots, `${name}-${language}-${width}x${height}.png`);
          await setViewportAndWaitLayout(shots, width, height);
          await withLiveServers(() => shots.goto('/khach-hang').then(() => undefined));
          await expectState(
            shots.getByRole('textbox', { name: text.search, exact: true }),
            'visible',
            'Ô tìm',
          );
          await fillField(shots, text.search, `Mẫu`);
          await clickSafely(button(shots, text.apply), 'Tìm');
          await pickOption(shots, shots, text.filter, text.active);
          await expectState(
            shots.getByTestId(`customer-row-${sample.id}`),
            'visible',
            'Dòng khách hàng mẫu',
          );
          await expectState(shots.getByTestId(`customer-row-${long.id}`), 'hidden', 'Dòng khác');
          await safely(() => shots.evaluate(() => window.scrollTo(0, 0)), 'Không cuộn được trang');
          await expectNoOverflowInPageAndDialogs(shots);
          await capture('cu01-danh-sach-co-loc');

          await withLiveServers(() =>
            shots.goto(`/khach-hang/${noBranch.id}`).then(() => undefined),
          );
          const empty = shots.getByText(text.noBranch, { exact: true });
          await scrollSafely(empty, 'Câu chưa có chi nhánh');
          await inViewportSafely(shots, empty, 'Câu chưa có chi nhánh');
          await expectNoOverflowInPageAndDialogs(shots);
          await capture('cu02-chua-co-chi-nhanh');

          await withLiveServers(() => shots.goto(`/khach-hang/${sample.id}`).then(() => undefined));
          await expectState(shots.getByTestId('customer-branches'), 'visible', 'Khối chi nhánh');
          const branchRow = shots.locator('[data-testid^="branch-row-"]').first();
          await expectState(branchRow, 'visible', 'Dòng chi nhánh');
          await scrollSafely(branchRow.getByRole('button'), 'Nút Sửa chi nhánh');
          await inViewportSafely(shots, branchRow.getByRole('button'), 'Nút Sửa chi nhánh');
          await expectNoOverflowInPageAndDialogs(shots);
          await capture('cu02-chi-nhanh-trong-loai');

          await openDialogBy(shots, button(shots, text.edit), 'Sửa thông tin');
          const current = await getCustomer(apiCall, adminSession, sample.id);
          const elsewhere = await apiCall(other.session, 'PUT', `/customers/${sample.id}`, {
            data: customerPutBody(current, {
              register_address: `Số ${current.version + 1} Đường Mẫu`,
            }),
          });
          expect(elsewhere.status()).toBe(200);
          await fillField(box, text.alias, 'Tên đang sửa');
          await clickSafely(box.getByRole('button', { name: text.save, exact: true }), 'Lưu');
          await expectState(
            box.getByRole('button', { name: text.latest, exact: true }),
            'enabled',
            'Tải bản mới',
          );
          await expectNoOverflowInPageAndDialogs(shots);
          await capture('cu02-xung-dot');
          await scrollDialogToEnd(box);
          await inViewportSafely(shots, box.locator('button[type="submit"]'), 'Nút Lưu');
          await capture('cu02-xung-dot-cuoi');
          await clickSafely(box.getByRole('button', { name: text.cancel, exact: true }), 'Hủy');
          await expectState(box, 'hidden', 'Hộp');
        }
      }
      await shots.close();
    } finally {
      await other.close();
    }
  });
});
