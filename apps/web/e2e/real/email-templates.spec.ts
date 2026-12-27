import type { Locator, Page as PwPage } from '@playwright/test';
import type { EmailTemplateDto } from '@vpm/shared';
import { expectNoOverflowInPageAndDialogs, expectSafe } from '../helpers';
import { expect, fillSecret, readJson, test, type RealSession } from './fixture';
import { MAIL } from './mailbox.fixture';
import type { ApiCallFn } from './teams.fixture';
import {
  blankPages,
  clickSafely,
  expectCount,
  expectEventually,
  expectMobileInputFont,
  expectPath,
  expectState,
  expectText,
  fillField,
  maybeCaptureScreenshot,
  readInputValue,
  setCheckedSafely,
  setViewportAndWaitLayout,
  touchTargetsSafely,
  trackGets,
  VIEWPORTS,
  waitModalReady,
} from './users.fixture';

const HOURS = 'Khoảng tính cảnh báo lặp (giờ)';

async function listTemplates(
  apiCall: ApiCallFn,
  session: RealSession,
): Promise<EmailTemplateDto[]> {
  const res = await apiCall(session, 'GET', '/emails/templates');
  expect(res.status(), 'GET /emails/templates phải trả 200').toBe(200);
  return readJson<EmailTemplateDto[]>(res, 'GET /emails/templates');
}

const button = (scope: PwPage | Locator, name: string) =>
  scope.getByRole('button', { name, exact: true });

async function openTemplate(page: PwPage, id: number): Promise<void> {
  await page.goto(`/mau-email/${id}`);
  await expectState(page.getByTestId('email-template-header'), 'visible', 'Đầu trang của mẫu');
}

async function openDialog(page: PwPage, name: string): Promise<Locator> {
  await clickSafely(button(page, name), name);
  const dialog = page.getByRole('dialog');
  await waitModalReady(dialog);
  return dialog;
}

/** Chờ hiệu ứng đổi màu chạy xong, để ảnh đúng với trạng thái cuối. */
async function waitAnimations(container: Locator): Promise<void> {
  await expectEventually(
    () => container.evaluate((el) => el.getAnimations({ subtree: true }).length === 0),
    'Hiệu ứng phải chạy xong',
  );
}

/** Đổi chế độ rồi chờ mẫu tải lại xong. */
async function changeMode(page: PwPage, label: string): Promise<void> {
  const dialog = await openDialog(page, 'Đổi chế độ');
  await setCheckedSafely(dialog.getByRole('radio', { name: label, exact: true }), true, label);
  await clickSafely(button(dialog, 'Lưu chế độ'), 'Lưu chế độ');
  await expectCount(page.getByRole('dialog'), 0, 'Hộp chế độ');
  await expectText(page.getByTestId('email-template-mode'), label, 'Nhãn chế độ');
  await expectState(button(page, 'Đổi chế độ'), 'enabled', 'Nút đổi chế độ');
}

async function fillRange(dialog: Locator): Promise<void> {
  await fillSecret(dialog.getByLabel('Từ ngày', { exact: true }), '2026-12-01', 'Từ ngày');
  await fillSecret(dialog.getByLabel('Đến ngày', { exact: true }), '2026-12-27', 'Đến ngày');
}

test.describe('Real API E2E — EM-04 Mẫu email', () => {
  // Ca hỏng thì Playwright chụp cây ARIA của trang còn mở vào error-context.md.
  test.afterEach(async ({ browser }) => {
    await Promise.all(browser.contexts().map(blankPages));
  });

  test('T07-01: thiếu email_template.manage thì không có menu, vào thẳng bị chặn, không gọi API mẫu', async ({
    loginWithPermissions,
    withLiveServers,
  }) => {
    const { context } = await loginWithPermissions({
      permissions: ['email.handle', 'customer.view'],
    });
    const page = await context.newPage();
    const gets = trackGets(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    for (const path of ['/mau-email', '/mau-email/1']) {
      await withLiveServers(() => page.goto(path));
      await expectText(page.getByRole('heading', { level: 1 }), 'Không có quyền', 'Tiêu đề trang');
    }
    await expectState(page.getByRole('link', { name: 'Hộp thư' }), 'visible', 'Mục hộp thư');
    await expectCount(page.getByRole('link', { name: 'Mẫu email' }), 0, 'Mục mẫu email');
    expect(gets('/emails/templates')).toBe(0);
  });

  test('T07-09: đổi chế độ hai lần, sửa khoảng lặp, tải lại trang vẫn đúng; chạy lại thư báo 503', async ({
    loginWithPermissions,
    apiCall,
    seedEmails,
    withLiveServers,
  }) => {
    await seedEmails({ files: [MAIL.noTable], equipment: [] });
    const session = await loginWithPermissions({ permissions: ['email_template.manage'] });
    const [before] = await listTemplates(apiCall, session);
    expectSafe(before?.mode === 'CHAY_THU', 'Mẫu có sẵn phải đang chạy thử');
    const { id, version } = before!;
    const page = await session.context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });

    await test.step('chỉ có email_template.manage vẫn mở được từ menu', async () => {
      await withLiveServers(() => page.goto('/tai-khoan'));
      await clickSafely(page.getByRole('link', { name: 'Mẫu email' }), 'Mục mẫu email');
      await clickSafely(page.getByTestId(`email-template-row-${id}`).getByRole('button'), 'Mở mẫu');
      await expectPath(page, `/mau-email/${id}`);
      await expectState(page.getByTestId('email-template-header'), 'visible', 'Đầu trang của mẫu');
    });

    await test.step('tắt rồi bật lại thì gợi ý chạy lại thư', async () => {
      await changeMode(page, 'Tắt');
      await changeMode(page, 'Chạy thử');
      await expectState(button(page, 'Chọn ngày để chạy lại'), 'visible', 'Nút gợi ý');
    });

    const hours = String(before!.definition.options.repeat_window_hours + 1);
    await test.step('sửa khoảng lặp, tải lại trang vẫn đúng, phiên bản tăng 3', async () => {
      await fillField(page, HOURS, hours);
      await clickSafely(button(page, 'Lưu mẫu'), 'Lưu mẫu');
      await expectState(page.getByText('Đã lưu mẫu email.'), 'visible', 'Lời báo đã lưu');
      // Lời báo hiện ngay khi lưu xong, còn các nút chỉ mở khi mẫu đã tải lại.
      await expectState(button(page, 'Đổi chế độ'), 'enabled', 'Nút đổi chế độ');
      await withLiveServers(() => openTemplate(page, id));
      const field = page.getByRole('textbox', { name: HOURS, exact: true });
      expect(await readInputValue(field, HOURS)).toBe(hours);
      await expectText(page.getByTestId('email-template-mode'), 'Chạy thử', 'Nhãn chế độ');
      const after = (await listTemplates(apiCall, session)).find((item) => item.id === id);
      expect(after?.version).toBe(version + 3);
      expect(after?.mode).toBe('CHAY_THU');
      expect(after?.definition.options.repeat_window_hours).toBe(Number(hours));
      await expectState(
        page.getByTestId('email-template-header').getByText(String(version + 3), { exact: true }),
        'visible',
        'Phiên bản mới',
      );
    });

    await test.step('không có tiến trình nền thì báo câu riêng, hộp còn', async () => {
      const dialog = await openDialog(page, 'Chạy lại thư');
      await fillRange(dialog);
      await clickSafely(button(dialog, 'Chạy lại thư'), 'Chạy lại thư');
      await clickSafely(button(dialog, 'Xác nhận chạy lại'), 'Xác nhận chạy lại');
      await expectState(
        dialog.getByText('Chưa gửi được việc cho tiến trình xử lý thư.'),
        'visible',
        'Câu báo tiến trình xử lý thư',
      );
    });

    await test.step('id sai thì là trang không tồn tại', async () => {
      for (const wrong of ['0', 'abc']) {
        await withLiveServers(() => page.goto(`/mau-email/${wrong}`));
        await expectText(
          page.getByRole('heading', { level: 1 }),
          'Không tìm thấy trang',
          'Tiêu đề trang',
        );
      }
    });
  });

  test('T07-10: [Bố cục] hai màn và hai hộp không tràn ngang, vùng bấm đủ 48px trên điện thoại', async ({
    loginWithPermissions,
    apiCall,
    seedEmails,
    withLiveServers,
  }) => {
    await seedEmails({ files: [MAIL.noTable], equipment: [] });
    const session = await loginWithPermissions({ permissions: ['email_template.manage'] });
    const { id } = (await listTemplates(apiCall, session))[0]!;
    const page = await session.context.newPage();
    const main = page.getByRole('main');

    for (const { width, height, mobile } of VIEWPORTS) {
      const check = async (container: Locator, name: string, label: string) => {
        await expectNoOverflowInPageAndDialogs(page);
        if (mobile) {
          await touchTargetsSafely(container, label);
        }
        await maybeCaptureScreenshot(page, `${name}-${width}.png`);
      };

      await withLiveServers(() => page.goto('/mau-email'));
      await setViewportAndWaitLayout(page, width, height);
      await expectState(page.getByTestId(`email-template-row-${id}`), 'visible', 'Dòng mẫu');
      await check(main, 'danh-sach', 'Danh sách mẫu');

      await withLiveServers(() => openTemplate(page, id));
      // Thêm một dòng để cả nút xóa dòng và nút lưu đều đang bấm được.
      await clickSafely(button(page, 'Thêm người gửi'), 'Thêm người gửi');
      await expectState(button(page, 'Xóa địa chỉ người gửi 2'), 'enabled', 'Nút xóa dòng');
      await check(main, 'chi-tiet', 'Chi tiết mẫu');
      if (mobile) {
        await expectMobileInputFont(main);
      }
      await clickSafely(button(page, 'Bỏ thay đổi'), 'Bỏ thay đổi');

      const modeDialog = await openDialog(page, 'Đổi chế độ');
      await setCheckedSafely(
        modeDialog.getByRole('radio', { name: 'Tắt', exact: true }),
        true,
        'Tắt',
      );
      await waitAnimations(modeDialog);
      for (const [label, state] of [
        ['Tắt', 'checked'],
        ['Chạy thử', 'unchecked'],
      ] as const) {
        await expectState(
          modeDialog.getByRole('radio', { name: label, exact: true }),
          state,
          `Lựa chọn ${label}`,
        );
      }
      await check(modeDialog, 'hop-che-do', 'Hộp chế độ');
      await clickSafely(button(modeDialog, 'Hủy'), 'Hủy');
      await expectCount(page.getByRole('dialog'), 0, 'Hộp chế độ');

      const rerunDialog = await openDialog(page, 'Chạy lại thư');
      await fillRange(rerunDialog);
      await check(rerunDialog, 'hop-chay-lai', 'Hộp chạy lại');
      await clickSafely(button(rerunDialog, 'Chạy lại thư'), 'Chạy lại thư');
      await expectState(button(rerunDialog, 'Xác nhận chạy lại'), 'enabled', 'Nút xác nhận');
      await check(rerunDialog, 'hop-chay-lai-xac-nhan', 'Bước xác nhận');
      await expectEventually(
        async () => (await rerunDialog.getByTestId('reprocess-confirm').count()) === 1,
        'Phải đang ở bước xác nhận',
      );
      await clickSafely(button(rerunDialog, 'Hủy'), 'Hủy');
      await expectCount(page.getByRole('dialog'), 0, 'Hộp chạy lại');
    }
  });
});
