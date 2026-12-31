import { expect, test } from '@playwright/test';
import { expectNoHorizontalScroll, expectTouchTarget, loginAs, switchRole } from './helpers';
import { fillSecret } from './real/fixture';

test.describe('Authentication, routing, and layout shell', () => {
  test('login page displays demo accounts and hint; clicking Điều phối viên Miền Bắc enters /', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/dang-nhap');

    await expect(
      page.getByText(
        'Nên bắt đầu với Điều phối viên Miền Bắc: mở Hộp thư, bấm Mô phỏng thư mới đến',
      ),
    ).toBeVisible();
    await expect(page.locator('[data-demo-account="dieuphoi.mb"]')).toBeVisible();
    await expectNoHorizontalScroll(page);

    await page.locator('[data-demo-account="dieuphoi.mb"]').click();
    await expect(page).toHaveURL((url) => url.pathname === '/');
    await expect(page.locator('[data-testid="header-user-name"]')).toContainText(
      'Điều phối viên Miền Bắc',
    );
    await expect(page.locator('[data-testid="role-switcher-trigger"]')).toBeVisible();
    await expectNoHorizontalScroll(page);
  });

  test('lands ktv.mb1 on /viec-cua-toi and nganhang.a on /ky-xac-nhan', async ({ browser }) => {
    const ktvContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const ktvPage = await ktvContext.newPage();
    await loginAs(ktvPage, 'ktv.mb1');
    await expect(ktvPage).toHaveURL((url) => url.pathname === '/viec-cua-toi');
    await expect(ktvPage.locator('[data-testid="role-switcher-trigger"]')).toBeVisible();
    await expectNoHorizontalScroll(ktvPage);
    await ktvContext.close();

    const bankContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const bankPage = await bankContext.newPage();
    await loginAs(bankPage, 'nganhang.a');
    await expect(bankPage).toHaveURL((url) => url.pathname === '/ky-xac-nhan');
    await expect(bankPage.locator('[data-testid="role-switcher-trigger"]')).toBeVisible();
    await expectNoHorizontalScroll(bankPage);
    await bankContext.close();
  });

  test('shows translated INVALID_CREDENTIALS error and stays on /dang-nhap when password is wrong', async ({
    page,
  }) => {
    await page.goto('/dang-nhap');
    await page.getByLabel('Tên đăng nhập').fill('admin');
    await fillSecret(page.getByLabel('Mật khẩu', { exact: true }), 'sai-mat-khau', 'password');
    await page.getByRole('button', { name: 'Đăng nhập' }).click();

    await expect(page).toHaveURL((url) => url.pathname === '/dang-nhap');
    await expect(page.getByRole('alert')).toHaveText(
      'Tên đăng nhập hoặc mật khẩu không đúng, hoặc tài khoản đang tạm khóa do nhập sai nhiều lần. Vui lòng thử lại sau ít phút hoặc liên hệ quản trị viên.',
    );
  });

  test('redirects anonymous user to /dang-nhap?next=... and honors next only when allowed', async ({
    browser,
  }) => {
    const coordContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const coordPage = await coordContext.newPage();
    await coordPage.goto('/ticket?status=SOLVED');
    await expect(coordPage).toHaveURL('/dang-nhap?next=%2Fticket%3Fstatus%3DSOLVED');
    await coordPage.locator('[data-demo-account="dieuphoi.mb"]').click();
    await expect(coordPage).toHaveURL('/ticket?status=SOLVED');
    await coordContext.close();

    const ktvContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const ktvPage = await ktvContext.newPage();
    await ktvPage.goto('/ticket?status=SOLVED');
    await expect(ktvPage).toHaveURL('/dang-nhap?next=%2Fticket%3Fstatus%3DSOLVED');
    await ktvPage.locator('[data-demo-account="ktv.mb1"]').click();
    await expect(ktvPage).toHaveURL((url) => url.pathname === '/viec-cua-toi');
    await ktvContext.close();
  });

  test('shows No Access page when ktv.mb1 navigates to /nguoi-dung', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await loginAs(page, 'ktv.mb1');
    await page.goto('/nguoi-dung');
    await expect(page.getByRole('heading', { name: 'Không có quyền' })).toBeVisible();
    await expect(page).toHaveTitle('Không có quyền – VPM Service');
    await expectNoHorizontalScroll(page);
  });

  test('switches roles admin -> dieuphoi.mb -> ktv.mb1 -> nganhang.a and Back does not leak prior user data', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await loginAs(page, 'admin');

    await switchRole(page, 'dieuphoi.mb');
    await switchRole(page, 'ktv.mb1');
    await switchRole(page, 'nganhang.a');

    await page.goBack();
    await expect(page.locator('[data-testid="header-user-name"]')).toContainText(
      'Người ký Ngân hàng A',
    );
    await expect(page.locator('[data-testid="header-user-name"]')).not.toContainText(
      'KTV Miền Bắc 1',
    );
    await expect(page.getByRole('heading', { name: 'Không có quyền' })).toBeVisible();
    await expectNoHorizontalScroll(page);
  });

  test('active logout from header and from /tai-khoan lands on /dang-nhap with empty search', async ({
    browser,
  }) => {
    const desktopCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const desktopPage = await desktopCtx.newPage();
    await loginAs(desktopPage, 'dieuphoi.mb');
    await desktopPage.goto('/ticket?status=SOLVED');
    await desktopPage.getByRole('button', { name: 'Đăng xuất' }).click();
    await expect(desktopPage).toHaveURL(
      (url) => url.pathname === '/dang-nhap' && url.search === '',
    );
    await desktopCtx.close();

    const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const mobilePage = await mobileCtx.newPage();
    await loginAs(mobilePage, 'ktv.mb1');
    await mobilePage.goto('/tai-khoan');
    await mobilePage.getByRole('main').getByRole('button', { name: 'Đăng xuất' }).click();
    await expect(mobilePage).toHaveURL((url) => url.pathname === '/dang-nhap' && url.search === '');
    await mobileCtx.close();
  });

  test('meets 48x48px mobile touch targets and PasswordInput keyboard/i18n a11y at 390x844', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/dang-nhap');
    await expect(page.locator('[data-demo-account="ktv.mb1"]')).toBeVisible();

    await expectTouchTarget(page.getByLabel('Tên đăng nhập'));
    await expectTouchTarget(page.getByLabel('Mật khẩu', { exact: true }));

    const toggleBtn = page.getByRole('button', { name: 'Hiện hoặc ẩn mật khẩu' });
    await expect(toggleBtn).toHaveAttribute('tabindex', '0');
    await expectTouchTarget(toggleBtn);
    await expectTouchTarget(page.getByRole('button', { name: 'Đăng nhập' }));
    await expectTouchTarget(page.locator('[data-demo-account="ktv.mb1"]'));

    // KtvLayout at 390x844
    await page.locator('[data-demo-account="ktv.mb1"]').click();
    await expect(page.locator('[data-testid="role-switcher-trigger"]')).toBeVisible();
    await expectTouchTarget(page.locator('[data-testid="role-switcher-trigger"]'));
    await expectTouchTarget(page.getByRole('button', { name: 'Đăng xuất' }));
    await expectTouchTarget(page.locator('[data-testid="ktv-bottom-nav"] a').first());
    await expectTouchTarget(page.locator('[data-testid="ktv-bottom-nav"] a').nth(1));

    // AppLayout at 390x844 (drawer + nav menu items)
    await switchRole(page, 'dieuphoi.mb');
    await expect(page.locator('[data-testid="role-switcher-trigger"]')).toBeVisible();
    const burger = page.getByRole('button', { name: 'Mở hoặc đóng thanh điều hướng' });
    await expectTouchTarget(burger);
    await expectTouchTarget(page.locator('[data-testid="role-switcher-trigger"]'));
    await expectTouchTarget(page.getByRole('button', { name: 'Đăng xuất' }));

    await burger.click();
    const navLink = page.getByRole('link', { name: 'Trang chủ' });
    await expectTouchTarget(navLink);
  });

  test('logout network error alert has 48x48px retry and localized close buttons at 390x844', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await loginAs(page, 'ktv.mb1');

    // Simulate network failure on POST /api/v1/auth/logout via page.evaluate overriding fetch
    await page.evaluate(() => {
      const origFetch = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.includes('/api/v1/auth/logout')) {
          return Promise.reject(new TypeError('Simulated network error'));
        }
        return origFetch(input, init);
      };
    });

    await page.getByRole('button', { name: 'Đăng xuất' }).click();

    const alert = page.getByRole('alert');
    await expect(alert).toBeVisible();
    await expectTouchTarget(alert.getByRole('button', { name: 'Thử lại' }));
    await expectTouchTarget(alert.getByRole('button', { name: 'Đóng' }));
  });

  test('has no horizontal scroll at 360x740, 390x844, 1280x800, and 1440x900 after demo controls load', async ({
    browser,
  }) => {
    for (const vp of [
      { width: 360, height: 740, user: 'ktv.mb1' },
      { width: 390, height: 844, user: 'ktv.mb1' },
      { width: 1280, height: 800, user: 'dieuphoi.mb' },
      { width: 1440, height: 900, user: 'dieuphoi.mb' },
    ]) {
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
      const page = await ctx.newPage();
      await page.goto('/dang-nhap');
      await expect(page.locator('[data-demo-account="dieuphoi.mb"]')).toBeVisible();
      await expectNoHorizontalScroll(page);

      await loginAs(page, vp.user);
      await expect(page.locator('[data-testid="role-switcher-trigger"]')).toBeVisible();
      await expectNoHorizontalScroll(page);
      await ctx.close();
    }
  });
});
