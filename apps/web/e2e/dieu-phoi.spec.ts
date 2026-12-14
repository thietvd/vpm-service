import { expect, test } from '@playwright/test';
import { expectInViewport, expectNoHorizontalScroll, loginAs, resetDemo } from './helpers';

const FIXED_TIME = '2026-12-14T15:00:00+07:00';

test.describe('Coordinator screens (HOME-01, EM-01, TK-01..04)', () => {
  test('HOME-01 displays 5 widgets and drills down to matching totals on /ticket and /hop-thu', async ({
    page,
  }) => {
    await page.clock.setFixedTime(new Date(FIXED_TIME));
    await page.setViewportSize({ width: 1280, height: 800 });

    await loginAs(page, 'dieuphoi.mb');
    await resetDemo(page);

    await expect(page.locator('[data-testid="widget-today"]')).toBeVisible();
    await expect(page.locator('[data-testid="widget-todo"]')).toBeVisible();
    await expect(page.locator('[data-testid="widget-by-station-status"]')).toBeVisible();
    await expect(page.locator('[data-testid="widget-email-queue"]')).toBeVisible();
    await expect(page.locator('[data-testid="widget-top-faulty-equipment"]')).toBeVisible();
    await expectNoHorizontalScroll(page);

    // Click "Quá hạn" tile -> /ticket?overtime=true; total matches; every row has overtime badge
    const overdueTile = page.locator('[data-widget-item="todo-OVERDUE"]');
    await expect(overdueTile).toBeVisible();
    const overdueCount = Number(
      await overdueTile.locator('[data-testid="widget-count"]').innerText(),
    );
    expect(overdueCount).toBeGreaterThanOrEqual(3);

    await overdueTile.click();
    await expect(page).toHaveURL((url) => {
      return url.pathname === '/ticket' && url.searchParams.get('overtime') === 'true';
    });
    await expect(page.locator('[data-testid="ticket-list-total"]')).toContainText(
      String(overdueCount),
    );
    const rows = page.locator('[data-testid="ticket-row"]');
    const rowCount = await rows.count();
    expect(rowCount).toBeGreaterThan(0);
    for (let i = 0; i < rowCount; i += 1) {
      await expect(rows.nth(i)).toContainText('Quá hạn');
    }

    // Back to HOME-01 -> click "Đang mở chưa quá hạn" -> overtime=false, 8 open statuses, bounds
    await page.goto('/');
    const openOnTimeTile = page.locator('[data-widget-item="today-OPEN_ON_TIME"]');
    await expect(openOnTimeTile).toBeVisible();
    const openOnTimeCount = Number(
      await openOnTimeTile.locator('[data-testid="widget-count"]').innerText(),
    );
    expect(openOnTimeCount).toBeGreaterThanOrEqual(2);

    await openOnTimeTile.click();
    await expect(page).toHaveURL((url) => {
      return (
        url.pathname === '/ticket' &&
        url.searchParams.get('overtime') === 'false' &&
        url.searchParams.getAll('status').length === 8 &&
        url.searchParams.has('call_in_from') &&
        url.searchParams.has('call_in_to')
      );
    });
    await expect(page.locator('[data-testid="ticket-list-total"]')).toContainText(
      String(openOnTimeCount),
    );

    // Back to HOME-01 -> click top faulty equipment -> equipment_id, ticket_type=1, bounds
    await page.goto('/');
    const topEqFirst = page.locator('[data-testid="widget-top-faulty-item"]').first();
    await expect(topEqFirst).toBeVisible();
    const topEqCount = Number(await topEqFirst.locator('[data-testid="widget-count"]').innerText());
    expect(topEqCount).toBeGreaterThan(0);

    await topEqFirst.click();
    await expect(page).toHaveURL((url) => {
      return (
        url.pathname === '/ticket' &&
        url.searchParams.has('equipment_id') &&
        url.searchParams.get('ticket_type') === '1' &&
        url.searchParams.has('call_in_from') &&
        url.searchParams.has('call_in_to')
      );
    });
    await expect(page.locator('[data-testid="ticket-list-total"]')).toContainText(
      String(topEqCount),
    );

    // Back to HOME-01 -> click email queue tile -> /hop-thu?state=... matching total
    await page.goto('/');
    const manualQueueTile = page.locator('[data-widget-item="email_queue-HANG_DOI_TAY"]');
    await expect(manualQueueTile).toBeVisible();
    const manualQueueCount = Number(
      await manualQueueTile.locator('[data-testid="widget-count"]').innerText(),
    );
    expect(manualQueueCount).toBeGreaterThan(0);

    await manualQueueTile.click();
    await expect(page).toHaveURL((url) => {
      return url.pathname === '/hop-thu' && url.searchParams.get('state') === 'HANG_DOI_TAY';
    });
    await expect(page.locator('[data-testid="email-list-total"]')).toContainText(
      String(manualQueueCount),
    );
  });

  test('EM-01 simulate email -> TK-03 detail -> TK-04 assign ktv.mb1 -> NextStepNotice switches to /viec-cua-toi/:id', async ({
    page,
  }) => {
    await page.clock.setFixedTime(new Date(FIXED_TIME));
    await page.setViewportSize({ width: 1280, height: 800 });

    await loginAs(page, 'dieuphoi.mb');
    await resetDemo(page);

    await page.goto('/hop-thu');
    await expectNoHorizontalScroll(page);

    await page.getByRole('button', { name: 'Mô phỏng thư mới đến' }).click();
    const notice = page.locator('[data-testid="next-step-notice"]');
    await expect(notice).toBeVisible();
    const newTicketLink = notice.getByRole('link').first();
    await expect(newTicketLink).toBeVisible();
    await newTicketLink.click();

    await expect(page).toHaveURL((url) => /^\/ticket\/\d+$/.test(url.pathname));
    const createdTicketId = page.url().split('/').pop();
    await expect(page.locator('[data-testid="ticket-detail-header"]')).toContainText('Mới tạo');

    // Open TK-04 assign dialog
    await page.getByRole('button', { name: 'Giao việc' }).click();
    const assignDialog = page.getByRole('dialog');
    await expect(assignDialog).toBeVisible();

    // Unselected validation
    await assignDialog.getByRole('button', { name: 'Xác nhận giao việc' }).click();
    await expect(assignDialog).toContainText('Chưa chọn kỹ sư');

    await assignDialog.locator('[data-engineer-username="ktv.mb1"]').click();
    await assignDialog.getByRole('button', { name: 'Xác nhận giao việc' }).click();

    await expect(assignDialog).toBeHidden();
    await expect(page.locator('[data-testid="ticket-detail-header"]')).toContainText('Đã giao');
    await expect(page.locator('.mantine-Timeline-item')).toHaveCount(2);

    // Switch via NextStepNotice -> /viec-cua-toi/<id> as ktv.mb1
    await expect(notice).toBeVisible();
    await notice.getByRole('button', { name: /Chuyển sang KTV Miền Bắc 1/ }).click();
    await expect(page).toHaveURL((url) => url.pathname === `/viec-cua-toi/${createdTicketId}`);
    await expect(page.locator('[data-testid="header-user-name"]')).toContainText('KTV Miền Bắc 1');

    // Switch back to dieuphoi.mb
    await page.locator('[data-testid="role-switcher-trigger"]').click();
    await page.locator('[data-demo-switch="dieuphoi.mb"]').click();
    await expect(page).toHaveURL((url) => url.pathname === '/');
    await expect(page.locator('[data-testid="header-user-name"]')).toContainText(
      'Điều phối viên Miền Bắc',
    );
  });

  test('TK-02 validates required contact and tower for VTM CM, then creates ticket and opens detail', async ({
    page,
  }) => {
    await page.clock.setFixedTime(new Date(FIXED_TIME));
    await page.setViewportSize({ width: 1280, height: 800 });

    await loginAs(page, 'dieuphoi.mb');
    await resetDemo(page);

    await page.goto('/ticket/moi');
    await expectNoHorizontalScroll(page);

    const eqInput = page.getByRole('combobox', { name: 'Thiết bị' });
    await eqInput.click();
    await eqInput.fill('VTM-001');
    await page.getByRole('option', { name: /VTM-001/ }).click();

    await page
      .getByRole('textbox', { name: 'Mô tả lỗi' })
      .fill('Màn hình giao dịch không phản hồi');
    await page.getByRole('button', { name: 'Lưu ticket' }).click();

    await expect(page.locator('[data-field-error="contact_name"]')).toBeVisible();
    await expect(page.locator('[data-field-error="tower"]')).toBeVisible();

    await page.getByRole('textbox', { name: 'Người liên hệ' }).fill('Cán bộ giao dịch mẫu');
    const towerInput = page.getByRole('combobox', { name: 'Tower' });
    await towerInput.click();
    await page.getByRole('option', { name: /Trái/ }).click();

    await page.getByRole('button', { name: 'Lưu ticket' }).click();
    await expect(page).toHaveURL((url) => /^\/ticket\/\d+$/.test(url.pathname));
    await expect(page.locator('[data-testid="ticket-detail-header"]')).toContainText('Mới tạo');
  });

  test('TK-01 preserves filter/page/scroll on Back, shows empty filter state, and has no horizontal scroll at 1280x800 and 1440x900', async ({
    page,
  }) => {
    await page.clock.setFixedTime(new Date(FIXED_TIME));
    await page.setViewportSize({ width: 1280, height: 800 });

    await loginAs(page, 'dieuphoi.mb');
    await resetDemo(page);

    await page.goto('/ticket?status=SOLVED&page_size=5');
    await expect(page.locator('[data-testid="ticket-row"]').first()).toBeVisible();
    await page.getByRole('button', { name: '2', exact: true }).click();
    await expect(page).toHaveURL((url) => {
      return (
        url.pathname === '/ticket' &&
        url.searchParams.getAll('status').includes('SOLVED') &&
        url.searchParams.get('page_size') === '5' &&
        url.searchParams.get('page') === '2'
      );
    });

    const page2Row = page.locator('[data-testid="ticket-row"]').first();
    await expect(page2Row).toBeVisible();
    await page2Row.getByRole('link').first().click();
    await expect(page).toHaveURL((url) => /^\/ticket\/\d+$/.test(url.pathname));

    await page.goBack();
    await expect(page).toHaveURL((url) => {
      return (
        url.pathname === '/ticket' &&
        url.searchParams.getAll('status').includes('SOLVED') &&
        url.searchParams.get('page_size') === '5' &&
        url.searchParams.get('page') === '2'
      );
    });

    // Scroll preservation on long list
    await page.goto('/ticket?page_size=50');
    const lastRow = page.locator('[data-testid="ticket-row"]').last();
    await expect(lastRow).toBeVisible();
    await lastRow.scrollIntoViewIfNeeded();
    const lastRowTicketNo = (await lastRow.getByRole('link').first().innerText()).trim();
    await lastRow.getByRole('link').first().click();
    await expect(page).toHaveURL((url) => /^\/ticket\/\d+$/.test(url.pathname));

    await page.goBack();
    const reopenedRow = page.locator('[data-testid="ticket-row"]', { hasText: lastRowTicketNo });
    await expectInViewport(page, reopenedRow);

    // Empty filter state with "Xóa bộ lọc"
    await page.goto('/ticket?q=KHONG-TON-TAI-99999');
    const clearBtn = page.getByRole('button', { name: 'Xóa bộ lọc' });
    await expect(clearBtn).toBeVisible();
    await clearBtn.click();
    await expect(page).toHaveURL((url) => url.pathname === '/ticket' && !url.searchParams.has('q'));
    await expect(page.locator('[data-testid="ticket-row"]').first()).toBeVisible();

    // No horizontal scroll at 1280x800 and 1440x900
    for (const vp of [
      { width: 1280, height: 800 },
      { width: 1440, height: 900 },
    ]) {
      await page.setViewportSize(vp);
      for (const path of ['/', '/hop-thu', '/ticket', '/ticket/moi', '/ticket/1']) {
        await page.goto(path);
        await expect(page.locator('[data-testid="app-header"]')).toBeVisible();
        await expectNoHorizontalScroll(page);
      }
    }
  });
});
