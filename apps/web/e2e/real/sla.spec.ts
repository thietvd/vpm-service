import type { SlaLevelDto } from '@vpm/shared';
import { expectNoOverflowInPageAndDialogs, expectSafe } from '../helpers';
import { createCustomer } from './audit.fixture';
import { test } from './fixture';
import {
  blankPages,
  expectAttr,
  expectCellText,
  expectContainsText,
  expectCount,
  expectInputValue,
  expectMobileInputFont,
  expectState,
  getPreferenceViaApi,
  getSlaConfigViaApi,
  inViewportSafely,
  levelSnapshotComparable,
  listAuditByEntity,
  listSlaLevelsViaApi,
  maybeCaptureSlaScreenshot,
  openSlaPage,
  readJsonSafely,
  safely,
  SEED_LEVEL_NAMES,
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

  test('11-1 & 11-12: quyền sla.manage, thiếu customer.view (tạo & sửa mức, 0 GET /customers), thiếu sla.manage (0 GET /sla/*), COORD gọi thẳng 403', async ({
    adminSession,
    apiCall,
    loginWithPermissions,
    loginSession,
    browser,
    withLiveServers,
  }) => {
    test.setTimeout(90_000);
    const suffix = uniqueSuffix();
    const customer = await safely(
      () => createCustomer(apiCall, adminSession, `NH Quyen ${suffix}`),
      'Không tạo được khách hàng mẫu kiểm tra quyền',
    );
    const station = await safely(
      () =>
        createStationViaApi(apiCall, adminSession, {
          parent_id: null,
          name: `Tram Quyen ${suffix}`,
          type: 'OPT',
          province: 'Hà Nội',
          city: 'Hà Nội',
          active: true,
        }),
      'Không tạo được trạm mẫu kiểm tra quyền',
    );

    // 1. User with sla.manage ONLY (missing customer.view): can create AND edit levels, 0 GET /customers*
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
    await expectContainsText(
      configPanel,
      'Thiếu quyền Xem khách hàng',
      'Khối cấu hình khi thiếu customer.view',
    );
    expectSafe(customerGets.length === 0, 'Thiếu customer.view không được phát GET /customers*');

    const onlyName = `Mức SLA Only ${suffix}`;
    const onlyRenamed = `${onlyName} Sửa`;
    await slaPage.getByTestId('sla-level-create-btn').click();
    const dialog = slaPage.getByRole('dialog');
    await dialog.getByTestId('sla-level-name').fill(onlyName);
    await dialog.getByRole('button', { name: 'Lưu', exact: true }).click();
    await expectState(dialog, 'hidden', 'Hộp tạo mức');
    await expectContainsText(slaPage.getByRole('main'), onlyName, 'Danh sách sau tạo mức');

    // Also edit an existing level while missing customer.view -> still 0 GET /customers*
    await slaPage.getByRole('button', { name: `Sửa mức SLA ${onlyName}`, exact: true }).click();
    const editOnlyDialog = slaPage.getByRole('dialog');
    await editOnlyDialog.getByTestId('sla-level-name').fill(onlyRenamed);
    await editOnlyDialog.getByRole('button', { name: 'Lưu', exact: true }).click();
    await expectState(editOnlyDialog, 'hidden', 'Hộp sửa mức khi thiếu customer.view');
    await expectContainsText(slaPage.getByRole('main'), onlyRenamed, 'Danh sách sau sửa mức');
    expectSafe(customerGets.length === 0, 'Sau tạo và sửa mức vẫn phải là 0 GET /customers*');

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
      await expectCount(
        noSlaPage.locator('nav').getByRole('link', { name: 'Mức SLA' }),
        0,
        'Mục điều hướng Mức SLA',
      );
      await noSlaPage.goto('/sla');
      await expectState(
        noSlaPage.getByRole('heading', { name: 'Không có quyền' }),
        'visible',
        'Trang Không có quyền',
      );
    });
    expectSafe(slaGets.length === 0, 'Thiếu sla.manage không được phát GET /sla/*');

    // 3. [Hồi quy] COORD calling GET/PUT on levels, config, calendars, holidays -> 403 & data unchanged
    const coord = await safely(
      () =>
        createAndLoginRoleUser(browser, apiCall, loginSession, adminSession, {
          username: `coord.sla.${suffix}`,
          full_name: `Điều phối ${suffix}`,
          role_codes: ['COORD'],
          station_ids: [station.id],
          all_stations: false,
        }),
      'Không tạo được tài khoản COORD kiểm tra 403',
    );
    try {
      const levelsBefore = await listSlaLevelsViaApi(apiCall, adminSession);
      const targetLevel = levelsBefore[0]!;
      const levelSnapBefore = levelSnapshotComparable(targetLevel);
      const configSnapBefore = JSON.stringify(
        await getSlaConfigViaApi(apiCall, adminSession, customer.id),
      );

      const checks = [
        await apiCall(coord.session, 'GET', '/sla/levels'),
        await apiCall(coord.session, 'PUT', `/sla/levels/${targetLevel.id}`, {
          data: { name: 'Hack' },
        }),
        await apiCall(coord.session, 'GET', `/customers/${customer.id}/sla-config`),
        await apiCall(coord.session, 'PUT', `/customers/${customer.id}/sla-config`, {
          data: {
            feedback_threshold_minutes: 99,
            early_arrival_warn_minutes: 99,
            subtract_pause: true,
            running_hours_per_day: 20,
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
      const levelAfter = (await listSlaLevelsViaApi(apiCall, adminSession)).find(
        (l) => l.id === targetLevel.id,
      );
      const configSnapAfter = JSON.stringify(
        await getSlaConfigViaApi(apiCall, adminSession, customer.id),
      );
      expectSafe(
        levelSnapshotComparable(levelAfter) === levelSnapBefore,
        'Dữ liệu mức SLA theo đúng id không đổi sau 403',
      );
      expectSafe(configSnapAfter === configSnapBefore, 'Cấu hình khách hàng không đổi sau PUT 403');
    } finally {
      await coord.close();
    }
  });

  test('11-2, 11-3, 11-4, 11-14, 11-15: 4 mức khởi tạo đủ 8 ô Chưa khai, tạo mức, trùng tên, hai nhánh, PUT sai không đổi dữ liệu, cột và nhật ký', async ({
    adminSession,
    apiCall,
    withLiveServers,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix();
    const page = await adminSession.context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });

    await withLiveServers(() => openSlaPage(page));

    // U-03: đúng bốn mức khởi tạo A–D, mỗi ô cam kết của từng mức hiện "Chưa khai"
    const allLevels = await listSlaLevelsViaApi(apiCall, adminSession);
    const firstSeed = allLevels.find((level) => level.name === SEED_LEVEL_NAMES[0]);
    expectSafe(firstSeed !== undefined, 'Phải có mức khởi tạo đầu tiên');
    // Nút tạo hiện cả khi danh sách đang tải; chờ dòng dữ liệu rồi mới đọc tiêu đề bảng.
    await expectState(
      page.getByTestId(`sla-level-row-${firstSeed!.id}`),
      'visible',
      'Dòng mức khởi tạo đầu tiên',
    );
    const commitmentHeaders = ['Không thay linh kiện', 'Có thay linh kiện'];
    const headerIndexes = await safely(async () => {
      const headers = (await page.locator('thead th').allInnerTexts()).map((text) => text.trim());
      return commitmentHeaders.map((name) => headers.indexOf(name));
    }, 'Không đọc được tiêu đề bảng mức SLA');
    expectSafe(
      headerIndexes.every((index) => index > 0),
      'Bảng mức SLA phải có hai cột cam kết',
    );
    for (const seedName of SEED_LEVEL_NAMES) {
      const seeds = allLevels.filter((level) => level.name === seedName);
      expectSafe(seeds.length === 1, 'Mỗi tên mức khởi tạo A–D phải có đúng một mức');
      const cells = page.getByTestId(`sla-level-row-${seeds[0]!.id}`).locator('td');
      await expectCellText(cells.nth(0), seedName, `Tên mức khởi tạo ${seedName}`);
      for (const [i, columnIndex] of headerIndexes.entries()) {
        await expectCellText(
          cells.nth(columnIndex),
          'Chưa khai',
          `Ô "${commitmentHeaders[i]}" của ${seedName}`,
        );
      }
    }

    // Create new level -> created notice -> no auto PUT
    const newName = `Mức E2E ${suffix}`;
    await page.getByTestId('sla-level-create-btn').click();
    const createDialog = page.getByRole('dialog');
    await createDialog.getByTestId('sla-level-name').fill(newName);
    await createDialog.getByRole('button', { name: 'Lưu', exact: true }).click();
    await expectState(createDialog, 'hidden', 'Hộp tạo mức');
    await expectContainsText(
      page.getByTestId('sla-levels-saved-notice'),
      'Đã tạo. Mở mức này để khai giờ cam kết.',
      'Thông báo sau tạo mức',
    );

    // Duplicate name (case-insensitive) -> specific error attached to Name input, keeps draft, rename & save
    await page.getByTestId('sla-level-create-btn').click();
    const dupDialog = page.getByRole('dialog');
    const dupNameInput = dupDialog.getByTestId('sla-level-name');
    await dupNameInput.fill(newName.toUpperCase());
    await dupDialog.getByRole('button', { name: 'Lưu', exact: true }).click();
    await expectContainsText(dupDialog, 'Tên mức đã có.', 'Thông báo trùng tên');
    await expectAttr(dupNameInput, 'aria-invalid', 'true', 'Ô tên mức trùng');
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
    await expectInputValue(dupNameInput, newName.toUpperCase(), 'Ô tên giữ nháp khi trùng');
    await dupNameInput.fill(`${newName} 2`);
    await dupDialog.getByRole('button', { name: 'Lưu', exact: true }).click();
    await expectState(dupDialog, 'hidden', 'Hộp tạo sau đổi tên');

    // Open newName for edit -> configure both commitment branches differently -> reload & verify
    await page.getByRole('button', { name: `Sửa mức SLA ${newName}`, exact: true }).click();
    const editDialog = page.getByRole('dialog');
    await expectState(
      editDialog.getByRole('button', { name: 'Lưu', exact: true }),
      'disabled',
      'Nút Lưu khi chưa sửa',
    );

    await editDialog.getByTestId('sla-without_part-response_hours').fill('1.5');
    await editDialog.getByTestId('sla-without_part-handling_hours').fill('3');
    await editDialog.getByTestId('sla-without_part-tat_hours').fill('6');
    await editDialog.getByTestId('sla-without_part-early_arrival_warn_minutes').fill('30');

    await editDialog.getByTestId('sla-with_part-response_hours').fill('2');
    await editDialog.getByTestId('sla-with_part-handling_hours').fill('5');
    await editDialog.getByTestId('sla-with_part-tat_hours').fill('10');
    await editDialog.getByTestId('sla-with_part-early_arrival_warn_minutes').fill('60');

    await editDialog.getByRole('button', { name: 'Lưu', exact: true }).click();
    await expectState(editDialog, 'hidden', 'Hộp sửa hai nhánh');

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
    await expectState(editDialog2, 'hidden', 'Hộp sửa một nhánh');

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
    await expectContainsText(
      editDialog3,
      'Mức SLA đã ngừng vẫn gắn với máy cũ, nhưng không gán mới được.',
      'Cảnh báo ngừng dùng',
    );
    await editDialog3.getByRole('button', { name: 'Lưu', exact: true }).click();
    await expectState(editDialog3, 'hidden', 'Hộp tắt mức');
    const row = page.getByTestId(`sla-level-row-${afterCommit!.id}`);
    await expectContainsText(row, 'Ngừng dùng', 'Trạng thái sau tắt mức');

    await page.getByRole('button', { name: `Sửa mức SLA ${newName}`, exact: true }).click();
    const editDialog4 = page.getByRole('dialog');
    await editDialog4.getByTestId('sla-level-active').check();
    await editDialog4.getByRole('button', { name: 'Lưu', exact: true }).click();
    await expectState(editDialog4, 'hidden', 'Hộp bật lại mức');
    await expectContainsText(row, 'Đang dùng', 'Trạng thái sau bật lại mức');

    // [Hồi quy] 11-3 + U-02: same values keep version; invalid bodies return 400 AND leave both branches & versions unchanged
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

    const invalidBodies = [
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
    ];
    for (const badBody of invalidBodies) {
      const beforeSnap = levelSnapshotComparable(
        (await listSlaLevelsViaApi(apiCall, adminSession)).find((l) => l.id === afterCommit!.id),
      );
      const badRes = await apiCall(adminSession, 'PUT', `/sla/levels/${afterCommit!.id}`, {
        data: badBody,
      });
      expectSafe(badRes.status() === 400, 'Dữ liệu cam kết không hợp lệ phải trả 400');
      const afterSnap = levelSnapshotComparable(
        (await listSlaLevelsViaApi(apiCall, adminSession)).find((l) => l.id === afterCommit!.id),
      );
      expectSafe(
        afterSnap === beforeSnap,
        'PUT cam kết trả 400 không được làm thay đổi hai nhánh hay phiên bản',
      );
    }

    // 11-14: Column preferences saved and restored on reload (wait for rendered row first!)
    await page.getByRole('button', { name: 'Cột hiển thị' }).click();
    const prefDialog = page.getByRole('dialog');
    await prefDialog.getByRole('checkbox', { name: 'Cập nhật lúc' }).uncheck();
    await prefDialog.getByRole('button', { name: 'Lưu tùy chọn' }).click();
    await expectState(prefDialog, 'hidden', 'Hộp tùy chọn cột');

    const prefDto = await getPreferenceViaApi(apiCall, adminSession, 'SLA-01');
    expectSafe(
      JSON.stringify(prefDto.filters_json) === '{}' &&
        JSON.stringify(prefDto.columns_json) ===
          JSON.stringify(['without_part', 'with_part', 'active']),
      'Tùy chọn SLA-01 phải lưu đúng cột và filters_json rỗng',
    );
    await page.reload();
    await expectState(
      page.getByTestId(`sla-level-row-${afterCommit!.id}`),
      'visible',
      'Bảng mức SLA sau khi tải lại trang',
    );
    await expectCount(
      page.getByRole('columnheader', { name: 'Cập nhật lúc' }),
      0,
      'Cột Cập nhật lúc sau khi ẩn',
    );

    // 11-15 [Hồi quy]: Audit log matches exact entity, entity_id, and field transitions
    const levelLogs = (await listAuditByEntity(apiCall, adminSession, 'sla_level')).filter(
      (a) => a.entity_id === String(afterCommit!.id),
    );
    const commitLogs = await listAuditByEntity(apiCall, adminSession, 'sla_commitment');
    const withoutCommitV2Id = String(afterOneBranch!.commitments.without_part!.id);
    const withCommitV1Id = String(afterCommit!.commitments.with_part!.id);
    expectSafe(
      levelLogs.some(
        (a) => a.field === 'name' && a.old_value === null && a.new_value === newName,
      ) &&
        levelLogs.some(
          (a) => a.field === 'active' && a.old_value === 'true' && a.new_value === 'false',
        ) &&
        levelLogs.some(
          (a) => a.field === 'active' && a.old_value === 'false' && a.new_value === 'true',
        ),
      'Nhật ký sla_level phải có đủ tạo mới và đổi trạng thái cho đúng mức vừa thao tác',
    );
    expectSafe(
      commitLogs.some(
        (a) =>
          a.entity_id === withoutCommitV2Id &&
          a.field === 'tat_hours' &&
          a.old_value === '6' &&
          a.new_value === '7',
      ) &&
        commitLogs.some(
          (a) =>
            a.entity_id === withCommitV1Id &&
            a.field === 'tat_hours' &&
            a.old_value === null &&
            a.new_value === '10',
        ),
      'Nhật ký sla_commitment phải ghi đúng cả hai nhánh cam kết theo entity_id và giá trị đổi',
    );
  });

  test('11-5, 11-15, 11-19: cấu hình mặc định lưu ngay thành v1, Enter ô tìm CustomerField không gửi PUT, sửa thành v2 và có audit đúng khách hàng', async ({
    adminSession,
    apiCall,
    withLiveServers,
  }) => {
    test.setTimeout(90_000);
    const suffix = uniqueSuffix();
    const customer = await safely(
      () => createCustomer(apiCall, adminSession, `NH Cau Hinh ${suffix}`),
      'Không tạo được khách hàng kiểm tra cấu hình',
    );

    const page = await adminSession.context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await withLiveServers(() => openSlaPage(page));

    const panel = page.getByTestId('sla-config-panel');
    await panel.getByRole('textbox', { name: 'Tìm khách hàng' }).fill(customer.name);
    await panel.getByRole('button', { name: 'Tìm', exact: true }).click();
    const selectInput = panel.getByRole('combobox', { name: 'Khách hàng' });
    await selectInput.click();
    await page.getByRole('option', { name: customer.name }).click();

    await expectState(panel.getByTestId('sla-config-default-badge'), 'visible', 'Nhãn mặc định');
    await expectInputValue(panel.getByTestId('sla-config-feedback'), '30', 'Ngưỡng phản hồi');
    await expectInputValue(panel.getByTestId('sla-config-warn'), '180', 'Ngưỡng cảnh báo sớm');
    await expectInputValue(panel.getByTestId('sla-config-running-hours'), '13', 'Giờ hoạt động');
    await expectState(
      panel.getByTestId('sla-config-subtract-pause'),
      'unchecked',
      'Ô trừ tạm dừng',
    );

    // Save defaults immediately -> rule_version 1, default badge disappears
    await panel.getByTestId('sla-config-save').click();
    await expectState(
      panel.getByTestId('sla-config-default-badge'),
      'hidden',
      'Nhãn mặc định sau lưu',
    );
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
    await expectState(panel.getByTestId('sla-config-save'), 'enabled', 'Nút Lưu cấu hình');
    await panel.getByRole('textbox', { name: 'Tìm khách hàng' }).focus();
    await page.keyboard.press('Enter');
    await expectInputValue(
      panel.getByTestId('sla-config-running-hours'),
      '16',
      'Giờ hoạt động sau Enter',
    );
    expectSafe(configPuts === 0, 'Nhấn Enter ở ô tìm khách hàng không được gửi PUT cấu hình');

    // Click Save -> v2
    await panel.getByTestId('sla-config-save').click();
    await expectContainsText(panel.getByTestId('sla-config-version'), '2', 'Phiên bản v2');
    const cfgV2 = await getSlaConfigViaApi(apiCall, adminSession, customer.id);
    expectSafe(
      cfgV2.rule_version === 2 && cfgV2.running_hours_per_day === 16,
      'Sửa lần 2 phải tăng rule_version lên 2',
    );

    // 11-15 audit for exact customer_id across v1 create and v2 update
    const cfgLogs = (await listAuditByEntity(apiCall, adminSession, 'sla_config')).filter(
      (a) => a.entity_id === String(customer.id),
    );
    expectSafe(
      cfgLogs.some(
        (a) => a.field === 'rule_version' && a.old_value === null && a.new_value === '1',
      ) &&
        cfgLogs.some(
          (a) =>
            a.field === 'running_hours_per_day' && a.old_value === '13' && a.new_value === '16',
        ) &&
        cfgLogs.some(
          (a) => a.field === 'rule_version' && a.old_value === '1' && a.new_value === '2',
        ),
      'Nhật ký sla_config phải ghi đủ bản v1 và lần sửa v2 của đúng khách hàng',
    );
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

    const pageA = await adminSession.context.newPage();
    await pageA.setViewportSize({ width: 1440, height: 900 });
    await withLiveServers(() => openSlaPage(pageA));
    await pageA.getByRole('button', { name: `Sửa mức SLA ${level.name}` }).click();
    const dialogA = pageA.getByRole('dialog');
    await expectInputValue(
      dialogA.getByTestId('sla-without_part-response_hours'),
      '1',
      'Giờ phản hồi ban đầu',
    );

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

    await dialogA.getByTestId('sla-without_part-response_hours').fill('1.5');
    await dialogA.getByRole('button', { name: 'Lưu', exact: true }).click();

    await expectContainsText(
      dialogA,
      'Dữ liệu đã được cập nhật ở nơi khác',
      'Tiêu đề xung đột 409',
    );
    await expectContainsText(
      dialogA,
      'Bản ghi này đã thay đổi trước khi bạn lưu.',
      'Nội dung xung đột 409',
    );
    await expectState(dialogA.getByTestId('stale-load-latest'), 'visible', 'Nút Tải bản mới');
    await expectInputValue(
      dialogA.getByTestId('sla-without_part-response_hours'),
      '1.5',
      'Nháp sau 409',
    );
    await expectState(
      dialogA.getByRole('button', { name: 'Lưu', exact: true }),
      'disabled',
      'Nút Lưu sau 409',
    );

    await dialogA.getByTestId('stale-load-latest').click();
    await expectState(dialogA.getByTestId('stale-merge'), 'visible', 'Nút Ghép');
    await dialogA.getByTestId('stale-merge').click();

    await expectInputValue(
      dialogA.getByTestId('sla-without_part-response_hours'),
      '1.5',
      'Giờ phản hồi sau ghép',
    );
    await expectInputValue(
      dialogA.getByTestId('sla-without_part-tat_hours'),
      '9',
      'Giờ TAT sau ghép',
    );
    await dialogA.getByRole('button', { name: 'Lưu', exact: true }).click();
    await expectState(dialogA, 'hidden', 'Hộp sau lưu ghép');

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

  test('11-18: [Bố cục] kiểm tra bốn khổ cho màn chính, cấu hình, hộp sửa và khối xung đột, kèm ảnh vi/en đầy đủ', async ({
    adminSession,
    apiCall,
    loginWithPermissions,
    withLiveServers,
  }) => {
    test.setTimeout(150_000);
    const suffix = uniqueSuffix();
    const customer = await safely(
      () => createCustomer(apiCall, adminSession, `NH Layout ${suffix}`),
      'Không tạo được khách hàng bố cục',
    );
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

    const panel = page.getByTestId('sla-config-panel');
    await panel.getByRole('combobox', { name: 'Khách hàng' }).click();
    await page.getByRole('option', { name: customer.name }).click();
    await expectState(panel.getByTestId('sla-config-default-badge'), 'visible', 'Nhãn mặc định');

    for (const vp of SLA_VIEWPORTS) {
      await setViewportAndWaitLayout(page, vp.width, vp.height);
      await expectNoOverflowInPageAndDialogs(page);
      const editBtn = page.getByRole('button', { name: `Sửa mức SLA ${level.name}`, exact: true });
      await inViewportSafely(page, page.getByTestId('sla-level-create-btn'), 'Thêm mức SLA');
      await inViewportSafely(page, editBtn, 'Sửa mức SLA');
      await inViewportSafely(
        page,
        panel.getByTestId('sla-config-subtract-pause'),
        'Ô cuối cấu hình',
      );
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

      await editBtn.click();
      const dialog = page.getByRole('dialog');
      await expectState(
        dialog.getByTestId('sla-with_part-early_arrival_warn_minutes'),
        'visible',
        'Ô cuối hộp sửa',
      );
      await expectNoOverflowInPageAndDialogs(page);
      await inViewportSafely(
        page,
        dialog.getByTestId('sla-with_part-early_arrival_warn_minutes'),
        'Cảnh báo sớm KTV chưa đến (có linh kiện)',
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
      await expectState(dialog, 'hidden', 'Hộp sửa sau đóng');
    }

    // R-12 & U-01: Conflict dialog checked across ALL 4 viewports (choice, last input, Save, touch targets, mobile font)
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
    await expectState(conflictDialog.getByTestId('stale-load-latest'), 'visible', 'Tải bản mới');
    await conflictDialog.getByTestId('stale-load-latest').click();
    await expectState(conflictDialog.getByTestId('stale-merge'), 'visible', 'Ghép');
    await conflictDialog.getByTestId('stale-merge').click();
    await expectState(
      conflictDialog.getByTestId('stale-choose-mine-without_part.tat_hours'),
      'visible',
      'Nút chọn xung đột',
    );

    for (const vp of SLA_VIEWPORTS) {
      await setViewportAndWaitLayout(page, vp.width, vp.height);
      await expectNoOverflowInPageAndDialogs(page);
      await inViewportSafely(
        page,
        conflictDialog.getByTestId('stale-choose-mine-without_part.tat_hours'),
        'Lựa chọn xung đột',
      );
      await inViewportSafely(
        page,
        conflictDialog.getByTestId('sla-with_part-early_arrival_warn_minutes'),
        'Ô cuối trong hộp xung đột',
      );
      await inViewportSafely(
        page,
        conflictDialog.getByRole('button', { name: 'Lưu', exact: true }),
        'Nút Lưu trong hộp xung đột',
      );
      if (vp.mobile) {
        await touchTargetsSafely(conflictDialog);
        await expectMobileInputFont(conflictDialog);
      }
      if (vp.width === 1440 || vp.width === 390) {
        await conflictDialog
          .getByTestId('stale-choose-mine-without_part.tat_hours')
          .evaluate((el) => el.scrollIntoView({ block: 'center' }));
        await maybeCaptureSlaScreenshot(page, `sla01-conflict-vi-${vp.width}x${vp.height}.png`);
      }
    }
    await conflictDialog.getByRole('button', { name: 'Hủy', exact: true }).click();
    await expectState(conflictDialog, 'hidden', 'Hộp xung đột vi');

    // Switch to English: capture main, config, edit modal, AND conflict modal at 1440x900 and 390x844
    await setLocaleViaApi(apiCall, adminSession, 'en');
    await setViewportAndWaitLayout(page, 1440, 900);
    await page.reload();
    await page.getByTestId('sla-level-create-btn').waitFor({ state: 'visible' });
    await expectState(
      page.getByRole('heading', { name: 'SLA levels and customer config' }),
      'visible',
      'Tiêu đề tiếng Anh',
    );

    const panelEn = page.getByTestId('sla-config-panel');
    await panelEn.getByRole('combobox', { name: 'Customer' }).click();
    await page.getByRole('option', { name: customer.name }).click();
    await expectState(
      panelEn.getByTestId('sla-config-default-badge'),
      'visible',
      'Nhãn mặc định en',
    );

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

      const editEnBtn = page.getByRole('button', {
        name: `Edit SLA level ${level.name}`,
        exact: true,
      });
      await editEnBtn.click();
      const editEnDialog = page.getByRole('dialog');
      await expectState(
        editEnDialog.getByTestId('sla-with_part-early_arrival_warn_minutes'),
        'visible',
        'Ô cuối hộp sửa en',
      );
      await expectNoOverflowInPageAndDialogs(page);
      await maybeCaptureSlaScreenshot(page, `sla01-edit-en-${vp.width}x${vp.height}.png`);
      await editEnDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expectState(editEnDialog, 'hidden', 'Hộp sửa en');
    }

    // English conflict screenshots (1440x900 & 390x844)
    await setViewportAndWaitLayout(page, 1440, 900);
    await page.getByRole('button', { name: `Edit SLA level ${level.name}`, exact: true }).click();
    const conflictEn = page.getByRole('dialog');
    await conflictEn.getByTestId('sla-without_part-tat_hours').fill('11');
    await apiCall(otherSession, 'PUT', `/sla/levels/${level.id}`, {
      data: {
        commitments: [
          {
            with_part: false,
            response_hours: 1,
            handling_hours: 2,
            tat_hours: 12,
            early_arrival_warn_minutes: 30,
            base_version: 2,
          },
        ],
      },
    });
    await conflictEn.getByRole('button', { name: 'Save', exact: true }).click();
    await expectState(conflictEn.getByTestId('stale-load-latest'), 'visible', 'Load latest en');
    await conflictEn.getByTestId('stale-load-latest').click();
    await expectState(conflictEn.getByTestId('stale-merge'), 'visible', 'Merge en');
    await conflictEn.getByTestId('stale-merge').click();
    await expectState(
      conflictEn.getByTestId('stale-choose-mine-without_part.tat_hours'),
      'visible',
      'Choice button en',
    );
    for (const vp of [
      { width: 1440, height: 900, mobile: false },
      { width: 390, height: 844, mobile: true },
    ]) {
      await setViewportAndWaitLayout(page, vp.width, vp.height);
      await expectNoOverflowInPageAndDialogs(page);
      await conflictEn
        .getByTestId('stale-choose-mine-without_part.tat_hours')
        .evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await maybeCaptureSlaScreenshot(page, `sla01-conflict-en-${vp.width}x${vp.height}.png`);
    }
    await conflictEn.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expectState(conflictEn, 'hidden', 'Hộp xung đột en');

    await setLocaleViaApi(apiCall, adminSession, 'vi');
  });
});
