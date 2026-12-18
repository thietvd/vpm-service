import { randomBytes } from 'node:crypto';
import type {
  AuditLogDto,
  CreateUserResponse,
  MeDto,
  Page,
  SystemSettingsResponse,
} from '@vpm/shared';
import { expectNoOverflowInPageAndDialogs, expectTouchTarget } from '../helpers';
import { expect, test, WEB_ORIGIN } from './fixture';

async function readErrorCode(res: { json(): Promise<unknown> }): Promise<string | undefined> {
  const body = (await res.json()) as { code?: unknown };
  return typeof body.code === 'string' ? body.code : undefined;
}

test.describe('Real API E2E — AUTH-01 & AUTH-02', () => {
  test('shows identical INVALID_CREDENTIALS for wrong password and temporary lockout, distinct messages for ACCOUNT_DISABLED and 429, translates live vi<->en, and checks responsive layout', async ({
    browser,
    adminSession,
    apiCall,
    setLoginRateLimit,
    withLiveServers,
  }) => {
    const settingsRes = await apiCall(adminSession, 'GET', '/settings');
    expect(settingsRes.status()).toBe(200);
    const settings = (await settingsRes.json()) as SystemSettingsResponse;
    const maxFailed = Number(settings['auth.max_failed_logins'].value);
    expect(maxFailed).toBeGreaterThan(0);

    // Create lockable user and disabled user via real API
    const suffix = randomBytes(4).toString('hex');
    const lockUserRes = await apiCall(adminSession, 'POST', '/users', {
      data: {
        username: `lock.user.${suffix}`,
        full_name: `Lock User ${suffix}`,
        email: null,
        phone: null,
        locale: 'vi',
        role_codes: ['COORD'],
        station_ids: [],
        all_stations: true,
      },
    });
    expect(lockUserRes.status()).toBe(201);
    const lockUser = (await lockUserRes.json()) as CreateUserResponse;

    const disabledUserRes = await apiCall(adminSession, 'POST', '/users', {
      data: {
        username: `disabled.user.${suffix}`,
        full_name: `Disabled User ${suffix}`,
        email: null,
        phone: null,
        locale: 'vi',
        role_codes: ['COORD'],
        station_ids: [],
        all_stations: true,
      },
    });
    expect(disabledUserRes.status()).toBe(201);
    const disabledUser = (await disabledUserRes.json()) as CreateUserResponse;

    const disablePutRes = await apiCall(adminSession, 'PUT', `/users/${disabledUser.user.id}`, {
      data: {
        full_name: disabledUser.user.full_name,
        email: null,
        phone: null,
        locale: 'vi',
        role_codes: ['COORD'],
        station_ids: [],
        all_stations: true,
        locked: true,
      },
    });
    expect(disablePutRes.status()).toBe(200);

    // Use a separate anonymous browser context for AUTH-01 UI tests
    const anonCtx = await browser.newContext({ baseURL: WEB_ORIGIN });
    try {
      const page = await anonCtx.newPage();
      await page.setViewportSize({ width: 1440, height: 900 });
      await withLiveServers(() => page.goto('/dang-nhap'));

      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Đăng nhập hệ thống');
      await expect(page.getByText(/Quên mật khẩu.*liên hệ quản trị viên/i)).toBeVisible();
      await expectNoOverflowInPageAndDialogs(page);

      const wrongPwd = `WrongPwd!${randomBytes(6).toString('hex')}`;
      const usernameInput = page.getByLabel('Tên đăng nhập', { exact: true });
      const passwordInput = page.getByLabel('Mật khẩu', { exact: true });
      const submitBtn = page.getByRole('button', { name: 'Đăng nhập' });

      // 1. Wrong password -> INVALID_CREDENTIALS
      await usernameInput.fill(lockUser.user.username);
      await passwordInput.fill(wrongPwd);
      await submitBtn.click();

      const alert = page.getByRole('alert');
      await expect(alert).toBeVisible();
      const wrongPasswordMsgVi = (await alert.textContent())?.trim() ?? '';
      expect(wrongPasswordMsgVi).toContain('Tên đăng nhập hoặc mật khẩu không đúng');
      expect(new URL(page.url()).pathname).toBe('/dang-nhap');

      // Exhaust remaining attempts to trigger temporary lockout
      for (let i = 1; i < maxFailed; i += 1) {
        await submitBtn.click();
        await expect(alert).toBeVisible();
      }

      // Confirm temporary lock row in audit log
      const auditRes = await apiCall(adminSession, 'GET', '/audit?entity=auth&page=1&page_size=50');
      expect(auditRes.status()).toBe(200);
      const auditPage = (await auditRes.json()) as Page<AuditLogDto>;
      expect(
        auditPage.items.some(
          (row) => row.entity_id === String(lockUser.user.id) && row.field === 'LOCKED',
        ),
      ).toBe(true);

      // 2. Temporary lockout with CORRECT password -> MUST show identical INVALID_CREDENTIALS message
      await passwordInput.fill(lockUser.temp_password);
      await submitBtn.click();
      await expect(alert).toBeVisible();
      const lockedMsgVi = (await alert.textContent())?.trim() ?? '';
      expect(lockedMsgVi).toBe(wrongPasswordMsgVi);

      // Live vi -> en switch translates error and admin-contact hint immediately
      const picker = page.getByTestId('language-picker');
      await picker.getByText('English', { exact: true }).click();
      await expect(page.locator('html')).toHaveAttribute('lang', 'en');
      await expect(alert).toContainText('Incorrect username or password');
      await expect(page.getByText(/Forgot your password.*contact your administrator/i)).toBeVisible();

      // 3. Disabled account -> distinct ACCOUNT_DISABLED message (en & vi)
      await page.getByLabel('Username', { exact: true }).fill(disabledUser.user.username);
      await page.getByLabel('Password', { exact: true }).fill(disabledUser.temp_password);
      await page.getByRole('button', { name: 'Sign in' }).click();
      await expect(alert).toContainText('Account is disabled');

      await picker.getByText('Tiếng Việt', { exact: true }).click();
      await expect(alert).toContainText('Tài khoản đã bị vô hiệu hóa');

      // 4. Rate limit 429 -> distinct RATE_LIMITED message
      await setLoginRateLimit(2);
      await page.getByLabel('Tên đăng nhập', { exact: true }).fill('nonexistent.rl.user');
      await page.getByLabel('Mật khẩu', { exact: true }).fill(wrongPwd);
      for (let i = 0; i < 3; i += 1) {
        await page.getByRole('button', { name: 'Đăng nhập' }).click();
        await expect(alert).toBeVisible();
      }
      await expect(alert).toContainText('Bạn thao tác quá nhanh');

      await picker.getByText('English', { exact: true }).click();
      await expect(alert).toContainText('Too many requests');

      // 5. Check responsive viewports (1280x800, 390x844, 360x740), input >= 16px, touch >= 48px
      for (const vp of [
        { width: 1280, height: 800 },
        { width: 390, height: 844 },
        { width: 360, height: 740 },
      ]) {
        await page.setViewportSize(vp);
        await expectNoOverflowInPageAndDialogs(page);
        const userFz = await page
          .getByLabel('Username', { exact: true })
          .evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
        expect(userFz).toBeGreaterThanOrEqual(16);
        const passFz = await page
          .getByLabel('Password', { exact: true })
          .evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
        expect(passFz).toBeGreaterThanOrEqual(16);
        await expectTouchTarget(page.getByRole('button', { name: 'Sign in' }), 48);
      }
    } finally {
      await anonCtx.close();
    }
  });

  test('enforces forced password change before next/menu, rejects PUT /me with 403 PASSWORD_CHANGE_REQUIRED, validates password errors, and revokes other session on 204', async ({
    browser,
    page,
    adminCredentials,
    loginSession,
    apiCall,
    sessionFetch,
    withLiveServers,
  }) => {
    // Second independent session with the same temp credentials
    const secondCtx = await browser.newContext({ baseURL: WEB_ORIGIN });
    const businessRequests: string[] = [];

    try {
      const secondSession = await loginSession(secondCtx, adminCredentials);
      expect(secondSession.me.must_change_password).toBe(true);

      page.on('request', (req) => {
        const url = new URL(req.url());
        if (
          url.pathname.startsWith('/api/v1/') &&
          !url.pathname.startsWith('/api/v1/auth/') &&
          url.pathname !== '/api/v1/me'
        ) {
          businessRequests.push(`${req.method()} ${url.pathname}`);
        }
      });

      // Open login with valid next param -> forced password change must override next
      await page.setViewportSize({ width: 1440, height: 900 });
      await withLiveServers(() => page.goto('/dang-nhap?next=%2Fnguoi-dung'));

      await page.getByLabel('Tên đăng nhập', { exact: true }).fill(adminCredentials.username);
      await page.getByLabel('Mật khẩu', { exact: true }).fill(adminCredentials.password);
      await page.getByRole('button', { name: 'Đăng nhập' }).click();

      await expect(page).toHaveURL((url) => url.pathname === '/tai-khoan');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Đổi mật khẩu bắt buộc');
      await expect(page.getByLabel('Mật khẩu hiện tại', { exact: true })).toBeVisible();
      await expect(page.getByLabel('Họ và tên', { exact: true })).toHaveCount(0);
      await expect(page.getByRole('link', { name: 'Tài khoản' })).toHaveCount(0);
      expect(businessRequests).toEqual([]);
      await expectNoOverflowInPageAndDialogs(page);

      // Reload & direct navigation to management URL keep forced password screen
      await withLiveServers(() => page.reload());
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Đổi mật khẩu bắt buộc');

      await withLiveServers(() => page.goto('/nguoi-dung'));
      await expect(page).toHaveURL((url) => url.pathname === '/tai-khoan');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Đổi mật khẩu bắt buộc');
      expect(businessRequests).toEqual([]);

      // Direct PUT /me with valid CSRF -> 403 PASSWORD_CHANGE_REQUIRED
      const meBeforeRes = await sessionFetch(page.context().request, 'GET', '/me');
      expect(meBeforeRes.status()).toBe(200);
      const meBefore = (await meBeforeRes.json()) as MeDto;
      expect(meBefore.must_change_password).toBe(true);

      const blockedPut = await apiCall(
        { context: page.context(), me: meBefore },
        'PUT',
        '/me',
        {
          data: {
            full_name: 'Blocked Update',
            email: null,
            phone: null,
            locale: 'vi',
          },
        },
      );
      expect(blockedPut.status()).toBe(403);
      expect(await readErrorCode(blockedPut)).toBe('PASSWORD_CHANGE_REQUIRED');

      const currentInput = page.getByLabel('Mật khẩu hiện tại', { exact: true });
      const newInput = page.getByLabel('Mật khẩu mới', { exact: true });
      const confirmInput = page.getByLabel('Xác nhận mật khẩu mới', { exact: true });
      const updateBtn = page.getByRole('button', { name: 'Cập nhật mật khẩu' });
      const alert = page.getByTestId('password-error-alert');

      // 1. CURRENT_PASSWORD_INVALID
      const strongNewPwd = `VpmNewPass!${randomBytes(8).toString('hex')}`;
      await currentInput.fill(`WrongCurrent!${randomBytes(4).toString('hex')}`);
      await newInput.fill(strongNewPwd);
      await confirmInput.fill(strongNewPwd);
      await updateBtn.click();
      await expect(alert).toContainText('Mật khẩu hiện tại không đúng');
      await expect(page.getByLabel('Họ và tên', { exact: true })).toHaveCount(0);

      // 2. PASSWORD_POLICY (too short)
      await currentInput.fill(adminCredentials.password);
      await newInput.fill('short');
      await confirmInput.fill('short');
      await updateBtn.click();
      await expect(alert).toContainText('Mật khẩu quá ngắn');
      await expect(page.getByLabel('Họ và tên', { exact: true })).toHaveCount(0);

      // 3. PASSWORD_REUSED (same as current)
      await currentInput.fill(adminCredentials.password);
      await newInput.fill(adminCredentials.password);
      await confirmInput.fill(adminCredentials.password);
      await updateBtn.click();
      await expect(alert).toContainText('Mật khẩu mới không được trùng');
      await expect(page.getByLabel('Họ và tên', { exact: true })).toHaveCount(0);

      // 4. Valid password change -> 204 -> GET /me -> unlocks full AccountPage + AppLayout menu
      await currentInput.fill(adminCredentials.password);
      await newInput.fill(strongNewPwd);
      await confirmInput.fill(strongNewPwd);
      await updateBtn.click();

      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Tài khoản');
      await expect(page.getByLabel('Họ và tên', { exact: true })).toBeVisible();
      await expect(page.getByRole('link', { name: 'Tài khoản' })).toBeVisible();

      // Current session still works and must_change_password is false
      const meAfterRes = await sessionFetch(page.context().request, 'GET', '/me');
      expect(meAfterRes.status()).toBe(200);
      const meAfter = (await meAfterRes.json()) as MeDto;
      expect(meAfter.must_change_password).toBe(false);

      // Second session must now receive 401 UNAUTHENTICATED
      const secondMeRes = await sessionFetch(secondCtx.request, 'GET', '/me');
      expect(secondMeRes.status()).toBe(401);
      expect(await readErrorCode(secondMeRes)).toBe('UNAUTHENTICATED');

      // Old password must no longer work for login
      const oldLoginRes = await sessionFetch(secondCtx.request, 'POST', '/auth/login', {
        headers: { Origin: WEB_ORIGIN },
        data: adminCredentials,
      });
      expect(oldLoginRes.status()).toBe(401);
      expect(await readErrorCode(oldLoginRes)).toBe('INVALID_CREDENTIALS');
    } finally {
      await secondCtx.close();
    }
  });

  test('updates profile and locale via PUT /me without extra fields, persists across reload, and clears session cleanly on sign-out', async ({
    page,
    adminSession,
    withLiveServers,
  }) => {
    void adminSession;
    await page.setViewportSize({ width: 1440, height: 900 });
    await withLiveServers(() => page.goto('/tai-khoan'));

    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Tài khoản');
    await expect(page).toHaveTitle('Tài khoản – VPM Service');
    await expectNoOverflowInPageAndDialogs(page);

    const putPayloads: Array<Record<string, unknown>> = [];
    page.on('request', (req) => {
      if (req.method() === 'PUT' && new URL(req.url()).pathname === '/api/v1/me') {
        const raw = req.postData();
        if (raw) {
          putPayloads.push(JSON.parse(raw) as Record<string, unknown>);
        }
      }
    });

    await page.getByLabel('Họ và tên', { exact: true }).fill('Quản trị viên cập nhật');
    await page.getByLabel('Email', { exact: true }).fill('quantri.moi@example.com');
    await page.getByLabel('Số điện thoại', { exact: true }).fill('0900000222');

    // Selecting English in profile LanguagePicker defers switching until save succeeds
    const picker = page.getByTestId('language-picker');
    await picker.getByText('English', { exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'vi');

    await page.getByRole('button', { name: 'Lưu thông tin' }).click();

    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Account');
    await expect(page).toHaveTitle('Account – VPM Service');
    await expect(page.getByTestId('header-user-name')).toContainText('Quản trị viên cập nhật');
    await expect(page.getByText('Account profile updated.')).toBeVisible();

    expect(putPayloads).toHaveLength(1);
    expect(Object.keys(putPayloads[0]!).sort()).toEqual(['email', 'full_name', 'locale', 'phone']);
    expect(putPayloads[0]).toEqual({
      full_name: 'Quản trị viên cập nhật',
      email: 'quantri.moi@example.com',
      phone: '0900000222',
      locale: 'en',
    });

    // Reload persists profile, locale, and title
    await withLiveServers(() => page.reload());
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Account');
    await expect(page).toHaveTitle('Account – VPM Service');
    await expect(page.getByLabel('Full name', { exact: true })).toHaveValue(
      'Quản trị viên cập nhật',
    );
    await expect(page.getByLabel('Email', { exact: true })).toHaveValue('quantri.moi@example.com');
    await expect(page.getByLabel('Phone number', { exact: true })).toHaveValue('0900000222');

    // Check mobile viewport layout on AccountPage
    await page.setViewportSize({ width: 390, height: 844 });
    await expectNoOverflowInPageAndDialogs(page);

    // Voluntary sign-out must redirect to /dang-nhap WITHOUT ?next= and not expose previous data on Back
    await page.getByRole('main').getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL((url) => url.pathname === '/dang-nhap' && url.search === '');
    await expect(page.getByTestId('header-user-name')).toHaveCount(0);

    await withLiveServers(() => page.goto('/tai-khoan'));
    await expect(page).toHaveURL((url) => url.pathname === '/dang-nhap');
    await expect(page.getByTestId('header-user-name')).toHaveCount(0);
  });
});
