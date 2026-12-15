import { expect, test, type Page } from '@playwright/test';
import { loginAs, resetDemo, switchRole } from './helpers';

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

test.describe('Full ticket lifecycle end-to-end (B7)', () => {
  test('Email simulate -> Assign -> KTV process & field signs -> Submit -> Coord review -> Bank sign -> 9 timeline steps', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.clock.setFixedTime(new Date(FIXED_TIME));
    await page.setViewportSize({ width: 1280, height: 800 });

    // 1. Login as COORD and reset demo
    await loginAs(page, 'dieuphoi.mb');
    await resetDemo(page);

    // 2. Simulate new email (Ngân hàng A)
    await page.goto('/hop-thu');
    await page.getByTestId('email-simulate-button').click();
    const openNewTicketLink = page.getByTestId('next-step-open-link');
    await expect(openNewTicketLink).toBeVisible();
    await openNewTicketLink.click();

    await expect(page).toHaveURL(/\/ticket\/(\d+)$/);
    const ticketIdMatch = /\/ticket\/(\d+)$/.exec(page.url());
    expect(ticketIdMatch).not.toBeNull();
    const ticketId = ticketIdMatch![1]!;
    await expect(page.getByTestId('ticket-detail-header')).toContainText('Mới tạo');

    // 3. Assign to ktv.mb1
    await page.getByRole('button', { name: 'Giao việc' }).click();
    const assignDialog = page.getByRole('dialog');
    await expect(assignDialog).toBeVisible();
    await assignDialog.getByText('KTV Miền Bắc 1').click();
    await assignDialog.getByRole('button', { name: 'Xác nhận giao việc' }).click();
    await expect(assignDialog).toBeHidden();
    await expect(page.getByTestId('ticket-detail-header')).toContainText('Đã giao');

    // 4. Switch to ktv.mb1 via NextStepNotice
    await page.setViewportSize({ width: 390, height: 844 });
    const switchToKtv = page.getByTestId('next-step-switch-button');
    await expect(switchToKtv).toContainText('KTV Miền Bắc 1');
    await switchToKtv.click();

    await expect(page).toHaveURL(new RegExp(`/viec-cua-toi/${ticketId}$`));
    await expect(page.getByTestId('ktv-detail-status')).toContainText('Đã giao');

    // 5. KTV transitions: ASSIGN -> RECEIVING -> STARTOFF -> ARRIVED -> SOLVING
    for (const expectedStatus of ['Đã nhận', 'Đang đi', 'Đã đến', 'Đang xử lý']) {
      await page.getByTestId('ktv-primary-action').click();
      await expect(page.getByTestId('ktv-detail-status')).toContainText(expectedStatus);
    }

    // Fill 4 required process fields
    await page.getByLabel('Mô tả vấn đề').fill('Cảm biến khe nhận tiền báo lỗi kẹt giấy.');
    await page.getByLabel('Chi tiết xử lý').fill('Vệ sinh cảm biến và chạy kiểm tra toàn bộ khay.');
    await page.getByRole('combobox', { name: 'Nguyên nhân lỗi' }).click();
    await page.getByRole('option', { name: /THF/ }).click();
    await page.getByRole('combobox', { name: 'Trạng thái giải pháp' }).click();
    await page.getByRole('option', { name: /SWUP/ }).click();

    // SOLVING -> SOLVED
    await page.getByTestId('ktv-primary-action').click();
    await expect(page.getByTestId('ktv-detail-status')).toContainText('Đã xử lý');

    // Field sign: ENG
    await page.getByTestId('sign-btn-ENG').click();
    const engSignModal = page.getByRole('dialog');
    await expect(engSignModal).toBeVisible();
    await drawSignatureOnCanvas(page);
    await engSignModal.getByRole('button', { name: 'Xong' }).click();
    await expect(engSignModal).toBeHidden();

    // Field sign: CUSTOMER (branch officer)
    await page.getByTestId('sign-btn-CUSTOMER').click();
    const custSignModal = page.getByRole('dialog');
    await expect(custSignModal).toBeVisible();
    await custSignModal.getByLabel('Họ tên cán bộ chi nhánh').fill('Cán bộ chi nhánh A');
    await custSignModal.getByLabel('Chức danh').fill('Giao dịch viên');
    await drawSignatureOnCanvas(page);
    await custSignModal.getByRole('button', { name: 'Xong' }).click();
    await expect(custSignModal).toBeHidden();

    // SOLVED -> APPROVAL
    await page.getByTestId('ktv-primary-action').click();
    await expect(page.getByTestId('ktv-detail-status')).toContainText('Chờ duyệt');

    // 6. Switch to COORD via NextStepNotice -> lands on /cho-duyet/:id
    await page.setViewportSize({ width: 1280, height: 800 });
    const switchToCoord = page.getByTestId('next-step-switch-button');
    await expect(switchToCoord).toContainText('Điều phối viên Miền Bắc');
    await switchToCoord.click();

    await expect(page).toHaveURL(new RegExp(`/cho-duyet/${ticketId}$`));
    await page.getByLabel('Nhận xét nội bộ').fill('Biên bản đầy đủ, chuyển ngân hàng ký.');
    await page.getByTestId('approval-save-review-btn').click();

    // 7. Switch to Bank Signer via NextStepNotice -> lands on /ky-xac-nhan/:id
    await page.setViewportSize({ width: 390, height: 844 });
    const switchToBank = page.getByTestId('next-step-switch-button');
    await expect(switchToBank).toContainText('Người ký Ngân hàng A');
    await switchToBank.click();

    await expect(page).toHaveURL(new RegExp(`/ky-xac-nhan/${ticketId}$`));
    await page.getByLabel('Họ tên người ký').fill('Người ký Ngân hàng A');
    await page.getByLabel('Chức vụ').fill('Trưởng phòng ATM');
    await page.getByTestId('bank-sign-open-btn').click();

    const bankSignModal = page.getByRole('dialog');
    await expect(bankSignModal).toBeVisible();
    await drawSignatureOnCanvas(page);
    await bankSignModal.getByRole('button', { name: 'Xong' }).click();
    await expect(bankSignModal).toBeHidden();
    await expect(page.getByTestId('bank-sign-result')).toContainText('Hoàn thành');

    // 8. Switch back to dieuphoi.mb via header RoleSwitcher, open ticket, verify 9 timeline steps
    await page.setViewportSize({ width: 1280, height: 800 });
    await switchRole(page, 'dieuphoi.mb');
    await page.goto(`/ticket/${ticketId}`);
    await expect(page.getByTestId('ticket-detail-header')).toContainText('Hoàn thành');

    const logsBlock = page.getByTestId('detail-block-9');
    await expect(logsBlock).toBeVisible();
    const timelineItems = logsBlock.locator('.mantine-Timeline-item');
    await expect(timelineItems).toHaveCount(9);
  });
});
