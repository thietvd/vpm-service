import { expect, test, type Locator, type Page } from '@playwright/test';
import photoEn from '../src/mock/ui/photo.en.json' with { type: 'json' };
import photoVi from '../src/mock/ui/photo.vi.json' with { type: 'json' };
import {
  DEMO_TICKET_IDS,
  expectInViewport,
  expectNoHorizontalScroll,
  expectTouchTarget,
} from './helpers';
import { fillSecret } from './real/fixture';

const PHOTO_SAMPLE_KEYS = ['anh-1', 'anh-2', 'anh-3', 'anh-4'] as const;

async function expectNoOverflowAnywhere(page: Page): Promise<void> {
  await expectNoHorizontalScroll(page);
  const overflow = await page.evaluate(() => {
    const containers = Array.from(
      document.querySelectorAll<HTMLElement>(
        '[role="dialog"], .mantine-Modal-content, .mantine-Card-root, .mantine-Paper-root',
      ),
    );
    for (const el of containers) {
      // Only exempt the pre-existing Table.ScrollContainer (minWidth={920}) itself, never its parent card
      if (el.matches('[data-testid="ticket-history-desktop"]')) {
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

async function expectUnobstructed(page: Page, locator: Locator): Promise<void> {
  await locator.scrollIntoViewIfNeeded();
  await expectInViewport(page, locator);
}

async function expectPhotoPickerSamples(page: Page, photoCopy: typeof photoVi): Promise<void> {
  await expect(page.getByText(photoCopy.title)).toBeVisible();
  await expect(page.getByText(photoCopy.subtitle)).toBeVisible();
  const buttons = page.locator('[data-demo-photo]');
  await expect(buttons).toHaveCount(PHOTO_SAMPLE_KEYS.length);
  for (const [index, key] of PHOTO_SAMPLE_KEYS.entries()) {
    const meta = photoCopy.samples[key];
    const btn = buttons.nth(index);
    await expect(btn).toBeVisible();
    await expect(btn).toHaveAttribute('data-demo-photo', key);
    await expect(btn).toHaveAttribute('aria-label', meta.label);
    const label = btn.locator('.mantine-Text-root');
    await expect(label).toBeVisible();
    await expect(label).toHaveText(meta.label);
    const img = btn.locator('img');
    await expect(img).toBeVisible();
    await expect(img).toHaveAttribute('src', `/mau/${key}.webp`);
    await expect(img).toHaveAttribute('alt', meta.alt);
  }
}

test.describe('Demo bilingual switching (vi <-> en)', () => {
  test('switches vi -> en on login, persists across reload, checks KTV history (LEFT/RIGHT) & photo picker pairs, logout, and back to vi', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/dang-nhap');

    // Default Vietnamese UI
    await expect(page.locator('html')).toHaveAttribute('lang', 'vi');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Đăng nhập hệ thống');
    await expect(page).toHaveTitle(/Đăng nhập/);
    await expect(page.getByRole('radiogroup', { name: 'Ngôn ngữ' })).toBeVisible();
    await expectNoOverflowAnywhere(page);

    // Trigger invalid credentials error in Vietnamese
    await page.getByLabel('Tên đăng nhập', { exact: true }).fill('wrong.user');
    await fillSecret(page.getByLabel('Mật khẩu', { exact: true }), 'wrong-pass', 'password');
    await page.getByRole('button', { name: 'Đăng nhập' }).click();

    const alert = page.getByRole('alert');
    await expect(alert).toBeVisible();
    await expect(alert).toHaveText(
      'Tên đăng nhập hoặc mật khẩu không đúng, hoặc tài khoản đang tạm khóa do nhập sai nhiều lần. Vui lòng thử lại sau ít phút hoặc liên hệ quản trị viên.',
    );

    // Switch to English while error is visible -> error, labels, aria-label, lang, and title update immediately
    const picker = page.getByTestId('language-picker');
    await expect(picker).toBeVisible();
    await picker.getByText('English', { exact: true }).click();

    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in');
    await expect(page).toHaveTitle(/Sign in/);
    await expect(page.getByRole('radiogroup', { name: 'Language' })).toBeVisible();
    await expect(alert).toHaveText(
      'Incorrect username or password, or the account is temporarily locked after too many failed attempts. Please try again in a few minutes or contact your administrator.',
    );
    await expect(page.getByText('Demo accounts')).toBeVisible();
    await expectNoOverflowAnywhere(page);

    // Reload while in EN -> restores 'en' from sessionStorage['vpm.locale']
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in');
    await expect(page).toHaveTitle(/Sign in/);

    // Log in as KTV (ktv.mb2) via demo account button
    const ktvBtn = page.locator('[data-demo-account="ktv.mb2"]');
    await expect(ktvBtn).toBeVisible();
    await ktvBtn.click();

    await expect(page).toHaveURL(/\/viec-cua-toi$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('My tickets');
    await expect(page).toHaveTitle(/My tickets/);

    // Open rejected ticket (editable so PhotoPicker is visible, and TicketHistory has both LEFT and RIGHT)
    await page.goto(`/viec-cua-toi/${DEMO_TICKET_IDS.REJECTED_1}`);
    await expect(page).toHaveURL(new RegExp(`/viec-cua-toi/${DEMO_TICKET_IDS.REJECTED_1}$`));
    await expect(page).toHaveTitle(/Handle ticket/);
    await expect(page.getByText('Equipment fault history')).toBeVisible();

    const historyDesktop = page.getByTestId('ticket-history-desktop');
    await expect(historyDesktop).toBeVisible();
    await expect(historyDesktop).toContainText('Left (LEFT)');
    await expect(historyDesktop).toContainText('Right (RIGHT)');
    await expect(historyDesktop).not.toContainText('Trái (LEFT)');
    await expect(historyDesktop).not.toContainText('Phải (RIGHT)');
    await expectNoOverflowAnywhere(page);

    // Open photo picker modal and verify all 4 English sample pairs (label, aria-label, alt)
    const takePhotoBtn = page.getByRole('button', { name: 'Take photo' });
    await expect(takePhotoBtn).toBeVisible();
    await takePhotoBtn.click();

    await expectPhotoPickerSamples(page, photoEn);
    await expectNoOverflowAnywhere(page);

    // Close modal
    await page.getByRole('button', { name: 'Close' }).click();
    await expect(page.getByText(photoEn.title)).toBeHidden();

    // Logout back to /dang-nhap (language stays English in sessionStorage)
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/dang-nhap/);
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in');
    await expect(page).toHaveTitle(/Sign in/);

    // Switch back to Vietnamese and verify labels, title, lang, and aria-label
    await page.getByTestId('language-picker').getByText('Tiếng Việt', { exact: true }).click();

    await expect(page.locator('html')).toHaveAttribute('lang', 'vi');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Đăng nhập hệ thống');
    await expect(page).toHaveTitle(/Đăng nhập/);
    await expect(page.getByRole('radiogroup', { name: 'Ngôn ngữ' })).toBeVisible();
    await expect(page.getByText('Tài khoản dùng thử bản mẫu')).toBeVisible();

    // Verify history (both LEFT and RIGHT) and all 4 photo picker sample pairs back in Vietnamese
    await page.locator('[data-demo-account="ktv.mb2"]').click();
    await expect(page).toHaveURL(/\/viec-cua-toi$/);
    await expect(page).toHaveTitle(/Việc của tôi/);

    await page.goto(`/viec-cua-toi/${DEMO_TICKET_IDS.REJECTED_1}`);
    await expect(page).toHaveTitle(/Xử lý ticket/);
    await expect(historyDesktop).toContainText('Trái (LEFT)');
    await expect(historyDesktop).toContainText('Phải (RIGHT)');
    await expect(historyDesktop).not.toContainText('Left (LEFT)');
    await expect(historyDesktop).not.toContainText('Right (RIGHT)');

    await page.getByRole('button', { name: 'Chụp ảnh' }).click();
    await expectPhotoPickerSamples(page, photoVi);
    await page.getByRole('button', { name: 'Đóng' }).click();

    // Invalid sessionStorage locale value falls back to 'vi' on reload (verify both text and html[lang="vi"])
    await page.getByRole('button', { name: 'Đăng xuất' }).click();
    await expect(page).toHaveURL(/\/dang-nhap/);
    await page.evaluate(() => {
      window.sessionStorage.setItem('vpm.locale', 'fr');
    });
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', 'vi');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Đăng nhập hệ thống');
    await expect(page).toHaveTitle(/Đăng nhập/);
  });

  test('checks responsive layout, touch targets, inputs >= 16px, and unobstructed end items across 1280x800, 390x844, and 360x740', async ({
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

      // Both username and password inputs >= 16px across all viewports
      const userFontSize = await page
        .getByLabel(/^(Tên đăng nhập|Username)$/)
        .evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
      expect(userFontSize).toBeGreaterThanOrEqual(16);

      const passFontSize = await page
        .getByLabel(/^(Mật khẩu|Password)$/)
        .evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
      expect(passFontSize).toBeGreaterThanOrEqual(16);

      // Submit button touch target and unobstructed visibility
      const submitBtn = page.getByRole('button', { name: /Đăng nhập|Sign in/ });
      await expectTouchTarget(submitBtn, 48);
      await expectUnobstructed(page, submitBtn);

      // Check KTV detail history, unobstructed last history item, and photo picker modal at this viewport
      await page.locator('[data-demo-account="ktv.mb2"]').click();
      await expect(page).toHaveURL(/\/viec-cua-toi$/);
      await page.goto(`/viec-cua-toi/${DEMO_TICKET_IDS.REJECTED_1}`);
      await expect(page.getByText(/Lịch sử cùng thiết bị|Equipment fault history/)).toBeVisible();
      await expectNoOverflowAnywhere(page);

      // Last item of TicketHistory must not be covered by fixed bottom controls (elementFromPoint check)
      if (vp.width >= 768) {
        const lastRow = page.getByTestId('ticket-history-desktop').locator('tbody tr').last();
        await expect(lastRow).toBeVisible();
        const cells = await lastRow.locator('td').all();
        expect(cells.length).toBeGreaterThan(0);
        for (const cell of cells) {
          await expectUnobstructed(page, cell);
        }
      } else {
        const lastCard = page
          .getByTestId('ticket-history-mobile')
          .locator('.mantine-Card-root')
          .last();
        await expectUnobstructed(page, lastCard);
      }

      const takePhotoBtn = page.getByRole('button', { name: /Chụp ảnh|Take photo/ });
      await takePhotoBtn.scrollIntoViewIfNeeded();
      // 48×48 touch targets apply to phone widths only (ung-dung-web.md A3, touch.css < 48em).
      const isPhone = vp.width < 768;
      if (isPhone) {
        await expectTouchTarget(takePhotoBtn, 48);
      }
      await takePhotoBtn.click();
      await expect(page.getByText(photoVi.title)).toBeVisible();
      await expectNoOverflowAnywhere(page);

      // Last sample photo in picker must not be obstructed (elementFromPoint check)
      const lastPhoto = page.locator('[data-demo-photo]').last();
      await expectUnobstructed(page, lastPhoto);

      const closeBtn = page.getByRole('dialog').getByRole('button', { name: /Đóng|Close/ });
      if (isPhone) {
        await expectTouchTarget(closeBtn, 48);
      }
      await closeBtn.click();

      // Log out for next viewport iteration
      await page.getByRole('button', { name: /Đăng xuất|Sign out/ }).click();
      await expect(page).toHaveURL(/\/dang-nhap/);
    }
  });
});
