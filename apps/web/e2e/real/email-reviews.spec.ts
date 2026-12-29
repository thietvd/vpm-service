import type { Page as PwPage } from '@playwright/test';
import {
  REVIEW_STATUSES,
  toVnIso,
  type EmailDetailDto,
  type EmailReviewItemDto,
  type EmailReviewSummaryDto,
  type Page,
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

async function readCardIds(page: PwPage): Promise<Page<number>> {
  return safely(async () => {
    const items = await page
      .locator('[data-testid^="review-card-"]')
      .evaluateAll((nodes) =>
        nodes.map((node) => Number(node.getAttribute('data-testid')?.replace('review-card-', ''))),
      );
    return { total: items.length, items };
  }, 'Không đọc được danh sách thẻ kiểm tay');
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

      const [firstId, secondId] = (await readCardIds(page)).items;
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
      await expectCount(page.locator('[data-testid^="review-card-"]'), 0, 'Hết thư chưa kiểm');

      // Verify summary matches API: 2/2 reviewed, tower 50,0%, verdict Chưa đạt.
      const summary = await summaryViaApi(apiCall, session, period);
      expectSafe(
        summary.total === 2 &&
          summary.reviewed === 2 &&
          summary.unreviewed === 0 &&
          summary.stale === 0 &&
          summary.meets_target === false,
        'API tổng hợp phải trả 2/2 và chưa đạt',
      );
      await expectText(
        page.getByTestId('review-summary-checked'),
        `Đã kiểm ${summary.reviewed}/${summary.total} thư`,
        'Tổng số đã kiểm',
      );
      await expectText(page.getByTestId('review-summary-verdict'), 'Chưa đạt', 'Kết luận');
      await expectText(page.getByTestId('review-summary-rate-tower'), '50,0%', 'Tỷ lệ Tháp');
      await expectText(
        page.getByTestId('review-summary-rate-reference_no'),
        '100,0%',
        'Tỷ lệ Mã sự cố',
      );

      // Verify all three tabs match API ID sets.
      for (const status of REVIEW_STATUSES) {
        await clickSafely(page.getByTestId(`review-tab-${status}`), `Chuyển thẻ ${status}`);
        const firstPage = await listReviewsViaApi(apiCall, session, period, status, 1);
        await expectCount(
          page.locator('[data-testid^="review-card-"]'),
          firstPage.items.length,
          `Số thẻ trên trang đầu của ${status}`,
        );
        await expectUiIdsMatchApi(
          (pageNo) => listReviewsViaApi(apiCall, session, period, status, pageNo),
          () => readCardIds(page),
          `Thẻ ${status}`,
          { ordered: true, getId: (item) => item.email.id, pageSize: 10, uiPageSize: 10 },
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

      const targetId = (await readCardIds(page1)).items[0]!;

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
        async () => (await towerWrong.getAttribute('aria-checked')) === 'true',
        'Lựa chọn của người thứ hai phải còn nguyên sau 409',
      );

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
