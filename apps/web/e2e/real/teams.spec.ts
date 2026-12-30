import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { Locator, Page as PwPage } from '@playwright/test';
import type { StationDto, TeamDto } from '@vpm/shared';
import {
  expectAllTouchTargets,
  expectExactIdSet,
  expectInViewport,
  expectNoOverflowInPageAndDialogs,
  expectSafe,
} from '../helpers';
import { expect, test } from './fixture';
import {
  createAndLoginRoleUser,
  createFourLevelStationTree,
  createStationViaApi,
  createTeamViaApi,
  createUserViaApi,
  listStationsViaApi,
  listTeamsViaApi,
  updateTeamViaApi,
} from './teams.fixture';
import {
  blankPages,
  clickSafely,
  expectEventually,
  expectState,
  fillField,
  readInputValue,
  setCheckedSafely,
  touchTargetsSafely,
} from './users.fixture';

function memberCheckbox(dialog: Locator, fullName: string): Locator {
  return dialog.getByLabel(fullName, { exact: true });
}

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

/** Chờ bố cục trang và hiệu ứng nút (vd Đang lưu -> Lưu) trong hộp lắng hẳn trước khi đo tràn. */
async function waitDialogLayoutSettled(
  page: PwPage,
  dialog: Locator,
  width: number,
  height: number,
): Promise<void> {
  await setViewportAndWaitLayout(page, width, height);
  await expectEventually(
    () =>
      dialog.evaluate(
        (el) =>
          el.querySelector('button[data-loading="true"]') === null &&
          el.getAnimations({ subtree: true }).every((item) => item.playState !== 'running'),
      ),
    'Hiệu ứng và bố cục trong hộp phải lắng hẳn trước khi đo',
  );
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
        base_version: tree.level1.version,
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
    const level2BeforeSelf = beforeSelfCycle.find((s) => s.id === tree.level2.id);
    expectSafe(
      level2BeforeSelf !== undefined && typeof level2BeforeSelf.version === 'number',
      'Level-2 station must include version before self-cycle PUT',
    );
    const selfCycleRes = await apiCall(adminSession, 'PUT', `/stations/${tree.level2.id}`, {
      data: {
        parent_id: tree.level2.id,
        name: tree.level2.name,
        type: tree.level2.type,
        province: tree.level2.province,
        city: tree.level2.city,
        active: tree.level2.active,
        base_version: level2BeforeSelf!.version,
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
    const level2BeforeDesc = beforeDescCycle.find((s) => s.id === tree.level2.id);
    expectSafe(
      level2BeforeDesc !== undefined && typeof level2BeforeDesc.version === 'number',
      'Level-2 station must include version before descendant-cycle PUT',
    );
    const descCycleRes = await apiCall(adminSession, 'PUT', `/stations/${tree.level2.id}`, {
      data: {
        parent_id: tree.level4.id,
        name: tree.level2.name,
        type: tree.level2.type,
        province: tree.level2.province,
        city: tree.level2.city,
        active: tree.level2.active,
        base_version: level2BeforeDesc!.version,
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

function expectTeamsUnchanged(
  before: readonly TeamDto[],
  after: readonly TeamDto[],
  label: string,
): void {
  expectExactIdSet(
    after.map((t) => t.id),
    before.map((t) => t.id),
    `${label} — team ID set unchanged`,
  );
  const beforeById = new Map(before.map((t) => [t.id, t]));
  const allMatch = after.every((cur) => {
    const prev = beforeById.get(cur.id);
    if (!prev) {
      return false;
    }
    const prevMembers = prev.members
      .map((m) => m.id)
      .sort((a, b) => a - b)
      .join(',');
    const curMembers = cur.members
      .map((m) => m.id)
      .sort((a, b) => a - b)
      .join(',');
    return (
      cur.station_id === prev.station_id &&
      cur.name === prev.name &&
      cur.lead_user_id === prev.lead_user_id &&
      cur.active === prev.active &&
      curMembers === prevMembers
    );
  });
  expectSafe(allMatch, 'Every team field and member set must remain unchanged');
}

test.describe('Real API E2E — AD-06 Technician Teams', () => {
  test('07B-1, 07B-2, 07B-3, 07B-9: COORD creates empty team, adds/removes all members, switches lead to another team lead without /users, switches station on create form, verifies 4-viewport layout and mobile 48x48 touch targets in vi/en', async ({
    browser,
    adminSession,
    apiCall,
    loginSession,
    withLiveServers,
  }) => {
    const suffix = randomBytes(3).toString('hex');
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const siblingStation = await createStationViaApi(apiCall, adminSession, {
      parent_id: tree.level2.id,
      name: `Tầng 3 Nhánh Phụ ${suffix}`,
      type: 'BRANCH',
      province: 'Hà Nội',
      city: 'Hai Bà Trưng',
      active: true,
    });

    const coordHandle = await createAndLoginRoleUser(browser, apiCall, loginSession, adminSession, {
      username: `coord.${suffix}`,
      full_name: `Điều Phối ${suffix}`,
      role_codes: ['COORD'],
      station_ids: [tree.level2.id],
      all_stations: false,
    });

    try {
      const lead1 = (
        await createUserViaApi(apiCall, adminSession, {
          username: `lead1.${suffix}`,
          full_name: `Trưởng Nhóm 1 ${suffix}`,
          role_codes: ['TEAM_LEAD'],
          station_ids: [tree.level3.id],
          all_stations: false,
        })
      ).user;
      const lead2 = (
        await createUserViaApi(apiCall, adminSession, {
          username: `lead2.${suffix}`,
          full_name: `Trưởng Nhóm 2 ${suffix}`,
          role_codes: ['TEAM_LEAD'],
          station_ids: [tree.level3.id],
          all_stations: false,
        })
      ).user;
      const leadSibling = (
        await createUserViaApi(apiCall, adminSession, {
          username: `leadsib.${suffix}`,
          full_name: `Trưởng Nhánh Phụ ${suffix}`,
          role_codes: ['TEAM_LEAD'],
          station_ids: [siblingStation.id],
          all_stations: false,
        })
      ).user;
      const eng1 = (
        await createUserViaApi(apiCall, adminSession, {
          username: `eng1.${suffix}`,
          full_name: `KTV Một ${suffix}`,
          role_codes: ['ENG'],
          station_ids: [tree.level3.id],
          all_stations: false,
        })
      ).user;
      const eng2 = (
        await createUserViaApi(apiCall, adminSession, {
          username: `eng2.${suffix}`,
          full_name: `KTV Hai ${suffix}`,
          role_codes: ['ENG'],
          station_ids: [tree.level3.id],
          all_stations: false,
        })
      ).user;
      const engBeta = (
        await createUserViaApi(apiCall, adminSession, {
          username: `engbeta.${suffix}`,
          full_name: `KTV Beta ${suffix}`,
          role_codes: ['ENG'],
          station_ids: [tree.level3.id],
          all_stations: false,
        })
      ).user;

      // Seed extra candidates at level3 so mobile edit dialog body genuinely overflows and scrolls (B2).
      await Promise.all(
        Array.from({ length: 10 }, (_, idx) =>
          createUserViaApi(apiCall, adminSession, {
            username: `engx${idx + 1}.${suffix}`,
            full_name: `KTV Mở Rộng ${idx + 1} ${suffix}`,
            role_codes: ['ENG'],
            station_ids: [tree.level3.id],
            all_stations: false,
          }),
        ),
      );

      // Second team at level3 led by lead2 with engBeta (non-trivial member set for 07B-2 / A13)
      const teamBetaCreated = await createTeamViaApi(apiCall, adminSession, {
        station_id: tree.level3.id,
        name: `Nhóm Beta ${suffix}`,
        lead_user_id: lead2.id,
        active: true,
      });
      const teamBeta = await updateTeamViaApi(apiCall, adminSession, teamBetaCreated.id, {
        name: teamBetaCreated.name,
        lead_user_id: lead2.id,
        active: true,
        member_ids: [engBeta.id],
        base_version: teamBetaCreated.version,
      });

      const expectMinInputFontSize = async (
        locator: ReturnType<typeof coordPage.getByRole>,
        minPx: number,
        fixedMessage: string,
      ) => {
        await expect(locator).toBeVisible();
        const fontSize = await locator.evaluate((el) =>
          Number.parseFloat(window.getComputedStyle(el).fontSize),
        );
        expectSafe(fontSize >= minPx, fixedMessage);
      };

      const assertMobileDropdownTouchTargets = async (
        trigger: ReturnType<typeof coordPage.getByRole>,
        expectedOptionName: string,
      ) => {
        await trigger.scrollIntoViewIfNeeded();
        await trigger.click();
        const expectedOption = coordPage.getByRole('option', {
          name: expectedOptionName,
          exact: true,
        });
        await expect(expectedOption).toBeVisible();
        const openListbox = coordPage.locator('[role="listbox"]:visible').first();
        await expect(openListbox).toBeVisible();
        await expectAllTouchTargets(openListbox, 48);
        await coordPage.keyboard.press('Escape');
        await expect(expectedOption).toBeHidden();
      };

      const coordPage = await coordHandle.session.context.newPage();
      let usersEndpointCalls = 0;
      coordPage.on('request', (req) => {
        const pathname = new URL(req.url()).pathname;
        if (pathname === '/api/v1/users' || pathname.startsWith('/api/v1/users/')) {
          usersEndpointCalls += 1;
        }
      });

      await coordPage.setViewportSize({ width: 1440, height: 900 });
      await withLiveServers(() => coordPage.goto('/nhom-ktv'));
      await expect(coordPage.getByRole('heading', { level: 1 })).toHaveText('Nhóm KTV');
      await expect(coordPage.getByTestId(`team-row-${teamBeta.id}`)).toBeVisible();

      // 07B-1: COORD creates an EMPTY team at child station level3 (POST only, 0 PUT)
      const teamAlphaName = `Nhóm Alpha ${suffix}`;
      await coordPage.getByRole('button', { name: 'Tạo nhóm', exact: true }).click();
      const createDialog = coordPage.getByRole('dialog');
      await waitModalReady(createDialog);

      await createDialog.getByRole('combobox', { name: /Trạm dịch vụ/i }).click();
      await coordPage.getByRole('option', { name: tree.level3.name, exact: true }).click();
      await createDialog.getByRole('textbox', { name: /Tên nhóm/i }).fill(teamAlphaName);

      await expect(createDialog.getByLabel(eng1.full_name, { exact: true })).toBeVisible();
      await createDialog.getByRole('combobox', { name: /Trưởng nhóm/i }).click();
      await coordPage.getByRole('option', { name: lead1.full_name, exact: true }).click();

      let putCallsDuringEmptyCreate = 0;
      const trackEmptyCreatePut = (req: { method: () => string; url: () => string }) => {
        if (req.method() === 'PUT' && new URL(req.url()).pathname.startsWith('/api/v1/teams/')) {
          putCallsDuringEmptyCreate += 1;
        }
      };
      coordPage.on('request', trackEmptyCreatePut);
      await createDialog.getByRole('button', { name: 'Lưu', exact: true }).click();
      await expect(createDialog).toBeHidden();
      coordPage.off('request', trackEmptyCreatePut);
      expectSafe(putCallsDuringEmptyCreate === 0, 'Creating empty team must not issue PUT');

      await withLiveServers(() => coordPage.reload());
      const teamsAfterCreate = await listTeamsViaApi(apiCall, coordHandle.session);
      const teamAlpha = teamsAfterCreate.find((t) => t.name === teamAlphaName);
      expectSafe(
        teamAlpha !== undefined &&
          teamAlpha.station_id === tree.level3.id &&
          teamAlpha.lead_user_id === lead1.id &&
          teamAlpha.active === true &&
          teamAlpha.members.length === 0,
        'Created empty team matches station, lead, active=true, and empty members after reload',
      );

      await expect(coordPage.getByTestId(`team-row-${teamAlpha!.id}`)).toBeVisible();
      await expect(coordPage.getByTestId(`team-row-${teamAlpha!.id}`)).toContainText(
        '0 thành viên',
      );
      await maybeCaptureScreenshot(coordPage, 'ad06-empty-team-vi-1440x900.png');

      // 07B-9 [Bố cục] nhóm trống: 4 viewports (1440x900, 1280x800, 390x844, 360x740) on empty-team list and open empty-team edit dialog
      const editDialog = coordPage.getByRole('dialog');
      for (const vp of [
        { width: 1440, height: 900, mobile: false },
        { width: 1280, height: 800, mobile: false },
        { width: 390, height: 844, mobile: true },
        { width: 360, height: 740, mobile: true },
      ]) {
        await setViewportAndWaitLayout(coordPage, vp.width, vp.height);
        await coordPage.evaluate(() => window.scrollTo(0, 0));
        await expectNoOverflowInPageAndDialogs(coordPage);
        await expectInViewport(
          coordPage,
          coordPage.getByRole('button', { name: 'Tạo nhóm', exact: true }),
        );
        const alphaRow = coordPage.getByTestId(`team-row-${teamAlpha!.id}`);
        await alphaRow.evaluate((el) => el.scrollIntoView({ block: 'center' }));
        await expectInViewport(coordPage, alphaRow);
        if (vp.mobile) {
          await expectAllTouchTargets(coordPage.getByRole('main'), 48);
          await expectMinInputFontSize(
            coordPage.getByRole('combobox', { name: 'Lọc theo trạm' }),
            16,
            'Page station filter combobox',
          );
          if (vp.width === 390) {
            await maybeCaptureScreenshot(coordPage, 'ad06-empty-team-vi-390x844.png');
          }
        }

        await coordPage
          .getByRole('button', { name: `Sửa nhóm ${teamAlphaName}`, exact: true })
          .click();
        await waitModalReady(editDialog);
        await expect(editDialog.getByLabel(eng1.full_name, { exact: true })).toBeVisible();
        await expectNoOverflowInPageAndDialogs(coordPage);
        const emptyActiveCheckbox = editDialog.getByLabel('Đang hoạt động', { exact: true });
        await emptyActiveCheckbox.scrollIntoViewIfNeeded();
        await expectInViewport(coordPage, emptyActiveCheckbox);
        await expectInViewport(
          coordPage,
          editDialog.getByRole('button', { name: 'Lưu', exact: true }),
        );
        if (vp.mobile) {
          const modalScrollable = await editDialog
            .locator('form > div')
            .first()
            .evaluate((el) => el.scrollHeight > el.clientHeight);
          expectSafe(
            modalScrollable,
            'B2: mobile edit dialog body must genuinely scroll with long candidate list',
          );
          await expectAllTouchTargets(editDialog.getByTestId('team-members-list'), 48);
          await expectAllTouchTargets(editDialog, 48);
        }
        await editDialog.getByRole('button', { name: 'Đóng', exact: true }).click();
        await expect(editDialog).toBeHidden();
      }

      // 07B-1: Edit Team Alpha -> add eng1 and eng2 -> verify ALL 5 fields after reload (A13)
      await setViewportAndWaitLayout(coordPage, 1440, 900);
      await coordPage
        .getByRole('button', { name: `Sửa nhóm ${teamAlphaName}`, exact: true })
        .click();
      await waitModalReady(editDialog);
      await expect(editDialog.getByLabel(eng1.full_name, { exact: true })).toBeVisible();
      await editDialog.getByLabel(eng1.full_name, { exact: true }).check();
      await editDialog.getByLabel(eng2.full_name, { exact: true }).check();
      await editDialog.getByRole('button', { name: 'Lưu', exact: true }).click();
      await expect(editDialog).toBeHidden();

      await withLiveServers(() => coordPage.reload());
      const teamsAfterAdd = await listTeamsViaApi(apiCall, coordHandle.session);
      const alphaWithMembers = teamsAfterAdd.find((t) => t.id === teamAlpha!.id);
      expectSafe(
        alphaWithMembers !== undefined &&
          alphaWithMembers.station_id === tree.level3.id &&
          alphaWithMembers.name === teamAlphaName &&
          alphaWithMembers.lead_user_id === lead1.id &&
          alphaWithMembers.active === true,
        '07B-1 after adding members: station_id, name, lead_user_id, and active=true must match',
      );
      expectExactIdSet(
        (alphaWithMembers?.members ?? []).map((m) => m.id),
        [eng1.id, eng2.id],
        '07B-1 added members match after reload',
      );
      await expect(coordPage.getByTestId(`team-row-${teamAlpha!.id}`)).toContainText(
        '2 thành viên',
      );

      // 07B-2 & B5: COORD changes ONLY lead of Team Alpha from lead1 to lead2 (who already leads Team Beta)
      // Capture BOTH VI 1440x900 and VI 390x844 right after selecting lead2 and BEFORE clicking Save!
      await coordPage
        .getByRole('button', { name: `Sửa nhóm ${teamAlphaName}`, exact: true })
        .click();
      await waitModalReady(editDialog);
      await expect(editDialog.getByLabel(eng1.full_name, { exact: true })).toBeVisible();
      await editDialog.getByRole('combobox', { name: /Trưởng nhóm/i }).click();
      await expect(
        coordPage.getByRole('option', { name: lead2.full_name, exact: true }),
      ).toBeVisible();
      await expect(
        coordPage.getByRole('option', { name: eng1.full_name, exact: true }),
      ).toHaveCount(0);
      await coordPage.getByRole('option', { name: lead2.full_name, exact: true }).click();
      await maybeCaptureScreenshot(coordPage, 'ad06-coord-change-lead-vi-1440x900.png');

      await setViewportAndWaitLayout(coordPage, 390, 844);
      await expectNoOverflowInPageAndDialogs(coordPage);
      await maybeCaptureScreenshot(coordPage, 'ad06-coord-change-lead-vi-390x844.png');

      await setViewportAndWaitLayout(coordPage, 1440, 900);
      await editDialog.getByRole('button', { name: 'Lưu', exact: true }).click();
      await expect(editDialog).toBeHidden();

      await withLiveServers(() => coordPage.reload());
      const teamsAfterLeadSwitch = await listTeamsViaApi(apiCall, coordHandle.session);
      const alphaAfterLead = teamsAfterLeadSwitch.find((t) => t.id === teamAlpha!.id);
      const betaAfterLead = teamsAfterLeadSwitch.find((t) => t.id === teamBeta.id);
      expectSafe(
        alphaAfterLead !== undefined &&
          alphaAfterLead.station_id === tree.level3.id &&
          alphaAfterLead.name === teamAlphaName &&
          alphaAfterLead.active === true &&
          alphaAfterLead.lead_user_id === lead2.id &&
          betaAfterLead !== undefined &&
          betaAfterLead.station_id === tree.level3.id &&
          betaAfterLead.name === teamBeta.name &&
          betaAfterLead.active === true &&
          betaAfterLead.lead_user_id === lead2.id,
        '07B-2 both teams retain metadata and have lead2 as lead_user_id after reload',
      );
      expectExactIdSet(
        (alphaAfterLead?.members ?? []).map((m) => m.id),
        [eng1.id, eng2.id],
        '07B-2 changing only lead preserves full member_ids without duplicates',
      );
      expectExactIdSet(
        (betaAfterLead?.members ?? []).map((m) => m.id),
        [engBeta.id],
        '07B-2 Team Beta preserves its full member set after Team Alpha lead switch',
      );

      // 07B-9 [Bố cục] (B2, B3, B4): 4 viewports (1440x900, 1280x800, 390x844, 360x740),
      // list viewport check, single-scroll last-field + Save check, candidate rows + clear button + dropdown listboxes >= 48px,
      // and all 4 inputs >= 16px on mobile.
      for (const vp of [
        { width: 1440, height: 900, mobile: false },
        { width: 1280, height: 800, mobile: false },
        { width: 390, height: 844, mobile: true },
        { width: 360, height: 740, mobile: true },
      ]) {
        await setViewportAndWaitLayout(coordPage, vp.width, vp.height);
        await coordPage.evaluate(() => window.scrollTo(0, 0));
        await expectNoOverflowInPageAndDialogs(coordPage);
        await expectInViewport(
          coordPage,
          coordPage.getByRole('button', { name: 'Tạo nhóm', exact: true }),
        );
        const alphaRow = coordPage.getByTestId(`team-row-${teamAlpha!.id}`);
        await alphaRow.evaluate((el) => el.scrollIntoView({ block: 'center' }));
        await expectInViewport(coordPage, alphaRow);
        if (vp.mobile) {
          await expectAllTouchTargets(coordPage.getByRole('main'), 48);
          const pageStationFilter = coordPage.getByRole('combobox', { name: 'Lọc theo trạm' });
          await expectMinInputFontSize(pageStationFilter, 16, 'Page station filter');
          await assertMobileDropdownTouchTargets(pageStationFilter, tree.level3.name);
        }

        await coordPage
          .getByRole('button', { name: `Sửa nhóm ${teamAlphaName}`, exact: true })
          .click();
        await waitModalReady(editDialog);
        await expect(editDialog.getByLabel(eng1.full_name, { exact: true })).toBeVisible();
        await expect(
          editDialog.getByRole('button', { name: 'Xóa lựa chọn', exact: true }),
        ).toBeVisible();
        await expectNoOverflowInPageAndDialogs(coordPage);

        const activeCheckbox = editDialog.getByLabel('Đang hoạt động', { exact: true });
        await activeCheckbox.scrollIntoViewIfNeeded();
        // B2: immediately after the SAME single scroll, BOTH last field and Save MUST be in viewport.
        await expectInViewport(coordPage, activeCheckbox);
        await expectInViewport(
          coordPage,
          editDialog.getByRole('button', { name: 'Lưu', exact: true }),
        );

        if (vp.mobile) {
          const modalScrollable = await editDialog
            .locator('form > div')
            .first()
            .evaluate((el) => el.scrollHeight > el.clientHeight);
          expectSafe(
            modalScrollable,
            'B2: mobile edit dialog body must genuinely scroll with members list',
          );
          await expectAllTouchTargets(editDialog.getByTestId('team-members-list'), 48);
          await expectAllTouchTargets(editDialog, 48);

          // B4: verify computed font-size >= 16px on all 3 modal inputs on BOTH 390x844 and 360x740
          await expectMinInputFontSize(
            editDialog.getByRole('combobox', { name: /Trạm dịch vụ/i }),
            16,
            'Modal station select',
          );
          await expectMinInputFontSize(
            editDialog.getByRole('textbox', { name: /Tên nhóm/i }),
            16,
            'Modal team name input',
          );
          const modalLeadSelect = editDialog.getByRole('combobox', { name: /Trưởng nhóm/i });
          await expectMinInputFontSize(modalLeadSelect, 16, 'Modal team lead select');

          // B3: open Team lead dropdown listbox and measure option touch targets >= 48px
          await assertMobileDropdownTouchTargets(modalLeadSelect, lead1.full_name);
        }

        await editDialog.getByRole('button', { name: 'Đóng', exact: true }).click();
        await expect(editDialog).toBeHidden();
      }

      // 07B-3: E2E station switch on create form clears lead and candidates immediately
      await setViewportAndWaitLayout(coordPage, 1440, 900);
      await coordPage.getByRole('button', { name: 'Tạo nhóm', exact: true }).click();
      await waitModalReady(createDialog);
      await createDialog.getByRole('combobox', { name: /Trạm dịch vụ/i }).click();
      await coordPage.getByRole('option', { name: tree.level3.name, exact: true }).click();
      const eng1OnCreate = createDialog.getByLabel(new RegExp(`^${eng1.full_name}`));
      await expect(eng1OnCreate).toBeVisible();
      await createDialog.getByRole('combobox', { name: /Trưởng nhóm/i }).click();
      await coordPage.getByRole('option', { name: lead1.full_name, exact: true }).click();

      // Switch to siblingStation -> lead1 & eng1 cleared, leadSibling shown
      await createDialog.getByRole('combobox', { name: /Trạm dịch vụ/i }).click();
      await coordPage.getByRole('option', { name: siblingStation.name, exact: true }).click();
      await expect(eng1OnCreate).toHaveCount(0);
      await expect(createDialog.getByRole('combobox', { name: /Trưởng nhóm/i })).toHaveValue('');
      await expect(createDialog.getByLabel(leadSibling.full_name, { exact: true })).toBeVisible();
      await createDialog.getByRole('button', { name: 'Đóng', exact: true }).click();
      await expect(createDialog).toBeHidden();

      // Switch COORD locale to EN while Team Alpha STILL has 2 members -> capture EN change-lead screenshots BEFORE Save (B5)!
      const enRes = await apiCall(coordHandle.session, 'PUT', '/me', {
        data: {
          full_name: coordHandle.session.me.full_name,
          email: coordHandle.session.me.email,
          phone: coordHandle.session.me.phone,
          locale: 'en',
        },
      });
      expect(enRes.status()).toBe(200);

      await withLiveServers(() => coordPage.reload());
      await expect(coordPage.getByRole('heading', { level: 1 })).toHaveText('Technician teams');
      await expect(coordPage.getByTestId(`team-row-${teamAlpha!.id}`)).toContainText('2 members');
      await expect(coordPage.getByTestId(`team-row-${teamBeta.id}`)).toContainText('1 member');

      // B5 EN: open edit on Team Alpha (2 members checked), select new lead (lead1) BEFORE clicking Save!
      await coordPage
        .getByRole('button', { name: `Edit team ${teamAlphaName}`, exact: true })
        .click();
      await waitModalReady(editDialog);
      await expect(editDialog.getByRole('heading', { name: 'Edit technician team' })).toBeVisible();
      await expect(editDialog.getByLabel(eng1.full_name, { exact: true })).toBeChecked();
      await expect(editDialog.getByLabel(eng2.full_name, { exact: true })).toBeChecked();
      await editDialog.getByRole('combobox', { name: /Team lead/i }).click();
      await coordPage.getByRole('option', { name: lead1.full_name, exact: true }).click();
      await expectNoOverflowInPageAndDialogs(coordPage);
      await maybeCaptureScreenshot(coordPage, 'ad06-coord-change-lead-en-1440x900.png');

      await setViewportAndWaitLayout(coordPage, 390, 844);
      await expectNoOverflowInPageAndDialogs(coordPage);
      await expectAllTouchTargets(editDialog, 48);
      await maybeCaptureScreenshot(coordPage, 'ad06-coord-change-lead-en-390x844.png');

      await editDialog.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(editDialog).toBeHidden();

      // 07B-1: Remove all members deliberately via Clear selection and set active=false -> verify ALL 5 fields after reload (A13)
      await setViewportAndWaitLayout(coordPage, 1440, 900);
      await coordPage
        .getByRole('button', { name: `Edit team ${teamAlphaName}`, exact: true })
        .click();
      await waitModalReady(editDialog);
      await expect(editDialog.getByLabel(eng1.full_name, { exact: true })).toBeVisible();
      await editDialog.getByRole('button', { name: 'Clear selection', exact: true }).click();
      await editDialog.getByLabel('Active', { exact: true }).uncheck();
      await editDialog.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(editDialog).toBeHidden();

      await withLiveServers(() => coordPage.reload());
      const teamsAfterClear = await listTeamsViaApi(apiCall, coordHandle.session);
      const alphaCleared = teamsAfterClear.find((t) => t.id === teamAlpha!.id);
      expectSafe(
        alphaCleared !== undefined &&
          alphaCleared.station_id === tree.level3.id &&
          alphaCleared.name === teamAlphaName &&
          alphaCleared.lead_user_id === lead2.id &&
          alphaCleared.members.length === 0 &&
          alphaCleared.active === false,
        '07B-1 clearing all members and active=false preserves station, name, lead and persists across reload',
      );

      // Capture EN empty-team screenshots (0 members)
      await expect(coordPage.getByTestId(`team-row-${teamAlpha!.id}`)).toContainText('0 members');
      await expectNoOverflowInPageAndDialogs(coordPage);
      await maybeCaptureScreenshot(coordPage, 'ad06-empty-team-en-1440x900.png');

      await setViewportAndWaitLayout(coordPage, 390, 844);
      await expectNoOverflowInPageAndDialogs(coordPage);
      await expectAllTouchTargets(coordPage.getByRole('main'), 48);
      await maybeCaptureScreenshot(coordPage, 'ad06-empty-team-en-390x844.png');

      // B1 E2E: rename Team Alpha to a 200-char unbroken name and verify notice banner wraps cleanly with 0 overflow on 390x844 and 360x740
      const unbrokenLongName = 'T'.repeat(200);
      await coordPage
        .getByRole('button', { name: `Edit team ${teamAlphaName}`, exact: true })
        .click();
      await waitModalReady(editDialog);
      await editDialog.getByRole('textbox', { name: /Team name/i }).fill(unbrokenLongName);
      await editDialog.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(editDialog).toBeHidden();

      for (const vp of [
        { width: 390, height: 844 },
        { width: 360, height: 740 },
      ]) {
        await setViewportAndWaitLayout(coordPage, vp.width, vp.height);
        const statusBanner = coordPage.getByRole('status');
        await expect(statusBanner).toBeVisible();
        await expectNoOverflowInPageAndDialogs(coordPage);
        await statusBanner.scrollIntoViewIfNeeded();
        await expectInViewport(coordPage, statusBanner);
        await expectAllTouchTargets(coordPage.getByRole('main'));
        const bannerMetrics = await statusBanner.evaluate((el) => ({
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
          right: el.getBoundingClientRect().right,
          text: el.textContent ?? '',
        }));
        expectSafe(
          bannerMetrics.scrollWidth <= bannerMetrics.clientWidth &&
            bannerMetrics.right <= vp.width + 1 &&
            bannerMetrics.text.includes(unbrokenLongName),
          'B1: 200-char unbroken team name in status notice must wrap cleanly without overflow or clipping',
        );
      }

      expectSafe(usersEndpointCalls === 0, 'COORD on AD-06 must never call /users');
    } finally {
      await coordHandle.close();
    }
  });

  test('07B-4, 07B-5 [Hồi quy], 07B-6 [Hồi quy], 07B-7: team.view and no-perm access guards, direct API 403/404/422 regressions, and 2-session 409 CONFLICT without losing existing members', async ({
    browser,
    adminSession,
    apiCall,
    loginSession,
    loginWithPermissions,
    withLiveServers,
  }) => {
    const suffix = randomBytes(3).toString('hex');
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);

    const coordHandle = await createAndLoginRoleUser(browser, apiCall, loginSession, adminSession, {
      username: `coord2.${suffix}`,
      full_name: `Điều Phối 2 ${suffix}`,
      role_codes: ['COORD'],
      station_ids: [tree.level2.id],
      all_stations: false,
    });
    const teamLeadHandle = await createAndLoginRoleUser(
      browser,
      apiCall,
      loginSession,
      adminSession,
      {
        username: `tlview.${suffix}`,
        full_name: `Trưởng Nhóm Xem ${suffix}`,
        role_codes: ['TEAM_LEAD'],
        station_ids: [tree.level3.id],
        all_stations: false,
      },
    );

    try {
      const noPermSession = await loginWithPermissions({
        permissions: ['audit.view'],
        allStations: true,
      });

      const leadOther = (
        await createUserViaApi(apiCall, adminSession, {
          username: `leadother.${suffix}`,
          full_name: `Trưởng Khác ${suffix}`,
          role_codes: ['TEAM_LEAD'],
          station_ids: [tree.level3.id],
          all_stations: false,
        })
      ).user;
      const engExisting = (
        await createUserViaApi(apiCall, adminSession, {
          username: `engkeep.${suffix}`,
          full_name: `KTV Cũ ${suffix}`,
          role_codes: ['ENG'],
          station_ids: [tree.level3.id],
          all_stations: false,
        })
      ).user;
      const engRace = (
        await createUserViaApi(apiCall, adminSession, {
          username: `engrace.${suffix}`,
          full_name: `KTV Tranh Chấp ${suffix}`,
          role_codes: ['ENG'],
          station_ids: [tree.level3.id],
          all_stations: false,
        })
      ).user;
      const leadOut = (
        await createUserViaApi(apiCall, adminSession, {
          username: `leadout.${suffix}`,
          full_name: `Trưởng Ngoài Phạm Vi ${suffix}`,
          role_codes: ['TEAM_LEAD'],
          station_ids: [tree.otherRoot.id],
          all_stations: false,
        })
      ).user;
      const engOut = (
        await createUserViaApi(apiCall, adminSession, {
          username: `engout.${suffix}`,
          full_name: `KTV Ngoài Phạm Vi ${suffix}`,
          role_codes: ['ENG'],
          station_ids: [tree.otherRoot.id],
          all_stations: false,
        })
      ).user;

      // Team 1: led by teamLeadHandle; Team Joined: led by leadOther where teamLeadHandle is ONLY a member;
      // Team 2: unrelated team at level3 (led by leadOther with engExisting); Team Out: outside COORD scope
      const team1 = await createTeamViaApi(apiCall, adminSession, {
        station_id: tree.level3.id,
        name: `Nhóm Của Lead ${suffix}`,
        lead_user_id: teamLeadHandle.user.id,
        active: true,
      });
      const teamJoinedCreated = await createTeamViaApi(apiCall, adminSession, {
        station_id: tree.level3.id,
        name: `Nhóm Tham Gia ${suffix}`,
        lead_user_id: leadOther.id,
        active: true,
      });
      const teamJoined = await updateTeamViaApi(apiCall, adminSession, teamJoinedCreated.id, {
        name: teamJoinedCreated.name,
        lead_user_id: leadOther.id,
        active: true,
        member_ids: [teamLeadHandle.user.id],
        base_version: teamJoinedCreated.version,
      });
      const team2Created = await createTeamViaApi(apiCall, adminSession, {
        station_id: tree.level3.id,
        name: `Nhóm Đích ${suffix}`,
        lead_user_id: leadOther.id,
        active: true,
      });
      const team2 = await updateTeamViaApi(apiCall, adminSession, team2Created.id, {
        name: team2Created.name,
        lead_user_id: leadOther.id,
        active: true,
        member_ids: [engExisting.id],
        base_version: team2Created.version,
      });
      const teamOut = await createTeamViaApi(apiCall, adminSession, {
        station_id: tree.otherRoot.id,
        name: `Nhóm Ngoài ${suffix}`,
        lead_user_id: leadOut.id,
        active: true,
      });

      // 07B-4 & A13: TEAM_LEAD (team.view only) sees BOTH led team (team1) AND member-only team (teamJoined),
      // excluding unrelated team2 and out-of-scope teamOut; cannot open /nhom-ktv, 0 GET /teams/candidates.
      const leadVisibleTeams = await listTeamsViaApi(apiCall, teamLeadHandle.session);
      expectExactIdSet(
        leadVisibleTeams.map((t) => t.id),
        [team1.id, teamJoined.id],
        '07B-4 team.view sees exact teams led or joined (and excludes unrelated/out-of-scope teams)',
      );

      const leadPage = await teamLeadHandle.session.context.newPage();
      let leadCandidateCalls = 0;
      leadPage.on('request', (req) => {
        if (new URL(req.url()).pathname === '/api/v1/teams/candidates') {
          leadCandidateCalls += 1;
        }
      });
      await leadPage.setViewportSize({ width: 1440, height: 900 });
      await withLiveServers(() => leadPage.goto('/tai-khoan'));
      await expect(leadPage.getByRole('link', { name: 'Nhóm KTV' })).toHaveCount(0);
      await withLiveServers(() => leadPage.goto('/nhom-ktv'));
      await expect(leadPage.getByRole('heading', { level: 1 })).toHaveText('Không có quyền');
      await expect(leadPage.getByRole('button', { name: 'Tạo nhóm' })).toHaveCount(0);
      expectSafe(leadCandidateCalls === 0, 'team.view user must never request /teams/candidates');

      // 07B-4: User lacking both team.view and team.manage cannot enter /nhom-ktv and sends 0 GET /teams
      const noPermPage = await noPermSession.context.newPage();
      let noPermTeamCalls = 0;
      noPermPage.on('request', (req) => {
        const p = new URL(req.url()).pathname;
        if (p === '/api/v1/teams' || p === '/api/v1/teams/candidates') {
          noPermTeamCalls += 1;
        }
      });
      await noPermPage.setViewportSize({ width: 1440, height: 900 });
      await withLiveServers(() => noPermPage.goto('/nhom-ktv'));
      await expect(noPermPage.getByRole('heading', { level: 1 })).toHaveText('Không có quyền');
      expectSafe(noPermTeamCalls === 0, 'User without team permissions must send 0 GET /teams');

      // 07B-5 [Hồi quy]: Direct API 403 for team.view writes/candidates and 404 for out-of-scope COORD
      const snap1 = await listTeamsViaApi(apiCall, adminSession);
      expect(
        (
          await apiCall(teamLeadHandle.session, 'POST', '/teams', {
            data: {
              station_id: tree.level3.id,
              name: 'Forbidden Post',
              lead_user_id: teamLeadHandle.user.id,
              active: true,
            },
          })
        ).status(),
      ).toBe(403);
      expect(
        (
          await apiCall(teamLeadHandle.session, 'PUT', `/teams/${team1.id}`, {
            data: {
              name: 'Forbidden Put',
              lead_user_id: teamLeadHandle.user.id,
              active: true,
              member_ids: [],
              base_version: team1.version,
            },
          })
        ).status(),
      ).toBe(403);
      expect(
        (
          await apiCall(
            teamLeadHandle.session,
            'GET',
            `/teams/candidates?station_id=${tree.level3.id}`,
          )
        ).status(),
      ).toBe(403);
      expectTeamsUnchanged(snap1, await listTeamsViaApi(apiCall, adminSession), 'After 07B-5 403');

      expect(
        (
          await apiCall(coordHandle.session, 'PUT', `/teams/${teamOut.id}`, {
            data: {
              name: 'Out of scope put',
              lead_user_id: leadOut.id,
              active: true,
              member_ids: [],
              base_version: teamOut.version,
            },
          })
        ).status(),
      ).toBe(404);
      expect(
        (
          await apiCall(
            coordHandle.session,
            'GET',
            `/teams/candidates?station_id=${tree.otherRoot.id}`,
          )
        ).status(),
      ).toBe(404);
      expectTeamsUnchanged(snap1, await listTeamsViaApi(apiCall, adminSession), 'After 07B-5 404');

      // 07B-6 [Hồi quy]: 422 TEAM_LEAD_NOT_ELIGIBLE, TEAM_LEAD_OUT_OF_SCOPE, TEAM_MEMBER_OUT_OF_SCOPE
      const resNotEligible = await apiCall(coordHandle.session, 'POST', '/teams', {
        data: {
          station_id: tree.level3.id,
          name: 'Invalid Lead Role',
          lead_user_id: engExisting.id,
          active: true,
        },
      });
      expect(resNotEligible.status()).toBe(422);
      expectSafe(
        ((await resNotEligible.json()) as { code?: string }).code === 'TEAM_LEAD_NOT_ELIGIBLE',
        'Non-TEAM_LEAD user must return TEAM_LEAD_NOT_ELIGIBLE',
      );

      const resLeadOut = await apiCall(coordHandle.session, 'POST', '/teams', {
        data: {
          station_id: tree.level3.id,
          name: 'Lead Outside Station',
          lead_user_id: leadOut.id,
          active: true,
        },
      });
      expect(resLeadOut.status()).toBe(422);
      const leadOutBody = (await resLeadOut.json()) as { code?: string; details?: unknown };
      expectSafe(
        leadOutBody.code === 'TEAM_LEAD_OUT_OF_SCOPE' && leadOutBody.details === undefined,
        'Out-of-scope lead must return TEAM_LEAD_OUT_OF_SCOPE without details',
      );

      const resMemberOut = await apiCall(coordHandle.session, 'PUT', `/teams/${team2.id}`, {
        data: {
          name: team2.name,
          lead_user_id: leadOther.id,
          active: true,
          member_ids: [engExisting.id, engOut.id],
          base_version: team2.version,
        },
      });
      expect(resMemberOut.status()).toBe(422);
      expectSafe(
        ((await resMemberOut.json()) as { code?: string }).code === 'TEAM_MEMBER_OUT_OF_SCOPE',
        'Out-of-scope member must return TEAM_MEMBER_OUT_OF_SCOPE',
      );
      expectTeamsUnchanged(snap1, await listTeamsViaApi(apiCall, adminSession), 'After 07B-6 422');

      // 07B-7: Two-session 409 CONFLICT when another session assigns engRace to active team1 before Save
      const coordPage = await coordHandle.session.context.newPage();
      await coordPage.setViewportSize({ width: 1440, height: 900 });
      await withLiveServers(() => coordPage.goto('/nhom-ktv'));
      await expect(coordPage.getByTestId(`team-row-${team2.id}`)).toBeVisible();

      await coordPage.getByRole('button', { name: `Sửa nhóm ${team2.name}`, exact: true }).click();
      const editDialog = coordPage.getByRole('dialog');
      await waitModalReady(editDialog);
      await expect(editDialog.getByLabel(engRace.full_name, { exact: true })).toBeVisible();
      await editDialog.getByLabel(engRace.full_name, { exact: true }).check();

      // Independent session (ADMIN) assigns engRace to active team1 BEFORE COORD clicks Save!
      await updateTeamViaApi(apiCall, adminSession, team1.id, {
        name: team1.name,
        lead_user_id: teamLeadHandle.user.id,
        active: true,
        member_ids: [engRace.id],
        base_version: team1.version,
      });

      const conflictRespPromise = coordPage.waitForResponse(
        (resp) =>
          resp.request().method() === 'PUT' &&
          new URL(resp.url()).pathname === `/api/v1/teams/${team2.id}`,
      );
      await editDialog.getByRole('button', { name: 'Lưu', exact: true }).click();
      const conflictResp = await conflictRespPromise;
      expect(conflictResp.status()).toBe(409);
      const conflictBody = (await conflictResp.json()) as { code?: string };
      expectSafe(
        conflictBody.code === 'CONFLICT',
        '07B-7 real API 409 response must return code CONFLICT',
      );

      const conflictAlert = editDialog.getByRole('alert');
      await expect(conflictAlert).toBeVisible();
      const alertTextVi = ((await conflictAlert.textContent()) ?? '').trim();
      expectSafe(
        alertTextVi === 'Thao tác không phù hợp với trạng thái hiện tại.' &&
          !alertTextVi.includes(String(engRace.id)),
        '07B-7 409 conflict VI alert must match fixed translation without leaking details.user_id',
      );
      await maybeCaptureScreenshot(coordPage, 'ad06-member-conflict-vi-1440x900.png');

      await setViewportAndWaitLayout(coordPage, 390, 844);
      await expectNoOverflowInPageAndDialogs(coordPage);
      await maybeCaptureScreenshot(coordPage, 'ad06-member-conflict-vi-390x844.png');

      // Verify Team 2 did NOT lose its original member engExisting on the server!
      const teamsAfterConflict = await listTeamsViaApi(apiCall, adminSession);
      const team2AfterConflict = teamsAfterConflict.find((t) => t.id === team2.id);
      expectExactIdSet(
        (team2AfterConflict?.members ?? []).map((m) => m.id),
        [engExisting.id],
        '07B-7 after 409 conflict team2 must retain original members',
      );

      // Capture EN member conflict screenshots as well
      const enRes = await apiCall(coordHandle.session, 'PUT', '/me', {
        data: {
          full_name: coordHandle.session.me.full_name,
          email: coordHandle.session.me.email,
          phone: coordHandle.session.me.phone,
          locale: 'en',
        },
      });
      expect(enRes.status()).toBe(200);

      await setViewportAndWaitLayout(coordPage, 1440, 900);
      await withLiveServers(() => coordPage.reload());
      await coordPage.getByRole('button', { name: `Edit team ${team2.name}`, exact: true }).click();
      await waitModalReady(editDialog);
      await editDialog.getByLabel(new RegExp(engRace.full_name)).check();
      await editDialog.getByRole('button', { name: 'Save', exact: true }).click();
      const conflictAlertEn = editDialog.getByRole('alert');
      await expect(conflictAlertEn).toBeVisible();
      const alertTextEn = ((await conflictAlertEn.textContent()) ?? '').trim();
      expectSafe(
        alertTextEn === 'This action conflicts with the current state.' &&
          !alertTextEn.includes(String(engRace.id)),
        '07B-7 409 conflict EN alert must match fixed translation without leaking details.user_id',
      );
      await maybeCaptureScreenshot(coordPage, 'ad06-member-conflict-en-1440x900.png');

      await setViewportAndWaitLayout(coordPage, 390, 844);
      await expectNoOverflowInPageAndDialogs(coordPage);
      await maybeCaptureScreenshot(coordPage, 'ad06-member-conflict-en-390x844.png');

      // B1: engRace already belongs to active team1. POST succeeds, then PUT conflicts.
      await editDialog.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(editDialog).toBeHidden();
      await coordPage.getByRole('button', { name: 'Create team', exact: true }).click();
      const createDialog = coordPage.getByRole('dialog');
      await waitModalReady(createDialog);
      await createDialog.getByRole('combobox', { name: /Service station/i }).click();
      await coordPage.getByRole('option', { name: tree.level3.name, exact: true }).click();
      const longName = 'M'.repeat(200);
      await createDialog.getByRole('textbox', { name: /Team name/i }).fill(longName);
      const member = createDialog.getByLabel(new RegExp(engRace.full_name));
      await member.check();
      await createDialog.getByRole('combobox', { name: /Team lead/i }).click();
      await coordPage.getByRole('option', { name: leadOther.full_name, exact: true }).click();
      const save = createDialog.getByRole('button', { name: 'Save', exact: true });
      await save.click();
      const partial = createDialog
        .getByRole('alert')
        .filter({ hasText: 'members could not be added yet' });
      await expect(partial).toBeVisible();
      await expect(save).toBeEnabled();
      const cancel = createDialog.getByRole('button', { name: 'Cancel', exact: true });
      for (const vp of [
        { width: 390, height: 844 },
        { width: 360, height: 740 },
      ]) {
        await setViewportAndWaitLayout(coordPage, vp.width, vp.height);
        await partial.evaluate((el) => el.scrollIntoView({ block: 'center' }));
        // The shared overflow helper flags the "Team name" input itself, whose 200-char value
        // scrolls inside the input by design; measure the alert and the dialog directly instead.
        expectSafe(
          await partial.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
          'B1: the partial-create alert with a 200-char name must not overflow horizontally',
        );
        expectSafe(
          await createDialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
          'B1: the create dialog must not overflow horizontally while the alert is shown',
        );
        expectSafe(
          await coordPage.evaluate(
            () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
          ),
          'B1: the page must not scroll horizontally while the alert is shown',
        );
        await expectInViewport(coordPage, partial);
        await expectAllTouchTargets(createDialog);
        expectSafe(
          await partial.evaluate((el, name) => {
            const span = Array.from(el.querySelectorAll('span')).find((node) =>
              node.textContent?.includes(name),
            );
            return (
              !!span &&
              getComputedStyle(span).overflowWrap === 'anywhere' &&
              el.scrollWidth <= el.clientWidth
            );
          }, longName),
          'B1: partial create warning must wrap the complete name inside the dialog',
        );
        for (const action of [cancel, save]) {
          await expectInViewport(coordPage, action);
          await action.click({ trial: true });
        }
      }
      await member.uncheck();
      await save.click();
      await expect(createDialog).toBeHidden();
    } finally {
      await coordHandle.close();
      await teamLeadHandle.close();
    }
  });

  test('T10-16: two sessions edit the same team, stale save shows conflict in VI/EN at 1440x900 and 390x844, loading latest lets second user save both members', async ({
    browser,
    adminSession,
    apiCall,
    loginSession,
    withLiveServers,
  }) => {
    const suffix = randomBytes(3).toString('hex');
    const station = await createStationViaApi(apiCall, adminSession, {
      parent_id: null,
      name: `Trạm T10 ${suffix}`,
      type: 'OPT',
      province: 'Hà Nội',
      city: 'Hà Nội',
      active: true,
    });

    const coordA = await createAndLoginRoleUser(browser, apiCall, loginSession, adminSession, {
      username: `t10.coord.a.${suffix}`,
      full_name: `Điều Phối T10 A ${suffix}`,
      role_codes: ['COORD'],
      station_ids: [station.id],
      all_stations: false,
    });
    const coordB = await createAndLoginRoleUser(browser, apiCall, loginSession, adminSession, {
      username: `t10.coord.b.${suffix}`,
      full_name: `Điều Phối T10 B ${suffix}`,
      role_codes: ['COORD'],
      station_ids: [station.id],
      all_stations: false,
    });

    try {
      const lead = (
        await createUserViaApi(apiCall, adminSession, {
          username: `t10.lead.${suffix}`,
          full_name: `Trưởng Nhóm T10 ${suffix}`,
          role_codes: ['TEAM_LEAD'],
          station_ids: [station.id],
          all_stations: false,
        })
      ).user;
      const eng1 = (
        await createUserViaApi(apiCall, adminSession, {
          username: `t10.eng1.${suffix}`,
          full_name: `KTV T10 Một ${suffix}`,
          role_codes: ['ENG'],
          station_ids: [station.id],
          all_stations: false,
        })
      ).user;
      const eng2 = (
        await createUserViaApi(apiCall, adminSession, {
          username: `t10.eng2.${suffix}`,
          full_name: `KTV T10 Hai ${suffix}`,
          role_codes: ['ENG'],
          station_ids: [station.id],
          all_stations: false,
        })
      ).user;

      const teamVi = await createTeamViaApi(apiCall, adminSession, {
        station_id: station.id,
        name: `Nhóm Đồng Thời VI ${suffix}`,
        lead_user_id: lead.id,
        active: true,
      });
      const teamEn = await createTeamViaApi(apiCall, adminSession, {
        station_id: station.id,
        name: `Nhóm Đồng Thời EN ${suffix}`,
        lead_user_id: lead.id,
        active: true,
      });

      const pageA = await coordA.session.context.newPage();
      const pageB = await coordB.session.context.newPage();

      const setLocale = async (
        session: typeof coordA.session,
        locale: 'vi' | 'en',
      ): Promise<void> => {
        const res = await apiCall(session, 'PUT', '/me', {
          data: {
            full_name: session.me.full_name,
            email: session.me.email,
            phone: session.me.phone,
            locale,
          },
        });
        expect(res.status()).toBe(200);
      };

      const labelsFor = (locale: 'vi' | 'en') =>
        locale === 'vi'
          ? {
              editTeam: (name: string) => `Sửa nhóm ${name}`,
              save: 'Lưu',
              cancel: 'Hủy',
              loadLatest: 'Tải bản mới',
              teamName: 'Tên nhóm',
            }
          : {
              editTeam: (name: string) => `Edit team ${name}`,
              save: 'Save',
              cancel: 'Cancel',
              loadLatest: 'Load latest version',
              teamName: 'Team name',
            };

      // Parameterized two-session conflict scenario: full merge flow on (vi, 1440x900) & (en, 390x844).
      const runTwoSessionTeamConflict = async (opts: {
        team: TeamDto;
        locale: 'vi' | 'en';
        width: number;
        height: number;
        screenshotName: string;
        firstMember: typeof eng1;
        secondMember: typeof eng2;
      }): Promise<void> => {
        const { team, locale, width, height, screenshotName, firstMember, secondMember } = opts;
        const ui = labelsFor(locale);
        const startTeam = (await listTeamsViaApi(apiCall, adminSession)).find(
          (item) => item.id === team.id,
        );
        expectSafe(
          startTeam !== undefined && typeof startTeam.version === 'number',
          'T10-16 team must exist with version before two-session conflict flow',
        );
        const startVersion = startTeam!.version;

        await setLocale(coordA.session, locale);
        await setLocale(coordB.session, locale);
        await pageA.setViewportSize({ width, height });
        await pageB.setViewportSize({ width, height });

        await withLiveServers(() => pageA.goto('/nhom-ktv'));
        await withLiveServers(() => pageB.goto('/nhom-ktv'));
        await setViewportAndWaitLayout(pageA, width, height);
        await setViewportAndWaitLayout(pageB, width, height);
        await expectState(pageA.getByTestId(`team-row-${team.id}`), 'visible', 'Dòng nhóm phiên A');
        await expectState(pageB.getByTestId(`team-row-${team.id}`), 'visible', 'Dòng nhóm phiên B');

        // Both sessions open the same team at startVersion.
        await clickSafely(
          pageA.getByRole('button', { name: ui.editTeam(team.name), exact: true }),
          'Nút sửa nhóm phiên A',
        );
        const dialogA = pageA.getByRole('dialog');
        await waitModalReady(dialogA);
        await expectState(
          memberCheckbox(dialogA, firstMember.full_name),
          'visible',
          'Ô chọn thành viên phiên A',
        );

        await clickSafely(
          pageB.getByRole('button', { name: ui.editTeam(team.name), exact: true }),
          'Nút sửa nhóm phiên B',
        );
        const dialogB = pageB.getByRole('dialog');
        await waitModalReady(dialogB);
        await expectState(
          memberCheckbox(dialogB, secondMember.full_name),
          'visible',
          'Ô chọn thành viên phiên B',
        );

        // Session A adds firstMember and saves -> startVersion + 1 with [firstMember].
        await setCheckedSafely(
          memberCheckbox(dialogA, firstMember.full_name),
          true,
          'Chọn thành viên phiên A',
        );
        await clickSafely(
          dialogA.getByRole('button', { name: ui.save, exact: true }),
          'Nút lưu phiên A',
        );
        await expectState(dialogA, 'hidden', 'Hộp phiên A sau khi lưu');

        // Session B adds secondMember and saves with stale base_version -> 409 STALE_VERSION.
        await setCheckedSafely(
          memberCheckbox(dialogB, secondMember.full_name),
          true,
          'Chọn thành viên phiên B',
        );
        const staleRespPromise = pageB.waitForResponse(
          (resp) =>
            resp.request().method() === 'PUT' &&
            new URL(resp.url()).pathname === `/api/v1/teams/${team.id}`,
        );
        await clickSafely(
          dialogB.getByRole('button', { name: ui.save, exact: true }),
          'Nút lưu phiên B',
        );
        const staleResp = await staleRespPromise;
        expect(staleResp.status()).toBe(409);
        expectSafe(
          ((await staleResp.json()) as { code?: string }).code === 'STALE_VERSION',
          'T10-16 second save must receive STALE_VERSION',
        );

        // Server still keeps only firstMember from Session A.
        const teamAfterStale = (await listTeamsViaApi(apiCall, adminSession)).find(
          (item) => item.id === team.id,
        );
        expectSafe(
          teamAfterStale?.version === startVersion + 1,
          'T10-16 server version must stay startVersion + 1 after stale PUT',
        );
        expectExactIdSet(
          (teamAfterStale?.members ?? []).map((m) => m.id),
          [firstMember.id],
          'T10-16 server must keep member added by first session',
        );

        // ConflictAlert visible, Save disabled, draft secondMember preserved, layout + screenshot.
        const loadLatestBtn = dialogB.getByRole('button', { name: ui.loadLatest, exact: true });
        await expectState(loadLatestBtn, 'visible', 'Nút tải bản mới');
        await expectState(loadLatestBtn, 'enabled', 'Nút tải bản mới');
        await expectState(
          dialogB.getByRole('button', { name: ui.save, exact: true }),
          'disabled',
          'Nút lưu lúc xung đột',
        );
        await expectState(
          memberCheckbox(dialogB, secondMember.full_name),
          'checked',
          'Ô chọn thành viên nháp phiên B',
        );
        await waitDialogLayoutSettled(pageB, dialogB, width, height);
        await expectNoOverflowInPageAndDialogs(pageB);
        if (width <= 390) {
          await touchTargetsSafely(dialogB, 'Hộp nhóm xung đột trên điện thoại');
        }
        await maybeCaptureScreenshot(pageB, screenshotName);

        // Load latest -> firstMember checked, secondMember unchecked; add secondMember and save -> both stored!
        await clickSafely(loadLatestBtn, 'Nút tải bản mới');
        await expectState(loadLatestBtn, 'hidden', 'Nút tải bản mới sau khi tải');
        await expectState(
          memberCheckbox(dialogB, firstMember.full_name),
          'checked',
          'Ô chọn thành viên từ bản mới',
        );
        await expectState(
          memberCheckbox(dialogB, secondMember.full_name),
          'unchecked',
          'Ô chọn thành viên chưa có trong bản mới',
        );
        await setCheckedSafely(
          memberCheckbox(dialogB, secondMember.full_name),
          true,
          'Chọn thêm thành viên phiên B sau khi tải bản mới',
        );
        await clickSafely(
          dialogB.getByRole('button', { name: ui.save, exact: true }),
          'Nút lưu lại phiên B',
        );
        await expectState(dialogB, 'hidden', 'Hộp phiên B sau khi lưu lại');

        const teamAfterMerge = (await listTeamsViaApi(apiCall, adminSession)).find(
          (item) => item.id === team.id,
        );
        expectSafe(
          teamAfterMerge?.version === startVersion + 2,
          'T10-16 saved team must reach startVersion + 2',
        );
        expectExactIdSet(
          (teamAfterMerge?.members ?? []).map((m) => m.id),
          [firstMember.id, secondMember.id],
          'T10-16 team must have both members after loading latest and saving',
        );
      };

      // Remaining two layout combinations: open to conflict, verify layout & touch targets, capture screenshot.
      const captureTeamConflictLayout = async (opts: {
        teamId: number;
        locale: 'vi' | 'en';
        width: number;
        height: number;
        screenshotName: string;
      }): Promise<void> => {
        const { teamId, locale, width, height, screenshotName } = opts;
        const ui = labelsFor(locale);
        const currentTeam = (await listTeamsViaApi(apiCall, adminSession)).find(
          (item) => item.id === teamId,
        );
        expectSafe(
          currentTeam !== undefined && typeof currentTeam.version === 'number',
          'T10-16 team must exist with version before layout conflict check',
        );
        const team = currentTeam!;

        await setLocale(coordB.session, locale);
        await pageB.setViewportSize({ width, height });
        await withLiveServers(() => pageB.goto('/nhom-ktv'));
        await setViewportAndWaitLayout(pageB, width, height);
        await clickSafely(
          pageB.getByRole('button', { name: ui.editTeam(team.name), exact: true }),
          'Nút sửa nhóm kiểm bố cục',
        );
        const dialogB = pageB.getByRole('dialog');
        await waitModalReady(dialogB);

        // Bump version on server while modal is open (version read from live GET response, never hardcoded).
        const bumpedName = `${team.name} V${team.version + 1}`;
        await updateTeamViaApi(apiCall, adminSession, team.id, {
          name: bumpedName,
          lead_user_id: team.lead_user_id,
          active: team.active,
          member_ids: team.members.map((m) => m.id),
          base_version: team.version,
        });

        await fillField(dialogB, ui.teamName, `${team.name} Draft`);
        await clickSafely(
          dialogB.getByRole('button', { name: ui.save, exact: true }),
          'Nút lưu tạo xung đột bố cục',
        );
        const loadBtn = dialogB.getByRole('button', { name: ui.loadLatest, exact: true });
        await expectState(loadBtn, 'visible', 'Nút tải bản mới kiểm bố cục');
        await expectState(loadBtn, 'enabled', 'Nút tải bản mới kiểm bố cục');
        await expectState(
          dialogB.getByRole('button', { name: ui.save, exact: true }),
          'disabled',
          'Nút lưu kiểm bố cục',
        );
        await waitDialogLayoutSettled(pageB, dialogB, width, height);
        await expectNoOverflowInPageAndDialogs(pageB);
        if (width <= 390) {
          await touchTargetsSafely(dialogB, 'Hộp nhóm xung đột trên điện thoại');
        }
        await maybeCaptureScreenshot(pageB, screenshotName);

        await clickSafely(loadBtn, 'Nút tải bản mới kiểm bố cục');
        expectSafe(
          (await readInputValue(
            dialogB.getByRole('textbox', { name: ui.teamName }),
            ui.teamName,
          )) === bumpedName,
          'T10-16 layout conflict Load latest must load server name',
        );
        await clickSafely(
          dialogB.getByRole('button', { name: ui.cancel, exact: true }),
          'Nút hủy hộp nhóm',
        );
        await expectState(dialogB, 'hidden', 'Hộp nhóm sau khi hủy');
      };

      // Full two-session merge flow on VI 1440x900 and EN 390x844 (per M11).
      await runTwoSessionTeamConflict({
        team: teamVi,
        locale: 'vi',
        width: 1440,
        height: 900,
        screenshotName: 't10-team-conflict-vi-1440x900.png',
        firstMember: eng1,
        secondMember: eng2,
      });

      // Clear eng1 & eng2 from teamVi before reusing them in teamEn full flow.
      const teamViLatest = (await listTeamsViaApi(apiCall, adminSession)).find(
        (item) => item.id === teamVi.id,
      );
      expectSafe(teamViLatest !== undefined, 'teamVi must exist after VI flow');
      await updateTeamViaApi(apiCall, adminSession, teamVi.id, {
        name: teamViLatest!.name,
        lead_user_id: teamViLatest!.lead_user_id,
        active: teamViLatest!.active,
        member_ids: [],
        base_version: teamViLatest!.version,
      });

      await runTwoSessionTeamConflict({
        team: teamEn,
        locale: 'en',
        width: 390,
        height: 844,
        screenshotName: 't10-team-conflict-en-390x844.png',
        firstMember: eng1,
        secondMember: eng2,
      });

      // Layout + screenshot checks on the two remaining combinations: VI 390x844 and EN 1440x900.
      await captureTeamConflictLayout({
        teamId: teamVi.id,
        locale: 'vi',
        width: 390,
        height: 844,
        screenshotName: 't10-team-conflict-vi-390x844.png',
      });
      await captureTeamConflictLayout({
        teamId: teamEn.id,
        locale: 'en',
        width: 1440,
        height: 900,
        screenshotName: 't10-team-conflict-en-1440x900.png',
      });

      // Station modal conflict layout + screenshots in VI & EN at 1440x900 & 390x844 (M11).
      const adminPage = await adminSession.context.newPage();
      const stationCombos: ReadonlyArray<{
        locale: 'vi' | 'en';
        width: number;
        height: number;
        screenshotName: string;
      }> = [
        {
          locale: 'vi',
          width: 1440,
          height: 900,
          screenshotName: 't10-station-conflict-vi-1440x900.png',
        },
        {
          locale: 'vi',
          width: 390,
          height: 844,
          screenshotName: 't10-station-conflict-vi-390x844.png',
        },
        {
          locale: 'en',
          width: 1440,
          height: 900,
          screenshotName: 't10-station-conflict-en-1440x900.png',
        },
        {
          locale: 'en',
          width: 390,
          height: 844,
          screenshotName: 't10-station-conflict-en-390x844.png',
        },
      ];
      try {
        for (const combo of stationCombos) {
          const stUi =
            combo.locale === 'vi'
              ? {
                  editStation: (name: string) => `Sửa trạm ${name}`,
                  stationName: 'Tên trạm',
                  save: 'Lưu',
                  cancel: 'Hủy',
                  loadLatest: 'Tải bản mới',
                }
              : {
                  editStation: (name: string) => `Edit station ${name}`,
                  stationName: 'Station name',
                  save: 'Save',
                  cancel: 'Cancel',
                  loadLatest: 'Load latest version',
                };
          await setLocale(adminSession, combo.locale);
          const currentStation = (await listStationsViaApi(apiCall, adminSession)).find(
            (s) => s.id === station.id,
          );
          expectSafe(
            currentStation !== undefined && typeof currentStation.version === 'number',
            'T10-16 station must exist with version before station conflict check',
          );
          const st = currentStation!;

          await adminPage.setViewportSize({ width: combo.width, height: combo.height });
          await withLiveServers(() => adminPage.goto('/tram'));
          await setViewportAndWaitLayout(adminPage, combo.width, combo.height);
          await clickSafely(
            adminPage.getByRole('button', { name: stUi.editStation(st.name), exact: true }),
            'Nút sửa trạm kiểm xung đột',
          );
          const stDialog = adminPage.getByRole('dialog');
          await waitModalReady(stDialog);

          const nextStationName = `Trạm T10 ${suffix} V${st.version + 1}`;
          const bumpRes = await apiCall(adminSession, 'PUT', `/stations/${st.id}`, {
            data: {
              parent_id: st.parent_id,
              name: nextStationName,
              type: st.type,
              province: st.province,
              city: st.city,
              active: st.active,
              base_version: st.version,
            },
          });
          expect(bumpRes.status()).toBe(200);

          await fillField(stDialog, stUi.stationName, `${st.name} Draft`);
          await clickSafely(
            stDialog.getByRole('button', { name: stUi.save, exact: true }),
            'Nút lưu trạm tạo xung đột',
          );
          const stLoadBtn = stDialog.getByRole('button', { name: stUi.loadLatest, exact: true });
          await expectState(stLoadBtn, 'visible', 'Nút tải bản mới trạm');
          await expectState(stLoadBtn, 'enabled', 'Nút tải bản mới trạm');
          await expectState(
            stDialog.getByRole('button', { name: stUi.save, exact: true }),
            'disabled',
            'Nút lưu trạm lúc xung đột',
          );
          await waitDialogLayoutSettled(adminPage, stDialog, combo.width, combo.height);
          await expectNoOverflowInPageAndDialogs(adminPage);
          if (combo.width <= 390) {
            await touchTargetsSafely(stDialog, 'Hộp trạm xung đột trên điện thoại');
          }
          await maybeCaptureScreenshot(adminPage, combo.screenshotName);

          await clickSafely(stLoadBtn, 'Nút tải bản mới trạm');
          expectSafe(
            (await readInputValue(
              stDialog.getByRole('textbox', { name: stUi.stationName }),
              stUi.stationName,
            )) === nextStationName,
            'T10-16 station Load latest must load server station name',
          );
          await clickSafely(
            stDialog.getByRole('button', { name: stUi.cancel, exact: true }),
            'Nút hủy hộp trạm',
          );
          await expectState(stDialog, 'hidden', 'Hộp trạm sau khi hủy');
        }
      } finally {
        await setLocale(adminSession, 'vi');
        await adminPage.close();
      }
    } finally {
      await blankPages(coordA.session.context);
      await blankPages(coordB.session.context);
      await coordA.close();
      await coordB.close();
    }
  });
});
