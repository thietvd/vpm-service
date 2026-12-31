import type { Page as PwPage } from '@playwright/test';
import type { EmailHealthDto } from '@vpm/shared';
import { expectNoOverflowInPageAndDialogs, expectSafe } from '../helpers';
import { expect, readJson, test, type RealSession } from './fixture';
import { MAIL } from './mailbox.fixture';
import { setLocaleViaApi } from './sla.fixture';
import type { ApiCallFn } from './teams.fixture';
import {
  blankPages,
  clickSafely,
  expectCount,
  expectPath,
  expectState,
  expectText,
  maybeCaptureScreenshot,
  setViewportAndWaitLayout,
  touchTargetsSafely,
  trackGets,
  VIEWPORTS,
} from './users.fixture';

const SEED = { files: Object.values(MAIL), equipment: [] };

async function readHealth(apiCall: ApiCallFn, session: RealSession): Promise<EmailHealthDto> {
  const res = await apiCall(session, 'GET', '/emails/health');
  expect(res.status(), 'GET /emails/health phải trả 200').toBe(200);
  return readJson<EmailHealthDto>(res, 'GET /emails/health');
}

const valueOf = (page: PwPage, tile: string) => page.getByTestId(`email-health-${tile}-value`);

/**
 * Thư mẫu đều cũ hơn 24 giờ, nên máy chủ thật trả 0 ở mọi số của 24 giờ gần nhất. Thay bằng các số
 * khác nhau để hiện nhầm trường thì ca đỏ. Mốc giờ, mã và tên mẫu giữ của máy chủ.
 */
function withDistinctNumbers(health: EmailHealthDto): EmailHealthDto {
  return {
    ...health,
    connection: {
      status: 'STALE',
      last_success_at: '2026-12-20T11:55:00+07:00',
      last_error: 'MAILBOX_UNREACHABLE',
      last_error_at: '2026-12-20T11:59:00+07:00',
      failure_count: 3,
    },
    queue: { ...health.queue, waiting: 4, edited: 3 },
    queue_alert: {
      waiting: 12,
      over_count: true,
      longest_wait_ms: 1_800_000,
      over_wait: true,
      max_waiting: 10,
      wait_minutes: 15,
    },
    silence: {
      last_mail_at: '2026-12-20T07:00:00+07:00',
      quiet_ms: 15_000_000,
      level: 'CRITICAL',
    },
    pending: { new_count: 6, error_count: 8, system_error_count: 1 },
    last_24h: {
      received: 52,
      skipped: 17,
      delay_ms: { sample: 35, p50: 850, p99: 12_340, max: 125_900 },
    },
    templates: health.templates.map((template, index) => ({
      ...template,
      processed_24h: 30 + index,
      queued_24h: 2,
      queue_rate: 2 / (30 + index),
      over_rate: 2 * 100 > (30 + index) * 5,
    })),
  };
}

const percent = new Intl.NumberFormat('vi', {
  style: 'percent',
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

function rateText({ queue_rate, over_rate }: EmailHealthDto['templates'][number]): string {
  if (queue_rate === null) return '—';
  return percent.format(queue_rate) + (over_rate ? ' Vượt 5%' : '');
}

/** Ba cột số của bảng, theo thứ tự cột. Trên điện thoại mỗi cột là một nhãn, giá trị nằm ngay sau. */
const NUMBER_COLUMNS = ['Đã xử lý (24 giờ)', 'Vào hàng đợi', 'Tỷ lệ vào hàng đợi'] as const;

async function expectNumbers(
  page: PwPage,
  { queue, pending, last_24h, templates }: EmailHealthDto,
  p99Text: string,
  { width, mobile }: (typeof VIEWPORTS)[number],
): Promise<void> {
  const at = `khổ ${width}`;
  await expectText(valueOf(page, 'waiting'), String(queue.waiting), `Thư chờ xử lý, ${at}`);
  await expectText(valueOf(page, 'failed'), String(pending.error_count), `Thư lỗi, ${at}`);
  await expectText(valueOf(page, 'delay'), p99Text, `Độ trễ xử lý, ${at}`);
  await expectText(valueOf(page, 'received'), String(last_24h.received), `Thư nhận, ${at}`);

  await expectCount(
    page.locator('[data-testid^="email-health-template-"]'),
    templates.length,
    `Các mẫu, ${at}`,
  );
  for (const template of templates) {
    const record = page.getByTestId(`email-health-template-${template.id}`);
    const texts = [
      String(template.processed_24h),
      String(template.queued_24h),
      rateText(template),
    ] as const;
    for (const [index, header] of NUMBER_COLUMNS.entries()) {
      const value = mobile
        ? record.getByText(header, { exact: true }).locator('xpath=following-sibling::*[1]')
        : record.locator('td').nth(index + 2);
      await expectText(value, texts[index]!, `${header}, ${at}`);
    }
  }
}

async function openHealth(page: PwPage): Promise<void> {
  await page.goto('/giam-sat-thu');
  await expectText(page.getByRole('heading', { level: 1 }), 'Giám sát thư', 'Tiêu đề trang');
  await expectState(valueOf(page, 'waiting'), 'visible', 'Ô thư chờ xử lý');
}

test.describe('Real API E2E — EM-05 Giám sát thư', () => {
  // Ca hỏng thì Playwright chụp cây ARIA của trang còn mở vào error-context.md.
  test.afterEach(async ({ browser }) => {
    await Promise.all(browser.contexts().map(blankPages));
  });

  test('T08-05: thiếu email_template.manage thì không có menu, vào thẳng bị chặn, không gọi API', async ({
    loginWithPermissions,
    withLiveServers,
  }) => {
    const { context } = await loginWithPermissions({ permissions: ['email.handle'] });
    const page = await context.newPage();
    const gets = trackGets(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await withLiveServers(() => page.goto('/giam-sat-thu'));
    await expectText(page.getByRole('heading', { level: 1 }), 'Không có quyền', 'Tiêu đề trang');
    await expectState(page.getByRole('link', { name: 'Hộp thư' }), 'visible', 'Mục hộp thư');
    await expectCount(page.getByRole('link', { name: 'Giám sát thư' }), 0, 'Mục giám sát thư');
    expect(gets('/emails/health')).toBe(0);
  });

  test('T08-09: mở từ menu; ô thư lỗi mở hộp thư đã lọc, thiếu email.handle thì chỉ là chữ', async ({
    loginWithPermissions,
    seedEmails,
    withLiveServers,
  }) => {
    await seedEmails(SEED);
    const session = await loginWithPermissions({
      permissions: ['email_template.manage', 'email.handle'],
    });
    const page = await session.context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });

    await test.step('mở từ menu', async () => {
      await withLiveServers(() => page.goto('/tai-khoan'));
      await clickSafely(page.getByRole('link', { name: 'Giám sát thư' }), 'Mục giám sát thư');
      await expectPath(page, '/giam-sat-thu');
      await expectState(valueOf(page, 'waiting'), 'visible', 'Ô thư chờ xử lý');
    });

    await test.step('bấm ô thư lỗi', async () => {
      await clickSafely(page.getByTestId('email-health-failed'), 'Ô thư lỗi');
      await expectPath(page, '/hop-thu?state=LOI');
    });

    await test.step('chỉ có email_template.manage thì các ô không phải liên kết', async () => {
      const viewer = await loginWithPermissions({ permissions: ['email_template.manage'] });
      const viewerPage = await viewer.context.newPage();
      await withLiveServers(() => openHealth(viewerPage));
      await expectCount(viewerPage.getByRole('main').getByRole('link'), 0, 'Liên kết trong màn');
    });
  });

  test('T08-09: [Bố cục] ở mọi khổ, bốn ô và số theo mẫu khớp API, không tràn ngang, vùng bấm đủ 48px', async ({
    loginWithPermissions,
    apiCall,
    seedEmails,
    withLiveServers,
  }) => {
    await seedEmails(SEED);
    const session = await loginWithPermissions({
      permissions: ['email_template.manage', 'email.handle'],
    });
    const real = await readHealth(apiCall, session);
    expectSafe(real.queue.waiting > 0, 'Bộ thư mẫu phải có thư chờ xử lý tay');
    expectSafe(real.templates.length > 0, 'Phải có ít nhất một mẫu');
    expectSafe(real.last_24h.delay_ms.sample === 0, 'Thư mẫu phải cũ hơn 24 giờ');
    const page = await session.context.newPage();

    const checkEveryViewport = async (health: EmailHealthDto, p99Text: string, image: string) => {
      await withLiveServers(() => openHealth(page));
      for (const viewport of VIEWPORTS) {
        await setViewportAndWaitLayout(page, viewport.width, viewport.height);
        await expectNumbers(page, health, p99Text, viewport);
        await expectNoOverflowInPageAndDialogs(page);
        if (viewport.mobile) {
          await touchTargetsSafely(page.getByRole('main'), 'Màn giám sát thư');
        }
        await maybeCaptureScreenshot(page, `${image}-${viewport.width}.png`);
      }
    };

    await test.step('phản hồi nguyên của máy chủ', () =>
      checkEveryViewport(real, 'Chưa có dữ liệu', 'giam-sat-thu'));

    await test.step('phản hồi của máy chủ, thay bằng các số khác nhau', async () => {
      const distinct = withDistinctNumbers(real);
      // Dựng từ phản hồi đã đọc. Gọi mạng trong hàm chặn mà lỗi thì Playwright in cả cookie phiên.
      await page.route(
        (url) => url.pathname === '/api/v1/emails/health',
        (route) => route.fulfill({ json: distinct }),
      );
      await checkEveryViewport(distinct, '12,3 giây', 'giam-sat-thu-co-so');
    });
  });

  test('T376-117: hai mẫu có thư trong 24 giờ, số vào hàng đợi khác nhau, màn hiện đúng số của máy chủ', async ({
    loginWithPermissions,
    apiCall,
    seedEmails,
    withLiveServers,
  }) => {
    const second = 'tpbank-tms-2';
    const received_at = new Date(Date.now() - 90 * 60_000).toISOString();
    await seedEmails({
      files: [
        'sample-001-vtm-arrived.eml',
        'sample-012-vtm-arrived.eml',
        'sample-014-vtm-arrived.eml',
        'sample-006-device-no-table.eml',
      ],
      equipment: [],
      received_at,
    });
    await seedEmails({
      files: [
        'sample-017-vtm-pending-arrival.eml',
        'sample-019-vtm-pending-arrival.eml',
        'sample-024-cdm-arrived.eml',
        'sample-002-vtm-assigned.eml',
        'sample-052-device-no-table.eml',
      ],
      equipment: [],
      received_at,
      template: second,
    });
    // Mỗi mẫu thêm một thư chờ xử lý tay nhưng cũ hơn 24 giờ: không được tính vào hai cột 24 giờ.
    await seedEmails({ files: ['sample-003-vtm-assigned.eml'], equipment: [] });
    await seedEmails({
      files: ['sample-004-vtm-assigned.eml'],
      equipment: [],
      template: second,
    });

    const session = await loginWithPermissions({
      permissions: ['email_template.manage', 'email.handle'],
    });
    const real = await readHealth(apiCall, session);
    expect(
      real.templates.map(({ processed_24h, queued_24h }) => [processed_24h, queued_24h]),
      'Số trong 24 giờ của từng mẫu ở API',
    ).toEqual([
      [4, 1],
      [5, 2],
    ]);
    expect([real.last_24h.received, real.queue.waiting], 'Thư nhận và thư chờ ở API').toEqual([
      9, 5,
    ]);
    // Thư nhận 90 phút trước, nên độ trễ luôn hiện theo phút và giây.
    const p99 = real.last_24h.delay_ms.p99 ?? 0;
    expectSafe(p99 >= 90 * 60_000, 'Độ trễ phải tính từ giờ nhận đã gieo');
    const seconds = Math.floor(p99 / 1000);
    const p99Text = `${Math.floor(seconds / 60)} phút ${seconds % 60} giây`;

    // Không chặn mạng: mọi số trên màn là số máy chủ trả.
    const page = await session.context.newPage();
    await withLiveServers(() => openHealth(page));
    for (const viewport of VIEWPORTS) {
      await setViewportAndWaitLayout(page, viewport.width, viewport.height);
      await expectNumbers(page, real, p99Text, viewport);
    }
  });

  test('T08-09: [Bố cục] bản tiếng Anh ở 360×740 không tràn ngang, vùng bấm đủ 48px', async ({
    loginWithPermissions,
    apiCall,
    seedEmails,
    withLiveServers,
  }) => {
    await seedEmails(SEED);
    const session = await loginWithPermissions({
      permissions: ['email_template.manage', 'email.handle'],
    });
    await setLocaleViaApi(apiCall, session, 'en');
    const real = await readHealth(apiCall, session);
    expectSafe(real.templates.length > 0, 'Phải có ít nhất một mẫu');
    const page = await session.context.newPage();
    // Số lớn, có cảnh báo vượt ngưỡng: trạng thái dài chữ nhất của màn.
    const distinct = withDistinctNumbers(real);
    await page.route(
      (url) => url.pathname === '/api/v1/emails/health',
      (route) => route.fulfill({ json: distinct }),
    );
    await page.setViewportSize({ width: 360, height: 740 });
    await withLiveServers(() => page.goto('/giam-sat-thu'));
    await setViewportAndWaitLayout(page, 360, 740);

    await expectText(
      page.getByRole('heading', { level: 1 }),
      'Mail monitoring',
      'Tiêu đề trang tiếng Anh',
    );
    await expectText(valueOf(page, 'waiting'), String(distinct.queue.waiting), 'Ô thư chờ xử lý');
    await expectText(valueOf(page, 'received'), String(distinct.last_24h.received), 'Ô thư nhận');
    await expectCount(
      page.locator('[data-testid^="email-health-template-"]'),
      real.templates.length,
      'Các mẫu',
    );
    await expectCount(
      page.getByText('Over 5%', { exact: true }),
      distinct.templates.filter(({ over_rate }) => over_rate).length,
      'Nhãn vượt ngưỡng tiếng Anh',
    );
    await expectNoOverflowInPageAndDialogs(page);
    await touchTargetsSafely(page.getByRole('main'), 'Màn giám sát thư tiếng Anh');
    await maybeCaptureScreenshot(page, 'giam-sat-thu-en-360.png');
  });
});
