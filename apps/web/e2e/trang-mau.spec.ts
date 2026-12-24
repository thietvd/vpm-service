import { expect, test } from '@playwright/test';
import {
  expectNoHorizontalScroll,
  expectNoOverflowInPageAndDialogs,
  expectTouchTarget,
  loginAs,
  resetDemo,
  switchRole,
} from './helpers';

const FIXED_TIME = '2026-12-14T15:00:00+07:00';

test.describe('Sample pages (CU-01, EQ-01, RP-01, AD-01, SLA-01)', () => {
  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(new Date(FIXED_TIME));
  });

  test('admin sees all 5 sample pages with customer level column, counts, and no horizontal scroll; COORD sees scoped data, customer level column, and restricted nav', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await loginAs(page, 'admin');
    await resetDemo(page);

    // CU-01: customer level column (exact level cell text: VIP, Trung bình, Thông thường), no signature stage column
    await page.goto('/khach-hang');
    await expect(page).toHaveTitle('Khách hàng – VPM Service');
    await expect(page.getByText('Bản mẫu – chỉ xem')).toBeVisible();
    const adminCustRows = page.locator('[data-testid="sample-customer-row"]');
    await expect(adminCustRows).toHaveCount(3);
    await expect(page.getByRole('columnheader', { name: 'Mức khách hàng' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Kiểu ký' })).toHaveCount(0);
    await expect(adminCustRows.nth(0).locator('td').nth(2)).toHaveText('VIP');
    await expect(adminCustRows.nth(1).locator('td').nth(2)).toHaveText('Trung bình');
    await expect(adminCustRows.nth(2).locator('td').nth(2)).toHaveText('Thông thường');
    await expectNoOverflowInPageAndDialogs(page);

    // EQ-01
    await page.goto('/thiet-bi');
    await expect(page).toHaveTitle('Thiết bị – VPM Service');
    await expect(page.getByText('Bản mẫu – chỉ xem')).toBeVisible();
    await expect(page.getByTestId('sample-equipment-total')).toContainText('60');
    await expect(page.locator('[data-testid="sample-equipment-row"]').first()).toBeVisible();
    await expectNoOverflowInPageAndDialogs(page);

    // RP-01
    await page.goto('/bao-cao');
    await expect(page).toHaveTitle('Báo cáo – VPM Service');
    await expect(page.getByText('Bản mẫu – chỉ xem')).toBeVisible();
    await expect(page.locator('[data-testid="sample-report-row"]').first()).toBeVisible();
    await expectNoOverflowInPageAndDialogs(page);

    // AD-01
    await page.goto('/nguoi-dung');
    await expect(page).toHaveTitle('Người dùng – VPM Service');
    await expect(page.getByText('Bản mẫu – chỉ xem')).toBeVisible();
    await expect(page.locator('[data-testid="sample-user-row"]').first()).toBeVisible();
    await expectNoOverflowInPageAndDialogs(page);

    // SLA-01
    await page.goto('/sla');
    await expect(page).toHaveTitle('Mức SLA – VPM Service');
    await expect(page.getByText('Bản mẫu – chỉ xem')).toBeVisible();
    await expect(page.locator('[data-testid="sample-sla-row"]')).toHaveCount(4);
    await expectNoOverflowInPageAndDialogs(page);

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
    await expectNoOverflowInPageAndDialogs(page);

    // CU-01: 3 rows, COORD ALSO sees exact customer level column values and NO signature stage column
    await page.goto('/khach-hang');
    const coordCustRows = page.locator('[data-testid="sample-customer-row"]');
    await expect(coordCustRows).toHaveCount(3);
    await expect(page.getByRole('columnheader', { name: 'Mức khách hàng' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Kiểu ký' })).toHaveCount(0);
    await expect(coordCustRows.nth(0).locator('td').nth(2)).toHaveText('VIP');
    await expect(coordCustRows.nth(1).locator('td').nth(2)).toHaveText('Trung bình');
    await expect(coordCustRows.nth(2).locator('td').nth(2)).toHaveText('Thông thường');
    await expectNoOverflowInPageAndDialogs(page);
  });

  test('renders nullable customer/equipment/SLA fields, supports vi/en switch, verifies TK-02 mobile wrap & 48px touch targets, recovers from legacy v2 localStorage, and fits 1440/390/360 viewports', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAs(page, 'admin');
    await resetDemo(page);

    // Inject nullable records into current vpm-mock-db
    await page.evaluate(() => {
      const raw = window.localStorage.getItem('vpm-mock-db');
      if (!raw) throw new Error('vpm-mock-db missing');
      const parsed = JSON.parse(raw) as {
        seeded_at: string;
        data: {
          customers: Array<Record<string, unknown>>;
          equipment: Array<Record<string, unknown>>;
          slaLevels: Array<Record<string, unknown>>;
        };
      };
      const ts = parsed.seeded_at;
      parsed.data.customers.push({
        id: 90,
        name: 'Ngân hàng Trống',
        alias: null,
        register_address: 'Số 90 Đường Mẫu',
        email: null,
        level: null,
        active: true,
        version: 1,
        created_at: ts,
        updated_at: ts,
        signature_stage: 'BEFORE_SUBMIT',
      });
      parsed.data.equipment.push({
        id: 900,
        serial_no: '000-NULL-EQ',
        terminal_no: null,
        equipment_type: 'ATM',
        equipment_line: null,
        model: null,
        manufacturer: null,
        distributor: null,
        customer_id: 1,
        customer: { id: 1, name: 'Ngân hàng A' },
        branch_id: null,
        branch: null,
        station_id: 1,
        station: { id: 1, name: 'Trạm Miền Bắc' },
        equipment_status: null,
        service_status: null,
        sla_level_id: null,
        sla_level: null,
        contract_no: null,
        install_date: null,
        service_date: null,
        relocation_date: null,
        manufacture_date: null,
        ship_date: null,
        warranty_start: null,
        warranty_end: null,
        software_version: null,
        firmware_version: null,
        os: null,
        os_version: null,
        note: null,
        has_bios_password: false,
        module_count: 0,
        version: 1,
        created_at: ts,
        updated_at: ts,
      });
      parsed.data.slaLevels.push({
        id: 90,
        name: 'Service Level Trống',
        active: true,
        commitments: {
          without_part: null,
          with_part: null,
        },
        created_at: ts,
        updated_at: ts,
      });
      parsed.data.slaLevels.push({
        id: 91,
        name: 'Service Level Có Linh Kiện',
        active: true,
        commitments: {
          without_part: null,
          with_part: {
            id: 91,
            sla_level_id: 91,
            with_part: true,
            response_hours: 2,
            handling_hours: 6,
            tat_hours: 10,
            early_arrival_warn_minutes: null,
            version: 1,
            created_at: ts,
            updated_at: ts,
          },
        },
        created_at: ts,
        updated_at: ts,
      });
      window.localStorage.setItem('vpm-mock-db', JSON.stringify(parsed));
    });

    // CU-01: null alias and null level render "—" alongside exact VIP/Trung bình/Thông thường
    await page.goto('/khach-hang');
    const custRows = page.locator('[data-testid="sample-customer-row"]');
    await expect(custRows).toHaveCount(4);
    await expect(custRows.nth(0).locator('td').nth(2)).toHaveText('VIP');
    await expect(custRows.nth(1).locator('td').nth(2)).toHaveText('Trung bình');
    await expect(custRows.nth(2).locator('td').nth(2)).toHaveText('Thông thường');
    await expect(custRows.nth(3).locator('td').nth(0)).toHaveText('Ngân hàng Trống');
    await expect(custRows.nth(3).locator('td').nth(1)).toHaveText('—');
    await expect(custRows.nth(3).locator('td').nth(2)).toHaveText('—');
    await expectNoOverflowInPageAndDialogs(page);

    // EQ-01: equipment with null branch, model, terminal_no, SLA renders "—" (sorts first because '000-NULL-EQ')
    await page.goto('/thiet-bi');
    const nullEqRow = page.locator('[data-testid="sample-equipment-row"]').first();
    await expect(nullEqRow).toContainText('000-NULL-EQ');
    await expect(nullEqRow.locator('td').nth(1)).toHaveText('—');
    await expect(nullEqRow.locator('td').nth(3)).toHaveText('—');
    await expect(nullEqRow.locator('td').nth(5)).toHaveText('—');
    await expectNoOverflowInPageAndDialogs(page);

    // SLA-01: both commitments null renders "Chưa cấu hình", with_part configured renders "10 giờ"
    await page.goto('/sla');
    const slaRows = page.locator('[data-testid="sample-sla-row"]');
    await expect(slaRows).toHaveCount(6);
    const emptySlaRow = slaRows.nth(4);
    await expect(emptySlaRow).toContainText('Service Level Trống');
    await expect(emptySlaRow.locator('td').nth(1)).toHaveText('Chưa cấu hình');
    await expect(emptySlaRow.locator('td').nth(2)).toHaveText('Chưa cấu hình');
    const withPartRow = slaRows.nth(5);
    await expect(withPartRow).toContainText('Service Level Có Linh Kiện');
    await expect(withPartRow.locator('td').nth(1)).toHaveText('Chưa cấu hình');
    await expect(withPartRow.locator('td').nth(2)).toHaveText('10 giờ');
    await expectNoOverflowInPageAndDialogs(page);

    // Switch language to English and verify EN headers & exact customer level cells
    await page.evaluate(() => {
      window.sessionStorage.setItem('vpm.locale', 'en');
    });
    await page.goto('/khach-hang');
    await expect(page.getByRole('columnheader', { name: 'Customer level' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Signature stage' })).toHaveCount(0);
    const enCustRows = page.locator('[data-testid="sample-customer-row"]');
    await expect(enCustRows).toHaveCount(4);
    await expect(enCustRows.nth(0).locator('td').nth(2)).toHaveText('VIP');
    await expect(enCustRows.nth(1).locator('td').nth(2)).toHaveText('Medium');
    await expect(enCustRows.nth(2).locator('td').nth(2)).toHaveText('Normal');
    await expect(enCustRows.nth(3).locator('td').nth(2)).toHaveText('—');
    await expectNoOverflowInPageAndDialogs(page);

    await page.goto('/sla');
    const enSlaRows = page.locator('[data-testid="sample-sla-row"]');
    await expect(enSlaRows).toHaveCount(6);
    await expect(enSlaRows.nth(4).locator('td').nth(1)).toHaveText('Not configured');
    await expect(enSlaRows.nth(5).locator('td').nth(2)).toHaveText('10 hrs');
    await expectNoOverflowInPageAndDialogs(page);

    // Check mobile viewports (390x844 and 360x740): render stacked cards, hide desktop tables, no inner horizontal scroll
    const sampleChecks: Array<{
      path: string;
      mobileSelector: string;
      cardSelector: string;
      desktopSelector: string;
    }> = [
      {
        path: '/khach-hang',
        mobileSelector: '[data-testid="sample-customers-mobile"]',
        cardSelector: '[data-testid="sample-customer-card"]',
        desktopSelector: '[data-testid="sample-customers-desktop"]',
      },
      {
        path: '/thiet-bi',
        mobileSelector: '[data-testid="sample-equipment-mobile"]',
        cardSelector: '[data-testid="sample-equipment-card"]',
        desktopSelector: '[data-testid="sample-equipment-desktop"]',
      },
      {
        path: '/sla',
        mobileSelector: '[data-testid="sample-sla-mobile"]',
        cardSelector: '[data-testid="sample-sla-card"]',
        desktopSelector: '[data-testid="sample-sla-desktop"]',
      },
    ];
    for (const vp of [
      { width: 390, height: 844 },
      { width: 360, height: 740 },
    ]) {
      await page.setViewportSize(vp);
      for (const check of sampleChecks) {
        await page.goto(check.path);
        await expect(page.locator(check.mobileSelector)).toBeVisible();
        await expect(page.locator(check.cardSelector).first()).toBeVisible();
        await expect(page.locator(check.desktopSelector)).toHaveCount(0);
        await expect(page.locator('table')).toHaveCount(0);
        await expect(page.locator('.mantine-TableScrollContainer-scrollContainer')).toHaveCount(0);
        await expectNoHorizontalScroll(page);
        await expectNoOverflowInPageAndDialogs(page);
        const innerHorizontalScrollers = await page.evaluate(() => {
          const main = document.querySelector('main');
          if (!main) return [];
          const bad: string[] = [];
          for (const el of main.querySelectorAll<HTMLElement>('*')) {
            if (el.scrollWidth > el.clientWidth + 1) {
              const style = window.getComputedStyle(el);
              if (style.overflowX === 'auto' || style.overflowX === 'scroll') {
                bad.push(`${el.tagName}.${el.className}`);
              }
            }
          }
          return bad;
        });
        expect(innerHorizontalScrollers).toEqual([]);
      }
    }

    // At 360x740 on /thiet-bi (60 items -> 3 pages): pagination controls have aria-label and >= 48x48 touch targets
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto('/thiet-bi');
    await expect(page.locator('[data-testid="sample-equipment-mobile"]')).toBeVisible();
    for (const label of ['Previous page', 'Next page', 'Page 1', 'Page 2']) {
      const btn = page.getByRole('button', { name: label });
      await expect(btn).toHaveAttribute('aria-label', label);
      await expectTouchTarget(btn, 48);
    }
    await expectNoHorizontalScroll(page);
    await expectNoOverflowInPageAndDialogs(page);

    // At 360x740 on /khach-hang with >20 customers: pagination controls have aria-label and >= 48x48 touch targets
    await page.evaluate(() => {
      const raw = window.localStorage.getItem('vpm-mock-db');
      if (!raw) throw new Error('vpm-mock-db missing');
      const parsed = JSON.parse(raw) as {
        data: {
          customers: Array<Record<string, unknown> & { id: number }>;
        };
      };
      const base = parsed.data.customers[0];
      if (!base) throw new Error('customers[0] missing');
      let maxId = 0;
      for (const c of parsed.data.customers) {
        if (typeof c.id === 'number' && c.id > maxId) {
          maxId = c.id;
        }
      }
      for (let i = 1; i <= 22; i += 1) {
        parsed.data.customers.push({
          ...base,
          id: maxId + i,
          name: `Ngân hàng Mẫu ${i}`,
          alias: `NHM${i}`,
        });
      }
      window.localStorage.setItem('vpm-mock-db', JSON.stringify(parsed));
    });
    await page.goto('/khach-hang');
    await expect(page.locator('[data-testid="sample-customers-mobile"]')).toBeVisible();
    await expect(page.locator('[data-testid="sample-customers-desktop"]')).toHaveCount(0);
    await expect(page.locator('table')).toHaveCount(0);
    for (const label of ['Previous page', 'Next page', 'Page 1', 'Page 2']) {
      const btn = page.getByRole('button', { name: label });
      await expect(btn).toHaveAttribute('aria-label', label);
      await expectTouchTarget(btn, 48);
    }
    await expectNoHorizontalScroll(page);
    await expectNoOverflowInPageAndDialogs(page);

    // TK-02 at 390x844: selected equipment value wraps cleanly without horizontal clipping,
    // and select input + pagination buttons meet >=48x48px mobile touch target
    await page.evaluate(() => {
      window.sessionStorage.setItem('vpm.locale', 'vi');
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/ticket/moi');
    const eqCombobox = page.getByRole('combobox', { name: 'Thiết bị' });
    await expect(eqCombobox).toBeVisible();
    await expectTouchTarget(eqCombobox, 48);
    await expectTouchTarget(page.getByRole('button', { name: 'Trang trước' }), 48);
    await expectTouchTarget(page.getByRole('button', { name: 'Trang sau' }), 48);

    await eqCombobox.click();
    await eqCombobox.fill('VTM-001');
    await page
      .getByRole('option', { name: /VTM-001/ })
      .first()
      .click();

    // While combobox retains focus, overlay stays hidden so caret/selection align with the input
    const wrappedValue = page.getByTestId('selected-equipment-display');
    await expect(wrappedValue).toHaveCount(0);

    // On blur after selection, full selected equipment text wraps cleanly without clipping
    await eqCombobox.blur();
    await expect(wrappedValue).toBeVisible();
    await expect(wrappedValue).toHaveText('VTM-001 · Terminal 0001 · VTM – Chi nhánh NHA-MB-01');
    const wrapMetrics = await wrappedValue.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return {
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
        height: rect.height,
        zIndex: Number(style.zIndex),
        color: style.color,
      };
    });
    expect(wrapMetrics.scrollWidth).toBeLessThanOrEqual(wrapMetrics.clientWidth);
    expect(wrapMetrics.height).toBeGreaterThanOrEqual(48);
    expect(wrapMetrics.zIndex).toBeGreaterThanOrEqual(1);
    expect(wrapMetrics.color).not.toBe('rgba(0, 0, 0, 0)');
    await expectTouchTarget(eqCombobox, 48);
    await expectTouchTarget(page.getByRole('button', { name: 'Trang trước' }), 48);
    await expectTouchTarget(page.getByRole('button', { name: 'Trang sau' }), 48);
    await expectNoOverflowInPageAndDialogs(page);

    // Refocusing combobox hides the overlay again
    await eqCombobox.focus();
    await expect(wrappedValue).toHaveCount(0);

    // Legacy v2 localStorage payload does not break next open; recovers cleanly
    await page.evaluate(() => {
      window.localStorage.setItem(
        'vpm-mock-db',
        JSON.stringify({
          version: 2,
          seeded_at: '2026-12-14T15:00:00+07:00',
          data: {
            session: { user_id: 1, csrf_token: 'legacy-v2' },
            counters: { ticket: 0, email: 0, part: 0, file: 0, sign: 0 },
            users: [],
            userBranches: {},
            stations: [],
            catalogs: [],
            customers: [{ id: 1, name: 'Old', alias: 'O', active: true, signature_stage: 'BOTH' }],
            branches: [],
            equipment: [
              {
                id: 1,
                serial_no: 'OLD-1',
                terminal_no: null,
                equipment_type: 'ATM',
                model: 'M',
                customer_id: 1,
                customer_name: 'Old',
                station_id: 1,
                station_name: 'S',
                branch_id: 1,
                branch_name: 'B',
                branch_address: 'A',
                warranty_end: null,
                sla_level_id: 1,
              },
            ],
            slaLevels: [],
            tickets: [],
            emails: [],
            idempotency: [],
          },
        }),
      );
    });
    await page.setViewportSize({ width: 1280, height: 800 });
    await loginAs(page, 'admin');
    await page.goto('/khach-hang');
    await expect(page.locator('[data-testid="sample-customer-row"]')).toHaveCount(3);
    await expect(page.getByRole('columnheader', { name: 'Mức khách hàng' })).toBeVisible();
    await page.goto('/thiet-bi');
    await expect(page.getByTestId('sample-equipment-total')).toContainText('60');
    await expect(page.locator('[data-testid="sample-equipment-row"]').first()).toBeVisible();
    await expectNoHorizontalScroll(page);
  });

  test('TicketHistory at 390x844 shows mobile cards with no desktop table, no horizontal scroll, and bilingual fault cause/solution labels', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await loginAs(page, 'dieuphoi.mb');
    await resetDemo(page);

    await page.goto('/ticket/1');
    const historyMobile = page.getByTestId('ticket-history-mobile');
    await expect(historyMobile).toBeVisible();
    await expect(page.getByTestId('ticket-history-desktop')).toHaveCount(0);
    await expect(historyMobile.locator('table')).toHaveCount(0);
    await expect(historyMobile).toContainText(/KPSC (có|không) thay linh kiện/);
    await expectNoHorizontalScroll(page);
    await expectNoOverflowInPageAndDialogs(page);

    await page.evaluate(() => {
      window.sessionStorage.setItem('vpm.locale', 'en');
    });
    await page.goto('/ticket/1');
    await expect(historyMobile).toBeVisible();
    await expect(page.getByTestId('ticket-history-desktop')).toHaveCount(0);
    await expect(historyMobile).toContainText(/Repaired (with|without) part replacement/);
    await expect(historyMobile).not.toContainText('KPSC');
    await expectNoHorizontalScroll(page);
  });

  test('demo logout redacts manually entered ticket contact fields from localStorage and UI while keeping the ticket', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await loginAs(page, 'dieuphoi.mb');
    await resetDemo(page);

    const typedName = 'Cán bộ nhập tay kiểm thử';
    const typedPhone = '09xx xxx 888';
    const faultText = 'Kiểm thử ẩn thông tin liên hệ sau đăng xuất';

    await page.goto('/ticket/moi');
    const eqCombobox = page.getByRole('combobox', { name: 'Thiết bị' });
    await eqCombobox.click();
    await eqCombobox.fill('VTM-001');
    await page
      .getByRole('option', { name: /VTM-001/ })
      .first()
      .click();

    await page.getByRole('combobox', { name: 'Tower' }).click();
    await page.getByRole('option', { name: /Trái \(LEFT\)/ }).click();

    await page.getByLabel('Người liên hệ').fill(typedName);
    await page.getByLabel('Điện thoại liên hệ').fill(typedPhone);
    await page.getByLabel('Mô tả lỗi').fill(faultText);
    await page.getByRole('button', { name: 'Lưu ticket' }).click();

    await expect(page).toHaveURL(/\/ticket\/\d+$/);
    const createdPath = new URL(page.url()).pathname;
    await expect(page.getByText(typedName)).toBeVisible();
    await expect(page.getByText(typedPhone)).toBeVisible();

    await page.getByRole('button', { name: 'Đăng xuất' }).click();
    await expect(page).toHaveURL((url) => url.pathname === '/dang-nhap');

    const rawAfterLogout = await page.evaluate(
      () => window.localStorage.getItem('vpm-mock-db') ?? '',
    );
    expect(rawAfterLogout).not.toContain(typedName);
    expect(rawAfterLogout).not.toContain(typedPhone);

    await loginAs(page, 'dieuphoi.mb');
    await page.goto(createdPath);
    await expect(page.getByText(faultText)).toBeVisible();
    await expect(page.getByText(typedName)).toHaveCount(0);
    await expect(page.getByText(typedPhone)).toHaveCount(0);
    const basicInfo = page.getByTestId('detail-block-2');
    await expect(basicInfo.getByText('Người liên hệ').locator('..')).toContainText('—');
    await expect(basicInfo.getByText('Điện thoại liên hệ').locator('..')).toContainText('—');
  });
});
