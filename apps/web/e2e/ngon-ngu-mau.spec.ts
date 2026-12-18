import { expect, test, type Page } from '@playwright/test';
import { DEMO_TICKET_IDS, expectNoHorizontalScroll, expectTouchTarget } from './helpers';

async function expectNoOverflowAnywhere(page: Page): Promise<void> {
  await expectNoHorizontalScroll(page);
  const overflow = await page.evaluate(() => {
    const dialogs = Array.from(
      document.querySelectorAll<HTMLElement>('[role="dialog"], .mantine-Modal-content'),
    );
    for (const el of dialogs) {
      if (el.scrollWidth > el.clientWidth + 1) {
        return {
          tag: el.tagName,
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
        };
      }
    }
    return null;
  });
  expect(overflow).toBeNull();
}

test.describe('Demo bilingual switching (vi <-> en)', () => {
  test('switches vi -> en on login, verifies live error translation, KTV history & photo picker, logout, and back to vi', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/dang-nhap');

    // Default Vietnamese UI
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Đăng nhập hệ thống');
    await expect(page).toHaveTitle(/Đăng nhập/);
    await expectNoOverflowAnywhere(page);

    // Trigger invalid credentials error in Vietnamese
    await page.getByLabel('Tên đăng nhập', { exact: true }).fill('wrong.user');
    await page.getByLabel('Mật khẩu', { exact: true }).fill('wrong-pass');
    await page.getByRole('button', { name: 'Đăng nhập' }).click();

    const alert = page.getByRole('alert');
    await expect(alert).toBeVisible();
    await expect(alert).toHaveText('Sai tên đăng nhập hoặc mật khẩu.');

    // Switch to English while error is visible -> error & labels update immediately
    const picker = page.getByTestId('language-picker');
    await expect(picker).toBeVisible();
    await picker.getByText('English', { exact: true }).click();

    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in');
    await expect(page).toHaveTitle(/Sign in/);
    await expect(alert).toHaveText('Invalid username or password.');
    await expect(page.getByText('Demo accounts')).toBeVisible();
    await expectNoOverflowAnywhere(page);

    // Log in as KTV (ktv.mb2) via demo account button
    const ktvBtn = page.locator('[data-demo-account="ktv.mb2"]');
    await expect(ktvBtn).toBeVisible();
    await ktvBtn.click();

    await expect(page).toHaveURL(/\/viec-cua-toi$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('My tickets');
    await expect(page).toHaveTitle(/My tickets/);

    // Open rejected ticket (editable so PhotoPicker is visible, and has TicketHistory)
    await page.goto(`/viec-cua-toi/${DEMO_TICKET_IDS.REJECTED_1}`);
    await expect(page).toHaveURL(new RegExp(`/viec-cua-toi/${DEMO_TICKET_IDS.REJECTED_1}$`));
    await expect(page.getByText('Equipment fault history')).toBeVisible();
    await expectNoOverflowAnywhere(page);

    // Open photo picker modal and verify English labels & alt text
    const takePhotoBtn = page.getByRole('button', { name: 'Take photo' });
    await expect(takePhotoBtn).toBeVisible();
    await takePhotoBtn.click();

    await expect(page.getByText('Choose a sample illustration')).toBeVisible();
    await expect(page.getByRole('button', { name: /Sample photo 1/ })).toBeVisible();
    await expectNoOverflowAnywhere(page);

    // Close modal
    await page.getByRole('button', { name: 'Close' }).click();
    await expect(page.getByText('Choose a sample illustration')).toBeHidden();

    // Logout back to /dang-nhap (language stays English in sessionStorage)
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/dang-nhap/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in');

    // Switch back to Vietnamese and verify labels
    await page.getByTestId('language-picker').getByText('Tiếng Việt', { exact: true }).click();

    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Đăng nhập hệ thống');
    await expect(page).toHaveTitle(/Đăng nhập/);
    await expect(page.getByText('Tài khoản dùng thử bản mẫu')).toBeVisible();
  });

  test('checks responsive layout and touch targets across 1280x800, 390x844, and 360x740', async ({
    page,
  }) => {
    for (const vp of [
      { width: 1280, height: 800 },
      { width: 390, height: 844 },
      { width: 360, height: 740 },
    ]) {
      await page.setViewportSize(vp);
      await page.goto('/dang-nhap');
      await expectNoOverflowAnywhere(page);

      const picker = page.getByTestId('language-picker');
      await expect(picker).toBeVisible();
      await expectTouchTarget(picker, 48);

      // Mobile input font-size >= 16px
      if (vp.width <= 390) {
        const fontSize = await page
          .getByLabel(/Tên đăng nhập|Username/)
          .evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
        expect(fontSize).toBeGreaterThanOrEqual(16);
      }
    }
  });
});
