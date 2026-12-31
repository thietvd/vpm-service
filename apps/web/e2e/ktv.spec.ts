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
    const problemText = 'Đầu đọc thẻ bám bụi cảm biến, không nhận thẻ giao dịch';
    const serviceText = 'Thay cảm biến đầu đọc thẻ và chạy kiểm tra tự chẩn đoán đạt chuẩn';
    await page.getByLabel('Mô tả vấn đề').fill(problemText);
    await page.getByLabel('Chi tiết xử lý').fill(serviceText);

    await page.getByRole('combobox', { name: 'Nguyên nhân lỗi' }).click();
    await page.getByRole('option', { name: /THF/ }).click();

    await page.getByRole('combobox', { name: 'Trạng thái giải pháp' }).click();
    await page.getByRole('option', { name: /SUSP/ }).click();

    // Add 1 REPLACE part with qty 1 and check 48px touch targets on qty buttons
    await page.getByRole('button', { name: 'Thêm linh kiện' }).click();
    const partsEditor = page.getByTestId('ktv-parts-editor');
    await expect(partsEditor.locator('.mantine-NumberInput-controls')).toHaveCount(0);
    await expectTouchTarget(page.getByRole('button', { name: 'Giảm số lượng' }), 48);
    await expectTouchTarget(page.getByRole('button', { name: 'Tăng số lượng' }), 48);

    await page.getByLabel('Mã linh kiện').fill('SP-CR-101');
    await page.getByLabel('Mô tả linh kiện').fill('Cảm biến đầu đọc thẻ');
    await page.getByRole('button', { name: 'Lưu linh kiện' }).click();

    const partRow = partsEditor.getByTestId('part-item-SP-CR-101');
    await expect(partRow).toBeVisible();
    await expect(partRow).toContainText('Linh kiện thay');
    await expect(partRow).toContainText('SP-CR-101');
    await expect(partRow).toContainText('SL: 1');
    await expect(partRow).toContainText('Cảm biến đầu đọc thẻ');

    // Attach 3 sample photos then delete 1 -> 2 photos remain
    for (const sample of ['anh-1', 'anh-2', 'anh-3']) {
      await page.getByRole('button', { name: 'Chụp ảnh' }).click();
      await page.locator(`[data-demo-photo="${sample}"]`).click();
      await expect(page.locator(`[data-testid="attached-photo-${sample}"]`)).toBeVisible();
    }
    await expect(page.locator('[data-testid^="attached-photo-"]')).toHaveCount(3);

    await page.locator('[data-testid="delete-photo-anh-2"]').click();
    await expect(page.locator('[data-testid^="attached-photo-"]')).toHaveCount(2);

    // Verify ALL 4 processing fields were preserved while adding parts & photos
    await expect(page.getByLabel('Mô tả vấn đề')).toHaveValue(problemText);
    await expect(page.getByLabel('Chi tiết xử lý')).toHaveValue(serviceText);
    await expect(page.getByRole('combobox', { name: 'Nguyên nhân lỗi' })).toHaveValue(
      'THF – Lỗi phần cứng',
    );
    await expect(page.getByRole('combobox', { name: 'Trạng thái giải pháp' })).toHaveValue(
      'SUSP – KPSC có thay linh kiện',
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

    // In SOLVED, SIGN must NOT be duplicated in "Thao tác khác" (lives in SignStatusList)
    await expect(
      page.getByTestId('ktv-secondary-actions').getByRole('button', { name: 'Ký xác nhận' }),
    ).toHaveCount(0);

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
    await expect(page.getByRole('dialog').getByText('Dữ liệu mẫu, chỉ vẽ nét thử')).toBeVisible();
    // Chưa có chữ ký cán bộ: điền sẵn tên và SĐT người liên hệ của chính ticket này.
    const contact = await page.evaluate(async () => {
      const id = window.location.pathname.split('/').pop();
      const res = await fetch(`/api/v1/tickets/${id}`, { credentials: 'include' });
      const t = (await res.json()) as { contact_name: string | null; contact_phone: string | null };
      return { name: t.contact_name, phone: t.contact_phone };
    });
    expect(contact.name).toBeTruthy();
    expect(contact.phone).toBeTruthy();
    await expect(page.getByLabel('Họ tên cán bộ chi nhánh')).toHaveValue(contact.name ?? '');
    await expect(page.getByLabel('Số điện thoại (tùy chọn)')).toHaveValue(contact.phone ?? '');
    await page.getByLabel('Họ tên cán bộ chi nhánh').fill('Cán bộ giao dịch 01');
    await page.getByLabel('Chức danh').fill('Giao dịch viên');
    await drawSignatureOnCanvas(page);
    await page.getByRole('button', { name: 'Xong' }).click();
    await expect(page.getByText('Cán bộ chi nhánh đã ký')).toBeVisible();

    // Submit for approval -> APPROVAL, read-only detail (form, parts, photos, signs, no action buttons)
    await submitBtn.click();
    await expect(page.getByTestId('ktv-detail-status')).toContainText('Chờ duyệt');
    await expect(page.getByTestId('ktv-approval-readonly-notice')).toBeVisible();
    await expect(page.getByTestId('ktv-primary-action')).toHaveCount(0);
    await expect(page.getByTestId('ktv-secondary-actions')).toHaveCount(0);
    await expect(page.getByTestId('sign-btn-ENG')).toHaveCount(0);
    await expect(page.getByTestId('sign-btn-CUSTOMER')).toHaveCount(0);

    // Verify ProcessForm, PartsEditor, and PhotoPicker are strictly read-only in APPROVAL
    const processCard = page.getByTestId('ktv-process-form');
    await expect(processCard.locator('textarea, input')).toHaveCount(0);
    await expect(processCard).toContainText(problemText);
    await expect(processCard).toContainText(serviceText);
    await expect(processCard).toContainText('THF – Lỗi phần cứng');
    await expect(processCard).toContainText('SUSP – KPSC có thay linh kiện');

    await expect(partsEditor.getByRole('button')).toHaveCount(0);
    await expect(partsEditor.getByTestId('part-item-SP-CR-101')).toBeVisible();

    const photoCard = page.getByTestId('ktv-photo-picker');
    await expect(photoCard.getByRole('button')).toHaveCount(0);
    await expect(photoCard.locator('[data-testid^="attached-photo-"]')).toHaveCount(2);

    // Go back to My Tickets -> ticket is no longer in open list
    await page.getByRole('link', { name: 'Quay lại danh sách việc' }).click();
    await expect(page).toHaveURL('/viec-cua-toi');
    await expect(page.locator(`[data-ticket-no="${ticketNo}"]`)).toHaveCount(0);
    await expectNoHorizontalScroll(page);
  });

  test('handles 422 MISSING_SIGNATURES and MISSING_FIELDS from API with stale local data', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await loginAs(page, 'ktv.mb2');
    await resetDemo(page);

    // Open REJECTED_1 (already has both field signs and 4 processing fields)
    await page.goto(`/viec-cua-toi/${DEMO_TICKET_IDS.REJECTED_1}`);
    await expect(page.getByTestId('ktv-detail-status')).toContainText('Bị trả lại');

    // 1) Keep unsaved local draft in REJECTED, make PUT itself return 422 MISSING_FIELDS
    //    AND make the subsequent GET refetch return 503 -> must preserve form, unsaved draft,
    //    and 422 alert while offering inline retry
    const customServiceText = 'Bản nháp chưa lưu cần giữ nguyên khi PUT 422 và GET 503';
    await page.getByLabel('Chi tiết xử lý').fill(customServiceText);

    await page.evaluate((ticketId) => {
      const origFetch = window.fetch.bind(window);
      let failPut422 = true;
      let failNextGet503 = false;
      window.fetch = async (input, init) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const method = (init?.method ?? 'GET').toUpperCase();
        if (failPut422 && method === 'PUT' && url.endsWith(`/api/v1/tickets/${ticketId}`)) {
          failPut422 = false;
          failNextGet503 = true;
          return new Response(
            JSON.stringify({
              code: 'MISSING_FIELDS',
              message: 'Missing required fields',
              details: { fields: ['service_details'] },
            }),
            { status: 422, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (failNextGet503 && method === 'GET' && url.endsWith(`/api/v1/tickets/${ticketId}`)) {
          failNextGet503 = false;
          return new Response(
            JSON.stringify({
              code: 'INTERNAL_ERROR',
              message: 'Temporary reload error',
            }),
            { status: 503, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return origFetch(input, init);
      };
    }, DEMO_TICKET_IDS.REJECTED_1);

    await page.getByTestId('ktv-primary-action').click();

    const missingFieldsAlert = page.getByRole('alert', { name: 'Chưa đủ thông tin xử lý' });
    await expect(missingFieldsAlert).toBeVisible();
    await expect(missingFieldsAlert).toContainText('Chi tiết xử lý');
    await expect(page.getByLabel('Chi tiết xử lý')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByLabel('Chi tiết xử lý')).toHaveValue(customServiceText);

    // Inline retry error for the failed 503 GET must be visible alongside the intact form & 422 alert
    const retryReloadBtn = page.getByRole('button', { name: 'Thử lại' });
    await expect(retryReloadBtn).toBeVisible();
    await retryReloadBtn.click();
    await expect(retryReloadBtn).toHaveCount(0);
    // Unsaved draft and 422 alert still remain intact after reload succeeds
    await expect(page.getByLabel('Chi tiết xử lý')).toHaveValue(customServiceText);
    await expect(missingFieldsAlert).toBeVisible();

    // Let RECOMPLETE succeed -> SOLVED (locally still shows both ENG and CUSTOMER signs)
    await page.getByTestId('ktv-primary-action').click();
    await expect(page.getByTestId('ktv-detail-status')).toContainText('Đã xử lý');
    await expect(page.getByText('KTV đã ký')).toBeVisible();
    await expect(page.getByText('Cán bộ chi nhánh đã ký')).toBeVisible();

    // 2) Mutate vpm-mock-db directly (without reloading) so MSW returns a real 422 MISSING_SIGNATURES
    //    for FIELD_ENG while UI still shows stale local signs (BOTH: chữ ký cán bộ tại chỗ là tùy chọn)
    await page.evaluate((ticketId) => {
      const raw = window.localStorage.getItem('vpm-mock-db');
      if (!raw) {
        throw new Error('vpm-mock-db missing');
      }
      const parsed = JSON.parse(raw) as {
        data: {
          tickets: Array<{
            id: number;
            signs: Array<{ stage: string; signer_type: string; invalidated_at: string | null }>;
          }>;
        };
      };
      const target = parsed.data.tickets.find((t) => t.id === ticketId);
      if (!target) {
        throw new Error('Target ticket missing');
      }
      for (const s of target.signs) {
        if (s.stage === 'SOLVED' && s.signer_type === 'ENG') {
          s.invalidated_at = '2026-12-14T15:01:00+07:00';
        }
      }
      window.localStorage.setItem('vpm-mock-db', JSON.stringify(parsed));
    }, DEMO_TICKET_IDS.REJECTED_1);

    await page.getByTestId('ktv-primary-action').click();
    const missingSigAlert = page.getByRole('alert', { name: 'Chưa đủ chữ ký hiện trường' });
    await expect(missingSigAlert).toBeVisible();
    await expect(missingSigAlert).toContainText('Chữ ký KTV');
    await expect(missingSigAlert).not.toContainText('Chữ ký cán bộ chi nhánh');
    await expect(missingSigAlert).not.toContainText('Còn thiếu: .');

    await page.getByRole('button', { name: 'Đi tới ô ký' }).click();
    // Mở thẳng hộp ký của người còn thiếu (KTV), không chỉ cuộn tới khối chữ ký.
    const signDialog = page.getByRole('dialog');
    await expect(signDialog).toBeVisible();
    await expect(
      signDialog.getByRole('heading', { name: 'Ký xác nhận – Kỹ thuật viên' }),
    ).toBeVisible();
  });

  for (const [status, code] of [
    [401, 'UNAUTHENTICATED'],
    [403, 'FORBIDDEN'],
    [404, 'NOT_FOUND'],
  ] as const) {
    test(`hides cached ticket after GET returns ${status} on reload`, async ({ page }) => {
      await loginAs(page, 'ktv.mb2');
      await resetDemo(page);
      const ticketId = DEMO_TICKET_IDS.REJECTED_1;
      await page.goto(`/viec-cua-toi/${ticketId}`);
      await expect(page.getByTestId('ktv-detail-status')).toContainText('Bị trả lại');
      await page.getByLabel('Chi tiết xử lý').fill('Bản nháp trước khi mất quyền xem');

      await page.evaluate(
        ({ ticketId, status, code }) => {
          const origFetch = window.fetch.bind(window);
          let denied = false;
          window.fetch = (input, init) => {
            const url =
              typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
            if (url.endsWith(`/api/v1/tickets/${ticketId}`)) {
              if (init?.method === 'PUT') {
                return Promise.resolve(
                  Response.json(
                    { code: 'MISSING_FIELDS', message: 'Missing fields' },
                    { status: 422 },
                  ),
                );
              }
              if (init?.method === 'GET') {
                if (denied) {
                  return Promise.resolve(
                    Response.json({ code: 'INTERNAL_ERROR', message: 'Retry' }, { status: 503 }),
                  );
                }
                denied = true;
                return Promise.resolve(Response.json({ code, message: code }, { status }));
              }
            }
            return origFetch(input, init);
          };
        },
        { ticketId, status, code },
      );

      await page.getByTestId('ktv-primary-action').click();
      if (status === 401) {
        await expect(page).toHaveURL((url) => url.pathname === '/dang-nhap');
      } else {
        const message =
          status === 403
            ? 'Bạn không có quyền thực hiện thao tác này.'
            : 'Không tìm thấy dữ liệu yêu cầu.';
        await expect(page.getByRole('alert').filter({ hasText: message })).toBeVisible();
        await expect(page.getByTestId('ktv-detail-status')).toHaveCount(0);
        await expect(page.getByLabel('Chi tiết xử lý')).toHaveCount(0);
        await expect(page.getByTestId('ktv-primary-action')).toHaveCount(0);

        // A temporary error on retry cannot restore access to the previous ticket.
        await page.getByRole('button', { name: 'Thử lại' }).click();
        await expect(page.getByText('Máy chủ gặp sự cố. Vui lòng thử lại sau.')).toBeVisible();
      }
      await expect(page.getByTestId('ktv-detail-status')).toHaveCount(0);
      await expect(page.getByLabel('Chi tiết xử lý')).toHaveCount(0);
      await expect(page.getByTestId('ktv-primary-action')).toHaveCount(0);
    });
  }

  test('locks edits during save-transition and blocks double photo pick', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await loginAs(page, 'ktv.mb2');
    await resetDemo(page);

    await page.goto(`/viec-cua-toi/${DEMO_TICKET_IDS.REJECTED_1}`);
    await expect(page.getByTestId('ktv-detail-status')).toContainText('Bị trả lại');

    // Wrap window.fetch to pause POST /files and PUT /tickets/:id on demand
    await page.evaluate((ticketId) => {
      const w = window as unknown as {
        __photoPostCount: number;
        __photoStarted: boolean;
        __releasePhoto: (() => void) | null;
        __putStarted: boolean;
        __releasePut: (() => void) | null;
      };
      w.__photoPostCount = 0;
      w.__photoStarted = false;
      w.__releasePhoto = null;
      w.__putStarted = false;
      w.__releasePut = null;

      const origFetch = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const method = (init?.method ?? 'GET').toUpperCase();
        if (method === 'POST' && url.endsWith(`/api/v1/tickets/${ticketId}/files`)) {
          w.__photoPostCount += 1;
          w.__photoStarted = true;
          await new Promise<void>((resolve) => {
            w.__releasePhoto = resolve;
          });
        }
        if (method === 'PUT' && url.endsWith(`/api/v1/tickets/${ticketId}`)) {
          w.__putStarted = true;
          await new Promise<void>((resolve) => {
            w.__releasePut = resolve;
          });
        }
        return origFetch(input, init);
      };
    }, DEMO_TICKET_IDS.REJECTED_1);

    // 1) Rapid double-pick in PhotoSource: second button disables immediately and only 1 POST fires
    await page.getByRole('button', { name: 'Chụp ảnh' }).click();
    const photo1 = page.locator('[data-demo-photo="anh-1"]');
    const photo2 = page.locator('[data-demo-photo="anh-2"]');
    await expect(photo1).toBeVisible();
    await photo1.click();
    await page.waitForFunction(
      () => (window as unknown as { __photoStarted: boolean }).__photoStarted === true,
    );
    await expect(photo2).toBeDisabled();

    const photoPostCount = await page.evaluate(
      () => (window as unknown as { __photoPostCount: number }).__photoPostCount,
    );
    expect(photoPostCount).toBe(1);

    await page.evaluate(() => {
      (window as unknown as { __releasePhoto: (() => void) | null }).__releasePhoto?.();
    });
    await expect(page.locator('[data-testid="attached-photo-anh-1"]')).toBeVisible();

    const finalPhotoPostCount = await page.evaluate(
      () => (window as unknown as { __photoPostCount: number }).__photoPostCount,
    );
    expect(finalPhotoPostCount).toBe(1);

    // 2) In-flight PUT -> transition locks ProcessForm inputs and primary button
    const primaryBtn = page.getByTestId('ktv-primary-action');
    await primaryBtn.click();
    await page.waitForFunction(
      () => (window as unknown as { __putStarted: boolean }).__putStarted === true,
    );

    await expect(page.getByLabel('Mô tả vấn đề')).toBeDisabled();
    await expect(page.getByLabel('Chi tiết xử lý')).toBeDisabled();
    await expect(primaryBtn).toBeDisabled();

    await page.evaluate(() => {
      (window as unknown as { __releasePut: (() => void) | null }).__releasePut?.();
    });
    await expect(page.getByTestId('ktv-detail-status')).toContainText('Đã xử lý');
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
    await expect(
      page.getByTestId('ktv-secondary-actions').getByRole('button', { name: 'Ký lại chữ ký' }),
    ).toHaveCount(0);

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

  test('BOTH: submits with only the KTV signature when the branch officer is absent', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await loginAs(page, 'ktv.mb2');
    await resetDemo(page);

    // Cán bộ chi nhánh không có mặt: bỏ chữ ký cán bộ tại chỗ của REJECTED_1 (Ngân hàng A, BOTH).
    await page.evaluate((ticketId) => {
      const raw = window.localStorage.getItem('vpm-mock-db');
      if (!raw) {
        throw new Error('vpm-mock-db missing');
      }
      const parsed = JSON.parse(raw) as {
        data: {
          tickets: Array<{
            id: number;
            signs: Array<{ stage: string; signer_type: string; invalidated_at: string | null }>;
          }>;
        };
      };
      const target = parsed.data.tickets.find((t) => t.id === ticketId);
      if (!target) {
        throw new Error('Target ticket missing');
      }
      for (const s of target.signs) {
        if (s.stage === 'SOLVED' && s.signer_type === 'CUSTOMER') {
          s.invalidated_at = '2026-12-14T15:01:00+07:00';
        }
      }
      window.localStorage.setItem('vpm-mock-db', JSON.stringify(parsed));
    }, DEMO_TICKET_IDS.REJECTED_1);

    await page.goto(`/viec-cua-toi/${DEMO_TICKET_IDS.REJECTED_1}`);
    await expect(page.getByTestId('ktv-detail-status')).toContainText('Bị trả lại');
    await expect(page.getByText('KTV đã ký')).toBeVisible();
    await expect(page.getByText('Cán bộ chi nhánh chưa ký')).toBeVisible();
    await expect(page.getByText(/Không bắt buộc/)).toBeVisible();

    await page.getByTestId('ktv-primary-action').click();
    await expect(page.getByTestId('ktv-detail-status')).toContainText('Đã xử lý');

    const submitBtn = page.getByTestId('ktv-primary-action');
    await expect(submitBtn).toHaveText('Gửi duyệt');
    await submitBtn.click();
    await expect(page.getByTestId('ktv-detail-status')).toContainText('Chờ duyệt');
    await expect(page.getByRole('alert', { name: 'Chưa đủ chữ ký hiện trường' })).toHaveCount(0);
  });

  async function openListWith55Tickets(page: Page) {
    await page.setViewportSize({ width: 390, height: 844 });
    await loginAs(page, 'ktv.mb1');
    await resetDemo(page);

    // Clone tickets in vpm-mock-db so ktv.mb1 (user_id 3) has 55 open tickets
    await page.evaluate(() => {
      const raw = window.localStorage.getItem('vpm-mock-db');
      if (!raw) {
        throw new Error('vpm-mock-db missing');
      }
      const parsed = JSON.parse(raw) as {
        data: {
          tickets: Array<Record<string, unknown>>;
        };
      };
      const base =
        parsed.data.tickets.find((t) => t['engineer_id'] === 3 && t['status'] === 'ASSIGN') ??
        parsed.data.tickets.find((t) => t['engineer_id'] === 3);
      if (!base) {
        throw new Error('Base ticket for ktv.mb1 not found');
      }
      const clones: Array<Record<string, unknown>> = [];
      for (let i = 1; i <= 55; i += 1) {
        const day = String(1 + (i % 12)).padStart(2, '0');
        const seq = String(1000 + i).padStart(4, '0');
        clones.push({
          ...structuredClone(base),
          id: 500 + i,
          ticket_no: `T202612${day}${seq}`,
          status: 'ASSIGN',
          engineer_id: 3,
          slm_appointment_time: null,
          call_in_time: `2026-12-${day}T09:${String(i % 60).padStart(2, '0')}:00+07:00`,
        });
      }
      parsed.data.tickets = clones;
      window.localStorage.setItem('vpm-mock-db', JSON.stringify(parsed));
    });

    await page.reload();
    await expect(page.getByText('55 việc đang mở')).toBeVisible();
    await expect(page.locator('[data-ticket-no]')).toHaveCount(50);
  }

  async function replaceFirstTicket(page: Page) {
    await openListWith55Tickets(page);
    const removedNo = await page.locator('[data-ticket-no]').first().getAttribute('data-ticket-no');
    return page.evaluate((removedNo) => {
      const raw = window.localStorage.getItem('vpm-mock-db');
      if (!raw) {
        throw new Error('vpm-mock-db missing');
      }
      const db = JSON.parse(raw) as {
        data: { tickets: Array<{ ticket_no: string; status: string; call_in_time: string }> };
      };
      const tickets = db.data.tickets;
      const removed = tickets.find((ticket) => ticket.ticket_no === removedNo);
      if (!removed) {
        throw new Error('First ticket missing');
      }
      const added = {
        ...removed,
        id: 999,
        ticket_no: 'T202612139999',
        call_in_time: '2026-12-13T09:00:00+07:00',
      };
      removed.status = 'APPROVAL';
      tickets.push(added);
      window.localStorage.setItem('vpm-mock-db', JSON.stringify(db));

      return tickets
        .filter((ticket) => ticket !== removed)
        .sort((a, b) => Date.parse(a.call_in_time) - Date.parse(b.call_in_time))
        .map((ticket) => ticket.ticket_no);
    }, removedNo);
  }

  async function expectTicketOrder(page: Page, expectedNos: string[]) {
    const cards = page.locator('[data-ticket-no]');
    await expect(cards).toHaveCount(expectedNos.length);
    const renderedNos = await cards.evaluateAll((els) =>
      els.map((el) => el.getAttribute('data-ticket-no')),
    );
    expect(renderedNos).toEqual(expectedNos);
    await expect(page.getByTestId('ktv-load-more')).toHaveCount(0);
  }

  test('reloads all pages together when a ticket leaves and a new one arrives', async ({
    page,
  }) => {
    const expectedNos = await replaceFirstTicket(page);
    await page.getByTestId('ktv-load-more').click();
    await expectTicketOrder(page, expectedNos);
  });

  test('reloads all pages together after a failed first page refresh', async ({ page }) => {
    const expectedNos = await replaceFirstTicket(page);
    await page.evaluate(() => {
      // Page 2 succeeds, but page 1 fails once. Never append page 2 to the old first page.
      const origFetch = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input, location.origin);
        if (url.pathname === '/api/v1/me/tickets' && url.searchParams.get('page') === '1') {
          window.fetch = origFetch;
          return Promise.resolve(
            Response.json({ code: 'INTERNAL_ERROR', message: 'Retry' }, { status: 503 }),
          );
        }
        return origFetch(input, init);
      };
    });

    const loadMore = page.getByTestId('ktv-load-more');
    await loadMore.click();
    const retry = page.getByRole('button', { name: 'Thử lại' });
    await expect(retry).toBeVisible();
    await expect(loadMore).toBeEnabled();
    await expect(page.locator('[data-ticket-no]')).toHaveCount(50);

    await retry.click();
    await expectTicketOrder(page, expectedNos);
  });

  test('loads additional pages with Tải thêm button when engineer has more than 50 open tickets', async ({
    page,
  }) => {
    await openListWith55Tickets(page);

    const loadMoreBtn = page.getByTestId('ktv-load-more');
    await expect(loadMoreBtn).toBeVisible();
    await expectTouchTarget(loadMoreBtn, 48);

    // Insert a brand-new urgent ticket at the very top of the list BEFORE clicking Tải thêm
    // (simulating coordinator assigning an urgent job while KTV is on page 1)
    await page.evaluate(() => {
      const raw = window.localStorage.getItem('vpm-mock-db');
      if (!raw) {
        throw new Error('vpm-mock-db missing');
      }
      const parsed = JSON.parse(raw) as {
        data: {
          tickets: Array<Record<string, unknown>>;
        };
      };
      const base = parsed.data.tickets[0];
      if (!base) {
        throw new Error('Base ticket missing');
      }
      parsed.data.tickets.unshift({
        ...structuredClone(base),
        id: 999,
        ticket_no: 'T202612010000',
        status: 'ASSIGN',
        engineer_id: 3,
        slm_appointment_time: '2026-12-01T07:00:00+07:00',
        call_in_time: '2026-12-01T06:30:00+07:00',
      });
      window.localStorage.setItem('vpm-mock-db', JSON.stringify(parsed));
    });

    await loadMoreBtn.click();

    // All 56 unique tickets must be rendered (new urgent ticket included, no duplicate 50th item)
    await expect(page.getByText('56 việc đang mở')).toBeVisible();
    await expect(page.locator('[data-ticket-no]')).toHaveCount(56);
    await expect(page.locator('[data-ticket-no]').first()).toHaveAttribute(
      'data-ticket-no',
      'T202612010000',
    );
    const renderedNos = await page
      .locator('[data-ticket-no]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-ticket-no')));
    expect(new Set(renderedNos).size).toBe(56);
    await expect(loadMoreBtn).toHaveCount(0);
    await expectNoHorizontalScroll(page);
  });

  test('sends unmasked customer phone number without client-side mask rejection for real API', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await loginAs(page, 'ktv.mb2');
    await resetDemo(page);

    await page.goto(`/viec-cua-toi/${DEMO_TICKET_IDS.REJECTED_1}`);
    await expect(page.getByTestId('ktv-detail-status')).toContainText('Bị trả lại');

    // Intercept POST /signs like a real production server that accepts unmasked branch staff phones (FR-APP-06)
    await page.evaluate((ticketId) => {
      const w = window as unknown as { __sentSignPayload: Record<string, unknown> | null };
      w.__sentSignPayload = null;
      const origFetch = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const method = (init?.method ?? 'GET').toUpperCase();
        if (method === 'POST' && url.endsWith(`/api/v1/tickets/${ticketId}/signs`)) {
          const rawBody = typeof init?.body === 'string' ? init.body : '{}';
          const parsedBody = JSON.parse(rawBody) as Record<string, unknown>;
          w.__sentSignPayload = parsedBody;
          const detailRes = await origFetch(`/api/v1/tickets/${ticketId}`, {
            credentials: 'include',
          });
          const detail = (await detailRes.json()) as Record<string, unknown>;
          return new Response(JSON.stringify(detail), {
            status: 201,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return origFetch(input, init);
      };
    }, DEMO_TICKET_IDS.REJECTED_1);

    await page.getByTestId('sign-btn-CUSTOMER').click();
    const phoneInput = page.getByLabel('Số điện thoại (tùy chọn)');
    await expect(phoneInput).toHaveAttribute('placeholder', 'Nhập số điện thoại nếu có');

    const unmaskedPhone = ['090', '000', '1234'].join('');
    await page.getByLabel('Họ tên cán bộ chi nhánh').fill('Cán bộ giao dịch thật');
    await page.getByLabel('Chức danh').fill('Kiểm soát viên');
    await phoneInput.fill(unmaskedPhone);
    await drawSignatureOnCanvas(page);
    await page.getByRole('button', { name: 'Xong' }).click();

    await expect(page.locator('[role="dialog"]')).toBeHidden();
    const sentPayload = await page.evaluate(
      () =>
        (window as unknown as { __sentSignPayload: Record<string, unknown> | null })
          .__sentSignPayload,
    );
    expect(sentPayload).not.toBeNull();
    expect(sentPayload?.['signer_phone']).toBe(unmaskedPhone);
    expect(sentPayload?.['signer_type']).toBe('CUSTOMER');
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
