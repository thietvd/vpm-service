import { expect, test } from '@playwright/test';
import { expectNoHorizontalScroll, loginAs, resetDemo, switchRole } from './helpers';

const FIXED_TIME = '2026-12-14T15:00:00+07:00';

test.describe('Sample pages (CU-01, EQ-01, RP-01, AD-01, SLA-01)', () => {
  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(new Date(FIXED_TIME));
  });

  test('admin sees all 5 sample pages with correct titles, counts, and no horizontal scroll; COORD sees scoped data and restricted nav', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await loginAs(page, 'admin');
    await resetDemo(page);

    // CU-01
    await page.goto('/khach-hang');
    await expect(page).toHaveTitle('Khách hàng – VPM Service');
    await expect(page.getByText('Bản mẫu – chỉ xem')).toBeVisible();
    await expect(page.locator('[data-testid="sample-customer-row"]')).toHaveCount(3);
    await expect(page.getByRole('columnheader', { name: 'Kiểu ký' })).toBeVisible();
    await expectNoHorizontalScroll(page);

    // EQ-01
    await page.goto('/thiet-bi');
    await expect(page).toHaveTitle('Thiết bị – VPM Service');
    await expect(page.getByText('Bản mẫu – chỉ xem')).toBeVisible();
    await expect(page.getByTestId('sample-equipment-total')).toContainText('60');
    await expectNoHorizontalScroll(page);

    // RP-01
    await page.goto('/bao-cao');
    await expect(page).toHaveTitle('Báo cáo – VPM Service');
    await expect(page.getByText('Bản mẫu – chỉ xem')).toBeVisible();
    await expect(page.locator('[data-testid="sample-report-row"]').first()).toBeVisible();
    await expectNoHorizontalScroll(page);

    // AD-01
    await page.goto('/nguoi-dung');
    await expect(page).toHaveTitle('Người dùng – VPM Service');
    await expect(page.getByText('Bản mẫu – chỉ xem')).toBeVisible();
    await expect(page.locator('[data-testid="sample-user-row"]').first()).toBeVisible();
    await expectNoHorizontalScroll(page);

    // SLA-01
    await page.goto('/sla');
    await expect(page).toHaveTitle('Mức SLA – VPM Service');
    await expect(page.getByText('Bản mẫu – chỉ xem')).toBeVisible();
    await expect(page.locator('[data-testid="sample-sla-row"]')).toHaveCount(4);
    await expectNoHorizontalScroll(page);

    // Switch to dieuphoi.mb (COORD)
    await switchRole(page, 'dieuphoi.mb');

    // Nav menu must NOT show AD-01 ("Người dùng") or SLA-01 ("Mức SLA")
    const nav = page.locator('nav');
    await expect(nav.getByRole('link', { name: 'Người dùng' })).toHaveCount(0);
    await expect(nav.getByRole('link', { name: 'Mức SLA' })).toHaveCount(0);

    // Direct navigation to /nguoi-dung and /sla must show NoAccessPage
    await page.goto('/nguoi-dung');
    await expect(page.getByRole('heading', { name: 'Không có quyền' })).toBeVisible();
    await page.goto('/sla');
    await expect(page.getByRole('heading', { name: 'Không có quyền' })).toBeVisible();

    // EQ-01: 20 equipment items for Miền Bắc and every visible row belongs to Miền Bắc
    await page.goto('/thiet-bi');
    await expect(page.getByTestId('sample-equipment-total')).toContainText('20');
    const eqRows = page.locator('[data-testid="sample-equipment-row"]');
    const eqRowCount = await eqRows.count();
    expect(eqRowCount).toBe(20);
    for (let i = 0; i < eqRowCount; i += 1) {
      await expect(eqRows.nth(i)).toContainText('Miền Bắc');
    }
    await expectNoHorizontalScroll(page);

    // CU-01: 3 rows, NO signature stage column for COORD (no customer.manage)
    await page.goto('/khach-hang');
    await expect(page.locator('[data-testid="sample-customer-row"]')).toHaveCount(3);
    await expect(page.getByRole('columnheader', { name: 'Kiểu ký' })).toHaveCount(0);
    await expectNoHorizontalScroll(page);
  });
});
