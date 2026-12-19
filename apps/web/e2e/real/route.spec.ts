import { randomBytes } from 'node:crypto';
import type { AuditLogDto, CreateUserResponse, Page, StationDto } from '@vpm/shared';
import { expectInViewport, expectNoOverflowInPageAndDialogs, expectTouchTarget } from '../helpers';
import { expect, fillSecret, test, WEB_ORIGIN } from './fixture';

const FORBIDDEN_REAL_API_PREFIXES = [
  '/api/v1/tickets',
  '/api/v1/emails',
  '/api/v1/dashboard',
  '/api/v1/reports',
  '/api/v1/__mock',
];

test.describe('Real API E2E — Routing, isolation, and fixtures', () => {
  test('omits ?next= for unknown unauth paths, blocks external next URLs, redirects / to /tai-khoan, renders NotFoundPage for demo routes and bad IDs without calling demo APIs', async ({
    browser,
    adminSession,
    apiCall,
    loginWithPermissions,
    withLiveServers,
  }) => {
    // 1. Test unauth invalid paths drop ?next= (A-7) and external next rejection during real login
    const suffix = randomBytes(4).toString('hex');
    const userRes = await apiCall(adminSession, 'POST', '/users', {
      data: {
        username: `route.user.${suffix}`,
        full_name: `Route User ${suffix}`,
        email: null,
        phone: null,
        locale: 'vi',
        role_codes: ['COORD'],
        station_ids: [],
        all_stations: true,
      },
    });
    expect(userRes.status()).toBe(201);
    const created = (await userRes.json()) as CreateUserResponse;

    const userCtx = await browser.newContext({ baseURL: WEB_ORIGIN });
    try {
      const loginPage = await userCtx.newPage();

      // Unauthenticated visit to unknown/demo/bad-id paths must redirect to /dang-nhap WITHOUT ?next= (A-7)
      for (const badPath of ['/ticket/1', '/khach-hang/0', '/khong-ton-tai']) {
        await withLiveServers(() => loginPage.goto(badPath));
        await expect(loginPage).toHaveURL(
          (url) => url.pathname === '/dang-nhap' && url.search === '',
        );
      }

      // Unauthenticated visit to valid registered path keeps pathname only in ?next=
      await withLiveServers(() => loginPage.goto('/tai-khoan?q=secret'));
      await expect(loginPage).toHaveURL(
        (url) => url.pathname === '/dang-nhap' && url.search === '?next=%2Ftai-khoan',
      );

      // Login + change password first so must_change_password=false
      await withLiveServers(() =>
        loginPage.goto('/dang-nhap?next=https%3A%2F%2Fevil.example.com%2Fsteal'),
      );
      await loginPage.getByLabel('Tên đăng nhập', { exact: true }).fill(created.user.username);
      await fillSecret(
        loginPage.getByLabel('Mật khẩu', { exact: true }),
        created.temp_password,
        'Mật khẩu',
      );
      await loginPage.getByRole('button', { name: 'Đăng nhập' }).click();

      // Forced password change first
      await expect(loginPage).toHaveURL(
        (url) => url.origin === WEB_ORIGIN && url.pathname === '/tai-khoan',
      );
      const nextPwd = `RoutePass!${randomBytes(8).toString('hex')}`;
      await fillSecret(
        loginPage.getByLabel('Mật khẩu hiện tại', { exact: true }),
        created.temp_password,
        'Mật khẩu hiện tại',
      );
      await fillSecret(
        loginPage.getByLabel('Mật khẩu mới', { exact: true }),
        nextPwd,
        'Mật khẩu mới',
      );
      await fillSecret(
        loginPage.getByLabel('Xác nhận mật khẩu mới', { exact: true }),
        nextPwd,
        'Xác nhận mật khẩu mới',
      );
      await loginPage.getByRole('button', { name: 'Cập nhật mật khẩu' }).click();
      await expect(loginPage.getByRole('heading', { level: 1 })).toHaveText('Tài khoản');

      // Log out, then log in again with protocol-relative external next
      await loginPage.getByRole('main').getByRole('button', { name: 'Đăng xuất' }).click();
      await expect(loginPage).toHaveURL((url) => url.pathname === '/dang-nhap');

      await withLiveServers(() => loginPage.goto('/dang-nhap?next=%2F%2Fevil.example.com%2Fphish'));
      await loginPage.getByLabel('Tên đăng nhập', { exact: true }).fill(created.user.username);
      await fillSecret(loginPage.getByLabel('Mật khẩu', { exact: true }), nextPwd, 'Mật khẩu');
      await loginPage.getByRole('button', { name: 'Đăng nhập' }).click();
      await expect(loginPage).toHaveURL(
        (url) => url.origin === WEB_ORIGIN && url.pathname === '/tai-khoan' && url.search === '',
      );
    } finally {
      await userCtx.close();
    }

    // 2. Test demo paths, invalid IDs, and / redirect with loginWithPermissions
    const limited = await loginWithPermissions({ permissions: ['customer.view'] });
    const page = await limited.context.newPage();
    const forbiddenCalls: string[] = [];
    page.on('request', (req) => {
      const pathname = new URL(req.url()).pathname;
      if (FORBIDDEN_REAL_API_PREFIXES.some((prefix) => pathname.startsWith(prefix))) {
        forbiddenCalls.push(`${req.method()} ${pathname}`);
      }
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await withLiveServers(() => page.goto('/'));
    await expect(page).toHaveURL((url) => url.pathname === '/tai-khoan');

    for (const badPath of [
      '/ticket',
      '/ticket/1',
      '/hop-thu',
      '/viec-cua-toi',
      '/cho-duyet',
      '/ky-xac-nhan',
      '/bao-cao',
      '/khach-hang/0',
      '/thiet-bi/2147483648',
      '/khong-ton-tai',
    ]) {
      await withLiveServers(() => page.goto(badPath));
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Không tìm thấy trang');
    }
    expect(forbiddenCalls).toEqual([]);

    // 3. Verify cookie isolation between adminSession and loginWithPermissions
    const adminCookies = await adminSession.context.cookies(`${WEB_ORIGIN}/api/v1/me`);
    const limitedCookies = await limited.context.cookies(`${WEB_ORIGIN}/api/v1/me`);
    const adminCookieVal = adminCookies.find((c) => c.name === 'vpm_session')?.value ?? '';
    const limitedCookieVal = limitedCookies.find((c) => c.name === 'vpm_session')?.value ?? '';
    const cookiesAreDistinct =
      adminCookieVal.length > 0 &&
      limitedCookieVal.length > 0 &&
      adminCookieVal !== limitedCookieVal;
    expect(cookiesAreDistinct).toBe(true);

    // Limited user can read /customers (200) and gets 403 on /users
    const custRes = await apiCall(limited, 'GET', '/customers');
    expect(custRes.status()).toBe(200);
    const usersRes = await apiCall(limited, 'GET', '/users');
    expect(usersRes.status()).toBe(403);

    // Admin still has full access
    const adminUsersRes = await apiCall(adminSession, 'GET', '/users');
    expect(adminUsersRes.status()).toBe(200);
  });

  test('renders AppLayout (never KtvLayout) for ENG on /tai-khoan, supports collapsed mobile menu, rejects empty stationIds in loginWithPermissions, and APP loginSession', async ({
    browser,
    adminSession,
    apiCall,
    loginSession,
    loginWithPermissions,
    withLiveServers,
  }) => {
    // A-10 / L2-7 / L2-10: Explicit empty stationIds without allStations=true must throw BEFORE creating any role
    // and without passing the resolved session object (which contains csrf_token) into expect()
    const rolesBeforeRes = await apiCall(adminSession, 'GET', '/roles');
    expect(rolesBeforeRes.status()).toBe(200);
    const rolesBefore = (await rolesBeforeRes.json()) as { items?: unknown[] } | unknown[];
    const roleCountBefore = Array.isArray(rolesBefore)
      ? rolesBefore.length
      : (rolesBefore.items?.length ?? 0);

    let threwEmptyStationIds = false;
    try {
      await loginWithPermissions({ permissions: ['equipment.view'], stationIds: [] });
    } catch (err: unknown) {
      threwEmptyStationIds = err instanceof Error && /stationIds/i.test(err.message);
    }
    expect(threwEmptyStationIds).toBe(true);

    const rolesAfterRes = await apiCall(adminSession, 'GET', '/roles');
    expect(rolesAfterRes.status()).toBe(200);
    const rolesAfter = (await rolesAfterRes.json()) as { items?: unknown[] } | unknown[];
    const roleCountAfter = Array.isArray(rolesAfter)
      ? rolesAfter.length
      : (rolesAfter.items?.length ?? 0);
    expect(roleCountAfter).toBe(roleCountBefore);

    // 1. Create a station to test stationIds option in loginWithPermissions
    const stationRes = await apiCall(adminSession, 'POST', '/stations', {
      data: {
        name: `Tram Test ${randomBytes(3).toString('hex')}`,
        type: 'OPT',
        parent_id: null,
        province: 'Ha Noi',
        city: 'Ha Noi',
        active: true,
      },
    });
    expect(stationRes.status()).toBe(201);
    const station = (await stationRes.json()) as StationDto;

    const scopedUser = await loginWithPermissions({
      permissions: ['equipment.view'],
      stationIds: [station.id],
    });
    expect(scopedUser.me.stations.all).toBe(false);
    expect(scopedUser.me.stations.ids).toContain(station.id);

    // 2. Create ENG user and verify AppLayout (no KtvLayout) on desktop and collapsed menu on mobile
    const suffix = randomBytes(4).toString('hex');
    const engRes = await apiCall(adminSession, 'POST', '/users', {
      data: {
        username: `eng.layout.${suffix}`,
        full_name: `KTV Layout ${suffix}`,
        email: null,
        phone: null,
        locale: 'vi',
        role_codes: ['ENG'],
        station_ids: [station.id],
        all_stations: false,
      },
    });
    expect(engRes.status()).toBe(201);
    const engCreated = (await engRes.json()) as CreateUserResponse;

    const engCtx = await browser.newContext({ baseURL: WEB_ORIGIN });
    try {
      const engSession = await loginSession(
        engCtx,
        { username: engCreated.user.username, password: engCreated.temp_password },
        'APP',
      );
      expect(engSession.me.must_change_password).toBe(true);

      // Confirm APP LOGIN_OK was recorded in audit log
      const auditRes = await apiCall(adminSession, 'GET', '/audit?entity=auth&page=1&page_size=50');
      expect(auditRes.status()).toBe(200);
      const auditPage = (await auditRes.json()) as Page<AuditLogDto>;
      expect(
        auditPage.items.some(
          (row) =>
            row.entity_id === String(engCreated.user.id) &&
            row.field === 'LOGIN_OK' &&
            row.source === 'APP',
        ),
      ).toBe(true);

      // Change password so ENG enters normal AppLayout on /tai-khoan
      const engNewPwd = `EngPass!${randomBytes(8).toString('hex')}`;
      const pwdRes = await apiCall(engSession, 'POST', '/auth/password', {
        data: {
          current_password: engCreated.temp_password,
          new_password: engNewPwd,
        },
      });
      expect(pwdRes.status()).toBe(204);

      const engPage = await engCtx.newPage();
      await engPage.setViewportSize({ width: 1440, height: 900 });
      await withLiveServers(() => engPage.goto('/tai-khoan'));

      await expect(engPage.getByRole('heading', { level: 1 })).toHaveText('Tài khoản');
      await expect(engPage.getByTestId('ktv-bottom-nav')).toHaveCount(0);
      await expect(engPage.getByRole('link', { name: 'Tài khoản' })).toBeVisible();
      await expectNoOverflowInPageAndDialogs(engPage);

      // Mobile 390x844: navbar collapsed behind burger toggle button
      await engPage.setViewportSize({ width: 390, height: 844 });
      const burgerBtn = engPage.getByRole('button', { name: 'Mở hoặc đóng thanh điều hướng' });
      await expect(burgerBtn).toBeVisible();
      await expectTouchTarget(burgerBtn, 48);
      await expectNoOverflowInPageAndDialogs(engPage);

      await burgerBtn.click();
      const navLink = engPage.getByRole('link', { name: 'Tài khoản' });
      await expect(navLink).toBeVisible();
      // Navbar slides in with a CSS transition: wait until fully on-screen before measuring.
      await expect(navLink).toBeInViewport({ ratio: 1 });
      await expectTouchTarget(navLink, 48);
      await expectInViewport(engPage, navLink);
      await expectNoOverflowInPageAndDialogs(engPage);
    } finally {
      await engCtx.close();
    }
  });
});
