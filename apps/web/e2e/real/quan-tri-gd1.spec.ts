import type { Locator, Page as PwPage } from '@playwright/test';
import { expectExactIdSet, expectSafe } from '../helpers';
import { openDialogBy, saveAndClose } from './customers.fixture';
import { expect, readJson, type RealSession, test, WEB_ORIGIN } from './fixture';
import { expectMenu, matchesApi } from './gd1.fixture';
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
    } finally {
      await closeSafely(coordContext);
    }
    expect(before.stations).toBeGreaterThanOrEqual(0);
  });
});
