import { randomBytes, randomInt } from 'node:crypto';
import type { Page as PwPage } from '@playwright/test';
import type { AuditLogDto, CreateUserResponse, Page } from '@vpm/shared';
import { expectInViewport, expectNoOverflowInPageAndDialogs, expectTouchTarget } from '../helpers';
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

async function expectUiMatchesApiPage(
  page: PwPage,
  apiPage: Page<AuditLogDto>,
  locale: 'vi' | 'en' = 'vi',
): Promise<void> {
  const expectedTotalText =
    locale === 'vi' ? `Tổng ${apiPage.total} bản ghi` : `Total ${apiPage.total} records`;
  await expect(page.getByTestId('audit-table-total')).toHaveText(expectedTotalText);

  const expectedIds = apiPage.items.map((item) => item.id);
  await expect
    .poll(async () =>
      page
        .getByTestId('audit-log-row')
        .evaluateAll((rows) => rows.map((el) => Number(el.getAttribute('data-audit-id')))),
    )
    .toEqual(expectedIds);
}

async function readRowValueCells(
  page: PwPage,
  auditId: number,
): Promise<{ oldVal: string; newVal: string }> {
  const row = page.locator(`tr[data-testid="audit-log-row"][data-audit-id="${auditId}"]`);
  await expect(row).toBeVisible();
  const oldVal = (await row.locator('td[data-audit-col="old_value"]').innerText()).trim();
  const newVal = (await row.locator('td[data-audit-col="new_value"]').innerText()).trim();
  return { oldVal, newVal };
}

test.describe('Real API E2E — AD-05 Audit Log & List Preferences', () => {
  test('enforces station scope (child station, relocation, empty-equipment COORD), ADMIN full view, ENG 403, sticky desktop header, exact pagination, and zero /users calls under COORD', async ({
    browser,
    adminSession,
    apiCall,
    loginSession,
    loginWithPermissions,
    withLiveServers,
  }) => {
    const suffix = randomBytes(3).toString('hex');
    const sampleBios = `bios-${randomBytes(8).toString('hex')}`;
    const priceInitial = 510_000 + randomInt(1, 8_000);
    const priceUpdated = 620_000 + randomInt(1, 8_000);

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

    // 2. Create customer, contact, equipment in OtherB (first so eqIn gets a distinct id), and equipment in ChildA1 with randomized sensitive price/BIOS
    const customer = await createCustomer(apiCall, adminSession, `Ngan hang Audit ${suffix}`);
    const contact = await createContact(apiCall, adminSession, customer.id, `Lien he A ${suffix}`);

    const eqOut = await createEquipment(apiCall, adminSession, {
      serial_no: `SN-OUT-${suffix}`,
      customer_id: customer.id,
      station_id: otherB.id,
      list_price: 910_000 + randomInt(1, 5_000),
    });
    const eqIn = await createEquipment(apiCall, adminSession, {
      serial_no: `SN-IN-${suffix}`,
      customer_id: customer.id,
      station_id: childA1.id,
      list_price: priceInitial,
      bios_password: sampleBios,
    });

    // Update eqIn price so list_price has both non-null old_value and non-null new_value
    const priceUpdateRes = await apiCall(adminSession, 'PUT', `/equipment/${eqIn.id}`, {
      data: {
        serial_no: eqIn.serial_no,
        terminal_no: null,
        equipment_type: 'CM200',
        model: 'CM200-Audit',
        manufacturer: 'Vendor A',
        distributor: null,
        customer_id: customer.id,
        branch_id: null,
        station_id: childA1.id,
        equipment_status: 'IN_USE',
        service_status: 'IN_SERVICE',
        sla_level_id: null,
        contract_no: null,
        note: 'Audit e2e equipment price update',
        list_price: priceUpdated,
        sales_price: priceUpdated + 1000,
        settlement_price: priceUpdated - 500,
        cost_price: priceUpdated - 1000,
      },
    });
    expect(priceUpdateRes.status()).toBe(200);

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

      // Exact comparison of Page 1 total & ordered IDs against API
      const coordApiP1Res = await apiCall(coord.session, 'GET', '/audit?page=1&page_size=50');
      expect(coordApiP1Res.status()).toBe(200);
      const coordApiP1 = (await coordApiP1Res.json()) as Page<AuditLogDto>;
      expect(coordApiP1.total).toBeGreaterThan(50);
      await expectUiMatchesApiPage(coordPage, coordApiP1);

      // Review #7: verify desktop table header stays pinned inside viewport when scrolling table container
      const scrollBox = coordPage.getByTestId('audit-table-desktop');
      const headerCell = coordPage.getByRole('columnheader', { name: 'Thời điểm' });
      await expectInViewport(coordPage, headerCell);
      const initialHeaderBox = await headerCell.boundingBox();
      expect(initialHeaderBox).not.toBeNull();
      const didScroll = await scrollBox.evaluate((el) => {
        if (el.scrollHeight <= el.clientHeight) {
          return false;
        }
        el.scrollTop = 300;
        return el.scrollTop > 0;
      });
      expect(didScroll, 'Desktop audit table scroll container must be vertically scrollable').toBe(
        true,
      );
      await expectInViewport(coordPage, headerCell);
      const afterScrollHeaderBox = await headerCell.boundingBox();
      expect(afterScrollHeaderBox).not.toBeNull();
      expect(Math.abs((afterScrollHeaderBox?.y ?? 0) - (initialHeaderBox?.y ?? 0))).toBeLessThan(2);

      // Navigate to Page 2 and verify exact total & ordered IDs against API
      await coordPage.getByRole('button', { name: 'Trang 2' }).click();
      const coordApiP2Res = await apiCall(coord.session, 'GET', '/audit?page=2&page_size=50');
      expect(coordApiP2Res.status()).toBe(200);
      const coordApiP2 = (await coordApiP2Res.json()) as Page<AuditLogDto>;
      await expectUiMatchesApiPage(coordPage, coordApiP2);

      // Filter by entity_id = eqIn.id -> exact match of total & IDs; sees equipment, equipment_module, equipment_contact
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
      await expectUiMatchesApiPage(coordPage, eqInApi);

      // Review #10: cell-by-cell price masking + zero-leak boolean checks (never pass secrets to expect())
      const eqInTableText = await coordPage.locator('table').innerText();
      const sensitiveLeakedToCoord =
        eqInTableText.includes(sampleBios) ||
        eqInTableText.includes(String(priceInitial)) ||
        eqInTableText.includes(String(priceUpdated));
      expect(
        sensitiveLeakedToCoord,
        'COORD must never see unmasked equipment BIOS password or prices in AD-05',
      ).toBe(false);

      const listPriceRows = eqInApi.items.filter(
        (r) => r.entity === 'equipment' && r.field === 'list_price',
      );
      const listPriceUpdateRow = listPriceRows.find((r) => r.old_value !== null);
      const listPriceCreateRow = listPriceRows.find((r) => r.old_value === null);
      expect(listPriceUpdateRow).toBeDefined();
      expect(listPriceCreateRow).toBeDefined();

      // Update row: both old_value and new_value masked as ***
      const coordUpdateCells = await readRowValueCells(coordPage, listPriceUpdateRow!.id);
      expect(coordUpdateCells.oldVal).toBe('***');
      expect(coordUpdateCells.newVal).toBe('***');
      // Create row: null stays "—", non-null price masked as ***
      const coordCreateCells = await readRowValueCells(coordPage, listPriceCreateRow!.id);
      expect(coordCreateCells.oldVal).toBe('—');
      expect(coordCreateCells.newVal).toBe('***');

      // Filter by out-of-scope eqOut.id with entity=equipment -> exact 0 records for COORD
      await coordPage.getByRole('combobox', { name: 'Thực thể', exact: true }).click();
      await coordPage.getByRole('option', { name: 'Thiết bị', exact: true }).click();
      await coordPage.getByLabel('Mã đối tượng', { exact: true }).fill(String(eqOut.id));
      await coordPage.getByRole('button', { name: 'Lọc', exact: true }).click();
      await expect(coordPage.getByTestId('audit-table-total')).toHaveText('Tổng 0 bản ghi');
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

      // COORD at ParentA (now has 0 equipment in scope) reloads: eqIn disappears across all 3 equipment entities
      await withLiveServers(() => coordPage.reload());
      for (const entityLabel of ['Thiết bị', 'Module thiết bị', 'Liên hệ thiết bị']) {
        await coordPage.getByRole('combobox', { name: 'Thực thể', exact: true }).click();
        await coordPage.getByRole('option', { name: entityLabel, exact: true }).click();
        await coordPage.getByLabel('Mã đối tượng', { exact: true }).fill(String(eqIn.id));
        await coordPage.getByRole('button', { name: 'Lọc', exact: true }).click();
        await expect(coordPage.getByTestId('audit-table-total')).toHaveText('Tổng 0 bản ghi');
      }

      // Clearing filters shows exact non-equipment total & IDs matching API (customer visible, zero equipment rows)
      await coordPage.getByRole('button', { name: 'Xóa bộ lọc', exact: true }).first().click();
      const coordAfterMoveApiRes = await apiCall(
        coord.session,
        'GET',
        '/audit?page=1&page_size=50',
      );
      expect(coordAfterMoveApiRes.status()).toBe(200);
      const coordAfterMoveApi = (await coordAfterMoveApiRes.json()) as Page<AuditLogDto>;
      expect(coordAfterMoveApi.total).toBeGreaterThan(0);
      expect(coordAfterMoveApi.items.some((r) => r.entity === 'customer')).toBe(true);
      expect(
        coordAfterMoveApi.items.some((r) =>
          ['equipment', 'equipment_module', 'equipment_contact'].includes(r.entity),
        ),
      ).toBe(false);
      await expectUiMatchesApiPage(coordPage, coordAfterMoveApi);

      // User scoped to OtherB opens AD-05 UI and sees eqIn's complete relocated history matching API exactly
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

      const otherBPage = await otherBViewer.context.newPage();
      await otherBPage.setViewportSize({ width: 1440, height: 900 });
      await withLiveServers(() => otherBPage.goto('/nhat-ky'));
      await otherBPage.getByLabel('Mã đối tượng', { exact: true }).fill(String(eqIn.id));
      await otherBPage.getByRole('button', { name: 'Lọc', exact: true }).click();
      await expectUiMatchesApiPage(otherBPage, movedCheck);

      // 7. ADMIN opens AD-05 UI: sees exact total & IDs matching API, sees both eqIn and eqOut, and sees unmasked WEB prices
      const adminPage = await adminSession.context.newPage();
      await adminPage.setViewportSize({ width: 1440, height: 900 });
      await withLiveServers(() => adminPage.goto('/nhat-ky'));
      const adminApiP1Res = await apiCall(adminSession, 'GET', '/audit?page=1&page_size=50');
      expect(adminApiP1Res.status()).toBe(200);
      const adminApiP1 = (await adminApiP1Res.json()) as Page<AuditLogDto>;
      expect(adminApiP1.total).toBeGreaterThan(coordAfterMoveApi.total);
      await expectUiMatchesApiPage(adminPage, adminApiP1);

      // ADMIN sees eqOut
      const adminEqOutRes = await apiCall(
        adminSession,
        'GET',
        `/audit?entity=equipment&entity_id=${eqOut.id}&page=1&page_size=50`,
      );
      expect(adminEqOutRes.status()).toBe(200);
      const adminEqOut = (await adminEqOutRes.json()) as Page<AuditLogDto>;
      expect(adminEqOut.total).toBeGreaterThan(0);
      await adminPage.getByRole('combobox', { name: 'Thực thể', exact: true }).click();
      await adminPage.getByRole('option', { name: 'Thiết bị', exact: true }).click();
      await adminPage.getByLabel('Mã đối tượng', { exact: true }).fill(String(eqOut.id));
      await adminPage.getByRole('button', { name: 'Lọc', exact: true }).click();
      await expectUiMatchesApiPage(adminPage, adminEqOut);

      // ADMIN WEB (with equipment.view_sensitive) sees unmasked eqIn list_price on both old_value and new_value
      const adminEqInRes = await apiCall(
        adminSession,
        'GET',
        `/audit?entity=equipment&entity_id=${eqIn.id}&page=1&page_size=50`,
      );
      expect(adminEqInRes.status()).toBe(200);
      const adminEqIn = (await adminEqInRes.json()) as Page<AuditLogDto>;
      await adminPage.getByLabel('Mã đối tượng', { exact: true }).fill(String(eqIn.id));
      await adminPage.getByRole('button', { name: 'Lọc', exact: true }).click();
      await expectUiMatchesApiPage(adminPage, adminEqIn);

      const adminPriceCells = await readRowValueCells(adminPage, listPriceUpdateRow!.id);
      const adminSeesRealPrices =
        adminPriceCells.oldVal.startsWith(String(priceInitial)) &&
        adminPriceCells.newVal.startsWith(String(priceUpdated));
      expect(
        adminSeesRealPrices,
        'ADMIN WEB with equipment.view_sensitive must see unmasked old/new equipment prices',
      ).toBe(true);
    } finally {
      await coord.session.context.close();
      await eng.session.context.close();
    }
  });

  test('masks email-shaped username & user email cell-by-cell without user.manage, enforces date validation, persists & resets preferences, checks >=48px touch targets on 390/360, and switches vi/en', async ({
    adminSession,
    apiCall,
    loginWithPermissions,
    withLiveServers,
  }) => {
    const suffix = randomBytes(4).toString('hex');
    const emailUsername = `masked.${suffix}@example.com`;
    const initialEmail = `first.${suffix}@example.com`;
    const updatedEmail = `second.${suffix}@example.com`;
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
        email: initialEmail,
        phone: '0900000222',
        locale: 'vi',
        role_codes: ['ENG'],
        station_ids: [station.id],
        all_stations: false,
      },
    });
    expect(emailUserRes.status()).toBe(201);
    const emailUser = (await emailUserRes.json()) as CreateUserResponse;

    // Update emailUser's email so user.email has both non-null old_value and non-null new_value
    const emailUpdateRes = await apiCall(adminSession, 'PUT', `/users/${emailUser.user.id}`, {
      data: {
        full_name: `Email User ${suffix}`,
        email: updatedEmail,
        phone: '0900000222',
        locale: 'vi',
        role_codes: ['ENG'],
        station_ids: [station.id],
        all_stations: false,
        locked: false,
      },
    });
    expect(emailUpdateRes.status()).toBe(200);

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

    // Filter to emailUser -> verify cell-by-cell masking for username (null -> ***) and email (*** -> ***)
    await page.getByRole('combobox', { name: 'Thực thể', exact: true }).click();
    await expect(page.getByRole('option', { name: 'Xác thực', exact: true })).toHaveCount(0);
    await page.getByRole('option', { name: 'Người dùng', exact: true }).click();

    await page.getByLabel('Mã đối tượng', { exact: true }).fill(String(emailUser.user.id));
    await page.getByRole('button', { name: 'Lọc', exact: true }).click();

    const emailUserAuditRes = await apiCall(
      auditOnly,
      'GET',
      `/audit?entity=user&entity_id=${emailUser.user.id}&page=1&page_size=50`,
    );
    expect(emailUserAuditRes.status()).toBe(200);
    const emailUserAudit = (await emailUserAuditRes.json()) as Page<AuditLogDto>;
    await expectUiMatchesApiPage(page, emailUserAudit);

    const emailUserTableText = await page.locator('table').innerText();
    const piiLeaked =
      emailUserTableText.includes(emailUsername) ||
      emailUserTableText.includes(initialEmail) ||
      emailUserTableText.includes(updatedEmail);
    expect(
      piiLeaked,
      'User without user.manage must never see unmasked email-shaped username or email',
    ).toBe(false);

    const usernameRowDto = emailUserAudit.items.find((r) => r.field === 'username');
    const emailUpdateRowDto = emailUserAudit.items.find(
      (r) => r.field === 'email' && r.old_value !== null,
    );
    expect(usernameRowDto).toBeDefined();
    expect(emailUpdateRowDto).toBeDefined();

    const usernameCells = await readRowValueCells(page, usernameRowDto!.id);
    expect(usernameCells.oldVal).toBe('—');
    expect(usernameCells.newVal).toBe('***');

    const emailUpdateCells = await readRowValueCells(page, emailUpdateRowDto!.id);
    expect(emailUpdateCells.oldVal).toBe('***');
    expect(emailUpdateCells.newVal).toBe('***');

    // Filter to plainUser -> non-email username is NOT masked (old_value="—", new_value=plainUsername)
    const plainAuditRes = await apiCall(
      auditOnly,
      'GET',
      `/audit?entity=user&entity_id=${plainUser.user.id}&page=1&page_size=50`,
    );
    expect(plainAuditRes.status()).toBe(200);
    const plainAudit = (await plainAuditRes.json()) as Page<AuditLogDto>;
    await page.getByLabel('Mã đối tượng', { exact: true }).fill(String(plainUser.user.id));
    await page.getByRole('button', { name: 'Lọc', exact: true }).click();
    await expectUiMatchesApiPage(page, plainAudit);

    const plainUsernameRowDto = plainAudit.items.find((r) => r.field === 'username');
    expect(plainUsernameRowDto).toBeDefined();
    const plainCells = await readRowValueCells(page, plainUsernameRowDto!.id);
    expect(plainCells.oldVal).toBe('—');
    expect(plainCells.newVal).toBe(plainUsername);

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
    await page.getByRole('button', { name: 'Xóa bộ lọc', exact: true }).click();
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

    // Review #8: Verify >= 48x48 touch targets for Select clear button, filter buttons, AND modal checkboxes at BOTH 390x844 and 360x740
    for (const mobileVp of [
      { width: 390, height: 844 },
      { width: 360, height: 740 },
    ]) {
      await page.setViewportSize(mobileVp);
      await expectNoOverflowInPageAndDialogs(page);

      await expectTouchTarget(page.getByRole('button', { name: 'Xóa bộ lọc thực thể' }), 48);
      await expectTouchTarget(page.getByRole('button', { name: 'Cột hiển thị' }), 48);
      await expectTouchTarget(page.getByRole('button', { name: 'Lọc', exact: true }), 48);

      await page.getByRole('button', { name: 'Cột hiển thị' }).click();
      await expect(modal).toBeVisible();
      await expectNoOverflowInPageAndDialogs(page);
      await expectTouchTarget(modal.getByRole('button', { name: 'Lưu tùy chọn' }), 48);
      await expectTouchTarget(modal.getByRole('button', { name: 'Đặt lại mặc định' }), 48);
      await expectTouchTarget(modal.getByRole('button', { name: 'Đóng' }), 48);

      const checkboxLabels = modal.locator('label');
      const labelCount = await checkboxLabels.count();
      expect(labelCount).toBe(8);
      for (let i = 0; i < labelCount; i += 1) {
        await expectTouchTarget(checkboxLabels.nth(i), 48);
      }

      await modal.getByRole('button', { name: 'Đóng' }).click();
      await expect(modal).toBeHidden();
    }

    // Reset preferences on desktop -> all 8 columns return & filter cleared
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('button', { name: 'Cột hiển thị' }).click();
    await expect(modal).toBeVisible();
    await modal.getByRole('button', { name: 'Đặt lại mặc định' }).click();
    await expect(modal).toBeHidden();
    await expect(page.getByRole('columnheader', { name: 'Nguồn' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Trường' })).toBeVisible();

    // Check 1280x800 as well
    await page.setViewportSize({ width: 1280, height: 800 });
    await expectNoOverflowInPageAndDialogs(page);

    // 5. ADMIN with user.manage + audit.view_auth sees unmasked emailUsername & user.email (both sides) + auth option + English UI
    const adminPage = await adminSession.context.newPage();
    await adminPage.setViewportSize({ width: 1440, height: 900 });
    await withLiveServers(() => adminPage.goto('/nhat-ky'));
    await adminPage.getByRole('combobox', { name: 'Thực thể', exact: true }).click();
    await expect(adminPage.getByRole('option', { name: 'Xác thực', exact: true })).toBeVisible();
    await adminPage.getByRole('option', { name: 'Người dùng', exact: true }).click();
    await adminPage.getByLabel('Mã đối tượng', { exact: true }).fill(String(emailUser.user.id));
    await adminPage.getByRole('button', { name: 'Lọc', exact: true }).click();

    const adminUserAuditRes = await apiCall(
      adminSession,
      'GET',
      `/audit?entity=user&entity_id=${emailUser.user.id}&page=1&page_size=50`,
    );
    expect(adminUserAuditRes.status()).toBe(200);
    const adminUserAudit = (await adminUserAuditRes.json()) as Page<AuditLogDto>;
    await expectUiMatchesApiPage(adminPage, adminUserAudit);

    const adminUsernameCells = await readRowValueCells(adminPage, usernameRowDto!.id);
    const adminEmailCells = await readRowValueCells(adminPage, emailUpdateRowDto!.id);
    const adminSeesUnmaskedUser =
      adminUsernameCells.oldVal === '—' &&
      adminUsernameCells.newVal === emailUsername &&
      adminEmailCells.oldVal === initialEmail &&
      adminEmailCells.newVal === updatedEmail;
    expect(
      adminSeesUnmaskedUser,
      'ADMIN with user.manage must see unmasked username and old/new email cells',
    ).toBe(true);

    // Switch ADMIN profile locale to EN and verify English AD-05 labels, clear button aria-label, & zero overflow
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
    await adminPage.getByRole('combobox', { name: 'Entity', exact: true }).click();
    await adminPage.getByRole('option', { name: 'User', exact: true }).click();
    await expect(adminPage.getByRole('button', { name: 'Clear entity filter' })).toBeVisible();
    await expectNoOverflowInPageAndDialogs(adminPage);
    await adminPage.setViewportSize({ width: 390, height: 844 });
    await expectTouchTarget(adminPage.getByRole('button', { name: 'Clear entity filter' }), 48);
    await expectNoOverflowInPageAndDialogs(adminPage);
  });
});
