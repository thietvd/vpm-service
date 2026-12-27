import type { Browser } from '@playwright/test';
import {
  expectExactIdSet,
  expectNoOverflowInPageAndDialogs,
  expectSafe,
  expectUiIdsMatchApi,
} from '../helpers';
import {
  expect,
  test,
  type RealSession,
  type SeedEmailsInput,
  type SeedEmailsResult,
} from './fixture';
import {
  getSourceViaApi,
  listEmailsViaApi,
  MAIL,
  openMailbox,
  readMailRows,
  seedInput,
  type MailName,
} from './mailbox.fixture';
import {
  createAndLoginRoleUser,
  createStationViaApi,
  type ApiCallFn,
  type LoginSessionFn,
} from './teams.fixture';
import {
  blankPages,
  clickSafely,
  closeSafely,
  expectCount,
  expectEventually,
  expectMobileInputFont,
  expectPath,
  expectState,
  expectText,
  maybeCaptureScreenshot,
  pageKeepsText,
  pickOption,
  safely,
  setViewportAndWaitLayout,
  touchTargetsSafely,
  trackGets,
  uniqueSuffix,
  VIEWPORTS,
} from './users.fixture';

interface SetupDeps {
  browser: Browser;
  adminSession: RealSession;
  apiCall: ApiCallFn;
  loginSession: LoginSessionFn;
  seedEmails: (input: SeedEmailsInput) => Promise<SeedEmailsResult>;
}

/** Sáu thư mẫu và một điều phối viên chỉ thuộc trạm của thư `mine`. */
async function setupMailbox({
  browser,
  adminSession,
  apiCall,
  loginSession,
  seedEmails,
}: SetupDeps) {
  const suffix = uniqueSuffix();
  const [station, otherStation] = await Promise.all(
    ['Trạm Thư Một', 'Trạm Thư Hai'].map((name) =>
      createStationViaApi(apiCall, adminSession, {
        parent_id: null,
        name: `${name} ${suffix}`,
        type: 'OPT',
        province: null,
        city: null,
        active: true,
      }),
    ),
  );
  const { emails } = await seedEmails(seedInput(station!.id, otherStation!.id));
  const idOf = (name: MailName) => emails.find(({ file }) => file === MAIL[name])!.id;
  const { session } = await createAndLoginRoleUser(browser, apiCall, loginSession, adminSession, {
    username: `mail.coord.${suffix}`,
    full_name: `Điều Phối Thư ${suffix}`,
    role_codes: ['COORD'],
    station_ids: [station!.id],
    all_stations: false,
  });
  return { session, idOf };
}

test.describe('Real API E2E — EM-01 Hộp thư', () => {
  // Ca hỏng thì Playwright chụp cây ARIA của trang còn mở vào error-context.md.
  test.afterEach(async ({ browser }) => {
    await Promise.all(browser.contexts().map(blankPages));
  });

  test('T05-01: thiếu email.handle thì không có menu, vào thẳng bị chặn, không gọi API thư', async ({
    loginWithPermissions,
    withLiveServers,
  }) => {
    const { context } = await loginWithPermissions({ permissions: ['customer.view'] });
    const page = await context.newPage();
    const gets = trackGets(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    for (const path of ['/hop-thu', '/hop-thu/1']) {
      await withLiveServers(() => page.goto(path));
      await expectText(page.getByRole('heading', { level: 1 }), 'Không có quyền', 'Tiêu đề trang');
    }
    await expectState(page.getByRole('link', { name: 'Khách hàng' }), 'visible', 'Mục khách hàng');
    await expectCount(page.getByRole('link', { name: 'Hộp thư' }), 0, 'Mục hộp thư');
    expect(gets('/emails')).toBe(0);
  });

  test('T05-08: điều phối viên theo trạm thấy đúng thư, mở chi tiết và thư gốc, không thấy bảng tiền', async ({
    browser,
    adminSession,
    apiCall,
    loginSession,
    seedEmails,
    withLiveServers,
  }) => {
    const { session, idOf } = await setupMailbox({
      browser,
      adminSession,
      apiCall,
      loginSession,
      seedEmails,
    });
    try {
      const page = await session.context.newPage();
      const gets = trackGets(page);
      await page.setViewportSize({ width: 1440, height: 900 });
      await withLiveServers(() => openMailbox(page));

      await test.step('danh sách khớp API, không có thư của trạm khác', async () => {
        await expectUiIdsMatchApi(
          (pageNo) => listEmailsViaApi(apiCall, session, pageNo),
          () => readMailRows(page),
          'Thư của điều phối viên',
          { ordered: true, pageSize: 50, uiPageSize: 50 },
        );
        const { items } = await readMailRows(page);
        expectExactIdSet(
          items,
          (['mine', 'strangeStep', 'noTable', 'skipped', 'dmarcFail'] as const).map(idOf),
          'Thư đúng phạm vi trạm',
        );
      });

      await test.step('lọc trạng thái khớp API', async () => {
        await pickOption(page, page, 'Lọc theo trạng thái', 'Chờ xử lý tay');
        await expectText(page.getByTestId('mailbox-total'), 'Tổng 3 thư', 'Tổng số thư');
        await expectUiIdsMatchApi(
          (pageNo) => listEmailsViaApi(apiCall, session, pageNo, { state: 'HANG_DOI_TAY' }),
          () => readMailRows(page),
          'Thư chờ xử lý tay',
          { pageSize: 50, uiPageSize: 50 },
        );
        await clickSafely(page.getByRole('button', { name: 'Xóa bộ lọc' }), 'Xóa bộ lọc');
        await expectText(page.getByTestId('mailbox-total'), 'Tổng 5 thư', 'Tổng số thư');
      });

      const mine = idOf('mine');
      await test.step('mở chi tiết, bấm mới tải thư gốc, bảng tiền bị ẩn', async () => {
        await clickSafely(page.getByTestId(`email-row-${mine}`).getByRole('button'), 'Chi tiết');
        await expectPath(page, `/hop-thu/${mine}`);
        await expectState(page.getByTestId('email-parsed'), 'visible', 'Kết quả máy đọc');
        await expectState(page.getByTestId('email-equipment'), 'visible', 'Khối máy');
        expect(gets(`/emails/${mine}/source`)).toBe(0);

        await clickSafely(page.getByRole('button', { name: 'Xem thư gốc' }), 'Xem thư gốc');
        const content = page.getByTestId('email-source-content');
        await expectState(content, 'visible', 'Thư gốc');
        expect(gets(`/emails/${mine}/source`)).toBe(1);
        const { blocks } = await getSourceViaApi(apiCall, session, mine);
        const countOf = (kind: string) => blocks.filter((block) => block.kind === kind).length;
        expectSafe(
          countOf('table') > 0 && countOf('hidden_table') > 0,
          'Thư mẫu phải có cả bảng hiện và bảng ẩn',
        );
        await expectCount(content.getByRole('table'), countOf('table'), 'Bảng trong thư gốc');
        await expectCount(
          content.getByText(/^Đã ẩn một bảng \(\d+ dòng\)$/),
          countOf('hidden_table'),
          'Lời báo bảng bị ẩn',
        );
        await expectEventually(
          async () => !(await pageKeepsText(page, 'TOTAL CASH')),
          'Trang không được có bảng tiền',
        );
      });

      await test.step('thư của trạm khác thì báo không tìm thấy', async () => {
        await withLiveServers(() => page.goto(`/hop-thu/${idOf('otherStation')}`));
        await expectState(page.getByRole('button', { name: 'Thử lại' }), 'visible', 'Nút thử lại');
        await expectCount(page.getByTestId('email-header'), 0, 'Đầu trang của thư');
      });

      await test.step('id sai thì là trang không tồn tại', async () => {
        for (const id of ['0', 'abc']) {
          await withLiveServers(() => page.goto(`/hop-thu/${id}`));
          await expectText(
            page.getByRole('heading', { level: 1 }),
            'Không tìm thấy trang',
            'Tiêu đề trang',
          );
        }
      });
    } finally {
      await closeSafely(session.context);
    }
  });

  test('T05-09: [Bố cục] hai màn không tràn ngang, vùng bấm đủ 48px trên điện thoại', async ({
    browser,
    adminSession,
    apiCall,
    loginSession,
    seedEmails,
    withLiveServers,
  }) => {
    const { session, idOf } = await setupMailbox({
      browser,
      adminSession,
      apiCall,
      loginSession,
      seedEmails,
    });
    try {
      const page = await session.context.newPage();
      const main = page.getByRole('main');
      for (const { width, height, mobile } of VIEWPORTS) {
        await withLiveServers(() => openMailbox(page));
        await setViewportAndWaitLayout(page, width, height);
        await expectCount(page.locator('[data-testid^="email-row-"]'), 5, 'Dòng thư');
        await expectNoOverflowInPageAndDialogs(page);
        if (mobile) {
          await touchTargetsSafely(main, 'Hộp thư');
          await expectMobileInputFont(main);
        }
        await maybeCaptureScreenshot(page, `hop-thu-${width}.png`);

        await withLiveServers(() => page.goto(`/hop-thu/${idOf('mine')}`));
        await clickSafely(page.getByRole('button', { name: 'Xem thư gốc' }), 'Xem thư gốc');
        await expectState(page.getByTestId('email-source-content'), 'visible', 'Thư gốc');
        await expectNoOverflowInPageAndDialogs(page);
        if (mobile) {
          await touchTargetsSafely(main, 'Chi tiết thư');
        }
        await maybeCaptureScreenshot(page, `chi-tiet-thu-goc-${width}.png`);
        await safely(
          () =>
            page
              .getByRole('heading', { level: 1 })
              .evaluate((el) => el.scrollIntoView(false), undefined, { timeout: 5_000 }),
          'Không cuộn được về đầu trang chi tiết',
        );
        await maybeCaptureScreenshot(page, `chi-tiet-${width}.png`);
      }
    } finally {
      await closeSafely(session.context);
    }
  });
});
