import type { Browser, Locator, Page as PwPage, Request, Response } from '@playwright/test';
import type {
  EmailDetailDto,
  EmailTemplateDto,
  EquipmentListItemDto,
  MeDto,
  Page,
  Permission,
} from '@vpm/shared';
import { expectExactIdSet, expectSafe } from '../helpers';
import {
  createBranch,
  createCustomer,
  expectForbidden,
  isWrite,
  openCustomersPage,
  openDialogBy,
  readCustomersTotal,
  saveAndClose,
} from './customers.fixture';
import { getEquipmentViaApi, openEquipmentDetail } from './equipment-detail.fixture';
import {
  createEquipmentViaApi,
  createReadyUser,
  readEquipmentRowIds,
  readEquipmentTotal,
  signInOnOpenPage,
} from './equipment.fixture';
import { checkButton, readCountsViaApi } from './excel.fixture';
import {
  expect,
  readJson,
  type RealSession,
  type SeedEmailsInput,
  type SeedEmailsResult,
  test,
  WEB_ORIGIN,
} from './fixture';
import {
  type ApiTrace,
  expectMenu,
  expectNoTrace,
  expectTabTitle,
  failedOutcome,
  firstMeAfterDenied,
  holdNextGet,
  isGetOk,
  matchesApi,
  type NetStep,
  patchUserViaApi,
  returnToTab,
  setRolePermissionsViaApi,
  signOutFromHeader,
  traceApi,
} from './gd1.fixture';
import { MAIL } from './mailbox.fixture';
import { SCREEN_ROUTES, type ScreenCode } from './screen-routes';
import { calendarRow, listAuditForRecord, setLocaleViaApi } from './sla.fixture';
import {
  type ApiCallFn,
  createAndLoginRoleUser,
  createFourLevelStationTree,
  createTeamViaApi,
  type CreateTestUserInput,
  createUserViaApi,
  type LoginSessionFn,
} from './teams.fixture';
import {
  blankPages,
  clickSafely,
  closeSafely,
  expectCount,
  expectEventually,
  expectPath,
  expectState,
  expectText,
  fillField,
  safely,
  uniqueSuffix,
} from './users.fixture';

type Locale = 'vi' | 'en';
const NO_ACCESS = { vi: 'Không có quyền', en: 'Access denied' } as const;
const NOT_FOUND = { vi: 'Không tìm thấy trang', en: 'Page not found' } as const;
/** Terminal No. của thư `MAIL.dmarcFail` theo `expected.json`. */
const MAIL_TERMINAL = '80900043';

interface ScreenData {
  customerId: number;
  customerName: string;
  branchId: number;
  equipmentId: number;
  serialNo: string;
  emailId: number;
  emailSubject: string;
  templateId: number;
  templateName: string;
}

interface ScreenContract {
  code: ScreenCode;
  /** Id thay vào `:id` của đường dẫn trong `SCREEN_ROUTES`. */
  id?: (d: ScreenData) => number;
  tab: Record<Locale, string>;
  heading: Record<Locale, string> | ((d: ScreenData) => string);
  /** AD-03, AD-04 đang dùng cấp 2 (ghi ở #147), các màn khác cấp 1. */
  headingLevel?: 2;
  /** Phần tử chỉ có khi dữ liệu của màn đã về. */
  ready: (page: PwPage, d: ScreenData) => Locator;
  /** GET phải phát ra và trả 200. `:id` được thay bằng id của bản ghi đang mở. */
  must: readonly string[];
  /** GET tham chiếu được phép, cũng phải trả 200. */
  mayRead: readonly string[];
}

const ALWAYS: readonly string[] = ['/me', '/me/preferences'];
const byTestId = (id: string) => (page: PwPage) => page.getByTestId(id);

/** Kiểu `Record` ép mỗi mã trong `SCREEN_ROUTES` có đúng một hợp đồng. */
const CONTRACTS: Record<ScreenCode, Omit<ScreenContract, 'code'>> = {
  'AUTH-02': {
    tab: { vi: 'Tài khoản', en: 'Account' },
    heading: { vi: 'Tài khoản', en: 'Account' },
    ready: (page) =>
      page.getByRole('heading', { level: 2, name: /^(Thông tin cá nhân|Personal profile)$/ }),
    must: [],
    mayRead: [],
  },
  'AD-01': {
    tab: { vi: 'Người dùng', en: 'Users' },
    heading: { vi: 'Người dùng và vai trò', en: 'Users and roles' },
    ready: byTestId('users-total'),
    must: ['/users'],
    mayRead: ['/roles', '/stations', '/teams'],
  },
  'AD-02': {
    tab: { vi: 'Trạm dịch vụ', en: 'Service stations' },
    heading: { vi: 'Trạm dịch vụ', en: 'Service stations' },
    ready: byTestId('stations-total'),
    must: ['/stations'],
    mayRead: [],
  },
  'AD-03': {
    tab: { vi: 'Danh mục', en: 'Catalogs' },
    heading: { vi: 'Danh mục hệ thống', en: 'System catalogs' },
    headingLevel: 2,
    ready: (page) => page.locator('[data-catalog-row]').first(),
    must: ['/catalog/*'],
    mayRead: [],
  },
  'AD-04': {
    tab: { vi: 'Cấu hình hệ thống', en: 'System settings' },
    heading: { vi: 'Cấu hình hệ thống', en: 'System settings' },
    headingLevel: 2,
    ready: byTestId('timezone-readonly-note'),
    must: ['/settings'],
    mayRead: [],
  },
  'AD-05': {
    tab: { vi: 'Nhật ký thao tác', en: 'Audit log' },
    heading: { vi: 'Nhật ký thao tác', en: 'Audit log' },
    ready: byTestId('audit-table-total'),
    must: ['/audit'],
    mayRead: [],
  },
  'AD-06': {
    tab: { vi: 'Nhóm KTV', en: 'Technician teams' },
    heading: { vi: 'Nhóm KTV', en: 'Technician teams' },
    ready: byTestId('teams-total'),
    must: ['/teams'],
    mayRead: ['/stations'],
  },
  'CU-01': {
    tab: { vi: 'Khách hàng', en: 'Customers' },
    heading: { vi: 'Khách hàng', en: 'Customers' },
    ready: (page, d) => page.getByTestId(`customer-row-${d.customerId}`),
    must: ['/customers'],
    mayRead: [],
  },
  'CU-02': {
    id: (d) => d.customerId,
    tab: { vi: 'Chi tiết khách hàng', en: 'Customer detail' },
    heading: (d) => d.customerName,
    ready: (page, d) => page.getByTestId(`branch-row-${d.branchId}`),
    must: [
      '/customers/:id',
      '/customers/:id/branches',
      '/customers/:id/contacts',
      '/customers/:id/config',
    ],
    mayRead: ['/catalog/*'],
  },
  'EQ-01': {
    tab: { vi: 'Thiết bị', en: 'Equipment' },
    heading: { vi: 'Thiết bị', en: 'Equipment' },
    ready: (page, d) => page.getByTestId(`equipment-row-${d.equipmentId}`),
    must: ['/equipment'],
    mayRead: ['/catalog/*', '/stations', '/customers', '/sla/levels'],
  },
  'EQ-02': {
    id: (d) => d.equipmentId,
    tab: { vi: 'Chi tiết thiết bị', en: 'Equipment detail' },
    heading: (d) => d.serialNo,
    ready: byTestId('equipment-basic'),
    must: [
      '/equipment/:id',
      '/equipment/:id/modules',
      '/equipment/:id/tickets',
      '/equipment/:id/log',
    ],
    mayRead: ['/catalog/*'],
  },
  'EQ-03': {
    tab: { vi: 'Nhập thiết bị', en: 'Import equipment' },
    heading: { vi: 'Nhập thiết bị', en: 'Import equipment' },
    ready: checkButton,
    must: [],
    mayRead: [],
  },
  'SLA-01': {
    tab: { vi: 'Mức SLA', en: 'SLA levels' },
    heading: { vi: 'Mức SLA và cấu hình khách hàng', en: 'SLA levels and customer config' },
    ready: byTestId('sla-levels-count'),
    must: ['/sla/levels'],
    mayRead: ['/customers'],
  },
  'SLA-02': {
    tab: { vi: 'Lịch làm việc', en: 'Work calendars' },
    heading: { vi: 'Lịch làm việc và ngày lễ', en: 'Work calendars and holidays' },
    ready: (page) => calendarRow(page, { customer_id: null, station_id: null }),
    must: ['/sla/calendars'],
    mayRead: ['/stations'],
  },
  'EM-01': {
    tab: { vi: 'Hộp thư', en: 'Mailbox' },
    heading: { vi: 'Hộp thư', en: 'Mailbox' },
    ready: (page, d) => page.getByTestId(`email-row-${d.emailId}`),
    must: ['/emails'],
    mayRead: [],
  },
  'EM-01 chi tiết': {
    id: (d) => d.emailId,
    tab: { vi: 'Chi tiết thư', en: 'Email detail' },
    heading: (d) => d.emailSubject,
    ready: byTestId('email-header'),
    // Thư gốc (`/emails/:id/source`) chỉ được tải khi bấm xem, nên không có ở đây.
    must: ['/emails/:id'],
    mayRead: [],
  },
  'EM-02': {
    tab: { vi: 'Hàng đợi thư', en: 'Mail queue' },
    heading: { vi: 'Hàng đợi thư', en: 'Mail queue' },
    ready: (page, d) => page.getByTestId(`email-row-${d.emailId}`),
    must: ['/emails/queue', '/emails/queue/alert'],
    mayRead: [],
  },
  'EM-03': {
    tab: { vi: 'Kiểm tra đọc thư', en: 'Email reading review' },
    heading: { vi: 'Kiểm tra đọc thư', en: 'Email reading review' },
    ready: byTestId('email-reviews-summary'),
    must: ['/emails/reviews', '/emails/reviews/summary'],
    mayRead: [],
  },
  'EM-04': {
    tab: { vi: 'Mẫu email', en: 'Email templates' },
    heading: { vi: 'Mẫu email', en: 'Email templates' },
    ready: (page, d) => page.getByTestId(`email-template-row-${d.templateId}`),
    must: ['/emails/templates'],
    mayRead: [],
  },
  'EM-04 chi tiết': {
    id: (d) => d.templateId,
    tab: { vi: 'Chi tiết mẫu email', en: 'Email template detail' },
    heading: (d) => d.templateName,
    ready: byTestId('email-template-header'),
    must: ['/emails/templates/:id'],
    mayRead: [],
  },
  'EM-05': {
    tab: { vi: 'Giám sát thư', en: 'Mail monitoring' },
    heading: { vi: 'Giám sát thư', en: 'Mail monitoring' },
    ready: byTestId('email-health-waiting-value'),
    must: ['/emails/health'],
    mayRead: [],
  },
};

const SCREENS: readonly ScreenContract[] = (Object.keys(SCREEN_ROUTES) as ScreenCode[]).map(
  (code) => ({ code, ...CONTRACTS[code] }),
);

/** Đường cụ thể để mở màn, `:id` thay bằng id của bản ghi đã gieo. */
const pathOf = ({ code, id }: ScreenContract, d: ScreenData): string =>
  id === undefined ? SCREEN_ROUTES[code] : SCREEN_ROUTES[code].replace(':id', String(id(d)));

type Override = Partial<Pick<ScreenContract, 'must' | 'mayRead' | 'ready'>>;

interface RoleView {
  menu: Record<Locale, readonly string[]>;
  /** Màn mở được. `{}`: đúng bảng chung. Có khóa thì khóa đó thay bảng chung. */
  open: Readonly<Partial<Record<ScreenCode, Override>>>;
}

const CU02_WITHOUT_CONFIG: Override = {
  must: ['/customers/:id', '/customers/:id/branches', '/customers/:id/contacts'],
};

const ADMIN_VIEW: RoleView = {
  menu: {
    vi: [
      'Hộp thư',
      'Hàng đợi thư',
      'Kiểm tra đọc thư',
      'Khách hàng',
      'Thiết bị',
      'Nhập thiết bị',
      'Người dùng',
      'Trạm dịch vụ',
      'Nhóm KTV',
      'Danh mục',
      'Cấu hình hệ thống',
      'Mức SLA',
      'Lịch làm việc',
      'Mẫu email',
      'Giám sát thư',
      'Nhật ký thao tác',
      'Tài khoản',
    ],
    en: [
      'Mailbox',
      'Mail queue',
      'Email reading review',
      'Customers',
      'Equipment',
      'Import equipment',
      'Users',
      'Service stations',
      'Technician teams',
      'Catalogs',
      'System settings',
      'SLA levels',
      'Work calendars',
      'Email templates',
      'Mail monitoring',
      'Audit log',
      'Account',
    ],
  },
  open: Object.fromEntries(SCREENS.map(({ code }) => [code, {}])),
};

const COORD_VIEW: RoleView = {
  menu: {
    vi: [
      'Hộp thư',
      'Hàng đợi thư',
      'Kiểm tra đọc thư',
      'Khách hàng',
      'Thiết bị',
      'Nhóm KTV',
      'Nhật ký thao tác',
      'Tài khoản',
    ],
    en: [
      'Mailbox',
      'Mail queue',
      'Email reading review',
      'Customers',
      'Equipment',
      'Technician teams',
      'Audit log',
      'Account',
    ],
  },
  open: {
    'AUTH-02': {},
    'AD-05': {},
    'AD-06': {},
    'CU-01': {},
    'CU-02': CU02_WITHOUT_CONFIG,
    'EQ-01': { mayRead: ['/catalog/*', '/stations', '/customers'] },
    'EQ-02': {},
    'EM-01': {},
    'EM-01 chi tiết': {},
    'EM-02': {},
    'EM-03': {},
  },
};

const ACCOUNT_ONLY_VIEW: RoleView = {
  menu: { vi: ['Tài khoản'], en: ['Account'] },
  open: { 'AUTH-02': {} },
};

const CUSTOM_PERMISSIONS: readonly Permission[] = [
  'role.manage',
  'customer.view',
  'sla.manage',
  'email_template.manage',
];
const CUSTOM_VIEW: RoleView = {
  menu: {
    vi: [
      'Khách hàng',
      'Người dùng',
      'Mức SLA',
      'Lịch làm việc',
      'Mẫu email',
      'Giám sát thư',
      'Tài khoản',
    ],
    en: [
      'Customers',
      'Users',
      'SLA levels',
      'Work calendars',
      'Email templates',
      'Mail monitoring',
      'Account',
    ],
  },
  open: {
    'AUTH-02': {},
    'AD-01': { must: ['/roles'], mayRead: [], ready: byTestId('roles-total') },
    'CU-01': {},
    'CU-02': CU02_WITHOUT_CONFIG,
    'SLA-01': {},
    'SLA-02': {},
    'EM-04': {},
    'EM-04 chi tiết': {},
    'EM-05': {},
  },
};

/** Chỉ in mẫu viết sẵn: đường lạ có thể mang tên hay S/N, không được vào log. */
const describePath = (path: string): string =>
  [
    ...ALWAYS,
    ...SCREENS.flatMap(({ must, mayRead }) => [...must, ...mayRead]),
    // Không màn nào được tự gọi, nhưng cần tên để lỗi nói đúng chỗ.
    '/emails/:id/source',
  ].find((item) => matchesApi(item, path)) ?? 'đường lạ';

/** Mỗi chỗ sai một dòng: GET thiếu, GET thừa, GET không trọn vẹn 200, yêu cầu ghi. */
function findTraceProblems(
  events: ReturnType<ApiTrace['events']>,
  screen: Pick<ScreenContract, 'must' | 'mayRead'>,
  openId: number | null,
): string[] {
  const exact = (item: string) => item.replace(':id', String(openId));
  const allowed = [...ALWAYS, ...screen.must.map(exact), ...screen.mayRead];
  const problems: string[] = [];
  for (const event of events) {
    const shown = describePath(event.path);
    if (event.method !== 'GET') problems.push(`ghi ở ${shown}`);
    else if (!allowed.some((item) => matchesApi(item, event.path))) problems.push(`thừa ${shown}`);
    else if (!isGetOk(event))
      problems.push(`${event.status ?? 'chưa có mã'}, ${event.end} ở ${shown}`);
  }
  for (const item of screen.must) {
    if (!events.some((event) => isGetOk(event) && matchesApi(exact(item), event.path))) {
      problems.push(`thiếu ${item}`);
    }
  }
  return problems;
}

async function checkScreen(
  page: PwPage,
  trace: ApiTrace,
  screen: ScreenContract,
  d: ScreenData,
  locale: Locale,
): Promise<void> {
  const path = pathOf(screen, d);
  const last = Number(path.split('/').at(-1));
  trace.clear();
  await page.goto(path);
  await expectTabTitle(page, screen.tab[locale], screen.code);
  const heading = typeof screen.heading === 'function' ? screen.heading(d) : screen.heading[locale];
  await expectText(
    page.getByRole('heading', { level: screen.headingLevel ?? 1 }).first(),
    heading,
    screen.code,
  );
  // Không thấy dữ liệu thì vẫn so tập GET, để lỗi nêu đúng yêu cầu nào chưa về.
  const shown = await expectState(screen.ready(page, d), 'visible', screen.code).then(
    () => true,
    () => false,
  );
  if (shown) await page.waitForLoadState('networkidle');
  const problems = findTraceProblems(trace.events(), screen, Number.isInteger(last) ? last : null);
  expect(
    shown ? problems : ['chưa thấy dữ liệu của màn', ...problems],
    `${screen.code}: dữ liệu và yêu cầu của màn`,
  ).toEqual([]);
}

/** Trang báo lỗi: đúng tiêu đề, có đọc phiên và không gọi gì khác. */
async function checkMessagePage(
  page: PwPage,
  trace: ApiTrace,
  path: string,
  title: string,
): Promise<void> {
  trace.clear();
  await page.goto(path);
  await expectText(page.getByRole('heading', { level: 1 }), title, 'Trang báo lỗi');
  await expectTabTitle(page, title, 'Trang báo lỗi');
  await page.waitForLoadState('networkidle');
  const events = trace.events();
  expectSafe(
    events.length > 0 && events.every((event) => isGetOk(event) && event.path === '/me'),
    'Trang báo lỗi chỉ được GET /me và phải thành công',
  );
}

async function checkRole(
  session: RealSession,
  view: RoleView,
  data: ScreenData,
  apiCall: ApiCallFn,
  withLiveServers: <T>(action: () => Promise<T>) => Promise<T>,
): Promise<void> {
  for (const locale of ['vi', 'en'] as const) {
    await setLocaleViaApi(apiCall, session, locale);
    const page = await session.context.newPage();
    const trace = traceApi(page);
    for (const screen of SCREENS) {
      await test.step(`${screen.code} ${locale}`, async () => {
        const override = view.open[screen.code];
        await withLiveServers(() =>
          override === undefined
            ? checkMessagePage(page, trace, pathOf(screen, data), NO_ACCESS[locale])
            : checkScreen(page, trace, { ...screen, ...override }, data, locale),
        );
      });
    }
    await expectMenu(page, view.menu[locale], `Menu ${locale}`);
    await page.close();
  }
}

/** Bọc helper cũ để lỗi dựng người không in tên đăng nhập. */
const loginAs = (
  browser: Browser,
  apiCall: ApiCallFn,
  loginSession: LoginSessionFn,
  adminSession: RealSession,
  input: Omit<CreateTestUserInput, 'full_name' | 'all_stations'>,
) =>
  safely(
    () =>
      createAndLoginRoleUser(browser, apiCall, loginSession, adminSession, {
        full_name: 'Người Dùng Thử',
        all_stations: false,
        ...input,
      }),
    'Không dựng được người dùng của vai',
  );

async function readOwnMe(response: Response | null, userId: number): Promise<MeDto> {
  if (response === null) throw new Error('GET /me phải có phản hồi');
  expect(response.status(), 'GET /me phải trả 200').toBe(200);
  const me = await readJson<MeDto>(response, 'GET /me');
  expectSafe(me.id === userId, 'Phải vẫn là cùng một người');
  return me;
}

/** Làm `action` rồi trả GET `/me` kế tiếp. Bị 403 thì dùng `readMeAfterDenied`. */
async function readNextMe(
  page: PwPage,
  userId: number,
  action: () => Promise<unknown>,
): Promise<MeDto> {
  const [response] = await Promise.all([
    safely(
      () =>
        page.waitForResponse(
          (res) => res.request().method() === 'GET' && new URL(res.url()).pathname === '/api/v1/me',
          { timeout: 10_000 },
        ),
      'Trang phải đọc lại phiên',
    ),
    action(),
  ]);
  return readOwnMe(response, userId);
}

/**
 * Làm `action`, chờ đúng yêu cầu `denied` nhận 403 `FORBIDDEN`, rồi trả `/me` của chính yêu cầu
 * mà trang GỬI sau phản hồi 403 đó.
 */
async function readMeAfterDenied(
  page: PwPage,
  userId: number,
  denied: { method: string; path: string },
  action: () => Promise<void>,
): Promise<MeDto> {
  const steps: NetStep<Request>[] = [];
  const add = (req: Request, status: number | null) => {
    const { pathname } = new URL(req.url());
    const path = pathname.replace(/^\/api\/v1/, '');
    steps.push({ id: req, method: req.method(), path, status });
  };
  const onRequest = (req: Request) => add(req, null);
  const onResponse = (res: Response) => add(res.request(), res.status());
  page.on('request', onRequest);
  page.on('response', onResponse);
  try {
    await action();
    await expectEventually(
      () => Promise.resolve(firstMeAfterDenied(steps, denied).denied !== null),
      'Thao tác khi đã mất quyền phải nhận 403',
    );
    await expectEventually(
      () => Promise.resolve(firstMeAfterDenied(steps, denied).me !== null),
      'Trang phải đọc lại phiên sau 403',
    );
  } finally {
    page.off('request', onRequest);
    page.off('response', onResponse);
  }
  const found = firstMeAfterDenied(steps, denied);
  const refusal = await safely(() => found.denied!.response(), 'Không đọc được phản hồi 403');
  const { code } = await readJson<{ code?: string }>(refusal!, 'phản hồi 403');
  expectSafe(code === 'FORBIDDEN', 'Phải từ chối đúng mã FORBIDDEN');
  return readOwnMe(
    await safely(() => found.me!.response(), 'Không đọc được phản hồi GET /me'),
    userId,
  );
}

/** Yêu cầu gửi trước mốc này chắc chắn đã được ghi lại. */
const flushRequests = (page: PwPage) =>
  safely(
    () => page.evaluate(() => fetch('/logo-vpm.png').then(() => undefined)),
    'Không gửi được yêu cầu làm mốc',
  );

const button = (scope: PwPage | Locator, name: string) =>
  scope.getByRole('button', { name, exact: true });

test.describe('GĐ1: quyền và phiên trên mọi màn', () => {
  test.afterEach(async ({ context }) => {
    await blankPages(context);
  });

  async function seedScreens(
    apiCall: ApiCallFn,
    adminSession: RealSession,
    seedEmails: (input: SeedEmailsInput) => Promise<SeedEmailsResult>,
  ) {
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const branch = await createBranch(apiCall, adminSession, customer.id, `Nhánh ${suffix}`);
    const machine = await createEquipmentViaApi(apiCall, adminSession, {
      serial_no: `SN-${suffix}`,
      customer_id: customer.id,
      branch_id: branch.id,
      station_id: tree.level2.id,
    });
    // Chỉ thư giao việc mới được khớp máy. Thư này là `Assigned` mà vẫn vào hàng đợi (DMARC fail), nên
    // một thư dùng được cho cả hộp thư, chi tiết và hàng đợi. Máy của thư ở trạm con của trạm COORD.
    const { emails } = await seedEmails({
      files: [MAIL.dmarcFail],
      equipment: [{ terminal_no: MAIL_TERMINAL, station_id: tree.level2.id }],
    });
    const emailId = emails[0]!.id;
    const mailRes = await apiCall(adminSession, 'GET', `/emails/${emailId}`);
    expect(mailRes.status(), 'GET /emails/:id phải trả 200').toBe(200);
    const mail = await readJson<EmailDetailDto>(mailRes, 'GET /emails/:id');
    expectSafe(
      mail.state === 'HANG_DOI_TAY' && mail.equipment?.station.id === tree.level2.id,
      'Thư mẫu phải ở hàng đợi và khớp máy ở trạm con',
    );
    const templatesRes = await apiCall(adminSession, 'GET', '/emails/templates');
    expect(templatesRes.status(), 'GET /emails/templates phải trả 200').toBe(200);
    const [template] = await readJson<EmailTemplateDto[]>(templatesRes, 'GET /emails/templates');
    expectSafe(template !== undefined, 'Phải có mẫu email của bộ gieo thư');
    const data: ScreenData = {
      customerId: customer.id,
      customerName: customer.name,
      branchId: branch.id,
      equipmentId: machine.id,
      serialNo: machine.serial_no,
      emailId,
      emailSubject: mail.subject.replace(/\s+/g, ' ').trim(),
      templateId: template!.id,
      templateName: template!.name,
    };
    return { suffix, stationId: tree.level1.id, data };
  }

  test('P1a: ADMIN mở đủ 20 màn, vi và en', async ({
    adminSession,
    apiCall,
    seedEmails,
    withLiveServers,
  }) => {
    test.setTimeout(180_000);
    const ok = { method: 'GET', path: '/customers/7', status: 200, end: 'finished' } as const;
    const read = { ...ok, path: '/catalog/OS' };
    const contract = { must: ['/customers/:id'], mayRead: ['/catalog/*'] };
    const problems = (...events: Parameters<typeof findTraceProblems>[0]) =>
      findTraceProblems(events, contract, 7);
    expect(problems(ok, read)).toEqual([]);
    expect(problems({ ...ok, path: '/customers/8' })).toEqual([
      'thừa /customers/:id',
      'thiếu /customers/:id',
    ]);
    expect(problems(ok, { ...read, status: 500 })).toEqual(['500, finished ở /catalog/*']);
    expect(problems(ok, { ...read, status: null, end: 'failed' })).toEqual([
      'chưa có mã, failed ở /catalog/*',
    ]);
    expect(problems(ok, { ...read, status: null, end: 'pending' })).toEqual([
      'chưa có mã, pending ở /catalog/*',
    ]);
    expect(problems(ok, { ...read, end: 'failed' })).toEqual(['200, failed ở /catalog/*']);
    expect(problems(ok, { ...ok, method: 'PUT' })).toEqual(['ghi ở /customers/:id']);
    expect(problems(ok, { ...ok, path: '/la/chuoi-danh-dau' })).toEqual(['thừa đường lạ']);
    expect(matchesApi('/emails/:id', '/emails/queue'), ':id không được nuốt queue').toBe(false);
    expect(
      matchesApi('/emails/:id', '/emails/queue/alert'),
      ':id không được nuốt queue/alert',
    ).toBe(false);

    const { data } = await seedScreens(apiCall, adminSession, seedEmails);
    await checkRole(adminSession, ADMIN_VIEW, data, apiCall, withLiveServers);
  });

  test('P1b: COORD mở đúng 10 màn, 10 màn kia bị chặn, vi và en', async ({
    adminSession,
    apiCall,
    browser,
    loginSession,
    seedEmails,
    withLiveServers,
  }) => {
    test.setTimeout(180_000);
    const { data, stationId, suffix } = await seedScreens(apiCall, adminSession, seedEmails);
    const coord = await loginAs(browser, apiCall, loginSession, adminSession, {
      username: `coord.${suffix}`,
      role_codes: ['COORD'],
      station_ids: [stationId],
    });
    try {
      await checkRole(coord.session, COORD_VIEW, data, apiCall, withLiveServers);
      await expectForbidden(
        await apiCall(coord.session, 'GET', `/customers/${data.customerId}/config`),
        'COORD đọc cấu hình khách hàng',
      );
    } finally {
      await coord.close();
    }
  });

  test('P1c: TEAM_LEAD, ENG, CUSTOMER_SIGNER chỉ có Tài khoản, vi và en', async ({
    adminSession,
    apiCall,
    browser,
    loginSession,
    seedEmails,
    withLiveServers,
  }) => {
    test.setTimeout(300_000);
    const { data, stationId, suffix } = await seedScreens(apiCall, adminSession, seedEmails);
    const paths = ['/audit', '/equipment/export', `/equipment/${data.equipmentId}/log`];
    const coord = await loginAs(browser, apiCall, loginSession, adminSession, {
      username: `coord.${suffix}`,
      role_codes: ['COORD'],
      station_ids: [stationId],
    });
    try {
      for (const path of paths) {
        const res = await apiCall(coord.session, 'GET', path);
        expect(res.status(), 'Đối chứng: COORD phải đọc được').toBe(200);
      }
    } finally {
      await coord.close();
    }
    for (const role of ['TEAM_LEAD', 'ENG', 'CUSTOMER_SIGNER'] as const) {
      const user = await loginAs(browser, apiCall, loginSession, adminSession, {
        username: `${role.toLowerCase()}.${suffix}`,
        role_codes: [role],
        station_ids: role === 'CUSTOMER_SIGNER' ? [] : [stationId],
        ...(role === 'CUSTOMER_SIGNER'
          ? { customer_id: data.customerId, branch_ids: [data.branchId] }
          : {}),
      });
      try {
        expect(user.session.me.permissions.includes('team.view'), role).toBe(role === 'TEAM_LEAD');
        await checkRole(user.session, ACCOUNT_ONLY_VIEW, data, apiCall, withLiveServers);
        for (const path of paths) {
          await expectForbidden(await apiCall(user.session, 'GET', path), `${role} gọi thẳng API`);
        }
      } finally {
        await user.close();
      }
    }
  });

  test('P1d: vai trò tự tạo chỉ mở đúng màn theo quyền, vi và en', async ({
    adminSession,
    apiCall,
    loginWithPermissions,
    seedEmails,
    withLiveServers,
  }) => {
    test.setTimeout(180_000);
    const { data } = await seedScreens(apiCall, adminSession, seedEmails);
    const custom = await loginWithPermissions({ permissions: CUSTOM_PERMISSIONS });
    await checkRole(custom, CUSTOM_VIEW, data, apiCall, withLiveServers);
  });

  test('P2: chưa đăng nhập thì mọi màn về đăng nhập, không gọi API nghiệp vụ', async ({
    adminSession,
    apiCall,
    browser,
    seedEmails,
    withLiveServers,
  }) => {
    const { data } = await seedScreens(apiCall, adminSession, seedEmails);
    const context = await browser.newContext({ baseURL: WEB_ORIGIN });
    try {
      const page = await context.newPage();
      const trace = traceApi(page);
      for (const screen of SCREENS) {
        await test.step(screen.code, async () => {
          const path = pathOf(screen, data);
          trace.clear();
          await withLiveServers(() => page.goto(path).then(() => undefined));
          await expectPath(page, `/dang-nhap?next=${encodeURIComponent(path)}`);
          await expectState(button(page, 'Đăng nhập'), 'visible', 'Nút Đăng nhập');
          await page.waitForLoadState('networkidle');
          const events = trace.events();
          expectSafe(
            events.length > 0 &&
              events.every(
                (event) => event.method === 'GET' && event.path === '/me' && event.status === 401,
              ),
            'Chưa đăng nhập thì chỉ được GET /me và nhận 401',
          );
        });
      }
    } finally {
      await closeSafely(context);
    }
  });

  test('P3: id sai và /moi báo không tìm thấy, không gọi API nghiệp vụ, vi và en', async ({
    adminSession,
    apiCall,
    withLiveServers,
  }) => {
    for (const locale of ['vi', 'en'] as const) {
      await setLocaleViaApi(apiCall, adminSession, locale);
      const page = await adminSession.context.newPage();
      const trace = traceApi(page);
      for (const path of [
        '/khach-hang/0',
        '/thiet-bi/2147483648',
        '/thiet-bi/moi',
        '/hop-thu/0',
        '/hop-thu/2147483648',
        '/hop-thu/moi',
        '/mau-email/0',
        '/mau-email/2147483648',
        '/mau-email/moi',
      ]) {
        await withLiveServers(() => checkMessagePage(page, trace, path, NOT_FOUND[locale]));
      }
      await page.close();
    }
  });

  test('P8: mất quyền khi hộp đang mở', async ({
    adminSession,
    apiCall,
    loginWithPermissions,
    withLiveServers,
  }) => {
    // Đối chứng: `/me` gửi trước 403 mà về sau 403, PUT `/me`, hay 403 của yêu cầu khác đều bị bỏ.
    const denied = { method: 'POST', path: '/customers' };
    const step = (id: string, method: string, path: string, status: number | null) => ({
      id,
      method,
      path,
      status,
    });
    const refused = step('ghi', 'POST', '/customers', 403);
    const late = [
      step('sớm', 'GET', '/me', null),
      refused,
      step('sớm', 'GET', '/me', 200),
      step('sửa', 'PUT', '/me', null),
    ];
    expect(firstMeAfterDenied(late, denied)).toEqual({ denied: 'ghi', me: null });
    expect(firstMeAfterDenied([...late, step('đúng', 'GET', '/me', null)], denied).me).toBe('đúng');
    const other = [step('đọc', 'GET', '/customers', 403), step('sau', 'GET', '/me', null)];
    expect(firstMeAfterDenied(other, denied)).toEqual({ denied: null, me: null });

    const suffix = uniqueSuffix();
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const user = await loginWithPermissions({
      permissions: ['customer.view', 'customer.manage'],
    });
    const roleCode = user.me.roles[0]!;
    const page = await user.context.newPage();
    const trace = traceApi(page);
    await withLiveServers(() => openCustomersPage(page));
    const total = await readCustomersTotal(page);
    const draft = `Nháp ${suffix}`;
    const dialog = await openDialogBy(page, button(page, 'Tạo khách hàng'), 'Tạo khách hàng');
    await fillField(dialog, 'Tên khách hàng', draft);
    await fillField(dialog, 'Địa chỉ đăng ký', `Số 1 ${suffix}`);
    await setRolePermissionsViaApi(apiCall, adminSession, roleCode, ['customer.view']);
    trace.clear();
    const viewer = await readMeAfterDenied(
      page,
      user.me.id,
      { method: 'POST', path: '/customers' },
      () => clickSafely(button(dialog, 'Lưu'), 'Lưu'),
    );
    expect(viewer.permissions).toEqual(['customer.view']);
    await expectState(dialog, 'hidden', 'Hộp tạo khách hàng');
    await expectCount(button(page, 'Tạo khách hàng'), 0, 'Nút Tạo khách hàng');
    await expectState(page.getByTestId(`customer-row-${customer.id}`), 'visible', 'Danh sách');
    await expectNoTrace(page, [draft, `Số 1 ${suffix}`], 'Nháp phải mất');
    await expectEventually(
      () =>
        Promise.resolve(
          trace.events().some((event) => isGetOk(event) && event.path === '/customers'),
        ),
      'Danh sách phải tải lại sau khi đổi quyền',
    );
    const counts = await readCountsViaApi(apiCall, adminSession);
    expect(counts.customers, 'Không được có khách hàng mới').toBe(total);

    await setRolePermissionsViaApi(apiCall, adminSession, roleCode, []);
    // Từ khóa mới thì khóa truy vấn mới, nên màn chắc chắn gửi GET.
    await fillField(page, 'Tìm khách hàng', customer.name);
    trace.clear();
    const nobody = await readMeAfterDenied(
      page,
      user.me.id,
      { method: 'GET', path: '/customers' },
      () => clickSafely(button(page, 'Tìm'), 'Tìm'),
    );
    expect(nobody.permissions).toEqual([]);
    await expectText(page.getByRole('heading', { level: 1 }), NO_ACCESS.vi, 'Tiêu đề');
    await expectNoTrace(page, [customer.name], 'Tên khách hàng phải mất');
    await expectMenu(page, ['Tài khoản'], 'Menu sau khi mất quyền');
  });

  test('P9: thu trạm khi hộp nhóm đang mở', async ({
    adminSession,
    apiCall,
    loginWithPermissions,
    withLiveServers,
  }) => {
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const stations = [tree.level1.id, tree.otherRoot.id] as const;
    const teams = [];
    for (const [index, stationId] of stations.entries()) {
      const lead = await safely(
        () =>
          createUserViaApi(apiCall, adminSession, {
            username: `tn${index}.${suffix}`,
            full_name: `Trưởng ${index} ${suffix}`,
            role_codes: ['TEAM_LEAD'],
            station_ids: [stationId],
            all_stations: false,
          }),
        'Không dựng được trưởng nhóm',
      );
      teams.push(
        await createTeamViaApi(apiCall, adminSession, {
          station_id: stationId,
          name: `Nhóm ${index} ${suffix}`,
          lead_user_id: lead.user.id,
          active: true,
        }),
      );
    }
    const [teamA, teamB] = teams as [(typeof teams)[0], (typeof teams)[0]];
    const user = await loginWithPermissions({
      permissions: ['team.view', 'team.manage'],
      stationIds: stations,
    });
    const page = await user.context.newPage();
    const trace = traceApi(page);
    await page.clock.install();
    await withLiveServers(() => page.goto('/nhom-ktv').then(() => undefined));
    await openDialogBy(page, button(page, `Sửa nhóm ${teamB.name}`), 'Sửa nhóm');
    const dialog = page.getByRole('dialog');
    await patchUserViaApi(apiCall, adminSession, user.me.id, { station_ids: [stations[0]] });

    expect(user.me.stations.all, 'Người thử phải theo từng trạm').toBe(false);
    trace.clear();
    await returnToTab(page, 10_000);
    await flushRequests(page);
    expect(trace.events().length, 'Mới 10 giây thì chưa đọc lại phiên').toBe(0);
    await expectState(dialog, 'visible', 'Hộp sửa nhóm');

    const me = await readNextMe(page, user.me.id, () => returnToTab(page, 61_000));
    // Máy chủ trả trạm được gán kèm mọi trạm con.
    const inA = [tree.level1.id, tree.level2.id, tree.level3.id, tree.level4.id];
    expect(me.stations.all).toBe(false);
    expectExactIdSet(me.stations.ids, inA, 'Trạm còn lại của người dùng');
    await expectState(dialog, 'hidden', 'Hộp sửa nhóm');
    await expectState(button(page, `Sửa nhóm ${teamA.name}`), 'visible', 'Nhóm của trạm A');
    await expectNoTrace(page, [teamB.name], 'Nhóm của trạm B phải mất');
    await expectEventually(
      () =>
        Promise.resolve(trace.events().some((event) => isGetOk(event) && event.path === '/teams')),
      'Danh sách nhóm phải tải lại',
    );
    expect(trace.events().filter(({ method }) => method !== 'GET').length).toBe(0);
  });

  test('P10: phản hồi cũ sau khi thu trạm', async ({
    adminSession,
    apiCall,
    loginWithPermissions,
    withLiveServers,
  }) => {
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const stations = [tree.level1.id, tree.otherRoot.id] as const;
    const machines = [];
    for (const [index, stationId] of stations.entries()) {
      machines.push(
        await createEquipmentViaApi(apiCall, adminSession, {
          serial_no: `SN${index}-${suffix}`,
          customer_id: customer.id,
          station_id: stationId,
        }),
      );
    }
    const ids = machines.map(({ id }) => id);
    const user = await loginWithPermissions({
      permissions: ['equipment.view'],
      stationIds: stations,
    });

    expect(user.me.stations.all, 'Người thử phải theo từng trạm').toBe(false);

    // Đối chứng: lỗi của chính helper hay lỗi mạng không được tính là trang tự hủy.
    expect(failedOutcome('net::ERR_ABORTED', false)).toBe('cancelled');
    expect(failedOutcome('net::ERR_ABORTED', true)).toBe('error');
    expect(failedOutcome('net::ERR_FAILED', false)).toBe('error');

    // Đối chứng: không đổi trạm thì phản hồi được giữ vẫn tới trang.
    const control = await user.context.newPage();
    const kept = await holdNextGet<Page<EquipmentListItemDto>>(control, '/equipment');
    await withLiveServers(() => control.goto('/thiet-bi').then(() => undefined));
    expectExactIdSet(
      (await kept.received).items.map(({ id }) => id),
      ids,
      'Đối chứng',
    );
    expect(await kept.release()).toBe('delivered');
    await expectState(control.getByTestId(`equipment-row-${ids[1]}`), 'visible', 'Máy trạm B');
    expectExactIdSet(
      await readEquipmentRowIds(control),
      ids,
      'Đối chứng không thu trạm phải hiện đủ hai máy',
    );
    expect(await readEquipmentTotal(control)).toBe(2);
    await control.close();

    const page = await user.context.newPage();
    await page.clock.install();
    const held = await holdNextGet<Page<EquipmentListItemDto>>(page, '/equipment');
    await withLiveServers(() => page.goto('/thiet-bi').then(() => undefined));
    expectExactIdSet(
      (await held.received).items.map(({ id }) => id),
      ids,
      'Phản hồi đang giữ',
    );
    expect(held.outcome(), 'Yêu cầu phải đang được giữ').toBeNull();
    await page.evaluate((testId) => {
      const flags = window as unknown as { __seen?: boolean };
      const selector = `[data-testid="${testId}"]`;
      flags.__seen = false;
      // Xét cả nút vừa thêm, để bắt dòng được thêm rồi gỡ trong cùng một đợt.
      new MutationObserver((records) => {
        const added = records.flatMap(({ addedNodes }) => [...addedNodes]);
        flags.__seen ||= added.some(
          (node) =>
            node instanceof Element &&
            (node.matches(selector) || node.querySelector(selector) !== null),
        );
      }).observe(document.body, { childList: true, subtree: true });
    }, `equipment-row-${ids[1]}`);
    await patchUserViaApi(apiCall, adminSession, user.me.id, { station_ids: [stations[0]] });
    const me = await readNextMe(page, user.me.id, () => returnToTab(page, 61_000));
    // Máy chủ trả trạm được gán kèm mọi trạm con.
    const inA = [tree.level1.id, tree.level2.id, tree.level3.id, tree.level4.id];
    expect(me.stations.all).toBe(false);
    expectExactIdSet(me.stations.ids, inA, 'Trạm còn lại của người dùng');
    await expectState(page.getByTestId(`equipment-row-${ids[0]}`), 'visible', 'Máy trạm A');
    expect(await readEquipmentTotal(page)).toBe(1);
    // Trang phải tự hủy TRƯỚC khi phản hồi được thả.
    await expectEventually(
      () => Promise.resolve(held.outcome() !== null),
      'Trang phải hủy yêu cầu cũ',
    );
    expect(await held.release()).toBe('cancelled');
    await flushRequests(page);
    const seen = await page.evaluate(() => (window as unknown as { __seen?: boolean }).__seen);
    expect(seen, 'Máy trạm B không được hiện dù thoáng qua').toBe(false);
    expectExactIdSet(await readEquipmentRowIds(page), [ids[0]!], 'Danh sách sau khi thả');
    await expectNoTrace(page, [machines[1]!.serial_no], 'Máy trạm B phải mất');
  });

  test('P11: hai tab, đổi người', async ({
    adminSession,
    apiCall,
    browser,
    loginSession,
    withLiveServers,
  }) => {
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const people = [];
    for (const [index, stationId] of [tree.level1.id, tree.otherRoot.id].entries()) {
      const machine = await createEquipmentViaApi(apiCall, adminSession, {
        serial_no: `SN${index}-${suffix}`,
        customer_id: customer.id,
        station_id: stationId,
      });
      const fullName = `Điều Phối ${index} ${suffix}`;
      const account = await createReadyUser(browser, apiCall, loginSession, adminSession, {
        username: `dp${index}.${suffix}`,
        full_name: fullName,
        role_codes: ['COORD'],
        station_ids: [stationId],
        all_stations: false,
      });
      people.push({ machine, account, fullName });
    }
    const [first, second] = people as [(typeof people)[0], (typeof people)[0]];
    const context = await browser.newContext({ baseURL: WEB_ORIGIN });
    try {
      const tab1 = await context.newPage();
      await withLiveServers(() => tab1.goto('/dang-nhap').then(() => undefined));
      await signInOnOpenPage(tab1, first.account);
      await clickSafely(tab1.locator('nav').getByRole('link', { name: 'Thiết bị' }), 'Thiết bị');
      await expectState(
        tab1.getByTestId(`equipment-row-${first.machine.id}`),
        'visible',
        'Máy của người 1',
      );
      const tab2 = await context.newPage();
      await withLiveServers(() => tab2.goto('/tai-khoan').then(() => undefined));
      await signOutFromHeader(tab2);
      // So trọn URL: đăng xuất thì không được mang `?next=` của người cũ.
      await expectPath(tab1, '/dang-nhap');
      await expectState(button(tab1, 'Đăng nhập'), 'visible', 'Nút Đăng nhập ở tab 1');
      const old = [first.machine.serial_no, first.fullName];
      await expectNoTrace(tab1, old, 'Tab 1 còn dữ liệu người 1');

      await signInOnOpenPage(tab2, second.account);
      await expectText(tab1.getByTestId('header-user-name'), second.fullName, 'Tên ở tab 1');
      await clickSafely(tab1.locator('nav').getByRole('link', { name: 'Thiết bị' }), 'Thiết bị');
      await expectState(
        tab1.getByTestId(`equipment-row-${second.machine.id}`),
        'visible',
        'Máy của người 2',
      );
      await expectNoTrace(tab1, old, 'Tab 1 còn dữ liệu người 1 sau khi đổi người');
    } finally {
      await closeSafely(context);
    }
  });

  test('P12: nhật ký ghi đúng hai người', async ({
    adminSession,
    apiCall,
    loginWithPermissions,
    withLiveServers,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const { id } = await createEquipmentViaApi(apiCall, adminSession, {
      serial_no: `SN-${suffix}`,
      customer_id: customer.id,
      station_id: tree.level1.id,
    });
    const other = await loginWithPermissions({
      permissions: ['equipment.view', 'equipment.manage', 'customer.view'],
    });
    const mine = await adminSession.context.newPage();
    const theirs = await other.context.newPage();
    await withLiveServers(() => openEquipmentDetail(mine, id));
    await withLiveServers(() => openEquipmentDetail(theirs, id));
    const open = (page: PwPage) => openDialogBy(page, button(page, 'Sửa thiết bị'), 'Sửa thiết bị');
    const mineDialog = await open(mine);
    const theirDialog = await open(theirs);
    const log = () => listAuditForRecord(apiCall, adminSession, 'equipment', id);
    const seen = new Set((await log()).map((row) => row.id));
    const fresh = async () =>
      (await log())
        .filter((row) => !seen.has(row.id))
        .map((row) => {
          const expected = row.field === 'note' ? `Ghi chú ${suffix}` : `HD-${suffix}`;
          const valueOk = row.old_value === null && row.new_value === expected;
          return `${row.field}:${row.user_id}:${valueOk}`;
        });
    await fillField(theirDialog, 'Số hợp đồng', `HD-${suffix}`);
    await saveAndClose(theirDialog);
    await fillField(mineDialog, 'Ghi chú', `Ghi chú ${suffix}`);
    const [conflict] = await Promise.all([
      mine.waitForResponse((res) => isWrite(res.request(), 'PUT', `/equipment/${id}`)),
      clickSafely(button(mineDialog, 'Lưu'), 'Lưu'),
    ]);
    expect(conflict.status()).toBe(409);
    expectExactIdSet(await fresh(), [`contract_no:${other.me.id}:true`], 'Nhật ký sau 409');
    await clickSafely(button(mineDialog, 'Tải bản mới'), 'Tải bản mới');
    await fillField(mineDialog, 'Ghi chú', `Ghi chú ${suffix}`);
    await saveAndClose(mineDialog);
    const saved = await getEquipmentViaApi(apiCall, adminSession, id);
    expectSafe(
      saved.contract_no === `HD-${suffix}` && saved.note === `Ghi chú ${suffix}`,
      'Phải còn cả hai',
    );
    expectExactIdSet(
      await fresh(),
      [`contract_no:${other.me.id}:true`, `note:${adminSession.me.id}:true`],
      'Nhật ký của hai người',
    );
    await expectPath(mine, `/thiet-bi/${id}`);
  });
});
