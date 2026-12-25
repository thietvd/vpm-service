import type { Locator, Page as PwPage } from '@playwright/test';
import type { CatalogItemDto } from '@vpm/shared';
import { expectExactIdSet, expectSafe } from '../helpers';
import {
  listBranches,
  listFilteredCustomers,
  openCustomerDetail,
  openCustomersPage,
  openDialogBy,
  saveAndClose,
} from './customers.fixture';
import { getEquipmentViaApi } from './equipment-detail.fixture';
import { listEquipmentViaApi } from './equipment.fixture';
import {
  confirmImport,
  expectStat,
  openImportPage,
  runCheck,
  uploadWorkbook,
} from './excel.fixture';
import { expect, readJson, type RealSession, test, WEB_ORIGIN } from './fixture';
import { expectMenu, matchesApi } from './gd1.fixture';
import {
  calendarComparable,
  fillHoliday,
  getCalendarViaApi,
  listSlaLevelsViaApi,
  openCalendarDialog,
  openCalendarsPage,
  openSlaPage,
} from './sla.fixture';
import {
  type ApiCallFn,
  listStationsViaApi,
  listTeamsViaApi,
  updateTeamViaApi,
} from './teams.fixture';
import {
  blankPages,
  clickSafely,
  closeSafely,
  expectState,
  fillField,
  findUserViaApi,
  getUserViaApi,
  loginAndChangeOnScreen,
  newPassword,
  openUsersPage,
  pickOption,
  roleNameOf,
  rowButton,
  safely,
  searchUser,
  setCheckedSafely,
  takeTempPassword,
  trackGets,
  uniqueSuffix,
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
    `Lần lưu phải gửi đúng một ${method} ${pattern}`,
  );
  return first!;
}

const button = (scope: PwPage | Locator, name: string) =>
  scope.getByRole('button', { name, exact: true });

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
  }) => {
    test.setTimeout(300_000);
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
        await expectState(underParent(child.id), 'visible', 'Trạm con dưới trạm cha');
        await expectState(
          page.locator(`[data-testid="station-tree-node"][data-station-id="${other.id}"]`),
          'visible',
          'Trạm khác',
        );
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
          ['Khách hàng', 'Thiết bị', 'Nhóm KTV', 'Nhật ký thao tác', 'Tài khoản'],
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
        const team = await readTeam();
        expectSafe(
          team.lead_user_id === users.lead2.id &&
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
          await pickOption(page, page, 'Nhóm danh mục', 'Loại máy (Model)');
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
    } finally {
      await closeSafely(coordContext);
    }
  });
});
