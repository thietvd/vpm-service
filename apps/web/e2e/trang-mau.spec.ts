import { expect, test } from '@playwright/test';
import { expectNoHorizontalScroll, loginAs, resetDemo, switchRole } from './helpers';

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

    // CU-01: customer level column (VIP, Trung bình, Thông thường), no signature stage column
    await page.goto('/khach-hang');
    await expect(page).toHaveTitle('Khách hàng – VPM Service');
    await expect(page.getByText('Bản mẫu – chỉ xem')).toBeVisible();
    await expect(page.locator('[data-testid="sample-customer-row"]')).toHaveCount(3);
    await expect(page.getByRole('columnheader', { name: 'Mức khách hàng' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Kiểu ký' })).toHaveCount(0);
    await expect(page.locator('[data-testid="sample-customer-row"]').nth(0)).toContainText('VIP');
    await expect(page.locator('[data-testid="sample-customer-row"]').nth(1)).toContainText(
      'Trung bình',
    );
    await expect(page.locator('[data-testid="sample-customer-row"]').nth(2)).toContainText(
      'Thông thường',
    );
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

    // CU-01: 3 rows, COORD ALSO sees customer level column and NO signature stage column
    await page.goto('/khach-hang');
    await expect(page.locator('[data-testid="sample-customer-row"]')).toHaveCount(3);
    await expect(page.getByRole('columnheader', { name: 'Mức khách hàng' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Kiểu ký' })).toHaveCount(0);
    await expect(page.locator('[data-testid="sample-customer-row"]').nth(0)).toContainText('VIP');
    await expect(page.locator('[data-testid="sample-customer-row"]').nth(1)).toContainText(
      'Trung bình',
    );
    await expect(page.locator('[data-testid="sample-customer-row"]').nth(2)).toContainText(
      'Thông thường',
    );
    await expectNoHorizontalScroll(page);
  });

  test('renders nullable customer/equipment/SLA fields, supports vi/en switch, recovers from legacy v2 localStorage, and fits 1440/390/360 viewports', async ({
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

    // CU-01: null alias and null level render "—" alongside VIP/Trung bình/Thông thường
    await page.goto('/khach-hang');
    const nullCustRow = page.locator('[data-testid="sample-customer-row"]').nth(3);
    await expect(nullCustRow).toContainText('Ngân hàng Trống');
    await expect(nullCustRow.locator('td').nth(1)).toHaveText('—');
    await expect(nullCustRow.locator('td').nth(2)).toHaveText('—');
    await expectNoHorizontalScroll(page);

    // EQ-01: equipment with null branch, model, terminal_no, SLA renders "—" (sorts first because '000-NULL-EQ')
    await page.goto('/thiet-bi');
    const nullEqRow = page.locator('[data-testid="sample-equipment-row"]').first();
    await expect(nullEqRow).toContainText('000-NULL-EQ');
    await expect(nullEqRow.locator('td').nth(1)).toHaveText('—');
    await expect(nullEqRow.locator('td').nth(3)).toHaveText('—');
    await expect(nullEqRow.locator('td').nth(5)).toHaveText('—');
    await expectNoHorizontalScroll(page);

    // SLA-01: both commitments null renders "Chưa cấu hình", with_part configured renders "10 giờ"
    await page.goto('/sla');
    const emptySlaRow = page.locator('[data-testid="sample-sla-row"]').nth(4);
    await expect(emptySlaRow).toContainText('Service Level Trống');
    await expect(emptySlaRow.locator('td').nth(1)).toHaveText('Chưa cấu hình');
    await expect(emptySlaRow.locator('td').nth(2)).toHaveText('Chưa cấu hình');
    const withPartRow = page.locator('[data-testid="sample-sla-row"]').nth(5);
    await expect(withPartRow).toContainText('Service Level Có Linh Kiện');
    await expect(withPartRow.locator('td').nth(1)).toHaveText('Chưa cấu hình');
    await expect(withPartRow.locator('td').nth(2)).toHaveText('10 giờ');
    await expectNoHorizontalScroll(page);

    // Switch language to English via /dang-nhap LanguagePicker and verify EN headers & customer levels
    await page.evaluate(() => {
      window.sessionStorage.setItem('vpm.locale', 'en');
    });
    await page.goto('/khach-hang');
    await expect(page.getByRole('columnheader', { name: 'Customer level' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Signature stage' })).toHaveCount(0);
    await expect(page.locator('[data-testid="sample-customer-row"]').nth(0)).toContainText('VIP');
    await expect(page.locator('[data-testid="sample-customer-row"]').nth(1)).toContainText(
      'Medium',
    );
    await expect(page.locator('[data-testid="sample-customer-row"]').nth(2)).toContainText(
      'Normal',
    );
    await expect(
      page.locator('[data-testid="sample-customer-row"]').nth(3).locator('td').nth(2),
    ).toHaveText('—');
    await expectNoHorizontalScroll(page);

    await page.goto('/sla');
    await expect(
      page.locator('[data-testid="sample-sla-row"]').nth(4).locator('td').nth(1),
    ).toHaveText('Not configured');
    await expect(
      page.locator('[data-testid="sample-sla-row"]').nth(5).locator('td').nth(2),
    ).toHaveText('10 hrs');

    // Check mobile viewports (390x844 and 360x740)
    for (const vp of [
      { width: 390, height: 844 },
      { width: 360, height: 740 },
    ]) {
      await page.setViewportSize(vp);
      for (const path of ['/khach-hang', '/thiet-bi', '/sla']) {
        await page.goto(path);
        await expectNoHorizontalScroll(page);
      }
    }

    // Legacy v2 localStorage payload does not break next open; recovers cleanly
    await page.evaluate(() => {
      window.sessionStorage.setItem('vpm.locale', 'vi');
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
  });
});
