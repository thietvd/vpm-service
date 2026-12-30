import type { Locator, Page as PwPage } from '@playwright/test';
import {
  type CatalogItemDto,
  type ContactDto,
  EQUIPMENT_SENSITIVE_FIELDS,
  type Page,
} from '@vpm/shared';
import { expectExactIdSet, expectNoOverflowInPageAndDialogs, expectSafe } from '../helpers';
import {
  createBranch,
  createCustomer,
  listBranches,
  listFilteredCustomers,
  openCustomerDetail,
  openCustomersPage,
  openDialogBy,
  saveAndClose,
} from './customers.fixture';
import { captureDownload } from './download.fixture';
import {
  getEquipmentViaApi,
  openEquipmentDetail,
  putBodyOfEquipment,
} from './equipment-detail.fixture';
import {
  afterEquipmentList,
  createEquipmentViaApi,
  type EquipmentFilter,
  listEquipmentViaApi,
  readEquipmentRowIds,
  sameParams,
  trackParams,
} from './equipment.fixture';
import {
  confirmImport,
  expectImportPage,
  expectStat,
  openImportPage,
  runCheck,
  uploadWorkbook,
} from './excel.fixture';
import { type ExcelCell, expect, readJson, type RealSession, test, WEB_ORIGIN } from './fixture';
import {
  expectMenu,
  expectNoTrace,
  expectTabTitle,
  filterAuditOnScreen,
  matchesApi,
} from './gd1.fixture';
import {
  calendarComparable,
  calendarRow,
  expectMobileInputFont,
  fillHoliday,
  getCalendarViaApi,
  inViewportSafely,
  listSlaLevelsViaApi,
  openCalendarDialog,
  openCalendarsPage,
  openSlaPage,
  setLocaleViaApi,
} from './sla.fixture';
import {
  type ApiCallFn,
  createStationViaApi,
  listStationsViaApi,
  listTeamsViaApi,
  updateTeamViaApi,
} from './teams.fixture';
import {
  blankPages,
  clickSafely,
  closeSafely,
  expectCount,
  expectEventually,
  expectState,
  expectText,
  fillField,
  findUserViaApi,
  getUserViaApi,
  loginAndChangeOnScreen,
  maybeCaptureScreenshot,
  newPassword,
  openUsersPage,
  pageKeepsText,
  pickOption,
  roleNameOf,
  rowButton,
  safely,
  searchUser,
  setCheckedSafely,
  setViewportAndWaitLayout,
  takeTempPassword,
  touchTargetsSafely,
  trackGets,
  uniqueSuffix,
  VIEWPORTS,
} from './users.fixture';

interface Totals {
  stations: number;
  users: number;
  teams: number;
  customers: number;
  slaLevels: number;
  equipment: number;
}

async function readTotals(apiCall: ApiCallFn, adminSession: RealSession): Promise<Totals> {
  const read = async (path: string): Promise<number> => {
    const res = await apiCall(adminSession, 'GET', path);
    expect(res.status(), 'GET đếm dữ liệu phải trả 200').toBe(200);
    const body = await readJson<unknown[] | { total: number }>(res, 'GET đếm dữ liệu');
    return Array.isArray(body) ? body.length : body.total;
  };
  return {
    stations: await read('/stations'),
    users: await read('/users?page=1&page_size=1'),
    teams: await read('/teams'),
    customers: await read('/customers?page=1&page_size=1'),
    slaLevels: await read('/sla/levels'),
    equipment: await read('/equipment?page=1&page_size=1'),
  };
}

const PRICE_HEADERS = ['Giá niêm yết', 'Giá bán', 'Giá quyết toán', 'Giá vốn'] as const;
/** Số tự dựng, khác nhau. Chỉ so trong `expectSafe`. */
const PRICES = [71300001, 71300002, 71300003, 71300004] as const;

interface Write {
  method: string;
  path: string;
  body: string | null;
}

/** Mọi yêu cầu ghi của trang, theo thứ tự gửi. Thân chỉ so trong `expectSafe`. */
function trackWrites(page: PwPage): Write[] {
  const writes: Write[] = [];
  page.on('request', (req) => {
    const { pathname } = new URL(req.url());
    if (pathname.startsWith('/api/v1/') && !['GET', 'HEAD', 'OPTIONS'].includes(req.method())) {
      writes.push({
        method: req.method(),
        path: pathname.slice('/api/v1'.length),
        body: req.postData(),
      });
    }
  });
  return writes;
}

/** Một lần lưu trên màn, tải lại trang, rồi chỉ được thấy đúng một yêu cầu ghi đã gửi. */
async function saveOnce(
  screen: { page: PwPage; writes: Write[]; reload: () => Promise<unknown> },
  method: 'POST' | 'PUT',
  pattern: string,
  action: () => Promise<void>,
): Promise<Write> {
  screen.writes.length = 0;
  await action();
  await screen.reload();
  const [first] = screen.writes;
  expectSafe(
    screen.writes.length === 1 &&
      first !== undefined &&
      first.method === method &&
      matchesApi(pattern, first.path),
    'Lần lưu phải gửi đúng một yêu cầu ghi, đúng phương thức và đường dẫn',
  );
  return first!;
}

/** Bấm Xuất Excel ở EQ-01 đang mở, không lọc. `readWorkbook` là fixture nên phải truyền vào. */
async function exportOnScreen(
  page: PwPage,
  readWorkbook: (file: Buffer) => Promise<ExcelCell[][]>,
): Promise<ExcelCell[][]> {
  const sent = trackParams(page, '/equipment/export');
  const { file } = await captureDownload(page, '/equipment/export', () =>
    clickSafely(page.getByRole('button', { name: 'Xuất Excel', exact: true }), 'Xuất Excel'),
  );
  expectSafe(
    sent.length === 1 && sameParams(sent[0], {}),
    'Lệnh xuất phải có đúng một GET và không có tham số',
  );
  return readWorkbook(file);
}

/** Giá trị của một cột theo tiêu đề, bỏ dòng đầu. */
function columnValues(rows: readonly ExcelCell[][], header: string): string[] {
  const at = (rows[0] ?? []).findIndex((cell) => cell === header);
  expectSafe(at >= 0, 'Tệp xuất phải có cột cần đọc');
  return rows.slice(1).map((row) => String(row[at] ?? ''));
}

const button = (scope: PwPage | Locator, name: string) =>
  scope.getByRole('button', { name, exact: true });

type Locale = 'vi' | 'en';

interface LayoutData {
  customerId: number;
  branchId: number;
  equipmentId: number;
}

interface LayoutScreen {
  code: string;
  path: (d: LayoutData) => string;
  tab: Record<Locale, string>;
  /** Chờ tới khi dữ liệu của màn đã về. */
  ready: (page: PwPage, d: LayoutData) => Promise<void>;
}

const shown =
  (code: string, locator: (page: PwPage, d: LayoutData) => Locator) =>
  (page: PwPage, d: LayoutData) =>
    expectState(locator(page, d), 'visible', `${code}: dữ liệu của màn`);
const byTestId = (code: string, id: string) => shown(code, (page) => page.getByTestId(id));

const LAYOUT_SCREENS: readonly LayoutScreen[] = [
  {
    code: 'AUTH-01',
    path: () => '/dang-nhap',
    tab: { vi: 'Đăng nhập', en: 'Sign in' },
    ready: shown('AUTH-01', (page) => page.getByRole('button', { name: /^(Đăng nhập|Sign in)$/ })),
  },
  {
    code: 'AUTH-02',
    path: () => '/tai-khoan',
    tab: { vi: 'Tài khoản', en: 'Account' },
    ready: shown('AUTH-02', (page) =>
      page.getByRole('heading', { level: 2, name: /^(Thông tin cá nhân|Personal profile)$/ }),
    ),
  },
  {
    code: 'AD-01',
    path: () => '/nguoi-dung',
    tab: { vi: 'Người dùng', en: 'Users' },
    ready: byTestId('AD-01', 'users-total'),
  },
  {
    code: 'AD-02',
    path: () => '/tram',
    tab: { vi: 'Trạm dịch vụ', en: 'Service stations' },
    ready: byTestId('AD-02', 'stations-total'),
  },
  {
    code: 'AD-03',
    path: () => '/danh-muc',
    tab: { vi: 'Danh mục', en: 'Catalogs' },
    ready: shown('AD-03', (page) => page.locator('[data-catalog-row]').first()),
  },
  {
    code: 'AD-04',
    path: () => '/cau-hinh',
    tab: { vi: 'Cấu hình hệ thống', en: 'System settings' },
    ready: byTestId('AD-04', 'timezone-readonly-note'),
  },
  {
    code: 'AD-05',
    path: () => '/nhat-ky',
    tab: { vi: 'Nhật ký thao tác', en: 'Audit log' },
    ready: byTestId('AD-05', 'audit-table-total'),
  },
  {
    code: 'AD-06',
    path: () => '/nhom-ktv',
    tab: { vi: 'Nhóm KTV', en: 'Technician teams' },
    ready: byTestId('AD-06', 'teams-total'),
  },
  {
    code: 'CU-01',
    path: () => '/khach-hang',
    tab: { vi: 'Khách hàng', en: 'Customers' },
    ready: shown('CU-01', (page, d) => page.getByTestId(`customer-row-${d.customerId}`)),
  },
  {
    code: 'CU-02',
    path: (d) => `/khach-hang/${d.customerId}`,
    tab: { vi: 'Chi tiết khách hàng', en: 'Customer detail' },
    ready: shown('CU-02', (page, d) => page.getByTestId(`branch-row-${d.branchId}`)),
  },
  {
    code: 'EQ-01',
    path: () => '/thiet-bi',
    tab: { vi: 'Thiết bị', en: 'Equipment' },
    ready: shown('EQ-01', (page, d) => page.getByTestId(`equipment-row-${d.equipmentId}`)),
  },
  {
    code: 'EQ-02',
    path: (d) => `/thiet-bi/${d.equipmentId}`,
    tab: { vi: 'Chi tiết thiết bị', en: 'Equipment detail' },
    ready: byTestId('EQ-02', 'equipment-basic'),
  },
  {
    code: 'EQ-03',
    path: () => '/thiet-bi/nhap',
    tab: { vi: 'Nhập thiết bị', en: 'Import equipment' },
    ready: (page) => expectImportPage(page),
  },
  {
    code: 'SLA-01',
    path: () => '/sla',
    tab: { vi: 'Mức SLA', en: 'SLA levels' },
    ready: byTestId('SLA-01', 'sla-levels-count'),
  },
  {
    code: 'SLA-02',
    path: () => '/lich-lam-viec',
    tab: { vi: 'Lịch làm việc', en: 'Work calendars' },
    ready: shown('SLA-02', (page) => calendarRow(page, { customer_id: null, station_id: null })),
  },
];

async function openLayoutScreen(
  page: PwPage,
  screen: LayoutScreen,
  data: LayoutData,
  locale: Locale,
): Promise<void> {
  await page.goto(screen.path(data));
  await expectTabTitle(page, screen.tab[locale], screen.code);
  await screen.ready(page, data);
  await page.waitForLoadState('networkidle');
}

test.describe('GĐ1: luồng quản trị trọn vẹn', () => {
  test.afterEach(async ({ context }) => {
    await blankPages(context);
  });

  test('Q1: ADMIN và COORD làm trọn luồng quản trị trên màn', async ({
    adminSession,
    apiCall,
    browser,
    sessionFetch,
    withLiveServers,
    makeWorkbook,
    readWorkbook,
  }) => {
    test.setTimeout(300_000);
    // Đối chứng cho phép so tham số của lệnh xuất: tham số thừa phải bị bắt.
    expect(sameParams({ branch_id: '1' }, {})).toBe(false);
    expect(sameParams({ has_modules: 'false' }, {})).toBe(false);
    const suffix = uniqueSuffix();
    const before = await readTotals(apiCall, adminSession);

    const page = await adminSession.context.newPage();
    const admin = {
      page,
      writes: trackWrites(page),
      reload: () => withLiveServers(() => page.reload()),
    };
    const coordContext = await browser.newContext({ baseURL: WEB_ORIGIN });

    try {
      const stations = await test.step('1: ADMIN tạo cây trạm', async () => {
        await withLiveServers(() => page.goto('/tram'));
        const read = () =>
          safely(() => listStationsViaApi(apiCall, adminSession), 'Không đọc được trạm');
        const create = async (opener: string, name: string) => {
          await saveOnce(admin, 'POST', '/stations', async () => {
            const dialog = await openDialogBy(page, button(page, opener), 'Thêm trạm');
            await fillField(dialog, 'Tên trạm', name);
            await saveAndClose(dialog);
          });
          const found = (await read()).filter((item) => item.name === name);
          expectSafe(found.length === 1, 'Phải có đúng một trạm vừa tạo');
          return found[0]!;
        };
        const parent = await create('Thêm trạm gốc', 'Trạm Cha');
        const child = await create('Thêm trạm con cho Trạm Cha', 'Trạm Con');
        const other = await create('Thêm trạm gốc', 'Trạm Khác');
        expectSafe(
          parent.parent_id === null && child.parent_id === parent.id && other.parent_id === null,
          'Trạm con phải nằm dưới trạm cha, hai trạm kia là trạm gốc',
        );
        const underParent = (id: number) =>
          page
            .getByTestId(`station-children-${parent.id}`)
            .locator(`> [data-testid="station-tree-node"][data-station-id="${id}"]`);
        const atRoot = (id: number) =>
          page.locator(
            `[data-testid="station-tree-node"][data-station-id="${id}"][data-station-depth="0"]`,
          );
        await expectState(atRoot(parent.id), 'visible', 'Trạm cha ở cấp gốc');
        await expectState(underParent(child.id), 'visible', 'Trạm con dưới trạm cha');
        await expectState(atRoot(other.id), 'visible', 'Trạm khác ở cấp gốc');
        await expectState(underParent(other.id), 'hidden', 'Trạm khác dưới trạm cha');
        return { parent, child, other };
      });

      const roleName = await safely(
        () => roleNameOf(apiCall, adminSession),
        'Không đọc được vai trò',
      );
      const findUser = (username: string) =>
        safely(
          () => findUserViaApi(apiCall, adminSession, username),
          'Không tìm được người dùng vừa tạo',
        );

      const users = await test.step('2: ADMIN tạo hai trưởng nhóm và một COORD', async () => {
        await withLiveServers(() => openUsersPage(page));
        const create = async (
          username: string,
          fullName: string,
          roleCode: string,
          station: { id: number; name: string },
        ) => {
          let temp = '';
          await saveOnce(admin, 'POST', '/users', async () => {
            const dialog = await openDialogBy(
              page,
              button(page, 'Tạo người dùng'),
              'Tạo người dùng',
            );
            await fillField(dialog, 'Tên đăng nhập', username);
            await fillField(dialog, 'Họ và tên', fullName);
            await setCheckedSafely(
              dialog.getByRole('checkbox', { name: roleName(roleCode), exact: true }),
              true,
              'Vai trò',
            );
            await setCheckedSafely(
              dialog.getByRole('checkbox', { name: station.name, exact: true }),
              true,
              'Trạm',
            );
            await clickSafely(button(dialog, 'Lưu'), 'Lưu');
            temp = await takeTempPassword(page);
          });
          const { id } = await findUser(username);
          const saved = await safely(
            () => getUserViaApi(apiCall, adminSession, id),
            'Không đọc được người dùng',
          );
          expectSafe(
            saved.full_name === fullName &&
              saved.roles.join() === roleCode &&
              saved.station_ids.join() === String(station.id) &&
              !saved.all_stations,
            'Người mới phải đúng họ tên, đúng một vai trò và đúng một trạm',
          );
          return { id, username, fullName, temp };
        };
        return {
          lead1: await create(
            `lead1.${suffix}`,
            `Trưởng Một ${suffix}`,
            'TEAM_LEAD',
            stations.child,
          ),
          lead2: await create(
            `lead2.${suffix}`,
            `Trưởng Hai ${suffix}`,
            'TEAM_LEAD',
            stations.child,
          ),
          coord: await create(`coord.${suffix}`, `Điều Phối ${suffix}`, 'COORD', stations.parent),
        };
      });

      const coordTemp = await test.step('3: ADMIN cấp lại mật khẩu cho COORD', async () => {
        await searchUser(page, users.coord.username);
        let temp = '';
        await saveOnce(admin, 'POST', '/users/:id/reset-password', async () => {
          await clickSafely(
            rowButton(page, users.coord.id, /^Cấp lại mật khẩu cho /),
            'Cấp lại mật khẩu',
          );
          await clickSafely(button(page, 'Xác nhận cấp lại'), 'Xác nhận cấp lại');
          temp = await takeTempPassword(page);
        });
        expectSafe(temp !== users.coord.temp, 'Cấp lại phải ra mật khẩu mới');
        return temp;
      });

      const teamName = `Nhóm Q1 ${suffix}`;
      const readTeam = async () => {
        const found = (
          await safely(() => listTeamsViaApi(apiCall, adminSession), 'Không đọc được nhóm')
        ).filter((item) => item.name === teamName);
        expectSafe(found.length === 1, 'Phải có đúng một nhóm vừa tạo');
        return found[0]!;
      };

      await test.step('4: ADMIN tạo nhóm KTV ở Trạm Con', async () => {
        await withLiveServers(() => page.goto('/nhom-ktv'));
        await saveOnce(admin, 'POST', '/teams', async () => {
          const dialog = await openDialogBy(page, button(page, 'Tạo nhóm'), 'Tạo nhóm');
          await pickOption(page, dialog, 'Trạm dịch vụ', stations.child.name);
          await fillField(dialog, 'Tên nhóm', teamName);
          await pickOption(page, dialog, 'Trưởng nhóm', users.lead1.fullName);
          await saveAndClose(dialog);
        });
        const team = await readTeam();
        expectSafe(
          team.station_id === stations.child.id && team.lead_user_id === users.lead1.id,
          'Nhóm phải đúng trạm và đúng trưởng nhóm',
        );
        // Dựng thêm một thành viên, để bước 6 kiểm "thành viên giữ nguyên" trên tập không rỗng.
        await safely(
          () =>
            updateTeamViaApi(apiCall, adminSession, team.id, {
              name: teamName,
              lead_user_id: users.lead1.id,
              active: true,
              member_ids: [users.lead1.id],
              base_version: team.version,
            }),
          'Không dựng được thành viên nhóm',
        );
      });

      const coordPage = await coordContext.newPage();
      const coord = {
        page: coordPage,
        writes: trackWrites(coordPage),
        reload: () => withLiveServers(() => coordPage.reload()),
      };

      await test.step('5: COORD đăng nhập bằng mật khẩu cấp lại và đổi mật khẩu', async () => {
        const me = await safely(
          () =>
            withLiveServers(() =>
              loginAndChangeOnScreen(
                sessionFetch,
                coordPage,
                users.coord.username,
                coordTemp,
                newPassword(),
              ),
            ),
          'COORD không đăng nhập và đổi mật khẩu được',
        );
        expectSafe(me.id === users.coord.id, 'Phiên phải đúng người');
        await expectMenu(
          coordPage,
          [
            'Hộp thư',
            'Hàng đợi thư',
            'Kiểm tra đọc thư',
            'Khách hàng',
            'Thiết bị',
            'Nhóm KTV',
            'Nhật ký thao tác',
            'Tài khoản',
          ],
          'COORD',
        );
      });

      await test.step('6: COORD đổi trưởng nhóm', async () => {
        const gets = trackGets(coordPage);
        await withLiveServers(() => coordPage.goto('/nhom-ktv'));
        await saveOnce(coord, 'PUT', '/teams/:id', async () => {
          const dialog = await openDialogBy(
            coordPage,
            button(coordPage, `Sửa nhóm ${teamName}`),
            'Sửa nhóm',
          );
          await pickOption(coordPage, dialog, 'Trưởng nhóm', users.lead2.fullName);
          await saveAndClose(dialog);
        });
        // Màn đọc xong sau tải lại rồi mới đếm GET ở cuối bước.
        await expectState(coordPage.getByTestId('teams-total'), 'visible', 'Tổng số nhóm');
        await safely(() => coordPage.waitForLoadState('networkidle'), 'Màn nhóm phải tải xong');
        const team = await readTeam();
        // Trưởng nhóm mới không phải thành viên, màn vẫn phải hiện tên.
        await expectEventually(
          async () =>
            (await coordPage.getByTestId(`team-row-${team.id}`).textContent())?.includes(
              users.lead2.fullName,
            ) === true,
          'Dòng nhóm phải hiện tên trưởng nhóm mới',
        );
        expectSafe(
          team.lead_user_id === users.lead2.id &&
            team.lead_full_name === users.lead2.fullName &&
            team.station_id === stations.child.id &&
            team.active,
          'Chỉ trưởng nhóm được đổi, trạm và trạng thái giữ nguyên',
        );
        expectExactIdSet(
          team.members.map(({ id }) => id),
          [users.lead1.id],
          'Thành viên nhóm giữ nguyên',
        );
        expectSafe(gets('/teams') > 0, 'Bộ đếm GET phải thấy trang đọc nhóm');
        expectSafe(gets('/users') === 0, 'COORD không được GET /users');
      });

      const customerName = `Khách Q1 ${suffix}`;
      const branchName = `Nhánh Q1 ${suffix}`;
      const { customer, branch } =
        await test.step('7: ADMIN tạo khách hàng, chi nhánh', async () => {
          await withLiveServers(() => openCustomersPage(page));
          await saveOnce(admin, 'POST', '/customers', async () => {
            const dialog = await openDialogBy(
              page,
              button(page, 'Tạo khách hàng'),
              'Tạo khách hàng',
            );
            await fillField(dialog, 'Tên khách hàng', customerName);
            await fillField(dialog, 'Địa chỉ đăng ký', 'Số 1 Đường Mẫu');
            await saveAndClose(dialog);
          });
          const found = await safely(
            () =>
              listFilteredCustomers(apiCall, adminSession, { q: customerName, active: true }, 1),
            'Không đọc được khách hàng',
          );
          const [created] = found.items;
          expectSafe(
            found.total === 1 &&
              created?.name === customerName &&
              created.register_address === 'Số 1 Đường Mẫu',
            'Khách hàng phải đọc lại đúng tên và địa chỉ',
          );
          await withLiveServers(() => openCustomerDetail(page, created!.id));
          await saveOnce(admin, 'POST', '/customers/:id/branches', async () => {
            const dialog = await openDialogBy(
              page,
              button(page, 'Thêm chi nhánh'),
              'Thêm chi nhánh',
            );
            await fillField(dialog, 'Tên chi nhánh', branchName);
            await saveAndClose(dialog);
          });
          const branches = await safely(
            () => listBranches(apiCall, adminSession, created!.id),
            'Không đọc được chi nhánh',
          );
          expectSafe(
            branches.length === 1 && branches[0]?.name === branchName,
            'Phải có đúng một chi nhánh vừa tạo',
          );
          await expectState(
            page.getByTestId(`branch-row-${branches[0]!.id}`),
            'visible',
            'Dòng chi nhánh',
          );
          // Đối chứng cho bước 13: ADMIN thấy khối cấu hình ở đúng trang này.
          await expectState(page.getByTestId('customer-config'), 'visible', 'Khối cấu hình');
          return { customer: created!, branch: branches[0]! };
        });

      const levelName = `Mức Q1 ${suffix}`;
      const level = await test.step('8: ADMIN tạo mức SLA và khai hai nhánh', async () => {
        const read = async () => {
          const found = (
            await safely(() => listSlaLevelsViaApi(apiCall, adminSession), 'Không đọc được mức SLA')
          ).filter((item) => item.name === levelName);
          expectSafe(found.length === 1, 'Phải có đúng một mức SLA vừa tạo');
          return found[0]!;
        };
        await withLiveServers(() => openSlaPage(page));
        await saveOnce(admin, 'POST', '/sla/levels', async () => {
          const dialog = await openDialogBy(
            page,
            page.getByTestId('sla-level-create-btn'),
            'Thêm mức SLA',
          );
          await safely(
            () => dialog.getByTestId('sla-level-name').fill(levelName),
            'Không điền được tên mức',
          );
          await saveAndClose(dialog);
        });
        const created = await read();
        await saveOnce(admin, 'PUT', '/sla/levels/:id', async () => {
          const dialog = await openDialogBy(
            page,
            button(page, `Sửa mức SLA ${levelName}`),
            'Sửa mức SLA',
          );
          for (const branchKey of ['without_part', 'with_part']) {
            for (const [field, value] of [
              ['response_hours', '2'],
              ['handling_hours', '4'],
              ['tat_hours', '8'],
              ['early_arrival_warn_minutes', '30'],
            ] as const) {
              await safely(
                () => dialog.getByTestId(`sla-${branchKey}-${field}`).fill(value),
                'Không điền được giờ cam kết',
              );
            }
          }
          await saveAndClose(dialog);
        });
        const saved = await read();
        for (const commitment of [saved.commitments.without_part, saved.commitments.with_part]) {
          expectSafe(
            commitment?.response_hours === 2 &&
              commitment.handling_hours === 4 &&
              commitment.tat_hours === 8 &&
              commitment.early_arrival_warn_minutes === 30,
            'Cả hai nhánh cam kết phải đúng số đã khai',
          );
        }
        expectSafe(saved.id === created.id && saved.active, 'Vẫn là mức vừa tạo, đang dùng');
        return saved;
      });

      await test.step('9: ADMIN tạo lịch, thêm ngày lễ; id cũ bị từ chối', async () => {
        const scope = { customer_id: customer.id, station_id: stations.child.id };
        const read = () =>
          safely(() => getCalendarViaApi(apiCall, adminSession, scope), 'Không đọc được lịch');
        const hoursOf = (calendar: Awaited<ReturnType<typeof read>>) =>
          [
            calendar.weekday_start,
            calendar.weekday_end,
            calendar.saturday_start,
            calendar.saturday_end,
            calendar.sunday_start,
            calendar.sunday_end,
          ].join('|');
        const wantedHours = ['08:00', '17:00', '08:00', '12:00', null, null].join('|');

        await withLiveServers(() => openCalendarsPage(page));
        await saveOnce(admin, 'POST', '/sla/calendars', async () => {
          const dialog = await openDialogBy(
            page,
            page.getByTestId('sla-calendar-create-btn'),
            'Thêm lịch',
          );
          await setCheckedSafely(
            dialog.getByTestId('sla-calendar-scope-CUSTOMER_STATION'),
            true,
            'Phạm vi khách hàng tại trạm',
          );
          await pickOption(page, dialog, 'Khách hàng', customerName);
          await pickOption(page, dialog, 'Trạm', stations.child.name);
          for (const [field, value] of [
            ['weekday_start', '08:00'],
            ['weekday_end', '17:00'],
            ['saturday_start', '08:00'],
            ['saturday_end', '12:00'],
          ] as const) {
            await safely(
              () => dialog.getByTestId(`sla-calendar-${field}`).fill(value),
              'Không điền được giờ làm',
            );
          }
          await setCheckedSafely(dialog.getByTestId('sla-calendar-sunday-off'), true, 'CN nghỉ');
          await saveAndClose(dialog);
        });
        const first = await read();
        expectSafe(
          hoursOf(first) === wantedHours && first.holidays.length === 0,
          'Lịch mới phải đúng giờ, Chủ nhật nghỉ, chưa có ngày lễ',
        );

        await saveOnce(admin, 'PUT', '/sla/holidays', async () => {
          const dialog = await safely(
            () => openCalendarDialog(page, scope, 'Sửa ngày lễ'),
            'Không mở được hộp ngày lễ',
          );
          await clickSafely(dialog.getByTestId('sla-holiday-add'), 'Thêm ngày lễ');
          await safely(
            () => fillHoliday(dialog, 1, '2027-01-01', 'Tết Dương lịch'),
            'Không điền được ngày lễ',
          );
          await saveAndClose(dialog);
        });
        const second = await read();
        expectSafe(
          hoursOf(second) === wantedHours &&
            second.holidays.length === 1 &&
            second.holidays[0]?.date === '2027-01-01' &&
            second.holidays[0].name === 'Tết Dương lịch',
          'Sau khi thêm ngày lễ, giờ làm không đổi và có đúng ngày lễ đó',
        );
        expectSafe(second.id !== first.id, 'Mỗi lần lưu sinh bản lịch mới');

        const stale = await apiCall(adminSession, 'PUT', '/sla/holidays', {
          data: { calendar_id: first.id, base_version: second.version, holidays: [] },
        });
        expect(stale.status(), 'Ghi bằng id cũ phải trả 409').toBe(409);
        const { code } = await readJson<{ code?: string }>(stale, 'PUT /sla/holidays');
        expectSafe(code === 'STALE_VERSION', 'Phải từ chối đúng mã STALE_VERSION');
        expectSafe(
          calendarComparable(await read()) === calendarComparable(second),
          'Lịch không được đổi sau lệnh bị từ chối',
        );
      });

      await test.step('10: ADMIN gán dòng CRS cho CM200', async () => {
        const read = async () => {
          const res = await apiCall(adminSession, 'GET', '/catalog/EQUIPMENT_TYPE');
          expect(res.status(), 'GET danh mục phải trả 200').toBe(200);
          return readJson<CatalogItemDto[]>(res, 'GET danh mục');
        };
        const comparable = (items: readonly CatalogItemDto[]) =>
          items
            .map(({ code, parent_code, label_vi, label_en, sort, active }) =>
              JSON.stringify([code, parent_code, label_vi, label_en, sort, active]),
            )
            .sort()
            .join();
        const original = await read();
        expectSafe(
          original.filter((item) => item.code === 'CM200' && item.parent_code === null).length ===
            1,
          'CM200 ban đầu chưa có dòng',
        );
        await withLiveServers(() => page.goto('/danh-muc'));
        await saveOnce(admin, 'PUT', '/catalog/EQUIPMENT_TYPE', async () => {
          // Lựa chọn dòng máy đọc bằng một GET riêng, có thể về sau bảng model.
          const [lines] = await safely(
            () =>
              Promise.all([
                page.waitForResponse(
                  (res) =>
                    res.request().method() === 'GET' &&
                    new URL(res.url()).pathname === '/api/v1/catalog/EQUIPMENT_LINE',
                  { timeout: 15_000 },
                ),
                pickOption(page, page, 'Nhóm danh mục', 'Loại máy (Model)'),
              ]),
            'Màn phải đọc danh sách dòng máy khi chọn nhóm Loại máy',
          );
          expectSafe(lines.status() === 200, 'GET dòng máy phải trả 200');
          const row = page.locator('[data-catalog-row][data-catalog-code="CM200"]');
          await clickSafely(
            row.locator('[data-catalog-field="parent_code"] input[role="combobox"]'),
            'Dòng máy của CM200',
          );
          await clickSafely(
            page
              .locator('[role="listbox"]:visible')
              .getByRole('option', { name: 'CRS (CRS)', exact: true }),
            'Dòng CRS',
          );
          await clickSafely(page.getByTestId('catalog-save-button'), 'Lưu danh mục');
          await expectState(
            page.getByText('Đã lưu thay đổi danh mục.', { exact: true }),
            'visible',
            'Câu báo đã lưu',
          );
        });
        const wanted = original.map((item) =>
          item.code === 'CM200' ? { ...item, parent_code: 'CRS' } : item,
        );
        expectSafe(
          comparable(await read()) === comparable(wanted),
          'Chỉ dòng máy của CM200 được đổi',
        );
      });

      const serials = [`SN1-${suffix}`, `SN2-${suffix}`, `SN3-${suffix}`] as const;
      const equipmentTotal = async () => (await readTotals(apiCall, adminSession)).equipment;

      await test.step('11: ADMIN chạy thử tệp ba máy', async () => {
        const row = (n: 1 | 2 | 3, type: string, station: string, sla: string, prices: boolean) => [
          serials[n - 1]!,
          `TM${n}-${suffix}`,
          type,
          customerName,
          branchName,
          station,
          sla,
          ...PRICES.map((price) => (prices ? price : null)),
        ];
        const file = await makeWorkbook([
          [
            'Số seri (S/N)',
            'Mã máy (Terminal No.)',
            'Loại thiết bị',
            'Khách hàng',
            'Chi nhánh',
            'Trạm dịch vụ',
            'Mức SLA',
            ...PRICE_HEADERS,
          ],
          row(1, 'CM200', stations.child.name, levelName, true),
          row(2, 'I60XL', stations.child.name, '', false),
          row(3, 'I60XL', stations.other.name, '', false),
        ]);
        await withLiveServers(() => openImportPage(page));
        admin.writes.length = 0;
        await uploadWorkbook(page, 'thiet-bi.xlsx', file);
        await runCheck(page);
        await expectStat(page, 'total_rows', 3);
        await expectStat(page, 'valid_rows', 3);
        expectSafe(
          admin.writes.length === 1 && admin.writes[0]?.path === '/equipment/import',
          'Chạy thử phải gửi đúng một POST /equipment/import',
        );
        expectSafe((await equipmentTotal()) === before.equipment, 'Chạy thử không được ghi máy');
      });

      const listAll = async () =>
        (
          await safely(
            () => listEquipmentViaApi(apiCall, adminSession, {}, 1),
            'Không đọc được danh sách máy',
          )
        ).items;

      const [machine1, machine2, machine3] = await test.step('12: ADMIN nhập thật', async () => {
        await saveOnce(admin, 'POST', '/equipment/import', async () => {
          await confirmImport(page);
          await expectStat(page, 'created', 3);
        });
        expectSafe((await equipmentTotal()) === before.equipment + 3, 'Số máy phải tăng đúng 3');
        const items = await listAll();
        const ids = serials.map((serial) => items.find((item) => item.serial_no === serial)?.id);
        expectSafe(
          ids.every((id) => id !== undefined),
          'Phải đọc được đủ ba máy vừa nhập',
        );
        const [one, two, three] = await Promise.all(
          ids.map((id) =>
            safely(() => getEquipmentViaApi(apiCall, adminSession, id!), 'Không đọc được máy'),
          ),
        );
        expectSafe(
          one!.station_id === stations.child.id &&
            two!.station_id === stations.child.id &&
            three!.station_id === stations.other.id &&
            [one!, two!, three!].every(
              (item) => item.customer_id === customer.id && item.branch_id === branch.id,
            ) &&
            one!.sla_level_id === level.id &&
            two!.sla_level_id === null &&
            three!.sla_level_id === null &&
            one!.equipment_type === 'CM200' &&
            two!.equipment_type === 'I60XL' &&
            three!.equipment_type === 'I60XL',
          'Ba máy phải đúng trạm, khách hàng, chi nhánh, loại và mức SLA theo tệp',
        );
        expectSafe(
          [one!.list_price, one!.sales_price, one!.settlement_price, one!.cost_price].join() ===
            PRICES.join(),
          'Máy 1 phải có đúng bốn giá của tệp',
        );
        return [one!, two!, three!] as const;
      });
      expectSafe(
        machine1.id !== machine2.id && machine2.id !== machine3.id && machine1.id !== machine3.id,
        'Ba máy phải khác nhau',
      );

      /** Đối chứng cho mọi lần COORD không thấy máy 3: ADMIN vẫn thấy đủ ba máy. */
      const expectAdminSeesAll = async () =>
        expectExactIdSet(
          (await listAll()).map(({ id }) => id),
          [machine1.id, machine2.id, machine3.id],
          'ADMIN phải thấy đủ ba máy',
        );
      /** Gửi đúng GET với bộ lọc đó, rồi dòng và tổng trên màn COORD đúng tập máy. */
      const coordList = async (
        filter: EquipmentFilter,
        ids: readonly number[],
        action: () => Promise<void>,
      ) => {
        await afterEquipmentList(coordPage, filter, 1, action);
        const wanted = [...ids].sort((a, b) => a - b).join();
        await expectEventually(
          async () =>
            (await readEquipmentRowIds(coordPage)).sort((a, b) => a - b).join() === wanted,
          'Danh sách máy của COORD sai tập dòng',
        );
        expectExactIdSet(await readEquipmentRowIds(coordPage), ids, 'Dòng máy trên màn');
        await expectText(
          coordPage.getByTestId('equipment-total'),
          `Tổng ${ids.length} thiết bị`,
          'Tổng số máy',
        );
      };
      const openCoordList = (ids: readonly number[]) =>
        coordList({}, ids, () =>
          withLiveServers(async () => {
            await coordPage.goto('/thiet-bi');
          }),
        );

      await test.step('13: COORD xem khách hàng, không có khối cấu hình', async () => {
        const gets = trackGets(coordPage);
        await withLiveServers(() => openCustomersPage(coordPage));
        await expectState(
          coordPage.getByTestId(`customer-row-${customer.id}`),
          'visible',
          'Dòng khách hàng',
        );
        await withLiveServers(() => openCustomerDetail(coordPage, customer.id));
        await expectText(
          coordPage.getByRole('heading', { level: 1 }),
          customerName,
          'Tiêu đề trang chi tiết',
        );
        await expectState(
          coordPage.getByTestId(`branch-row-${branch.id}`),
          'visible',
          'Dòng chi nhánh',
        );
        await coordPage.waitForLoadState('networkidle');
        await expectCount(coordPage.getByTestId('customer-config'), 0, 'Khối cấu hình');
        expectSafe(
          gets(`/customers/${customer.id}/branches`) > 0,
          'Bộ đếm GET phải thấy trang đọc chi nhánh',
        );
        expectSafe(gets(`/customers/${customer.id}/config`) === 0, 'COORD không được GET cấu hình');
      });

      const contact = await test.step('14: COORD thêm liên hệ, sửa chức danh', async () => {
        const name = `Liên Hệ Q1 ${suffix}`;
        const read = async () => {
          const res = await apiCall(
            adminSession,
            'GET',
            `/customers/${customer.id}/contacts?page=1&page_size=50`,
          );
          expect(res.status(), 'GET liên hệ phải trả 200').toBe(200);
          const { items } = await readJson<Page<ContactDto>>(res, 'GET liên hệ');
          expectSafe(items.length === 1, 'Khách hàng phải có đúng một liên hệ');
          return items[0]!;
        };
        await saveOnce(coord, 'POST', '/customers/:id/contacts', async () => {
          const dialog = await openDialogBy(
            coordPage,
            button(coordPage, 'Thêm liên hệ'),
            'Thêm liên hệ',
          );
          await fillField(dialog, 'Tên liên hệ', name);
          await pickOption(coordPage, dialog, 'Giới tính', 'Nữ');
          await fillField(dialog, 'Di động', '0900000151');
          await fillField(dialog, 'Chức danh', 'Chức danh đầu');
          await saveAndClose(dialog);
        });
        const created = await read();
        expectSafe(
          created.name === name &&
            created.mobile_phone === '0900000151' &&
            created.title === 'Chức danh đầu',
          'Liên hệ mới phải đúng các ô đã nhập',
        );
        await saveOnce(coord, 'PUT', '/customers/:id/contacts/:id', async () => {
          const dialog = await openDialogBy(
            coordPage,
            button(coordPage, `Sửa liên hệ ${name}`),
            'Sửa liên hệ',
          );
          await fillField(dialog, 'Chức danh', 'Chức danh đã sửa');
          await saveAndClose(dialog);
        });
        const saved = await read();
        expectSafe(
          saved.id === created.id &&
            saved.title === 'Chức danh đã sửa' &&
            saved.name === name &&
            saved.mobile_phone === created.mobile_phone &&
            saved.gender === created.gender,
          'Chỉ chức danh được đổi',
        );
        const row = coordPage.getByTestId(`contact-row-${saved.id}`);
        await expectEventually(
          async () => (await row.textContent())?.includes('Chức danh đã sửa') === true,
          'Dòng liên hệ sau tải lại phải hiện chức danh mới',
        );
        return saved;
      });

      await test.step('15: COORD lọc danh sách máy, máy 3 không hiện', async () => {
        const clear = () => clickSafely(button(coordPage, 'Xóa bộ lọc'), 'Xóa bộ lọc');
        const both = [machine1.id, machine2.id];
        await openCoordList(both);
        await coordList({ equipment_line: 'CRS' }, [machine1.id], () =>
          pickOption(coordPage, coordPage, 'Dòng máy', 'CRS'),
        );
        await coordList({}, both, clear);
        await coordList({ station_id: String(stations.parent.id) }, both, () =>
          pickOption(coordPage, coordPage, 'Trạm', stations.parent.name),
        );
        await coordList({}, both, clear);
        await expectCount(button(coordPage, 'Xóa bộ lọc'), 0, 'Nút Xóa bộ lọc');
        await expectAdminSeesAll();
      });

      await test.step('16: COORD gắn liên hệ cho máy 1', async () => {
        await withLiveServers(() => openEquipmentDetail(coordPage, machine1.id));
        await saveOnce(coord, 'PUT', '/equipment/:id/contacts', async () => {
          const dialog = await openDialogBy(
            coordPage,
            button(coordPage, 'Gắn liên hệ'),
            'Gắn liên hệ',
          );
          await clickSafely(
            dialog.getByTestId(`contact-option-${contact.id}`).getByRole('button'),
            'Thêm liên hệ',
          );
          await saveAndClose(dialog);
        });
        const saved = await safely(
          () => getEquipmentViaApi(apiCall, adminSession, machine1.id),
          'Không đọc được máy 1',
        );
        expectExactIdSet(
          saved.contacts.map(({ id }) => id),
          [contact.id],
          'Liên hệ của máy 1',
        );
        const panel = coordPage.getByTestId('equipment-contacts');
        await expectEventually(
          async () => (await panel.textContent())?.includes(contact.name) === true,
          'Khối liên hệ sau tải lại phải hiện liên hệ vừa gắn',
        );
        // Đối chứng cho bước 21: trang đang hiện máy 1 thì tìm thấy S/N của nó.
        const showsSerial = await safely(
          () => pageKeepsText(coordPage, serials[0]),
          'Không đọc được trang máy 1',
        );
        expectSafe(showsSerial, 'Trang máy 1 phải hiện S/N');
      });

      const coordHeaders = await test.step('17: COORD xuất Excel không có giá', async () => {
        await openCoordList([machine1.id, machine2.id]);
        const rows = await exportOnScreen(coordPage, readWorkbook);
        expectExactIdSet(
          columnValues(rows, 'Số seri (S/N)'),
          [serials[0], serials[1]],
          'S/N trong tệp của COORD',
        );
        const headers = (rows[0] ?? []).map(String);
        expectSafe(
          headers.every(
            (header) => !PRICE_HEADERS.some((price) => price === header) && !/bios/i.test(header),
          ),
          'Tệp của COORD không được có cột giá hay cột BIOS',
        );
        expectSafe(
          rows.flat().every((cell) => !PRICES.some((price) => String(cell) === String(price))),
          'Tệp của COORD không được có giá ở bất kỳ ô nào',
        );
        await expectAdminSeesAll();
        return headers;
      });

      const auditTotals = async (target: PwPage) => {
        // Tải lại màn trước mỗi lượt: còn mã đối tượng cũ thì GET đi ngay khi chọn thực thể,
        // trước lúc helper bắt đầu chờ, và bấm Lọc không gửi thêm GET nào.
        const totalOf = async (entity: { code: string; label: string }) => {
          await withLiveServers(() => target.goto('/nhat-ky'));
          return filterAuditOnScreen(target, entity, machine1.id);
        };
        return [
          await totalOf({ code: 'equipment', label: 'Thiết bị' }),
          await totalOf({ code: 'equipment_contact', label: 'Liên hệ thiết bị' }),
        ] as const;
      };

      await test.step('18: COORD thấy nhật ký của máy 1', async () => {
        const [machineRows, contactRows] = await auditTotals(coordPage);
        expectSafe(machineRows > 0 && contactRows > 0, 'COORD phải thấy cả hai loại nhật ký');
      });

      await test.step('19: ADMIN chuyển máy 1 sang Trạm Khác, xuất Excel đủ giá', async () => {
        const readMachine = () =>
          safely(
            () => getEquipmentViaApi(apiCall, adminSession, machine1.id),
            'Không đọc được máy 1',
          );
        await withLiveServers(() => openEquipmentDetail(page, machine1.id));
        const original = await readMachine();
        const write = await saveOnce(admin, 'PUT', '/equipment/:id', async () => {
          const dialog = await openDialogBy(page, button(page, 'Sửa thiết bị'), 'Sửa thiết bị');
          await pickOption(page, dialog, 'Trạm', stations.other.name);
          await saveAndClose(dialog);
        });
        // Lỗi giải mã kèm một đoạn thân thô, nên thay bằng câu cố định.
        const sent = await safely(
          () => Promise.resolve(write.body ?? '').then((body) => JSON.parse(body) as unknown),
          'Thân PUT /equipment/:id không phải JSON hợp lệ',
        ).then((body) => body as Record<string, unknown>);
        expectSafe(
          sent['station_id'] === stations.other.id &&
            [...EQUIPMENT_SENSITIVE_FIELDS, 'bios_password'].every((key) => !(key in sent)),
          'Thân PUT phải mang trạm mới và không có khóa giá hay BIOS',
        );
        const moved = await readMachine();
        expectSafe(
          JSON.stringify(putBodyOfEquipment(moved)) ===
            JSON.stringify(
              putBodyOfEquipment(original, {
                station_id: stations.other.id,
                base_version: moved.version,
              }),
            ),
          'Ngoài trạm, mọi giá trị thường của máy 1 phải giữ nguyên',
        );
        expectSafe(
          moved.customer_id === customer.id &&
            moved.branch_id === branch.id &&
            moved.sla_level_id === level.id &&
            moved.contacts.map(({ id }) => id).join() === String(contact.id),
          'Khách hàng, chi nhánh, mức SLA và liên hệ phải giữ nguyên',
        );

        await afterEquipmentList(page, {}, 1, () =>
          withLiveServers(async () => {
            await page.goto('/thiet-bi');
          }),
        );
        const rows = await exportOnScreen(page, readWorkbook);
        const fileSerials = columnValues(rows, 'Số seri (S/N)');
        expectExactIdSet(fileSerials, serials, 'S/N trong tệp của ADMIN');
        const at = fileSerials.indexOf(serials[0]);
        expectSafe(
          PRICE_HEADERS.every(
            (header, index) => columnValues(rows, header)[at] === String(PRICES[index]),
          ),
          'Bốn giá của máy 1 phải đúng số đã nhập',
        );
        expectSafe(
          (rows[0] ?? [])
            .map(String)
            .filter((header) => !PRICE_HEADERS.some((price) => price === header))
            .join('|') === coordHeaders.join('|'),
          'Tệp của COORD phải bằng tệp của ADMIN bỏ đúng bốn cột giá',
        );
      });

      await test.step('20: COORD chỉ còn thấy máy 2', async () => {
        await openCoordList([machine2.id]);
        await expectAdminSeesAll();
      });

      await test.step('21: COORD mở URL cũ của máy 1 thì không thấy gì', async () => {
        const [response] = await safely(
          () =>
            withLiveServers(() =>
              Promise.all([
                coordPage.waitForResponse(
                  (res) =>
                    res.request().method() === 'GET' &&
                    new URL(res.url()).pathname === `/api/v1/equipment/${machine1.id}`,
                ),
                coordPage.goto(`/thiet-bi/${machine1.id}`),
              ]),
            ),
          'Trang phải đọc máy theo URL cũ',
        );
        expect(response.status(), 'Máy ngoài phạm vi phải trả 404').toBe(404);
        await expectState(
          coordPage.getByText('Không tìm thấy dữ liệu yêu cầu.', { exact: true }),
          'visible',
          'Câu báo không tìm thấy',
        );
        await coordPage.waitForLoadState('networkidle');
        await expectNoTrace(
          coordPage,
          [serials[0], `TM1-${suffix}`],
          'Trang không được còn S/N hay mã máy của máy 1',
        );
      });

      await test.step('22: COORD không còn thấy nhật ký của máy 1', async () => {
        const [machineRows, contactRows] = await auditTotals(coordPage);
        expectSafe(machineRows === 0 && contactRows === 0, 'COORD phải thấy tổng 0 ở cả hai');
        const [adminMachineRows, adminContactRows] = await auditTotals(page);
        expectSafe(
          adminMachineRows > 0 && adminContactRows > 0,
          'ADMIN vẫn thấy cả hai loại nhật ký',
        );
      });

      await test.step('23: COORD xuất Excel chỉ có máy 2', async () => {
        await openCoordList([machine2.id]);
        const rows = await exportOnScreen(coordPage, readWorkbook);
        expectExactIdSet(
          columnValues(rows, 'Số seri (S/N)'),
          [serials[1]],
          'S/N trong tệp của COORD',
        );
        await expectAdminSeesAll();
      });

      await test.step('24: ADMIN đếm lại dữ liệu', async () => {
        expect(await readTotals(apiCall, adminSession)).toEqual({
          stations: before.stations + 3,
          users: before.users + 3,
          teams: before.teams + 1,
          customers: before.customers + 1,
          slaLevels: before.slaLevels + 1,
          equipment: before.equipment + 3,
        });
      });
    } finally {
      await closeSafely(coordContext);
    }
  });

  test('Q4 [Bố cục]: 15 màn ở bốn khổ không tràn ngang, vùng bấm và cỡ chữ đạt', async ({
    adminSession,
    apiCall,
    browser,
    withLiveServers,
  }) => {
    test.setTimeout(300_000);
    const suffix = uniqueSuffix();
    const station = await safely(
      () =>
        createStationViaApi(apiCall, adminSession, {
          parent_id: null,
          name: `Trạm Q4 ${suffix}`,
          type: 'OPT',
          province: null,
          city: null,
          active: true,
        }),
      'Không dựng được trạm',
    );
    const customer = await createCustomer(apiCall, adminSession, `Khách Q4 ${suffix}`);
    const branch = await createBranch(apiCall, adminSession, customer.id, `Nhánh Q4 ${suffix}`);
    // Không giá, không BIOS: ảnh chụp không được có hai thứ này.
    const machine = await safely(
      () =>
        createEquipmentViaApi(apiCall, adminSession, {
          serial_no: `SN-Q4-${suffix}`,
          customer_id: customer.id,
          branch_id: branch.id,
          station_id: station.id,
        }),
      'Không dựng được máy',
    );
    const data: LayoutData = {
      customerId: customer.id,
      branchId: branch.id,
      equipmentId: machine.id,
    };
    expectExactIdSet(
      LAYOUT_SCREENS.map(({ code }) => code),
      [
        'AUTH-01',
        'AUTH-02',
        'AD-01',
        'AD-02',
        'AD-03',
        'AD-04',
        'AD-05',
        'AD-06',
        'CU-01',
        'CU-02',
        'EQ-01',
        'EQ-02',
        'EQ-03',
        'SLA-01',
        'SLA-02',
      ],
      'Đủ 15 màn',
    );

    // AUTH-01 cần context chưa đăng nhập.
    const guest = await browser.newContext({ baseURL: WEB_ORIGIN });
    try {
      const guestPage = await guest.newPage();
      const page = await adminSession.context.newPage();
      const pageOf = (screen: LayoutScreen) => (screen.code === 'AUTH-01' ? guestPage : page);

      for (const screen of LAYOUT_SCREENS) {
        const target = pageOf(screen);
        const isGuest = screen.code === 'AUTH-01';
        for (const { width, height, mobile } of VIEWPORTS) {
          await test.step(`${screen.code} ${width}x${height}`, async () => {
            await target.setViewportSize({ width, height });
            await withLiveServers(() => openLayoutScreen(target, screen, data, 'vi'));
            // Màn đăng nhập không có khung menu, nên đo cả trang.
            if (!isGuest) await setViewportAndWaitLayout(target, width, height);
            await screen.ready(target, data);
            const area = isGuest ? target.locator('body') : target.getByRole('main');
            await expectNoOverflowInPageAndDialogs(target);
            if (mobile) {
              await touchTargetsSafely(area, `${screen.code} ${width}`);
              await expectMobileInputFont(area);
            }
            if (width === 1440 || width === 390) {
              await maybeCaptureScreenshot(target, `${screen.code}-vi-${width}x${height}.png`);
            }
            const last = area
              .locator('button, a[href], input, textarea')
              .filter({ visible: true })
              .last();
            await inViewportSafely(target, last, `${screen.code} ${width}: nút cuối`);
          });
        }
      }

      // Ảnh tiếng Anh chỉ cần khi có nơi lưu ảnh.
      if (process.env['VPM_SCREENSHOT_DIR']) {
        await setLocaleViaApi(apiCall, adminSession, 'en');
        const [desktop] = VIEWPORTS;
        for (const screen of LAYOUT_SCREENS) {
          await test.step(`${screen.code} en`, async () => {
            const target = pageOf(screen);
            await target.setViewportSize(desktop);
            if (screen.code === 'AUTH-01') {
              await withLiveServers(() => openLayoutScreen(target, screen, data, 'vi'));
              const picker = target.getByTestId('language-picker');
              const english = picker.getByText('English', { exact: true });
              await clickSafely(english, 'English');
              await expectTabTitle(target, screen.tab.en, screen.code);
              await expectState(button(target, 'Sign in'), 'visible', 'Nút Sign in');
              // Ô chọn trượt có hiệu ứng: chờ nó tới đúng chỗ rồi mới chụp.
              await expectEventually(async () => {
                const mark = await picker
                  .locator('.mantine-SegmentedControl-indicator')
                  .boundingBox();
                const label = await english.boundingBox();
                if (mark === null || label === null) return false;
                const middle = mark.x + mark.width / 2;
                return Math.abs(middle - (label.x + label.width / 2)) < 2;
              }, 'Ô chọn ngôn ngữ phải trượt tới English');
            } else {
              await withLiveServers(() => openLayoutScreen(target, screen, data, 'en'));
            }
            await maybeCaptureScreenshot(
              target,
              `${screen.code}-en-${desktop.width}x${desktop.height}.png`,
            );
          });
        }
      }
    } finally {
      await closeSafely(guest);
    }
  });
});
