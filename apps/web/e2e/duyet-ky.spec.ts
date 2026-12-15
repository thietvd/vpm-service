import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  DEMO_TICKET_IDS,
  demoTicketNo,
  expectInViewport,
  expectNoHorizontalScroll,
  expectTouchTarget,
  loginAs,
  resetDemo,
  switchRole,
} from './helpers';

const FIXED_TIME = '2026-12-14T15:00:00+07:00';
const FORBIDDEN_BANK_KEYS = ['review_comment', 'steps', 'log', 'history'] as const;

async function expectElementNoHorizontalOverflow(locator: Locator): Promise<void> {
  await expect(locator).toBeVisible();
  const dims = await locator.evaluate((el) => ({
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
  }));
  expect(dims.scrollWidth).toBeLessThanOrEqual(dims.clientWidth + 1);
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

function assertNoForbiddenBankKeys(payload: unknown): void {
  expect(payload).toBeTruthy();
  expect(typeof payload).toBe('object');
  const obj = payload as Record<string, unknown>;
  for (const key of FORBIDDEN_BANK_KEYS) {
    expect(key in obj, `Bank API response must not contain "${key}"`).toBe(false);
  }
}

test.describe('Approval & Bank Signing (TK-08, TK-09, TK-10)', () => {
  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(new Date(FIXED_TIME));
  });

  test('COORD approves B_APPROVAL with satisfaction 4 -> SUCCESS and checks TK-08 & TK-09 at 1280x800 & 1440x900', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await loginAs(page, 'dieuphoi.mb');
    await resetDemo(page);

    const ticketNo = await demoTicketNo(page, 'B_APPROVAL');

    // TK-08 at both 1280x800 and 1440x900
    await page.goto('/cho-duyet');
    await expect(page).toHaveTitle('Chờ duyệt – VPM Service');
    await expectNoHorizontalScroll(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expectNoHorizontalScroll(page);
    await page.setViewportSize({ width: 1280, height: 800 });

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

    // SignatureView shows demo caption
    await expect(page.getByTestId('signature-view-demo-hint').first()).toBeVisible();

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

  test('BEFORE_SUBMIT missing field sign does NOT show bank-signing internal review flow on TK-09', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await loginAs(page, 'dieuphoi.mb');
    await resetDemo(page);

    // Invalidate field signs on B_APPROVAL in mock db
    await page.evaluate((ticketId: number) => {
      const raw = localStorage.getItem('vpm-mock-db');
      if (!raw) throw new Error('vpm-mock-db missing');
      const parsed = JSON.parse(raw) as {
        data: { tickets: Array<{ id: number; signs: Array<{ invalidated_at: string | null }> }> };
      };
      const target = parsed.data.tickets.find((t) => t.id === ticketId);
      if (!target) throw new Error('B_APPROVAL not found');
      for (const s of target.signs) {
        s.invalidated_at = '2026-12-14T14:00:00+07:00';
      }
      localStorage.setItem('vpm-mock-db', JSON.stringify(parsed));
    }, DEMO_TICKET_IDS.B_APPROVAL);

    await page.goto(`/cho-duyet/${DEMO_TICKET_IDS.B_APPROVAL}`);
    await expect(page.getByTestId('approval-approve-btn')).toHaveCount(0);
    await expect(page.getByTestId('approval-internal-review-card')).toHaveCount(0);
    await expect(page.getByText('Chờ ngân hàng ký xác nhận')).toHaveCount(0);
    await expect(page.getByTestId('approval-missing-signs-notice')).toBeVisible();
    await expect(page.getByTestId('approval-reject-btn')).toBeVisible();
  });

  test('COORD saves internal review on A_APPROVAL_1 -> nganhang.a signs at 360 & 390, verifies JSON allowlist, touch targets, retry preservation & zero GET after sign', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await loginAs(page, 'dieuphoi.mb');
    await resetDemo(page);

    const ticketNo = await demoTicketNo(page, 'A_APPROVAL_1');
    const internalNote = 'Ghi chú nội bộ chỉ điều phối thấy';

    // Add a long unbroken incident string to A_APPROVAL_1 to verify 360px wrapping
    await page.evaluate((ticketId: number) => {
      const raw = localStorage.getItem('vpm-mock-db');
      if (!raw) throw new Error('vpm-mock-db missing');
      const parsed = JSON.parse(raw) as {
        data: {
          tickets: Array<{ id: number; fault_description: string; service_details: string }>;
        };
      };
      const target = parsed.data.tickets.find((t) => t.id === ticketId);
      if (!target) throw new Error('A_APPROVAL_1 not found');
      target.fault_description =
        'INC_LONG_CODE_WITHOUT_SPACES_20261214_ATM_SENSOR_MODULE_ERROR_CHECK_WRAP_360PX';
      target.service_details =
        'DIAGNOSTIC_TOKEN_LONG_CONTINUOUS_STRING_FOR_MOBILE_CARD_OVERFLOW_VERIFICATION_OK';
      localStorage.setItem('vpm-mock-db', JSON.stringify(parsed));
    }, DEMO_TICKET_IDS.A_APPROVAL_1);

    await page.goto(`/cho-duyet/${DEMO_TICKET_IDS.A_APPROVAL_1}`);
    await expect(page.getByText(ticketNo).first()).toBeVisible();

    await expect(page.getByTestId('approval-approve-btn')).toHaveCount(0);
    await expect(page.getByText('Chờ ngân hàng ký xác nhận')).toBeVisible();

    await page.getByLabel('Nhận xét nội bộ').fill(internalNote);
    await page.getByTestId('approval-save-review-btn').click();

    await expect(page.getByTestId('ticket-detail-header')).toContainText('Chờ duyệt');
    const switchBtn = page.getByTestId('next-step-switch-button');
    await expect(switchBtn).toContainText('Người ký Ngân hàng A');

    // Capture bank GET detail response JSON
    let bankGetJson: unknown = null;
    let bankSignJson: unknown = null;
    page.on('response', async (res) => {
      const url = new URL(res.url());
      if (
        res.request().method() === 'GET' &&
        url.pathname === `/api/v1/tickets/${DEMO_TICKET_IDS.A_APPROVAL_1}` &&
        res.status() === 200
      ) {
        try {
          bankGetJson = await res.json();
        } catch {
          // ignore
        }
      }
      if (
        res.request().method() === 'POST' &&
        url.pathname === `/api/v1/tickets/${DEMO_TICKET_IDS.A_APPROVAL_1}/signs` &&
        res.status() === 201
      ) {
        try {
          bankSignJson = await res.json();
        } catch {
          // ignore
        }
      }
    });

    // Switch to 390x844 mobile viewport for TK-10
    await page.setViewportSize({ width: 390, height: 844 });
    await switchBtn.click();

    await expect(page).toHaveURL(new RegExp(`/ky-xac-nhan/${DEMO_TICKET_IDS.A_APPROVAL_1}$`));
    await expect(page).toHaveTitle('Chi tiết ký xác nhận – VPM Service');
    await expect(page.getByText(ticketNo).first()).toBeVisible();
    await expect(page.getByText(internalNote)).toHaveCount(0);

    // Assert GET detail JSON obeys BankTicketView allowlist
    expect(bankGetJson).not.toBeNull();
    assertNoForbiddenBankKeys(bankGetJson);

    // Check 390x844 and 360x740 layout, container overflow, and last element in viewport
    await expectNoHorizontalScroll(page);
    await expectElementNoHorizontalOverflow(page.getByTestId('bank-detail-container'));
    await expectTouchTarget(page.getByTestId('role-switcher-trigger'), 48);

    await page.setViewportSize({ width: 360, height: 740 });
    await expectNoHorizontalScroll(page);
    await expectElementNoHorizontalOverflow(page.getByTestId('bank-detail-container'));
    const rejectBtnAtBottom = page.getByTestId('bank-reject-open-btn');
    await rejectBtnAtBottom.scrollIntoViewIfNeeded();
    await expectInViewport(page, rejectBtnAtBottom);

    // Fill form + check satisfaction clear button 48x48px touch target & Vietnamese label
    await page.getByLabel('Họ tên người ký').fill('Cán bộ Ngân hàng A');
    await page.getByLabel('Chức vụ').fill('Trưởng phòng vận hành');
    await page.getByRole('combobox', { name: 'Mức hài lòng (tùy chọn)' }).click();
    await page.getByRole('option', { name: '1 – Rất tốt' }).click();
    const clearSatBtn = page.getByRole('button', { name: 'Xóa mức hài lòng' });
    await expectTouchTarget(clearSatBtn, 48);

    const openSignBtn = page.getByTestId('bank-sign-open-btn');
    await expectTouchTarget(openSignBtn, 48);
    await openSignBtn.click();

    const signModal = page.getByRole('dialog');
    await expect(signModal).toBeVisible();
    // Check Sign Modal at 360x740: no overflow & close button 48x48px
    await expectNoHorizontalScroll(page);
    await expectElementNoHorizontalOverflow(signModal);
    const closeSignBtn = signModal.getByRole('button', { name: 'Đóng' });
    await expectTouchTarget(closeSignBtn, 48);
    await expect(signModal.getByTestId('signature-demo-hint')).toBeVisible();
    await drawSignatureOnCanvas(page);

    // Simulate one transient 500 error on POST /signs via window.fetch wrapper (runs before MSW SW)
    await page.evaluate((ticketId: number) => {
      const w = window as unknown as {
        __signKeys: string[];
        __signAttempt: number;
      };
      w.__signKeys = [];
      w.__signAttempt = 0;

      const origFetch = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const method = (init?.method ?? 'GET').toUpperCase();
        if (method === 'POST' && url.endsWith(`/api/v1/tickets/${ticketId}/signs`)) {
          w.__signAttempt += 1;
          const headers = new Headers(init?.headers);
          w.__signKeys.push(headers.get('Idempotency-Key') ?? '');
          if (w.__signAttempt === 1) {
            await new Promise((r) => setTimeout(r, 250));
            return new Response(
              JSON.stringify({ code: 'INTERNAL_ERROR', message: 'Temporary error' }),
              { status: 500, headers: { 'Content-Type': 'application/json' } },
            );
          }
        }
        return origFetch(input, init);
      };
    }, DEMO_TICKET_IDS.A_APPROVAL_1);

    const doneBtn = signModal.getByRole('button', { name: 'Xong' });
    await doneBtn.click();
    // Write-lock while pending: button disabled
    await expect(doneBtn).toBeDisabled();
    // After 500: modal stays open and shows error alert right inside the modal
    await expect(signModal).toBeVisible();
    await expect(signModal.getByRole('alert')).toBeVisible();

    // Now track GET detail from final submit ALL THE WAY until clicking "Về danh sách chờ ký"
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

    // Retry WITHOUT redrawing: reuses exact same Idempotency-Key & strokes!
    signSubmitted = true;
    await doneBtn.click();

    await expect(signModal).toBeHidden();
    await expect(page.getByTestId('bank-sign-result')).toContainText('Hoàn thành');
    const seenKeys = await page.evaluate(
      () => (window as unknown as { __signKeys: string[] }).__signKeys,
    );
    expect(seenKeys.length).toBe(2);
    expect(seenKeys[0]).toBeTruthy();
    expect(seenKeys[1]).toBe(seenKeys[0]);

    // Assert sign response JSON obeys BankTicketView allowlist
    expect(bankSignJson).not.toBeNull();
    assertNoForbiddenBankKeys(bankSignJson);

    const doneNotice = page.getByTestId('next-step-notice');
    await expect(doneNotice).toBeVisible();
    await expect(doneNotice).toContainText('Đã hoàn thành');
    await expect(page.getByTestId('next-step-switch-button')).toHaveCount(0);

    // Click "Về danh sách chờ ký" and assert zero GET detail occurred throughout
    await page.getByTestId('bank-result-back-btn').click();
    await expect(page).toHaveURL(/\/ky-xac-nhan$/);
    expect(getDetailAfterSign).toBe(0);
  });

  test('nganhang.a rejects A_APPROVAL_2 without reason -> verifies JSON allowlist & zero GET -> switches to ktv.mb2 -> resubmits without re-signing', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await loginAs(page, 'dieuphoi.mb');
    await resetDemo(page);

    const ticketNo = await demoTicketNo(page, 'A_APPROVAL_2');

    await switchRole(page, 'nganhang.a');
    await expect(page).toHaveTitle('Ký xác nhận – VPM Service');
    // Check TK-10 list at both 390x844 and 360x740
    await expectNoHorizontalScroll(page);
    await page.setViewportSize({ width: 360, height: 740 });
    await expectNoHorizontalScroll(page);
    await page.setViewportSize({ width: 390, height: 844 });

    const card = page.locator(`[data-ticket-no="${ticketNo}"]`);
    await expect(card).toBeVisible();
    await card.click();

    await expect(page).toHaveURL(new RegExp(`/ky-xac-nhan/${DEMO_TICKET_IDS.A_APPROVAL_2}$`));
    await expect(page.getByText(ticketNo).first()).toBeVisible();

    let rejectSubmitted = false;
    let getDetailAfterReject = 0;
    let bankRejectJson: unknown = null;
    page.on('request', (req) => {
      if (
        rejectSubmitted &&
        req.method() === 'GET' &&
        new URL(req.url()).pathname === `/api/v1/tickets/${DEMO_TICKET_IDS.A_APPROVAL_2}`
      ) {
        getDetailAfterReject += 1;
      }
    });
    page.on('response', async (res) => {
      if (
        res.request().method() === 'POST' &&
        new URL(res.url()).pathname === `/api/v1/tickets/${DEMO_TICKET_IDS.A_APPROVAL_2}/reject` &&
        res.status() === 200
      ) {
        try {
          bankRejectJson = await res.json();
        } catch {
          // ignore
        }
      }
    });

    const rejectBtn = page.getByTestId('bank-reject-open-btn');
    await expectTouchTarget(rejectBtn, 48);
    await rejectBtn.click();

    const modal = page.getByRole('dialog');
    await expect(modal).toBeVisible();
    await expectTouchTarget(modal.getByRole('button', { name: 'Đóng' }), 48);

    rejectSubmitted = true;
    await modal.getByRole('button', { name: 'Xác nhận trả lại' }).click();

    await expect(modal).toBeHidden();
    await expect(page.getByTestId('bank-sign-result')).toContainText('Bị trả lại');

    expect(bankRejectJson).not.toBeNull();
    assertNoForbiddenBankKeys(bankRejectJson);

    // Assert zero GET detail for nganhang.a while on result screen, then stop counting before switching to ktv.mb2
    const switchToKtv = page.getByTestId('next-step-switch-button');
    await expect(switchToKtv).toContainText('KTV Miền Bắc 2');
    expect(getDetailAfterReject).toBe(0);
    rejectSubmitted = false;

    // Switch directly to ktv.mb2 detail via NextStepNotice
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

  test('TK-08 & TK-10 render empty states, error states, and 48px pagination controls when >20 bank approvals', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await loginAs(page, 'dieuphoi.mb');
    await resetDemo(page);

    // 1. Error state on non-existent ticket ID (TK-09)
    await page.goto('/cho-duyet/999999');
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Thử lại' })).toBeVisible();

    // 2. Empty state on TK-08
    await page.evaluate(() => {
      const raw = localStorage.getItem('vpm-mock-db');
      if (!raw) throw new Error('vpm-mock-db missing');
      const parsed = JSON.parse(raw) as { data: { tickets: unknown[] } };
      parsed.data.tickets = [];
      localStorage.setItem('vpm-mock-db', JSON.stringify(parsed));
    });
    await page.goto('/cho-duyet');
    await expect(page.getByText('Hiện không có ticket nào đang chờ duyệt.')).toBeVisible();

    // 3. Empty state & Error state on TK-10
    await page.setViewportSize({ width: 360, height: 740 });
    await switchRole(page, 'nganhang.a');
    await expect(page.getByText('Hiện không có biên bản nào đang chờ ký xác nhận.')).toBeVisible();

    await page.goto('/ky-xac-nhan/999999');
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Thử lại' })).toBeVisible();

    // 4. Pagination (>20 bank approvals): verify 48x48px touch targets & Vietnamese labels at 360px
    await resetDemo(page);
    await page.evaluate(() => {
      const raw = localStorage.getItem('vpm-mock-db');
      if (!raw) throw new Error('vpm-mock-db missing');
      const parsed = JSON.parse(raw) as {
        data: { tickets: Array<Record<string, unknown>> };
      };
      const base = parsed.data.tickets.find((t) => t['id'] === 1);
      if (!base) throw new Error('A_APPROVAL_1 not found');
      for (let i = 0; i < 21; i += 1) {
        parsed.data.tickets.push({
          ...base,
          id: 500 + i,
          ticket_no: `T2026121490${String(i).padStart(2, '0')}`,
        });
      }
      localStorage.setItem('vpm-mock-db', JSON.stringify(parsed));
    });
    await page.goto('/ky-xac-nhan');
    const page2Btn = page.getByRole('button', { name: 'Trang 2' });
    await page2Btn.scrollIntoViewIfNeeded();
    await expectTouchTarget(page2Btn, 48);
    await expectNoHorizontalScroll(page);
  });
});
