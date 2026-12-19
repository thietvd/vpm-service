import { randomBytes } from 'node:crypto';
import type { AuditLogDto, CreateUserResponse, Page } from '@vpm/shared';
import { expectNoOverflowInPageAndDialogs, expectTouchTarget } from '../helpers';
import {
  buildMinimalTextXlsx,
  createAndLoginRoleUser,
  createContact,
  createCustomer,
  createEquipment,
  createStation,
} from './audit.fixture';
import { expect, test } from './fixture';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

test.describe('Real API E2E — AD-05 Audit Log & List Preferences', () => {
  test('enforces station scope (child station, relocation, empty-equipment COORD), ADMIN full view, ENG 403, pagination, and zero /users calls under COORD', async ({
    browser,
    adminSession,
    apiCall,
    loginSession,
    loginWithPermissions,
    withLiveServers,
  }) => {
    const suffix = randomBytes(3).toString('hex');

    // 1. Build station hierarchy: ParentA -> ChildA1, and unrelated OtherB
    const parentA = await createStation(apiCall, adminSession, {
      name: `Tram Cha A ${suffix}`,
      type: 'OPT',
      parent_id: null,
    });
    const childA1 = await createStation(apiCall, adminSession, {
      name: `Tram Con A1 ${suffix}`,
      type: 'BRANCH',
      parent_id: parentA.id,
    });
    const otherB = await createStation(apiCall, adminSession, {
      name: `Tram Khac B ${suffix}`,
      type: 'OPT',
      parent_id: null,
    });

    // 2. Create customer, contact, equipment in ChildA1 (with sensitive price/BIOS), equipment in OtherB
    const customer = await createCustomer(apiCall, adminSession, `Ngan hang Audit ${suffix}`);
    const contact = await createContact(apiCall, adminSession, customer.id, `Lien he A ${suffix}`);

    const eqOut = await createEquipment(apiCall, adminSession, {
      serial_no: `SN-OUT-${suffix}`,
      customer_id: customer.id,
      station_id: otherB.id,
      list_price: 900000,
    });
    const eqIn = await createEquipment(apiCall, adminSession, {
      serial_no: `SN-IN-${suffix}`,
      customer_id: customer.id,
      station_id: childA1.id,
      list_price: 500000,
      bios_password: 'sample-bios-secret-93',
    });

    // Link contact -> equipment_contact audit row
    const linkRes = await apiCall(adminSession, 'PUT', `/equipment/${eqIn.id}/contacts`, {
      data: { contact_ids: [contact.id] },
    });
    expect(linkRes.status()).toBe(200);

    // Import module -> equipment_module audit row
    const moduleXlsx = buildMinimalTextXlsx([
      ['Số seri thiết bị', 'Mã linh kiện', 'Mô tả'],
      [eqIn.serial_no, `PART-${suffix}`, 'Audit test module'],
    ]);
    const importModRes = await apiCall(adminSession, 'POST', '/equipment/import-modules', {
      multipart: {
        file: {
          name: 'modules.xlsx',
          mimeType: XLSX_MIME,
          buffer: moduleXlsx,
        },
        mode: 'ALL_OR_NOTHING',
        dry_run: 'false',
      },
    });
    expect(importModRes.status()).toBe(200);

    // Generate enough customer audit rows to span at least 2 pages (page_size=50)
    for (let i = 1; i <= 12; i += 1) {
      const updRes = await apiCall(adminSession, 'PUT', `/customers/${customer.id}`, {
        data: {
          name: `Ngan hang Audit ${suffix} v${i}`,
          alias: `ALIAS-${i}`,
          register_address: `So ${i} Duong Mau, Ha Noi`,
          email: `bank.audit.${i}@example.com`,
          level: i % 2 === 0 ? 'VIP' : 'MEDIUM',
          active: true,
        },
      });
      expect(updRes.status()).toBe(200);
    }

    // 3. Create COORD at ParentA (inherits ChildA1) and ENG at ChildA1
    const coord = await createAndLoginRoleUser(browser, apiCall, loginSession, adminSession, {
      username: `coord.audit.${suffix}`,
      fullName: `Dieu phoi Audit ${suffix}`,
      roleCodes: ['COORD'],
      stationIds: [parentA.id],
    });
    const eng = await createAndLoginRoleUser(browser, apiCall, loginSession, adminSession, {
      username: `eng.audit.${suffix}`,
      fullName: `KTV Audit ${suffix}`,
      roleCodes: ['ENG'],
      stationIds: [childA1.id],
    });

    try {
      // 4. ENG calling /audit directly -> 403; opening /nhat-ky -> NoAccessPage
      const engApiRes = await apiCall(eng.session, 'GET', '/audit');
      expect(engApiRes.status()).toBe(403);

      const engPage = await eng.session.context.newPage();
      await engPage.setViewportSize({ width: 1440, height: 900 });
      await withLiveServers(() => engPage.goto('/nhat-ky'));
      await expect(engPage.getByRole('heading', { level: 1 })).toHaveText('Không có quyền');

      // 5. COORD at ParentA opens /nhat-ky
      const coordPage = await coord.session.context.newPage();
      const usersCallsByCoord: string[] = [];
      coordPage.on('request', (req) => {
        if (new URL(req.url()).pathname.startsWith('/api/v1/users')) {
          usersCallsByCoord.push(req.url());
        }
      });

      await coordPage.setViewportSize({ width: 1440, height: 900 });
      await withLiveServers(() => coordPage.goto('/nhat-ky'));
      await expect(coordPage.getByRole('heading', { level: 1 })).toHaveText('Nhật ký thao tác');
      await expect(coordPage.getByTestId('audit-table-total')).toBeVisible();

      // Compare UI total and page 1 + page 2 against direct API response
      const coordApiP1Res = await apiCall(coord.session, 'GET', '/audit?page=1&page_size=50');
      expect(coordApiP1Res.status()).toBe(200);
      const coordApiP1 = (await coordApiP1Res.json()) as Page<AuditLogDto>;
      expect(coordApiP1.total).toBeGreaterThan(50);

      await expect(coordPage.getByTestId('audit-table-total')).toContainText(
        String(coordApiP1.total),
      );
      const uiP1Ids = await coordPage
        .getByTestId('audit-log-row')
        .evaluateAll((rows) => rows.map((el) => Number(el.getAttribute('data-audit-id'))));
      expect(uiP1Ids).toEqual(coordApiP1.items.map((item) => item.id));

      // Navigate to page 2 and verify exact IDs match API page 2
      await coordPage.getByRole('button', { name: 'Trang 2' }).click();
      const coordApiP2Res = await apiCall(coord.session, 'GET', '/audit?page=2&page_size=50');
      expect(coordApiP2Res.status()).toBe(200);
      const coordApiP2 = (await coordApiP2Res.json()) as Page<AuditLogDto>;
      await expect
        .poll(async () =>
          coordPage
            .getByTestId('audit-log-row')
            .evaluateAll((rows) => rows.map((el) => Number(el.getAttribute('data-audit-id')))),
        )
        .toEqual(coordApiP2.items.map((item) => item.id));

      // Filter by entity_id = eqIn.id -> sees equipment, equipment_module, equipment_contact
      const eqInApiRes = await apiCall(
        coord.session,
        'GET',
        `/audit?entity_id=${eqIn.id}&page=1&page_size=50`,
      );
      expect(eqInApiRes.status()).toBe(200);
      const eqInApi = (await eqInApiRes.json()) as Page<AuditLogDto>;
      const eqInEntities = new Set(eqInApi.items.map((r) => r.entity));
      expect(eqInEntities.has('equipment')).toBe(true);
      expect(eqInEntities.has('equipment_module')).toBe(true);
      expect(eqInEntities.has('equipment_contact')).toBe(true);

      await coordPage.getByLabel('Mã đối tượng', { exact: true }).fill(String(eqIn.id));
      await coordPage.getByRole('button', { name: 'Lọc', exact: true }).click();
      await expect(coordPage.getByTestId('audit-table-total')).toContainText(String(eqInApi.total));

      // Verify sensitive equipment price/BIOS never leaked to COORD (masked as ***)
      const eqInBodyText = await coordPage.locator('table').innerText();
      expect(eqInBodyText).not.toContain('sample-bios-secret-93');
      expect(eqInBodyText).not.toContain('500000');
      expect(eqInBodyText).toContain('***');

      // Filter by out-of-scope eqOut.id with entity=equipment -> 0 records for COORD
      await coordPage.getByRole('combobox', { name: 'Thực thể', exact: true }).click();
      await coordPage.getByRole('option', { name: 'Thiết bị', exact: true }).click();
      await coordPage.getByLabel('Mã đối tượng', { exact: true }).fill(String(eqOut.id));
      await coordPage.getByRole('button', { name: 'Lọc', exact: true }).click();
      await expect(coordPage.getByTestId('audit-table-total')).toContainText('0');
      expect(usersCallsByCoord).toEqual([]);

      // 6. Relocate eqIn from ChildA1 to OtherB -> all eqIn history follows machine to OtherB
      const moveRes = await apiCall(adminSession, 'PUT', `/equipment/${eqIn.id}`, {
        data: {
          serial_no: eqIn.serial_no,
          terminal_no: null,
          equipment_type: 'CM200',
          model: 'CM200-Audit',
          manufacturer: 'Vendor A',
          distributor: null,
          customer_id: customer.id,
          branch_id: null,
          station_id: otherB.id,
          equipment_status: 'IN_USE',
          service_status: 'IN_SERVICE',
          sla_level_id: null,
          contract_no: null,
          note: 'Relocated to OtherB',
        },
      });
      expect(moveRes.status()).toBe(200);

      // COORD at ParentA (now has 0 equipment in scope) reloads: eqIn disappears across all 3 equipment entities, customer still visible
      await withLiveServers(() => coordPage.reload());
      for (const entityLabel of ['Thiết bị', 'Module thiết bị', 'Liên hệ thiết bị']) {
        await coordPage.getByRole('combobox', { name: 'Thực thể', exact: true }).click();
        await coordPage.getByRole('option', { name: entityLabel, exact: true }).click();
        await coordPage.getByLabel('Mã đối tượng', { exact: true }).fill(String(eqIn.id));
        await coordPage.getByRole('button', { name: 'Lọc', exact: true }).click();
        await expect(coordPage.getByTestId('audit-table-total')).toContainText('0');
      }

      await coordPage.getByRole('button', { name: 'Xóa bộ lọc' }).click();
      const coordAfterMoveApiRes = await apiCall(
        coord.session,
        'GET',
        '/audit?page=1&page_size=50',
      );
      expect(coordAfterMoveApiRes.status()).toBe(200);
      const coordAfterMoveApi = (await coordAfterMoveApiRes.json()) as Page<AuditLogDto>;
      expect(coordAfterMoveApi.total).toBeGreaterThan(0);
      expect(coordAfterMoveApi.items.some((r) => r.entity === 'customer')).toBe(true);
      await expect(coordPage.getByTestId('audit-table-total')).toContainText(
        String(coordAfterMoveApi.total),
      );

      // User scoped to OtherB now sees eqIn's full history (equipment + module + contact)
      const otherBViewer = await loginWithPermissions({
        permissions: ['audit.view'],
        stationIds: [otherB.id],
      });
      const movedCheckRes = await apiCall(
        otherBViewer,
        'GET',
        `/audit?entity_id=${eqIn.id}&page=1&page_size=50`,
      );
      expect(movedCheckRes.status()).toBe(200);
      const movedCheck = (await movedCheckRes.json()) as Page<AuditLogDto>;
      const movedEntities = new Set(movedCheck.items.map((r) => r.entity));
      expect(movedEntities.has('equipment')).toBe(true);
      expect(movedEntities.has('equipment_module')).toBe(true);
      expect(movedEntities.has('equipment_contact')).toBe(true);

      // 7. ADMIN sees full audit log including both eqIn and eqOut
      const adminPage = await adminSession.context.newPage();
      await adminPage.setViewportSize({ width: 1440, height: 900 });
      await withLiveServers(() => adminPage.goto('/nhat-ky'));
      const adminApiRes = await apiCall(adminSession, 'GET', '/audit?page=1&page_size=50');
      expect(adminApiRes.status()).toBe(200);
      const adminApi = (await adminApiRes.json()) as Page<AuditLogDto>;
      await expect(adminPage.getByTestId('audit-table-total')).toContainText(
        String(adminApi.total),
      );
      expect(adminApi.total).toBeGreaterThan(coordAfterMoveApi.total);
    } finally {
      await coord.session.context.close();
      await eng.session.context.close();
    }
  });

  test('masks email-shaped username without user.manage, enforces date range validation, persists & resets column/filter preferences, switches vi/en, and has zero overflow across viewports', async ({
    adminSession,
    apiCall,
    loginWithPermissions,
    withLiveServers,
  }) => {
    const suffix = randomBytes(3).toString('hex');
    const emailUsername = `masked.${suffix}@example.com`;
    const plainUsername = `plain.user.${suffix}`;

    const station = await createStation(apiCall, adminSession, {
      name: `Tram Pref ${suffix}`,
      type: 'OPT',
      parent_id: null,
    });

    const emailUserRes = await apiCall(adminSession, 'POST', '/users', {
      data: {
        username: emailUsername,
        full_name: `Email User ${suffix}`,
        email: `email.${suffix}@example.com`,
        phone: '0900000222',
        locale: 'vi',
        role_codes: ['ENG'],
        station_ids: [station.id],
        all_stations: false,
      },
    });
    expect(emailUserRes.status()).toBe(201);
    const emailUser = (await emailUserRes.json()) as CreateUserResponse;

    const plainUserRes = await apiCall(adminSession, 'POST', '/users', {
      data: {
        username: plainUsername,
        full_name: `Plain User ${suffix}`,
        email: null,
        phone: null,
        locale: 'vi',
        role_codes: ['ENG'],
        station_ids: [station.id],
        all_stations: false,
      },
    });
    expect(plainUserRes.status()).toBe(201);
    const plainUser = (await plainUserRes.json()) as CreateUserResponse;

    // 1. User with audit.view ONLY (no user.manage, no audit.view_auth)
    const auditOnly = await loginWithPermissions({
      permissions: ['audit.view'],
      allStations: true,
    });

    const page = await auditOnly.context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await withLiveServers(() => page.goto('/nhat-ky'));
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Nhật ký thao tác');

    // Filter to emailUser -> username is masked as ***, real email username never appears
    await page.getByRole('combobox', { name: 'Thực thể', exact: true }).click();
    await expect(page.getByRole('option', { name: 'Xác thực', exact: true })).toHaveCount(0);
    await page.getByRole('option', { name: 'Người dùng', exact: true }).click();

    await page.getByLabel('Mã đối tượng', { exact: true }).fill(String(emailUser.user.id));
    await page.getByRole('button', { name: 'Lọc', exact: true }).click();

    const usernameRow = page.locator('tr[data-testid="audit-log-row"]', { hasText: 'username' });
    await expect(usernameRow).toBeVisible();
    await expect(usernameRow).toContainText('***');
    await expect(usernameRow).toContainText('—');
    await expect(page.locator('table')).not.toContainText(emailUsername);

    // Filter to plainUser -> non-email username is NOT masked
    await page.getByLabel('Mã đối tượng', { exact: true }).fill(String(plainUser.user.id));
    await page.getByRole('button', { name: 'Lọc', exact: true }).click();
    const plainUsernameRow = page.locator('tr[data-testid="audit-log-row"]', {
      hasText: 'username',
    });
    await expect(plainUsernameRow).toContainText(plainUsername);

    // 2. Date range validation: inverted range & >366 days -> client-side AUDIT_RANGE_INVALID under `to`, no GET sent
    const currentToValue = await page.getByLabel('Đến ngày', { exact: true }).inputValue();
    const toDateObj = new Date(`${currentToValue}T00:00:00Z`);
    const invertedFrom = new Date(toDateObj.getTime() + 2 * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
    const over366From = new Date(toDateObj.getTime() - 366 * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);

    let auditRequestsDuringInvalid = 0;
    const countInvalidRequests = (req: { url: () => string }) => {
      if (new URL(req.url()).pathname === '/api/v1/audit') {
        auditRequestsDuringInvalid += 1;
      }
    };
    page.on('request', countInvalidRequests);
    await page.getByLabel('Từ ngày', { exact: true }).fill(invertedFrom);
    await expect(page.getByText('Khoảng thời gian tra cứu nhật ký không hợp lệ.')).toBeVisible();
    await page.getByLabel('Từ ngày', { exact: true }).fill(over366From);
    await expect(page.getByText('Khoảng thời gian tra cứu nhật ký không hợp lệ.')).toBeVisible();
    expect(auditRequestsDuringInvalid).toBe(0);
    page.off('request', countInvalidRequests);

    // Also verify direct API 422 AUDIT_RANGE_INVALID & 400 non-existent date
    const api422 = await apiCall(auditOnly, 'GET', '/audit?from=2026-12-19&to=2026-12-01');
    expect(api422.status()).toBe(422);
    const api400 = await apiCall(auditOnly, 'GET', '/audit?from=2026-02-30');
    expect(api400.status()).toBe(400);

    // Clear filters back to valid default range
    await page.getByRole('button', { name: 'Xóa bộ lọc' }).click();
    await expect(page.getByTestId('audit-table-total')).toBeVisible();

    // 3. Save columns + allowed filter (`entity: 'user'`) -> reload persists -> reset clears
    await page.getByRole('combobox', { name: 'Thực thể', exact: true }).click();
    await page.getByRole('option', { name: 'Người dùng', exact: true }).click();

    await page.getByRole('button', { name: 'Cột hiển thị' }).click();
    const modal = page.getByRole('dialog');
    await expect(modal).toBeVisible();
    await expectNoOverflowInPageAndDialogs(page);

    await modal.getByLabel('Nguồn', { exact: true }).uncheck();
    await modal.getByLabel('Trường', { exact: true }).uncheck();

    const putReqPromise = page.waitForRequest(
      (req) => req.method() === 'PUT' && new URL(req.url()).pathname === '/api/v1/me/preferences',
    );
    await modal.getByRole('button', { name: 'Lưu tùy chọn' }).click();
    const putReq = await putReqPromise;
    const putPayload = putReq.postDataJSON() as Record<string, unknown>;
    expect(putPayload['screen_code']).toBe('AD-05');
    expect(putPayload['filters_json']).toEqual({ entity: 'user' });
    expect(putPayload['columns_json']).not.toContain('source');
    expect(putPayload['columns_json']).not.toContain('field');

    await expect(modal).toBeHidden();
    await expect(page.getByRole('columnheader', { name: 'Nguồn' })).toHaveCount(0);
    await expect(page.getByRole('columnheader', { name: 'Trường' })).toHaveCount(0);

    // Reload -> saved columns & entity filter persist
    await withLiveServers(() => page.reload());
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Nhật ký thao tác');
    await expect(page.getByTestId('audit-table-total')).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Nguồn' })).toHaveCount(0);
    await expect(page.getByRole('columnheader', { name: 'Trường' })).toHaveCount(0);
    await expect(page.getByRole('combobox', { name: 'Thực thể', exact: true })).toHaveValue(
      'Người dùng',
    );

    // Reset preferences -> all 8 columns return & filter cleared
    await page.getByRole('button', { name: 'Cột hiển thị' }).click();
    await expect(modal).toBeVisible();
    await modal.getByRole('button', { name: 'Đặt lại mặc định' }).click();
    await expect(modal).toBeHidden();
    await expect(page.getByRole('columnheader', { name: 'Nguồn' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Trường' })).toBeVisible();

    // 4. Responsive overflow checks across 1440x900, 1280x800, 390x844, 360x740 + mobile touch targets
    for (const vp of [
      { width: 1440, height: 900 },
      { width: 1280, height: 800 },
      { width: 390, height: 844 },
      { width: 360, height: 740 },
    ]) {
      await page.setViewportSize(vp);
      await expectNoOverflowInPageAndDialogs(page);
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await expectTouchTarget(page.getByRole('button', { name: 'Cột hiển thị' }), 48);
    await expectTouchTarget(page.getByRole('button', { name: 'Lọc', exact: true }), 48);
    await page.getByRole('button', { name: 'Cột hiển thị' }).click();
    await expect(modal).toBeVisible();
    await expectNoOverflowInPageAndDialogs(page);
    await modal.getByRole('button', { name: 'Đóng' }).click();

    // 5. ADMIN with user.manage + audit.view_auth sees unmasked emailUsername and auth option + English UI
    const adminPage = await adminSession.context.newPage();
    await adminPage.setViewportSize({ width: 1440, height: 900 });
    await withLiveServers(() => adminPage.goto('/nhat-ky'));
    await adminPage.getByRole('combobox', { name: 'Thực thể', exact: true }).click();
    await expect(adminPage.getByRole('option', { name: 'Xác thực', exact: true })).toBeVisible();
    await adminPage.getByRole('option', { name: 'Người dùng', exact: true }).click();
    await adminPage.getByLabel('Mã đối tượng', { exact: true }).fill(String(emailUser.user.id));
    await adminPage.getByRole('button', { name: 'Lọc', exact: true }).click();
    await expect(
      adminPage.locator('tr[data-testid="audit-log-row"]', { hasText: 'username' }),
    ).toContainText(emailUsername);

    // Switch ADMIN profile locale to EN and verify English AD-05 labels & zero overflow
    const enRes = await apiCall(adminSession, 'PUT', '/me', {
      data: {
        full_name: adminSession.me.full_name,
        email: adminSession.me.email,
        phone: adminSession.me.phone,
        locale: 'en',
      },
    });
    expect(enRes.status()).toBe(200);
    await withLiveServers(() => adminPage.reload());
    await expect(adminPage.getByRole('heading', { level: 1 })).toHaveText('Audit log');
    await expect(adminPage.getByRole('button', { name: 'Visible columns' })).toBeVisible();
    await expectNoOverflowInPageAndDialogs(adminPage);
    await adminPage.setViewportSize({ width: 390, height: 844 });
    await expectNoOverflowInPageAndDialogs(adminPage);
  });
});
