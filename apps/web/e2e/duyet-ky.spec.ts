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

async function expectTextNotClippedInCard(page: Page, textContent: string): Promise<void> {
  const paragraph = page.getByText(textContent, { exact: true });
  await expect(paragraph).toBeVisible();
  const check = await paragraph.evaluate((el) => {
    const pRect = el.getBoundingClientRect();
    const card = el.closest('.mantine-Card-root');
    const cRect = card ? card.getBoundingClientRect() : null;
    return {
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      pRight: pRect.right,
      cRight: cRect ? cRect.right : pRect.right,
    };
  });
  expect(check.scrollWidth).toBeLessThanOrEqual(check.clientWidth + 1);
  expect(check.pRight).toBeLessThanOrEqual(check.cRight + 1);
}

async function expectMobileHeaderUnclipped(page: Page): Promise<void> {
  const header = page.getByTestId('app-header');
  const switcher = page.getByTestId('role-switcher-trigger');
  const userName = page.getByTestId('header-user-name');
  await expect(header).toBeVisible();
  await expectTouchTarget(switcher, 48);
  await expect(userName).toBeVisible();

  const metrics = await page.evaluate(() => {
    const h = document.querySelector('[data-testid="app-header"]');
    const s = document.querySelector('[data-testid="role-switcher-trigger"]');
    const u = document.querySelector('[data-testid="header-user-name"]');
    if (!h || !s || !u) return null;
    const hRect = h.getBoundingClientRect();
    const sRect = s.getBoundingClientRect();
    const uRect = u.getBoundingClientRect();
    return {
      hLeft: hRect.left,
      hRight: hRect.right,
      sLeft: sRect.left,
      sRight: sRect.right,
      uLeft: uRect.left,
      uRight: uRect.right,
      uWidth: uRect.width,
      hScrollWidth: h.scrollWidth,
      hClientWidth: h.clientWidth,
    };
  });
  expect(metrics).not.toBeNull();
  if (!metrics) return;
  expect(metrics.hScrollWidth).toBeLessThanOrEqual(metrics.hClientWidth + 1);
  expect(metrics.sLeft).toBeGreaterThanOrEqual(metrics.hLeft - 1);
  expect(metrics.sRight).toBeLessThanOrEqual(metrics.hRight + 1);
  expect(metrics.uWidth).toBeGreaterThan(24);
  expect(metrics.uLeft).toBeGreaterThanOrEqual(metrics.hLeft - 1);
  expect(metrics.uRight).toBeLessThanOrEqual(metrics.hRight + 1);
}

async function drawSignatureOnCanvas(page: Page, offsetY = 0): Promise<void> {
  const canvas = page.getByLabel('Khung vẽ chữ ký tay');
  await expect(canvas).toBeVisible();
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  if (!box) {
    return;
  }

  await page.mouse.move(box.x + box.width * 0.15, box.y + box.height * (0.35 + offsetY));
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * (0.65 + offsetY), {
    steps: 6,
  });
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * (0.3 + offsetY), {
    steps: 6,
  });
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

  test('COORD approves B_APPROVAL with satisfaction 4 -> SUCCESS and checks TK-08, TK-09 & history block at 1280x800 & 1440x900', async ({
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
    await expectElementNoHorizontalOverflow(page.getByTestId('detail-block-8'));

    // Check 1440x900 as well
    await page.setViewportSize({ width: 1440, height: 900 });
    await expectNoHorizontalScroll(page);
    await expectElementNoHorizontalOverflow(page.getByTestId('detail-block-8'));

    // SignatureView shows demo caption
    await expect(page.getByTestId('signature-view-demo-hint').first()).toBeVisible();

    // Open approve modal, fill draft, close and reopen -> draft preserved (Item 2)
    await page.getByTestId('approval-approve-btn').click();
    const modal = page.getByRole('dialog');
    await expect(modal).toBeVisible();

    await modal.getByLabel('Mức hài lòng').click();
    await page.getByRole('option', { name: '4 – Kém' }).click();
    await modal.getByLabel('Nhận xét duyệt').fill('Đã kiểm tra đủ chữ ký hiện trường.');
    await modal.getByRole('button', { name: 'Hủy' }).click();
    await expect(modal).toBeHidden();

    // Reopen and verify draft is preserved
    await page.getByTestId('approval-approve-btn').click();
    await expect(modal).toBeVisible();
    await expect(modal.getByLabel('Nhận xét duyệt')).toHaveValue(
      'Đã kiểm tra đủ chữ ký hiện trường.',
    );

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

  test('COORD saves internal review on A_APPROVAL_1 -> nganhang.a verifies 360 & 390 layout, text wrapping, changed-stroke key, lost-response replay & zero GET after sign', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await loginAs(page, 'dieuphoi.mb');
    await resetDemo(page);

    const ticketNo = await demoTicketNo(page, 'A_APPROVAL_1');
    const internalNote = 'Ghi chú nội bộ chỉ điều phối thấy';
    const longFault =
      'INC_LONG_CODE_WITHOUT_SPACES_20261214_ATM_SENSOR_MODULE_ERROR_CHECK_WRAP_360PX';
    const longService =
      'DIAGNOSTIC_TOKEN_LONG_CONTINUOUS_STRING_FOR_MOBILE_CARD_OVERFLOW_VERIFICATION_OK';

    await page.evaluate(
      ({ ticketId, fault, service }) => {
        const raw = localStorage.getItem('vpm-mock-db');
        if (!raw) throw new Error('vpm-mock-db missing');
        const parsed = JSON.parse(raw) as {
          data: {
            tickets: Array<{ id: number; fault_description: string; service_details: string }>;
          };
        };
        const target = parsed.data.tickets.find((t) => t.id === ticketId);
        if (!target) throw new Error('A_APPROVAL_1 not found');
        target.fault_description = fault;
        target.service_details = service;
        localStorage.setItem('vpm-mock-db', JSON.stringify(parsed));
      },
      { ticketId: DEMO_TICKET_IDS.A_APPROVAL_1, fault: longFault, service: longService },
    );

    await page.goto(`/cho-duyet/${DEMO_TICKET_IDS.A_APPROVAL_1}`);
    await expect(page.getByText(ticketNo).first()).toBeVisible();
    await expectElementNoHorizontalOverflow(page.getByTestId('detail-block-8'));

    await expect(page.getByTestId('approval-approve-btn')).toHaveCount(0);
    await expect(page.getByText('Chờ ngân hàng ký xác nhận')).toBeVisible();

    await page.getByLabel('Nhận xét nội bộ').fill(internalNote);
    await page.getByTestId('approval-save-review-btn').click();

    await expect(page.getByTestId('ticket-detail-header')).toContainText('Chờ duyệt');
    const switchBtn = page.getByTestId('next-step-switch-button');
    await expect(switchBtn).toContainText('Người ký Ngân hàng A');

    // Switch to 390x844 mobile viewport for TK-10 and deterministically await GET /tickets/1 JSON
    await page.setViewportSize({ width: 390, height: 844 });
    const [bankGetRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.request().method() === 'GET' &&
          new URL(res.url()).pathname === `/api/v1/tickets/${DEMO_TICKET_IDS.A_APPROVAL_1}` &&
          res.status() === 200,
      ),
      switchBtn.click(),
    ]);
    const bankGetJson: unknown = await bankGetRes.json();
    assertNoForbiddenBankKeys(bankGetJson);

    await expect(page).toHaveURL(new RegExp(`/ky-xac-nhan/${DEMO_TICKET_IDS.A_APPROVAL_1}$`));
    await expect(page).toHaveTitle('Chi tiết ký xác nhận – VPM Service');
    await expect(page.getByText(ticketNo).first()).toBeVisible();
    await expect(page.getByText(internalNote)).toHaveCount(0);

    // Check 390x844 header, container, and paragraph text wrapping
    await expectNoHorizontalScroll(page);
    await expectMobileHeaderUnclipped(page);
    await expectElementNoHorizontalOverflow(page.getByTestId('bank-detail-container'));
    await expectTextNotClippedInCard(page, longFault);
    await expectTextNotClippedInCard(page, longService);

    // Check 360x740 header, container, paragraph text wrapping, and last element in viewport
    await page.setViewportSize({ width: 360, height: 740 });
    await expectNoHorizontalScroll(page);
    await expectMobileHeaderUnclipped(page);
    await expectElementNoHorizontalOverflow(page.getByTestId('bank-detail-container'));
    await expectTextNotClippedInCard(page, longFault);
    await expectTextNotClippedInCard(page, longService);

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

    // Check Sign Modal at BOTH 360x740 and 390x844 + last button ("Xong") in viewport
    await expectNoHorizontalScroll(page);
    await expectElementNoHorizontalOverflow(signModal);
    await expectTouchTarget(signModal.getByRole('button', { name: 'Đóng' }), 48);
    const doneBtn = signModal.getByRole('button', { name: 'Xong' });
    await expectInViewport(page, doneBtn);

    await page.setViewportSize({ width: 390, height: 844 });
    await expectNoHorizontalScroll(page);
    await expectElementNoHorizontalOverflow(signModal);
    await expectInViewport(page, doneBtn);
    await page.setViewportSize({ width: 360, height: 740 });

    await expect(signModal.getByTestId('signature-demo-hint')).toBeVisible();
    await drawSignatureOnCanvas(page, 0);

    // Track GET detail from first sign attempt all the way until clicking "Về danh sách chờ ký"
    let getDetailAfterSign = 0;
    page.on('request', (req) => {
      if (
        req.method() === 'GET' &&
        new URL(req.url()).pathname === `/api/v1/tickets/${DEMO_TICKET_IDS.A_APPROVAL_1}`
      ) {
        getDetailAfterSign += 1;
      }
    });

    // Deterministic window.fetch gate:
    // Attempt 1: hold POST until test verifies write-lock, then return 500 (not saved on server)
    // Attempt 2 (after redrawing strokes): actually call server (saves SUCCESS!), then drop response (TypeError)
    // Attempt 3 (retry WITHOUT redrawing): replay exact same Idempotency-Key -> server returns 201 BankTicketView!
    await page.evaluate((ticketId: number) => {
      const w = window as unknown as {
        __signKeys: string[];
        __signAttempt: number;
        __signInFlight: boolean;
        __releaseAttempt1: (() => void) | null;
      };
      w.__signKeys = [];
      w.__signAttempt = 0;
      w.__signInFlight = false;
      w.__releaseAttempt1 = null;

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
            w.__signInFlight = true;
            await new Promise<void>((resolve) => {
              w.__releaseAttempt1 = resolve;
            });
            w.__signInFlight = false;
            return new Response(
              JSON.stringify({ code: 'INTERNAL_ERROR', message: 'Temporary error' }),
              { status: 500, headers: { 'Content-Type': 'application/json' } },
            );
          }

          if (w.__signAttempt === 2) {
            // Server actually commits SUCCESS, then network response is lost!
            const realRes = await origFetch(input, init);
            if (!realRes.ok) {
              return realRes;
            }
            throw new TypeError('Failed to fetch');
          }
        }
        return origFetch(input, init);
      };
    }, DEMO_TICKET_IDS.A_APPROVAL_1);

    // Attempt 1: verify deterministic write-lock while POST is held
    await doneBtn.click();
    await page.waitForFunction(
      () => (window as unknown as { __signInFlight: boolean }).__signInFlight === true,
    );
    await expect(doneBtn).toBeDisabled();
    await page.evaluate(() => {
      (window as unknown as { __releaseAttempt1: (() => void) | null }).__releaseAttempt1?.();
    });
    await expect(signModal).toBeVisible();
    await expect(signModal.getByRole('alert')).toBeVisible();

    // Clear & redraw different strokes -> MUST generate a NEW Idempotency-Key (Item 2)
    await signModal.getByRole('button', { name: 'Xóa nét' }).click();
    await drawSignatureOnCanvas(page, 0.12);

    // Attempt 2: server commits SUCCESS, then response drops -> modal MUST stay open & zero GET 404 (Item 1)
    await doneBtn.click();
    await expect(signModal).toBeVisible();
    await expect(signModal.getByRole('alert')).toBeVisible();
    expect(getDetailAfterSign).toBe(0);

    // Attempt 3: retry WITHOUT redrawing -> exact same Idempotency-Key as Attempt 2 -> idempotent 201!
    const [bankSignRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.request().method() === 'POST' &&
          new URL(res.url()).pathname === `/api/v1/tickets/${DEMO_TICKET_IDS.A_APPROVAL_1}/signs` &&
          res.status() === 201,
      ),
      doneBtn.click(),
    ]);
    const bankSignJson: unknown = await bankSignRes.json();
    assertNoForbiddenBankKeys(bankSignJson);

    await expect(signModal).toBeHidden();
    await expect(page.getByTestId('bank-sign-result')).toContainText('Hoàn thành');

    const seenKeys = await page.evaluate(
      () => (window as unknown as { __signKeys: string[] }).__signKeys,
    );
    expect(seenKeys.length).toBe(3);
    expect(seenKeys[0]).toBeTruthy();
    expect(seenKeys[1]).toBeTruthy();
    // Changed strokes -> new key!
    expect(seenKeys[1]).not.toBe(seenKeys[0]);
    // Lost response retry with same strokes -> same key!
    expect(seenKeys[2]).toBe(seenKeys[1]);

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
    // Check TK-10 list and mobile header at BOTH 390x844 and 360x740
    await expectNoHorizontalScroll(page);
    await expectMobileHeaderUnclipped(page);
    await page.setViewportSize({ width: 360, height: 740 });
    await expectNoHorizontalScroll(page);
    await expectMobileHeaderUnclipped(page);
    await page.setViewportSize({ width: 390, height: 844 });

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
    await expectTouchTarget(modal.getByRole('button', { name: 'Đóng' }), 48);

    rejectSubmitted = true;
    const [bankRejectRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.request().method() === 'POST' &&
          new URL(res.url()).pathname ===
            `/api/v1/tickets/${DEMO_TICKET_IDS.A_APPROVAL_2}/reject` &&
          res.status() === 200,
      ),
      modal.getByRole('button', { name: 'Xác nhận trả lại' }).click(),
    ]);
    const bankRejectJson: unknown = await bankRejectRes.json();
    assertNoForbiddenBankKeys(bankRejectJson);

    await expect(modal).toBeHidden();
    await expect(page.getByTestId('bank-sign-result')).toContainText('Bị trả lại');

    // Assert zero GET detail for nganhang.a while on result screen, then stop counting before switching to ktv.mb2
    const switchToKtv = page.getByTestId('next-step-switch-button');
    await expect(switchToKtv).toContainText('KTV Miền Bắc 2');
    expect(getDetailAfterReject).toBe(0);
    rejectSubmitted = false;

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
