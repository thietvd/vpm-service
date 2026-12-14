import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  DEMO_TICKET_IDS,
  expectInViewport,
  expectNoHorizontalScroll,
  expectTouchTarget,
  loginAs,
  prepareAssignedTicket,
  resetDemo,
  switchRole,
} from './helpers';

const FIXED_TIME = '2026-12-14T15:00:00+07:00';

async function expectPrimaryAboveBottomNav(page: Page, primaryBtn: Locator): Promise<void> {
  await expectTouchTarget(primaryBtn, 48);
  await expectInViewport(page, primaryBtn);

  const btnBox = await primaryBtn.boundingBox();
  const navBox = await page.locator('[data-testid="ktv-bottom-nav"]').boundingBox();
  expect(btnBox).not.toBeNull();
  expect(navBox).not.toBeNull();
  if (btnBox && navBox) {
    expect(btnBox.y + btnBox.height).toBeLessThanOrEqual(navBox.y + 1);
  }
}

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

test.describe('KTV mobile workflow (TK-06, TK-07)', () => {
  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(FIXED_TIME);
  });

  test('completes full KTV flow from ASSIGN to APPROVAL at 390x844 and checks 360x740 layout', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });

    const ticketNo = await prepareAssignedTicket(page, { engineer: 'ktv.mb1' });
    await switchRole(page, 'ktv.mb1');

    // My Tickets list (TK-06)
    await expectNoHorizontalScroll(page);
    const ticketCard = page.locator(`[data-ticket-no="${ticketNo}"]`);
    await expect(ticketCard).toBeVisible();
    await expect(ticketCard).toContainText('Đã giao');
    await expect(ticketCard).toContainText('Nhận việc');
    await ticketCard.click();

    await expect(page).toHaveURL(/\/viec-cua-toi\/\d+$/);
    await expect(page.getByText(ticketNo)).toBeVisible();
    await expectNoHorizontalScroll(page);

    // Step 1: ASSIGN -> RECEIVING
    const receiveBtn = page.getByTestId('ktv-primary-action');
    await expect(receiveBtn).toHaveText('Nhận việc');
    await expectPrimaryAboveBottomNav(page, receiveBtn);
    await receiveBtn.click();
    await expect(page.getByTestId('ktv-detail-status')).toContainText('Đã nhận');

    // Step 2: RECEIVING -> STARTOFF
    const setOffBtn = page.getByTestId('ktv-primary-action');
    await expect(setOffBtn).toHaveText('Khởi hành');
    await expectPrimaryAboveBottomNav(page, setOffBtn);
    await setOffBtn.click();
    await expect(page.getByTestId('ktv-detail-status')).toContainText('Đang đi');

    // Step 3: STARTOFF -> ARRIVED
    const arriveBtn = page.getByTestId('ktv-primary-action');
    await expect(arriveBtn).toHaveText('Đã đến');
    await expectPrimaryAboveBottomNav(page, arriveBtn);
    await arriveBtn.click();
    await expect(page.getByTestId('ktv-detail-status')).toContainText('Đã đến');

    // Step 4: ARRIVED -> SOLVING
    const startBtn = page.getByTestId('ktv-primary-action');
    await expect(startBtn).toHaveText('Bắt đầu xử lý');
    await expectPrimaryAboveBottomNav(page, startBtn);
    await startBtn.click();
    await expect(page.getByTestId('ktv-detail-status')).toContainText('Đang xử lý');

    // Official-only button check: PAUSE -> shows "Có ở bản chính thức", keeps status
    await page.getByRole('button', { name: 'Tạm dừng' }).click();
    await expect(page.getByText('Có ở bản chính thức').first()).toBeVisible();
    await expect(page.getByTestId('ktv-detail-status')).toContainText('Đang xử lý');

    // Attempt COMPLETE without filling required fields -> shows missing fields error
    const completeBtn = page.getByTestId('ktv-primary-action');
    await expect(completeBtn).toHaveText('Hoàn tất');
    await expectPrimaryAboveBottomNav(page, completeBtn);
    await completeBtn.click();
    await expect(page.getByRole('alert', { name: 'Chưa đủ thông tin xử lý' })).toBeVisible();
    await expect(page.getByTestId('ktv-detail-status')).toContainText('Đang xử lý');

    // Fill 4 processing fields
    await page
      .getByLabel('Mô tả vấn đề')
      .fill('Đầu đọc thẻ bám bụi cảm biến, không nhận thẻ giao dịch');
    await page
      .getByLabel('Chi tiết xử lý')
      .fill('Thay cảm biến đầu đọc thẻ và chạy kiểm tra tự chẩn đoán đạt chuẩn');

    await page.getByRole('combobox', { name: 'Nguyên nhân lỗi' }).click();
    await page.getByRole('option', { name: /THF/ }).click();

    await page.getByRole('combobox', { name: 'Trạng thái giải pháp' }).click();
    await page.getByRole('option', { name: /SUSP/ }).click();

    // Add 1 REPLACE part with qty 1
    await page.getByRole('button', { name: 'Thêm linh kiện' }).click();
    await page.getByLabel('Mã linh kiện').fill('SP-CR-101');
    await page.getByLabel('Mô tả linh kiện').fill('Cảm biến đầu đọc thẻ');
    await page.getByRole('button', { name: 'Lưu linh kiện' }).click();
    await expect(page.getByTestId('ktv-parts-editor').getByText('SP-CR-101')).toBeVisible();

    // Attach 3 sample photos then delete 1 -> 2 photos remain
    for (const sample of ['anh-1', 'anh-2', 'anh-3']) {
      await page.getByRole('button', { name: 'Chụp ảnh' }).click();
      await page.locator(`[data-demo-photo="${sample}"]`).click();
      await expect(page.locator(`[data-testid="attached-photo-${sample}"]`)).toBeVisible();
    }
    await expect(page.locator('[data-testid^="attached-photo-"]')).toHaveCount(3);

    await page.locator('[data-testid="delete-photo-anh-2"]').click();
    await expect(page.locator('[data-testid^="attached-photo-"]')).toHaveCount(2);

    // Verify 4 processing fields were preserved while adding parts & photos
    await expect(page.getByLabel('Mô tả vấn đề')).toHaveValue(
      'Đầu đọc thẻ bám bụi cảm biến, không nhận thẻ giao dịch',
    );

    // Check no horizontal scroll at 360x740 too
    await page.setViewportSize({ width: 360, height: 740 });
    await expectNoHorizontalScroll(page);
    await expectPrimaryAboveBottomNav(page, completeBtn);

    // Scroll to the very bottom and verify last card is completely above fixed SubmitBar & bottom nav
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const lastCard = page.getByTestId('ktv-detail-end');
    const lastCardBox = await lastCard.boundingBox();
    const submitBarBox = await page.getByTestId('ktv-submit-bar').boundingBox();
    expect(lastCardBox).not.toBeNull();
    expect(submitBarBox).not.toBeNull();
    if (lastCardBox && submitBarBox) {
      expect(lastCardBox.y + lastCardBox.height).toBeLessThanOrEqual(submitBarBox.y + 1);
    }
    const lastTimelineItem = lastCard.locator('.mantine-Timeline-item').last();
    await expectInViewport(page, lastTimelineItem);

    // Return to 390x844 and complete
    await page.setViewportSize({ width: 390, height: 844 });
    await completeBtn.click();
    await expect(page.getByTestId('ktv-detail-status')).toContainText('Đã xử lý');

    // Attempt SUBMIT before signing -> shows missing signatures alert with button to sign
    const submitBtn = page.getByTestId('ktv-primary-action');
    await expect(submitBtn).toHaveText('Gửi duyệt');
    await expectPrimaryAboveBottomNav(page, submitBtn);
    await submitBtn.click();

    await expect(page.getByRole('alert', { name: 'Chưa đủ chữ ký hiện trường' })).toBeVisible();
    const goToSignBtn = page.getByRole('button', { name: 'Đi tới ô ký' });
    await expect(goToSignBtn).toBeVisible();
    await goToSignBtn.click();

    // Sign ENG
    await expect(page.getByText('Dữ liệu mẫu, chỉ vẽ nét thử')).toBeVisible();
    await drawSignatureOnCanvas(page);
    await page.getByRole('button', { name: 'Xong' }).click();
    await expect(page.getByText('KTV đã ký')).toBeVisible();

    // Sign CUSTOMER (branch staff)
    await page.getByTestId('sign-btn-CUSTOMER').click();
    await expect(page.getByText('Dữ liệu mẫu, chỉ vẽ nét thử')).toBeVisible();
    await page.getByLabel('Họ tên cán bộ chi nhánh').fill('Cán bộ giao dịch 01');
    await page.getByLabel('Chức danh').fill('Giao dịch viên');
    await drawSignatureOnCanvas(page);
    await page.getByRole('button', { name: 'Xong' }).click();
    await expect(page.getByText('Cán bộ chi nhánh đã ký')).toBeVisible();

    // Submit for approval -> APPROVAL, read-only detail, no ticket action buttons
    await submitBtn.click();
    await expect(page.getByTestId('ktv-detail-status')).toContainText('Chờ duyệt');
    await expect(page.getByTestId('ktv-primary-action')).toHaveCount(0);
    await expect(page.getByTestId('ktv-secondary-actions')).toHaveCount(0);
    await expect(page.getByTestId('sign-btn-ENG')).toHaveCount(0);
    await expect(page.getByTestId('sign-btn-CUSTOMER')).toHaveCount(0);

    // Go back to My Tickets -> ticket is no longer in open list
    await page.getByRole('link', { name: 'Quay lại danh sách việc' }).click();
    await expect(page).toHaveURL('/viec-cua-toi');
    await expect(page.locator(`[data-ticket-no="${ticketNo}"]`)).toHaveCount(0);
    await expectNoHorizontalScroll(page);
  });

  test('allows editing and resubmitting REJECTED ticket without re-signing', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await loginAs(page, 'ktv.mb2');
    await resetDemo(page);

    await page.goto(`/viec-cua-toi/${DEMO_TICKET_IDS.REJECTED_1}`);
    await expect(page.getByTestId('ktv-detail-status')).toContainText('Bị trả lại');
    await expect(page.getByRole('alert', { name: 'Ticket bị trả lại' })).toBeVisible();
    await expect(page.getByText('KTV đã ký')).toBeVisible();
    await expect(page.getByText('Cán bộ chi nhánh đã ký')).toBeVisible();

    const detailsInput = page.getByLabel('Chi tiết xử lý');
    await detailsInput.fill('Cập nhật bổ sung ảnh hiện trường và kiểm tra lại toàn bộ cảm biến');

    const recompleteBtn = page.getByTestId('ktv-primary-action');
    await expect(recompleteBtn).toHaveText('Hoàn tất lại');
    await expectPrimaryAboveBottomNav(page, recompleteBtn);
    await recompleteBtn.click();

    await expect(page.getByTestId('ktv-detail-status')).toContainText('Đã xử lý');

    // Existing field signs are preserved -> can submit directly without re-signing
    const submitBtn = page.getByTestId('ktv-primary-action');
    await expect(submitBtn).toHaveText('Gửi duyệt');
    await submitBtn.click();
    await expect(page.getByTestId('ktv-detail-status')).toContainText('Chờ duyệt');
    await expectNoHorizontalScroll(page);
  });

  test('renders empty state cleanly when engineer has no open tickets at 360x740', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await loginAs(page, 'ktv.mb1');

    // Clear tickets in mock DB and reload
    await page.evaluate(() => {
      const raw = window.localStorage.getItem('vpm-mock-db');
      if (!raw) {
        throw new Error('vpm-mock-db missing');
      }
      const parsed = JSON.parse(raw) as { data: { tickets: unknown[] } };
      parsed.data.tickets = [];
      window.localStorage.setItem('vpm-mock-db', JSON.stringify(parsed));
    });
    await page.reload();

    await expect(page.getByText('Chưa có việc nào được giao cho bạn.')).toBeVisible();
    await expectNoHorizontalScroll(page);
  });
});
