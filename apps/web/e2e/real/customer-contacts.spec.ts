import type { Locator, Page as PwPage } from '@playwright/test';
import type {
  AuditLogDto,
  ContactDto,
  CreateContactInput,
  CustomerConfigDto,
  Page,
  UpdateCustomerConfigInput,
  UserPreferenceDto,
} from '@vpm/shared';
import { expectExactIdSet, expectNoOverflowInPageAndDialogs, expectSafe } from '../helpers';
import {
  createBranch,
  createCustomer,
  CUSTOMER_PAGE_SIZE,
  expectForbidden,
  isWrite,
  openCustomerDetail,
  openDialogBy,
  readJson,
  saveAndClose,
} from './customers.fixture';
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
  inViewportSafely,
  maybeCaptureScreenshot,
  pickOption,
  readChecked,
  readInputValue,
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
const SAVE_CONFIG = 'Lưu cấu hình';
/** Bảy sự kiện theo đặc tả, viết thẳng để không phụ thuộc hằng số của sản phẩm. */
const ALL_EVENTS_OFF: CustomerConfigDto['bank_notify_config']['events'] = {
  NEW: false,
  ASSIGN: false,
  PAUSE: false,
  ARRIVED: false,
  SOLVING: false,
  SOLVED: false,
  APPROVAL: false,
};
/** Từ khóa tìm theo số điện thoại. */
const PHONE_DIGITS = '987';
/** Máy chủ tìm số trong cả tên, nên tên dựng cho ca tìm kiếm không được có chữ số ngẫu nhiên. */
const letterSuffix = () =>
  uniqueSuffix().replace(/\d/g, (digit) => 'ghijklmnop'.charAt(Number(digit)));

const contactsBlock = (page: PwPage) => page.getByTestId('customer-contacts');
const configBlock = (page: PwPage) => page.getByTestId('customer-config');
const buttonIn = (scope: Locator, name: string) => scope.getByRole('button', { name, exact: true });
const contactRow = (page: PwPage, id: number) => page.getByTestId(`contact-row-${id}`);

const contactInput = (
  name: string,
  mobile: string,
  patch: Partial<CreateContactInput> = {},
): CreateContactInput => ({
  name,
  gender: 'MALE',
  title: null,
  duty: null,
  office_phone: null,
  mobile_phone: mobile,
  home_phone: null,
  email: null,
  ...patch,
});

async function createContact(
  apiCall: ApiCallFn,
  session: RealSession,
  customerId: number,
  input: CreateContactInput,
): Promise<ContactDto> {
  const res = await apiCall(session, 'POST', `/customers/${customerId}/contacts`, { data: input });
  expect(res.status(), 'Dựng liên hệ phải trả 201').toBe(201);
  return readJson<ContactDto>(res, 'POST liên hệ');
}

async function listContacts(
  apiCall: ApiCallFn,
  session: RealSession,
  customerId: number,
  page = 1,
): Promise<Page<ContactDto>> {
  const res = await apiCall(
    session,
    'GET',
    `/customers/${customerId}/contacts?page=${page}&page_size=${CUSTOMER_PAGE_SIZE}`,
  );
  expect(res.status(), 'GET liên hệ phải trả 200').toBe(200);
  return readJson<Page<ContactDto>>(res, 'GET liên hệ');
}

async function getConfig(
  apiCall: ApiCallFn,
  session: RealSession,
  customerId: number,
): Promise<CustomerConfigDto> {
  const res = await apiCall(session, 'GET', `/customers/${customerId}/config`);
  expect(res.status(), 'GET cấu hình phải trả 200').toBe(200);
  return readJson<CustomerConfigDto>(res, 'GET cấu hình');
}

/** Đúng bảy khóa và đúng giá trị. CSDL trả khóa theo thứ tự khác lúc gửi nên không so thẳng chuỗi. */
const sameEvents = (actual: Record<string, boolean>, expected: Record<string, boolean>): boolean =>
  Object.keys(actual).length === Object.keys(ALL_EVENTS_OFF).length &&
  Object.keys(ALL_EVENTS_OFF).every((code) => actual[code] === expected[code]);

/** Cùng giá trị và thứ tự dòng. */
const sameConfigValues = (a: CustomerConfigDto, b: CustomerConfigDto): boolean => {
  const list = ({ bank_notify_config: { to, cc }, d10_review_rules }: CustomerConfigDto) =>
    JSON.stringify([to, cc, d10_review_rules.map(({ match, pattern }) => [match, pattern])]);
  return (
    list(a) === list(b) && sameEvents(a.bank_notify_config.events, b.bank_notify_config.events)
  );
};

const configBody = (
  config: CustomerConfigDto,
  notify: Partial<CustomerConfigDto['bank_notify_config']> = {},
): UpdateCustomerConfigInput => ({
  bank_notify_config: { ...config.bank_notify_config, ...notify },
  d10_review_rules: config.d10_review_rules,
  base_version: config.version,
});

async function putConfig(
  apiCall: ApiCallFn,
  session: RealSession,
  customerId: number,
  data: UpdateCustomerConfigInput,
): Promise<void> {
  const res = await apiCall(session, 'PUT', `/customers/${customerId}/config`, { data });
  expect(res.status(), 'Dựng cấu hình phải trả 200').toBe(200);
}

/** Bấm Lưu cấu hình, bắt đúng PUT của khách hàng này và trả mã trạng thái. */
async function saveConfig(page: PwPage, customerId: number): Promise<number> {
  const response = page.waitForResponse((res) =>
    isWrite(res.request(), 'PUT', `/customers/${customerId}/config`),
  );
  await clickSafely(buttonIn(configBlock(page), SAVE_CONFIG), SAVE_CONFIG);
  return (await response).status();
}

/** Lưu xong và đã tải lại: ô nhập mở lại, nút Lưu khóa vì chưa đổi gì. */
async function expectConfigSaved(page: PwPage): Promise<void> {
  const block = configBlock(page);
  await expectState(
    block.getByText('Đã lưu "Cấu hình khách hàng".', { exact: true }),
    'visible',
    'Thông báo đã lưu',
  );
  await expectState(buttonIn(block, 'Thêm địa chỉ nhận'), 'enabled', 'Nút thêm địa chỉ');
  await expectState(buttonIn(block, SAVE_CONFIG), 'disabled', 'Nút Lưu cấu hình');
}

async function readContactIds(page: PwPage): Promise<number[]> {
  return safely(
    () =>
      page
        .locator('[data-testid^="contact-row-"]')
        .evaluateAll((rows) =>
          rows.map((row) => Number(row.getAttribute('data-testid')?.replace('contact-row-', ''))),
        ),
    'Không đọc được các dòng liên hệ',
  );
}

/** Chờ GET liên hệ của đúng trang và từ khóa, rồi so tập dòng đang hiện. */
async function afterContacts(
  page: PwPage,
  customerId: number,
  expected: { page: number; q: string | null; ids: number[] },
  action: () => Promise<void>,
): Promise<void> {
  const loaded = page.waitForResponse((res) => {
    const url = new URL(res.url());
    return (
      res.request().method() === 'GET' &&
      url.pathname === `/api/v1/customers/${customerId}/contacts` &&
      url.searchParams.get('page') === String(expected.page) &&
      url.searchParams.get('q') === expected.q
    );
  });
  await action();
  expect((await loaded).status(), 'GET liên hệ phải trả 200').toBe(200);
  await expectCount(
    page.locator('[data-testid^="contact-row-"]'),
    expected.ids.length,
    'Số dòng liên hệ',
  );
  expectExactIdSet(await readContactIds(page), expected.ids, 'Liên hệ đang hiện');
}

const searchContacts = async (page: PwPage, text: string) => {
  await fillField(contactsBlock(page), 'Tìm liên hệ', text);
  await clickSafely(buttonIn(contactsBlock(page), 'Tìm'), 'Tìm');
};

/** Cuộn tới đầu khối thì tiêu đề và câu dưới tiêu đề phải nằm trọn dưới thanh đầu trang cố định. */
async function expectClearOfHeader(block: Locator): Promise<void> {
  const isClear = await safely(
    () =>
      block.evaluate((element) => {
        element.scrollIntoView({ block: 'start' });
        const header = document.querySelector('header')?.getBoundingClientRect().bottom ?? 0;
        const title = element.querySelector('h2');
        const top = title?.getBoundingClientRect().top ?? -1;
        const bottom = title?.nextElementSibling?.getBoundingClientRect().bottom ?? Infinity;
        return header > 0 && top >= header && bottom <= window.innerHeight;
      }),
    'Không cuộn được tới đầu khối',
  );
  expectSafe(isClear, 'Thanh đầu trang không được che tiêu đề khối');
}

/** Đổi khổ của trang chưa mở màn nào, nên chưa có khung để chờ. */
const safeViewport = (page: PwPage, width: number, height: number) =>
  safely(() => page.setViewportSize({ width, height }), 'Không đổi được khổ màn hình');

test.describe('Real API E2E — CU-02 Liên hệ và cấu hình', () => {
  // Ca hỏng thì Playwright chụp cây ARIA của trang còn mở vào error-context.md.
  test.afterEach(async ({ browser }) => {
    await Promise.all(browser.contexts().map(blankPages));
  });

  test('10-6, 10-1b, 10-2: COORD tìm, sang trang, thêm, sửa liên hệ; 0 GET cấu hình, gọi thẳng cấu hình thì 403', async ({
    adminSession,
    apiCall,
    browser,
    loginSession,
    withLiveServers,
  }) => {
    test.setTimeout(150_000);
    const suffix = letterSuffix();
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    for (let index = 0; index < 51; index += 1) {
      await createContact(
        apiCall,
        adminSession,
        customer.id,
        contactInput(`Mẫu ${suffix} ${index}`, `0900000${String(100 + index)}`),
      );
    }
    const target = await createContact(
      apiCall,
      adminSession,
      customer.id,
      contactInput(`Cần Tìm ${suffix}`, `0900000${PHONE_DIGITS}`, { duty: 'Trực mẫu' }),
    );
    const byName = await createContact(
      apiCall,
      adminSession,
      customer.id,
      contactInput(`Tìm Theo Tên ${suffix}`, '0900000210'),
    );
    const config = await getConfig(apiCall, adminSession, customer.id);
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
      const idsOf = async (pageNo: number) =>
        (await listContacts(apiCall, adminSession, customer.id, pageNo)).items.map(({ id }) => id);
      await withLiveServers(() => openCustomerDetail(page, customer.id));
      await expectText(page.getByTestId('contacts-total'), 'Tổng 53 liên hệ', 'Tổng liên hệ');
      await afterContacts(page, customer.id, { page: 2, q: null, ids: await idsOf(2) }, () =>
        clickSafely(buttonIn(contactsBlock(page), 'Trang 2'), 'Trang 2'),
      );
      await afterContacts(
        page,
        customer.id,
        { page: 1, q: `Tìm Theo Tên ${suffix}`, ids: [byName.id] },
        () => searchContacts(page, `  Tìm Theo Tên ${suffix} `),
      );
      await afterContacts(page, customer.id, { page: 1, q: PHONE_DIGITS, ids: [target.id] }, () =>
        searchContacts(page, PHONE_DIGITS),
      );
      const clean = await safely(
        () =>
          page.evaluate(
            ({ id, digits }) =>
              window.location.pathname === `/khach-hang/${id}` &&
              window.location.search === '' &&
              window.location.hash === '' &&
              ![JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage })].some(
                (item) => item.includes(digits) || item.includes('Tìm Theo Tên'),
              ) &&
              !JSON.stringify(window.history.state ?? null).includes(digits),
            { id: customer.id, digits: PHONE_DIGITS },
          ),
        'Không đọc được trạng thái trang',
      );
      expectSafe(clean, 'Từ khóa không được vào URL, lịch sử hay bộ nhớ trình duyệt');

      const edit = await openDialogBy(
        page,
        contactRow(page, target.id).getByRole('button'),
        'Sửa liên hệ',
      );
      await fillField(edit, 'Di động', '0900000986');
      await saveAndClose(edit);
      const create = await openDialogBy(
        page,
        buttonIn(contactsBlock(page), 'Thêm liên hệ'),
        'Thêm liên hệ',
      );
      await fillField(create, 'Tên liên hệ', `  Liên Hệ Mới ${suffix} `);
      await pickOption(page, create, 'Giới tính', 'Nữ');
      await fillField(create, 'Di động', '0900000985');
      await saveAndClose(create);

      const all = [
        ...(await listContacts(apiCall, adminSession, customer.id, 1)).items,
        ...(await listContacts(apiCall, adminSession, customer.id, 2)).items,
      ];
      const edited = all.find(({ id }) => id === target.id);
      const created = all.find(({ name }) => name === `Liên Hệ Mới ${suffix}`);
      expectSafe(
        all.length === 54 &&
          edited?.mobile_phone === '0900000986' &&
          edited.name === target.name &&
          edited.duty === 'Trực mẫu' &&
          created?.gender === 'FEMALE' &&
          created.mobile_phone === '0900000985',
        'Sửa giữ ô khác, thêm đúng giá trị',
      );
      await expectCount(configBlock(page), 0, 'Khối cấu hình');
      expect(countGets(`/customers/${customer.id}/config`), 'COORD: 0 GET cấu hình').toBe(0);
      expect(countGets(`/customers/${customer.id}/contacts`)).toBeGreaterThan(0);
      await page.close();

      const path = `/customers/${customer.id}/config`;
      await expectForbidden(await apiCall(coord.session, 'GET', path), 'COORD đọc cấu hình');
      await expectForbidden(
        await apiCall(coord.session, 'PUT', path, {
          data: configBody(config, { to: [`coord.${suffix}@example.com`] }),
        }),
        'COORD ghi cấu hình',
      );
      expectSafe(
        JSON.stringify(await getConfig(apiCall, adminSession, customer.id)) ===
          JSON.stringify(config),
        'Bị từ chối thì cấu hình phải giữ nguyên',
      );
      const prefs = await apiCall(coord.session, 'GET', '/me/preferences?screen_code=CU-02');
      expect(prefs.status()).toBe(200);
      const stored = await readJson<UserPreferenceDto>(prefs, 'GET /me/preferences');
      expect(Object.keys(stored.filters_json ?? {}).length, 'Bộ lọc phải rỗng').toBe(0);
    } finally {
      await coord.close();
    }
  });

  test('10-7, 10-8: ADMIN lưu bộ mặc định, sửa cấu hình, tải lại đúng; nhật ký che theo quyền', async ({
    adminSession,
    apiCall,
    loginWithPermissions,
    withLiveServers,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix();
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const branch = await createBranch(apiCall, adminSession, customer.id, `Nhánh ${suffix}`);
    const contact = await createContact(
      apiCall,
      adminSession,
      customer.id,
      contactInput(`Liên Hệ ${suffix}`, '0900000111'),
    );
    const initial = await getConfig(apiCall, adminSession, customer.id);
    expect([initial.is_default, initial.version]).toEqual([true, null]);
    expectSafe(
      sameEvents(initial.bank_notify_config.events, ALL_EVENTS_OFF),
      'Bộ mặc định phải có đủ bảy sự kiện, đều tắt',
    );

    const page = await adminSession.context.newPage();
    await withLiveServers(() => openCustomerDetail(page, customer.id));
    const block = configBlock(page);
    const badge = block.getByText('Đang dùng mặc định, chưa lưu', { exact: true });
    await expectState(badge, 'visible', 'Nhãn mặc định');
    expect(await saveConfig(page, customer.id), 'Lưu bộ mặc định phải được').toBe(200);
    await expectConfigSaved(page);
    await expectState(badge, 'hidden', 'Nhãn mặc định');
    const first = await getConfig(apiCall, adminSession, customer.id);
    expectSafe(
      first.version === 1 && !first.is_default && sameConfigValues(first, initial),
      'Lần lưu đầu phải giữ đúng bộ mặc định',
    );

    const emails = ['a', 'b', 'c'].map((item) => `${item}.${suffix}@example.com`);
    for (const [index, value] of emails.entries()) {
      await clickSafely(buttonIn(block, 'Thêm địa chỉ nhận'), 'Thêm địa chỉ nhận');
      await fillField(block, `Địa chỉ nhận ${index + 1}`, value);
    }
    await clickSafely(
      block.getByRole('textbox', { name: 'Địa chỉ nhận 3', exact: true }),
      'Địa chỉ nhận 3',
    );
    await clickSafely(buttonIn(block, 'Xóa địa chỉ nhận 2'), 'Xóa địa chỉ nhận 2');
    // Dòng ba vừa thành dòng hai, con trỏ phải còn ở đó sau khi bấm chuột vào nút của dòng khác.
    const moved = block.getByRole('textbox', { name: 'Địa chỉ nhận 2', exact: true });
    await expectEventually(
      () => moved.evaluate((input) => input === document.activeElement),
      'Xóa dòng khác thì con trỏ phải ở lại ô đang nhập',
    );
    await clickSafely(buttonIn(block, 'Thêm địa chỉ đồng gửi'), 'Thêm địa chỉ đồng gửi');
    await fillField(block, 'Địa chỉ đồng gửi 1', `cc.${suffix}@example.com`);
    await setCheckedSafely(
      block.getByRole('checkbox', { name: 'Bắt đầu sửa', exact: true }),
      true,
      'Bắt đầu sửa',
    );
    const ruleCount = initial.d10_review_rules.length;
    for (const [offset, option, pattern] of [
      [1, 'Bắt đầu bằng', `Đầu ${suffix}`],
      [2, 'Có chứa', `Chứa ${suffix}`],
    ] as const) {
      await clickSafely(buttonIn(block, 'Thêm quy tắc'), 'Thêm quy tắc');
      await pickOption(page, block, `Kiểu so khớp của quy tắc ${ruleCount + offset}`, option);
      await fillField(block, `Mẫu của quy tắc ${ruleCount + offset}`, pattern);
    }
    expect(await saveConfig(page, customer.id), 'Lưu cấu hình phải được').toBe(200);
    await expectConfigSaved(page);
    const second = await getConfig(apiCall, adminSession, customer.id);
    const { to, cc, events } = second.bank_notify_config;
    expectSafe(
      second.version === 2 &&
        JSON.stringify(to) === JSON.stringify([emails[0], emails[2]]) &&
        JSON.stringify(cc) === JSON.stringify([`cc.${suffix}@example.com`]) &&
        sameEvents(events, { ...ALL_EVENTS_OFF, SOLVING: true }) &&
        JSON.stringify(second.d10_review_rules.map(({ match, pattern }) => [match, pattern])) ===
          JSON.stringify([
            ...initial.d10_review_rules.map(({ match, pattern }) => [match, pattern]),
            ['prefix', `Đầu ${suffix}`],
            ['contains', `Chứa ${suffix}`],
          ]),
      'Phải lưu đúng giá trị và thứ tự',
    );
    await withLiveServers(() => page.reload());
    const row = (name: string) => block.getByRole('textbox', { name, exact: true });
    await expectState(row('Địa chỉ nhận 2'), 'visible', 'Địa chỉ nhận 2');
    expectSafe(
      (await readInputValue(row('Địa chỉ nhận 1'), 'Địa chỉ nhận 1')) === emails[0] &&
        (await readInputValue(row('Địa chỉ nhận 2'), 'Địa chỉ nhận 2')) === emails[2] &&
        (await readInputValue(row(`Mẫu của quy tắc ${ruleCount + 2}`), 'Mẫu của quy tắc cuối')) ===
          `Chứa ${suffix}`,
      'Tải lại phải đúng giá trị và thứ tự',
    );
    expect(
      await readChecked(
        block.getByRole('checkbox', { name: 'Bắt đầu sửa', exact: true }),
        'Bắt đầu sửa',
      ),
    ).toBe(true);
    await page.close();

    const auditOf = async (session: RealSession, entity: string, id: number) => {
      const res = await apiCall(
        session,
        'GET',
        `/audit?entity=${entity}&entity_id=${id}&page=1&page_size=200`,
      );
      expect(res.status(), 'GET /audit phải trả 200').toBe(200);
      return (await readJson<Page<AuditLogDto>>(res, 'GET /audit')).items;
    };
    const viewer = await safely(
      () => loginWithPermissions({ permissions: ['audit.view'] }),
      'Không dựng được phiên chỉ có audit.view',
    );
    const full = await auditOf(adminSession, 'customer_config', customer.id);
    const masked = await auditOf(viewer, 'customer_config', customer.id);
    // Lần tạo ghi hai trường, lần sửa ghi hai trường.
    expect([full.length, masked.length]).toEqual([4, 4]);
    const FIELDS = ['bank_notify_config', 'd10_review_rules'];
    expectExactIdSet([...new Set(full.map(({ field }) => field ?? ''))], FIELDS, 'Trường nhật ký');
    expect(
      full.filter(({ old_value }) => old_value === null).length,
      'Lần tạo có vế cũ là null ở cả hai trường',
    ).toBe(2);
    expectSafe(
      full.every((item) => ![item.old_value, item.new_value].includes('***')) &&
        full.some((item) => item.new_value?.includes(emails[0]!) === true),
      'ADMIN phải thấy đúng giá trị',
    );
    expectSafe(
      masked.every((item) => {
        const origin = full.find(({ id }) => id === item.id);
        return (
          origin !== undefined &&
          item.old_value === (origin.old_value === null ? null : '***') &&
          item.new_value === (origin.new_value === null ? null : '***')
        );
      }),
      'Thiếu customer.manage thì chỉ thấy *** và null',
    );
    for (const [entity, id] of [
      ['customer', customer.id],
      ['branch', branch.id],
      ['contact', contact.id],
    ] as const) {
      const items = await auditOf(adminSession, entity, id);
      expectSafe(
        items.length > 0 &&
          items.every((item) => item.entity === entity && item.entity_id === String(id)),
        'Nhật ký phải đúng loại và id',
      );
    }
  });

  test('10-15: lưu cột bảng liên hệ giữ cột chi nhánh sau tải lại, bộ lọc rỗng', async ({
    adminSession,
    apiCall,
    withLiveServers,
  }) => {
    const suffix = uniqueSuffix();
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    await createBranch(apiCall, adminSession, customer.id, `Nhánh ${suffix}`);
    await createContact(
      apiCall,
      adminSession,
      customer.id,
      contactInput(`Liên Hệ ${suffix}`, '0900000111'),
    );
    const seeded = await apiCall(adminSession, 'PUT', '/me/preferences', {
      data: {
        screen_code: 'CU-02',
        columns_json: ['branches.type', 'contacts.title', 'contacts.mobile_phone'],
        filters_json: {},
      },
    });
    expect(seeded.status(), 'Dựng tùy chọn phải thành công').toBe(200);
    const page = await adminSession.context.newPage();
    await withLiveServers(() => openCustomerDetail(page, customer.id));
    const header = (name: string) => page.getByRole('columnheader', { name, exact: true });
    await expectCount(header('Chức danh'), 1, 'Cột chức danh');
    await expectCount(header('Di động'), 1, 'Cột di động');
    const prefs = await openDialogBy(
      page,
      buttonIn(contactsBlock(page), 'Cột hiển thị'),
      'Cột hiển thị',
    );
    await setCheckedSafely(
      prefs.getByRole('checkbox', { name: 'Chức danh', exact: true }),
      false,
      'Cột chức danh',
    );
    await clickSafely(buttonIn(prefs, 'Lưu tùy chọn'), 'Lưu tùy chọn');
    await expectState(prefs, 'hidden', 'Hộp tùy chọn cột');
    const res = await apiCall(adminSession, 'GET', '/me/preferences?screen_code=CU-02');
    expect(res.status()).toBe(200);
    const stored = await readJson<UserPreferenceDto>(res, 'GET /me/preferences');
    expectExactIdSet(
      stored.columns_json ?? [],
      ['branches.type', 'contacts.mobile_phone'],
      'Cột đã lưu',
    );
    expect(Object.keys(stored.filters_json ?? {}).length, 'Bộ lọc phải rỗng').toBe(0);
    await withLiveServers(() => page.reload());
    await expectCount(header('Di động'), 1, 'Cột di động');
    await expectCount(header('Loại chi nhánh'), 1, 'Cột loại chi nhánh');
    await expectCount(header('Chức danh'), 0, 'Cột chức danh');
    await page.close();
  });

  test('10-11.S3: hai phiên cùng sửa cấu hình thì cảnh báo, tải bản mới rồi lưu giữ cả hai', async ({
    adminSession,
    apiCall,
    browser,
    loginSession,
    withLiveServers,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix();
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const initial = await getConfig(apiCall, adminSession, customer.id);
    const other = await safely(
      () =>
        createAndLoginRoleUser(browser, apiCall, loginSession, adminSession, {
          username: `quantri.d.${suffix}`,
          full_name: `Quản Trị D ${suffix}`,
          role_codes: ['ADMIN'],
          station_ids: [],
          all_stations: true,
        }),
      'Không dựng được tài khoản và phiên riêng',
    );
    try {
      const page = await adminSession.context.newPage();
      await withLiveServers(() => openCustomerDetail(page, customer.id));
      const block = configBlock(page);
      await clickSafely(buttonIn(block, 'Thêm địa chỉ đồng gửi'), 'Thêm địa chỉ đồng gửi');
      await fillField(block, 'Địa chỉ đồng gửi 1', `nhap.${suffix}@example.com`);
      // Cả hai cùng thấy bản mặc định chưa lưu, người kia lưu trước.
      await putConfig(
        apiCall,
        other.session,
        customer.id,
        configBody(initial, { to: [`khac.${suffix}@example.com`] }),
      );
      const theirs = await getConfig(apiCall, adminSession, customer.id);

      expect(await saveConfig(page, customer.id), 'Lưu trên bản cũ phải trả 409').toBe(409);
      const conflict = block.getByRole('alert').getByText(CONFLICT_TEXT, { exact: true });
      const loadLatest = buttonIn(block, 'Tải bản mới');
      await expectState(conflict, 'visible', 'Câu báo xung đột');
      await expectState(loadLatest, 'enabled', 'Tải bản mới');
      await expectState(buttonIn(block, SAVE_CONFIG), 'disabled', 'Lưu cấu hình');
      const cc = block.getByRole('textbox', { name: 'Địa chỉ đồng gửi 1', exact: true });
      expectSafe(
        (await readInputValue(cc, 'Địa chỉ đồng gửi 1')) === `nhap.${suffix}@example.com`,
        'Phải giữ nháp khi có xung đột',
      );
      expectSafe(
        JSON.stringify(await getConfig(apiCall, adminSession, customer.id)) ===
          JSON.stringify(theirs),
        'Lần lưu bị từ chối không được ghi đè thay đổi của nơi khác',
      );

      await clickSafely(loadLatest, 'Tải bản mới');
      await expectState(conflict, 'hidden', 'Câu báo xung đột');
      const to = block.getByRole('textbox', { name: 'Địa chỉ nhận 1', exact: true });
      await expectState(to, 'visible', 'Địa chỉ nhận 1');
      expectSafe(
        (await readInputValue(to, 'Địa chỉ nhận 1')) === `khac.${suffix}@example.com`,
        'Khối phải theo bản mới',
      );
      await clickSafely(buttonIn(block, 'Thêm địa chỉ đồng gửi'), 'Thêm địa chỉ đồng gửi');
      await fillField(block, 'Địa chỉ đồng gửi 1', `moi.${suffix}@example.com`);
      expect(await saveConfig(page, customer.id), 'Lưu theo bản mới phải được').toBe(200);
      await expectConfigSaved(page);
      const both = await getConfig(apiCall, adminSession, customer.id);
      expectSafe(
        both.version === 2 &&
          both.bank_notify_config.to.join() === `khac.${suffix}@example.com` &&
          both.bank_notify_config.cc.join() === `moi.${suffix}@example.com`,
        'Phải có cả hai thay đổi và phiên bản tăng một',
      );
      await page.close();
    } finally {
      await other.close();
    }
  });

  test('10-12 [Bố cục]: CU-02 bốn khối, hộp liên hệ, cấu hình 20 địa chỉ có lỗi dòng cuối ở bốn khổ', async ({
    adminSession,
    apiCall,
    browser,
    loginSession,
    withLiveServers,
  }) => {
    test.setTimeout(240_000);
    const suffix = uniqueSuffix();
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    await createBranch(apiCall, adminSession, customer.id, `Nhánh ${suffix}`);
    const long = await createContact(
      apiCall,
      adminSession,
      customer.id,
      contactInput(`Dai${suffix}${'N'.repeat(150)}`, '0900000111', {
        title: 'T'.repeat(100),
        email: `${'e'.repeat(60)}@example.com`,
      }),
    );
    const regular = await createContact(
      apiCall,
      adminSession,
      customer.id,
      contactInput(`Liên Hệ ${suffix}`, '0900000112'),
    );
    await putConfig(
      apiCall,
      adminSession,
      customer.id,
      configBody(await getConfig(apiCall, adminSession, customer.id), {
        to: Array.from({ length: 20 }, (_, index) => `n${index}@example.com`),
      }),
    );
    const page = await adminSession.context.newPage();
    await withLiveServers(() => openCustomerDetail(page, customer.id));
    const dialog = page.getByRole('dialog');
    const block = configBlock(page);
    const main = page.getByRole('main');
    const scrollInto = async (locator: Locator, label: string) => {
      await scrollSafely(locator, label);
      await inViewportSafely(page, locator, label);
    };
    for (const { width, height, mobile } of VIEWPORTS) {
      await setViewportAndWaitLayout(page, width, height);
      await openCustomerDetail(page, customer.id);
      await expectState(contactRow(page, long.id), 'visible', 'Dòng liên hệ tên dài');
      const last = block.getByRole('textbox', { name: 'Địa chỉ nhận 20', exact: true });
      await expectState(last, 'visible', 'Địa chỉ nhận 20');
      await expectNoOverflowInPageAndDialogs(page);
      await expectClearOfHeader(contactsBlock(page));
      await expectClearOfHeader(block);
      await scrollInto(buttonIn(contactsBlock(page), 'Tìm'), 'Nút Tìm');
      await scrollInto(buttonIn(contactsBlock(page), 'Thêm liên hệ'), 'Nút Thêm liên hệ');
      await scrollInto(contactRow(page, long.id).getByRole('button'), 'Nút Sửa của dòng tên dài');
      if (mobile) {
        await touchTargetsSafely(main, 'CU-02 bốn khối');
        await expectMobileInputFont(main);
        const fits = await fitsWidth(contactRow(page, long.id), 'Dòng tên dài');
        expectSafe(fits, 'Tên dài phải xuống dòng trong thẻ');
      }

      await clickSafely(contactRow(page, regular.id).getByRole('button'), 'Sửa liên hệ');
      await waitModalReady(dialog);
      await expectNoOverflowInPageAndDialogs(page);
      await scrollInto(
        dialog.getByRole('textbox', { name: 'Email', exact: true }),
        'Ô cuối của hộp',
      );
      await scrollInto(dialog.locator('button[type="submit"]'), 'Nút Lưu');
      if (mobile) {
        await touchTargetsSafely(dialog, 'Hộp liên hệ');
        await expectMobileInputFont(dialog);
      }
      await clickSafely(buttonIn(dialog, 'Hủy'), 'Hủy');
      await expectState(dialog, 'hidden', 'Hộp');

      // Dòng thứ 20 sai: câu lỗi, nút xóa của dòng và hai nút cuối khối đều tới được.
      await fillField(block, 'Địa chỉ nhận 20', 'sai-dinh-dang');
      await scrollInto(buttonIn(block, SAVE_CONFIG), 'Nút Lưu cấu hình');
      await clickSafely(buttonIn(block, SAVE_CONFIG), SAVE_CONFIG);
      const error = block.getByText('Email không đúng định dạng.', { exact: true });
      await expectState(error, 'visible', 'Lỗi ở dòng cuối');
      await expectEventually(async () => {
        const ids = ((await last.getAttribute('aria-describedby')) ?? '').split(' ');
        const id = await error.getAttribute('id');
        return id !== null && ids.includes(id);
      }, 'Lỗi phải gắn vào dòng 20');
      await expectNoOverflowInPageAndDialogs(page);
      await scrollInto(last, 'Ô của dòng 20');
      await scrollInto(error, 'Câu lỗi của dòng 20');
      await scrollInto(buttonIn(block, 'Xóa địa chỉ nhận 20'), 'Nút xóa dòng 20');
      await scrollInto(buttonIn(block, 'Thêm địa chỉ nhận'), 'Nút thêm địa chỉ');
      await scrollInto(buttonIn(block, 'Bỏ thay đổi'), 'Nút Bỏ thay đổi');
      if (mobile) {
        await touchTargetsSafely(block, 'Khối cấu hình có lỗi');
      }
    }
    await page.close();

    // Ảnh: COORD sửa liên hệ, và cấu hình của ADMIN với danh sách người nhận trống.
    const sample = await createCustomer(apiCall, adminSession, `Ngân hàng Mẫu ${suffix}`);
    await createBranch(apiCall, adminSession, sample.id, 'Chi nhánh Mẫu 1');
    const person = await createContact(
      apiCall,
      adminSession,
      sample.id,
      contactInput('Liên Hệ Mẫu', '0900000113', { title: 'Chức danh mẫu', duty: 'Việc mẫu' }),
    );
    const coord = await safely(
      () =>
        createAndLoginRoleUser(browser, apiCall, loginSession, adminSession, {
          username: `dieuphoi.b.${suffix}`,
          full_name: `Điều Phối B ${suffix}`,
          role_codes: ['COORD'],
          station_ids: [],
          all_stations: true,
        }),
      'Không dựng được tài khoản và phiên riêng',
    );
    const texts = {
      vi: { cancel: 'Hủy', save: SAVE_CONFIG, title: 'Chức danh' },
      en: { cancel: 'Cancel', save: 'Save settings', title: 'Job title' },
    } as const;
    try {
      const shots = await adminSession.context.newPage();
      const coordShots = await coord.session.context.newPage();
      for (const language of ['vi', 'en'] as const) {
        const text = texts[language];
        for (const session of [adminSession, coord.session]) {
          const { full_name, email, phone } = session.me;
          const changed = await apiCall(session, 'PUT', '/me', {
            data: { full_name, email, phone, locale: language },
          });
          expect(changed.status()).toBe(200);
        }
        for (const { width, height } of [VIEWPORTS[0], VIEWPORTS[2]]) {
          const name = (label: string) => `${label}-${language}-${width}x${height}.png`;
          await safeViewport(coordShots, width, height);
          await withLiveServers(() => openCustomerDetail(coordShots, sample.id));
          const form = await openDialogBy(
            coordShots,
            contactRow(coordShots, person.id).getByRole('button'),
            'Sửa liên hệ',
          );
          await fillField(form, text.title, 'Chức danh đang sửa');
          await expectNoOverflowInPageAndDialogs(coordShots);
          await maybeCaptureScreenshot(coordShots, name('cu02-coord-sua-lien-he'));
          await scrollDialogToEnd(form);
          await inViewportSafely(coordShots, form.locator('button[type="submit"]'), 'Nút Lưu');
          await maybeCaptureScreenshot(coordShots, name('cu02-coord-sua-lien-he-cuoi'));
          await clickSafely(buttonIn(form, text.cancel), 'Hủy');
          await expectState(form, 'hidden', 'Hộp');
          await scrollSafely(contactRow(coordShots, person.id).getByRole('button'), 'Dòng liên hệ');
          await maybeCaptureScreenshot(coordShots, name('cu02-coord-khoi-lien-he'));

          await safeViewport(shots, width, height);
          await withLiveServers(() => openCustomerDetail(shots, sample.id));
          const save = buttonIn(configBlock(shots), text.save);
          await expectState(save, 'enabled', 'Nút Lưu cấu hình');
          await expectClearOfHeader(configBlock(shots));
          await expectNoOverflowInPageAndDialogs(shots);
          await maybeCaptureScreenshot(shots, name('cu02-admin-cau-hinh'));
          await safely(
            () => shots.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight)),
            'Không cuộn được trang',
          );
          await inViewportSafely(shots, save, 'Nút Lưu cấu hình');
          await maybeCaptureScreenshot(shots, name('cu02-admin-cau-hinh-cuoi'));
        }
      }
      await shots.close();
      await coordShots.close();
    } finally {
      await coord.close();
    }
  });
});
