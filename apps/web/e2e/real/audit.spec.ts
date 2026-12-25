import { randomBytes, randomInt } from 'node:crypto';
import type { APIResponse, Page as PwPage } from '@playwright/test';
import type { HttpMethod } from '@vpm/api-client';
import type {
  AuditLogDto,
  CreateUserResponse,
  CustomerDto,
  EquipmentDetailDto,
  Page,
} from '@vpm/shared';
import { expectInViewport, expectNoOverflowInPageAndDialogs, expectTouchTarget } from '../helpers';
import {
  buildMinimalTextXlsx,
  createAndLoginRoleUser,
  createContact,
  createCustomer,
  createEquipment,
  createStation,
} from './audit.fixture';
import { expect, test, type ApiCallOptions, type RealSession } from './fixture';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const PAGE_SIZE = 50;

type ApiCallFn = (
  session: RealSession,
  method: HttpMethod,
  path: string,
  options?: ApiCallOptions,
) => Promise<APIResponse>;

interface AllAuditPagesResult {
  total: number;
  pages: Page<AuditLogDto>[];
  allItems: AuditLogDto[];
  allIds: number[];
}

async function fetchAllAuditPages(
  apiCall: ApiCallFn,
  session: RealSession,
  queryPrefix = '',
): Promise<AllAuditPagesResult> {
  const sep = queryPrefix.length > 0 ? '&' : '';
  const pages: Page<AuditLogDto>[] = [];
  const allItems: AuditLogDto[] = [];
  let total = 0;

  for (let pageNum = 1; pageNum <= Math.max(1, Math.ceil(total / PAGE_SIZE)); pageNum += 1) {
    const res = await apiCall(
      session,
      'GET',
      `/audit?${queryPrefix}${sep}page=${pageNum}&page_size=${PAGE_SIZE}`,
    );
    expect(res.status()).toBe(200);
    const body = (await res.json()) as Page<AuditLogDto>;
    if (pageNum === 1) {
      total = body.total;
    } else {
      expect(body.total).toBe(total);
    }
    const expectedPageSize = Math.min(PAGE_SIZE, total - (pageNum - 1) * PAGE_SIZE);
    expect(body.items.length, 'Số dòng API trên trang khớp total và page_size').toBe(
      expectedPageSize,
    );
    pages.push(body);
    allItems.push(...body.items);
  }

  const allIds = allItems.map((item) => item.id);
  expect(allIds.length, 'Số dòng API khớp total').toBe(total);
  expect(new Set(allIds).size, 'API trả đủ ID duy nhất').toBe(total);
  return {
    total,
    pages,
    allItems,
    allIds,
  };
}

function countMissingIds(expected: Iterable<number>, actual: ReadonlySet<number>): number {
  return [...expected].filter((id) => !actual.has(id)).length;
}

async function expectUiMatchesApiPage(
  page: PwPage,
  apiPage: Page<AuditLogDto>,
  locale: 'vi' | 'en' = 'vi',
): Promise<number[]> {
  const expectedTotalText =
    locale === 'vi' ? `Tổng ${apiPage.total} bản ghi` : `Total ${apiPage.total} records`;
  await expect(page.getByTestId('audit-table-total')).toHaveText(expectedTotalText);

  const expectedIds = apiPage.items.map((item) => item.id);
  let renderedIds: number[] = [];
  await expect
    .poll(
      async () => {
        renderedIds = await page
          .getByTestId('audit-log-row')
          .evaluateAll((rows) => rows.map((el) => Number(el.getAttribute('data-audit-id'))));
        return (
          renderedIds.length === expectedIds.length &&
          renderedIds.every((id, index) => id === expectedIds[index])
        );
      },
      { message: 'ID giao diện khớp thứ tự ID API trên trang' },
    )
    .toBe(true);
  return renderedIds;
}

async function expectUiMatchesAllPages(
  page: PwPage,
  allData: AllAuditPagesResult,
  locale: 'vi' | 'en' = 'vi',
): Promise<number[]> {
  const collectedIds: number[] = [];
  for (let i = 0; i < allData.pages.length; i += 1) {
    if (i > 0) {
      const pageBtnName = locale === 'vi' ? `Trang ${i + 1}` : `Page ${i + 1}`;
      await page.getByRole('button', { name: pageBtnName, exact: true }).click();
    }
    const pageIds = await expectUiMatchesApiPage(page, allData.pages[i]!, locale);
    collectedIds.push(...pageIds);
  }
  const uiIds = new Set(collectedIds);
  const apiIds = new Set(allData.allIds);
  expect(collectedIds.length, 'Số dòng giao diện khớp total').toBe(allData.total);
  expect(uiIds.size, 'Giao diện có đủ ID duy nhất').toBe(allData.total);
  expect(countMissingIds(apiIds, uiIds), 'Giao diện thiếu ID so với API').toBe(0);
  expect(countMissingIds(uiIds, apiIds), 'Giao diện thừa ID so với API').toBe(0);
  return collectedIds;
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
  test('enforces station scope (child station, full relocation history across all pages, empty-equipment COORD, ADMIN full view across all pages), ENG 403, sticky desktop header, and zero /users calls under COORD', async ({
    browser,
    adminSession,
    apiCall,
    loginSession,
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
        base_version: eqIn.version,
      },
    });
    expect(priceUpdateRes.status()).toBe(200);
    const eqInVersion = ((await priceUpdateRes.json()) as EquipmentDetailDto).version;

    // Link contact -> equipment_contact audit row
    const linkRes = await apiCall(adminSession, 'PUT', `/equipment/${eqIn.id}/contacts`, {
      data: { contact_ids: [contact.id], base_contact_ids: [] },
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
    let customerVersion = customer.version;
    for (let i = 1; i <= 12; i += 1) {
      const updRes = await apiCall(adminSession, 'PUT', `/customers/${customer.id}`, {
        data: {
          name: `Ngan hang Audit ${suffix} v${i}`,
          alias: `ALIAS-${i}`,
          register_address: `So ${i} Duong Mau, Ha Noi`,
          email: `bank.audit.${i}@example.com`,
          level: i % 2 === 0 ? 'VIP' : 'MEDIUM',
          active: true,
          base_version: customerVersion,
        },
      });
      expect(updRes.status()).toBe(200);
      customerVersion = ((await updRes.json()) as CustomerDto).version;
    }

    // Snapshot COMPLETE pre-move equipment history IDs across ALL 3 entities (all pages) via ADMIN
    const preMoveEq = await fetchAllAuditPages(
      apiCall,
      adminSession,
      `entity=equipment&entity_id=${eqIn.id}`,
    );
    const preMoveMod = await fetchAllAuditPages(
      apiCall,
      adminSession,
      `entity=equipment_module&entity_id=${eqIn.id}`,
    );
    const preMoveContact = await fetchAllAuditPages(
      apiCall,
      adminSession,
      `entity=equipment_contact&entity_id=${eqIn.id}`,
    );
    expect(preMoveEq.total).toBeGreaterThan(0);
    expect(preMoveMod.total).toBeGreaterThan(0);
    expect(preMoveContact.total).toBeGreaterThan(0);
    const preMoveMachineIds = new Set<number>([
      ...preMoveEq.allIds,
      ...preMoveMod.allIds,
      ...preMoveContact.allIds,
    ]);

    const eqOutAll = await fetchAllAuditPages(
      apiCall,
      adminSession,
      `entity=equipment&entity_id=${eqOut.id}`,
    );
    expect(eqOutAll.total).toBeGreaterThan(0);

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
    const newStationCoord = await createAndLoginRoleUser(
      browser,
      apiCall,
      loginSession,
      adminSession,
      {
        username: `coord.new.audit.${suffix}`,
        fullName: `Dieu phoi tram moi ${suffix}`,
        roleCodes: ['COORD'],
        stationIds: [otherB.id],
      },
    );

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
      let usersCallsByCoord = 0;
      coordPage.on('request', (req) => {
        if (new URL(req.url()).pathname.startsWith('/api/v1/users')) {
          usersCallsByCoord += 1;
        }
      });

      await coordPage.setViewportSize({ width: 1440, height: 900 });
      await withLiveServers(() => coordPage.goto('/nhat-ky'));
      await expect(coordPage.getByRole('heading', { level: 1 })).toHaveText('Nhật ký thao tác');

      // Exact comparison of ALL pages for COORD at child station against API
      const coordAllBefore = await fetchAllAuditPages(apiCall, coord.session);
      expect(coordAllBefore.pages.length).toBeGreaterThanOrEqual(2);
      await expectUiMatchesApiPage(coordPage, coordAllBefore.pages[0]!);

      // Verify desktop table header stays pinned inside viewport when scrolling table container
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

      // Verify remaining pages (Page 2..N) for COORD
      await expectUiMatchesAllPages(coordPage, coordAllBefore);

      // Filter by entity_id = eqIn.id -> exact match of ALL pages; includes all preMoveMachineIds
      const eqInCoordAll = await fetchAllAuditPages(apiCall, coord.session, `entity_id=${eqIn.id}`);
      await coordPage.getByLabel('Mã đối tượng', { exact: true }).fill(String(eqIn.id));
      await coordPage.getByRole('button', { name: 'Lọc', exact: true }).click();
      const eqInCoordUiIds = new Set(await expectUiMatchesAllPages(coordPage, eqInCoordAll));
      expect(
        countMissingIds(preMoveMachineIds, eqInCoordUiIds),
        'Lịch sử máy đủ trước khi chuyển',
      ).toBe(0);

      // Round 2 #5: secret-safe cell-by-cell price masking (compare in memory, NEVER pass raw values into expect)
      const eqInTableText = await coordPage.locator('table').innerText();
      const sensitiveLeakedToCoord =
        eqInTableText.includes(sampleBios) ||
        eqInTableText.includes(String(priceInitial)) ||
        eqInTableText.includes(String(priceUpdated));
      expect(
        sensitiveLeakedToCoord,
        'COORD must never see unmasked equipment BIOS password or prices in AD-05',
      ).toBe(false);

      const listPriceRows = eqInCoordAll.allItems.filter(
        (r) => r.entity === 'equipment' && r.field === 'list_price',
      );
      const listPriceUpdateId = listPriceRows.find((r) => r.old_value !== null)?.id;
      const listPriceCreateId = listPriceRows.find((r) => r.old_value === null)?.id;
      expect(listPriceUpdateId !== undefined, 'Có dòng cập nhật giá thiết bị').toBe(true);
      expect(listPriceCreateId !== undefined, 'Có dòng tạo giá thiết bị').toBe(true);

      const coordUpdateCells = await readRowValueCells(coordPage, listPriceUpdateId!);
      const coordPriceMaskedBothSides =
        coordUpdateCells.oldVal === '***' && coordUpdateCells.newVal === '***';
      expect(
        coordPriceMaskedBothSides,
        'COORD must see *** on both old_value and new_value of updated equipment list_price',
      ).toBe(true);

      const coordCreateCells = await readRowValueCells(coordPage, listPriceCreateId!);
      const coordCreatePriceMasked =
        coordCreateCells.oldVal === '—' && coordCreateCells.newVal === '***';
      expect(
        coordCreatePriceMasked,
        'COORD must see dash (null) and *** on created equipment list_price',
      ).toBe(true);

      // Filter by out-of-scope eqOut.id with entity=equipment -> exact 0 records for COORD
      await coordPage.getByRole('combobox', { name: 'Thực thể', exact: true }).click();
      await coordPage.getByRole('option', { name: 'Thiết bị', exact: true }).click();
      await coordPage.getByLabel('Mã đối tượng', { exact: true }).fill(String(eqOut.id));
      await coordPage.getByRole('button', { name: 'Lọc', exact: true }).click();
      const outOfScopeAudit = await fetchAllAuditPages(
        apiCall,
        coord.session,
        `entity=equipment&entity_id=${eqOut.id}`,
      );
      expect(outOfScopeAudit.total, 'COORD không thấy nhật ký máy ngoài trạm').toBe(0);
      await expectUiMatchesAllPages(coordPage, outOfScopeAudit);
      expect(usersCallsByCoord).toBe(0);

      // 6. Relocate eqIn from ChildA1 to OtherB -> ENTIRE history follows machine to OtherB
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
          base_version: eqInVersion,
        },
      });
      expect(moveRes.status()).toBe(200);

      // Snapshot audit rows added by the relocation before performing other mutations.
      const postMoveEq = await fetchAllAuditPages(
        apiCall,
        adminSession,
        `entity=equipment&entity_id=${eqIn.id}`,
      );
      const moveRows = postMoveEq.allItems.filter((row) => !preMoveMachineIds.has(row.id));
      const moveIds = new Set(moveRows.map((row) => row.id));
      expect(
        moveRows.some((row) => row.field === 'station_id'),
        'Thao tác chuyển máy sinh dòng đổi trạm',
      ).toBe(true);

      // COORD at ParentA (now has 0 equipment in scope) reloads: 0 rows for eqIn across all 3 equipment entities
      await withLiveServers(() => coordPage.reload());
      for (const [entity, entityLabel] of [
        ['equipment', 'Thiết bị'],
        ['equipment_module', 'Module thiết bị'],
        ['equipment_contact', 'Liên hệ thiết bị'],
      ]) {
        await coordPage.getByRole('combobox', { name: 'Thực thể', exact: true }).click();
        await coordPage.getByRole('option', { name: entityLabel, exact: true }).click();
        await coordPage.getByLabel('Mã đối tượng', { exact: true }).fill(String(eqIn.id));
        await coordPage.getByRole('button', { name: 'Lọc', exact: true }).click();
        const oldStationMachineAudit = await fetchAllAuditPages(
          apiCall,
          coord.session,
          `entity=${entity}&entity_id=${eqIn.id}`,
        );
        expect(
          oldStationMachineAudit.total,
          'Lọc theo thực thể máy ở trạm cũ trả tổng bằng 0',
        ).toBe(0);
        await expectUiMatchesAllPages(coordPage, oldStationMachineAudit);
      }

      // Clearing filters shows ALL pages matching API for empty-equipment COORD, and ZERO IDs from preMoveMachineIds appear anywhere
      await coordPage.getByRole('button', { name: 'Xóa bộ lọc', exact: true }).first().click();
      const coordAfterMoveAll = await fetchAllAuditPages(apiCall, coord.session);
      expect(coordAfterMoveAll.total).toBeGreaterThan(0);
      expect(coordAfterMoveAll.allItems.some((r) => r.entity === 'customer')).toBe(true);
      expect(
        coordAfterMoveAll.allItems.some((r) =>
          ['equipment', 'equipment_module', 'equipment_contact'].includes(r.entity),
        ),
      ).toBe(false);
      const coordAfterMoveUiIds = new Set(
        await expectUiMatchesAllPages(coordPage, coordAfterMoveAll),
      );
      const preMoveIdsAtOldStation = [...preMoveMachineIds].filter((id) =>
        coordAfterMoveUiIds.has(id),
      ).length;
      const moveIdsAtOldStation = [...moveIds].filter((id) => coordAfterMoveUiIds.has(id)).length;
      expect(preMoveIdsAtOldStation, 'Trạm cũ không còn lịch sử trước khi chuyển').toBe(0);
      expect(moveIdsAtOldStation, 'Trạm cũ không thấy các dòng do chuyển máy').toBe(0);

      // COORD at OtherB sees the full relocated history in both the full and filtered lists.
      const otherBAll = await fetchAllAuditPages(apiCall, newStationCoord.session);
      const otherBEqInAll = await fetchAllAuditPages(
        apiCall,
        newStationCoord.session,
        `entity_id=${eqIn.id}`,
      );
      const otherBPage = await newStationCoord.session.context.newPage();
      await otherBPage.setViewportSize({ width: 1440, height: 900 });
      await withLiveServers(() => otherBPage.goto('/nhat-ky'));
      const otherBAllUiIds = new Set(await expectUiMatchesAllPages(otherBPage, otherBAll));
      await otherBPage.getByLabel('Mã đối tượng', { exact: true }).fill(String(eqIn.id));
      await otherBPage.getByRole('button', { name: 'Lọc', exact: true }).click();
      const otherBFilteredUiIds = new Set(await expectUiMatchesAllPages(otherBPage, otherBEqInAll));
      for (const uiIds of [otherBAllUiIds, otherBFilteredUiIds]) {
        expect(
          countMissingIds(preMoveMachineIds, uiIds),
          'Trạm mới nhận đủ lịch sử trước khi chuyển',
        ).toBe(0);
        expect(countMissingIds(moveIds, uiIds), 'Trạm mới nhận đủ các dòng do chuyển máy').toBe(0);
      }

      // 7. ADMIN opens AD-05 UI: verifies ALL pages matching API, sees BOTH eqIn and eqOut histories, and sees exact unmasked WEB prices
      const adminPage = await adminSession.context.newPage();
      await adminPage.setViewportSize({ width: 1440, height: 900 });
      await withLiveServers(() => adminPage.goto('/nhat-ky'));
      const adminAll = await fetchAllAuditPages(apiCall, adminSession);
      expect(adminAll.total).toBeGreaterThan(coordAfterMoveAll.total);
      const adminUiIdSet = new Set(await expectUiMatchesAllPages(adminPage, adminAll));
      expect(
        countMissingIds(preMoveMachineIds, adminUiIdSet),
        'ADMIN thấy đủ lịch sử trước khi chuyển',
      ).toBe(0);
      expect(countMissingIds(moveIds, adminUiIdSet), 'ADMIN thấy đủ các dòng do chuyển máy').toBe(
        0,
      );
      expect(
        countMissingIds(eqOutAll.allIds, adminUiIdSet),
        'ADMIN thấy đủ lịch sử máy ngoài trạm cũ',
      ).toBe(0);

      // ADMIN WEB (with equipment.view_sensitive) sees exact unmasked eqIn list_price on both old_value and new_value
      const adminEqInAll = await fetchAllAuditPages(
        apiCall,
        adminSession,
        `entity=equipment&entity_id=${eqIn.id}`,
      );
      await adminPage.getByRole('combobox', { name: 'Thực thể', exact: true }).click();
      await adminPage.getByRole('option', { name: 'Thiết bị', exact: true }).click();
      await adminPage.getByLabel('Mã đối tượng', { exact: true }).fill(String(eqIn.id));
      await adminPage.getByRole('button', { name: 'Lọc', exact: true }).click();
      await expectUiMatchesAllPages(adminPage, adminEqInAll);

      const adminPriceCells = await readRowValueCells(adminPage, listPriceUpdateId!);
      const adminSeesExactPrices =
        adminPriceCells.oldVal === String(priceInitial) &&
        adminPriceCells.newVal === String(priceUpdated);
      expect(
        adminSeesExactPrices,
        'ADMIN WEB with equipment.view_sensitive must see exact unmasked old/new equipment prices',
      ).toBe(true);
    } finally {
      await coord.session.context.close();
      await eng.session.context.close();
      await newStationCoord.session.context.close();
    }
  });

  test('masks email-shaped username & user email cell-by-cell without user.manage (secret-safe boolean assertions), enforces date validation, persists & resets preferences, checks >=48px touch targets on 390/360, and switches vi/en', async ({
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
        base_version: emailUser.user.version,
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

    // Filter to emailUser -> verify cell-by-cell masking with secret-safe boolean assertions
    await page.getByRole('combobox', { name: 'Thực thể', exact: true }).click();
    await expect(page.getByRole('option', { name: 'Xác thực', exact: true })).toHaveCount(0);
    await page.getByRole('option', { name: 'Người dùng', exact: true }).click();

    await page.getByLabel('Mã đối tượng', { exact: true }).fill(String(emailUser.user.id));
    await page.getByRole('button', { name: 'Lọc', exact: true }).click();

    const emailUserAuditAll = await fetchAllAuditPages(
      apiCall,
      auditOnly,
      `entity=user&entity_id=${emailUser.user.id}`,
    );
    await expectUiMatchesAllPages(page, emailUserAuditAll);

    const emailUserTableText = await page.locator('table').innerText();
    const piiLeaked =
      emailUserTableText.includes(emailUsername) ||
      emailUserTableText.includes(initialEmail) ||
      emailUserTableText.includes(updatedEmail);
    expect(
      piiLeaked,
      'User without user.manage must never see unmasked email-shaped username or email',
    ).toBe(false);

    const usernameRowId = emailUserAuditAll.allItems.find((r) => r.field === 'username')?.id;
    const emailUpdateRowId = emailUserAuditAll.allItems.find(
      (r) => r.field === 'email' && r.old_value !== null,
    )?.id;
    expect(usernameRowId !== undefined, 'Có dòng tạo tên đăng nhập dạng email').toBe(true);
    expect(emailUpdateRowId !== undefined, 'Có dòng cập nhật email người dùng').toBe(true);

    const usernameCells = await readRowValueCells(page, usernameRowId!);
    const maskedUsernameOk = usernameCells.oldVal === '—' && usernameCells.newVal === '***';
    expect(
      maskedUsernameOk,
      'User without user.manage must see dash and *** on email-shaped username row',
    ).toBe(true);

    const emailUpdateCells = await readRowValueCells(page, emailUpdateRowId!);
    const maskedEmailBothSidesOk =
      emailUpdateCells.oldVal === '***' && emailUpdateCells.newVal === '***';
    expect(
      maskedEmailBothSidesOk,
      'User without user.manage must see *** on both old and new user email cells',
    ).toBe(true);

    // Filter to plainUser -> non-email username is NOT masked (old_value="—", new_value=plainUsername)
    const plainAuditAll = await fetchAllAuditPages(
      apiCall,
      auditOnly,
      `entity=user&entity_id=${plainUser.user.id}`,
    );
    await page.getByLabel('Mã đối tượng', { exact: true }).fill(String(plainUser.user.id));
    await page.getByRole('button', { name: 'Lọc', exact: true }).click();
    await expectUiMatchesAllPages(page, plainAuditAll);

    const plainUsernameRowId = plainAuditAll.allItems.find((r) => r.field === 'username')?.id;
    expect(plainUsernameRowId !== undefined, 'Có dòng tạo tên đăng nhập thường').toBe(true);
    const plainCells = await readRowValueCells(page, plainUsernameRowId!);
    expect(plainCells.oldVal === '—', 'audit.view: ô cũ của tên đăng nhập thường là dấu gạch').toBe(
      true,
    );
    expect(
      plainCells.newVal === plainUsername,
      'audit.view: ô mới hiện đúng tên đăng nhập thường',
    ).toBe(true);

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
    const savedFilters = putPayload['filters_json'];
    const savedColumns = putPayload['columns_json'];
    expect(putPayload['screen_code'] === 'AD-05', 'PUT lưu tùy chọn đúng màn').toBe(true);
    expect(
      typeof savedFilters === 'object' &&
        savedFilters !== null &&
        'entity' in savedFilters &&
        savedFilters.entity === 'user' &&
        Object.keys(savedFilters).length === 1,
      'PUT chỉ lưu bộ lọc thực thể đã chọn',
    ).toBe(true);
    expect(
      Array.isArray(savedColumns) &&
        !savedColumns.includes('source') &&
        !savedColumns.includes('field'),
      'PUT loại hai cột đã bỏ chọn',
    ).toBe(true);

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

    // Verify >= 48x48 touch targets for Select clear button, filter buttons, AND modal checkboxes at BOTH 390x844 and 360x740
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

    const adminUserAuditAll = await fetchAllAuditPages(
      apiCall,
      adminSession,
      `entity=user&entity_id=${emailUser.user.id}`,
    );
    await expectUiMatchesAllPages(adminPage, adminUserAuditAll);

    const adminUsernameCells = await readRowValueCells(adminPage, usernameRowId!);
    const adminEmailCells = await readRowValueCells(adminPage, emailUpdateRowId!);
    const adminSeesUnmaskedUser =
      adminUsernameCells.oldVal === '—' &&
      adminUsernameCells.newVal === emailUsername &&
      adminEmailCells.oldVal === initialEmail &&
      adminEmailCells.newVal === updatedEmail;
    expect(
      adminSeesUnmaskedUser,
      'ADMIN with user.manage must see unmasked username and old/new email cells',
    ).toBe(true);

    const adminPlainAuditAll = await fetchAllAuditPages(
      apiCall,
      adminSession,
      `entity=user&entity_id=${plainUser.user.id}`,
    );
    await adminPage.getByLabel('Mã đối tượng', { exact: true }).fill(String(plainUser.user.id));
    await adminPage.getByRole('button', { name: 'Lọc', exact: true }).click();
    await expectUiMatchesAllPages(adminPage, adminPlainAuditAll);

    const adminPlainCells = await readRowValueCells(adminPage, plainUsernameRowId!);
    expect(adminPlainCells.oldVal === '—', 'ADMIN: ô cũ của tên đăng nhập thường là dấu gạch').toBe(
      true,
    );
    expect(
      adminPlainCells.newVal === plainUsername,
      'ADMIN: ô mới hiện đúng tên đăng nhập thường',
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
