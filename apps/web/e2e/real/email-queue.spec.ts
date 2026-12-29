import type { Page as PwPage } from '@playwright/test';
import {
  expectExactIdSet,
  expectNoOverflowInPageAndDialogs,
  expectUiIdsMatchApi,
} from '../helpers';
import {
  actionButton,
  backToQueue,
  expectTabCount,
  listQueueViaApi,
  openActionDialog,
  openQueue,
  openQueuedMail,
  queueTab,
  readQueueRows,
  RERUN_TERMINAL_NO,
  setupQueue,
  type QueueTab,
} from './email-queue.fixture';
import { createEquipmentViaApi } from './equipment.fixture';
import { expect, test, type RealSession } from './fixture';
import type { ApiCallFn } from './teams.fixture';
import {
  blankPages,
  clickSafely,
  closeSafely,
  expectCount,
  expectEventually,
  expectMobileInputFont,
  expectState,
  expectText,
  fillField,
  inViewportSafely,
  maybeCaptureScreenshot,
  readInputValue,
  safely,
  scrollDialogToEnd,
  setViewportAndWaitLayout,
  touchTargetsSafely,
  VIEWPORTS,
} from './users.fixture';

const DESKTOP = { width: 1440, height: 900 };

/** Thẻ đang mở phải có đúng các thư này, và khớp API từng thư, đúng thứ tự. */
async function expectTab(
  page: PwPage,
  apiCall: ApiCallFn,
  session: RealSession,
  tab: QueueTab,
  ids: number[],
) {
  await expectTabCount(page, tab, ids.length);
  await expectCount(page.locator('[data-testid^="email-row-"]'), ids.length, 'Dòng thư');
  await expectUiIdsMatchApi(
    (pageNo) => listQueueViaApi(apiCall, session, tab, pageNo),
    () => readQueueRows(page, tab),
    `Thẻ ${tab}`,
    { ordered: true, pageSize: 50, uiPageSize: 50 },
  );
  expectExactIdSet((await readQueueRows(page, tab)).items, ids, `Thư ở thẻ ${tab}`);
}

test.describe('Real API E2E — EM-02 Hàng đợi thư', () => {
  // Ca hỏng thì Playwright chụp cây ARIA của trang còn mở vào error-context.md.
  test.afterEach(async ({ browser }) => {
    await Promise.all(browser.contexts().map(blankPages));
  });

  test('T06-10: chọn máy thì thư sang thẻ Đã sửa, dùng lại bản máy đọc thì về Chờ xử lý', async ({
    browser,
    adminSession,
    apiCall,
    loginSession,
    seedEmails,
    withLiveServers,
  }) => {
    const { suffix, stationId, customerId, sessions, idOf } = await setupQueue({
      browser,
      adminSession,
      apiCall,
      loginSession,
      seedEmails,
    });
    const session = sessions[0]!;
    try {
      const device = await createEquipmentViaApi(apiCall, adminSession, {
        serial_no: `SN-HD-${suffix}`,
        terminal_no: null,
        customer_id: customerId,
        station_id: stationId,
      });
      const mail = idOf('toPick');
      const others = (['toRerun', 'toIgnore', 'noTable'] as const).map(idOf);
      const page = await session.context.newPage();
      await page.setViewportSize(DESKTOP);
      await withLiveServers(() => openQueue(page));
      await expectTab(page, apiCall, session, 'waiting', [mail, ...others]);

      await test.step('tìm máy theo S/N, chọn, lưu', async () => {
        await openQueuedMail(page, mail);
        const dialog = await openActionDialog(page, 'Sửa gợi ý');
        await clickSafely(dialog.getByRole('radio', { name: 'S/N', exact: true }), 'S/N');
        await fillField(dialog, 'Mã cần tìm', device.serial_no);
        await clickSafely(dialog.getByRole('button', { name: 'Tìm máy', exact: true }), 'Tìm máy');
        const row = dialog.getByTestId(`picker-row-${device.id}`);
        await expectState(row, 'visible', 'Máy tìm được');
        await expectCount(dialog.locator('[data-testid^="picker-row-"]'), 1, 'Kết quả tìm máy');
        await clickSafely(row.getByRole('button'), 'Chọn máy');
        await clickSafely(dialog.getByRole('button', { name: 'Lưu', exact: true }), 'Lưu');
        await expectState(dialog, 'hidden', 'Hộp');
        await expectState(page.getByTestId('email-manual'), 'visible', 'Khối bản sửa');
      });

      await test.step('hai thẻ khớp API', async () => {
        await backToQueue(page);
        await expectTab(page, apiCall, session, 'waiting', others);
        await clickSafely(queueTab(page, 'handled'), 'Đã sửa');
        await expectTab(page, apiCall, session, 'handled', [mail]);
      });

      await test.step('dùng lại bản máy đọc thì về Chờ xử lý, quay lại đúng thẻ', async () => {
        await openQueuedMail(page, mail);
        const dialog = await openActionDialog(page, 'Sửa gợi ý');
        await clickSafely(
          dialog.getByRole('button', { name: 'Dùng lại bản máy đọc' }),
          'Dùng lại bản máy đọc',
        );
        await clickSafely(dialog.getByRole('button', { name: 'Lưu', exact: true }), 'Lưu');
        await expectState(dialog, 'hidden', 'Hộp');
        // Lưu xong thì trang trống rồi tải lại, nên phải chờ có bản mới mới đếm khối đã mất.
        await expectState(page.getByTestId('email-actions'), 'visible', 'Ba nút thao tác');
        await expectCount(page.getByTestId('email-manual'), 0, 'Khối bản sửa');
        await backToQueue(page);
        await expectTab(page, apiCall, session, 'handled', []);
        await clickSafely(queueTab(page, 'waiting'), 'Chờ xử lý');
        await expectTab(page, apiCall, session, 'waiting', [mail, ...others]);
      });
    } finally {
      await closeSafely(session.context);
    }
  });

  test('T06-11: thêm máy đúng mã rồi chạy lại; bỏ qua một thư có ghi chú', async ({
    browser,
    adminSession,
    apiCall,
    loginSession,
    seedEmails,
    withLiveServers,
  }) => {
    const { suffix, stationId, customerId, sessions, idOf } = await setupQueue({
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
      await withLiveServers(() => openQueue(page));
      await expectTabCount(page, 'waiting', 4);

      await test.step('chạy lại khi chưa có máy thì vẫn cần xử lý tay', async () => {
        await openQueuedMail(page, idOf('toRerun'));
        await clickSafely(actionButton(page, 'Chạy lại'), 'Chạy lại');
        await expectState(
          page.getByText('Vẫn cần xử lý tay. Lý do: Không tìm thấy máy.'),
          'visible',
          'Kết quả chạy lại',
        );
      });

      await test.step('có máy đúng mã thì chạy lại xong và hết ở hàng đợi', async () => {
        await createEquipmentViaApi(apiCall, adminSession, {
          serial_no: `SN-HD-${suffix}`,
          terminal_no: RERUN_TERMINAL_NO,
          customer_id: customerId,
          station_id: stationId,
        });
        await clickSafely(actionButton(page, 'Chạy lại'), 'Chạy lại');
        await expectState(page.getByText('Đã phân tích xong.'), 'visible', 'Kết quả chạy lại');
        await backToQueue(page);
        await expectTab(
          page,
          apiCall,
          session,
          'waiting',
          (['toPick', 'toIgnore', 'noTable'] as const).map(idOf),
        );
        await clickSafely(queueTab(page, 'handled'), 'Đã sửa');
        await expectTab(page, apiCall, session, 'handled', []);
        await clickSafely(queueTab(page, 'waiting'), 'Chờ xử lý');
        await expectTabCount(page, 'waiting', 3);
      });

      await test.step('bỏ qua thì hiện khối đã bỏ qua, không còn nút', async () => {
        await openQueuedMail(page, idOf('toIgnore'));
        const dialog = await openActionDialog(page, 'Bỏ qua');
        const note = 'Thư thử của ca kiểm';
        await fillField(dialog, 'Ghi chú', note);
        await clickSafely(dialog.getByRole('button', { name: 'Bỏ qua', exact: true }), 'Bỏ qua');
        await expectState(dialog, 'hidden', 'Hộp');
        const ignored = page.getByTestId('email-ignored');
        await expectState(ignored.getByText(note, { exact: true }), 'visible', 'Ghi chú đã lưu');
        await expectCount(page.getByTestId('email-actions'), 0, 'Ba nút thao tác');
        await backToQueue(page);
        await expectTab(page, apiCall, session, 'waiting', [idOf('toPick'), idOf('noTable')]);
      });
    } finally {
      await closeSafely(session.context);
    }
  });

  test('T06-12: hai người cùng sửa một thư thì người sau thấy cảnh báo, nháp còn', async ({
    browser,
    adminSession,
    apiCall,
    loginSession,
    seedEmails,
    withLiveServers,
  }) => {
    const { sessions, idOf } = await setupQueue(
      { browser, adminSession, apiCall, loginSession, seedEmails },
      2,
    );
    try {
      const openEdit = async (session: RealSession) => {
        const page = await session.context.newPage();
        await page.setViewportSize(DESKTOP);
        await withLiveServers(() => openQueue(page));
        await openQueuedMail(page, idOf('toPick'));
        return { page, dialog: await openActionDialog(page, 'Sửa gợi ý') };
      };
      const first = await openEdit(sessions[0]!);
      const second = await openEdit(sessions[1]!);
      const reference = 'Mã sự cố';

      await fillField(first.dialog, reference, 'INC-NGUOI-MOT');
      await clickSafely(first.dialog.getByRole('button', { name: 'Lưu', exact: true }), 'Lưu');
      await expectState(first.dialog, 'hidden', 'Hộp của người thứ nhất');

      const input = second.dialog.getByRole('textbox', { name: reference, exact: true });
      const save = second.dialog.getByRole('button', { name: 'Lưu', exact: true });
      const loadLatest = second.dialog.getByRole('button', { name: 'Tải bản mới' });
      await fillField(second.dialog, reference, 'INC-NGUOI-HAI');
      await clickSafely(save, 'Lưu');
      await expectState(
        second.dialog
          .getByRole('alert')
          .filter({ hasText: 'Dữ liệu này vừa được thay đổi ở nơi khác, nên chưa lưu.' }),
        'visible',
        'Câu báo xung đột',
      );
      await expectState(loadLatest, 'enabled', 'Nút tải bản mới');
      await expectEventually(
        async () => (await readInputValue(input, reference)) === 'INC-NGUOI-HAI',
        'Nháp của người thứ hai phải còn',
      );
      await expectState(save, 'disabled', 'Nút Lưu');

      await clickSafely(loadLatest, 'Tải bản mới');
      await expectEventually(
        async () => (await readInputValue(input, reference)) === 'INC-NGUOI-MOT',
        'Nháp phải theo bản của người thứ nhất',
      );
      await fillField(second.dialog, reference, 'INC-NGUOI-HAI');
      await clickSafely(save, 'Lưu');
      await expectState(second.dialog, 'hidden', 'Hộp của người thứ hai');
    } finally {
      for (const { context } of sessions) {
        await closeSafely(context);
      }
    }
  });

  test('T06-14: [Bố cục] hàng đợi, chi tiết và hai hộp không tràn, vùng bấm đủ, nút gửi không bị che', async ({
    browser,
    adminSession,
    apiCall,
    loginSession,
    seedEmails,
    withLiveServers,
  }) => {
    const { suffix, stationId, customerId, sessions, idOf } = await setupQueue({
      browser,
      adminSession,
      apiCall,
      loginSession,
      seedEmails,
    });
    const session = sessions[0]!;
    try {
      // Có máy đúng mã để lần tìm sẵn ra một dòng. Thư vẫn ở hàng đợi vì chưa chạy lại.
      await createEquipmentViaApi(apiCall, adminSession, {
        serial_no: `SN-HD-${suffix}`,
        terminal_no: '00900002',
        customer_id: customerId,
        station_id: stationId,
      });
      const page = await session.context.newPage();
      const main = page.getByRole('main');
      for (const { width, height, mobile } of VIEWPORTS) {
        await withLiveServers(() => openQueue(page));
        await setViewportAndWaitLayout(page, width, height);
        await expectTabCount(page, 'waiting', 4);
        await expectCount(page.locator('[data-testid^="email-row-"]'), 4, 'Dòng thư');
        await expectText(
          page.getByRole('alert'),
          'Có thư chờ quá 15 phút làm việc. Mở thẻ Chờ xử lý và bỏ lọc để xem thư chờ lâu nhất.',
          'Cảnh báo hàng đợi',
        );
        await expectNoOverflowInPageAndDialogs(page);
        if (mobile) {
          await touchTargetsSafely(main, 'Hàng đợi thư');
          await expectMobileInputFont(main);
        }
        await maybeCaptureScreenshot(page, `hang-doi-${width}.png`);

        await openQueuedMail(page, idOf('toPick'));
        await expectNoOverflowInPageAndDialogs(page);
        if (mobile) {
          await touchTargetsSafely(main, 'Chi tiết thư có thao tác');
        }
        await maybeCaptureScreenshot(page, `chi-tiet-thao-tac-${width}.png`);

        for (const { name, submit, lastField, file } of [
          { name: 'Sửa gợi ý', submit: 'Lưu', lastField: 'Mô tả lỗi', file: 'sua-goi-y' },
          { name: 'Bỏ qua', submit: 'Bỏ qua', lastField: 'Ghi chú', file: 'bo-qua' },
        ]) {
          const dialog = await openActionDialog(page, name);
          if (submit === 'Lưu') {
            await expectCount(dialog.locator('[data-testid^="picker-row-"]'), 1, 'Máy tìm sẵn');
          }
          const submitButton = dialog.getByRole('button', { name: submit, exact: true });
          await expectNoOverflowInPageAndDialogs(page);
          // Ở máy tính cả hộp cuộn, nên nút gửi chỉ phải thấy ngay ở điện thoại.
          if (mobile) {
            await inViewportSafely(page, submitButton, submit);
            await touchTargetsSafely(dialog, `Hộp ${name}`);
            await expectMobileInputFont(dialog);
          }
          await maybeCaptureScreenshot(page, `hop-${file}-${width}.png`);
          await scrollDialogToEnd(dialog);
          // Trên điện thoại vùng cuộn nằm cạnh chân hộp, nên phải tự đưa ô cuối vào vùng nhìn.
          const last = dialog.getByRole('textbox', { name: lastField, exact: true });
          await safely(async () => {
            await last.scrollIntoViewIfNeeded();
            // Tính cả phần bị vùng cuộn hoặc chân hộp cắt mất.
            await expect(last).toBeInViewport({ ratio: 0.99 });
          }, `Phải thấy trọn ô cuối: ${lastField}`);
          await inViewportSafely(page, submitButton, submit);
          await maybeCaptureScreenshot(page, `hop-${file}-cuoi-${width}.png`);
          await clickSafely(dialog.getByRole('button', { name: 'Hủy', exact: true }), 'Hủy');
          await expectState(dialog, 'hidden', 'Hộp');
        }
      }
    } finally {
      await closeSafely(session.context);
    }
  });
});
