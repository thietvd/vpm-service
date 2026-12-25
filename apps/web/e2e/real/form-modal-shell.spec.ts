import type { Locator, Page as PwPage } from '@playwright/test';
import { expectNoOverflowInPageAndDialogs, expectSafe } from '../helpers';
import { createCustomer, isWrite, openDialogBy } from './customers.fixture';
import {
  getEquipmentViaApi,
  openEquipmentDetail,
  putBodyOfEquipment,
  putEquipmentViaApi,
} from './equipment-detail.fixture';
import { createEquipmentViaApi, setLocale } from './equipment.fixture';
import { expect, test } from './fixture';
import { createFourLevelStationTree } from './teams.fixture';
import {
  blankPages,
  clickSafely,
  expectEventually,
  expectState,
  fillField,
  inViewportSafely,
  safely,
  scrollDialogToEnd,
  setViewportAndWaitLayout,
  touchTargetsSafely,
  uniqueSuffix,
  VIEWPORTS,
} from './users.fixture';

const TEXTS = {
  vi: {
    edit: 'Sửa thiết bị',
    note: 'Ghi chú',
    save: 'Lưu',
    cancel: 'Hủy',
    latest: 'Tải bản mới',
  },
  en: {
    edit: 'Edit machine',
    note: 'Note',
    save: 'Save',
    cancel: 'Cancel',
    latest: 'Load latest version',
  },
} as const;

const button = (scope: PwPage | Locator, name: string) =>
  scope.getByRole('button', { name, exact: true });
const noticeOf = (dialog: Locator) => dialog.getByTestId('form-modal-notice');

const expectFocused = (locator: Locator, label: string) =>
  expectEventually(
    () => locator.evaluate((el) => el === document.activeElement),
    `Tiêu điểm phải ở: ${label}`,
  );

/** Ở điện thoại phần cuộn nằm cạnh hàng nút, `scrollDialogToEnd` (đi ngược từ nút Lưu) không tới. */
const scrollPhoneBodyToEnd = (dialog: Locator) =>
  safely(
    () =>
      dialog
        .locator('form > div')
        .first()
        .evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        }),
    'Không cuộn được thân hộp tới cuối',
  );

/** Chỉ thân hộp cuộn. Khung hộp mà cũng cuộn được thì thành cuộn đôi. */
async function expectSingleScroller(dialog: Locator, label: string): Promise<void> {
  const isFixed = await safely(
    () => dialog.evaluate((el) => el.scrollHeight <= el.clientHeight),
    `Không đo được khung hộp ${label}`,
  );
  expectSafe(isFixed, 'Khung hộp không được tự cuộn');
}

/** Đầu hộp phải khuất trước khi lưu, nếu không ca không chứng minh được việc cuộn. */
async function expectTopHidden(dialog: Locator): Promise<void> {
  const isHidden = await safely(
    () =>
      dialog
        .getByRole('textbox')
        .first()
        .evaluate((el) => {
          const header = el.closest('[role="dialog"]')?.querySelector('header');
          return (
            header !== null &&
            header !== undefined &&
            el.getBoundingClientRect().bottom <= header.getBoundingClientRect().bottom
          );
        }),
    'Không đo được ô đầu của hộp',
  );
  expectSafe(isHidden, 'Cuộn tới cuối thì ô đầu của hộp phải khuất');
}

/** Bấm Lưu trên bản cũ và chờ máy chủ thật trả 409. */
async function saveIntoConflict(
  page: PwPage,
  dialog: Locator,
  saveName: string,
  path: string,
): Promise<void> {
  const stale = page.waitForResponse((res) => isWrite(res.request(), 'PUT', path));
  await clickSafely(button(dialog, saveName), 'Lưu');
  expect((await stale).status(), 'Lưu trên bản cũ phải trả 409').toBe(409);
}

/** Cảnh báo không bị ép, không bị tiêu đề dính hay hàng nút của hộp che. */
async function expectNoticeFullyShown(page: PwPage, dialog: Locator, label: string): Promise<void> {
  const alert = noticeOf(dialog).getByRole('alert');
  await expectState(alert, 'visible', `Cảnh báo ${label}`);
  const isWhole = await safely(
    () => alert.evaluate((el) => el.scrollHeight <= el.clientHeight),
    `Không đo được cảnh báo ${label}`,
  );
  expectSafe(isWhole, 'Cảnh báo phải hiện trọn, không bị ép');
  await expectEventually(
    () =>
      alert.evaluate((el) => {
        const root = el.closest('[role="dialog"]');
        const header = root?.querySelector('header');
        const submit = root?.querySelector('button[type="submit"]');
        if (!header || !submit) return false;
        const box = el.getBoundingClientRect();
        return (
          box.top >= header.getBoundingClientRect().bottom - 0.5 &&
          box.bottom <= Math.min(window.innerHeight, submit.getBoundingClientRect().top) + 0.5
        );
      }),
    `Cảnh báo phải nằm giữa tiêu đề và hàng nút của hộp ${label}`,
  );
  await inViewportSafely(page, alert, `Cảnh báo ${label}`);
}

test.describe('Real API E2E — khung hộp dùng chung', () => {
  // Ca hỏng thì Playwright chụp cây ARIA của trang còn mở vào error-context.md.
  test.afterEach(async ({ browser }) => {
    await Promise.all(browser.contexts().map(blankPages));
  });

  test('KH-E1 [Bố cục]: hộp sửa thiết bị gặp 409 sau khi cuộn cuối, cảnh báo hiện trọn ở hai khổ điện thoại, vi và en', async ({
    adminSession,
    apiCall,
    withLiveServers,
  }) => {
    test.setTimeout(180_000);
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const { id } = await createEquipmentViaApi(apiCall, adminSession, {
      serial_no: `SN-${suffix}`,
      customer_id: customer.id,
      station_id: tree.level1.id,
    });
    const page = await adminSession.context.newPage();
    for (const language of ['vi', 'en'] as const) {
      const text = TEXTS[language];
      await setLocale(apiCall, adminSession, language);
      for (const { width, height } of VIEWPORTS.filter(({ mobile }) => mobile)) {
        const size = `${width}x${height} ${language}`;
        await withLiveServers(() => openEquipmentDetail(page, id));
        await setViewportAndWaitLayout(page, width, height);
        const opener = button(page, text.edit);
        const dialog = await openDialogBy(page, opener, 'Sửa thiết bị');

        const machine = await getEquipmentViaApi(apiCall, adminSession, id);
        await putEquipmentViaApi(
          apiCall,
          adminSession,
          id,
          putBodyOfEquipment(machine, { note: `Ghi chú nơi khác ${size}` }),
        );
        await fillField(dialog, text.note, 'Ghi chú đang sửa');
        await expectSingleScroller(dialog, size);
        await scrollPhoneBodyToEnd(dialog);
        await expectTopHidden(dialog);
        await saveIntoConflict(page, dialog, text.save, `/equipment/${id}`);

        await expectFocused(noticeOf(dialog), `vùng cảnh báo ${size}`);
        await expectNoticeFullyShown(page, dialog, size);
        await expectSingleScroller(dialog, size);
        const loadLatest = button(noticeOf(dialog), text.latest);
        await expectState(loadLatest, 'enabled', `Nút Tải bản mới ${size}`);
        await inViewportSafely(page, loadLatest, `Nút Tải bản mới ${size}`);
        await touchTargetsSafely(noticeOf(dialog), `Vùng cảnh báo ${size}`);
        await expectNoOverflowInPageAndDialogs(page);

        await clickSafely(button(dialog, text.cancel), 'Hủy');
        await expectState(dialog, 'hidden', 'Hộp');
        await expectFocused(opener, `nút mở hộp ${size}`);
      }
    }
    await page.close();
  });

  test('KH-E2: hộp sửa thiết bị ở 1440×900 gặp 409 sau khi cuộn cuối, cảnh báo không bị che, đóng hộp về nút Sửa', async ({
    adminSession,
    apiCall,
    withLiveServers,
  }) => {
    test.setTimeout(120_000);
    const suffix = uniqueSuffix();
    const tree = await createFourLevelStationTree(apiCall, adminSession, suffix);
    const customer = await createCustomer(apiCall, adminSession, `Khách ${suffix}`);
    const { id } = await createEquipmentViaApi(apiCall, adminSession, {
      serial_no: `SN-${suffix}`,
      customer_id: customer.id,
      station_id: tree.level1.id,
    });
    const page = await adminSession.context.newPage();
    await withLiveServers(() => openEquipmentDetail(page, id));
    await setViewportAndWaitLayout(page, 1440, 900);
    const opener = button(page, 'Sửa thiết bị');
    const dialog = await openDialogBy(page, opener, 'Sửa thiết bị');

    const machine = await getEquipmentViaApi(apiCall, adminSession, id);
    await putEquipmentViaApi(
      apiCall,
      adminSession,
      id,
      putBodyOfEquipment(machine, { note: 'Ghi chú nơi khác' }),
    );
    await fillField(dialog, 'Ghi chú', 'Ghi chú đang sửa');
    await scrollDialogToEnd(dialog);
    await expectTopHidden(dialog);
    await saveIntoConflict(page, dialog, 'Lưu', `/equipment/${id}`);

    await expectFocused(noticeOf(dialog), 'vùng cảnh báo');
    await expectNoticeFullyShown(page, dialog, '1440x900');
    await inViewportSafely(page, button(noticeOf(dialog), 'Tải bản mới'), 'Nút Tải bản mới');

    await clickSafely(button(dialog, 'Hủy'), 'Hủy');
    await expectState(dialog, 'hidden', 'Hộp');
    await expectFocused(opener, 'nút Sửa thiết bị');
    await page.close();
  });
});
