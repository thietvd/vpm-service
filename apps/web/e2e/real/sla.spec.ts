import type { Locator } from '@playwright/test';
import type { AuditLogDto, SlaLevelDto, WorkCalendarDto } from '@vpm/shared';
import { expectExactIdSet, expectNoOverflowInPageAndDialogs, expectSafe } from '../helpers';
import { createCustomer } from './audit.fixture';
import { test, WEB_ORIGIN } from './fixture';
import {
  blankPages,
  calendarComparable,
  calendarRow,
  createCalendarViaApi,
  expectAttr,
  expectCellText,
  expectContainsText,
  expectCount,
  expectEventually,
  expectInputValue,
  expectMobileChoiceFont,
  expectMobileInputFont,
  expectState,
  fillHoliday,
  getCalendarViaApi,
  getPreferenceViaApi,
  getSlaConfigViaApi,
  inViewportSafely,
  levelSnapshotComparable,
  listAuditByEntity,
  listAuditForRecord,
  listCalendarsViaApi,
  listSlaLevelsViaApi,
  maybeCaptureSlaScreenshot,
  openCalendarDialog,
  openCalendarsPage,
  openSlaPage,
  readJsonSafely,
  safely,
  saveDialog,
  SEED_LEVEL_NAMES,
  setLocaleViaApi,
  setViewportAndWaitLayout,
  SLA_VIEWPORTS,
  touchTargetsSafely,
  uniqueSuffix,
  vnMinuteAfterDays,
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

test.describe('Real API E2E — SLA-02 Lịch làm việc và ngày lễ', () => {
  test.afterEach(async ({ browser }) => {
    await Promise.all(browser.contexts().map(blankPages));
  });

  const DEFAULT_SCOPE = { customer_id: null, station_id: null };
  const holidaySet = (calendar: WorkCalendarDto) =>
    calendar.holidays.map(({ date, name }) => `${date}|${name}`);

  const stationInput = (name: string) => ({
    parent_id: null,
    name,
    type: 'OPT' as const,
    province: 'Hà Nội',
    city: 'Hà Nội',
    active: true,
  });

  test('11-1 & 11-12: chỉ có sla.manage vẫn sửa được lịch của khách hàng với 0 GET /customers, thiếu sla.manage 0 GET /sla, COORD bị 403', async ({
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
      () => createCustomer(apiCall, adminSession, `NH Lich Quyen ${suffix}`),
      'Không tạo được khách hàng mẫu',
    );
    const station = await safely(
      () => createStationViaApi(apiCall, adminSession, stationInput(`Tram Lich Quyen ${suffix}`)),
      'Không tạo được trạm mẫu',
    );
    const scope = { customer_id: customer.id, station_id: null };
    await createCalendarViaApi(apiCall, adminSession, scope);

    // Chỉ có sla.manage: đọc, sửa giờ, sửa ngày lễ, tạo lịch theo trạm mà không đọc khách hàng.
    const slaOnly = await loginWithPermissions({ permissions: ['sla.manage'] });
    const page = await slaOnly.context.newPage();
    const customerGets: string[] = [];
    page.on('request', (req) => {
      const { pathname } = new URL(req.url());
      if (req.method() === 'GET' && /^\/api\/v1\/customers(\/\d+)?$/.test(pathname)) {
        customerGets.push(pathname);
      }
    });
    await withLiveServers(() => openCalendarsPage(page));
    const row = calendarRow(page, scope);
    await expectContainsText(row, 'Cần quyền customer.view để xem tên', 'Ô khách hàng thiếu quyền');

    const hours = await openCalendarDialog(page, scope, 'Sửa giờ làm');
    await hours.getByTestId('sla-calendar-weekday_end').fill('18:00');
    await saveDialog(hours, 'Hộp giờ làm khi thiếu customer.view');
    const holidays = await openCalendarDialog(page, scope, 'Sửa ngày lễ');
    await holidays.getByTestId('sla-holiday-add').click();
    await fillHoliday(holidays, 1, '2027-01-01', 'Tết Dương lịch');
    await saveDialog(holidays, 'Hộp ngày lễ khi thiếu customer.view');
    const edited = await getCalendarViaApi(apiCall, adminSession, scope);
    expectSafe(
      edited.version === 3 && edited.weekday_end === '18:00' && edited.holidays.length === 1,
      'Sửa giờ và ngày lễ khi thiếu customer.view phải giữ đúng phạm vi khách hàng',
    );

    await page.getByTestId('sla-calendar-create-btn').click();
    const create = page.getByRole('dialog');
    await expectState(
      create.getByTestId('sla-calendar-scope-CUSTOMER_STATION'),
      'disabled',
      'Phạm vi khách hàng tại trạm',
    );
    await expectState(
      create.getByTestId('sla-calendar-scope-CUSTOMER'),
      'disabled',
      'Phạm vi khách hàng',
    );
    await create.getByRole('combobox', { name: 'Trạm' }).click();
    await page.getByRole('option', { name: station.name }).click();
    await create.getByTestId('sla-calendar-weekday_start').fill('07:30');
    await create.getByTestId('sla-calendar-weekday_end').fill('16:30');
    await create.getByTestId('sla-calendar-saturday-off').check();
    await create.getByTestId('sla-calendar-sunday-off').check();
    await saveDialog(create, 'Hộp tạo lịch theo trạm');
    await getCalendarViaApi(apiCall, adminSession, { customer_id: null, station_id: station.id });
    expectSafe(customerGets.length === 0, 'Thiếu customer.view phải là 0 GET /customers');

    // Thiếu sla.manage: không có menu, không mở được màn, không phát GET.
    const noSla = await loginWithPermissions({ permissions: ['customer.view'] });
    const noSlaPage = await noSla.context.newPage();
    const slaGets: string[] = [];
    noSlaPage.on('request', (req) => {
      if (req.method() === 'GET' && new URL(req.url()).pathname.startsWith('/api/v1/sla')) {
        slaGets.push('sla');
      }
    });
    await withLiveServers(async () => {
      await noSlaPage.goto('/tai-khoan');
      await expectCount(
        noSlaPage.locator('nav').getByRole('link', { name: 'Lịch làm việc' }),
        0,
        'Mục điều hướng Lịch làm việc',
      );
      await noSlaPage.goto('/lich-lam-viec');
      await expectState(
        noSlaPage.getByRole('heading', { name: 'Không có quyền' }),
        'visible',
        'Trang Không có quyền',
      );
    });
    expectSafe(slaGets.length === 0, 'Thiếu sla.manage không được phát GET /sla/*');

    // [Hồi quy] COORD gọi thẳng API lịch và ngày lễ.
    const coord = await safely(
      () =>
        createAndLoginRoleUser(browser, apiCall, loginSession, adminSession, {
          username: `coord.lich.${suffix}`,
          full_name: `Điều phối ${suffix}`,
          role_codes: ['COORD'],
          station_ids: [station.id],
          all_stations: false,
        }),
      'Không tạo được tài khoản COORD',
    );
    try {
      const before = await listCalendarsViaApi(apiCall, adminSession);
      const hoursData = {
        weekday_start: '01:00',
        weekday_end: '02:00',
        saturday_start: null,
        saturday_end: null,
        sunday_start: null,
        sunday_end: null,
        timezone: '+07:00',
      };
      const denied = [
        await apiCall(coord.session, 'GET', '/sla/calendars'),
        await apiCall(coord.session, 'GET', `/sla/calendars/${edited.id}`),
        await apiCall(coord.session, 'GET', `/sla/holidays?calendar_id=${edited.id}`),
        await apiCall(coord.session, 'POST', '/sla/calendars', {
          data: { ...hoursData, customer_id: customer.id, station_id: station.id, holidays: [] },
        }),
        await apiCall(coord.session, 'PUT', `/sla/calendars/${edited.id}`, {
          data: { ...hoursData, base_version: 3 },
        }),
        await apiCall(coord.session, 'PUT', '/sla/holidays', {
          data: { calendar_id: edited.id, base_version: 3, holidays: [] },
        }),
      ];
      for (const res of denied) {
        expectSafe(res.status() === 403, 'COORD gọi thẳng API lịch phải trả 403');
      }
      const after = await listCalendarsViaApi(apiCall, adminSession);
      expectSafe(
        JSON.stringify(after.map(calendarComparable)) ===
          JSON.stringify(before.map(calendarComparable)),
        'Lịch và ngày lễ không đổi sau các lệnh bị 403',
      );
    } finally {
      await coord.close();
    }
  });

  test('11-6, 11-7, 11-14, 11-15: lịch mặc định, tạo ba phạm vi, trùng phạm vi, chuỗi sửa ngày lễ và giờ, cột, nhật ký', async ({
    adminSession,
    apiCall,
    withLiveServers,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix();
    const customer = await safely(
      () => createCustomer(apiCall, adminSession, `NH Lich ${suffix}`),
      'Không tạo được khách hàng mẫu',
    );
    const station = await safely(
      () => createStationViaApi(apiCall, adminSession, stationInput(`Tram Lich ${suffix}`)),
      'Không tạo được trạm mẫu',
    );
    const page = await adminSession.context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await withLiveServers(() => openCalendarsPage(page));

    // [Hồi quy] 11-6: lịch mặc định do migration tạo.
    const defaultRow = calendarRow(page, DEFAULT_SCOPE);
    for (const text of ['Mặc định', '08:30–18:00', '08:30–12:00', 'Nghỉ']) {
      await expectContainsText(defaultRow, text, 'Dòng lịch mặc định');
    }

    const pick = async (label: string, option: string) => {
      await page.getByRole('dialog').getByRole('combobox', { name: label }).click();
      await page.getByRole('option', { name: option }).click();
    };
    const startCreate = async (scope: 'CUSTOMER_STATION' | 'CUSTOMER' | 'STATION') => {
      await page.getByTestId('sla-calendar-create-btn').click();
      const dialog = page.getByRole('dialog');
      await expectCount(
        dialog.getByTestId('sla-calendar-scope').getByRole('radio'),
        3,
        'Ba phạm vi tạo lịch, không có lịch mặc định',
      );
      await dialog.getByTestId(`sla-calendar-scope-${scope}`).check();
      if (scope !== 'STATION') {
        await pick('Khách hàng', customer.name);
      }
      if (scope !== 'CUSTOMER') {
        await pick('Trạm', station.name);
      }
      await dialog.getByTestId('sla-calendar-weekday_start').fill('08:00');
      await dialog.getByTestId('sla-calendar-weekday_end').fill('17:00');
      await dialog.getByTestId('sla-calendar-saturday_start').fill('08:00');
      await dialog.getByTestId('sla-calendar-saturday_end').fill('12:00');
      await dialog.getByTestId('sla-calendar-sunday-off').check();
      return dialog;
    };
    const scopes = {
      CUSTOMER_STATION: { customer_id: customer.id, station_id: station.id },
      CUSTOMER: { customer_id: customer.id, station_id: null },
      STATION: { customer_id: null, station_id: station.id },
    } as const;
    let createdCustomer: WorkCalendarDto | undefined;
    for (const scope of ['CUSTOMER_STATION', 'CUSTOMER'] as const) {
      await saveDialog(await startCreate(scope), 'Hộp tạo lịch');
      const created = await getCalendarViaApi(apiCall, adminSession, scopes[scope]);
      expectSafe(
        created.version === 1 && created.holidays.length === 0 && created.sunday_start === null,
        'Lịch mới phải là phiên bản 1, không có ngày lễ, Chủ nhật nghỉ',
      );
      createdCustomer = created;
    }

    // Trùng phạm vi khách hàng: câu riêng ở ô phạm vi, giữ nháp, đổi sang trạm rồi lưu được.
    const duplicate = await startCreate('CUSTOMER');
    const conflictResponse = page.waitForResponse(
      (res) =>
        res.request().method() === 'POST' &&
        new URL(res.url()).pathname === '/api/v1/sla/calendars',
    );
    await duplicate.getByRole('button', { name: 'Lưu', exact: true }).click();
    expectSafe((await conflictResponse).status() === 409, 'Tạo trùng phạm vi phải trả 409');
    await expectContainsText(
      duplicate.getByTestId('sla-calendar-scope'),
      'Phạm vi này đã có lịch.',
      'Ô phạm vi khi tạo trùng',
    );
    await expectInputValue(
      duplicate.getByTestId('sla-calendar-weekday_end'),
      '17:00',
      'Giờ kết thúc giữ nháp khi trùng',
    );
    await duplicate.getByTestId('sla-calendar-scope-STATION').check();
    await pick('Trạm', station.name);
    await saveDialog(duplicate, 'Hộp tạo sau khi đổi phạm vi');
    await getCalendarViaApi(apiCall, adminSession, scopes.STATION);

    // 11-7: thêm hai, đổi tên một, xóa một, xóa nốt; mỗi bước tải lại trang và đối chiếu.
    const scope = scopes.CUSTOMER;
    const expectHolidays = async (expected: string[], label: string) => {
      const saved = await getCalendarViaApi(apiCall, adminSession, scope);
      expectExactIdSet(holidaySet(saved), expected, label);
      await page.reload();
      const dialog = await openCalendarDialog(page, scope, 'Sửa ngày lễ');
      await expectContainsText(
        dialog.getByTestId('sla-holiday-count'),
        `${expected.length}/500 ngày lễ`,
        label,
      );
      const shown = await safely(async () => {
        const values: string[] = [];
        for (let index = 1; index <= expected.length; index += 1) {
          const date = await dialog.getByTestId(`sla-holiday-date-${index}`).inputValue();
          const name = await dialog.getByTestId(`sla-holiday-name-${index}`).inputValue();
          values.push(`${date}|${name}`);
        }
        return values;
      }, 'Không đọc được các dòng ngày lễ trên màn');
      expectExactIdSet(shown, expected, label);
      return dialog;
    };

    let dialog = await openCalendarDialog(page, scope, 'Sửa ngày lễ');
    await dialog.getByTestId('sla-holiday-add').click();
    await fillHoliday(dialog, 1, '2027-04-30', 'Ngày Thống nhất');
    await dialog.getByTestId('sla-holiday-add').click();
    await fillHoliday(dialog, 2, '2027-01-01', 'Tết');
    await saveDialog(dialog, 'Hộp ngày lễ sau khi thêm hai');
    const afterHolidays = await getCalendarViaApi(apiCall, adminSession, scope);
    dialog = await expectHolidays(['2027-01-01|Tết', '2027-04-30|Ngày Thống nhất'], 'Sau thêm hai');

    await dialog.getByTestId('sla-holiday-name-1').fill('Tết Dương lịch');
    await saveDialog(dialog, 'Hộp ngày lễ sau khi đổi tên');
    dialog = await expectHolidays(
      ['2027-01-01|Tết Dương lịch', '2027-04-30|Ngày Thống nhất'],
      'Sau đổi tên',
    );
    await dialog.getByRole('button', { name: 'Hủy', exact: true }).click();
    await expectState(dialog, 'hidden', 'Hộp ngày lễ sau hủy');

    // Sửa giờ không làm mất ngày lễ, sửa ngày lễ sau đó không làm mất giờ mới.
    dialog = await openCalendarDialog(page, scope, 'Sửa giờ làm');
    await dialog.getByTestId('sla-calendar-weekday_end').fill('18:30');
    await saveDialog(dialog, 'Hộp giờ làm của lịch có ngày lễ');
    const afterHours = await getCalendarViaApi(apiCall, adminSession, scope);
    dialog = await expectHolidays(
      ['2027-01-01|Tết Dương lịch', '2027-04-30|Ngày Thống nhất'],
      'Sau sửa giờ',
    );
    await dialog.getByTestId('sla-holiday-remove-2').click();
    await saveDialog(dialog, 'Hộp ngày lễ sau khi xóa một');
    dialog = await expectHolidays(['2027-01-01|Tết Dương lịch'], 'Sau xóa một');
    await dialog.getByTestId('sla-holiday-remove-1').click();
    await saveDialog(dialog, 'Hộp ngày lễ sau khi xóa hết');
    dialog = await expectHolidays([], 'Sau xóa hết');
    await dialog.getByRole('button', { name: 'Hủy', exact: true }).click();
    const finalCalendar = await getCalendarViaApi(apiCall, adminSession, scope);
    expectSafe(
      finalCalendar.weekday_end === '18:30' && finalCalendar.version === 6,
      'Năm lần ghi phải tăng đúng năm phiên bản và giữ giờ mới',
    );

    // 11-15 [Hồi quy]: mỗi loại ghi có nhật ký riêng theo đúng `id` mới mà lệnh ghi tạo ra.
    const has = (
      entries: readonly AuditLogDto[],
      field: string,
      oldValue: string | null,
      newValue: string | null,
    ) =>
      entries.some(
        (item) =>
          item.field === field && item.old_value === oldValue && item.new_value === newValue,
      );
    const createLogs = await listAuditForRecord(
      apiCall,
      adminSession,
      'work_calendar',
      createdCustomer!.id,
    );
    expectSafe(
      has(createLogs, 'version', null, '1') &&
        has(createLogs, 'customer_id', null, String(customer.id)) &&
        has(createLogs, 'weekday_end', null, '17:00'),
      'Nhật ký POST lịch phải ghi bản 1 của đúng lịch vừa tạo',
    );
    const holidayLogs = await listAuditForRecord(
      apiCall,
      adminSession,
      'work_calendar',
      afterHolidays.id,
    );
    expectSafe(
      afterHolidays.id !== createdCustomer!.id &&
        has(holidayLogs, 'version', '1', '2') &&
        has(
          holidayLogs,
          'holidays',
          '[]',
          JSON.stringify([
            { date: '2027-01-01', name: 'Tết' },
            { date: '2027-04-30', name: 'Ngày Thống nhất' },
          ]),
        ),
      'Nhật ký PUT ngày lễ phải ghi danh sách mới của đúng bản lịch đó',
    );
    const hoursLogs = await listAuditForRecord(
      apiCall,
      adminSession,
      'work_calendar',
      afterHours.id,
    );
    expectSafe(
      has(hoursLogs, 'version', '3', '4') &&
        has(hoursLogs, 'weekday_end', '17:00', '18:30') &&
        !hoursLogs.some((item) => item.field === 'holidays'),
      'Nhật ký PUT giờ phải ghi giờ kết thúc của đúng bản lịch đó, không đụng ngày lễ',
    );
    const finalLogs = await listAuditForRecord(
      apiCall,
      adminSession,
      'work_calendar',
      finalCalendar.id,
    );
    expectSafe(
      has(finalLogs, 'version', '5', '6') &&
        has(
          finalLogs,
          'holidays',
          JSON.stringify([{ date: '2027-01-01', name: 'Tết Dương lịch' }]),
          '[]',
        ),
      'Nhật ký PUT ngày lễ cuối phải ghi ngày lễ vừa xóa của đúng bản lịch đó',
    );

    // 11-14: tùy chọn cột lưu ở máy chủ và còn sau khi tải lại.
    await page.getByRole('button', { name: 'Cột hiển thị' }).click();
    const prefs = page.getByRole('dialog');
    for (const name of ['Trạm', 'Thứ Bảy', 'Chủ nhật', 'Phiên bản']) {
      await prefs.getByRole('checkbox', { name, exact: true }).uncheck();
    }
    await prefs.getByRole('button', { name: 'Lưu tùy chọn' }).click();
    await expectState(prefs, 'hidden', 'Hộp tùy chọn cột');
    const saved = await getPreferenceViaApi(apiCall, adminSession, 'SLA-02');
    expectSafe(
      JSON.stringify(saved.filters_json) === '{}' &&
        JSON.stringify(saved.columns_json) ===
          JSON.stringify([
            'calendars.customer',
            'calendars.weekday',
            'calendars.holidays',
            'calendars.effective_from',
          ]),
      'Tùy chọn SLA-02 phải lưu đúng tập cột có tiền tố và filters_json rỗng',
    );
    await page.reload();
    await expectState(calendarRow(page, DEFAULT_SCOPE), 'visible', 'Bảng lịch sau tải lại');
    await expectCount(page.getByRole('columnheader'), 6, 'Bảng lịch sau khi ẩn bốn cột');
    await expectCount(
      page.getByRole('columnheader', { name: 'Phiên bản' }),
      0,
      'Cột Phiên bản sau khi ẩn',
    );
  });

  test('11-8 & 11-9: trình duyệt ở New York vẫn hiện và gửi theo +07:00, giữ đúng thời điểm đã hẹn, ngày lễ không lệch ngày', async ({
    adminSession,
    apiCall,
    browser,
    loginWithPermissions,
    withLiveServers,
  }) => {
    test.setTimeout(90_000);
    const station = await safely(
      () => createStationViaApi(apiCall, adminSession, stationInput(`Tram NY ${uniqueSuffix()}`)),
      'Không tạo được trạm mẫu',
    );
    const scope = { customer_id: null, station_id: station.id };
    await createCalendarViaApi(apiCall, adminSession, scope, [
      { date: '2027-01-01', name: 'Tết Dương lịch' },
    ]);
    const context = await browser.newContext({
      baseURL: WEB_ORIGIN,
      timezoneId: 'America/New_York',
    });
    try {
      await loginWithPermissions({ permissions: ['sla.manage'], context });
      const page = await context.newPage();
      await page.setViewportSize({ width: 1440, height: 900 });
      await withLiveServers(() => openCalendarsPage(page));

      // Hẹn áp dụng sau 30 ngày, gửi đúng chuỗi +07:00.
      const at = vnMinuteAfterDays(30);
      let dialog = await openCalendarDialog(page, scope, 'Sửa giờ làm');
      await dialog.getByTestId('sla-effective-at').check();
      await dialog.getByTestId('sla-effective-local').fill(at.local);
      await saveDialog(dialog, 'Hộp giờ làm khi hẹn thời điểm');
      const scheduled = await getCalendarViaApi(apiCall, adminSession, scope);
      expectSafe(
        scheduled.effective_from === at.iso && scheduled.version === 2,
        'Thời điểm hẹn phải lưu đúng theo +07:00',
      );
      const row = calendarRow(page, scope);
      await expectContainsText(row, `Áp dụng từ ${at.shown}`, 'Thời điểm trên bảng');
      await expectContainsText(row, 'Chưa áp dụng', 'Nhãn chưa áp dụng');

      // 11-8: chỉ đổi giờ, thời điểm đã hẹn giữ nguyên.
      dialog = await openCalendarDialog(page, scope, 'Sửa giờ làm');
      await expectState(dialog.getByTestId('sla-effective-keep'), 'checked', 'Giữ thời điểm');
      await expectCount(dialog.getByTestId('sla-effective-now'), 0, 'Áp dụng ngay khi lưu');
      await expectContainsText(dialog, at.shown, 'Lựa chọn giữ thời điểm');
      await dialog.getByTestId('sla-calendar-weekday_end').fill('18:00');
      await saveDialog(dialog, 'Hộp giờ làm khi giữ thời điểm');
      const kept = await getCalendarViaApi(apiCall, adminSession, scope);
      expectSafe(
        kept.effective_from === scheduled.effective_from &&
          kept.version === 3 &&
          kept.weekday_end === '18:00',
        'Chỉ đổi giờ thì effective_from không đổi, phiên bản tăng 1',
      );

      // 11-9: ngày lễ 01/01 hiện đúng ngày và lưu lại không lệch.
      dialog = await openCalendarDialog(page, scope, 'Sửa ngày lễ');
      await expectInputValue(
        dialog.getByTestId('sla-holiday-date-1'),
        '2027-01-01',
        'Ngày lễ trong ô nhập',
      );
      await expectContainsText(
        dialog.getByTestId('sla-holiday-row-1'),
        '01/01/2027',
        'Ngày lễ dạng dd/MM/yyyy',
      );
      await dialog.getByTestId('sla-holiday-name-1').fill('Năm mới');
      await saveDialog(dialog, 'Hộp ngày lễ ở New York');
      expectExactIdSet(
        holidaySet(await getCalendarViaApi(apiCall, adminSession, scope)),
        ['2027-01-01|Năm mới'],
        'Ngày lễ lưu từ trình duyệt ở New York',
      );
    } finally {
      await context.close();
    }
  });

  test('11-11: hai phiên cùng sửa ngày lễ, phiên sau thấy cảnh báo, chọn xung đột rồi lưu đủ thay đổi hai bên', async ({
    adminSession,
    apiCall,
    loginWithPermissions,
    withLiveServers,
  }) => {
    test.setTimeout(90_000);
    const station = await safely(
      () => createStationViaApi(apiCall, adminSession, stationInput(`Tram XD ${uniqueSuffix()}`)),
      'Không tạo được trạm mẫu',
    );
    const scope = { customer_id: null, station_id: station.id };
    const base = await createCalendarViaApi(apiCall, adminSession, scope, [
      { date: '2027-01-01', name: 'Tết' },
    ]);
    const page = await adminSession.context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await withLiveServers(() => openCalendarsPage(page));
    const dialog = await openCalendarDialog(page, scope, 'Sửa ngày lễ');

    const other = await loginWithPermissions({ permissions: ['sla.manage'] });
    const theirs = await apiCall(other, 'PUT', '/sla/holidays', {
      data: {
        calendar_id: base.id,
        base_version: 1,
        holidays: [
          { date: '2027-01-01', name: 'Tết của phiên kia' },
          { date: '2027-09-02', name: 'Quốc khánh' },
        ],
      },
    });
    expectSafe(theirs.status() === 200, 'Phiên kia lưu ngày lễ phải trả 200');

    await dialog.getByTestId('sla-holiday-name-1').fill('Tết của tôi');
    await dialog.getByTestId('sla-holiday-add').click();
    await fillHoliday(dialog, 2, '2027-05-01', 'Quốc tế Lao động');
    const save = dialog.getByRole('button', { name: 'Lưu', exact: true });
    const staleResponse = page.waitForResponse(
      (res) =>
        res.request().method() === 'PUT' && new URL(res.url()).pathname === '/api/v1/sla/holidays',
    );
    await save.click();
    expectSafe((await staleResponse).status() === 409, 'Phiên sau lưu phải nhận 409');
    const panel = dialog.getByTestId('stale-version-panel');
    await expectContainsText(panel, 'Dữ liệu đã được cập nhật ở nơi khác', 'Tiêu đề xung đột');
    await expectContainsText(
      panel,
      'Bản ghi này đã thay đổi trước khi bạn lưu.',
      'Câu cảnh báo xung đột',
    );
    await expectInputValue(dialog.getByTestId('sla-holiday-name-1'), 'Tết của tôi', 'Nháp sau 409');
    await expectState(save, 'disabled', 'Nút Lưu sau 409');

    await dialog.getByTestId('stale-load-latest').click();
    await dialog.getByTestId('stale-merge').click();
    await expectContainsText(panel, '01/01/2027', 'Ngày xung đột');
    await expectContainsText(panel, 'Tết của tôi', 'Tên của tôi');
    await expectContainsText(panel, 'Tết của phiên kia', 'Tên của phiên kia');
    await expectState(save, 'disabled', 'Nút Lưu khi chưa chọn hết');
    await dialog.getByTestId('stale-choose-mine-2027-01-01').click();
    await saveDialog(dialog, 'Hộp ngày lễ sau khi ghép');

    const merged = await getCalendarViaApi(apiCall, adminSession, scope);
    expectExactIdSet(
      holidaySet(merged),
      ['2027-01-01|Tết của tôi', '2027-05-01|Quốc tế Lao động', '2027-09-02|Quốc khánh'],
      'Ngày lễ sau khi ghép hai phiên',
    );
    expectSafe(merged.version === 3, 'Ghép và lưu lại phải ra phiên bản 3');
  });

  test('U-03: bấm "Thử lại" bằng bàn phím: đang tải thì tiêu điểm vẫn trong hộp, tải lỗi thì về nút, không giành lại khi người dùng đã sang ô khác', async ({
    adminSession,
    apiCall,
    withLiveServers,
  }) => {
    test.setTimeout(90_000);
    const station = await safely(
      () => createStationViaApi(apiCall, adminSession, stationInput(`Tram TD ${uniqueSuffix()}`)),
      'Không tạo được trạm mẫu',
    );
    const scope = { customer_id: null, station_id: station.id };
    await createCalendarViaApi(apiCall, adminSession, scope);
    const page = await adminSession.context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await withLiveServers(() => openCalendarsPage(page));

    // Từ đây mỗi GET danh sách lịch chờ ca cho phép trả lỗi hoặc trả dữ liệu thật.
    let gets = 0;
    let settle: (outcome: 'error' | 'ok') => void = () => {};
    await page.route('**/api/v1/sla/calendars', async (route) => {
      if (route.request().method() !== 'GET') {
        return route.fallback();
      }
      gets += 1;
      const outcome = await new Promise<'error' | 'ok'>((resolve) => {
        settle = resolve;
      });
      return outcome === 'ok'
        ? route.fallback()
        : route.fulfill({ status: 500, json: { code: 'INTERNAL_ERROR', message: 'e2e' } });
    });

    const dialog = await openCalendarDialog(page, scope, 'Sửa giờ làm');
    await dialog.getByTestId('sla-calendar-weekday_end').fill('18:00');
    // Có mạng lại thì danh sách tự tải lại. GET lỗi nên hộp hiện khối "Thử lại", nháp còn nguyên.
    await page.context().setOffline(true);
    await page.context().setOffline(false);
    await expectEventually(() => Promise.resolve(gets === 1), 'Có mạng lại phải phát GET');
    settle('error');
    const retry = dialog.getByTestId('sla-calendar-retry-base');
    await expectState(retry, 'enabled', 'Nút Thử lại sau khi GET lỗi');

    const isFocused = (locator: Locator) =>
      locator.evaluate((node) => node === document.activeElement, undefined, { timeout: 5_000 });
    /** Chờ hai khung hình để trình duyệt xử lý xong việc bỏ tiêu điểm khỏi nút vừa bị khóa. */
    const focusStaysInDialog = () =>
      dialog.evaluate(async (node) => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return node.contains(document.activeElement);
      });
    const pressRetry = async (expectedGets: number) => {
      await page.keyboard.press('Enter');
      await expectEventually(
        () => Promise.resolve(gets === expectedGets),
        'Bấm Thử lại bằng bàn phím phải phát đúng một GET',
      );
      await expectState(retry, 'disabled', 'Nút Thử lại khi đang tải');
    };

    // Đang tải: tiêu điểm trong hộp, bấm thêm không phát GET.
    await retry.focus();
    await pressRetry(2);
    expectSafe(await focusStaysInDialog(), 'Đang tải thì tiêu điểm phải vẫn trong hộp');
    await page.keyboard.press('Enter');
    await retry.dispatchEvent('click');
    expectSafe(gets === 2, 'Đang tải thì bấm thêm không được phát GET');

    // Tải lỗi: tiêu điểm ở nút, bấm được ngay bằng bàn phím.
    settle('error');
    await expectState(retry, 'enabled', 'Nút Thử lại sau lần tải lỗi thứ hai');
    await expectEventually(() => isFocused(retry), 'Tải lỗi thì tiêu điểm phải ở nút Thử lại');
    await pressRetry(3);

    // Người dùng đã sang ô khác trong lúc tải thì không bị giành lại.
    const start = dialog.getByTestId('sla-calendar-weekday_start');
    await start.focus();
    settle('error');
    await expectState(retry, 'enabled', 'Nút Thử lại sau lần tải lỗi thứ ba');
    await focusStaysInDialog();
    expectSafe(await isFocused(start), 'Tiêu điểm phải ở lại ô người dùng đã chọn');

    // Tải xong: khối biến mất, tiêu điểm vẫn trong hộp, nháp còn nguyên.
    await retry.focus();
    await pressRetry(4);
    settle('ok');
    await expectState(retry, 'hidden', 'Khối Thử lại sau khi tải xong');
    expectSafe(await focusStaysInDialog(), 'Tải xong thì tiêu điểm phải vẫn trong hộp');
    await expectInputValue(
      dialog.getByTestId('sla-calendar-weekday_end'),
      '18:00',
      'Nháp sau khi tải lại',
    );

    // [Hồi quy] Đóng hộp bằng Escape lúc đang thử lại: GET về sau không lấy tiêu điểm của người dùng.
    const reconnect = async (expectedGets: number) => {
      await page.context().setOffline(true);
      await page.context().setOffline(false);
      await expectEventually(
        () => Promise.resolve(gets === expectedGets),
        'Có mạng lại phải phát GET',
      );
    };
    const row = calendarRow(page, scope);
    await reconnect(5);
    settle('error');
    await expectState(retry, 'enabled', 'Nút Thử lại trước khi đóng hộp');
    await retry.focus();
    await pressRetry(6);
    await page.keyboard.press('Escape');
    await expectState(dialog, 'hidden', 'Hộp sau khi bấm Escape');
    const columns = page.getByRole('button', { name: 'Cột hiển thị' });
    await columns.focus();
    settle('ok');
    await expectState(row, 'visible', 'Bảng sau khi GET về');
    expectSafe(await isFocused(columns), 'GET về sau khi đóng hộp không được lấy tiêu điểm');

    // Danh sách đang lỗi thì màn khóa nút mở hộp, nên hộp khác chỉ mở được khi GET là lần tải nền.
    await openCalendarDialog(page, scope, 'Sửa giờ làm');
    await reconnect(7);
    await page.keyboard.press('Escape');
    await expectState(dialog, 'hidden', 'Hộp sau khi bấm Escape lần hai');
    await page.getByTestId('sla-calendar-create-btn').click();
    const cancel = dialog.getByRole('button', { name: 'Hủy' });
    await cancel.focus();
    // Khối này chỉ hiện khi danh sách đang tải, nên khối biến mất là màn đã dựng lại xong với GET vừa về.
    await expectState(retry, 'disabled', 'Nút Thử lại của hộp khác khi đang tải');
    settle('ok');
    await expectState(retry, 'hidden', 'Khối Thử lại của hộp khác sau khi GET về');
    expectSafe(await isFocused(cancel), 'GET về khi hộp khác đang mở không được lấy tiêu điểm');
  });

  test('#179-6: đóng hộp giờ làm và hộp ngày lễ bằng Escape, Hủy thì tiêu điểm về nút đã mở, lưu xong thì về tiêu đề vì nút còn khóa', async ({
    adminSession,
    apiCall,
    withLiveServers,
  }) => {
    test.setTimeout(90_000);
    const station = await safely(
      () => createStationViaApi(apiCall, adminSession, stationInput(`Tram TT ${uniqueSuffix()}`)),
      'Không tạo được trạm mẫu',
    );
    const scope = { customer_id: null, station_id: station.id };
    await createCalendarViaApi(apiCall, adminSession, scope);
    const page = await adminSession.context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await withLiveServers(() => openCalendarsPage(page));

    const isFocused = (locator: Locator) =>
      locator.evaluate((node) => node === document.activeElement, undefined, { timeout: 5_000 });
    const heading = page.getByRole('heading', { level: 1 });
    const dialog = page.getByRole('dialog');
    const cancel = dialog.getByRole('button', { name: 'Hủy' });

    for (const action of ['Sửa giờ làm', 'Sửa ngày lễ'] as const) {
      const opener = calendarRow(page, scope).getByRole('button', { name: new RegExp(action) });
      const openByKeyboard = async () => {
        await expectState(opener, 'enabled', `Nút ${action}`);
        await opener.focus();
        await page.keyboard.press('Enter');
        await expectState(dialog.getByTestId('sla-calendar-editing'), 'visible', `Hộp ${action}`);
        await expectEventually(
          () => dialog.evaluate((node) => node.contains(document.activeElement)),
          'Mở hộp thì tiêu điểm phải vào hộp',
        );
      };

      await openByKeyboard();
      await page.keyboard.press('Escape');
      await expectState(dialog, 'hidden', `Hộp ${action} sau khi bấm Escape`);
      expectSafe(await isFocused(opener), 'Escape xong tiêu điểm phải về nút đã mở hộp');

      await openByKeyboard();
      await cancel.focus();
      await page.keyboard.press('Enter');
      await expectState(dialog, 'hidden', `Hộp ${action} sau khi bấm Hủy`);
      expectSafe(await isFocused(opener), 'Hủy xong tiêu điểm phải về nút đã mở hộp');

      await openByKeyboard();
      if (action === 'Sửa giờ làm') {
        await dialog.getByTestId('sla-calendar-weekday_end').fill('18:00');
      } else {
        await dialog.getByTestId('sla-holiday-add').click();
        await fillHoliday(dialog, 1, '2027-01-01', 'Tết Dương lịch');
      }
      // Giữ GET sau ghi để nút đã mở hộp chắc chắn còn khóa lúc hộp đóng.
      let release: () => void = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route('**/api/v1/sla/calendars', async (route) => {
        if (route.request().method() === 'GET') {
          await held;
        }
        return route.fallback();
      });
      try {
        await saveDialog(dialog, `Hộp ${action} sau khi lưu`);
        expectSafe(await opener.isDisabled(), 'Chờ tải lại thì nút phải còn khóa');
        expectSafe(await isFocused(heading), 'Lưu xong tiêu điểm phải về tiêu đề màn');
        release();
        await expectState(opener, 'enabled', `Nút ${action} sau khi tải lại`);
        expectSafe(await isFocused(heading), 'Tải lại xong không được dời tiêu điểm');
      } finally {
        release();
        await page.unroute('**/api/v1/sla/calendars');
      }
    }
  });

  test('11-18: [Bố cục] bảng lịch, hộp tạo, hộp giờ làm, hộp ngày lễ 30 dòng và khối xung đột ở bốn khổ, ảnh vi/en', async ({
    adminSession,
    apiCall,
    loginWithPermissions,
    withLiveServers,
  }) => {
    test.setTimeout(240_000);
    const suffix = uniqueSuffix();
    const customer = await safely(
      () => createCustomer(apiCall, adminSession, `NH Bo Cuc Lich ${suffix}`),
      'Không tạo được khách hàng bố cục',
    );
    const station = await safely(
      () => createStationViaApi(apiCall, adminSession, stationInput(`Tram Bo Cuc ${suffix}`)),
      'Không tạo được trạm bố cục',
    );
    const scope = { customer_id: customer.id, station_id: station.id };
    // 30 ngày thuộc hai năm để bộ lọc năm hiện ra.
    const holidays = Array.from({ length: 30 }, (_, index) => ({
      date: `${2027 + Math.floor(index / 15)}-03-${String((index % 15) + 1).padStart(2, '0')}`,
      name: `Ngày nghỉ mẫu số ${index + 1}`,
    }));
    let latest = await createCalendarViaApi(apiCall, adminSession, scope, holidays);
    // Một lịch hẹn áp dụng để bảng có nhãn "Chưa áp dụng".
    const pendingScope = { customer_id: customer.id, station_id: null };
    const pending = await createCalendarViaApi(apiCall, adminSession, pendingScope);
    const scheduled = await apiCall(adminSession, 'PUT', `/sla/calendars/${pending.id}`, {
      data: {
        weekday_start: '08:00',
        weekday_end: '17:30',
        saturday_start: null,
        saturday_end: null,
        sunday_start: null,
        sunday_end: null,
        timezone: '+07:00',
        effective_from: vnMinuteAfterDays(30).iso,
        base_version: 1,
      },
    });
    expectSafe(scheduled.status() === 200, 'Hẹn áp dụng lịch bố cục phải trả 200');
    const other = await loginWithPermissions({ permissions: ['sla.manage'] });
    /** Phiên khác đổi tên ngày lễ đầu tiên, để hộp đang mở gặp xung đột. */
    const renameByOther = async (name: string) => {
      const res = await apiCall(other, 'PUT', '/sla/holidays', {
        data: {
          calendar_id: latest.id,
          base_version: latest.version,
          holidays: [{ ...holidays[0]!, name }, ...holidays.slice(1)],
        },
      });
      expectSafe(res.status() === 200, 'Phiên khác đổi tên ngày lễ phải trả 200');
      latest = await readJsonSafely<WorkCalendarDto>(res, 'PUT /sla/holidays bố cục');
    };

    const page = await adminSession.context.newPage();
    const shot = async (
      vp: (typeof SLA_VIEWPORTS)[number],
      name: string,
      locale: string,
      target?: ReturnType<typeof page.getByTestId>,
    ) => {
      if (vp.width !== 1440 && vp.width !== 390) {
        return;
      }
      if (target === undefined) {
        await page.evaluate(() => window.scrollTo(0, 0));
      } else {
        await target.evaluate((el) => el.scrollIntoView({ block: 'center' }));
      }
      await maybeCaptureSlaScreenshot(page, `sla02-${name}-${locale}-${vp.width}x${vp.height}.png`);
    };
    const checkDialog = async (vp: (typeof SLA_VIEWPORTS)[number], saveName: string) => {
      const dialog = page.getByRole('dialog');
      await expectNoOverflowInPageAndDialogs(page);
      await inViewportSafely(page, dialog.getByTestId('sla-effective-at'), 'Ô cuối của hộp');
      await inViewportSafely(
        page,
        dialog.getByRole('button', { name: saveName, exact: true }),
        'Nút Lưu của hộp',
      );
      if (vp.mobile) {
        await touchTargetsSafely(dialog);
        await expectMobileInputFont(dialog);
        await expectMobileChoiceFont(dialog);
      }
      return dialog;
    };
    const closeDialog = async (cancelName: string) => {
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('button', { name: cancelName, exact: true }).click();
      await expectState(dialog, 'hidden', 'Hộp sau khi hủy');
    };

    for (const locale of ['vi', 'en'] as const) {
      const text =
        locale === 'vi'
          ? { save: 'Lưu', cancel: 'Hủy', hours: 'Sửa giờ làm', holidays: 'Sửa ngày lễ' }
          : { save: 'Save', cancel: 'Cancel', hours: 'Edit hours', holidays: 'Edit holidays' };
      const actions = {
        hours: text.hours as 'Sửa giờ làm' | 'Edit hours',
        holidays: text.holidays as 'Sửa ngày lễ' | 'Edit holidays',
      };
      await setLocaleViaApi(apiCall, adminSession, locale);
      await withLiveServers(() => openCalendarsPage(page));
      const row = calendarRow(page, scope);
      await expectContainsText(row, customer.name, 'Tên khách hàng trên bảng');
      await expectContainsText(
        calendarRow(page, pendingScope),
        locale === 'vi' ? 'Chưa áp dụng' : 'Not effective yet',
        'Nhãn chưa áp dụng',
      );

      for (const vp of SLA_VIEWPORTS) {
        await setViewportAndWaitLayout(page, vp.width, vp.height);
        await expectNoOverflowInPageAndDialogs(page);
        await inViewportSafely(page, page.getByTestId('sla-calendar-create-btn'), 'Thêm lịch');
        for (const action of [text.hours, text.holidays]) {
          await inViewportSafely(
            page,
            row.getByRole('button', { name: new RegExp(action) }),
            'Thao tác trên dòng lịch',
          );
        }
        if (vp.mobile) {
          await touchTargetsSafely(page.locator('main'));
        }
        await shot(vp, 'main', locale);
        await shot(vp, 'pending', locale, calendarRow(page, pendingScope));

        await page.getByTestId('sla-calendar-create-btn').click();
        await checkDialog(vp, text.save);
        await shot(vp, 'create', locale, page.getByTestId('sla-calendar-scope'));
        await closeDialog(text.cancel);

        await openCalendarDialog(page, scope, actions.hours);
        await page.getByTestId('sla-effective-at').check();
        const hours = await checkDialog(vp, text.save);
        await inViewportSafely(page, hours.getByTestId('sla-effective-local'), 'Ô thời điểm');
        await shot(vp, 'hours', locale, hours.getByTestId('sla-calendar-weekday_start'));
        await shot(vp, 'hours-end', locale, hours.getByTestId('sla-effective-local'));
        await closeDialog(text.cancel);

        const list = await openCalendarDialog(page, scope, actions.holidays);
        await expectCount(list.getByTestId(/^sla-holiday-row-/), 30, 'Ba mươi dòng ngày lễ');
        const year = list.getByTestId('sla-holiday-year');
        await expectState(year, 'visible', 'Bộ lọc năm khi có hai năm');
        await checkDialog(vp, text.save);
        await inViewportSafely(page, year, 'Bộ lọc năm');
        if (vp.mobile) {
          // Ô lọc năm cùng nhãn của nó: vùng bấm và cỡ chữ.
          // Ô nhập nằm trong khung ô, khung ô nằm trong khối có nhãn "Lọc theo năm".
          const yearField = year.locator('xpath=../..');
          await expectCount(yearField.getByRole('combobox'), 1, 'Khối bộ lọc năm');
          await touchTargetsSafely(yearField);
          await expectMobileInputFont(yearField);
        }
        await inViewportSafely(page, list.getByTestId('sla-holiday-date-30'), 'Ô ngày dòng cuối');
        await inViewportSafely(page, list.getByTestId('sla-holiday-name-30'), 'Ô tên dòng cuối');
        await inViewportSafely(page, list.getByTestId('sla-holiday-remove-30'), 'Xóa dòng cuối');
        await inViewportSafely(page, list.getByTestId('sla-holiday-add'), 'Thêm ngày lễ');
        await shot(vp, 'holidays', locale, list.getByTestId('sla-holiday-count'));
        await shot(vp, 'holidays-end', locale, list.getByTestId('sla-holiday-add'));
        await closeDialog(text.cancel);
      }

      // Khối xung đột của hộp ngày lễ, dựng một lần rồi đo ở cả bốn khổ.
      await setViewportAndWaitLayout(page, 1440, 900);
      const conflict = await openCalendarDialog(page, scope, actions.holidays);
      await renameByOther(`Tên phiên khác ${locale}`);
      await conflict.getByTestId('sla-holiday-name-1').fill('Tên phiên này');
      await conflict.getByRole('button', { name: text.save, exact: true }).click();
      await conflict.getByTestId('stale-load-latest').click();
      await conflict.getByTestId('stale-merge').click();
      const choice = conflict.getByTestId(`stale-choose-mine-${holidays[0]!.date}`);
      await expectState(choice, 'visible', 'Nút chọn xung đột');
      for (const vp of SLA_VIEWPORTS) {
        await setViewportAndWaitLayout(page, vp.width, vp.height);
        await inViewportSafely(page, choice, 'Lựa chọn xung đột');
        await checkDialog(vp, text.save);
        await shot(vp, 'conflict', locale, choice);
      }
      await closeDialog(text.cancel);
    }
    await setLocaleViaApi(apiCall, adminSession, 'vi');
  });
});
