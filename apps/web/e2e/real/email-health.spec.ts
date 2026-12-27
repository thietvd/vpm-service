import type { Page as PwPage } from '@playwright/test';
import type { EmailHealthDto } from '@vpm/shared';
import { expectNoOverflowInPageAndDialogs, expectSafe } from '../helpers';
import { expect, readJson, test, type RealSession } from './fixture';
import { MAIL } from './mailbox.fixture';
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

  test('T08-09: số trên màn khớp API; ô thư lỗi mở hộp thư đã lọc, thiếu email.handle thì chỉ là chữ', async ({
    loginWithPermissions,
    apiCall,
    seedEmails,
    withLiveServers,
  }) => {
    await seedEmails(SEED);
    const session = await loginWithPermissions({
      permissions: ['email_template.manage', 'email.handle'],
    });
    const health = await readHealth(apiCall, session);
    expectSafe(health.queue.waiting > 0, 'Bộ thư mẫu phải có thư chờ xử lý tay');
    expectSafe(health.templates.length > 0, 'Phải có ít nhất một mẫu');
    const page = await session.context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });

    await test.step('mở từ menu, số khớp API', async () => {
      await withLiveServers(() => page.goto('/tai-khoan'));
      await clickSafely(page.getByRole('link', { name: 'Giám sát thư' }), 'Mục giám sát thư');
      await expectPath(page, '/giam-sat-thu');
      await expectText(valueOf(page, 'waiting'), String(health.queue.waiting), 'Thư chờ xử lý');
      await expectText(valueOf(page, 'failed'), String(health.pending.error_count), 'Thư lỗi');
      await expectText(
        valueOf(page, 'received'),
        String(health.last_24h.received),
        'Thư nhận trong 24 giờ',
      );
      if (health.last_24h.delay_ms.sample === 0) {
        await expectText(valueOf(page, 'delay'), 'Chưa có dữ liệu', 'Độ trễ xử lý');
      }
      await expectCount(
        page.locator('tr[data-testid^="email-health-template-"]'),
        health.templates.length,
        'Bảng theo mẫu',
      );
      for (const { id, processed_24h, queued_24h } of health.templates) {
        const cells = page.getByTestId(`email-health-template-${id}`).locator('td');
        await expectText(cells.nth(2), String(processed_24h), 'Đã xử lý');
        await expectText(cells.nth(3), String(queued_24h), 'Vào hàng đợi');
      }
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

  test('T08-09: [Bố cục] không tràn ngang, vùng bấm đủ 48px trên điện thoại', async ({
    loginWithPermissions,
    seedEmails,
    withLiveServers,
  }) => {
    await seedEmails(SEED);
    const session = await loginWithPermissions({
      permissions: ['email_template.manage', 'email.handle'],
    });
    const page = await session.context.newPage();
    for (const { width, height, mobile } of VIEWPORTS) {
      await withLiveServers(() => openHealth(page));
      await setViewportAndWaitLayout(page, width, height);
      await expectNoOverflowInPageAndDialogs(page);
      if (mobile) {
        await touchTargetsSafely(page.getByRole('main'), 'Màn giám sát thư');
      }
      await maybeCaptureScreenshot(page, `giam-sat-thu-${width}.png`);
    }
  });
});
