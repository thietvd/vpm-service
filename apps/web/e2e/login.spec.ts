import { expect, test } from '@playwright/test';
import { expectNoHorizontalScroll, loginAs, switchRole } from './helpers';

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
    await expectNoHorizontalScroll(page);

    await page.locator('[data-demo-account="dieuphoi.mb"]').click();
    await expect(page).toHaveURL((url) => url.pathname === '/');
    await expect(page.locator('[data-testid="header-user-name"]')).toContainText(
      'Điều phối viên Miền Bắc',
    );
    await expectNoHorizontalScroll(page);
  });

  test('lands ktv.mb1 on /viec-cua-toi and nganhang.a on /ky-xac-nhan', async ({ browser }) => {
    const ktvContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const ktvPage = await ktvContext.newPage();
    await loginAs(ktvPage, 'ktv.mb1');
    await expect(ktvPage).toHaveURL((url) => url.pathname === '/viec-cua-toi');
    await expectNoHorizontalScroll(ktvPage);
    await ktvContext.close();

    const bankContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const bankPage = await bankContext.newPage();
    await loginAs(bankPage, 'nganhang.a');
    await expect(bankPage).toHaveURL((url) => url.pathname === '/ky-xac-nhan');
    await expectNoHorizontalScroll(bankPage);
    await bankContext.close();
  });

  test('shows translated INVALID_CREDENTIALS error and stays on /dang-nhap when password is wrong', async ({
    page,
  }) => {
    await page.goto('/dang-nhap');
    await page.getByLabel('Tên đăng nhập').fill('admin');
    await page.getByLabel('Mật khẩu').fill('sai-mat-khau');
    await page.getByRole('button', { name: 'Đăng nhập' }).click();

    await expect(page).toHaveURL((url) => url.pathname === '/dang-nhap');
    await expect(page.getByRole('alert')).toContainText('Sai tên đăng nhập hoặc mật khẩu');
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

  test('has no horizontal scroll at 390x844 and 1280x800', async ({ browser }) => {
    const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const mobilePage = await mobileCtx.newPage();
    await mobilePage.goto('/dang-nhap');
    await expectNoHorizontalScroll(mobilePage);
    await loginAs(mobilePage, 'ktv.mb1');
    await expectNoHorizontalScroll(mobilePage);
    await mobileCtx.close();

    const desktopCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const desktopPage = await desktopCtx.newPage();
    await desktopPage.goto('/dang-nhap');
    await expectNoHorizontalScroll(desktopPage);
    await loginAs(desktopPage, 'dieuphoi.mb');
    await expectNoHorizontalScroll(desktopPage);
    await desktopCtx.close();
  });
});
