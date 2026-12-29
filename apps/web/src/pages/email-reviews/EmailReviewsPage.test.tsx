import '../../../test/helpers/safe-dom';
import { act, fireEvent, screen, within } from '@testing-library/react';
import type { EmailReviewItemDto, EmailReviewSummaryDto, Page } from '@vpm/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import { createDeferred } from '../../../test/helpers/deferred';
import {
  allCorrect,
  apiError,
  cardIds,
  cardScope,
  makeReviewItem,
  makeSummary,
  mockEmailReviewsApi,
  NOT_HANDLED,
  pickFieldAnswer,
  renderEmailReviews,
  REVIEW_CANARY_NAME,
  REVIEW_CANARY_PHONE,
  REVIEW_CANARY_SUBJECT,
  REVIEW_HASH_1,
  REVIEW_HASH_2,
  REVIEW_HASH_3,
  reviewSession,
  settle,
  setupEmailReviewTests,
  waitForCards,
} from '../../../test/helpers/email-reviews';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import { expectSafeEqual } from '../../../test/helpers/safe-expect';
import i18n from '../../i18n';
import { getNavItems } from '../../layout/nav-items';
import { nextReviewView } from '../../queries/email-reviews';
import { managementRoutes } from '../../routes/management';
import { canEnter } from '../../routes/route-access';
import { makeMe } from '../../../test/helpers/session';

const SENSITIVE_CANARIES = [REVIEW_CANARY_NAME, REVIEW_CANARY_PHONE, REVIEW_CANARY_SUBJECT];

function expectNoSensitiveTextOnScreen() {
  const text = document.body.textContent ?? '';
  for (const canary of SENSITIVE_CANARIES) {
    expectSafe(!text.includes(canary), 'Không được còn chữ của thư trên màn sau 403');
  }
}

describe('EmailReviewsPage (EM-03)', () => {
  setupEmailReviewTests();

  afterEach(async () => {
    await act(async () => {
      await i18n.changeLanguage('vi');
    });
  });

  it('T05-01: without email.handle, no menu entry and 0 GETs', async () => {
    const api = mockEmailReviewsApi();
    const me = makeMe({ permissions: ['customer.view'] });
    const visiblePaths = getNavItems(managementRoutes)
      .filter((item) => canEnter(item.path, me, managementRoutes))
      .map((item) => item.path);
    expectSafe(!visiblePaths.includes('/kiem-tra-doc-thu'), 'Không được hiện menu khi thiếu quyền');

    renderEmailReviews({ session: reviewSession(['customer.view']) });
    await settle();
    expect(api.reviewGets().length).toBe(0);
  });

  it('T05-04: mark all correct, flip one field to wrong, save sends exact PUT body and moves focus', async () => {
    const items = [
      makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 }),
      makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 }),
    ];
    const api = mockEmailReviewsApi({ items });
    renderEmailReviews();
    await waitForCards([501, 502]);

    // Item 12: clicking Save when fields are missing does not call API, highlights missing, focuses first.
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    expect(api.puts().length).toBe(0);
    const firstRadio = within(screen.getByTestId('review-field-501-reference_no')).getByRole(
      'radio',
      { name: 'Đúng' },
    );
    expectSafe(document.activeElement === firstRadio, 'Tiêu điểm phải về trường thiếu đầu tiên');

    // Mark all correct, change tower to wrong, then save.
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    pickFieldAnswer(501, 'tower', false);
    const saveBtn = cardScope(501).getByRole('button', { name: 'Lưu' });
    saveBtn.focus();
    fireEvent.click(saveBtn);

    await waitForCards([502]);
    expect(api.puts().length).toBe(1);
    expectSafeEqual(
      api.puts()[0]!.path,
      '/emails/501/review',
      'PUT phải gửi đúng đường dẫn của thư 501',
    );
    expectSafeEqual(
      api.puts()[0]!.body,
      {
        base_version: 0,
        reading_hash: REVIEW_HASH_1,
        correct: allCorrect('tower'),
        note: null,
      },
      'Thân PUT phải khớp đủ mọi trường và đúng reading_hash',
    );
    expectSafe(
      document.activeElement === screen.getByTestId('review-card-502'),
      'Tiêu điểm phải chuyển tới thẻ kế tiếp cùng vị trí',
    );

    // Saving the last remaining card moves focus to the active tab.
    fireEvent.click(cardScope(502).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    const saveLast = cardScope(502).getByRole('button', { name: 'Lưu' });
    saveLast.focus();
    fireEvent.click(saveLast);
    await waitForCards([]);
    expectSafe(
      document.activeElement === screen.getByTestId('review-tab-TODO'),
      'Hết thẻ phải đưa tiêu điểm tới thẻ tab đang chọn',
    );
  });

  describe('T05-05: write outcomes', () => {
    it('T05-05a: succeeded removes card from TODO and reloads summary', async () => {
      const items = [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 })];
      const api = mockEmailReviewsApi({ items });
      renderEmailReviews();
      await waitForCards([501]);

      const summaryBefore = api.summaryGets().length;
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));

      await waitForCards([]);
      await waitForSafe(
        () => api.summaryGets().length > summaryBefore,
        'Tổng hợp phải tải lại sau khi lưu',
      );
      expectSafe(
        (screen.getByTestId('review-summary-checked').textContent ?? '').includes('1/1'),
        'Tổng hợp phải cập nhật thành 1/1',
      );
    });

    it('T05-05b: 409 STALE_VERSION keeps card and selections, issues 0 GETs until Load latest', async () => {
      const items = [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 })];
      const api = mockEmailReviewsApi({
        items,
        handler: (req) =>
          req.method === 'PUT'
            ? Promise.reject(apiError(409, 'STALE_VERSION', { current_version: 2 }))
            : NOT_HANDLED,
      });
      renderEmailReviews();
      await waitForCards([501]);

      fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
      pickFieldAnswer(501, 'tower', false);
      const getsBefore = api.reviewGets().length;
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));

      await waitForSafe(
        () => cardScope(501).queryByRole('button', { name: 'Tải bản mới' }) !== null,
        'Phải hiện nút Tải bản mới khi 409 STALE_VERSION',
      );
      await settle();
      expect(api.reviewGets().length).toBe(getsBefore);
      expect(
        within(screen.getByTestId('review-field-501-tower'))
          .getByRole('radio', { name: 'Sai' })
          .getAttribute('aria-checked'),
      ).toBe('true');

      fireEvent.click(cardScope(501).getByRole('button', { name: 'Tải bản mới' }));
      await waitForSafe(
        () => api.reviewGets().length > getsBefore,
        'Bấm Tải bản mới phải gọi lại danh sách và tổng hợp',
      );
    });

    it('T05-05c: 409 EMAIL_READING_CHANGED clears selections, reloads, and shows notice', async () => {
      const items = [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 })];
      const api = mockEmailReviewsApi({
        items,
        handler: (req) =>
          req.method === 'PUT'
            ? Promise.reject(apiError(409, 'EMAIL_READING_CHANGED'))
            : NOT_HANDLED,
      });
      renderEmailReviews();
      await waitForCards([501]);

      fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
      const getsBefore = api.reviewGets().length;
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));

      await waitForSafe(
        () => api.reviewGets().length > getsBefore,
        '409 EMAIL_READING_CHANGED phải tải lại danh sách',
      );
      expect(
        within(screen.getByTestId('review-field-501-reference_no'))
          .getByRole('radio', {
            name: 'Đúng',
          })
          .getAttribute('aria-checked'),
      ).toBe('false');
      expectSafe(
        (document.body.textContent ?? '').includes('Thư vừa được phân tích lại'),
        'Phải hiện câu báo kết quả đọc vừa đổi',
      );
    });

    it('T05-05d: 422 EMAIL_STATE_NOT_ALLOWED removes card, reloads, and shows notice', async () => {
      const items = [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 })];
      const api = mockEmailReviewsApi({
        items,
        handler: (req) => {
          if (req.method === 'PUT') {
            items.length = 0;
            return Promise.reject(apiError(422, 'EMAIL_STATE_NOT_ALLOWED'));
          }
          return NOT_HANDLED;
        },
      });
      renderEmailReviews();
      await waitForCards([501]);

      fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
      const getsBefore = api.reviewGets().length;
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));

      await waitForCards([]);
      await waitForSafe(() => api.reviewGets().length > getsBefore, '422 phải tải lại danh sách');
      expectSafe(
        (document.body.textContent ?? '').includes('không dùng được với trạng thái hiện tại'),
        'Phải hiện câu lỗi EMAIL_STATE_NOT_ALLOWED',
      );
    });

    it('T05-05e: 404 removes card, reloads, and shows notice', async () => {
      const items = [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 })];
      const api = mockEmailReviewsApi({
        items,
        handler: (req) => {
          if (req.method === 'PUT') {
            items.length = 0;
            return Promise.reject(apiError(404, 'NOT_FOUND'));
          }
          return NOT_HANDLED;
        },
      });
      renderEmailReviews();
      await waitForCards([501]);

      fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
      const getsBefore = api.reviewGets().length;
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));

      await waitForCards([]);
      await waitForSafe(() => api.reviewGets().length > getsBefore, '404 phải tải lại danh sách');
      expectSafe(
        (document.body.textContent ?? '').includes('Không tìm thấy dữ liệu yêu cầu'),
        'Phải hiện câu lỗi 404',
      );
    });

    it('T05-05f: 429 or network failure keeps selections, shows error, and does not retry', async () => {
      let putAttempt = 0;
      const items = [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 })];
      const api = mockEmailReviewsApi({
        items,
        handler: (req) => {
          if (req.method !== 'PUT') return NOT_HANDLED;
          putAttempt += 1;
          return putAttempt === 1
            ? Promise.reject(apiError(429, 'RATE_LIMITED'))
            : Promise.reject(new TypeError('Failed to fetch'));
        },
      });
      renderEmailReviews();
      await waitForCards([501]);

      fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
      pickFieldAnswer(501, 'contact', false);
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));

      await waitForSafe(
        () =>
          (cardScope(501).queryByRole('alert')?.textContent ?? '').includes('thao tác quá nhanh'),
        'Phải hiện câu lỗi 429 trên thẻ',
      );
      await settle();
      expect(api.puts().length).toBe(1);
      expect(
        within(screen.getByTestId('review-field-501-contact'))
          .getByRole('radio', { name: 'Sai' })
          .getAttribute('aria-checked'),
      ).toBe('true');

      // Manual retry hitting network failure also keeps selections, shows generic error, and does not auto-retry.
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
      await waitForSafe(
        () => (cardScope(501).queryByRole('alert')?.textContent ?? '').includes('kết nối'),
        'Phải hiện câu lỗi mất mạng trên thẻ',
      );
      await settle();
      expect(api.puts().length).toBe(2);
      expect(
        within(screen.getByTestId('review-field-501-contact'))
          .getByRole('radio', { name: 'Sai' })
          .getAttribute('aria-checked'),
      ).toBe('true');
    });

    it('T05-05g / T05-08: scope change while PUT is pending drops result silently', async () => {
      const deferred = createDeferred<EmailReviewItemDto>();
      const items = [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 })];
      mockEmailReviewsApi({
        items,
        handler: (req) => (req.method === 'PUT' ? deferred.promise : NOT_HANDLED),
      });
      const { session } = renderEmailReviews();
      await waitForCards([501]);

      fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
      await settle();

      session.bumpScopeGeneration();
      deferred.resolve(
        makeReviewItem({
          id: 501,
          reading_hash: REVIEW_HASH_1,
          review: {
            version: 1,
            stale: false,
            correct: allCorrect(),
            note: null,
            reviewed_by: { id: 5, full_name: 'Điều Phối' },
            reviewed_at: '2026-12-29T10:00:00+07:00',
          },
        }),
      );
      await settle();

      expect(screen.queryAllByRole('alert').length).toBe(0);
    });
  });

  it('T05-06: draft survives reload by email id even if order shifts, and drops with notice if reading_hash changes', async () => {
    const items = [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 })];
    mockEmailReviewsApi({ items });
    const { queryClient } = renderEmailReviews();
    await waitForCards([501]);

    pickFieldAnswer(501, 'tower', false);

    // Prepend a new mail at index 0, shifting 501 to index 1 with the SAME reading_hash.
    items.unshift(makeReviewItem({ id: 500, reading_hash: REVIEW_HASH_2 }));
    await queryClient.refetchQueries({ queryKey: ['emailReviews', 'list'] });
    await waitForCards([500, 501]);

    expect(
      within(screen.getByTestId('review-field-501-tower'))
        .getByRole('radio', { name: 'Sai' })
        .getAttribute('aria-checked'),
    ).toBe('true');
    expect(
      within(screen.getByTestId('review-field-500-tower'))
        .getByRole('radio', { name: 'Sai' })
        .getAttribute('aria-checked'),
    ).toBe('false');

    // Now change reading_hash of 501 and reload -> draft must be cleared and notice shown.
    items[1] = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_3 });
    await queryClient.refetchQueries({ queryKey: ['emailReviews', 'list'] });
    await waitForSafe(
      () =>
        within(screen.getByTestId('review-field-501-tower'))
          .getByRole('radio', { name: 'Sai' })
          .getAttribute('aria-checked') === 'false',
      'Khi reading_hash đổi, nháp của thư phải bị xóa',
    );
    expectSafe(
      (document.body.textContent ?? '').includes('Kết quả đọc thư vừa thay đổi'),
      'Phải hiện câu báo khi reading_hash đổi',
    );

    // If only review.version changes while reading_hash stays the same -> keep draft and enter STALE_VERSION conflict.
    pickFieldAnswer(500, 'tower', false);
    const bumpedReview = {
      version: 2,
      stale: true,
      correct: allCorrect(),
      note: null,
      reviewed_by: { id: 9, full_name: 'Điều Phối Khác' },
      reviewed_at: '2026-12-29T10:05:00+07:00',
    };
    queryClient.setQueryData(
      queryClient.getQueryCache().findAll({ queryKey: ['emailReviews', 'list'] })[0]!.queryKey,
      {
        total: 2,
        items: [
          makeReviewItem({ id: 500, reading_hash: REVIEW_HASH_2, review: bumpedReview }),
          items[1],
        ],
      },
    );
    await waitForSafe(
      () => cardScope(500).queryByRole('button', { name: 'Tải bản mới' }) !== null,
      'Chỉ khác review.version phải giữ nháp và chuyển pha xung đột STALE_VERSION',
    );
    expect(
      within(screen.getByTestId('review-field-500-tower'))
        .getByRole('radio', { name: 'Sai' })
        .getAttribute('aria-checked'),
    ).toBe('true');
  });

  it('T05-07: double-click Save sends one PUT; slow save on A does not lock, clear, or steal focus from B', async () => {
    const deferredA = createDeferred<EmailReviewItemDto>();
    const items = [
      makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 }),
      makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 }),
    ];
    const api = mockEmailReviewsApi({
      items,
      handler: (req) =>
        req.method === 'PUT' && req.path === '/emails/501/review' ? deferredA.promise : NOT_HANDLED,
    });
    renderEmailReviews();
    await waitForCards([501, 502]);

    fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    const saveA = cardScope(501).getByRole('button', { name: 'Lưu' });
    fireEvent.click(saveA);
    fireEvent.click(saveA);
    await settle();
    expect(api.puts().length).toBe(1);

    // Card B stays completely usable while A is in flight.
    const radioB = within(screen.getByTestId('review-field-502-tower')).getByRole('radio', {
      name: 'Sai',
    });
    expect(radioB.hasAttribute('disabled')).toBe(false);
    radioB.focus();
    fireEvent.click(radioB);
    expect(radioB.getAttribute('aria-checked')).toBe('true');

    // Resolve A while focus is inside card B -> A leaves, B keeps its draft and focus.
    const savedA: EmailReviewItemDto = {
      ...items[0]!,
      review: {
        version: 1,
        stale: false,
        correct: allCorrect(),
        note: null,
        reviewed_by: { id: 5, full_name: 'Điều Phối' },
        reviewed_at: '2026-12-29T10:00:00+07:00',
      },
    };
    items[0] = savedA;
    deferredA.resolve(savedA);

    await waitForCards([502]);
    expect(
      within(screen.getByTestId('review-field-502-tower'))
        .getByRole('radio', { name: 'Sai' })
        .getAttribute('aria-checked'),
    ).toBe('true');
    expectSafe(
      screen.getByTestId('review-card-502').contains(document.activeElement),
      'Lưu xong thư A không được cướp tiêu điểm đang ở thư B',
    );
  });

  it('T05-09: changing filter with draft prompts Stay/Discard; Stay keeps draft and filter; invalid dates send 0 GETs', async () => {
    const items = [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 })];
    const api = mockEmailReviewsApi({ items });
    renderEmailReviews();
    await waitForCards([501]);

    // Invalid date range shows error on field and triggers 0 GETs.
    const getsBeforeInvalid = api.reviewGets().length;
    const fromInput = screen.getByLabelText<HTMLInputElement>('Từ ngày');
    const toInput = screen.getByLabelText<HTMLInputElement>('Đến ngày');
    fireEvent.change(fromInput, { target: { value: '2026-12-30' } });
    fireEvent.change(toInput, { target: { value: '2026-12-20' } });
    await settle();
    expect(api.reviewGets().length).toBe(getsBeforeInvalid);
    expectSafe(
      (document.body.textContent ?? '').includes('Đến ngày phải bằng hoặc sau Từ ngày.'),
      'Phải báo lỗi khoảng ngày ở đúng ô',
    );
    // Restore valid dates.
    fireEvent.change(fromInput, { target: { value: '2026-12-01' } });
    fireEvent.change(toInput, { target: { value: '2026-12-09' } });
    await waitForSafe(() => api.listGets().at(-1)?.query['from'] === '2026-12-01', 'Áp bộ lọc mới');

    // Now create a draft and attempt to switch tab -> modal prompts.
    pickFieldAnswer(501, 'tower', false);
    const getsBeforeSwitch = api.reviewGets().length;
    fireEvent.click(screen.getByTestId('review-tab-DONE'));

    await waitForSafe(
      () => screen.queryByRole('dialog') !== null,
      'Đổi thẻ khi còn nháp phải mở hộp hỏi',
    );
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Ở lại' }));
    await waitForSafe(() => screen.queryByRole('dialog') === null, 'Bấm Ở lại phải đóng hộp');
    await settle();

    expect(api.reviewGets().length).toBe(getsBeforeSwitch);
    expect(
      within(screen.getByTestId('review-field-501-tower'))
        .getByRole('radio', { name: 'Sai' })
        .getAttribute('aria-checked'),
    ).toBe('true');

    // Now change date and choose Discard -> draft clears and new GET fires.
    fireEvent.change(fromInput, { target: { value: '2026-12-02' } });
    await waitForSafe(
      () => screen.queryByRole('dialog') !== null,
      'Đổi bộ lọc ngày khi còn nháp phải mở hộp hỏi',
    );
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ' }));
    await waitForSafe(
      () => api.listGets().at(-1)?.query['from'] === '2026-12-02',
      'Chọn Bỏ phải áp bộ lọc ngày mới',
    );
  });

  it('T05-13: vi and en translations work and unknown lifecycle renders Không rõ / Unknown', async () => {
    const items = [
      makeReviewItem({
        id: 501,
        reading: { lifecycle: 'NHANH_LA_CHUA_BIET' },
      }),
    ];
    mockEmailReviewsApi({ items });
    renderEmailReviews();
    await waitForCards([501]);

    expectSafe(
      (screen.getByTestId('review-field-501-lifecycle').textContent ?? '').includes('Không rõ'),
      'Tiếng Việt phải hiện Không rõ cho lifecycle lạ',
    );

    await act(async () => {
      await i18n.changeLanguage('en');
    });
    expectSafe(
      (screen.getByRole('heading', { level: 1 }).textContent ?? '') === 'Email reading review',
      'Tiếng Anh phải hiện đúng tiêu đề',
    );
    expectSafe(
      (screen.getByTestId('review-field-501-lifecycle').textContent ?? '').includes('Unknown'),
      'Tiếng Anh phải hiện Unknown cho lifecycle lạ',
    );
  });

  it('T05-14: after saving on TODO, switching to DONE and editing sends 2nd PUT with base_version 1 even while reload is slow', async () => {
    const items = [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 })];
    const slowDoneReload = createDeferred<Page<EmailReviewItemDto>>();
    let doneGetCount = 0;
    const api = mockEmailReviewsApi({
      items,
      handler: (req) => {
        if (
          req.method === 'GET' &&
          req.path === '/emails/reviews' &&
          req.query['status'] === 'DONE'
        ) {
          doneGetCount += 1;
          if (doneGetCount === 2) {
            return slowDoneReload.promise;
          }
        }
        return NOT_HANDLED;
      },
    });
    renderEmailReviews();
    await waitForCards([501]);

    // Save on TODO (version 0 -> 1).
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForCards([]);
    expect(api.puts().length).toBe(1);

    // Switch to DONE -> item is shown with all 7 answers and reviewer metadata; Save disabled until edited.
    fireEvent.click(screen.getByTestId('review-tab-DONE'));
    await waitForCards([501]);
    expect(cardScope(501).getByRole('button', { name: 'Lưu' }).hasAttribute('disabled')).toBe(true);
    expectSafe(
      (screen.getByTestId('review-meta-501').textContent ?? '').includes('Điều Phối Mẫu'),
      'Thẻ Đã kiểm phải hiện tên người kiểm',
    );

    // Edit one field and save -> 2nd PUT sent with base_version 1.
    pickFieldAnswer(501, 'tower', false);
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(() => api.puts().length === 2, 'PUT thứ hai phải được gửi');
    expectSafeEqual(
      api.puts()[1]!.body,
      {
        base_version: 1,
        reading_hash: REVIEW_HASH_1,
        correct: allCorrect('tower'),
        note: null,
      },
      'PUT thứ hai phải gửi đúng base_version 1',
    );

    // Resolve slow DONE reload with stale version 1 -> card still shows version 2 (tower = Sai).
    slowDoneReload.resolve({
      total: 1,
      items: [
        makeReviewItem({
          id: 501,
          reading_hash: REVIEW_HASH_1,
          review: {
            version: 1,
            stale: false,
            correct: allCorrect(),
            note: null,
            reviewed_by: { id: 5, full_name: 'Điều Phối Mẫu' },
            reviewed_at: '2026-12-29T10:00:00+07:00',
          },
        }),
      ],
    });
    await settle();
    expect(
      within(screen.getByTestId('review-field-501-tower'))
        .getByRole('radio', { name: 'Sai' })
        .getAttribute('aria-checked'),
    ).toBe('true');
  });

  it('T05-15: when draft mail disappears on reload, draft drops with neutral notice and filter change does not prompt', async () => {
    const items = [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 })];
    const api = mockEmailReviewsApi({ items });
    const { queryClient } = renderEmailReviews();
    await waitForCards([501]);

    pickFieldAnswer(501, 'tower', false);
    items.length = 0;
    await queryClient.refetchQueries({ queryKey: ['emailReviews', 'list'] });
    await waitForCards([]);

    expectSafe(
      (document.body.textContent ?? '').includes(
        'Thư này không còn ở trang đang xem nên phần đang chọn đã bỏ.',
      ),
      'Phải hiện câu báo trung tính khi thư không còn ở trang đang xem',
    );

    // Changing tab/filter afterwards must NOT open discard dialog.
    const getsBefore = api.reviewGets().length;
    fireEvent.click(screen.getByTestId('review-tab-DONE'));
    await waitForSafe(
      () => api.reviewGets().length > getsBefore,
      'Đổi thẻ phải đi thẳng không hỏi',
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('T05-16: STALE_VERSION card stays pinned even after list reloads without it, until Load latest', async () => {
    const items = [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 })];
    const api = mockEmailReviewsApi({
      items,
      handler: (req) =>
        req.method === 'PUT'
          ? Promise.reject(apiError(409, 'STALE_VERSION', { current_version: 1 }))
          : NOT_HANDLED,
    });
    const { queryClient } = renderEmailReviews();
    await waitForCards([501]);

    fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    pickFieldAnswer(501, 'equipment', false);
    const getsBefore409 = api.reviewGets().length;
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));

    await waitForSafe(
      () => cardScope(501).queryByRole('button', { name: 'Tải bản mới' }) !== null,
      'Phải vào pha xung đột STALE_VERSION',
    );
    await settle();
    expect(api.reviewGets().length).toBe(getsBefore409);

    // Background reload returns empty (mail gone from TODO) -> conflict card & 7 choices MUST stay!
    items.length = 0;
    await queryClient.refetchQueries({ queryKey: ['emailReviews', 'list'] });
    await settle();
    expectExactIdSet(
      cardIds(),
      [501],
      'Thẻ xung đột vẫn phải còn sau khi danh sách tải lại hết thư',
    );
    expect(
      within(screen.getByTestId('review-field-501-equipment'))
        .getByRole('radio', { name: 'Sai' })
        .getAttribute('aria-checked'),
    ).toBe('true');

    // Click "Tải bản mới" -> conflict card disappears and list reloads.
    const getsBeforeReload = api.reviewGets().length;
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Tải bản mới' }));
    await waitForCards([]);
    await waitForSafe(
      () => api.reviewGets().length > getsBeforeReload,
      'Bấm Tải bản mới phải tải lại danh sách',
    );
  });

  it('T05-17 (component): STALE card shows notice, starts blank, and sends base_version 3 on save', async () => {
    const items = [
      makeReviewItem({
        id: 503,
        reading_hash: REVIEW_HASH_2,
        review: {
          version: 3,
          stale: true,
          correct: allCorrect('tower'),
          note: 'Ghi chú cũ',
          reviewed_by: { id: 5, full_name: 'Điều Phối' },
          reviewed_at: '2026-12-28T10:00:00+07:00',
        },
      }),
    ];
    const api = mockEmailReviewsApi({ items });
    renderEmailReviews();
    await waitForSafe(() => screen.queryByTestId('review-tab-STALE') !== null, 'Tab phải hiện');

    fireEvent.click(screen.getByTestId('review-tab-STALE'));
    await waitForCards([503]);

    expectSafe(
      (cardScope(503).getByRole('status').textContent ?? '').includes(
        'Kết quả đọc đã đổi sau lần kiểm trước',
      ),
      'Thẻ Cần kiểm lại phải hiện thông báo đổi kết quả đọc',
    );
    expect(
      within(screen.getByTestId('review-field-503-reference_no'))
        .getByRole('radio', { name: 'Đúng' })
        .getAttribute('aria-checked'),
    ).toBe('false');

    fireEvent.click(cardScope(503).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    fireEvent.click(cardScope(503).getByRole('button', { name: 'Lưu' }));
    await waitForCards([]);

    expect(api.puts().length).toBe(1);
    expectSafeEqual(
      api.puts()[0]!.body,
      {
        base_version: 3,
        reading_hash: REVIEW_HASH_2,
        correct: allCorrect(),
        note: null,
      },
      'Lưu thư STALE bản 3 phải gửi base_version 3',
    );
  });

  it('T05-18a: GET 403 while draft exists clears email text, drafts, cache, and leaves without prompt', async () => {
    let denyNext = false;
    const items = [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 })];
    mockEmailReviewsApi({
      items,
      handler: (req) => {
        if (denyNext && req.method === 'GET' && req.path === '/emails/reviews') {
          return Promise.reject(apiError(403, 'FORBIDDEN'));
        }
        return NOT_HANDLED;
      },
    });
    const { queryClient, router } = renderEmailReviews();
    await waitForCards([501]);

    pickFieldAnswer(501, 'tower', false);
    denyNext = true;
    await queryClient.refetchQueries({ queryKey: ['emailReviews', 'list'] });

    await waitForSafe(
      () => screen.queryByRole('button', { name: 'Thử lại' }) !== null,
      '403 ở GET phải hiện lỗi và nút Thử lại',
    );
    expectNoSensitiveTextOnScreen();
    expect(queryClient.getQueryCache().findAll({ queryKey: ['emailReviews'] }).length).toBe(0);
    expect(screen.queryByTestId('email-reviews-summary')).toBeNull();

    // Leaving screen must NOT prompt discard because drafts were wiped.
    act(() => {
      router().navigate('/tai-khoan');
    });
    await waitForSafe(() => router().pathname === '/tai-khoan', 'Rời màn sau 403 không được hỏi');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('T05-05h / T05-18b: PUT 403 clears email text, drafts, cache, and summary panel', async () => {
    const items = [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 })];
    mockEmailReviewsApi({
      items,
      handler: (req) =>
        req.method === 'PUT' ? Promise.reject(apiError(403, 'FORBIDDEN')) : NOT_HANDLED,
    });
    const { queryClient, router } = renderEmailReviews();
    await waitForCards([501]);

    fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));

    await waitForSafe(
      () => screen.queryByRole('button', { name: 'Thử lại' }) !== null,
      '403 ở PUT phải đưa cả màn vào trạng thái bị từ chối',
    );
    expectNoSensitiveTextOnScreen();
    expect(screen.queryByTestId('email-reviews-summary')).toBeNull();
    expect(queryClient.getQueryCache().findAll({ queryKey: ['emailReviews'] }).length).toBe(0);

    act(() => {
      router().navigate('/tai-khoan');
    });
    await waitForSafe(
      () => router().pathname === '/tai-khoan',
      'Rời màn sau PUT 403 không được hỏi',
    );
  });

  it('T05-18c: late 200 from old GET after 403 never shows after clicking Retry while new GET is pending', async () => {
    const oldList = createDeferred<Page<EmailReviewItemDto>>();
    const newList = createDeferred<Page<EmailReviewItemDto>>();
    const newSummary = createDeferred<EmailReviewSummaryDto>();
    let listAttempt = 0;
    let summaryAttempt = 0;
    const oldItem = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const viewBeforeRetry = nextReviewView() + 1;

    const api = mockEmailReviewsApi({
      items: [oldItem],
      handler: (req) => {
        if (req.method === 'GET' && req.path === '/emails/reviews') {
          listAttempt += 1;
          return listAttempt === 1 ? oldList.promise : newList.promise;
        }
        if (req.method === 'GET' && req.path === '/emails/reviews/summary') {
          summaryAttempt += 1;
          if (summaryAttempt === 1) {
            return Promise.reject(apiError(403, 'FORBIDDEN'));
          }
          return newSummary.promise;
        }
        return NOT_HANDLED;
      },
    });

    const { queryClient } = renderEmailReviews();
    await waitForSafe(
      () => screen.queryByRole('button', { name: 'Thử lại' }) !== null,
      '403 ở summary phải đưa cả màn vào trạng thái từ chối',
    );
    const oldListKey = api.listGets()[0];
    expectSafe(oldListKey !== undefined, 'Lượt đầu phải đã gửi GET danh sách');

    // Late 200 arrives for the old GET after 403.
    oldList.resolve({ total: 1, items: [oldItem] });
    await settle();
    expectNoSensitiveTextOnScreen();

    // Even if a late 200 had landed under the old view's cache key, Retry bumps the view token
    // so the new view never reads data stored under the denied view while newList is pending.
    const previousListKey = [
      'emailReviews',
      'list',
      5,
      viewBeforeRetry,
      {
        line: 'CRS',
        from: oldListKey!.query['from'],
        to: oldListKey!.query['to'],
        status: 'TODO',
        page: 1,
        page_size: 10,
      },
    ] as const;
    queryClient.setQueryData(previousListKey, { total: 1, items: [oldItem] });

    // Click Retry -> new view token starts fresh; while new GET is still pending, old data must not appear.
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    await settle();
    expectNoSensitiveTextOnScreen();
    expect(cardIds().length).toBe(0);

    // Resolve new GETs with empty list -> clean empty state.
    newList.resolve({ total: 0, items: [] });
    newSummary.resolve(makeSummary([]));
    await waitForSafe(
      () => screen.queryByTestId('email-reviews-summary') !== null,
      'Phải hiện tổng hợp mới sau khi GET mới hoàn tất',
    );
    expectNoSensitiveTextOnScreen();
  });

  it('T05-19: saving on DONE keeps justSaved version over a slow stale GET and next edit sends new base_version', async () => {
    const v1Item = makeReviewItem({
      id: 501,
      reading_hash: REVIEW_HASH_1,
      review: {
        version: 1,
        stale: false,
        correct: allCorrect(),
        note: 'Bản một',
        reviewed_by: { id: 5, full_name: 'Điều Phối' },
        reviewed_at: '2026-12-28T10:00:00+07:00',
      },
    });
    const items = [v1Item];
    const staleReload = createDeferred<Page<EmailReviewItemDto>>();
    let doneGetCount = 0;

    const api = mockEmailReviewsApi({
      items,
      handler: (req) => {
        if (
          req.method === 'GET' &&
          req.path === '/emails/reviews' &&
          req.query['status'] === 'DONE'
        ) {
          doneGetCount += 1;
          if (doneGetCount === 2) {
            return staleReload.promise;
          }
        }
        return NOT_HANDLED;
      },
    });

    renderEmailReviews();
    await waitForSafe(() => screen.queryByTestId('review-tab-DONE') !== null, 'Tab phải hiện');
    fireEvent.click(screen.getByTestId('review-tab-DONE'));
    await waitForCards([501]);

    // Edit tower to Sai and save -> version 1 -> 2.
    pickFieldAnswer(501, 'tower', false);
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(() => api.puts().length === 1, 'Phải gửi PUT đầu tiên');

    // Slow reload returns OLD v1 once!
    staleReload.resolve({ total: 1, items: [v1Item] });
    await settle();

    // Card must STILL show v2 (tower = Sai), not revert to v1!
    expect(
      within(screen.getByTestId('review-field-501-tower'))
        .getByRole('radio', { name: 'Sai' })
        .getAttribute('aria-checked'),
    ).toBe('true');

    // Edit contact to Sai and save -> PUT #2 must send base_version 2!
    pickFieldAnswer(501, 'contact', false);
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(() => api.puts().length === 2, 'Phải gửi PUT thứ hai');
    expectSafeEqual(
      api.puts()[1]!.body,
      {
        base_version: 2,
        reading_hash: REVIEW_HASH_1,
        correct: allCorrect('tower', 'contact'),
        note: 'Bản một',
      },
      'Sửa tiếp sau bản vừa lưu phải gửi đúng base_version 2',
    );
  });

  it('T05-20: leaving screen with draft blocks via useBlocker (Stay keeps, Discard leaves), but session expiry redirects without prompt', async () => {
    const items = [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 })];
    mockEmailReviewsApi({ items });
    const { router, session } = renderEmailReviews();
    await waitForCards([501]);

    pickFieldAnswer(501, 'tower', false);

    // Attempt to leave -> blocked by useBlocker!
    act(() => {
      router().navigate('/tai-khoan');
    });
    await waitForSafe(
      () => screen.queryByRole('dialog') !== null,
      'Rời màn khi còn nháp phải mở hộp hỏi',
    );
    expect(router().pathname).toBe('/kiem-tra-doc-thu');

    // Choose Stay -> remains on screen with draft intact.
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Ở lại' }));
    await waitForSafe(() => screen.queryByRole('dialog') === null, 'Bấm Ở lại phải đóng hộp');
    expect(router().pathname).toBe('/kiem-tra-doc-thu');
    expect(
      within(screen.getByTestId('review-field-501-tower'))
        .getByRole('radio', { name: 'Sai' })
        .getAttribute('aria-checked'),
    ).toBe('true');

    // Expire session while still on EM-03 with an active draft -> must redirect to /dang-nhap WITHOUT prompting!
    act(() => {
      session.update({ status: 'anonymous', me: null });
    });
    await waitForSafe(
      () => router().pathname === '/dang-nhap',
      'Hết phiên khi còn nháp phải về trang đăng nhập không hỏi',
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('T05-20b: leaving screen with draft and choosing Discard proceeds to destination', async () => {
    const items = [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 })];
    mockEmailReviewsApi({ items });
    const { router } = renderEmailReviews();
    await waitForCards([501]);

    pickFieldAnswer(501, 'tower', false);
    act(() => {
      router().navigate('/tai-khoan');
    });
    await waitForSafe(
      () => screen.queryByRole('dialog') !== null,
      'Rời màn khi còn nháp phải mở hộp hỏi',
    );
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ' }));
    await waitForSafe(() => router().pathname === '/tai-khoan', 'Chọn Bỏ phải đi tới trang đích');
  });

  it('T05-20c: forced password change while draft exists leaves without prompting', async () => {
    const items = [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 })];
    mockEmailReviewsApi({ items });
    const { router, session } = renderEmailReviews();
    await waitForCards([501]);

    pickFieldAnswer(501, 'tower', false);
    act(() => {
      session.update({
        me: makeMe({
          id: 5,
          roles: ['COORD'],
          permissions: ['email.handle'],
          must_change_password: true,
        }),
      });
    });
    act(() => {
      router().navigate('/tai-khoan');
    });
    await waitForSafe(
      () => router().pathname === '/tai-khoan',
      'Buộc đổi mật khẩu khi còn nháp phải đi thẳng không hỏi',
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
