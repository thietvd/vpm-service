import { expect, test, type Page } from '@playwright/test';
import {
  DEMO_TICKET_IDS,
  demoTicketNo,
  expectNoHorizontalScroll,
  expectTouchTarget,
  loginAs,
  resetDemo,
  switchRole,
} from './helpers';

const FIXED_TIME = '2026-12-14T15:00:00+07:00';

async function drawSignatureOnCanvas(page: Page): Promise<void> {
  const canvas = page.getByLabel('Khung vẽ chữ ký tay');
  await expect(canvas).toBeVisible();
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  if (!box) {
    return;
  }

  await page.mouse.move(box.x + box.width * 0.15, box.y + box.height * 0.35);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.65, { steps: 6 });
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.3, { steps: 6 });
  await page.mouse.up();
}

test.describe('Approval & Bank Signing (TK-08, TK-09, TK-10)', () => {
  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(new Date(FIXED_TIME));
  });

  test('COORD approves B_APPROVAL with satisfaction 4 -> SUCCESS and checks 1280x800 & 1440x900', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await loginAs(page, 'dieuphoi.mb');
    await resetDemo(page);

    const ticketNo = await demoTicketNo(page, 'B_APPROVAL');

    await page.goto('/cho-duyet');
    await expect(page).toHaveTitle('Chờ duyệt – VPM Service');
    await expectNoHorizontalScroll(page);

    const row = page.locator(`[data-approval-ticket="${ticketNo}"]`);
    await expect(row).toBeVisible();
    await row.getByRole('link', { name: 'Xem duyệt' }).click();

    await expect(page).toHaveURL(new RegExp(`/cho-duyet/${DEMO_TICKET_IDS.B_APPROVAL}$`));
    await expect(page).toHaveTitle('Chi tiết duyệt – VPM Service');
    await expect(page.getByText(ticketNo).first()).toBeVisible();
    await expectNoHorizontalScroll(page);

    // Check 1440x900 as well
    await page.setViewportSize({ width: 1440, height: 900 });
    await expectNoHorizontalScroll(page);

    // Open approve modal
    await page.getByTestId('approval-approve-btn').click();
    const modal = page.getByRole('dialog');
    await expect(modal).toBeVisible();

    await modal.getByLabel('Mức hài lòng').click();
    await page.getByRole('option', { name: '4 – Kém' }).click();
    await modal.getByLabel('Nhận xét duyệt').fill('Đã kiểm tra đủ chữ ký hiện trường.');
    await modal.getByRole('button', { name: 'Xác nhận duyệt' }).click();

    await expect(modal).toBeHidden();
    await expect(page.getByTestId('ticket-detail-header')).toContainText('Hoàn thành');

    const notice = page.getByTestId('next-step-notice');
    await expect(notice).toBeVisible();
    await expect(notice).toContainText('Đã hoàn thành');
    await expect(page.getByTestId('next-step-switch-button')).toHaveCount(0);
  });

  test('COORD saves internal review on A_APPROVAL_1 -> switches to nganhang.a -> signs without extra GET detail', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await loginAs(page, 'dieuphoi.mb');
    await resetDemo(page);

    const ticketNo = await demoTicketNo(page, 'A_APPROVAL_1');
    const internalNote = 'Ghi chú nội bộ chỉ điều phối thấy';

    await page.goto(`/cho-duyet/${DEMO_TICKET_IDS.A_APPROVAL_1}`);
    await expect(page.getByText(ticketNo).first()).toBeVisible();

    // BOTH stage: no approve button, shows waiting bank notice + internal review form
    await expect(page.getByTestId('approval-approve-btn')).toHaveCount(0);
    await expect(page.getByText('Chờ ngân hàng ký xác nhận')).toBeVisible();

    await page.getByLabel('Nhận xét nội bộ').fill(internalNote);
    await page.getByTestId('approval-save-review-btn').click();

    await expect(page.getByTestId('ticket-detail-header')).toContainText('Chờ duyệt');
    const notice = page.getByTestId('next-step-notice');
    await expect(notice).toBeVisible();
    const switchBtn = page.getByTestId('next-step-switch-button');
    await expect(switchBtn).toContainText('Người ký Ngân hàng A');

    // Switch to mobile viewport for TK-10
    await page.setViewportSize({ width: 390, height: 844 });
    await switchBtn.click();

    await expect(page).toHaveURL(new RegExp(`/ky-xac-nhan/${DEMO_TICKET_IDS.A_APPROVAL_1}$`));
    await expect(page).toHaveTitle('Chi tiết ký xác nhận – VPM Service');
    await expect(page.getByText(ticketNo).first()).toBeVisible();
    // Internal review comment must NOT appear in bank view
    await expect(page.getByText(internalNote)).toHaveCount(0);
    await expectNoHorizontalScroll(page);

    // Check 360x740 mobile viewport too
    await page.setViewportSize({ width: 360, height: 740 });
    await expectNoHorizontalScroll(page);
    await page.setViewportSize({ width: 390, height: 844 });

    // Track GET /api/v1/tickets/1 after signing starts
    let signSubmitted = false;
    let getDetailAfterSign = 0;
    page.on('request', (req) => {
      if (
        signSubmitted &&
        req.method() === 'GET' &&
        new URL(req.url()).pathname === `/api/v1/tickets/${DEMO_TICKET_IDS.A_APPROVAL_1}`
      ) {
        getDetailAfterSign += 1;
      }
    });

    await page.getByLabel('Họ tên người ký').fill('Cán bộ Ngân hàng A');
    await page.getByLabel('Chức vụ').fill('Trưởng phòng vận hành');
    const openSignBtn = page.getByTestId('bank-sign-open-btn');
    await expectTouchTarget(openSignBtn, 48);
    await openSignBtn.click();

    const signModal = page.getByRole('dialog');
    await expect(signModal).toBeVisible();
    await expect(signModal.getByTestId('signature-demo-hint')).toBeVisible();
    await drawSignatureOnCanvas(page);

    signSubmitted = true;
    await signModal.getByRole('button', { name: 'Xong' }).click();

    await expect(signModal).toBeHidden();
    await expect(page.getByTestId('bank-sign-result')).toContainText('Hoàn thành');

    const doneNotice = page.getByTestId('next-step-notice');
    await expect(doneNotice).toBeVisible();
    await expect(doneNotice).toContainText('Đã hoàn thành');
    await expect(page.getByTestId('next-step-switch-button')).toHaveCount(0);

    // Wait briefly to confirm no stray GET detail fires
    await page.waitForTimeout(300);
    expect(getDetailAfterSign).toBe(0);
  });

  test('nganhang.a rejects A_APPROVAL_2 without reason -> switches to ktv.mb2 -> resubmits without re-signing', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await loginAs(page, 'dieuphoi.mb');
    await resetDemo(page);

    const ticketNo = await demoTicketNo(page, 'A_APPROVAL_2');

    await switchRole(page, 'nganhang.a');
    await expect(page).toHaveTitle('Ký xác nhận – VPM Service');
    await expectNoHorizontalScroll(page);

    const card = page.locator(`[data-ticket-no="${ticketNo}"]`);
    await expect(card).toBeVisible();
    await card.click();

    await expect(page).toHaveURL(new RegExp(`/ky-xac-nhan/${DEMO_TICKET_IDS.A_APPROVAL_2}$`));
    await expect(page.getByText(ticketNo).first()).toBeVisible();

    let rejectSubmitted = false;
    let getDetailAfterReject = 0;
    page.on('request', (req) => {
      if (
        rejectSubmitted &&
        req.method() === 'GET' &&
        new URL(req.url()).pathname === `/api/v1/tickets/${DEMO_TICKET_IDS.A_APPROVAL_2}`
      ) {
        getDetailAfterReject += 1;
      }
    });

    const rejectBtn = page.getByTestId('bank-reject-open-btn');
    await expectTouchTarget(rejectBtn, 48);
    await rejectBtn.click();

    const modal = page.getByRole('dialog');
    await expect(modal).toBeVisible();
    rejectSubmitted = true;
    await modal.getByRole('button', { name: 'Xác nhận trả lại' }).click();

    await expect(modal).toBeHidden();
    await expect(page.getByTestId('bank-sign-result')).toContainText('Bị trả lại');

    await page.waitForTimeout(300);
    expect(getDetailAfterReject).toBe(0);

    // Switch directly to ktv.mb2 detail via NextStepNotice
    const switchToKtv = page.getByTestId('next-step-switch-button');
    await expect(switchToKtv).toContainText('KTV Miền Bắc 2');
    await switchToKtv.click();

    await expect(page).toHaveURL(new RegExp(`/viec-cua-toi/${DEMO_TICKET_IDS.A_APPROVAL_2}$`));
    await expect(page.getByTestId('header-user-name')).toContainText('KTV Miền Bắc 2');
    await expect(page.getByTestId('ktv-detail-status')).toContainText('Bị trả lại');

    // Verify it appears in "Việc của tôi"
    await page.goto('/viec-cua-toi');
    const ktvCard = page.locator(`[data-ticket-no="${ticketNo}"]`);
    await expect(ktvCard).toBeVisible();
    await ktvCard.click();

    // Update process details and recomplete -> SOLVED
    await page.getByLabel('Chi tiết xử lý').fill('Đã bổ sung kiểm tra theo yêu cầu ngân hàng.');
    await page.getByTestId('ktv-primary-action').click();
    await expect(page.getByTestId('ktv-detail-status')).toContainText('Đã xử lý');

    // Resubmit WITHOUT re-signing (existing field signatures kept)
    const submitBtn = page.getByTestId('ktv-primary-action');
    await expect(submitBtn).toHaveText('Gửi duyệt');
    await submitBtn.click();
    await expect(page.getByTestId('ktv-detail-status')).toContainText('Chờ duyệt');
  });

  test('C_APPROVAL has no Approve button and NextStepNotice has no switch button after review comment', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await loginAs(page, 'dieuphoi.mb');
    await resetDemo(page);

    const ticketNo = await demoTicketNo(page, 'C_APPROVAL');

    await page.goto(`/cho-duyet/${DEMO_TICKET_IDS.C_APPROVAL}`);
    await expect(page.getByText(ticketNo).first()).toBeVisible();

    await expect(page.getByTestId('approval-approve-btn')).toHaveCount(0);
    await expect(page.getByText('Chờ ngân hàng ký xác nhận')).toBeVisible();

    await page.getByLabel('Nhận xét nội bộ').fill('Đã kiểm tra biên bản Ngân hàng C.');
    await page.getByTestId('approval-save-review-btn').click();

    const notice = page.getByTestId('next-step-notice');
    await expect(notice).toBeVisible();
    await expect(notice).toContainText('Ngân hàng C');
    await expect(page.getByTestId('next-step-switch-button')).toHaveCount(0);
  });

  test('COORD rejects B_APPROVAL from TK-09 -> REJECTED and NextStepNotice switches to ktv.mb1', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await loginAs(page, 'dieuphoi.mb');
    await resetDemo(page);

    const ticketNo = await demoTicketNo(page, 'B_APPROVAL');

    await page.goto(`/cho-duyet/${DEMO_TICKET_IDS.B_APPROVAL}`);
    await expect(page.getByText(ticketNo).first()).toBeVisible();

    await page.getByTestId('approval-reject-btn').click();
    const modal = page.getByRole('dialog');
    await expect(modal).toBeVisible();
    await modal.getByRole('button', { name: 'Xác nhận trả lại' }).click();

    await expect(modal).toBeHidden();
    await expect(page.getByTestId('ticket-detail-header')).toContainText('Bị trả lại');

    const switchBtn = page.getByTestId('next-step-switch-button');
    await expect(switchBtn).toBeVisible();
    await expect(switchBtn).toContainText('KTV Miền Bắc 1');
  });
});
