import type { Page as PwPage } from '@playwright/test';
import {
  toVnIso,
  type EmailDetailDto,
  type EmailReviewItemDto,
  type EmailReviewSummaryDto,
  type Page,
  type ReviewField,
  type ReviewStatus,
} from '@vpm/shared';
import {
  expectExactIdSet,
  expectNoOverflowInPageAndDialogs,
  expectSafe,
  expectUiIdsMatchApi,
} from '../helpers';
import { createEquipmentViaApi } from './equipment.fixture';
import {
  expect,
  readJson,
  type RealSession,
  type SeedEmailsInput,
  type SeedEmailsResult,
  test,
} from './fixture';
import { expectMobileInputFont } from './sla.fixture';
import {
  type ApiCallFn,
  createAndLoginRoleUser,
  createStationViaApi,
  type LoginSessionFn,
} from './teams.fixture';
import {
  blankPages,
  clickSafely,
  closeSafely,
  expectCount,
  expectEventually,
  expectState,
  expectText,
  maybeCaptureScreenshot,
  safely,
  setViewportAndWaitLayout,
  touchTargetsSafely,
  uniqueSuffix,
  VIEWPORTS,
} from './users.fixture';

const DESKTOP = { width: 1440, height: 900 };

/** Two anonymized CRS assignment samples sharing terminal 60900028 on the same date. */
const CRS_SAMPLES = ['sample-043-crs-assigned.eml', 'sample-050-crs-assigned.eml'] as const;
const CRS_TERMINAL_NO = '60900028';

/** Independent test-side expectations (never imported from product constants). */
const TAB_STATUSES: readonly ReviewStatus[] = ['TODO', 'DONE', 'STALE'];
const EMPTY_TEXT_BY_STATUS: Record<ReviewStatus, string> = {
  TODO: 'Không có thư nào chưa kiểm trong khoảng ngày này.',
  DONE: 'Chưa có thư nào đã kiểm trong khoảng ngày này.',
  STALE: 'Không có thư nào cần kiểm lại trong khoảng ngày này.',
};
const EXPECTED_SUMMARY_FIELDS: readonly {
  field: ReviewField;
  required: boolean;
  label: string;
}[] = [
  { field: 'reference_no', required: true, label: 'Mã sự cố' },
  { field: 'equipment', required: true, label: 'Máy' },
  { field: 'fault_start_time', required: true, label: 'Giờ lỗi' },
  { field: 'fault_description', required: true, label: 'Mô tả lỗi' },
  { field: 'tower', required: true, label: 'Tháp' },
  { field: 'contact', required: false, label: 'Liên hệ' },
  { field: 'lifecycle', required: false, label: 'Nhánh xử lý' },
];

function formatExpectedRateVi(correct: number, wrong: number): string {
  const total = correct + wrong;
  if (total === 0) {
    return '–';
  }
  const tenths = Math.floor((correct * 1000) / total);
  return `${(tenths / 10).toFixed(1).replace('.', ',')}%`;
}

interface ReviewSetupDeps {
  browser: Parameters<typeof createAndLoginRoleUser>[0];
  adminSession: RealSession;
  apiCall: ApiCallFn;
  loginSession: LoginSessionFn;
  seedEmails: (input: SeedEmailsInput) => Promise<SeedEmailsResult>;
}

async function setupCrsReviews(
  { browser, adminSession, apiCall, loginSession, seedEmails }: ReviewSetupDeps,
  coordinators = 1,
) {
  const suffix = uniqueSuffix();
  const station = await createStationViaApi(apiCall, adminSession, {
    parent_id: null,
    name: `Trạm Kiểm Tay ${suffix}`,
    type: 'OPT',
    province: null,
    city: null,
    active: true,
  });

  // Initialize Mail Bank customer first, then register CRS equipment before seeding the samples.
  const { customer_id: customerId } = await seedEmails({ files: [], equipment: [] });
  await createEquipmentViaApi(apiCall, adminSession, {
    serial_no: `SN-CRS-${suffix}`,
    terminal_no: CRS_TERMINAL_NO,
    equipment_type: 'CRS',
    customer_id: customerId,
    station_id: station.id,
  });

  const seeded = await seedEmails({ files: [...CRS_SAMPLES], equipment: [] });
  const ids = seeded.emails.map(({ id }) => id);
  expectSafe(ids.length === 2, 'Phải gieo đủ hai thư CRS');

  // Read exact VN dates of seeded mails so the date range covers both samples.
  const days: string[] = [];
  for (const id of ids) {
    const res = await apiCall(adminSession, 'GET', `/emails/${id}`);
    expect(res.status(), 'GET /emails/:id phải trả 200').toBe(200);
    const mail = await readJson<EmailDetailDto>(res, 'GET /emails/:id');
    days.push(toVnIso(new Date(mail.received_at)).slice(0, 10));
  }
  days.sort();
  const period = { from: days[0]!, to: days.at(-1)! };

  const sessions: RealSession[] = [];
  for (let i = 1; i <= coordinators; i += 1) {
    const { session } = await createAndLoginRoleUser(browser, apiCall, loginSession, adminSession, {
      username: `review.coord.${i}.${suffix}`,
      full_name: `Điều Phối Kiểm ${i} ${suffix}`,
      role_codes: ['COORD'],
      station_ids: [station.id],
      all_stations: false,
    });
    sessions.push(session);
  }

  return { ids, period, sessions };
}

async function listReviewsViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
  period: { from: string; to: string },
  status: ReviewStatus,
  page: number,
): Promise<Page<EmailReviewItemDto>> {
  const params = new URLSearchParams({
    line: 'CRS',
    from: period.from,
    to: period.to,
    status,
    page: String(page),
    page_size: '10',
  });
  const res = await apiCall(session, 'GET', `/emails/reviews?${params.toString()}`);
  expect(res.status(), 'GET /emails/reviews phải trả 200').toBe(200);
  return readJson<Page<EmailReviewItemDto>>(res, 'GET /emails/reviews');
}

async function summaryViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
  period: { from: string; to: string },
): Promise<EmailReviewSummaryDto> {
  const params = new URLSearchParams({
    line: 'CRS',
    from: period.from,
    to: period.to,
  });
  const res = await apiCall(session, 'GET', `/emails/reviews/summary?${params.toString()}`);
  expect(res.status(), 'GET /emails/reviews/summary phải trả 200').toBe(200);
  return readJson<EmailReviewSummaryDto>(res, 'GET /emails/reviews/summary');
}

async function openReviewsForPeriod(
  page: PwPage,
  period: { from: string; to: string },
): Promise<void> {
  await page.goto('/kiem-tra-doc-thu');
  await expectText(page.getByRole('heading', { level: 1 }), 'Kiểm tra đọc thư', 'Tiêu đề trang');
  await expectState(page.getByTestId('email-reviews-summary'), 'visible', 'Khối tổng hợp');

  const fromInput = page.getByLabel('Từ ngày');
  const toInput = page.getByLabel('Đến ngày');
  await safely(async () => {
    await fromInput.fill(period.from);
    await toInput.fill(period.to);
  }, 'Không điền được bộ lọc ngày');
  await page.waitForLoadState('networkidle');
}

async function readVisibleCardIds(page: PwPage): Promise<number[]> {
  return safely(
    () =>
      page
        .locator('[data-testid^="review-card-"]')
        .evaluateAll((nodes) =>
          nodes.map((node) =>
            Number(node.getAttribute('data-testid')?.replace('review-card-', '')),
          ),
        ),
    'Không đọc được danh sách thẻ kiểm tay',
  );
}

async function waitForTabSettled(
  page: PwPage,
  status: ReviewStatus,
  expectedItems: number,
): Promise<void> {
  await expectEventually(async () => {
    const activeTab = page.getByTestId(`review-tab-${status}`);
    if ((await activeTab.getAttribute('aria-selected')) !== 'true') {
      return false;
    }
    if (expectedItems === 0) {
      return page.getByText(EMPTY_TEXT_BY_STATUS[status]).isVisible();
    }
    return (await page.locator('[data-testid^="review-card-"]').count()) === expectedItems;
  }, `Thẻ ${status} phải tải xong và hiện đúng ${expectedItems} mục`);
}

test.describe('Real API E2E — EM-03 Kiểm tra đọc thư', () => {
  test.afterEach(async ({ browser }) => {
    await Promise.all(browser.contexts().map(blankPages));
  });

  test('T05-10: kiểm hai thư CRS, một thư sai tháp — tập id ba thẻ và tổng hợp khớp API', async ({
    browser,
    adminSession,
    apiCall,
    loginSession,
    seedEmails,
    withLiveServers,
  }) => {
    const { ids, period, sessions } = await setupCrsReviews({
      browser,
      adminSession,
      apiCall,
      loginSession,
      seedEmails,
    });
    const session = sessions[0]!;
    try {
      const page = await session.context.newPage();
      await page.setViewportSize(DESKTOP);
      await withLiveServers(() => openReviewsForPeriod(page, period));
      await expectCount(page.locator('[data-testid^="review-card-"]'), 2, 'Hai thư CRS chưa kiểm');

      const [firstId, secondId] = await readVisibleCardIds(page);
      expectExactIdSet([firstId!, secondId!], ids, 'Tập thư chưa kiểm ban đầu');

      // Review first mail: all correct.
      const card1 = page.getByTestId(`review-card-${firstId}`);
      await clickSafely(
        card1.getByRole('button', { name: 'Đánh dấu đúng hết' }),
        'Đánh dấu đúng hết',
      );
      await clickSafely(card1.getByRole('button', { name: 'Lưu', exact: true }), 'Lưu thư 1');
      await expectCount(page.locator('[data-testid^="review-card-"]'), 1, 'Còn một thư chưa kiểm');

      // Review second mail: all correct except tower = Sai.
      const card2 = page.getByTestId(`review-card-${secondId}`);
      await clickSafely(
        card2.getByRole('button', { name: 'Đánh dấu đúng hết' }),
        'Đánh dấu đúng hết',
      );
      await clickSafely(
        page.getByTestId(`review-field-${secondId}-tower`).getByRole('radio', { name: 'Sai' }),
        'Chọn Sai cho trường Tháp',
      );
      await clickSafely(card2.getByRole('button', { name: 'Lưu', exact: true }), 'Lưu thư 2');
      await waitForTabSettled(page, 'TODO', 0);

      // Verify EVERY field and count of API summary, then compare EVERY displayed number/rate on UI.
      const summary = await summaryViaApi(apiCall, session, period);
      expectSafe(
        summary.line === 'CRS' &&
          summary.total === 2 &&
          summary.reviewed === 2 &&
          summary.unreviewed === 0 &&
          summary.stale === 0 &&
          summary.unmatched === 0 &&
          summary.unknown_line === 0 &&
          summary.meets_target === false &&
          summary.fields.length === 7,
        'API tổng hợp phải trả đủ mọi số đếm và 7 trường cho 2 thư đã kiểm',
      );

      for (const spec of EXPECTED_SUMMARY_FIELDS) {
        const apiField = summary.fields.find((item) => item.field === spec.field);
        const expectedCorrect = spec.field === 'tower' ? 1 : 2;
        const expectedWrong = spec.field === 'tower' ? 1 : 0;
        const expectedRate = expectedCorrect / 2;
        expectSafe(
          apiField !== undefined &&
            apiField.required === spec.required &&
            apiField.correct === expectedCorrect &&
            apiField.wrong === expectedWrong &&
            apiField.rate === expectedRate,
          'API tổng hợp phải đúng số đếm và cờ bắt buộc cho từng trường',
        );

        await expectText(
          page.getByTestId(`review-summary-label-${spec.field}`),
          spec.required ? `${spec.label} *` : spec.label,
          `Nhãn trường ${spec.field}`,
        );
        await expectText(
          page.getByTestId(`review-summary-rate-${spec.field}`),
          formatExpectedRateVi(apiField!.correct, apiField!.wrong),
          `Tỷ lệ hiển thị của trường ${spec.field}`,
        );
        await expectText(
          page.getByTestId(`review-summary-count-${spec.field}`),
          `${apiField!.correct}/${apiField!.correct + apiField!.wrong} đúng`,
          `Số đếm của trường ${spec.field}`,
        );
        await expectText(
          page.getByTestId(`review-summary-required-${spec.field}`),
          spec.required ? 'Bắt buộc' : 'Tham khảo',
          `Nhãn bắt buộc/tham khảo của trường ${spec.field}`,
        );
      }

      await expectText(
        page.getByTestId('review-summary-checked'),
        `Đã kiểm ${summary.reviewed}/${summary.total} thư`,
        'Tổng số đã kiểm',
      );
      await expectText(
        page.getByTestId('review-summary-counts'),
        `Chưa kiểm: ${summary.unreviewed} · Cần kiểm lại: ${summary.stale} · Mục tiêu: từng trường bắt buộc ≥ 97,0%`,
        'Số chưa kiểm, cần kiểm lại và mục tiêu',
      );
      await expectText(page.getByTestId('review-summary-verdict'), 'Chưa đạt', 'Kết luận');
      await expectCount(
        page.getByTestId('review-summary-unmatched'),
        0,
        'Không có cảnh báo unmatched',
      );
      await expectCount(
        page.getByTestId('review-summary-unknown-line'),
        0,
        'Không có cảnh báo unknown_line',
      );

      await expectText(
        page.getByTestId('review-tab-TODO'),
        `Chưa kiểm (${summary.unreviewed})`,
        'Số thẻ TODO',
      );
      await expectText(
        page.getByTestId('review-tab-DONE'),
        `Đã kiểm (${summary.reviewed})`,
        'Số thẻ DONE',
      );
      await expectText(
        page.getByTestId('review-tab-STALE'),
        `Cần kiểm lại (${summary.stale})`,
        'Số thẻ STALE',
      );

      // Verify all three tabs match API ID sets, waiting for each tab to finish loading first.
      for (const status of TAB_STATUSES) {
        await clickSafely(page.getByTestId(`review-tab-${status}`), `Chuyển thẻ ${status}`);
        const firstPage = await listReviewsViaApi(apiCall, session, period, status, 1);
        await waitForTabSettled(page, status, firstPage.items.length);
        await expectUiIdsMatchApi(
          (pageNo) => listReviewsViaApi(apiCall, session, period, status, pageNo),
          async () => ({ total: firstPage.total, items: await readVisibleCardIds(page) }),
          `Thẻ ${status}`,
          { ordered: true, getId: (item) => item.email.id, pageSize: 10, uiPageSize: 10 },
        );
      }
    } finally {
      await closeSafely(session.context);
    }
  });

  test('T376-116: cả hai thư sai tháp, một thư sai thêm máy — máy chủ lưu đúng từng trường, tổng hợp trên màn khớp API', async ({
    browser,
    adminSession,
    apiCall,
    loginSession,
    seedEmails,
    withLiveServers,
  }) => {
    const { ids, period, sessions } = await setupCrsReviews({
      browser,
      adminSession,
      apiCall,
      loginSession,
      seedEmails,
    });
    const session = sessions[0]!;
    try {
      const page = await session.context.newPage();
      await page.setViewportSize(DESKTOP);
      await withLiveServers(() => openReviewsForPeriod(page, period));
      await expectCount(page.locator('[data-testid^="review-card-"]'), 2, 'Hai thư CRS chưa kiểm');

      const [bothWrongId, towerWrongId] = ids as [number, number];
      const reviewMail = async (id: number, wrongFields: readonly ReviewField[], left: number) => {
        const card = page.getByTestId(`review-card-${id}`);
        await clickSafely(
          card.getByRole('button', { name: 'Đánh dấu đúng hết' }),
          'Đánh dấu đúng hết',
        );
        for (const field of wrongFields) {
          await clickSafely(
            page.getByTestId(`review-field-${id}-${field}`).getByRole('radio', { name: 'Sai' }),
            `Chọn Sai cho trường ${field}`,
          );
        }
        await clickSafely(card.getByRole('button', { name: 'Lưu', exact: true }), 'Lưu');
        await waitForTabSettled(page, 'TODO', left);
      };
      await reviewMail(bothWrongId, ['equipment', 'tower'], 1);
      await reviewMail(towerWrongId, ['tower'], 0);

      // Read back every answer: one swapped or forced field must not hide behind the totals.
      const done = await listReviewsViaApi(apiCall, session, period, 'DONE', 1);
      expectExactIdSet(
        done.items.map(({ email }) => email.id),
        ids,
        'Tập thư đã kiểm',
      );
      const sameAnswers = (id: number, expected: Record<ReviewField, boolean>): boolean => {
        const saved = done.items.find(({ email }) => email.id === id)?.review?.correct;
        return (
          saved !== undefined &&
          Object.keys(saved).length === 7 &&
          EXPECTED_SUMMARY_FIELDS.every(({ field }) => saved[field] === expected[field])
        );
      };
      expectSafe(
        sameAnswers(bothWrongId, {
          reference_no: true,
          equipment: false,
          fault_start_time: true,
          fault_description: true,
          tower: false,
          contact: true,
          lifecycle: true,
        }),
        'Thư sai máy và tháp phải được lưu đúng cả bảy trường',
      );
      expectSafe(
        sameAnswers(towerWrongId, {
          reference_no: true,
          equipment: true,
          fault_start_time: true,
          fault_description: true,
          tower: false,
          contact: true,
          lifecycle: true,
        }),
        'Thư chỉ sai tháp phải được lưu đúng cả bảy trường',
      );

      const summary = await summaryViaApi(apiCall, session, period);
      const shown: readonly [ReviewField, number, number, string, string][] = [
        ['reference_no', 2, 0, '100,0%', '2/2 đúng'],
        ['equipment', 1, 1, '50,0%', '1/2 đúng'],
        ['fault_start_time', 2, 0, '100,0%', '2/2 đúng'],
        ['fault_description', 2, 0, '100,0%', '2/2 đúng'],
        ['tower', 0, 2, '0,0%', '0/2 đúng'],
        ['contact', 2, 0, '100,0%', '2/2 đúng'],
        ['lifecycle', 2, 0, '100,0%', '2/2 đúng'],
      ];
      expect(
        summary.fields.map(({ field, correct, wrong }) => [field, correct, wrong]),
        'Tổng hợp của API theo từng trường',
      ).toEqual(shown.map(([field, correct, wrong]) => [field, correct, wrong]));
      for (const [field, , , rate, count] of shown) {
        await expectText(
          page.getByTestId(`review-summary-rate-${field}`),
          rate,
          `Tỷ lệ hiển thị của trường ${field}`,
        );
        await expectText(
          page.getByTestId(`review-summary-count-${field}`),
          count,
          `Số đếm của trường ${field}`,
        );
      }
    } finally {
      await closeSafely(session.context);
    }
  });

  test('T05-11: hai phiên cùng kiểm một thư — người sau thấy cảnh báo, lựa chọn còn', async ({
    browser,
    adminSession,
    apiCall,
    loginSession,
    seedEmails,
    withLiveServers,
  }) => {
    const { period, sessions } = await setupCrsReviews(
      { browser, adminSession, apiCall, loginSession, seedEmails },
      2,
    );
    try {
      const openSession = async (session: RealSession) => {
        const page = await session.context.newPage();
        await page.setViewportSize(DESKTOP);
        await withLiveServers(() => openReviewsForPeriod(page, period));
        await expectCount(page.locator('[data-testid^="review-card-"]'), 2, 'Hai thư CRS');
        return page;
      };
      const page1 = await openSession(sessions[0]!);
      const page2 = await openSession(sessions[1]!);

      const targetId = (await readVisibleCardIds(page1))[0]!;

      // First coordinator saves the mail.
      const card1 = page1.getByTestId(`review-card-${targetId}`);
      await clickSafely(
        card1.getByRole('button', { name: 'Đánh dấu đúng hết' }),
        'Đánh dấu đúng hết',
      );
      await clickSafely(card1.getByRole('button', { name: 'Lưu', exact: true }), 'Lưu phiên 1');
      await expectCount(page1.locator('[data-testid^="review-card-"]'), 1, 'Thư rời phiên 1');

      // Second coordinator marks tower = Sai and tries to save -> 409 STALE_VERSION!
      const card2 = page2.getByTestId(`review-card-${targetId}`);
      await clickSafely(
        card2.getByRole('button', { name: 'Đánh dấu đúng hết' }),
        'Đánh dấu đúng hết',
      );
      const towerWrong = page2
        .getByTestId(`review-field-${targetId}-tower`)
        .getByRole('radio', { name: 'Sai' });
      await clickSafely(towerWrong, 'Chọn Sai cho Tháp');
      await clickSafely(card2.getByRole('button', { name: 'Lưu', exact: true }), 'Lưu phiên 2');

      const loadLatest = card2.getByRole('button', { name: 'Tải bản mới', exact: true });
      await expectState(loadLatest, 'visible', 'Nút Tải bản mới');
      await expectEventually(
        async () =>
          ((await card2.getByRole('alert').textContent()) ?? '').includes(
            'Người khác vừa kiểm thư này nên chưa lưu được',
          ),
        'Phải hiện câu cảnh báo xung đột ở phiên thứ hai',
      );

      // Verify ALL seven choices are preserved on card2.
      for (const spec of EXPECTED_SUMMARY_FIELDS) {
        const expectedCorrect = spec.field !== 'tower';
        const row = page2.getByTestId(`review-field-${targetId}-${spec.field}`);
        const yes = row.getByRole('radio', { name: 'Đúng' });
        const no = row.getByRole('radio', { name: 'Sai' });
        await expectEventually(
          async () =>
            (await yes.getAttribute('aria-checked')) === String(expectedCorrect) &&
            (await no.getAttribute('aria-checked')) === String(!expectedCorrect),
          `Lựa chọn trường ${spec.field} của người thứ hai phải còn nguyên sau 409`,
        );
      }

      // Clicking "Tải bản mới" clears conflict card and reloads list.
      await clickSafely(loadLatest, 'Tải bản mới');
      await expectCount(page2.locator('[data-testid^="review-card-"]'), 1, 'Thư xung đột rời đi');
    } finally {
      for (const { context } of sessions) {
        await closeSafely(context);
      }
    }
  });

  test('T05-12: [Bố cục] 1440, 390×844 và 360×740 không tràn, vùng bấm đủ 48×48', async ({
    browser,
    adminSession,
    apiCall,
    loginSession,
    seedEmails,
    withLiveServers,
  }) => {
    const { period, sessions } = await setupCrsReviews({
      browser,
      adminSession,
      apiCall,
      loginSession,
      seedEmails,
    });
    const session = sessions[0]!;
    try {
      const page = await session.context.newPage();
      const main = page.getByRole('main');
      for (const { width, height, mobile } of VIEWPORTS) {
        await withLiveServers(() => openReviewsForPeriod(page, period));
        await setViewportAndWaitLayout(page, width, height);
        await expectCount(page.locator('[data-testid^="review-card-"]'), 2, 'Hai thẻ kiểm tay');
        await expectNoOverflowInPageAndDialogs(page);
        if (mobile) {
          await touchTargetsSafely(main, `Kiểm tra đọc thư ${width}x${height}`);
          await expectMobileInputFont(main);
        }
        await maybeCaptureScreenshot(page, `kiem-tra-doc-thu-${width}.png`);
      }
    } finally {
      await closeSafely(session.context);
    }
  });
});
