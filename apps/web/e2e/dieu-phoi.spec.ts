import { expect, test } from '@playwright/test';
import { expectInViewport, expectNoHorizontalScroll, loginAs, resetDemo } from './helpers';

const FIXED_TIME = '2026-12-14T15:00:00+07:00';
const EXPECTED_OPEN_STATUSES = [
  'ARRIVED',
  'ASSIGN',
  'NEW',
  'RECEIVING',
  'REJECTED',
  'SOLVED',
  'SOLVING',
  'STARTOFF',
];
const VN_DAY_FROM_RE = /^\d{4}-\d{2}-\d{2}T00:00:00\+07:00$/;
const VN_DAY_TO_RE = /^\d{4}-\d{2}-\d{2}T23:59:59\+07:00$/;

test.describe('Coordinator screens (HOME-01, EM-01, TK-01..04)', () => {
  test('HOME-01 displays 5 widgets and drills down with exact filters and matching totals on /ticket and /hop-thu', async ({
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

    // 1. Click "Quá hạn" tile -> /ticket?overtime=true; exact total matches; every row has overtime badge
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
    await expect(page.locator('[data-testid="ticket-list-total"]')).toHaveText(
      `Tổng: ${overdueCount} ticket`,
    );
    const overdueRows = page.locator('[data-testid="ticket-row"]');
    const overdueRowCount = await overdueRows.count();
    expect(overdueRowCount).toBe(overdueCount);
    for (let i = 0; i < overdueRowCount; i += 1) {
      await expect(overdueRows.nth(i)).toContainText('Quá hạn');
    }

    // 2. Back to HOME-01 -> click "Đang mở chưa quá hạn" -> exact overtime=false, exact 8 open statuses, exact +07:00 day bounds
    await page.goto('/');
    const openOnTimeTile = page.locator('[data-widget-item="today-OPEN_ON_TIME"]');
    await expect(openOnTimeTile).toBeVisible();
    const openOnTimeCount = Number(
      await openOnTimeTile.locator('[data-testid="widget-count"]').innerText(),
    );
    expect(openOnTimeCount).toBeGreaterThanOrEqual(2);

    await openOnTimeTile.click();
    await expect(page).toHaveURL((url) => {
      const from = url.searchParams.get('call_in_from') ?? '';
      const to = url.searchParams.get('call_in_to') ?? '';
      const statuses = [...url.searchParams.getAll('status')].sort();
      return (
        url.pathname === '/ticket' &&
        url.searchParams.get('overtime') === 'false' &&
        JSON.stringify(statuses) === JSON.stringify(EXPECTED_OPEN_STATUSES) &&
        VN_DAY_FROM_RE.test(from) &&
        VN_DAY_TO_RE.test(to) &&
        from.slice(0, 10) === to.slice(0, 10)
      );
    });
    await expect(page.locator('[data-testid="ticket-list-total"]')).toHaveText(
      `Tổng: ${openOnTimeCount} ticket`,
    );
    const onTimeRows = page.locator('[data-testid="ticket-row"]');
    const onTimeRowCount = await onTimeRows.count();
    expect(onTimeRowCount).toBe(openOnTimeCount);
    for (let i = 0; i < onTimeRowCount; i += 1) {
      await expect(onTimeRows.nth(i)).not.toContainText('Quá hạn');
    }

    // 3. Back to HOME-01 -> click top faulty equipment -> exact equipment_id, ticket_type=1, exact 30-day bounds, rows match serial
    await page.goto('/');
    const topEqFirst = page.locator('[data-testid="widget-top-faulty-item"]').first();
    await expect(topEqFirst).toBeVisible();
    const topEqAttr = await topEqFirst.getAttribute('data-widget-item');
    const expectedEquipmentId = topEqAttr?.replace('top_faulty_equipment-', '') ?? '';
    expect(/^\d+$/.test(expectedEquipmentId)).toBe(true);
    const expectedSerial = (await topEqFirst.locator('p').first().innerText()).trim();
    expect(expectedSerial.length).toBeGreaterThan(0);
    const topEqCount = Number(await topEqFirst.locator('[data-testid="widget-count"]').innerText());
    expect(topEqCount).toBeGreaterThan(0);

    await topEqFirst.click();
    await expect(page).toHaveURL((url) => {
      const from = url.searchParams.get('call_in_from') ?? '';
      const to = url.searchParams.get('call_in_to') ?? '';
      if (!VN_DAY_FROM_RE.test(from) || !VN_DAY_TO_RE.test(to)) {
        return false;
      }
      const spanDays = Math.round(
        (Date.parse(`${to.slice(0, 10)}T00:00:00Z`) -
          Date.parse(`${from.slice(0, 10)}T00:00:00Z`)) /
          86_400_000,
      );
      return (
        url.pathname === '/ticket' &&
        url.searchParams.get('equipment_id') === expectedEquipmentId &&
        url.searchParams.get('ticket_type') === '1' &&
        spanDays === 29
      );
    });
    await expect(page.locator('[data-testid="ticket-list-total"]')).toHaveText(
      `Tổng: ${topEqCount} ticket`,
    );
    const eqRows = page.locator('[data-testid="ticket-row"]');
    const eqRowCount = await eqRows.count();
    expect(eqRowCount).toBe(topEqCount);
    for (let i = 0; i < eqRowCount; i += 1) {
      await expect(eqRows.nth(i)).toContainText(expectedSerial);
    }

    // 4. Back to HOME-01 -> click email queue tile -> exact state & exact total & every row matches state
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
    await expect(page.locator('[data-testid="email-list-total"]')).toHaveText(
      `Tổng: ${manualQueueCount} thư`,
    );
    const emailRows = page.locator('[data-testid="email-row"]');
    const emailRowCount = await emailRows.count();
    expect(emailRowCount).toBe(manualQueueCount);
    for (let i = 0; i < emailRowCount; i += 1) {
      await expect(emailRows.nth(i)).toContainText('Hàng đợi tay');
    }
  });

  test('EM-01 simulate email -> TK-03 detail -> TK-04 assign ktv.mb1 -> NextStepNotice switches session to ktv.mb1', async ({
    page,
  }) => {
    await page.clock.setFixedTime(new Date(FIXED_TIME));
    await page.setViewportSize({ width: 1280, height: 800 });

    await loginAs(page, 'dieuphoi.mb');
    await resetDemo(page);

    await page.goto('/hop-thu');
    await expect(page.locator('[data-testid="email-row"]').first()).toBeVisible();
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
    await expect(assignDialog.locator('[data-engineer-username="ktv.mb1"]')).toBeVisible();

    // Unselected validation
    await assignDialog.getByRole('button', { name: 'Xác nhận giao việc' }).click();
    await expect(assignDialog).toContainText('Chưa chọn kỹ sư');

    await assignDialog.locator('[data-engineer-username="ktv.mb1"]').click();
    await assignDialog.getByRole('button', { name: 'Xác nhận giao việc' }).click();

    await expect(assignDialog).toBeHidden();
    await expect(page.locator('[data-testid="ticket-detail-header"]')).toContainText('Đã giao');
    await expect(page.locator('.mantine-Timeline-item')).toHaveCount(2);

    // Switch via NextStepNotice -> /viec-cua-toi/<id> and verify /api/v1/me is ktv.mb1
    await expect(notice).toBeVisible();
    await notice.getByRole('button', { name: /Chuyển sang KTV Miền Bắc 1/ }).click();
    await expect(page).toHaveURL((url) => url.pathname === `/viec-cua-toi/${createdTicketId}`);
    await expect(page.locator('[data-testid="header-user-name"]')).toContainText('KTV Miền Bắc 1');

    const ktvMe = await page.evaluate(async () => {
      const res = await fetch('/api/v1/me');
      return (await res.json()) as { username?: string };
    });
    expect(ktvMe.username).toBe('ktv.mb1');

    // Switch back to dieuphoi.mb and verify /api/v1/me
    await page.locator('[data-testid="role-switcher-trigger"]').click();
    await page.locator('[data-demo-switch="dieuphoi.mb"]').click();
    await expect(page).toHaveURL((url) => url.pathname === '/');
    await expect(page.locator('[data-testid="header-user-name"]')).toContainText(
      'Điều phối viên Miền Bắc',
    );
    const coordMe = await page.evaluate(async () => {
      const res = await fetch('/api/v1/me');
      return (await res.json()) as { username?: string };
    });
    expect(coordMe.username).toBe('dieuphoi.mb');
  });

  test('TK-02 validates required contact and tower for VTM CM, then creates ticket and opens detail', async ({
    page,
  }) => {
    await page.clock.setFixedTime(new Date(FIXED_TIME));
    await page.setViewportSize({ width: 1280, height: 800 });

    await loginAs(page, 'dieuphoi.mb');
    await resetDemo(page);

    await page.goto('/ticket/moi');
    const eqInput = page.getByRole('combobox', { name: 'Thiết bị' });
    await expect(eqInput).toBeVisible();
    await expectNoHorizontalScroll(page);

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

  test('TK-01 preserves filter/page/scroll on Back, clamps out-of-range page, and has no overflow or clipped badges across viewports', async ({
    page,
  }) => {
    await page.clock.setFixedTime(new Date(FIXED_TIME));
    await page.setViewportSize({ width: 1280, height: 800 });

    await loginAs(page, 'dieuphoi.mb');
    await resetDemo(page);

    // Out-of-range page clamping on /ticket and /hop-thu
    await page.goto('/ticket?status=SOLVED&page_size=5&page=999');
    await expect(page).toHaveURL((url) => {
      const p = Number(url.searchParams.get('page') ?? '1');
      return (
        url.pathname === '/ticket' &&
        url.searchParams.getAll('status').includes('SOLVED') &&
        url.searchParams.get('page_size') === '5' &&
        p >= 1 &&
        p < 999
      );
    });
    await expect(page.locator('[data-testid="ticket-row"]').first()).toBeVisible();

    await page.goto('/hop-thu?page=999');
    await expect(page).toHaveURL((url) => {
      const p = Number(url.searchParams.get('page') ?? '1');
      return url.pathname === '/hop-thu' && p >= 1 && p < 999;
    });
    await expect(page.locator('[data-testid="email-row"]').first()).toBeVisible();

    // Preserves filter + page on Back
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

    // No horizontal scroll AFTER data loads at 1280x800 and 1440x900, including open TK-04 dialog
    for (const vp of [
      { width: 1280, height: 800 },
      { width: 1440, height: 900 },
    ]) {
      await page.setViewportSize(vp);

      await page.goto('/');
      await expect(page.locator('[data-testid="widget-top-faulty-equipment"]')).toBeVisible();
      await expect(page.locator('[data-testid="widget-by-station-status"]')).toBeVisible();
      await expectNoHorizontalScroll(page);

      await page.goto('/hop-thu');
      await expect(page.locator('[data-testid="email-row"]').first()).toBeVisible();
      await expectNoHorizontalScroll(page);

      await page.goto('/ticket');
      await expect(page.locator('[data-testid="ticket-row"]').first()).toBeVisible();
      await expectNoHorizontalScroll(page);

      await page.goto('/ticket/moi');
      await expect(page.getByRole('combobox', { name: 'Thiết bị' })).toBeVisible();
      await expectNoHorizontalScroll(page);

      await page.goto('/ticket/1');
      await expect(page.locator('[data-testid="detail-block-10"]')).toBeVisible();
      await expectNoHorizontalScroll(page);

      // Verify TicketHistory badges on desktop are never clipped
      const historyDesktop = page.locator('[data-testid="ticket-history-desktop"]');
      await expect(historyDesktop).toBeVisible();
      const clippedBadges = await historyDesktop.evaluate((el) => {
        const labels = Array.from(el.querySelectorAll<HTMLElement>('.mantine-Badge-label'));
        return labels
          .filter((node) => node.scrollWidth > node.clientWidth + 1)
          .map((node) => node.textContent ?? '');
      });
      expect(clippedBadges).toEqual([]);

      // Open TK-04 AssignDialog on a NEW ticket and verify no overflow + fits viewport
      await page.goto('/ticket?status=NEW');
      const assignBtn = page.getByRole('button', { name: 'Giao việc' }).first();
      await expect(assignBtn).toBeVisible();
      await assignBtn.click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await expect(dialog.locator('[data-engineer-username="ktv.mb1"]')).toBeVisible();
      await expectNoHorizontalScroll(page);
      await expectInViewport(page, dialog);
      await dialog.getByRole('button', { name: 'Hủy' }).click();
      await expect(dialog).toBeHidden();
    }

    // Mobile 390x844: TicketHistory renders stacked cards with zero horizontal overflow
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/ticket/1');
    await expect(page.locator('[data-testid="detail-block-10"]')).toBeVisible();
    await expect(page.locator('[data-testid="ticket-history-mobile"]')).toBeVisible();
    await expect(page.locator('[data-testid="ticket-history-desktop"]')).toHaveCount(0);
    await expectNoHorizontalScroll(page);
  });
});
