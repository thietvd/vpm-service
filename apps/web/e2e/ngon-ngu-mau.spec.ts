import { expect, test, type Page } from '@playwright/test';
import {
  DEMO_TICKET_IDS,
  expectInViewport,
  expectNoHorizontalScroll,
  expectTouchTarget,
} from './helpers';

async function expectNoOverflowAnywhere(page: Page): Promise<void> {
  await expectNoHorizontalScroll(page);
  const overflow = await page.evaluate(() => {
    const containers = Array.from(
      document.querySelectorAll<HTMLElement>(
        '[role="dialog"], .mantine-Modal-content, .mantine-Card-root, .mantine-Paper-root',
      ),
    );
    for (const el of containers) {
      // ticket-history-desktop wraps Table.ScrollContainer minWidth={920} (pre-existing horizontal scroll container)
      if (el.querySelector('[data-testid="ticket-history-desktop"]')) {
        continue;
      }
      if (el.scrollWidth > el.clientWidth + 1) {
        return {
          tag: el.tagName,
          className: el.className,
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
  test('switches vi -> en on login, persists across reload, checks KTV history & photo picker, logout, and back to vi', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/dang-nhap');

    // Default Vietnamese UI
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Đăng nhập hệ thống');
    await expect(page).toHaveTitle(/Đăng nhập/);
    await expect(page.getByRole('radiogroup', { name: 'Ngôn ngữ' })).toBeVisible();
    await expectNoOverflowAnywhere(page);

    // Trigger invalid credentials error in Vietnamese
    await page.getByLabel('Tên đăng nhập', { exact: true }).fill('wrong.user');
    await page.getByLabel('Mật khẩu', { exact: true }).fill('wrong-pass');
    await page.getByRole('button', { name: 'Đăng nhập' }).click();

    const alert = page.getByRole('alert');
    await expect(alert).toBeVisible();
    await expect(alert).toHaveText('Sai tên đăng nhập hoặc mật khẩu.');

    // Switch to English while error is visible -> error, labels, aria-label, and title update immediately
    const picker = page.getByTestId('language-picker');
    await expect(picker).toBeVisible();
    await picker.getByText('English', { exact: true }).click();

    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in');
    await expect(page).toHaveTitle(/Sign in/);
    await expect(page.getByRole('radiogroup', { name: 'Language' })).toBeVisible();
    await expect(alert).toHaveText('Invalid username or password.');
    await expect(page.getByText('Demo accounts')).toBeVisible();
    await expectNoOverflowAnywhere(page);

    // Reload while in EN -> restores 'en' from sessionStorage['vpm.locale']
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in');
    await expect(page).toHaveTitle(/Sign in/);

    // Log in as KTV (ktv.mb2) via demo account button
    const ktvBtn = page.locator('[data-demo-account="ktv.mb2"]');
    await expect(ktvBtn).toBeVisible();
    await ktvBtn.click();

    await expect(page).toHaveURL(/\/viec-cua-toi$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('My tickets');
    await expect(page).toHaveTitle(/My tickets/);

    // Open rejected ticket (editable so PhotoPicker is visible, and has TicketHistory with tower)
    await page.goto(`/viec-cua-toi/${DEMO_TICKET_IDS.REJECTED_1}`);
    await expect(page).toHaveURL(new RegExp(`/viec-cua-toi/${DEMO_TICKET_IDS.REJECTED_1}$`));
    await expect(page).toHaveTitle(/Handle ticket/);
    await expect(page.getByText('Equipment fault history')).toBeVisible();

    const historyDesktop = page.getByTestId('ticket-history-desktop');
    await expect(historyDesktop).toBeVisible();
    await expect(historyDesktop).toContainText('Left (LEFT)');
    await expect(historyDesktop).not.toContainText('Trái (LEFT)');
    await expectNoOverflowAnywhere(page);

    // Open photo picker modal and verify all 4 English sample labels & alt texts
    const takePhotoBtn = page.getByRole('button', { name: 'Take photo' });
    await expect(takePhotoBtn).toBeVisible();
    await takePhotoBtn.click();

    await expect(page.getByText('Choose a sample illustration')).toBeVisible();
    const expectedEnPhotos = [
      {
        label: 'Sample photo 1 – Card reader',
        alt: 'Illustration of inspecting the card reader module',
      },
      {
        label: 'Sample photo 2 – Cash cassette',
        alt: 'Illustration of inspecting the cash cassette and rollers',
      },
      {
        label: 'Sample photo 3 – Diagnostics screen',
        alt: 'Illustration of the equipment status diagnostics screen',
      },
      {
        label: 'Sample photo 4 – Power and network',
        alt: 'Illustration of checking power and network connections',
      },
    ];
    for (const photo of expectedEnPhotos) {
      await expect(page.getByRole('button', { name: photo.label })).toBeVisible();
      await expect(page.getByAltText(photo.alt)).toBeVisible();
    }
    await expectNoOverflowAnywhere(page);

    // Close modal
    await page.getByRole('button', { name: 'Close' }).click();
    await expect(page.getByText('Choose a sample illustration')).toBeHidden();

    // Logout back to /dang-nhap (language stays English in sessionStorage)
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/dang-nhap/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in');
    await expect(page).toHaveTitle(/Sign in/);

    // Switch back to Vietnamese and verify labels, title, and aria-label
    await page.getByTestId('language-picker').getByText('Tiếng Việt', { exact: true }).click();

    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Đăng nhập hệ thống');
    await expect(page).toHaveTitle(/Đăng nhập/);
    await expect(page.getByRole('radiogroup', { name: 'Ngôn ngữ' })).toBeVisible();
    await expect(page.getByText('Tài khoản dùng thử bản mẫu')).toBeVisible();

    // Verify history and photo picker back in Vietnamese
    await page.locator('[data-demo-account="ktv.mb2"]').click();
    await expect(page).toHaveURL(/\/viec-cua-toi$/);
    await expect(page).toHaveTitle(/Việc của tôi/);

    await page.goto(`/viec-cua-toi/${DEMO_TICKET_IDS.REJECTED_1}`);
    await expect(page).toHaveTitle(/Xử lý ticket/);
    await expect(page.getByTestId('ticket-history-desktop')).toContainText('Trái (LEFT)');
    await page.getByRole('button', { name: 'Chụp ảnh' }).click();
    await expect(page.getByText('Chọn ảnh mẫu minh họa')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Ảnh mẫu 1 – Đầu đọc thẻ' })).toBeVisible();
    await expect(page.getByAltText('Ảnh minh họa kiểm tra mô-đun đầu đọc thẻ')).toBeVisible();
    await page.getByRole('button', { name: 'Đóng' }).click();

    // Invalid sessionStorage locale value falls back to 'vi' on reload
    await page.getByRole('button', { name: 'Đăng xuất' }).click();
    await expect(page).toHaveURL(/\/dang-nhap/);
    await page.evaluate(() => {
      window.sessionStorage.setItem('vpm.locale', 'fr');
    });
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Đăng nhập hệ thống');
    await expect(page).toHaveTitle(/Đăng nhập/);
  });

  test('checks responsive layout, touch targets, inputs >= 16px, and unobstructed end controls across 1280x800, 390x844, and 360x740', async ({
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

      // Measure EACH language option individually (>= 48x48px)
      const picker = page.getByTestId('language-picker');
      await expect(picker).toBeVisible();
      const viOptionLabel = picker.locator('label', { hasText: 'Tiếng Việt' });
      const enOptionLabel = picker.locator('label', { hasText: 'English' });
      await expectTouchTarget(viOptionLabel, 48);
      await expectTouchTarget(enOptionLabel, 48);

      // Submit button touch target and visibility
      const submitBtn = page.getByRole('button', { name: /Đăng nhập|Sign in/ });
      await submitBtn.scrollIntoViewIfNeeded();
      await expectTouchTarget(submitBtn, 48);
      await expectInViewport(page, submitBtn);

      // Mobile input font-size >= 16px for both username and password
      if (vp.width <= 390) {
        const userFontSize = await page
          .getByLabel(/^(Tên đăng nhập|Username)$/)
          .evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
        expect(userFontSize).toBeGreaterThanOrEqual(16);

        const passFontSize = await page
          .getByLabel(/^(Mật khẩu|Password)$/)
          .evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
        expect(passFontSize).toBeGreaterThanOrEqual(16);
      }

      // Check KTV detail history, end card unobstructed, and photo picker modal at this viewport
      await page.locator('[data-demo-account="ktv.mb2"]').click();
      await expect(page).toHaveURL(/\/viec-cua-toi$/);
      await page.goto(`/viec-cua-toi/${DEMO_TICKET_IDS.REJECTED_1}`);
      await expect(page.getByText(/Lịch sử cùng thiết bị|Equipment fault history/)).toBeVisible();
      await expectNoOverflowAnywhere(page);

      const detailEnd = page.getByTestId('ktv-detail-end');
      await detailEnd.scrollIntoViewIfNeeded();
      await expect(detailEnd).toBeVisible();

      const takePhotoBtn = page.getByRole('button', { name: /Chụp ảnh|Take photo/ });
      await takePhotoBtn.scrollIntoViewIfNeeded();
      if (vp.width <= 390) {
        await expectTouchTarget(takePhotoBtn, 48);
      }
      await takePhotoBtn.click();
      await expect(
        page.getByText(/Chọn ảnh mẫu minh họa|Choose a sample illustration/),
      ).toBeVisible();
      await expectNoOverflowAnywhere(page);

      const closeBtn = page.getByRole('button', { name: /Đóng|Close/ });
      if (vp.width <= 390) {
        await expectTouchTarget(closeBtn, 48);
      }
      await closeBtn.click();

      // Log out for next viewport iteration
      await page.getByRole('button', { name: /Đăng xuất|Sign out/ }).click();
      await expect(page).toHaveURL(/\/dang-nhap/);
    }
  });
});
