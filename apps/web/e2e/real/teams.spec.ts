import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { Page as PwPage } from '@playwright/test';
import type { StationDto } from '@vpm/shared';
import {
  expectAllTouchTargets,
  expectExactIdSet,
  expectInViewport,
  expectNoOverflowInPageAndDialogs,
  expectSafe,
} from '../helpers';
import { expect, test } from './fixture';
import {
  createFourLevelStationTree,
  createStationViaApi,
  listStationsViaApi,
} from './teams.fixture';

async function readRenderedStationIds(page: PwPage): Promise<number[]> {
  return page
    .getByTestId('station-tree-node')
    .evaluateAll((nodes) => nodes.map((el) => Number(el.getAttribute('data-station-id'))));
}

async function maybeCaptureScreenshot(page: PwPage, filename: string): Promise<void> {
  const dir = process.env['VPM_SCREENSHOT_DIR'];
  if (!dir) {
    return;
  }
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, filename), fullPage: false });
}

async function setViewportAndWaitLayout(
  page: PwPage,
  width: number,
  height: number,
): Promise<void> {
  await page.setViewportSize({ width, height });
  const isMobile = width < 768;
  await expect
    .poll(async () =>
      page
        .getByRole('main')
        .evaluate((el) => Number.parseFloat(window.getComputedStyle(el).paddingLeft)),
    )
    .toBeLessThan(isMobile ? 40 : 300);
  if (!isMobile) {
    await expect
      .poll(async () =>
        page
          .getByRole('main')
          .evaluate((el) => Number.parseFloat(window.getComputedStyle(el).paddingLeft)),
      )
      .toBeGreaterThanOrEqual(240);
  }
}

async function waitModalReady(dialog: ReturnType<PwPage['getByRole']>): Promise<void> {
  await expect(dialog).toBeVisible();
  await expect
    .poll(async () =>
      dialog.evaluate((el) => Number.parseFloat(window.getComputedStyle(el).opacity)),
    )
    .toBe(1);
}

function expectStationsUnchanged(
  before: readonly StationDto[],
  after: readonly StationDto[],
  label: string,
): void {
  expectExactIdSet(
    after.map((s) => s.id),
    before.map((s) => s.id),
    `${label} — ID set unchanged`,
  );
  const beforeById = new Map(before.map((s) => [s.id, s]));
  const allMatch = after.every((cur) => {
    const prev = beforeById.get(cur.id);
    return (
      prev !== undefined &&
      cur.parent_id === prev.parent_id &&
      cur.name === prev.name &&
      cur.type === prev.type &&
      cur.province === prev.province &&
      cur.city === prev.city &&
      cur.active === prev.active
    );
  });
  expectSafe(allMatch, `${label} — every station field must remain unchanged`);
}

test.describe('Real API E2E — AD-02 Service Stations', () => {
  test('07A-1, 07A-3, 07A-5, 07A-7: scoped 3-level tree, scope-root rename keeps parent_id, access guards with before/after snapshot, 4-viewport layout, mobile 48x48 touch targets including Select dropdowns, and vi/en', async ({
    adminSession,
    apiCall,
    loginWithPermissions,
    withLiveServers,
  }) => {
    const suffix = randomBytes(3).toString('hex');
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);

    // Narrow manager assigned level-2 station -> inherits level-2 -> level-3 -> level-4 (3 levels)
    const narrowMgr = await loginWithPermissions({
      permissions: ['station.manage'],
      stationIds: [tree.level2.id],
      allStations: false,
    });

    // User without station.manage
    const noStationPerm = await loginWithPermissions({
      permissions: ['audit.view'],
      allStations: true,
    });

    // 07A-5 [Hồi quy]: user without station.manage has no menu item, cannot enter /tram, and gets 403 on write APIs
    const noPermPage = await noStationPerm.context.newPage();
    await noPermPage.setViewportSize({ width: 1440, height: 900 });
    await withLiveServers(() => noPermPage.goto('/tai-khoan'));
    await expect(noPermPage.getByRole('heading', { level: 1 })).toHaveText('Tài khoản');
    await expect(noPermPage.getByRole('link', { name: 'Trạm dịch vụ' })).toHaveCount(0);

    await withLiveServers(() => noPermPage.goto('/tram'));
    await expect(noPermPage.getByRole('heading', { level: 1 })).toHaveText('Không có quyền');
    await expect(noPermPage.getByTestId('station-tree-node')).toHaveCount(0);

    // Item 6: snapshot before -> call -> verify unchanged IMMEDIATELY after each rejected write
    const beforeNoPermPost = await listStationsViaApi(apiCall, adminSession);
    const noPermPost = await apiCall(noStationPerm, 'POST', '/stations', {
      data: {
        parent_id: null,
        name: `Forbidden Create ${suffix}`,
        type: 'OPT',
        province: null,
        city: null,
        active: true,
      },
    });
    expect(noPermPost.status()).toBe(403);
    expectStationsUnchanged(
      beforeNoPermPost,
      await listStationsViaApi(apiCall, adminSession),
      'After 403 POST without station.manage',
    );

    const beforeNoPermPut = await listStationsViaApi(apiCall, adminSession);
    const noPermPut = await apiCall(noStationPerm, 'PUT', `/stations/${tree.level1.id}`, {
      data: {
        parent_id: null,
        name: `Forbidden Update ${suffix}`,
        type: 'OPT',
        province: null,
        city: null,
        active: true,
      },
    });
    expect(noPermPut.status()).toBe(403);
    expectStationsUnchanged(
      beforeNoPermPut,
      await listStationsViaApi(apiCall, adminSession),
      'After 403 PUT without station.manage',
    );

    // 07A-5 [Hồi quy]: narrow-scope manager creating root station via API returns 403
    const beforeNarrowRoot = await listStationsViaApi(apiCall, adminSession);
    const narrowRootPost = await apiCall(narrowMgr, 'POST', '/stations', {
      data: {
        parent_id: null,
        name: `Narrow Root ${suffix}`,
        type: 'OPT',
        province: null,
        city: null,
        active: true,
      },
    });
    expect(narrowRootPost.status()).toBe(403);
    expectStationsUnchanged(
      beforeNarrowRoot,
      await listStationsViaApi(apiCall, adminSession),
      'After 403 POST root by narrow manager',
    );

    // 07A-1: Narrow manager opens /tram -> sees exact 3-level hierarchy [level2, level3, level4]
    const narrowApiStations = await listStationsViaApi(apiCall, narrowMgr);
    const expectedNarrowIds = [tree.level2.id, tree.level3.id, tree.level4.id];
    expectExactIdSet(
      narrowApiStations.map((s) => s.id),
      expectedNarrowIds,
      'GET /stations for narrow manager',
    );

    const mgrPage = await narrowMgr.context.newPage();
    await mgrPage.setViewportSize({ width: 1440, height: 900 });
    await withLiveServers(() => mgrPage.goto('/tram'));
    await expect(mgrPage.getByRole('heading', { level: 1 })).toHaveText('Trạm dịch vụ');
    await expect(mgrPage.getByTestId('station-tree-node')).toHaveCount(3);
    await expect(mgrPage.getByRole('button', { name: 'Thêm trạm gốc' })).toHaveCount(0);

    const renderedNarrowIds = await readRenderedStationIds(mgrPage);
    expectExactIdSet(renderedNarrowIds, expectedNarrowIds, 'UI tree IDs for narrow manager');

    // Confirm 3-level depth hierarchy: level2 (0) -> level3 (1) -> level4 (2)
    await expect(
      mgrPage.locator(`[data-testid="station-tree-node"][data-station-id="${tree.level2.id}"]`),
    ).toHaveAttribute('data-station-depth', '0');
    await expect(
      mgrPage.locator(`[data-testid="station-tree-node"][data-station-id="${tree.level3.id}"]`),
    ).toHaveAttribute('data-station-depth', '1');
    await expect(
      mgrPage.locator(`[data-testid="station-tree-node"][data-station-id="${tree.level4.id}"]`),
    ).toHaveAttribute('data-station-depth', '2');

    // Capture VI 1440x900 tree screenshot
    await maybeCaptureScreenshot(mgrPage, 'ad02-tree-vi-1440x900.png');

    // 07A-7: Layout checks across all 4 viewports (1440x900, 1280x800, 390x844, 360x740)
    const viewports = [
      { width: 1440, height: 900, mobile: false },
      { width: 1280, height: 800, mobile: false },
      { width: 390, height: 844, mobile: true },
      { width: 360, height: 740, mobile: true },
    ] as const;

    for (const vp of viewports) {
      await setViewportAndWaitLayout(mgrPage, vp.width, vp.height);
      await expectNoOverflowInPageAndDialogs(mgrPage);

      if (vp.width === 390 && vp.height === 844) {
        await maybeCaptureScreenshot(mgrPage, 'ad02-tree-vi-390x844.png');
      }

      if (vp.mobile) {
        // Item 7: verify search input font-size >= 16px on mobile
        const searchFontPx = await mgrPage
          .getByLabel('Tìm trạm', { exact: true })
          .evaluate((el) => Number.parseFloat(window.getComputedStyle(el).fontSize));
        expectSafe(
          searchFontPx >= 16,
          `Mobile search input font-size must be >= 16px at ${vp.width}x${vp.height}`,
        );

        // Measure all interactive touch targets inside main (including branch expand/collapse buttons)
        await expectAllTouchTargets(mgrPage.getByRole('main'), 48);

        // Verify branch collapse and re-expand works via toggle button
        const toggleL2 = mgrPage.getByTestId(`station-toggle-${tree.level2.id}`);
        await toggleL2.click();
        await expect(mgrPage.getByTestId('station-tree-node')).toHaveCount(1);
        await toggleL2.click();
        await expect(mgrPage.getByTestId('station-tree-node')).toHaveCount(3);
      }

      // Open edit modal on scope-root station (level2)
      await mgrPage
        .getByRole('button', { name: `Sửa trạm ${tree.level2.name}`, exact: true })
        .click();
      const dialog = mgrPage.getByRole('dialog');
      await waitModalReady(dialog);
      await expectNoOverflowInPageAndDialogs(mgrPage);

      if (vp.width === 1440 && vp.height === 900) {
        await maybeCaptureScreenshot(mgrPage, 'ad02-edit-scope-root-vi-1440x900.png');
      }
      if (vp.width === 390 && vp.height === 844) {
        await maybeCaptureScreenshot(mgrPage, 'ad02-edit-scope-root-vi-390x844.png');
      }

      const activeCheckbox = dialog.getByLabel('Đang hoạt động', { exact: true });
      const saveBtn = dialog.getByRole('button', { name: 'Lưu', exact: true });
      await saveBtn.scrollIntoViewIfNeeded();
      await expectInViewport(mgrPage, activeCheckbox);
      await expectInViewport(mgrPage, saveBtn);

      if (vp.mobile) {
        await expectAllTouchTargets(dialog, 48);

        // Item 7: open BOTH Select dropdowns (parent + type) and measure portaled options >= 48px
        for (const comboRegex of [/Trạm cha/i, /Loại trạm/i]) {
          const combo = dialog.getByRole('combobox', { name: comboRegex });
          await combo.scrollIntoViewIfNeeded();
          await combo.click();
          const listbox = mgrPage.locator('[role="listbox"]:visible').first();
          await expect(listbox).toBeVisible();
          await expectAllTouchTargets(listbox, 48);
          await mgrPage.keyboard.press('Escape');
          await expect(listbox).toBeHidden();
        }

        // Verify all visible text/select inputs inside modal have font-size >= 16px
        const minInputFontPx = await dialog
          .locator('input:not([type="checkbox"])')
          .evaluateAll((inputs) =>
            inputs.reduce((min, el) => {
              const px = Number.parseFloat(window.getComputedStyle(el).fontSize);
              return Number.isFinite(px) ? Math.min(min, px) : min;
            }, Infinity),
          );
        expectSafe(
          minInputFontPx >= 16,
          `Mobile modal input font-size must be >= 16px at ${vp.width}x${vp.height}`,
        );
      }

      await dialog.getByRole('button', { name: 'Đóng', exact: true }).click();
      await expect(dialog).toBeHidden();
    }

    // 07A-3: Narrow manager edits ONLY name of scope-root station level2 -> PUT keeps parent_id === level1.id
    await setViewportAndWaitLayout(mgrPage, 1440, 900);
    await mgrPage
      .getByRole('button', { name: `Sửa trạm ${tree.level2.name}`, exact: true })
      .click();
    const renameDialog = mgrPage.getByRole('dialog');
    await waitModalReady(renameDialog);

    const renamedL2 = `Tầng 2 Đã Đổi Tên ${suffix}`;
    await renameDialog.getByLabel(/Tên trạm/i).fill(renamedL2);

    const putReqPromise = mgrPage.waitForRequest(
      (req) =>
        req.method() === 'PUT' &&
        new URL(req.url()).pathname === `/api/v1/stations/${tree.level2.id}`,
    );
    await renameDialog.getByRole('button', { name: 'Lưu', exact: true }).click();
    const putReq = await putReqPromise;
    const putBody = putReq.postDataJSON() as Record<string, unknown>;
    expectSafe(
      putBody['parent_id'] === tree.level1.id && putBody['name'] === renamedL2,
      'PUT on scope-root station must keep original outside-scope parent_id',
    );
    await expect(renameDialog).toBeHidden();

    // Reload and verify via UI & ADMIN GET /stations that name updated and parent_id preserved
    await withLiveServers(() => mgrPage.reload());
    await expect(mgrPage.getByText(renamedL2)).toBeVisible();

    const adminStationsAfterRename = await listStationsViaApi(apiCall, adminSession);
    const l2After = adminStationsAfterRename.find((s) => s.id === tree.level2.id);
    expectSafe(
      l2After !== undefined && l2After.name === renamedL2 && l2After.parent_id === tree.level1.id,
      'Renamed scope-root station kept original parent_id on server',
    );

    // Switch narrow manager locale to EN and verify English UI + screenshots at 1440x900 and 390x844
    const enRes = await apiCall(narrowMgr, 'PUT', '/me', {
      data: {
        full_name: narrowMgr.me.full_name,
        email: narrowMgr.me.email,
        phone: narrowMgr.me.phone,
        locale: 'en',
      },
    });
    expect(enRes.status()).toBe(200);

    await withLiveServers(() => mgrPage.reload());
    await expect(mgrPage.getByRole('heading', { level: 1 })).toHaveText('Service stations');
    await expect(mgrPage.getByText('Scope root')).toBeVisible();
    await expectNoOverflowInPageAndDialogs(mgrPage);
    await maybeCaptureScreenshot(mgrPage, 'ad02-tree-en-1440x900.png');

    await mgrPage.getByRole('button', { name: `Edit station ${renamedL2}`, exact: true }).click();
    const enDialog = mgrPage.getByRole('dialog');
    await waitModalReady(enDialog);
    await expect(enDialog.getByRole('heading', { name: 'Edit service station' })).toBeVisible();
    await expectNoOverflowInPageAndDialogs(mgrPage);
    await maybeCaptureScreenshot(mgrPage, 'ad02-edit-scope-root-en-1440x900.png');
    await enDialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(enDialog).toBeHidden();

    await setViewportAndWaitLayout(mgrPage, 390, 844);
    await expectNoOverflowInPageAndDialogs(mgrPage);
    await expectAllTouchTargets(mgrPage.getByRole('main'), 48);
    await maybeCaptureScreenshot(mgrPage, 'ad02-tree-en-390x844.png');

    await mgrPage.getByRole('button', { name: `Edit station ${renamedL2}`, exact: true }).click();
    await waitModalReady(enDialog);
    await expectNoOverflowInPageAndDialogs(mgrPage);
    await expectAllTouchTargets(enDialog, 48);
    await maybeCaptureScreenshot(mgrPage, 'ad02-edit-scope-root-en-390x844.png');
  });

  test('07A-1 (ADMIN), 07A-2, 07A-4 [Hồi quy], Item 5, Item 6, Item 8: create child, edit all fields including false/null across reload, 422 STATION_CYCLE per-call unchanged check, and >=6-level deep tree with unbroken long name on mobile', async ({
    adminSession,
    apiCall,
    withLiveServers,
  }) => {
    const suffix = randomBytes(3).toString('hex');
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);

    // Item 8: extend tree to 6 levels deep with a long unbroken station name
    const level5 = await createStationViaApi(apiCall, adminSession, {
      parent_id: tree.level4.id,
      name: `Tầng 5 Khu Vực Chi Tiết Rất Dài ${suffix}`,
      type: 'BRANCH',
      province: 'Hà Nội',
      city: 'Hai Bà Trưng',
      active: true,
    });
    const longUnbrokenName = `TramCap6KhongKhoangTrangABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_${suffix}`;
    const level6 = await createStationViaApi(apiCall, adminSession, {
      parent_id: level5.id,
      name: longUnbrokenName,
      type: 'BRANCH',
      province: 'Hà Nội',
      city: 'Long Biên',
      active: true,
    });

    const adminPage = await adminSession.context.newPage();
    await adminPage.setViewportSize({ width: 1440, height: 900 });
    await withLiveServers(() => adminPage.goto('/tram'));
    await expect(adminPage.getByRole('heading', { level: 1 })).toHaveText('Trạm dịch vụ');

    // ADMIN sees exact set matching GET /stations (including all 6 levels + unrelated branch)
    const adminApiBefore = await listStationsViaApi(apiCall, adminSession);
    await expect(adminPage.getByTestId('station-tree-node')).toHaveCount(adminApiBefore.length);
    const renderedAdminIds = await readRenderedStationIds(adminPage);
    expectExactIdSet(
      renderedAdminIds,
      adminApiBefore.map((s) => s.id),
      'UI tree IDs for ADMIN',
    );
    await expect(
      adminPage.locator(`[data-testid="station-tree-node"][data-station-id="${level6.id}"]`),
    ).toHaveAttribute('data-station-depth', '5');

    // Item 8: verify 6-level deep tree with long unbroken name has zero overflow and >=48px targets on 360x740 & 390x844
    for (const mobileVp of [
      { width: 390, height: 844 },
      { width: 360, height: 740 },
    ]) {
      await setViewportAndWaitLayout(adminPage, mobileVp.width, mobileVp.height);
      await expect(adminPage.getByText(longUnbrokenName)).toBeVisible();
      await expectNoOverflowInPageAndDialogs(adminPage);
      await expectAllTouchTargets(adminPage.getByRole('main'), 48);
      await maybeCaptureScreenshot(
        adminPage,
        `ad02-deep-tree-vi-${mobileVp.width}x${mobileVp.height}.png`,
      );
    }

    await setViewportAndWaitLayout(adminPage, 1440, 900);

    // 07A-2 & Item 5: Create child under level2
    const childName = `Trạm Con Mới ${suffix}`;
    await adminPage
      .getByRole('button', { name: `Thêm trạm con cho ${tree.level2.name}`, exact: true })
      .click();
    const createDialog = adminPage.getByRole('dialog');
    await waitModalReady(createDialog);
    await createDialog.getByLabel(/Tên trạm/i).fill(childName);
    await createDialog.getByLabel(/^Tỉnh$/i).fill('Đà Nẵng');
    await createDialog.getByLabel(/^Thành phố$/i).fill('Hải Châu');
    await createDialog.getByRole('button', { name: 'Lưu', exact: true }).click();
    await expect(createDialog).toBeHidden();

    // Reload and confirm created child under exact parent level2 in UI + GET /stations
    await withLiveServers(() => adminPage.reload());
    const afterCreate = await listStationsViaApi(apiCall, adminSession);
    const createdStation = afterCreate.find((s) => s.name === childName);
    expectSafe(
      createdStation !== undefined &&
        createdStation.parent_id === tree.level2.id &&
        createdStation.type === 'OPT' &&
        createdStation.province === 'Đà Nẵng' &&
        createdStation.city === 'Hải Châu' &&
        createdStation.active === true,
      'Created child station matches all submitted fields including parent_id after reload',
    );

    const createdNodeUnderL2 = adminPage
      .getByTestId(`station-children-${tree.level2.id}`)
      .locator(`> [data-testid="station-tree-node"][data-station-id="${createdStation!.id}"]`);
    await expect(createdNodeUnderL2).toBeVisible();
    await expect(createdNodeUnderL2).toContainText(childName);
    await expect(createdNodeUnderL2).toContainText('Đội vận hành (OPT)');
    await expect(createdNodeUnderL2).toContainText('Đang hoạt động');
    await expect(createdNodeUnderL2).toContainText('Đà Nẵng · Hải Châu');

    // Edit child: OPT -> BRANCH, new name/province/city, active -> false
    const updatedName1 = `Trạm Con Sửa 1 ${suffix}`;
    await adminPage.getByRole('button', { name: `Sửa trạm ${childName}`, exact: true }).click();
    const editDialog = adminPage.getByRole('dialog');
    await waitModalReady(editDialog);

    await editDialog.getByLabel(/Tên trạm/i).fill(updatedName1);
    await editDialog.getByRole('combobox', { name: /Loại trạm/i }).click();
    await adminPage.getByRole('option', { name: 'Chi nhánh (BRANCH)', exact: true }).click();
    await editDialog.getByLabel(/^Tỉnh$/i).fill('Quảng Nam');
    await editDialog.getByLabel(/^Thành phố$/i).fill('Hội An');
    await editDialog.getByLabel('Đang hoạt động', { exact: true }).uncheck();
    await editDialog.getByRole('button', { name: 'Lưu', exact: true }).click();
    await expect(editDialog).toBeHidden();

    await withLiveServers(() => adminPage.reload());
    const editedNode1 = adminPage
      .getByTestId(`station-children-${tree.level2.id}`)
      .locator(`> [data-testid="station-tree-node"][data-station-id="${createdStation!.id}"]`);
    await expect(editedNode1).toBeVisible();
    await expect(editedNode1).toContainText(updatedName1);
    await expect(editedNode1).toContainText('Chi nhánh (BRANCH)');
    await expect(editedNode1).toContainText('Ngừng hoạt động');
    await expect(editedNode1).toContainText('Quảng Nam · Hội An');

    const afterEdit1 = await listStationsViaApi(apiCall, adminSession);
    const stationEdit1 = afterEdit1.find((s) => s.id === createdStation!.id);
    expectSafe(
      stationEdit1 !== undefined &&
        stationEdit1.parent_id === tree.level2.id &&
        stationEdit1.name === updatedName1 &&
        stationEdit1.type === 'BRANCH' &&
        stationEdit1.province === 'Quảng Nam' &&
        stationEdit1.city === 'Hội An' &&
        stationEdit1.active === false,
      'Edited station preserves parent_id, BRANCH, location, and active=false after reload',
    );

    // Edit again: BRANCH -> OPT, clear province & city -> null, active -> true
    const updatedName2 = `Trạm Con Sửa 2 ${suffix}`;
    await adminPage.getByRole('button', { name: `Sửa trạm ${updatedName1}`, exact: true }).click();
    await waitModalReady(editDialog);
    await editDialog.getByLabel(/Tên trạm/i).fill(updatedName2);
    await editDialog.getByRole('combobox', { name: /Loại trạm/i }).click();
    await adminPage.getByRole('option', { name: 'Đội vận hành (OPT)', exact: true }).click();
    await editDialog.getByLabel(/^Tỉnh$/i).fill('');
    await editDialog.getByLabel(/^Thành phố$/i).fill('');
    await editDialog.getByLabel('Đang hoạt động', { exact: true }).check();
    await editDialog.getByRole('button', { name: 'Lưu', exact: true }).click();
    await expect(editDialog).toBeHidden();

    await withLiveServers(() => adminPage.reload());
    const editedNode2 = adminPage
      .getByTestId(`station-children-${tree.level2.id}`)
      .locator(`> [data-testid="station-tree-node"][data-station-id="${createdStation!.id}"]`);
    await expect(editedNode2).toBeVisible();
    await expect(editedNode2).toContainText(updatedName2);
    await expect(editedNode2).toContainText('Đội vận hành (OPT)');
    await expect(editedNode2).toContainText('Đang hoạt động');
    await expect(editedNode2).not.toContainText('Quảng Nam');
    await expect(editedNode2).not.toContainText('Hội An');

    const afterEdit2 = await listStationsViaApi(apiCall, adminSession);
    const stationEdit2 = afterEdit2.find((s) => s.id === createdStation!.id);
    expectSafe(
      stationEdit2 !== undefined &&
        stationEdit2.parent_id === tree.level2.id &&
        stationEdit2.name === updatedName2 &&
        stationEdit2.type === 'OPT' &&
        stationEdit2.province === null &&
        stationEdit2.city === null &&
        stationEdit2.active === true,
      'Edited station preserves parent_id, OPT, null province/city, and active=true after reload',
    );

    // Item 5: re-open Edit modal after reload and confirm province & city inputs are empty for null values
    await adminPage.getByRole('button', { name: `Sửa trạm ${updatedName2}`, exact: true }).click();
    await waitModalReady(editDialog);
    await expect(editDialog.getByLabel(/^Tỉnh$/i)).toHaveValue('');
    await expect(editDialog.getByLabel(/^Thành phố$/i)).toHaveValue('');
    await editDialog.getByRole('button', { name: 'Đóng', exact: true }).click();
    await expect(editDialog).toBeHidden();

    // 07A-4 [Hồi quy] & Item 6: Real API rejects self-parent and descendant-parent with 422 STATION_CYCLE; verify full tree unchanged immediately after EACH call
    const beforeSelfCycle = await listStationsViaApi(apiCall, adminSession);
    const selfCycleRes = await apiCall(adminSession, 'PUT', `/stations/${tree.level2.id}`, {
      data: {
        parent_id: tree.level2.id,
        name: tree.level2.name,
        type: tree.level2.type,
        province: tree.level2.province,
        city: tree.level2.city,
        active: tree.level2.active,
      },
    });
    expect(selfCycleRes.status()).toBe(422);
    const selfCycleBody = (await selfCycleRes.json()) as { code?: string };
    expectSafe(
      selfCycleBody.code === 'STATION_CYCLE',
      'Self-parent PUT must return code STATION_CYCLE',
    );
    expectStationsUnchanged(
      beforeSelfCycle,
      await listStationsViaApi(apiCall, adminSession),
      'After 422 self-parent STATION_CYCLE',
    );

    const beforeDescCycle = await listStationsViaApi(apiCall, adminSession);
    const descCycleRes = await apiCall(adminSession, 'PUT', `/stations/${tree.level2.id}`, {
      data: {
        parent_id: tree.level4.id,
        name: tree.level2.name,
        type: tree.level2.type,
        province: tree.level2.province,
        city: tree.level2.city,
        active: tree.level2.active,
      },
    });
    expect(descCycleRes.status()).toBe(422);
    const descCycleBody = (await descCycleRes.json()) as { code?: string };
    expectSafe(
      descCycleBody.code === 'STATION_CYCLE',
      'Descendant-parent PUT must return code STATION_CYCLE',
    );
    expectStationsUnchanged(
      beforeDescCycle,
      await listStationsViaApi(apiCall, adminSession),
      'After 422 descendant-parent STATION_CYCLE',
    );
  });
});

// Task 7B (AD-06 teams real E2E tests) will be appended below.
