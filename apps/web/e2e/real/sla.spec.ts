import type { SlaLevelDto } from '@vpm/shared';
import { expectNoOverflowInPageAndDialogs, expectSafe } from '../helpers';
import { createCustomer } from './audit.fixture';
import { expect, test } from './fixture';
import {
  blankPages,
  expectMobileInputFont,
  getPreferenceViaApi,
  getSlaConfigViaApi,
  inViewportSafely,
  listAuditByEntity,
  listSlaLevelsViaApi,
  maybeCaptureSlaScreenshot,
  openSlaPage,
  readJsonSafely,
  safely,
  setLocaleViaApi,
  setViewportAndWaitLayout,
  SLA_VIEWPORTS,
  touchTargetsSafely,
  uniqueSuffix,
} from './sla.fixture';
import { createAndLoginRoleUser, createStationViaApi } from './teams.fixture';

test.describe('Real API E2E — SLA-01 Mức SLA và cấu hình khách hàng', () => {
  test.afterEach(async ({ browser }) => {
    await Promise.all(browser.contexts().map(blankPages));
  });

  test('11-1 & 11-12: quyền sla.manage, thiếu customer.view (0 GET /customers), thiếu sla.manage (0 GET /sla/*), COORD gọi thẳng 403', async ({
    adminSession,
    apiCall,
    loginWithPermissions,
    loginSession,
    browser,
    withLiveServers,
  }) => {
    test.setTimeout(90_000);
    const suffix = uniqueSuffix();
    const customer = await createCustomer(apiCall, adminSession, `NH Quyen ${suffix}`);
    const station = await createStationViaApi(apiCall, adminSession, {
      parent_id: null,
      name: `Tram Quyen ${suffix}`,
      type: 'OPT',
      province: 'Hà Nội',
      city: 'Hà Nội',
      active: true,
    });

    // 1. User with sla.manage ONLY (missing customer.view): can open /sla, edit levels, 0 GET /customers*
    const slaOnly = await loginWithPermissions({ permissions: ['sla.manage'] });
    const slaPage = await slaOnly.context.newPage();
    const customerGets: string[] = [];
    slaPage.on('request', (req) => {
      if (req.method() === 'GET' && new URL(req.url()).pathname.startsWith('/api/v1/customers')) {
        customerGets.push(new URL(req.url()).pathname);
      }
    });

    await withLiveServers(() => openSlaPage(slaPage));
    const configPanel = slaPage.getByTestId('sla-config-panel');
    await expect(configPanel).toContainText('Thiếu quyền Xem khách hàng');
    expectSafe(customerGets.length === 0, 'Thiếu customer.view không được phát GET /customers*');

    // Still able to create a level
    await slaPage.getByTestId('sla-level-create-btn').click();
    const dialog = slaPage.getByRole('dialog');
    await dialog.getByTestId('sla-level-name').fill(`Mức SLA Only ${suffix}`);
    await dialog.getByRole('button', { name: 'Lưu', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(slaPage.getByText(`Mức SLA Only ${suffix}`)).toBeVisible();
    expectSafe(customerGets.length === 0, 'Sau thao tác mức vẫn phải là 0 GET /customers*');

    // 2. User without sla.manage: no /sla nav item, direct /sla -> NoAccessPage, 0 GET /sla/*
    const noSla = await loginWithPermissions({ permissions: ['customer.view'] });
    const noSlaPage = await noSla.context.newPage();
    const slaGets: string[] = [];
    noSlaPage.on('request', (req) => {
      if (req.method() === 'GET' && new URL(req.url()).pathname.startsWith('/api/v1/sla')) {
        slaGets.push(new URL(req.url()).pathname);
      }
    });
    await withLiveServers(async () => {
      await noSlaPage.goto('/tai-khoan');
      await expect(noSlaPage.locator('nav').getByRole('link', { name: 'Mức SLA' })).toHaveCount(0);
      await noSlaPage.goto('/sla');
      await expect(noSlaPage.getByRole('heading', { name: 'Không có quyền' })).toBeVisible();
    });
    expectSafe(slaGets.length === 0, 'Thiếu sla.manage không được phát GET /sla/*');

    // 3. [Hồi quy] COORD calling GET/PUT on levels, config, calendars, holidays -> 403
    const coord = await createAndLoginRoleUser(browser, apiCall, loginSession, adminSession, {
      username: `coord.sla.${suffix}`,
      full_name: `Điều phối ${suffix}`,
      role_codes: ['COORD'],
      station_ids: [station.id],
      all_stations: false,
    });
    try {
      const levelsBefore = await listSlaLevelsViaApi(apiCall, adminSession);
      const firstId = levelsBefore[0]!.id;

      const checks = [
        await apiCall(coord.session, 'GET', '/sla/levels'),
        await apiCall(coord.session, 'PUT', `/sla/levels/${firstId}`, { data: { name: 'Hack' } }),
        await apiCall(coord.session, 'GET', `/customers/${customer.id}/sla-config`),
        await apiCall(coord.session, 'PUT', `/customers/${customer.id}/sla-config`, {
          data: {
            feedback_threshold_minutes: 30,
            early_arrival_warn_minutes: 180,
            subtract_pause: false,
            running_hours_per_day: 13,
            base_version: null,
          },
        }),
        await apiCall(coord.session, 'GET', '/sla/calendars'),
        await apiCall(coord.session, 'PUT', '/sla/holidays', {
          data: { calendar_id: 1, base_version: 1, holidays: [] },
        }),
      ];
      for (const res of checks) {
        expectSafe(res.status() === 403, 'COORD gọi thẳng API M4 phải trả 403');
      }
      const levelsAfter = await listSlaLevelsViaApi(apiCall, adminSession);
      expectSafe(levelsAfter[0]!.name === levelsBefore[0]!.name, 'Dữ liệu mức không đổi sau 403');
    } finally {
      await coord.close();
    }
  });

  test('11-2, 11-3, 11-4, 11-14, 11-15: mức khởi tạo, tạo mức, trùng tên, hai nhánh cam kết độc lập, tắt/bật, lưu cột và nhật ký', async ({
    adminSession,
    apiCall,
    withLiveServers,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix();
    const page = await adminSession.context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });

    await withLiveServers(() => openSlaPage(page));

    // Four seed levels with "Chưa khai"
    const seedLevels = await listSlaLevelsViaApi(apiCall, adminSession);
    expectSafe(seedLevels.length >= 4, 'Phải có ít nhất 4 mức SLA khởi tạo');
    await expect(page.getByText('Chưa khai').first()).toBeVisible();

    // Create new level -> created notice -> no auto PUT
    const newName = `Mức E2E ${suffix}`;
    await page.getByTestId('sla-level-create-btn').click();
    const createDialog = page.getByRole('dialog');
    await createDialog.getByTestId('sla-level-name').fill(newName);
    await createDialog.getByRole('button', { name: 'Lưu', exact: true }).click();
    await expect(createDialog).toBeHidden();
    await expect(page.getByText('Đã tạo. Mở mức này để khai giờ cam kết.')).toBeVisible();

    // Duplicate name (case-insensitive) -> specific error attached to Name input, keeps draft, rename & save
    await page.getByTestId('sla-level-create-btn').click();
    const dupDialog = page.getByRole('dialog');
    const dupNameInput = dupDialog.getByTestId('sla-level-name');
    await dupNameInput.fill(newName.toUpperCase());
    await dupDialog.getByRole('button', { name: 'Lưu', exact: true }).click();
    await expect(dupDialog.getByText('Tên mức đã có.')).toBeVisible();
    await expect(dupNameInput).toHaveAttribute('aria-invalid', 'true');
    const attachedErrorMatches = await safely(
      () =>
        dupNameInput.evaluate((input) => {
          const ids = [
            input.getAttribute('aria-errormessage') ?? '',
            input.getAttribute('aria-describedby') ?? '',
          ]
            .join(' ')
            .trim()
            .split(/\s+/)
            .filter(Boolean);
          return ids.some((id) =>
            document.getElementById(id)?.textContent?.includes('Tên mức đã có.'),
          );
        }),
      'Không đọc được lỗi gắn trên ô tên mức SLA',
    );
    expectSafe(attachedErrorMatches, 'Thông báo trùng tên phải gắn đúng vào ô tên mức SLA');
    await expect(dupNameInput).toHaveValue(newName.toUpperCase());
    await dupNameInput.fill(`${newName} 2`);
    await dupDialog.getByRole('button', { name: 'Lưu', exact: true }).click();
    await expect(dupDialog).toBeHidden();

    // Open newName for edit -> configure both commitment branches differently -> reload & verify
    await page.getByRole('button', { name: `Sửa mức SLA ${newName}`, exact: true }).click();
    const editDialog = page.getByRole('dialog');
    await expect(editDialog.getByRole('button', { name: 'Lưu', exact: true })).toBeDisabled();

    await editDialog.getByTestId('sla-without_part-response_hours').fill('1.5');
    await editDialog.getByTestId('sla-without_part-handling_hours').fill('3');
    await editDialog.getByTestId('sla-without_part-tat_hours').fill('6');
    await editDialog.getByTestId('sla-without_part-early_arrival_warn_minutes').fill('30');

    await editDialog.getByTestId('sla-with_part-response_hours').fill('2');
    await editDialog.getByTestId('sla-with_part-handling_hours').fill('5');
    await editDialog.getByTestId('sla-with_part-tat_hours').fill('10');
    await editDialog.getByTestId('sla-with_part-early_arrival_warn_minutes').fill('60');

    await editDialog.getByRole('button', { name: 'Lưu', exact: true }).click();
    await expect(editDialog).toBeHidden();

    await page.reload();
    await page.getByTestId('sla-level-create-btn').waitFor({ state: 'visible' });

    const afterCommit = (await listSlaLevelsViaApi(apiCall, adminSession)).find(
      (l) => l.name === newName,
    );
    expectSafe(
      afterCommit?.commitments.without_part?.version === 1 &&
        afterCommit?.commitments.with_part?.version === 1 &&
        afterCommit?.commitments.without_part?.tat_hours === 6 &&
        afterCommit?.commitments.with_part?.tat_hours === 10,
      'Hai nhánh cam kết phải lưu đúng phiên bản 1 và giờ khác nhau',
    );

    // Edit ONLY without_part -> with_part keeps version 1
    await page.getByRole('button', { name: `Sửa mức SLA ${newName}`, exact: true }).click();
    const editDialog2 = page.getByRole('dialog');
    await editDialog2.getByTestId('sla-without_part-tat_hours').fill('7');
    await editDialog2.getByRole('button', { name: 'Lưu', exact: true }).click();
    await expect(editDialog2).toBeHidden();

    const afterOneBranch = (await listSlaLevelsViaApi(apiCall, adminSession)).find(
      (l) => l.name === newName,
    );
    expectSafe(
      afterOneBranch?.commitments.without_part?.version === 2 &&
        afterOneBranch?.commitments.without_part?.tat_hours === 7 &&
        afterOneBranch?.commitments.with_part?.version === 1,
      'Sửa một nhánh phải giữ nguyên version nhánh kia',
    );

    // Deactivate then reactivate
    await page.getByRole('button', { name: `Sửa mức SLA ${newName}`, exact: true }).click();
    const editDialog3 = page.getByRole('dialog');
    await editDialog3.getByTestId('sla-level-active').uncheck();
    await expect(
      editDialog3.getByText('Mức SLA đã ngừng vẫn gắn với máy cũ, nhưng không gán mới được.'),
    ).toBeVisible();
    await editDialog3.getByRole('button', { name: 'Lưu', exact: true }).click();
    await expect(editDialog3).toBeHidden();
    const row = page.getByTestId(`sla-level-row-${afterCommit!.id}`);
    await expect(row).toContainText('Ngừng dùng');

    await page.getByRole('button', { name: `Sửa mức SLA ${newName}`, exact: true }).click();
    const editDialog4 = page.getByRole('dialog');
    await editDialog4.getByTestId('sla-level-active').check();
    await editDialog4.getByRole('button', { name: 'Lưu', exact: true }).click();
    await expect(editDialog4).toBeHidden();
    await expect(row).toContainText('Đang dùng');

    // [Hồi quy] 11-3 direct API checks: same values keep version, invalid bodies return 400
    const samePut = await apiCall(adminSession, 'PUT', `/sla/levels/${afterCommit!.id}`, {
      data: {
        commitments: [
          {
            with_part: false,
            response_hours: 1.5,
            handling_hours: 3,
            tat_hours: 7,
            early_arrival_warn_minutes: 30,
            base_version: 2,
          },
        ],
      },
    });
    expectSafe(samePut.status() === 200, 'PUT cùng giá trị phải trả 200');
    const sameDto = await readJsonSafely<SlaLevelDto>(samePut, 'PUT /sla/levels/:id cùng giá trị');
    expectSafe(
      sameDto.commitments.without_part?.version === 2,
      'PUT cùng giá trị không tăng version',
    );

    for (const badBody of [
      {
        commitments: [
          {
            with_part: true,
            response_hours: 1,
            handling_hours: 2,
            tat_hours: 3,
            early_arrival_warn_minutes: null,
            base_version: 1,
          },
          {
            with_part: true,
            response_hours: 2,
            handling_hours: 3,
            tat_hours: 4,
            early_arrival_warn_minutes: null,
            base_version: 1,
          },
        ],
      },
      {
        commitments: [
          {
            with_part: false,
            response_hours: 0,
            handling_hours: 2,
            tat_hours: 4,
            early_arrival_warn_minutes: null,
            base_version: 2,
          },
        ],
      },
      {
        commitments: [
          {
            with_part: false,
            response_hours: 1000.01,
            handling_hours: 2,
            tat_hours: 4,
            early_arrival_warn_minutes: null,
            base_version: 2,
          },
        ],
      },
      {
        commitments: [
          {
            with_part: false,
            response_hours: 1.123,
            handling_hours: 2,
            tat_hours: 4,
            early_arrival_warn_minutes: null,
            base_version: 2,
          },
        ],
      },
    ]) {
      const badRes = await apiCall(adminSession, 'PUT', `/sla/levels/${afterCommit!.id}`, {
        data: badBody,
      });
      expectSafe(badRes.status() === 400, 'Dữ liệu cam kết không hợp lệ phải trả 400');
    }

    // 11-14: Column preferences saved and restored on reload with empty filters_json
    await page.getByRole('button', { name: 'Cột hiển thị' }).click();
    const prefDialog = page.getByRole('dialog');
    await prefDialog.getByRole('checkbox', { name: 'Cập nhật lúc' }).uncheck();
    await prefDialog.getByRole('button', { name: 'Lưu tùy chọn' }).click();
    await expect(prefDialog).toBeHidden();

    const prefDto = await getPreferenceViaApi(apiCall, adminSession, 'SLA-01');
    expectSafe(
      JSON.stringify(prefDto.filters_json) === '{}' &&
        JSON.stringify(prefDto.columns_json) ===
          JSON.stringify(['without_part', 'with_part', 'active']),
      'Tùy chọn SLA-01 phải lưu đúng cột và filters_json rỗng',
    );
    await page.reload();
    await page.getByTestId('sla-level-create-btn').waitFor({ state: 'visible' });
    await expect(page.getByRole('columnheader', { name: 'Cập nhật lúc' })).toHaveCount(0);

    // 11-15 [Hồi quy]: Audit log contains sla_level and sla_commitment
    const levelAudits = await listAuditByEntity(apiCall, adminSession, 'sla_level');
    const commitAudits = await listAuditByEntity(apiCall, adminSession, 'sla_commitment');
    expectSafe(
      levelAudits.length > 0 && commitAudits.length > 0,
      'Nhật ký phải ghi đủ thực thể sla_level và sla_commitment',
    );
  });

  test('11-5, 11-15, 11-19: cấu hình mặc định lưu ngay thành v1, Enter ô tìm CustomerField không gửi PUT, sửa thành v2 và có audit', async ({
    adminSession,
    apiCall,
    withLiveServers,
  }) => {
    test.setTimeout(90_000);
    const suffix = uniqueSuffix();
    const customer = await createCustomer(apiCall, adminSession, `NH Cau Hinh ${suffix}`);

    const page = await adminSession.context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await withLiveServers(() => openSlaPage(page));

    const panel = page.getByTestId('sla-config-panel');
    await panel.getByRole('textbox', { name: 'Tìm khách hàng' }).fill(customer.name);
    await panel.getByRole('button', { name: 'Tìm', exact: true }).click();
    const selectInput = panel.getByRole('combobox', { name: 'Khách hàng' });
    await selectInput.click();
    await page.getByRole('option', { name: customer.name }).click();

    await expect(panel.getByTestId('sla-config-default-badge')).toBeVisible();
    await expect(panel.getByTestId('sla-config-feedback')).toHaveValue('30');
    await expect(panel.getByTestId('sla-config-warn')).toHaveValue('180');
    await expect(panel.getByTestId('sla-config-running-hours')).toHaveValue('13');
    await expect(panel.getByTestId('sla-config-subtract-pause')).not.toBeChecked();

    // Save defaults immediately -> rule_version 1, default badge disappears
    await panel.getByTestId('sla-config-save').click();
    await expect(panel.getByTestId('sla-config-default-badge')).toBeHidden();
    const cfgV1 = await getSlaConfigViaApi(apiCall, adminSession, customer.id);
    expectSafe(
      cfgV1.rule_version === 1 && cfgV1.is_default === false,
      'Lưu cấu hình mặc định phải tạo rule_version 1',
    );

    // 11-19 ca 3: edit running_hours_per_day (Save enabled), press Enter in CustomerField search -> 0 PUT
    let configPuts = 0;
    const expectedConfigPath = `/api/v1/customers/${customer.id}/sla-config`;
    page.on('request', (req) => {
      if (req.method() === 'PUT' && new URL(req.url()).pathname === expectedConfigPath) {
        configPuts += 1;
      }
    });
    await panel.getByTestId('sla-config-running-hours').fill('16');
    await expect(panel.getByTestId('sla-config-save')).toBeEnabled();
    await panel.getByRole('textbox', { name: 'Tìm khách hàng' }).focus();
    await page.keyboard.press('Enter');
    await expect(panel.getByTestId('sla-config-running-hours')).toHaveValue('16');
    expectSafe(configPuts === 0, 'Nhấn Enter ở ô tìm khách hàng không được gửi PUT cấu hình');

    // Click Save -> v2
    await panel.getByTestId('sla-config-save').click();
    await expect(panel.getByTestId('sla-config-version')).toContainText('2');
    const cfgV2 = await getSlaConfigViaApi(apiCall, adminSession, customer.id);
    expectSafe(
      cfgV2.rule_version === 2 && cfgV2.running_hours_per_day === 16,
      'Sửa lần 2 phải tăng rule_version lên 2',
    );

    // 11-15 audit
    const cfgAudits = await listAuditByEntity(apiCall, adminSession, 'sla_config');
    expectSafe(cfgAudits.length > 0, 'Nhật ký phải ghi thực thể sla_config');
  });

  test('11-11: hai phiên xung đột 409 STALE_VERSION cho cam kết, tải bản mới, ghép và lưu thành công', async ({
    adminSession,
    apiCall,
    loginWithPermissions,
    withLiveServers,
  }) => {
    test.setTimeout(90_000);
    const suffix = uniqueSuffix();
    const createRes = await apiCall(adminSession, 'POST', '/sla/levels', {
      data: { name: `Mức Xung Đột ${suffix}`, active: true },
    });
    expectSafe(createRes.status() === 201, 'POST /sla/levels phải trả 201');
    const level = await readJsonSafely<SlaLevelDto>(createRes, 'POST /sla/levels');

    // Seed v1 commitment
    const initRes = await apiCall(adminSession, 'PUT', `/sla/levels/${level.id}`, {
      data: {
        commitments: [
          {
            with_part: false,
            response_hours: 1,
            handling_hours: 2,
            tat_hours: 4,
            early_arrival_warn_minutes: 30,
            base_version: null,
          },
        ],
      },
    });
    expectSafe(initRes.status() === 200, 'PUT khởi tạo cam kết v1 phải trả 200');

    // Session A opens edit modal (freezes base_version = 1)
    const pageA = await adminSession.context.newPage();
    await pageA.setViewportSize({ width: 1440, height: 900 });
    await withLiveServers(() => openSlaPage(pageA));
    await pageA.getByRole('button', { name: `Sửa mức SLA ${level.name}` }).click();
    const dialogA = pageA.getByRole('dialog');
    await expect(dialogA.getByTestId('sla-without_part-response_hours')).toHaveValue('1');

    // Session B updates tat_hours -> 9 (now v2)
    const sessionB = await loginWithPermissions({ permissions: ['sla.manage'] });
    const updateB = await apiCall(sessionB, 'PUT', `/sla/levels/${level.id}`, {
      data: {
        commitments: [
          {
            with_part: false,
            response_hours: 1,
            handling_hours: 2,
            tat_hours: 9,
            early_arrival_warn_minutes: 30,
            base_version: 1,
          },
        ],
      },
    });
    expectSafe(updateB.status() === 200, 'Phiên B cập nhật lên v2 phải trả 200');

    // Session A changes response_hours -> 1.5 and saves -> 409 STALE_VERSION
    await dialogA.getByTestId('sla-without_part-response_hours').fill('1.5');
    await dialogA.getByRole('button', { name: 'Lưu', exact: true }).click();

    await expect(dialogA.getByText('Dữ liệu đã được cập nhật ở nơi khác')).toBeVisible();
    await expect(
      dialogA.getByText(
        'Bản ghi này đã thay đổi trước khi bạn lưu. Hãy tải bản mới nhất để ghép hoặc thay thế bản đang nhập.',
      ),
    ).toBeVisible();
    await expect(dialogA.getByTestId('stale-load-latest')).toBeVisible();
    await expect(dialogA.getByTestId('sla-without_part-response_hours')).toHaveValue('1.5');
    await expect(dialogA.getByRole('button', { name: 'Lưu', exact: true })).toBeDisabled();

    // Load latest -> merge -> both changes present -> save -> v3
    await dialogA.getByTestId('stale-load-latest').click();
    await expect(dialogA.getByTestId('stale-merge')).toBeVisible();
    await dialogA.getByTestId('stale-merge').click();

    await expect(dialogA.getByTestId('sla-without_part-response_hours')).toHaveValue('1.5');
    await expect(dialogA.getByTestId('sla-without_part-tat_hours')).toHaveValue('9');
    await dialogA.getByRole('button', { name: 'Lưu', exact: true }).click();
    await expect(dialogA).toBeHidden();

    const finalLevel = (await listSlaLevelsViaApi(apiCall, adminSession)).find(
      (l) => l.id === level.id,
    );
    expectSafe(
      finalLevel?.commitments.without_part?.version === 3 &&
        finalLevel?.commitments.without_part?.response_hours === 1.5 &&
        finalLevel?.commitments.without_part?.tat_hours === 9,
      'Sau ghép và lưu lại phải có đủ thay đổi của cả hai phiên ở version 3',
    );
  });

  test('11-18: [Bố cục] kiểm tra bốn khổ, vùng bấm, cỡ chữ điện thoại và ảnh vi/en của SLA-01', async ({
    adminSession,
    apiCall,
    loginWithPermissions,
    withLiveServers,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix();
    const customer = await createCustomer(apiCall, adminSession, `NH Layout ${suffix}`);
    const levelRes = await apiCall(adminSession, 'POST', '/sla/levels', {
      data: { name: `Mức Layout ${suffix}`, active: true },
    });
    expectSafe(levelRes.status() === 201, 'POST /sla/levels bố cục phải trả 201');
    const level = await readJsonSafely<SlaLevelDto>(levelRes, 'POST /sla/levels bố cục');
    await apiCall(adminSession, 'PUT', `/sla/levels/${level.id}`, {
      data: {
        commitments: [
          {
            with_part: false,
            response_hours: 1,
            handling_hours: 2,
            tat_hours: 4,
            early_arrival_warn_minutes: 30,
            base_version: null,
          },
          {
            with_part: true,
            response_hours: 2,
            handling_hours: 4,
            tat_hours: 8,
            early_arrival_warn_minutes: 60,
            base_version: null,
          },
        ],
      },
    });

    const page = await adminSession.context.newPage();
    await withLiveServers(() => openSlaPage(page));

    // Select customer to show unsaved default config
    const panel = page.getByTestId('sla-config-panel');
    await panel.getByRole('combobox', { name: 'Khách hàng' }).click();
    await page.getByRole('option', { name: customer.name }).click();
    await expect(panel.getByTestId('sla-config-default-badge')).toBeVisible();

    for (const vp of SLA_VIEWPORTS) {
      await setViewportAndWaitLayout(page, vp.width, vp.height);
      await expectNoOverflowInPageAndDialogs(page);
      const editBtn = page.getByRole('button', { name: `Sửa mức SLA ${level.name}`, exact: true });
      await inViewportSafely(page, page.getByTestId('sla-level-create-btn'), 'Thêm mức SLA');
      await inViewportSafely(page, editBtn, 'Sửa mức SLA');
      await inViewportSafely(page, panel.getByTestId('sla-config-save'), 'Lưu cấu hình');
      if (vp.mobile) {
        await touchTargetsSafely(page.locator('main'));
        await expectMobileInputFont(page.locator('main'));
      }
      if (vp.width === 1440 || vp.width === 390) {
        await page.evaluate(() => window.scrollTo(0, 0));
        await maybeCaptureSlaScreenshot(page, `sla01-main-vi-${vp.width}x${vp.height}.png`);
        await panel.scrollIntoViewIfNeeded();
        await maybeCaptureSlaScreenshot(page, `sla01-config-vi-${vp.width}x${vp.height}.png`);
      }

      // Open edit modal & check layout + conflict panel
      await editBtn.click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByTestId('sla-with_part-early_arrival_warn_minutes')).toBeVisible();
      await expectNoOverflowInPageAndDialogs(page);
      await inViewportSafely(
        page,
        dialog.getByTestId('sla-with_part-early_arrival_warn_minutes'),
        'Cảnh báo đến sớm (có linh kiện)',
      );
      await inViewportSafely(
        page,
        dialog.getByRole('button', { name: 'Lưu', exact: true }),
        'Lưu mức SLA',
      );
      if (vp.mobile) {
        await touchTargetsSafely(dialog);
        await expectMobileInputFont(dialog);
      }
      if (vp.width === 1440 || vp.width === 390) {
        await maybeCaptureSlaScreenshot(page, `sla01-edit-vi-${vp.width}x${vp.height}.png`);
      }
      await dialog.getByRole('button', { name: 'Hủy', exact: true }).click();
      await expect(dialog).toBeHidden();
    }

    // Trigger stale version conflict panel in modal and check layout + screenshots (vi + en)
    const otherSession = await loginWithPermissions({ permissions: ['sla.manage'] });
    await setViewportAndWaitLayout(page, 1440, 900);
    await page.getByRole('button', { name: `Sửa mức SLA ${level.name}`, exact: true }).click();
    const conflictDialog = page.getByRole('dialog');
    await conflictDialog.getByTestId('sla-without_part-tat_hours').fill('7');

    await apiCall(otherSession, 'PUT', `/sla/levels/${level.id}`, {
      data: {
        commitments: [
          {
            with_part: false,
            response_hours: 1,
            handling_hours: 2,
            tat_hours: 10,
            early_arrival_warn_minutes: 30,
            base_version: 1,
          },
        ],
      },
    });
    await conflictDialog.getByRole('button', { name: 'Lưu', exact: true }).click();
    await expect(conflictDialog.getByTestId('stale-load-latest')).toBeVisible();
    await conflictDialog.getByTestId('stale-load-latest').click();
    await expect(conflictDialog.getByTestId('stale-merge')).toBeVisible();
    await conflictDialog.getByTestId('stale-merge').click();
    await expect(
      conflictDialog.getByTestId('stale-choose-mine-without_part.tat_hours'),
    ).toBeVisible();

    for (const vp of [
      { width: 1440, height: 900, mobile: false },
      { width: 390, height: 844, mobile: true },
    ]) {
      await setViewportAndWaitLayout(page, vp.width, vp.height);
      await expectNoOverflowInPageAndDialogs(page);
      if (vp.mobile) {
        await touchTargetsSafely(conflictDialog);
      }
      await maybeCaptureSlaScreenshot(page, `sla01-conflict-vi-${vp.width}x${vp.height}.png`);
    }
    await conflictDialog.getByRole('button', { name: 'Hủy', exact: true }).click();
    await expect(conflictDialog).toBeHidden();

    // Switch to English and capture 1440x900 and 390x844 screenshots + verify no overflow
    await setLocaleViaApi(apiCall, adminSession, 'en');
    await setViewportAndWaitLayout(page, 1440, 900);
    await page.reload();
    await page.getByTestId('sla-level-create-btn').waitFor({ state: 'visible' });
    await expect(
      page.getByRole('heading', { name: 'SLA levels and customer config' }),
    ).toBeVisible();

    const panelEn = page.getByTestId('sla-config-panel');
    await panelEn.getByRole('combobox', { name: 'Customer' }).click();
    await page.getByRole('option', { name: customer.name }).click();
    await expect(panelEn.getByTestId('sla-config-default-badge')).toBeVisible();

    for (const vp of [
      { width: 1440, height: 900, mobile: false },
      { width: 390, height: 844, mobile: true },
    ]) {
      await setViewportAndWaitLayout(page, vp.width, vp.height);
      await expectNoOverflowInPageAndDialogs(page);
      if (vp.mobile) {
        await touchTargetsSafely(page.locator('main'));
      }
      await page.evaluate(() => window.scrollTo(0, 0));
      await maybeCaptureSlaScreenshot(page, `sla01-main-en-${vp.width}x${vp.height}.png`);
      await panelEn.scrollIntoViewIfNeeded();
      await maybeCaptureSlaScreenshot(page, `sla01-config-en-${vp.width}x${vp.height}.png`);
    }

    // Restore locale to vi
    await setLocaleViaApi(apiCall, adminSession, 'vi');
  });
});
