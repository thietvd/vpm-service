import '../../../test/helpers/safe-dom';
import { act, fireEvent, screen, within } from '@testing-library/react';
import type { EmailReviewItemDto, EmailReviewSummaryDto, EmailSourceDto, Page } from '@vpm/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import { createDeferred } from '../../../test/helpers/deferred';
import {
  allCorrect,
  allNullAnswers,
  apiError,
  cardIds,
  cardScope,
  DEFAULT_SOURCE,
  expectCardState,
  expectExactRequestsSince,
  makeReviewItem,
  makeSummary,
  ME_ID,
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
  SOURCE_CANARY,
  TEST_FIELDS,
  typeCardNote,
  waitForCards,
} from '../../../test/helpers/email-reviews';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import { expectSafeEqual } from '../../../test/helpers/safe-expect';
import { makeMe } from '../../../test/helpers/session';
import i18n from '../../i18n';
import enMailbox from '../../i18n/en/mailbox.json';
import viMailbox from '../../i18n/vi/mailbox.json';
import { getNavItems } from '../../layout/nav-items';
import { equipmentKeys } from '../../queries/equipment';
import { mailboxKeys } from '../../queries/mailbox';
import { managementRoutes } from '../../routes/management';
import { canEnter } from '../../routes/route-access';
import { formatUserDateTime } from '../users/user-helpers';

const NOTE_CANARY = 'Ghi chú kín mẫu 901';
const SENSITIVE_CANARIES = [
  REVIEW_CANARY_NAME,
  REVIEW_CANARY_PHONE,
  REVIEW_CANARY_SUBJECT,
  SOURCE_CANARY,
  NOTE_CANARY,
];

function expectNoSensitiveTextOnScreen() {
  const texts = [
    document.body.textContent ?? '',
    ...Array.from(
      document.querySelectorAll('input, textarea'),
      (el) => (el as HTMLInputElement | HTMLTextAreaElement).value,
    ),
  ];
  for (const canary of SENSITIVE_CANARIES) {
    for (const chunk of texts) {
      expectSafe(
        !chunk.includes(canary),
        'Không được còn chữ của thư hay ghi chú trên màn sau 403',
      );
    }
  }
}

function seedMailboxAndEquipmentCaches(
  queryClient: ReturnType<typeof renderEmailReviews>['queryClient'],
  userId = ME_ID,
) {
  queryClient.setQueryData(mailboxKeys.list(userId, { page: 1 }), {
    total: 1,
    items: [{ id: 501, subject: REVIEW_CANARY_SUBJECT }],
  });
  queryClient.setQueryData(mailboxKeys.queue(userId, { page: 1 }), {
    total: 1,
    items: [{ id: 501, subject: REVIEW_CANARY_SUBJECT }],
  });
  queryClient.setQueryData(mailboxKeys.detail(userId, 501), {
    id: 501,
    subject: REVIEW_CANARY_SUBJECT,
  });
  queryClient.setQueryData(equipmentKeys.listEquipment(userId, { page: 1 }), {
    total: 1,
    items: [{ id: 101 }],
  });
}

function expectUserCachesClean(
  queryClient: ReturnType<typeof renderEmailReviews>['queryClient'],
  userId = ME_ID,
) {
  const cache = queryClient.getQueryCache();
  const reviewQueries = cache
    .findAll({ queryKey: ['emailReviews'] })
    .filter((q) => q.queryKey[2] === userId);
  const mailboxQueries = cache
    .findAll({ queryKey: ['mailbox'] })
    .filter((q) => q.queryKey[2] === userId && q.state.data !== undefined);
  const equipmentQueries = cache
    .findAll({ queryKey: ['equipment'] })
    .filter((q) => q.queryKey[2] === userId && q.state.data !== undefined);
  expectSafe(reviewQueries.length === 0, 'Cache emailReviews của người dùng phải rỗng');
  expectSafe(mailboxQueries.length === 0, 'Cache mailbox của người dùng phải sạch');
  expectSafe(equipmentQueries.length === 0, 'Cache equipment của người dùng phải sạch');
}

const EXPECTED_REVIEW_I18N_KEYS = [
  'title',
  'subtitle',
  'filters.line',
  'filters.from',
  'filters.to',
  'filters.dateRequired',
  'filters.invalidDate',
  'filters.invalidRange',
  'filters.rangeTooLarge',
  'summary.title',
  'summary.checked',
  'summary.counts',
  'summary.target',
  'summary.required',
  'summary.optional',
  'summary.fieldCount',
  'summary.verdict.pass',
  'summary.verdict.fail',
  'summary.verdict.empty',
  'summary.unmatched_one',
  'summary.unmatched_other',
  'summary.openQueue',
  'summary.unknownLine_one',
  'summary.unknownLine_other',
  'tabs.label',
  'tabs.TODO',
  'tabs.DONE',
  'tabs.STALE',
  'tabs.withTotal',
  'fields.reference_no',
  'fields.equipment',
  'fields.fault_start_time',
  'fields.fault_description',
  'fields.tower',
  'fields.contact',
  'fields.lifecycle',
  'contactSource.EMAIL',
  'contactSource.DANH_BA',
  'card.receivedAt',
  'card.staleNotice',
  'card.reviewedBy',
  'card.correct',
  'card.wrong',
  'card.answerGroupLabel',
  'card.missingField',
  'card.missingSummary',
  'card.note',
  'card.notePlaceholder',
  'card.markAllCorrect',
  'card.save',
  'card.saving',
  'card.conflict',
  'card.loadLatest',
  'empty.TODO',
  'empty.DONE',
  'empty.STALE',
  'notice.readingChanged',
  'notice.removedFromPage',
  'discard.title',
  'discard.body',
  'discard.confirm',
  'discard.stay',
] as const;

function readNestedKey(obj: Record<string, unknown>, dottedKey: string): unknown {
  let cursor: unknown = obj;
  for (const part of dottedKey.split('.')) {
    if (cursor === null || typeof cursor !== 'object' || !(part in cursor)) {
      return undefined;
    }
    cursor = (cursor as Record<string, unknown>)[part];
  }
  return cursor;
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
    expectExactRequestsSince(api.requests, 0, [], 'Không có quyền phải gửi 0 yêu cầu');
  });

  it('T05-04: missing fields mark exact invalid fields and focus first; mark all correct, flip tower, save sends exact PUT and moves focus', async () => {
    const items = [
      makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 }),
      makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 }),
    ];
    const api = mockEmailReviewsApi({ items });
    renderEmailReviews();
    await waitForCards([501, 502]);

    // Click Save when all 7 fields are missing -> 0 PUTs, focus first field, mark all 7 invalid.
    const markMissingAll = api.mark();
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    expectExactRequestsSince(api.requests, markMissingAll, [], 'Thiếu trường không được gọi API');
    const firstRadio = within(screen.getByTestId('review-field-501-reference_no')).getByRole(
      'radio',
      { name: 'Đúng' },
    );
    expectSafe(document.activeElement === firstRadio, 'Tiêu điểm phải về trường thiếu đầu tiên');
    for (const field of TEST_FIELDS) {
      const row = within(screen.getByTestId(`review-field-501-${field}`));
      expectSafe(
        row.getByRole('radiogroup').getAttribute('aria-invalid') === 'true',
        'Trường thiếu phải gắn aria-invalid',
      );
      expectSafe(
        (row.getByText('Chọn Đúng hoặc Sai cho trường này.').textContent ?? '').length > 0,
        'Trường thiếu phải hiện thông báo thiếu',
      );
    }

    // Answer 5 fields leaving only tower & contact missing -> only those 2 show error marks, focus tower!
    pickFieldAnswer(501, 'reference_no', true);
    pickFieldAnswer(501, 'equipment', true);
    pickFieldAnswer(501, 'fault_start_time', true);
    pickFieldAnswer(501, 'fault_description', true);
    pickFieldAnswer(501, 'lifecycle', true);
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    expectExactRequestsSince(
      api.requests,
      markMissingAll,
      [],
      'Còn 2 trường thiếu không được gọi API',
    );
    const towerRadio = within(screen.getByTestId('review-field-501-tower')).getByRole('radio', {
      name: 'Đúng',
    });
    expectSafe(
      document.activeElement === towerRadio,
      'Tiêu điểm phải về trường thiếu đầu tiên (tower)',
    );
    for (const field of TEST_FIELDS) {
      const row = within(screen.getByTestId(`review-field-501-${field}`));
      const expectMissing = field === 'tower' || field === 'contact';
      expectSafe(
        (row.getByRole('radiogroup').getAttribute('aria-invalid') === 'true') === expectMissing,
        'Trường phải có đúng dấu thiếu theo trạng thái đã chọn',
      );
      expectSafe(
        (row.queryByText('Chọn Đúng hoặc Sai cho trường này.') !== null) === expectMissing,
        'Trường phải có đúng chữ báo thiếu',
      );
    }

    // Mark all correct, flip tower to wrong, then save.
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    pickFieldAnswer(501, 'tower', false);
    const markSave1 = api.mark();
    const saveBtn = cardScope(501).getByRole('button', { name: 'Lưu' });
    saveBtn.focus();
    fireEvent.click(saveBtn);

    await waitForCards([502]);
    await settle();
    expectExactRequestsSince(
      api.requests,
      markSave1,
      [
        { method: 'PUT', path: '/emails/501/review' },
        { method: 'GET', path: '/emails/reviews' },
        { method: 'GET', path: '/emails/reviews/summary' },
      ],
      'Lưu thư 501 phải gửi đúng 1 PUT, 1 GET danh sách và 1 GET tổng hợp',
    );
    expectSafeEqual(
      api.puts()[0]!.body,
      {
        base_version: 0,
        reading_hash: REVIEW_HASH_1,
        correct: {
          reference_no: true,
          equipment: true,
          fault_start_time: true,
          fault_description: true,
          tower: false,
          contact: true,
          lifecycle: true,
        },
        note: null,
      },
      'Thân PUT phải khớp đủ bảy trường và đúng reading_hash',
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
    it('T05-05a: succeeded removes card from TODO and reloads both list and summary', async () => {
      const items = [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 })];
      const api = mockEmailReviewsApi({ items });
      renderEmailReviews();
      await waitForCards([501]);

      const mark = api.mark();
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));

      await waitForCards([]);
      await settle();
      expectExactRequestsSince(
        api.requests,
        mark,
        [
          { method: 'PUT', path: '/emails/501/review' },
          { method: 'GET', path: '/emails/reviews' },
          { method: 'GET', path: '/emails/reviews/summary' },
        ],
        'Lưu thành công phải gửi đúng PUT, GET danh sách và GET tổng hợp',
      );
      expectSafe(
        (screen.getByTestId('review-summary-checked').textContent ?? '').includes('1/1'),
        'Tổng hợp phải cập nhật thành 1/1',
      );
    });

    it('T05-05b: 409 STALE_VERSION keeps card, all 7 choices and note locked, issues 0 GETs until Load latest', async () => {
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
      typeCardNote(501, 'Ghi chú giữ lại');
      const mark = api.mark();
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));

      await waitForSafe(
        () => cardScope(501).queryByRole('button', { name: 'Tải bản mới' }) !== null,
        'Phải hiện nút Tải bản mới khi 409 STALE_VERSION',
      );
      await settle();
      expectExactRequestsSince(
        api.requests,
        mark,
        [{ method: 'PUT', path: '/emails/501/review' }],
        '409 STALE_VERSION không được tự gọi thêm GET nào',
      );
      expectCardState(501, {
        answers: allCorrect('tower'),
        note: 'Ghi chú giữ lại',
        locked: true,
        saveDisabled: true,
        hasConflict: true,
      });

      const markReload = api.mark();
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Tải bản mới' }));
      await settle();
      expectExactRequestsSince(
        api.requests,
        markReload,
        [
          { method: 'GET', path: '/emails/reviews' },
          { method: 'GET', path: '/emails/reviews/summary' },
        ],
        'Bấm Tải bản mới phải gọi đúng 1 GET danh sách và 1 GET tổng hợp',
      );
    });

    it('T05-05c: 409 EMAIL_READING_CHANGED clears all 7 selections and note, reloads list & summary, and shows notice', async () => {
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
      typeCardNote(501, 'Ghi chú sẽ xóa');
      const mark = api.mark();
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));

      await waitForSafe(
        () => (document.body.textContent ?? '').includes('Thư vừa được phân tích lại'),
        'Phải hiện câu báo kết quả đọc vừa đổi',
      );
      await settle();
      expectExactRequestsSince(
        api.requests,
        mark,
        [
          { method: 'PUT', path: '/emails/501/review' },
          { method: 'GET', path: '/emails/reviews' },
          { method: 'GET', path: '/emails/reviews/summary' },
        ],
        '409 EMAIL_READING_CHANGED phải gửi đúng PUT, GET danh sách và GET tổng hợp',
      );
      expectCardState(501, {
        answers: allNullAnswers(),
        note: '',
        locked: false,
        saveDisabled: false,
        hasConflict: false,
        errorIncludes: null,
      });
    });

    it('T05-05d: 422 EMAIL_STATE_NOT_ALLOWED hides card immediately before next GET resolves, reloads both, and shows notice', async () => {
      const nextList = createDeferred<Page<EmailReviewItemDto>>();
      let listCalls = 0;
      const items = [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 })];
      const api = mockEmailReviewsApi({
        items,
        handler: (req) => {
          if (req.method === 'GET' && req.path === '/emails/reviews') {
            listCalls += 1;
            if (listCalls === 2) return nextList.promise;
          }
          if (req.method === 'PUT') {
            return Promise.reject(apiError(422, 'EMAIL_STATE_NOT_ALLOWED'));
          }
          return NOT_HANDLED;
        },
      });
      renderEmailReviews();
      await waitForCards([501]);

      fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
      const mark = api.mark();
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));

      // Card MUST disappear immediately while GET #2 is still pending!
      await waitForCards([]);
      await waitForSafe(() => listCalls === 2, 'GET danh sách kế tiếp phải đã bắt đầu');
      expectSafe(
        (document.body.textContent ?? '').includes('không dùng được với trạng thái hiện tại'),
        'Phải hiện câu lỗi EMAIL_STATE_NOT_ALLOWED',
      );

      nextList.resolve({ total: 0, items: [] });
      await settle();
      expectExactRequestsSince(
        api.requests,
        mark,
        [
          { method: 'PUT', path: '/emails/501/review' },
          { method: 'GET', path: '/emails/reviews' },
          { method: 'GET', path: '/emails/reviews/summary' },
        ],
        '422 phải gọi đúng PUT, GET danh sách và GET tổng hợp',
      );
    });

    it('T05-05e: 404 hides card immediately before next GET resolves, reloads both, and shows notice', async () => {
      const nextList = createDeferred<Page<EmailReviewItemDto>>();
      let listCalls = 0;
      const items = [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 })];
      const api = mockEmailReviewsApi({
        items,
        handler: (req) => {
          if (req.method === 'GET' && req.path === '/emails/reviews') {
            listCalls += 1;
            if (listCalls === 2) return nextList.promise;
          }
          if (req.method === 'PUT') {
            return Promise.reject(apiError(404, 'NOT_FOUND'));
          }
          return NOT_HANDLED;
        },
      });
      renderEmailReviews();
      await waitForCards([501]);

      fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
      const mark = api.mark();
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));

      // Card MUST disappear immediately while GET #2 is still pending!
      await waitForCards([]);
      await waitForSafe(() => listCalls === 2, 'GET danh sách kế tiếp phải đã bắt đầu');
      expectSafe(
        (document.body.textContent ?? '').includes('Không tìm thấy dữ liệu yêu cầu'),
        'Phải hiện câu lỗi 404',
      );

      nextList.resolve({ total: 0, items: [] });
      await settle();
      expectExactRequestsSince(
        api.requests,
        mark,
        [
          { method: 'PUT', path: '/emails/501/review' },
          { method: 'GET', path: '/emails/reviews' },
          { method: 'GET', path: '/emails/reviews/summary' },
        ],
        '404 phải gọi đúng PUT, GET danh sách và GET tổng hợp',
      );
    });

    it('T05-05f: 429 and network failure keep all 7 selections and note unlocked, show error, and do not retry', async () => {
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
      typeCardNote(501, 'Ghi chú giữ nguyên');
      const mark1 = api.mark();
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));

      await waitForSafe(
        () =>
          (cardScope(501).queryByRole('alert')?.textContent ?? '').includes('thao tác quá nhanh'),
        'Phải hiện câu lỗi 429 trên thẻ',
      );
      await settle();
      expectExactRequestsSince(
        api.requests,
        mark1,
        [{ method: 'PUT', path: '/emails/501/review' }],
        '429 không được tự gửi lại hay gọi thêm GET',
      );
      expectCardState(501, {
        answers: allCorrect('contact'),
        note: 'Ghi chú giữ nguyên',
        locked: false,
        saveDisabled: false,
        hasConflict: false,
        errorIncludes: 'thao tác quá nhanh',
      });

      const mark2 = api.mark();
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
      await waitForSafe(
        () => (cardScope(501).queryByRole('alert')?.textContent ?? '').includes('kết nối'),
        'Phải hiện câu lỗi mất mạng trên thẻ',
      );
      await settle();
      expectExactRequestsSince(
        api.requests,
        mark2,
        [{ method: 'PUT', path: '/emails/501/review' }],
        'Mất mạng không được tự gửi lại hay gọi thêm GET',
      );
      expectCardState(501, {
        answers: allCorrect('contact'),
        note: 'Ghi chú giữ nguyên',
        locked: false,
        saveDisabled: false,
        hasConflict: false,
        errorIncludes: 'kết nối',
      });
    });

    it('T05-05g / T05-08: scope change while PUT is pending drops result without alert, cache mutation, or invalidation', async () => {
      const deferred = createDeferred<EmailReviewItemDto>();
      let putStarted = false;
      const items = [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 })];
      mockEmailReviewsApi({
        items,
        handler: (req) => {
          if (req.method === 'PUT') {
            putStarted = true;
            return deferred.promise;
          }
          return NOT_HANDLED;
        },
      });
      const { session, queryClient } = renderEmailReviews();
      await waitForCards([501]);

      const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
      await waitForSafe(() => putStarted, 'PUT phải đã bắt đầu trước khi đổi phạm vi');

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
      expect(invalidateSpy).not.toHaveBeenCalled();
      expectExactIdSet(cardIds(), [501], 'Thẻ 501 không được bị coi là đã lưu từ PUT muộn');
      expectCardState(501, {
        answers: allNullAnswers(),
        note: '',
        locked: false,
        saveDisabled: false,
        hasConflict: false,
        errorIncludes: null,
      });
    });
  });

  it('T05-06: draft survives order shift, drops on hash change, and enters STALE_VERSION when DONE review.version changes', async () => {
    const items = [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 })];
    mockEmailReviewsApi({ items });
    const { queryClient } = renderEmailReviews();
    await waitForCards([501]);

    pickFieldAnswer(501, 'tower', false);

    // Prepend a new mail at index 0, shifting 501 to index 1 with the SAME reading_hash.
    items.unshift(makeReviewItem({ id: 500, reading_hash: REVIEW_HASH_2 }));
    await queryClient.refetchQueries({ queryKey: ['emailReviews', 'list'] });
    await waitForCards([500, 501]);

    expectCardState(501, {
      answers: { ...allNullAnswers(), tower: false },
      note: '',
      locked: false,
      hasConflict: false,
    });
    expectCardState(500, {
      answers: allNullAnswers(),
      note: '',
      locked: false,
      hasConflict: false,
    });

    // Change reading_hash of 501 -> draft must clear and notice show.
    items[1] = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_3 });
    await queryClient.refetchQueries({ queryKey: ['emailReviews', 'list'] });
    await waitForSafe(
      () => (document.body.textContent ?? '').includes('Kết quả đọc thư vừa thay đổi'),
      'Phải hiện câu báo khi reading_hash đổi',
    );
    expectCardState(501, {
      answers: allNullAnswers(),
      note: '',
      locked: false,
      hasConflict: false,
    });

    // Dedicated DONE card where ONLY review.version bumps (stale remains false, reading_hash unchanged).
    const doneV1 = makeReviewItem({
      id: 601,
      reading_hash: REVIEW_HASH_1,
      review: {
        version: 1,
        stale: false,
        correct: allCorrect(),
        note: 'Bản một',
        reviewed_by: { id: 5, full_name: 'Điều Phối Mẫu' },
        reviewed_at: '2026-12-28T10:00:00+07:00',
      },
    });
    items.push(doneV1);
    fireEvent.click(screen.getByTestId('review-tab-DONE'));
    await waitForCards([601]);

    pickFieldAnswer(601, 'tower', false);
    typeCardNote(601, 'Ghi chú đang sửa');

    items[items.length - 1] = makeReviewItem({
      id: 601,
      reading_hash: REVIEW_HASH_1,
      review: {
        version: 2,
        stale: false,
        correct: allCorrect('contact'),
        note: 'Người khác sửa',
        reviewed_by: { id: 9, full_name: 'Điều Phối Khác' },
        reviewed_at: '2026-12-29T10:05:00+07:00',
      },
    });
    await queryClient.refetchQueries({ queryKey: ['emailReviews', 'list'] });
    await waitForSafe(
      () => cardScope(601).queryByRole('button', { name: 'Tải bản mới' }) !== null,
      'Bản DONE chỉ đổi review.version phải giữ nháp và chuyển sang STALE_VERSION',
    );
    expectCardState(601, {
      answers: allCorrect('tower'),
      note: 'Ghi chú đang sửa',
      locked: true,
      saveDisabled: true,
      hasConflict: true,
    });
  });

  it('T05-07: double-click Save sends 1 PUT; slow save on A leaves B completely unlocked and keeps B draft and focus', async () => {
    const deferredA = createDeferred<EmailReviewItemDto>();
    let putAStarted = false;
    const items = [
      makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 }),
      makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 }),
    ];
    const api = mockEmailReviewsApi({
      items,
      handler: (req) => {
        if (req.method === 'PUT' && req.path === '/emails/501/review') {
          putAStarted = true;
          return deferredA.promise;
        }
        return NOT_HANDLED;
      },
    });
    renderEmailReviews();
    await waitForCards([501, 502]);

    fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    const mark = api.mark();
    const saveA = cardScope(501).getByRole('button', { name: 'Lưu' });
    fireEvent.click(saveA);
    fireEvent.click(saveA);
    await waitForSafe(() => putAStarted, 'PUT A phải đã bắt đầu');
    await settle();
    expectExactRequestsSince(
      api.requests,
      mark,
      [{ method: 'PUT', path: '/emails/501/review' }],
      'Bấm Lưu 2 lần chỉ gửi đúng 1 PUT',
    );

    // Card A is locked while saving; Card B (all 7 radios, note, markAll, Save) stays fully unlocked!
    expectCardState(501, {
      answers: allCorrect(),
      note: '',
      locked: true,
      saveDisabled: true,
    });
    expectCardState(502, {
      answers: allNullAnswers(),
      note: '',
      locked: false,
      saveDisabled: false,
    });

    pickFieldAnswer(502, 'tower', false);
    const noteB = cardScope(502).getByLabelText<HTMLTextAreaElement>('Ghi chú');
    noteB.focus();
    fireEvent.change(noteB, { target: { value: 'Đang gõ ở B' } });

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
    expectCardState(502, {
      answers: { ...allNullAnswers(), tower: false },
      note: 'Đang gõ ở B',
      locked: false,
      saveDisabled: false,
    });
    expectSafe(
      document.activeElement === noteB,
      'Lưu xong thư A không được cướp tiêu điểm đang ở ô ghi chú của thư B',
    );
  });

  it('T05-09: invalid dates send 0 GETs; Stay restores date inputs and keeps draft; Discard applies new dates', async () => {
    const items = [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 })];
    const api = mockEmailReviewsApi({ items });
    renderEmailReviews();
    await waitForCards([501]);

    const fromInput = screen.getByLabelText<HTMLInputElement>('Từ ngày');
    const toInput = screen.getByLabelText<HTMLInputElement>('Đến ngày');

    const markInvalid = api.mark();
    fireEvent.change(fromInput, { target: { value: '2026-12-30' } });
    fireEvent.change(toInput, { target: { value: '2026-12-20' } });
    await settle();
    expectExactRequestsSince(api.requests, markInvalid, [], 'Ngày sai phải gửi 0 GET');
    expectSafe(
      (document.body.textContent ?? '').includes('Đến ngày phải bằng hoặc sau Từ ngày.'),
      'Phải báo lỗi khoảng ngày ở đúng ô',
    );

    // Apply valid dates without draft (update `to` first while still < `from`, then `from` so only 1 valid transition fires).
    const markApply = api.mark();
    fireEvent.change(toInput, { target: { value: '2026-12-09' } });
    fireEvent.change(fromInput, { target: { value: '2026-12-01' } });
    await waitForSafe(() => api.since(markApply).length === 2, 'Áp bộ lọc ngày mới phải gửi 2 GET');
    expectExactRequestsSince(
      api.requests,
      markApply,
      [
        { method: 'GET', path: '/emails/reviews' },
        { method: 'GET', path: '/emails/reviews/summary' },
      ],
      'Áp bộ lọc ngày hợp lệ phải gửi đúng GET danh sách và GET tổng hợp',
    );
    expectSafe(
      api.since(markApply)[0]?.query['from'] === '2026-12-01' &&
        api.since(markApply)[0]?.query['to'] === '2026-12-09',
      'GET danh sách phải gửi đúng from/to mới',
    );

    // Draft + tab switch -> Stay keeps draft and sends 0 GETs.
    pickFieldAnswer(501, 'tower', false);
    const markStayTab = api.mark();
    fireEvent.click(screen.getByTestId('review-tab-DONE'));
    await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Đổi thẻ phải mở hộp hỏi');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Ở lại' }));
    await waitForSafe(() => screen.queryByRole('dialog') === null, 'Bấm Ở lại phải đóng hộp');
    await settle();
    expectExactRequestsSince(api.requests, markStayTab, [], 'Bấm Ở lại khi đổi thẻ không gửi GET');

    // Draft + date change -> Stay MUST restore from/to inputs back to applied AND send 0 GETs!
    const markStayDate = api.mark();
    fireEvent.change(fromInput, { target: { value: '2026-12-03' } });
    await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Đổi ngày phải mở hộp hỏi');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Ở lại' }));
    await waitForSafe(() => screen.queryByRole('dialog') === null, 'Bấm Ở lại phải đóng hộp');
    await settle();
    expectExactRequestsSince(
      api.requests,
      markStayDate,
      [],
      'Bấm Ở lại khi đổi ngày không gửi GET',
    );
    expectSafe(
      fromInput.value === '2026-12-01' && toInput.value === '2026-12-09',
      'Bấm Ở lại khi đổi ngày phải khôi phục ô ngày về đúng kỳ đang áp',
    );

    // Draft + date change -> Discard applies new date and sends exact 2 GETs.
    const markDiscardDate = api.mark();
    fireEvent.change(fromInput, { target: { value: '2026-12-02' } });
    await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Đổi ngày phải mở hộp hỏi');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ' }));
    await waitForSafe(() => api.since(markDiscardDate).length === 2, 'Chọn Bỏ phải tải kỳ mới');
    expectExactRequestsSince(
      api.requests,
      markDiscardDate,
      [
        { method: 'GET', path: '/emails/reviews' },
        { method: 'GET', path: '/emails/reviews/summary' },
      ],
      'Chọn Bỏ đổi ngày phải gửi đúng GET danh sách và GET tổng hợp',
    );
    expectSafe(
      api.since(markDiscardDate)[0]?.query['from'] === '2026-12-02' &&
        api.since(markDiscardDate)[1]?.query['from'] === '2026-12-02',
      'Cả danh sách và tổng hợp phải dùng ngày mới',
    );
  });

  it('T05-13: all handwritten reviews keys exist in both vi and en JSON files, and unknown lifecycle renders Không rõ / Unknown', async () => {
    const viReviews = viMailbox.reviews as unknown as Record<string, unknown>;
    const enReviews = enMailbox.reviews as unknown as Record<string, unknown>;
    for (const key of EXPECTED_REVIEW_I18N_KEYS) {
      const viVal = readNestedKey(viReviews, key);
      const enVal = readNestedKey(enReviews, key);
      expectSafe(
        typeof viVal === 'string' && viVal.trim().length > 0,
        'Thiếu khóa reviews trong tệp ngôn ngữ tiếng Việt',
      );
      expectSafe(
        typeof enVal === 'string' && enVal.trim().length > 0,
        'Thiếu khóa reviews trong tệp ngôn ngữ tiếng Anh',
      );
    }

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

  it('T05-14: after saving on TODO, switching to DONE and editing sends 2nd PUT with base_version 1 even while slow reload returns stale v1', async () => {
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

    // Save on TODO (v0 -> v1).
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForCards([]);
    expect(api.puts().length).toBe(1);

    // Switch to DONE -> all 7 answers, reviewer name, review time shown; Save disabled until edited.
    fireEvent.click(screen.getByTestId('review-tab-DONE'));
    await waitForCards([501]);
    expectCardState(501, {
      answers: allCorrect(),
      note: '',
      locked: false,
      saveDisabled: true,
    });
    const expectedTime = formatUserDateTime('2026-12-29T10:00:00+07:00', '—');
    const metaText = screen.getByTestId('review-meta-501').textContent ?? '';
    expectSafe(
      metaText.includes('Điều Phối Mẫu') && metaText.includes(expectedTime),
      'Thẻ Đã kiểm phải hiện cả tên người kiểm và giờ kiểm',
    );

    // Edit tower = Sai and save -> PUT #2 sends base_version 1; wait for slow DONE GET #2 to START!
    pickFieldAnswer(501, 'tower', false);
    typeCardNote(501, 'Sửa lần hai');
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(
      () => doneGetCount === 2,
      'GET DONE chậm phải đã bắt đầu trước khi thả deferred',
    );
    expectSafeEqual(
      api.puts()[1]!.body,
      {
        base_version: 1,
        reading_hash: REVIEW_HASH_1,
        correct: allCorrect('tower'),
        note: 'Sửa lần hai',
      },
      'PUT thứ hai phải gửi đúng base_version 1',
    );

    // Release slow DONE GET #2 with stale v1 -> card MUST still render v2 (tower = Sai, note = Sửa lần hai)!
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
    expectCardState(501, {
      answers: allCorrect('tower'),
      note: 'Sửa lần hai',
      locked: false,
      saveDisabled: true,
    });
  });

  it('T05-15: when draft mail disappears on reload, draft drops with neutral notice and tab switch issues exact 1 list GET without prompt', async () => {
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

    const mark = api.mark();
    fireEvent.click(screen.getByTestId('review-tab-DONE'));
    await waitForSafe(() => api.since(mark).length === 1, 'Đổi thẻ phải tải danh sách DONE');
    await settle();
    expectExactRequestsSince(
      api.requests,
      mark,
      [{ method: 'GET', path: '/emails/reviews' }],
      'Đổi thẻ khi tổng hợp không đổi kỳ chỉ gọi đúng 1 GET danh sách mới',
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('T05-16: STALE_VERSION card keeps all 7 choices and note pinned even after reload drops it, until Load latest', async () => {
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
    typeCardNote(501, 'Ghi chú khi xung đột');
    const mark409 = api.mark();
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));

    await waitForSafe(
      () => cardScope(501).queryByRole('button', { name: 'Tải bản mới' }) !== null,
      'Phải vào pha xung đột STALE_VERSION',
    );
    await settle();
    expectExactRequestsSince(
      api.requests,
      mark409,
      [{ method: 'PUT', path: '/emails/501/review' }],
      '409 STALE_VERSION không được tự gọi thêm GET',
    );

    // Background reload returns empty -> conflict card, all 7 choices, and note MUST stay pinned!
    items.length = 0;
    await queryClient.refetchQueries({ queryKey: ['emailReviews', 'list'] });
    await settle();
    expectExactIdSet(
      cardIds(),
      [501],
      'Thẻ xung đột vẫn phải còn sau khi danh sách tải lại hết thư',
    );
    expectCardState(501, {
      answers: allCorrect('equipment'),
      note: 'Ghi chú khi xung đột',
      locked: true,
      saveDisabled: true,
      hasConflict: true,
    });

    const markLoadLatest = api.mark();
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Tải bản mới' }));
    await waitForCards([]);
    await settle();
    expectExactRequestsSince(
      api.requests,
      markLoadLatest,
      [
        { method: 'GET', path: '/emails/reviews' },
        { method: 'GET', path: '/emails/reviews/summary' },
      ],
      'Bấm Tải bản mới phải gọi đúng 1 GET danh sách và 1 GET tổng hợp',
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
    expectCardState(503, {
      answers: allNullAnswers(),
      note: '',
      locked: false,
      saveDisabled: false,
    });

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

  it('T05-19: saving on DONE keeps saved v2 over slow stale v1 GET, sends base_version 2 on next edit, and clears saved mark once server catches up', async () => {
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

    const { queryClient } = renderEmailReviews();
    await waitForSafe(() => screen.queryByTestId('review-tab-DONE') !== null, 'Tab phải hiện');
    fireEvent.click(screen.getByTestId('review-tab-DONE'));
    await waitForCards([501]);

    // Edit tower = Sai and note, save -> v1 -> v2; wait for slow DONE GET #2 to START!
    pickFieldAnswer(501, 'tower', false);
    typeCardNote(501, 'Bản hai');
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(
      () => doneGetCount === 2,
      'GET DONE chậm phải đã bắt đầu trước khi thả deferred',
    );

    // Release slow reload with stale v1 -> card MUST show v2 (all 7 answers, note, reviewer, time)!
    staleReload.resolve({ total: 1, items: [v1Item] });
    await settle();
    expectCardState(501, {
      answers: allCorrect('tower'),
      note: 'Bản hai',
      locked: false,
      saveDisabled: true,
    });
    const v2Time = formatUserDateTime('2026-12-29T10:00:00+07:00', '—');
    expectSafe(
      (screen.getByTestId('review-meta-501').textContent ?? '').includes('Điều Phối Mẫu') &&
        (screen.getByTestId('review-meta-501').textContent ?? '').includes(v2Time),
      'Thẻ phải giữ tên và giờ kiểm của bản vừa lưu',
    );

    // Edit contact = Sai and save -> PUT #2 sends base_version 2 -> server moves to v3.
    pickFieldAnswer(501, 'contact', false);
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(() => api.puts().length === 2, 'Phải gửi PUT thứ hai');
    await settle();
    expectSafeEqual(
      api.puts()[1]!.body,
      {
        base_version: 2,
        reading_hash: REVIEW_HASH_1,
        correct: allCorrect('tower', 'contact'),
        note: 'Bản hai',
      },
      'Sửa tiếp sau bản vừa lưu phải gửi đúng base_version 2',
    );

    // Once server catches up with v3, saved mark is dropped so server's v3 renders directly.
    items[0] = makeReviewItem({
      id: 501,
      reading_hash: REVIEW_HASH_1,
      review: {
        version: 3,
        stale: false,
        correct: allCorrect('tower', 'contact'),
        note: 'Bản ba từ máy chủ',
        reviewed_by: { id: 5, full_name: 'Điều Phối Mẫu' },
        reviewed_at: '2026-12-29T11:00:00+07:00',
      },
    });
    await queryClient.refetchQueries({ queryKey: ['emailReviews', 'list'] });
    await settle();
    expectCardState(501, {
      answers: allCorrect('tower', 'contact'),
      note: 'Bản ba từ máy chủ',
      locked: false,
      saveDisabled: true,
    });
  });

  it('T05-20: leaving screen with draft blocks via useBlocker (Stay keeps, Discard leaves), and session expiry redirects without prompt', async () => {
    const items = [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 })];
    mockEmailReviewsApi({ items });
    const { router, session } = renderEmailReviews();
    await waitForCards([501]);

    pickFieldAnswer(501, 'tower', false);

    act(() => {
      router().navigate('/tai-khoan');
    });
    await waitForSafe(
      () => screen.queryByRole('dialog') !== null,
      'Rời màn khi còn nháp phải mở hộp hỏi',
    );
    expect(router().pathname).toBe('/kiem-tra-doc-thu');

    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Ở lại' }));
    await waitForSafe(() => screen.queryByRole('dialog') === null, 'Bấm Ở lại phải đóng hộp');
    expect(router().pathname).toBe('/kiem-tra-doc-thu');
    expectCardState(501, {
      answers: { ...allNullAnswers(), tower: false },
      note: '',
      locked: false,
    });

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

  it('T05-22a: GET source 403 while /me hangs clears screen, note input, draft, saved, and all caches', async () => {
    const sourceDeferred = createDeferred<EmailSourceDto>();
    let sourceStarted = false;
    const items = [
      makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 }),
      makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 }),
    ];
    mockEmailReviewsApi({
      items,
      handler: (req) => {
        if (req.method === 'GET' && req.path === '/emails/501/source') {
          sourceStarted = true;
          return sourceDeferred.promise;
        }
        return NOT_HANDLED;
      },
    });
    const session = reviewSession(['email.handle'], { hangRefresh: true });
    const { queryClient, router } = renderEmailReviews({ session });
    await waitForCards([501, 502]);

    // Save 502 so `saved` is populated, create draft + note on 501, seed mailbox & equipment caches, open real source panel.
    fireEvent.click(cardScope(502).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    fireEvent.click(cardScope(502).getByRole('button', { name: 'Lưu' }));
    await waitForCards([501]);
    seedMailboxAndEquipmentCaches(queryClient);

    pickFieldAnswer(501, 'tower', false);
    typeCardNote(501, NOTE_CANARY);
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Xem thư gốc' }));
    await waitForSafe(() => sourceStarted, 'GET thư gốc phải đã bắt đầu');

    // Also open discard modal before 403 arrives to verify 403 closes it immediately.
    fireEvent.click(screen.getByTestId('review-tab-DONE'));
    await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Hộp hỏi phải đang mở');

    sourceDeferred.reject(apiError(403, 'FORBIDDEN'));
    await waitForSafe(
      () => screen.queryByRole('button', { name: 'Thử lại' }) !== null,
      'GET thư gốc 403 phải đưa cả màn vào trạng thái từ chối',
    );
    await settle();

    expectNoSensitiveTextOnScreen();
    expect(screen.queryByTestId('email-reviews-summary')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expectUserCachesClean(queryClient);

    // Leaving screen must not prompt because drafts were wiped.
    act(() => {
      router().navigate('/tai-khoan');
    });
    await waitForSafe(
      () => router().pathname === '/tai-khoan',
      'Rời màn sau 403 thư gốc không được hỏi',
    );
  });

  it('T05-22b: GET list, GET summary, and PUT 403 with source panel open wipe all data/caches and block late 200s before and after Retry', async () => {
    const sources: Array<'list' | 'summary' | 'put'> = ['list', 'summary', 'put'];

    for (const trigger of sources) {
      const oldList = createDeferred<Page<EmailReviewItemDto>>();
      const oldSummary = createDeferred<EmailReviewSummaryDto>();
      const oldSource = createDeferred<EmailSourceDto>();
      const newList = createDeferred<Page<EmailReviewItemDto>>();
      const newSummary = createDeferred<EmailReviewSummaryDto>();
      let listAttempt = 0;
      let summaryAttempt = 0;
      let sourceAttempt = 0;
      let phase: 'init' | 'deny' | 'retry' = 'init';

      const items = [
        makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 }),
        makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 }),
      ];
      const api = mockEmailReviewsApi({
        items,
        handler: (req) => {
          if (req.method === 'GET' && req.path === '/emails/reviews') {
            listAttempt += 1;
            if (phase === 'init') return NOT_HANDLED;
            if (phase === 'deny') {
              return trigger === 'list'
                ? Promise.reject(apiError(403, 'FORBIDDEN'))
                : oldList.promise;
            }
            return newList.promise;
          }
          if (req.method === 'GET' && req.path === '/emails/reviews/summary') {
            summaryAttempt += 1;
            if (phase === 'init') return NOT_HANDLED;
            if (phase === 'deny') {
              return trigger === 'summary'
                ? Promise.reject(apiError(403, 'FORBIDDEN'))
                : oldSummary.promise;
            }
            return newSummary.promise;
          }
          if (req.method === 'GET' && req.path === '/emails/501/source') {
            sourceAttempt += 1;
            return sourceAttempt === 1 ? DEFAULT_SOURCE : oldSource.promise;
          }
          if (req.method === 'PUT' && req.path === '/emails/501/review') {
            return Promise.reject(apiError(403, 'FORBIDDEN'));
          }
          return NOT_HANDLED;
        },
      });

      const session = reviewSession(['email.handle'], { hangRefresh: true });
      const { queryClient, unmount } = renderEmailReviews({ session });
      await waitForCards([501, 502]);

      // Save 502 so `saved` is populated, open real source panel, create draft + note, seed caches.
      fireEvent.click(cardScope(502).getByRole('button', { name: 'Đánh dấu đúng hết' }));
      fireEvent.click(cardScope(502).getByRole('button', { name: 'Lưu' }));
      await waitForCards([501]);

      fireEvent.click(cardScope(501).getByRole('button', { name: 'Xem thư gốc' }));
      await waitForSafe(
        () => screen.queryByTestId('email-source-content') !== null,
        `[${trigger}] Thư gốc phải mở thật trước khi 403`,
      );
      seedMailboxAndEquipmentCaches(queryClient);
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
      typeCardNote(501, NOTE_CANARY);

      phase = 'deny';
      // Start in-flight background GETs for the other endpoints so we can resolve late 200s before and after Retry!
      void queryClient.refetchQueries({ queryKey: ['mailbox', 'source'] });
      if (trigger === 'list') {
        void queryClient.refetchQueries({ queryKey: ['emailReviews', 'summary'] });
        void queryClient.refetchQueries({ queryKey: ['emailReviews', 'list'] });
      } else if (trigger === 'summary') {
        void queryClient.refetchQueries({ queryKey: ['emailReviews', 'list'] });
        void queryClient.refetchQueries({ queryKey: ['emailReviews', 'summary'] });
      } else {
        void queryClient.refetchQueries({ queryKey: ['emailReviews', 'list'] });
        void queryClient.refetchQueries({ queryKey: ['emailReviews', 'summary'] });
        fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
      }

      await waitForSafe(
        () => screen.queryByRole('button', { name: 'Thử lại' }) !== null,
        `[${trigger}] 403 phải đưa toàn màn vào trạng thái từ chối`,
      );
      await settle();

      expectNoSensitiveTextOnScreen();
      expect(screen.queryByTestId('email-reviews-summary')).toBeNull();
      expectUserCachesClean(queryClient);

      // Late 200s arriving BEFORE clicking Retry must not resurrect data or enter readable cache.
      oldSource.resolve(DEFAULT_SOURCE);
      if (trigger === 'put') oldSummary.resolve(makeSummary(items));
      await settle();
      expectNoSensitiveTextOnScreen();
      expectUserCachesClean(queryClient);

      // Click Retry while new GETs are pending -> exact 2 fresh GETs and old data must NEVER appear!
      phase = 'retry';
      const listBeforeRetry = listAttempt;
      const summaryBeforeRetry = summaryAttempt;
      const markRetry = api.mark();
      fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
      await waitForSafe(
        () => listAttempt > listBeforeRetry && summaryAttempt > summaryBeforeRetry,
        `[${trigger}] Bấm Thử lại phải gửi GET danh sách và tổng hợp mới`,
      );
      expectExactRequestsSince(
        api.requests,
        markRetry,
        [
          { method: 'GET', path: '/emails/reviews' },
          { method: 'GET', path: '/emails/reviews/summary' },
        ],
        `[${trigger}] Bấm Thử lại phải gửi đúng GET danh sách và GET tổng hợp`,
      );

      // Late 200s arriving AFTER clicking Retry while new GETs are still pending must also never show or enter cache!
      if (trigger === 'list') oldSummary.resolve(makeSummary(items));
      if (trigger === 'summary' || trigger === 'put')
        oldList.resolve({ total: 1, items: [items[0]!] });
      await settle();
      expectNoSensitiveTextOnScreen();
      expect(cardIds().length).toBe(0);
      expectSafe(
        queryClient
          .getQueryCache()
          .findAll({ queryKey: ['emailReviews'] })
          .filter((q) => q.state.data !== undefined).length === 0,
        '200 cũ về sau Thử lại không được vào cache đọc được',
      );

      newList.resolve({ total: 0, items: [] });
      newSummary.resolve(makeSummary([]));
      await waitForSafe(
        () => screen.queryByTestId('email-reviews-summary') !== null,
        `[${trigger}] GET mới trả rỗng phải hiện màn sạch`,
      );
      expectNoSensitiveTextOnScreen();
      unmount();
    }
  });

  it('T05-22c: late PUT 403 after Discard, leave, and reopen in same session denies new screen and cleans cache; session switch ignores it', async () => {
    const put1 = createDeferred<EmailReviewItemDto>();
    let put1Started = false;
    const items = [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 })];
    mockEmailReviewsApi({
      items,
      handler: (req) => {
        if (req.method === 'PUT' && req.path === '/emails/501/review') {
          put1Started = true;
          return put1.promise;
        }
        return NOT_HANDLED;
      },
    });

    const session = reviewSession(['email.handle']);
    const { queryClient, router, unmount } = renderEmailReviews({ session });
    await waitForCards([501]);

    // Start PUT 1, leave screen by choosing Discard, then reopen EM-03 in the SAME session.
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(() => put1Started, 'PUT 1 phải đã bắt đầu');

    act(() => {
      router().navigate('/tai-khoan');
    });
    await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Rời màn phải mở hộp hỏi');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ' }));
    await waitForSafe(() => router().pathname === '/tai-khoan', 'Chọn Bỏ phải rời màn');

    // Reopen EM-03 in the same session.
    act(() => {
      router().navigate('/kiem-tra-doc-thu');
    });
    await waitForCards([501]);
    seedMailboxAndEquipmentCaches(queryClient);

    // Old PUT 1 returns 403 -> newly opened screen enters denied state and caches are wiped!
    put1.reject(apiError(403, 'FORBIDDEN'));
    await waitForSafe(
      () => screen.queryByRole('button', { name: 'Thử lại' }) !== null,
      'PUT cũ trả 403 cùng phiên phải đưa màn mở lại vào trạng thái từ chối',
    );
    await settle();
    expectNoSensitiveTextOnScreen();
    expectUserCachesClean(queryClient);
    unmount();

    // Part 2: switch session (new user + bumped scope generation) before PUT returns 403 -> new session untouched!
    const put2 = createDeferred<EmailReviewItemDto>();
    let put2Started = false;
    mockEmailReviewsApi({
      items: [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 })],
      handler: (req) => {
        if (req.method === 'PUT' && req.path === '/emails/501/review') {
          put2Started = true;
          return put2.promise;
        }
        return NOT_HANDLED;
      },
    });
    const session2 = reviewSession(['email.handle'], { id: 5 });
    const view2 = renderEmailReviews({ session: session2 });
    await waitForCards([501]);

    fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(() => put2Started, 'PUT 2 phải đã bắt đầu');

    // Switch session (same user re-authenticated with bumped scope generation) before PUT 2 resolves!
    act(() => {
      session2.bumpScopeGeneration();
      session2.update({
        me: makeMe({ id: 5, roles: ['COORD'], permissions: ['email.handle'] }),
        scopeSeq: 1,
      });
    });
    await waitForCards([501]);
    seedMailboxAndEquipmentCaches(view2.queryClient, 5);

    put2.reject(apiError(403, 'FORBIDDEN'));
    await settle();
    expectExactIdSet(cardIds(), [501], 'Đổi phiên trước khi PUT cũ 403 không được đụng phiên mới');
    expect(screen.queryByRole('button', { name: 'Thử lại' })).toBeNull();
    expectSafe(
      view2.queryClient
        .getQueryCache()
        .findAll({ queryKey: ['mailbox'] })
        .filter((q) => q.queryKey[2] === 5 && q.state.data !== undefined).length > 0,
      'Cache của phiên mới không được bị xóa',
    );
  });

  it('T05-22d: GET source 404 keeps review cards and draft intact', async () => {
    const items = [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 })];
    mockEmailReviewsApi({
      items,
      handler: (req) =>
        req.method === 'GET' && req.path === '/emails/501/source'
          ? Promise.reject(apiError(404, 'NOT_FOUND'))
          : NOT_HANDLED,
    });
    renderEmailReviews();
    await waitForCards([501]);

    pickFieldAnswer(501, 'tower', false);
    typeCardNote(501, 'Nháp giữ nguyên khi thư gốc 404');
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Xem thư gốc' }));
    await settle();

    expectExactIdSet(cardIds(), [501], 'Thư gốc 404 không được làm mất thẻ');
    expect(screen.queryByTestId('email-reviews-summary')).not.toBeNull();
    expectCardState(501, {
      answers: { ...allNullAnswers(), tower: false },
      note: 'Nháp giữ nguyên khi thư gốc 404',
      locked: false,
    });
  });

  it('T05-23a: PUT A pending -> B saves (L2 still has A) -> PUT A 404 hides A immediately & purges cache, cancels in-flight first GET, stays hidden on GET error, reappears on fresh GET with A', async () => {
    const putA = createDeferred<EmailReviewItemDto>();
    const getAfter404 = createDeferred<Page<EmailReviewItemDto>>();
    let putAStarted = false;
    let holdNextDoneGet = false;
    let heldGetStarted = false;
    let failNextDoneGet = false;

    const itemA = makeReviewItem({
      id: 501,
      reading_hash: REVIEW_HASH_1,
      review: {
        version: 1,
        stale: false,
        correct: allCorrect(),
        note: 'A v1',
        reviewed_by: { id: 5, full_name: 'Điều Phối Mẫu' },
        reviewed_at: '2026-12-28T10:00:00+07:00',
      },
    });
    const itemB = makeReviewItem({
      id: 502,
      reading_hash: REVIEW_HASH_2,
      review: {
        version: 1,
        stale: false,
        correct: allCorrect(),
        note: 'B v1',
        reviewed_by: { id: 5, full_name: 'Điều Phối Mẫu' },
        reviewed_at: '2026-12-28T10:00:00+07:00',
      },
    });
    const items = [itemA, itemB];

    mockEmailReviewsApi({
      items,
      handler: (req) => {
        if (req.method === 'PUT' && req.path === '/emails/501/review') {
          putAStarted = true;
          return putA.promise;
        }
        if (
          req.method === 'GET' &&
          req.path === '/emails/reviews' &&
          req.query['status'] === 'DONE'
        ) {
          if (holdNextDoneGet) {
            holdNextDoneGet = false;
            heldGetStarted = true;
            return getAfter404.promise;
          }
          if (failNextDoneGet) {
            failNextDoneGet = false;
            return Promise.reject(apiError(500, 'INTERNAL_ERROR'));
          }
        }
        return NOT_HANDLED;
      },
    });

    const { queryClient, unmount } = renderEmailReviews();
    await waitForSafe(() => screen.queryByTestId('review-tab-DONE') !== null, 'Tab phải hiện');
    fireEvent.click(screen.getByTestId('review-tab-DONE'));
    await waitForCards([501, 502]);

    // Step 1: Start PUT A (pending).
    pickFieldAnswer(501, 'tower', false);
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(() => putAStarted, 'PUT A phải đã bắt đầu');

    // Step 2: Save B -> succeeds and reloads list to L2 (still containing A and B v2!).
    pickFieldAnswer(502, 'contact', false);
    fireEvent.click(cardScope(502).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(
      () =>
        within(screen.getByTestId('review-field-502-contact'))
          .getByRole('radio', { name: 'Sai' })
          .getAttribute('aria-checked') === 'true' &&
        cardScope(502).getByRole('button', { name: 'Lưu' }).hasAttribute('disabled'),
      'B phải lưu xong và danh sách L2 đã về',
    );
    await settle();
    expectExactIdSet(cardIds(), [501, 502], 'L2 vẫn còn A và B');

    // Seed mailbox cache to verify purgeMails runs on 404.
    seedMailboxAndEquipmentCaches(queryClient);
    holdNextDoneGet = true;

    // Step 3: PUT A returns 404 while next GET is held pending!
    putA.reject(apiError(404, 'NOT_FOUND'));
    await waitForCards([502]);
    await waitForSafe(() => heldGetStarted, 'GET kế tiếp sau 404 phải đã bắt đầu');

    // A vanished IMMEDIATELY on screen and mailbox cache is purged, B stays completely intact!
    expectSafe(
      queryClient
        .getQueryCache()
        .findAll({ queryKey: ['mailbox'] })
        .filter((q) => q.state.data !== undefined).length === 0,
      '404 phải xóa sạch cache mailbox của người dùng',
    );
    expectCardState(502, {
      answers: allCorrect('contact'),
      note: 'B v1',
      locked: false,
      saveDisabled: true,
    });

    // Step 4: Next GET fails with 500 -> A STILL stays hidden, B remains visible!
    getAfter404.reject(apiError(500, 'INTERNAL_ERROR'));
    await waitForSafe(
      () => screen.queryByRole('button', { name: 'Thử lại' }) !== null,
      'GET mới lỗi phải hiện nút Thử lại',
    );
    expectExactIdSet(cardIds(), [502], 'GET mới trả lỗi thì A vẫn phải ẩn, B còn nguyên');

    // Step 5: Retry succeeds with A still in server list -> hidden is cleared, A reappears!
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    await waitForCards([501, 502]);
    unmount();

    // Part 2: Verify cancel-before-invalidate when a first GET (data === undefined) is in flight!
    const putA2 = createDeferred<EmailReviewItemDto>();
    const oldFirstDoneGet = createDeferred<Page<EmailReviewItemDto>>();
    const newDoneGet = createDeferred<Page<EmailReviewItemDto>>();
    let putA2Started = false;
    let doneCalls = 0;

    mockEmailReviewsApi({
      items: [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 })],
      handler: (req) => {
        if (req.method === 'PUT' && req.path === '/emails/501/review') {
          putA2Started = true;
          return putA2.promise;
        }
        if (
          req.method === 'GET' &&
          req.path === '/emails/reviews' &&
          req.query['status'] === 'DONE'
        ) {
          doneCalls += 1;
          return doneCalls === 1 ? oldFirstDoneGet.promise : newDoneGet.promise;
        }
        return NOT_HANDLED;
      },
    });

    renderEmailReviews();
    await waitForCards([501]);

    // Start PUT A2 on TODO, then Discard & switch to DONE so DONE's first GET is in flight.
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(() => putA2Started, 'PUT A2 phải đã bắt đầu');

    fireEvent.click(screen.getByTestId('review-tab-DONE'));
    await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Đổi thẻ phải mở hộp hỏi');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ' }));
    await waitForSafe(() => doneCalls === 1, 'GET đầu tiên của DONE phải đang chạy');

    // PUT A2 returns 404 -> cancels oldFirstDoneGet and starts newDoneGet!
    putA2.reject(apiError(404, 'NOT_FOUND'));
    await waitForSafe(() => doneCalls === 2, 'Phải hủy GET cũ rồi mới phát GET mới');

    // Old cancelled GET resolves late with A -> MUST NOT resurrect A!
    oldFirstDoneGet.resolve({ total: 1, items: [itemA] });
    await settle();
    expectExactIdSet(cardIds(), [], 'GET cũ về muộn không được dựng lại A');

    // New GET resolves with only B -> B renders cleanly.
    newDoneGet.resolve({ total: 1, items: [itemB] });
    await waitForCards([502]);
  });

  it('T05-23b: 422 hides immediately across L1->L2, two interleaved 404s hide both, and 404 after discarded draft hides silently', async () => {
    // Part 1: 422 across L1 -> L2 + error + reappear.
    const putA = createDeferred<EmailReviewItemDto>();
    const nextGet = createDeferred<Page<EmailReviewItemDto>>();
    let putAStarted = false;
    let holdNextGet = false;
    let heldStarted = false;

    const itemA = makeReviewItem({
      id: 501,
      reading_hash: REVIEW_HASH_1,
      review: {
        version: 1,
        stale: false,
        correct: allCorrect(),
        note: null,
        reviewed_by: { id: 5, full_name: 'Điều Phối Mẫu' },
        reviewed_at: '2026-12-28T10:00:00+07:00',
      },
    });
    const itemB = makeReviewItem({
      id: 502,
      reading_hash: REVIEW_HASH_2,
      review: {
        version: 1,
        stale: false,
        correct: allCorrect(),
        note: null,
        reviewed_by: { id: 5, full_name: 'Điều Phối Mẫu' },
        reviewed_at: '2026-12-28T10:00:00+07:00',
      },
    });
    const items = [itemA, itemB];

    mockEmailReviewsApi({
      items,
      handler: (req) => {
        if (req.method === 'PUT' && req.path === '/emails/501/review') {
          putAStarted = true;
          return putA.promise;
        }
        if (
          req.method === 'GET' &&
          req.path === '/emails/reviews' &&
          req.query['status'] === 'DONE'
        ) {
          if (holdNextGet) {
            holdNextGet = false;
            heldStarted = true;
            return nextGet.promise;
          }
        }
        return NOT_HANDLED;
      },
    });

    const view1 = renderEmailReviews();
    await waitForSafe(() => screen.queryByTestId('review-tab-DONE') !== null, 'Tab phải hiện');
    fireEvent.click(screen.getByTestId('review-tab-DONE'));
    await waitForCards([501, 502]);

    pickFieldAnswer(501, 'tower', false);
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(() => putAStarted, 'PUT A phải đã bắt đầu');

    pickFieldAnswer(502, 'contact', false);
    fireEvent.click(cardScope(502).getByRole('button', { name: 'Lưu' }));
    await settle();
    holdNextGet = true;

    putA.reject(apiError(422, 'EMAIL_STATE_NOT_ALLOWED'));
    await waitForCards([502]);
    await waitForSafe(() => heldStarted, 'GET kế tiếp sau 422 phải đã bắt đầu');
    expectSafe(
      (document.body.textContent ?? '').includes('không dùng được với trạng thái hiện tại'),
      'Phải hiện câu lỗi 422',
    );
    nextGet.resolve({ total: 2, items });
    await waitForCards([501, 502]);
    view1.unmount();

    // Part 2: Two interleaved 404s hide BOTH A and B while GETs are held, and discarding before 404 hides without notice!
    const put1 = createDeferred<EmailReviewItemDto>();
    const put2 = createDeferred<EmailReviewItemDto>();
    const getHeld1 = createDeferred<Page<EmailReviewItemDto>>();
    const getHeld2 = createDeferred<Page<EmailReviewItemDto>>();
    let p1Started = false;
    let p2Started = false;
    let listCalls = 0;

    const todoItems = [
      makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 }),
      makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 }),
      makeReviewItem({ id: 503, reading_hash: REVIEW_HASH_3 }),
    ];
    mockEmailReviewsApi({
      items: todoItems,
      handler: (req) => {
        if (req.method === 'PUT' && req.path === '/emails/501/review') {
          p1Started = true;
          return put1.promise;
        }
        if (req.method === 'PUT' && req.path === '/emails/502/review') {
          p2Started = true;
          return put2.promise;
        }
        if (req.method === 'GET' && req.path === '/emails/reviews') {
          listCalls += 1;
          if (listCalls === 2) return getHeld1.promise;
          if (listCalls === 3) return getHeld2.promise;
        }
        return NOT_HANDLED;
      },
    });

    const view2 = renderEmailReviews();
    await waitForCards([501, 502, 503]);

    fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    fireEvent.click(cardScope(502).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    fireEvent.click(cardScope(502).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(() => p1Started && p2Started, 'Cả hai PUT phải đã bắt đầu');

    // Discard all drafts via date change -> Cancel? No, discard via switching to same filter or reverting?
    // Test 1: interleaved 404 on 501 then 502 -> BOTH hidden while GETs are held!
    put1.reject(apiError(404, 'NOT_FOUND'));
    await waitForCards([502, 503]);
    await waitForSafe(() => listCalls === 2, 'GET sau 404 thứ nhất phải đã bắt đầu');

    put2.reject(apiError(404, 'NOT_FOUND'));
    await waitForCards([503]);
    await waitForSafe(() => listCalls === 3, 'GET sau 404 thứ hai phải đã bắt đầu');
    expectExactIdSet(cardIds(), [503], 'Hai PUT 404 xen kẽ phải ẩn cả 501 và 502, giữ nguyên 503');
    getHeld2.resolve({ total: 1, items: [todoItems[2]!] });
    await settle();
    view2.unmount();

    // Part 3: Already discarded draft A (by reverting via editing back or discarding before 404) -> 404 STILL hides A, NO notice!
    const put3 = createDeferred<EmailReviewItemDto>();
    const holdAfterDiscard404 = createDeferred<Page<EmailReviewItemDto>>();
    let p3Started = false;
    let todoCalls = 0;
    const discardItems = [
      makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 }),
      makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 }),
    ];
    mockEmailReviewsApi({
      items: discardItems,
      handler: (req) => {
        if (req.method === 'PUT' && req.path === '/emails/501/review') {
          p3Started = true;
          return put3.promise;
        }
        if (
          req.method === 'GET' &&
          req.path === '/emails/reviews' &&
          req.query['status'] === 'TODO'
        ) {
          todoCalls += 1;
          if (todoCalls === 3) return holdAfterDiscard404.promise;
        }
        return NOT_HANDLED;
      },
    });

    renderEmailReviews();
    await waitForCards([501, 502]);
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(() => p3Started, 'PUT 3 phải đã bắt đầu');

    // Discard draft via switching date, which reloads TODO with 501 and 502 still present (no draft now!).
    const fromInput = screen.getByLabelText<HTMLInputElement>('Từ ngày');
    fireEvent.change(fromInput, { target: { value: '2026-12-02' } });
    await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Đổi ngày phải mở hộp hỏi');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ' }));
    await waitForSafe(() => todoCalls === 2, 'Sau khi bỏ nháp, trang mới phải tải xong');
    await waitForCards([501, 502]);

    // Now old PUT 3 returns 404 -> A MUST still hide immediately, with ZERO notice alert!
    put3.reject(apiError(404, 'NOT_FOUND'));
    await waitForCards([502]);
    await waitForSafe(() => todoCalls === 3, 'GET kế tiếp sau 404 phải đã bắt đầu');
    expect(screen.queryAllByRole('alert').length).toBe(0);
    holdAfterDiscard404.resolve({ total: 1, items: [discardItems[1]!] });
    await settle();
  });

  it('T05-24a (screen: hashChanged + 429): PUT A pending while B triggers reload keeps H1 during save, drops draft on 429, and re-saving sends new hash', async () => {
    const putA = createDeferred<EmailReviewItemDto>();
    let putA1Started = false;
    let putCountA = 0;
    const items = [
      makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 }),
      makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 }),
    ];
    const api = mockEmailReviewsApi({
      items,
      handler: (req) => {
        if (req.method === 'PUT' && req.path === '/emails/501/review') {
          putCountA += 1;
          if (putCountA === 1) {
            putA1Started = true;
            return putA.promise;
          }
        }
        return NOT_HANDLED;
      },
    });
    renderEmailReviews();
    await waitForCards([501, 502]);

    fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(() => putA1Started, 'PUT A phải đã bắt đầu');

    // Server reprocesses A to H3, and saving B triggers reload!
    items[0] = makeReviewItem({
      id: 501,
      reading_hash: REVIEW_HASH_3,
      reading: { fault_description: 'Mô tả bản đọc mới H3' },
    });
    fireEvent.click(cardScope(502).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    fireEvent.click(cardScope(502).getByRole('button', { name: 'Lưu' }));
    await waitForCards([501]);

    // While PUT A is still pending, card A MUST still display H1's reading, NOT H3!
    expectSafe(
      !(
        cardScope(501).getByTestId('review-field-501-fault_description').textContent ?? ''
      ).includes('Mô tả bản đọc mới H3'),
      'Trong lúc lưu, bản đang nhìn của A vẫn phải là bản chụp H1',
    );

    // PUT A returns 429 -> draft drops, readingChanged notice shows, card updates to H3 cleanly!
    putA.reject(apiError(429, 'RATE_LIMITED'));
    await waitForSafe(
      () => (document.body.textContent ?? '').includes('Kết quả đọc thư vừa thay đổi'),
      'Khác hash + 429 phải xóa nháp và hiện câu báo đổi kết quả đọc',
    );
    expectCardState(501, {
      answers: allNullAnswers(),
      note: '',
      locked: false,
      hasConflict: false,
      errorIncludes: null,
    });

    // Re-selecting & saving A MUST send reading_hash = H3 (not H1)!
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForCards([]);
    expectSafe(
      api.puts().at(-1)?.body['reading_hash'] === REVIEW_HASH_3,
      'Chọn lại và lưu sau đổi hash phải gửi đúng reading_hash mới',
    );
  });

  it('T05-24b (screen: missing + network): PUT A pending while B reload removes A drops draft with neutral notice and keeps other draft intact', async () => {
    const putA = createDeferred<EmailReviewItemDto>();
    let putAStarted = false;
    const items = [
      makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 }),
      makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 }),
      makeReviewItem({ id: 503, reading_hash: REVIEW_HASH_3 }),
    ];
    mockEmailReviewsApi({
      items,
      handler: (req) => {
        if (req.method === 'PUT' && req.path === '/emails/501/review') {
          putAStarted = true;
          return putA.promise;
        }
        return NOT_HANDLED;
      },
    });
    renderEmailReviews();
    await waitForCards([501, 502, 503]);

    fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(() => putAStarted, 'PUT A phải đã bắt đầu');

    pickFieldAnswer(503, 'tower', false);
    // Remove A from server list, then save B to trigger reload.
    items.splice(0, 1);
    fireEvent.click(cardScope(502).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    fireEvent.click(cardScope(502).getByRole('button', { name: 'Lưu' }));
    await settle();

    // While PUT A is still pending, A stays visible (pinned) alongside 503!
    expectExactIdSet(cardIds(), [501, 503], 'Trong lúc lưu, A phải còn trên màn dù mất khỏi trang');

    // PUT A fails with network error -> A removed with removedFromPage notice, 503 draft intact!
    putA.reject(new TypeError('Failed to fetch'));
    await waitForCards([503]);
    expectSafe(
      (document.body.textContent ?? '').includes(
        'Thư này không còn ở trang đang xem nên phần đang chọn đã bỏ.',
      ),
      'Mất khỏi trang + mất mạng phải bỏ nháp và hiện câu báo trung tính',
    );
    expectCardState(503, {
      answers: { ...allNullAnswers(), tower: false },
      note: '',
      locked: false,
    });
  });

  it('T05-24c (screen: versionChanged + network): PUT A pending while B saves on DONE enters STALE_VERSION keeping snapshot and B intact', async () => {
    const putA = createDeferred<EmailReviewItemDto>();
    let putAStarted = false;
    const itemA = makeReviewItem({
      id: 501,
      reading_hash: REVIEW_HASH_1,
      review: {
        version: 1,
        stale: false,
        correct: allCorrect(),
        note: 'A v1',
        reviewed_by: { id: 5, full_name: 'Điều Phối Mẫu' },
        reviewed_at: '2026-12-28T10:00:00+07:00',
      },
    });
    const itemB = makeReviewItem({
      id: 502,
      reading_hash: REVIEW_HASH_2,
      review: {
        version: 1,
        stale: false,
        correct: allCorrect(),
        note: 'B v1',
        reviewed_by: { id: 5, full_name: 'Điều Phối Mẫu' },
        reviewed_at: '2026-12-28T10:00:00+07:00',
      },
    });
    const items = [itemA, itemB];
    mockEmailReviewsApi({
      items,
      handler: (req) => {
        if (req.method === 'PUT' && req.path === '/emails/501/review') {
          putAStarted = true;
          return putA.promise;
        }
        return NOT_HANDLED;
      },
    });
    renderEmailReviews();
    await waitForSafe(() => screen.queryByTestId('review-tab-DONE') !== null, 'Tab phải hiện');
    fireEvent.click(screen.getByTestId('review-tab-DONE'));
    await waitForCards([501, 502]);

    pickFieldAnswer(501, 'tower', false);
    typeCardNote(501, 'Ghi chú bản cũ');
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(() => putAStarted, 'PUT A phải đã bắt đầu');

    // Another reviewer updates A on server (same hash, version 1 -> 2), then saving B triggers a real GET reload!
    items[0] = makeReviewItem({
      id: 501,
      reading_hash: REVIEW_HASH_1,
      review: {
        version: 2,
        stale: false,
        correct: allCorrect('contact'),
        note: 'Người khác sửa',
        reviewed_by: { id: 9, full_name: 'Điều Phối Khác' },
        reviewed_at: '2026-12-29T10:05:00+07:00',
      },
    });
    pickFieldAnswer(502, 'contact', false);
    fireEvent.click(cardScope(502).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(
      () =>
        within(screen.getByTestId('review-field-502-contact'))
          .getByRole('radio', { name: 'Sai' })
          .getAttribute('aria-checked') === 'true' &&
        cardScope(502).queryByRole('button', { name: 'Lưu' })?.hasAttribute('disabled') === true,
      'B phải lưu xong và tải lại danh sách DONE có A v2',
    );
    await settle();

    putA.reject(new TypeError('Failed to fetch'));
    await waitForSafe(
      () => cardScope(501).queryByRole('button', { name: 'Tải bản mới' }) !== null,
      'Khác version + mất mạng phải chuyển sang STALE_VERSION',
    );
    expectCardState(501, {
      answers: allCorrect('tower'),
      note: 'Ghi chú bản cũ',
      locked: true,
      saveDisabled: true,
      hasConflict: true,
    });
    expectCardState(502, {
      answers: allCorrect('contact'),
      note: 'B v1',
      locked: false,
      saveDisabled: true,
    });
  });

  it('T05-25: auto-closing date-change modal when last draft disappears restores dates; invalid dates without modal stay', async () => {
    // Path 1: last draft disappears because PUT succeeded while date modal is open.
    {
      const putA = createDeferred<EmailReviewItemDto>();
      let putAStarted = false;
      const items = [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 })];
      const api = mockEmailReviewsApi({
        items,
        handler: (req) => {
          if (req.method === 'PUT') {
            putAStarted = true;
            return putA.promise;
          }
          return NOT_HANDLED;
        },
      });
      const view = renderEmailReviews();
      await waitForCards([501]);

      const fromInput = screen.getByLabelText<HTMLInputElement>('Từ ngày');
      const toInput = screen.getByLabelText<HTMLInputElement>('Đến ngày');
      const initialFrom = fromInput.value;
      const initialTo = toInput.value;

      fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
      await waitForSafe(() => putAStarted, 'PUT A phải đã bắt đầu');

      // Change date -> modal opens and input shows new date.
      fireEvent.change(fromInput, { target: { value: '2026-12-01' } });
      await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Đổi ngày phải mở hộp hỏi');

      const mark = api.mark();
      const savedItem: EmailReviewItemDto = {
        ...items[0]!,
        review: {
          version: 1,
          stale: false,
          correct: allCorrect(),
          note: null,
          reviewed_by: { id: 5, full_name: 'Điều Phối Mẫu' },
          reviewed_at: '2026-12-29T10:00:00+07:00',
        },
      };
      items[0] = savedItem;
      putA.resolve(savedItem);

      await waitForSafe(() => screen.queryByRole('dialog') === null, 'PUT xong phải đóng hộp hỏi');
      await waitForSafe(
        () => api.since(mark).length === 2,
        'Sau khi lưu phải tải lại danh sách & tổng hợp',
      );
      expectSafe(
        fromInput.value === initialFrom && toInput.value === initialTo,
        'Ô ngày phải quay về đúng kỳ applied sau khi hộp tự đóng do PUT xong',
      );
      expectSafe(
        api.since(mark)[0]?.query['from'] === initialFrom &&
          api.since(mark)[0]?.query['to'] === initialTo &&
          api.since(mark)[1]?.query['from'] === initialFrom &&
          api.since(mark)[1]?.query['to'] === initialTo,
        'Ngày trên màn phải khớp from/to của GET danh sách và tổng hợp',
      );
      view.unmount();
    }

    // Path 2: last draft disappears due to background reload while date modal is open.
    {
      const items = [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 })];
      const api = mockEmailReviewsApi({ items });
      const view = renderEmailReviews();
      await waitForCards([501]);

      const fromInput = screen.getByLabelText<HTMLInputElement>('Từ ngày');
      const toInput = screen.getByLabelText<HTMLInputElement>('Đến ngày');
      const initialFrom = fromInput.value;
      const initialTo = toInput.value;

      pickFieldAnswer(501, 'tower', false);
      fireEvent.change(fromInput, { target: { value: '2026-12-01' } });
      await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Đổi ngày phải mở hộp hỏi');

      items.length = 0;
      const mark = api.mark();
      await view.queryClient.refetchQueries({ queryKey: ['emailReviews', 'list'] });
      await waitForSafe(
        () => screen.queryByRole('dialog') === null,
        'Tải nền làm mất nháp cuối phải đóng hộp hỏi',
      );

      expectSafe(
        fromInput.value === initialFrom && toInput.value === initialTo,
        'Ô ngày phải quay về đúng kỳ applied khi hộp tự đóng do tải nền',
      );
      expectSafe(
        api.since(mark)[0]?.query['from'] === initialFrom &&
          api.since(mark)[0]?.query['to'] === initialTo,
        'Ngày trên màn phải khớp from/to của GET',
      );
      view.unmount();
    }

    // Path 3: invalid date typed with NO modal -> draft disappears -> invalid date MUST stay!
    {
      const items = [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 })];
      mockEmailReviewsApi({ items });
      const view = renderEmailReviews();
      await waitForCards([501]);

      const fromInput = screen.getByLabelText<HTMLInputElement>('Từ ngày');
      const toInput = screen.getByLabelText<HTMLInputElement>('Đến ngày');

      pickFieldAnswer(501, 'tower', false);
      fireEvent.change(fromInput, { target: { value: '2026-12-30' } });
      fireEvent.change(toInput, { target: { value: '2026-12-20' } });
      expect(screen.queryByRole('dialog')).toBeNull();

      items.length = 0;
      await view.queryClient.refetchQueries({ queryKey: ['emailReviews', 'list'] });
      await waitForCards([]);
      expectSafe(
        fromInput.value === '2026-12-30' && toInput.value === '2026-12-20',
        'Ngày gõ sai không có hộp hỏi không được bị đặt lại',
      );
      view.unmount();
    }
  });

  it('T05-26: when card A is in STALE_VERSION and background GET returns 500, card A keeps all 7 choices, note, Load latest alongside error and Retry', async () => {
    let failNextList = false;
    const items = [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 })];
    mockEmailReviewsApi({
      items,
      handler: (req) => {
        if (req.method === 'PUT') {
          return Promise.reject(apiError(409, 'STALE_VERSION', { current_version: 2 }));
        }
        if (req.method === 'GET' && req.path === '/emails/reviews' && failNextList) {
          failNextList = false;
          return Promise.reject(apiError(500, 'INTERNAL_ERROR'));
        }
        return NOT_HANDLED;
      },
    });
    const { queryClient } = renderEmailReviews();
    await waitForCards([501]);

    fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    pickFieldAnswer(501, 'tower', false);
    typeCardNote(501, 'Ghi chú giữ qua lỗi 500');
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(
      () => cardScope(501).queryByRole('button', { name: 'Tải bản mới' }) !== null,
      'Phải vào pha STALE_VERSION',
    );

    failNextList = true;
    await queryClient.refetchQueries({ queryKey: ['emailReviews', 'list'] });
    await waitForSafe(
      () => screen.queryByRole('button', { name: 'Thử lại' }) !== null,
      'GET nền trả 500 phải hiện câu lỗi và nút Thử lại',
    );

    expectExactIdSet(cardIds(), [501], 'Thẻ xung đột vẫn phải còn khi GET nền trả 500');
    expectCardState(501, {
      answers: allCorrect('tower'),
      note: 'Ghi chú giữ qua lỗi 500',
      locked: true,
      saveDisabled: true,
      hasConflict: true,
    });
  });

  it('T05-27 (StrictMode): saving last item on page 2 clamps back to page 1 with zero React warnings', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const items = Array.from({ length: 11 }, (_, idx) =>
        makeReviewItem({ id: 501 + idx, reading_hash: REVIEW_HASH_1 }),
      );
      mockEmailReviewsApi({ items });
      renderEmailReviews({ strictMode: true });
      await waitForCards([501, 502, 503, 504, 505, 506, 507, 508, 509, 510]);

      fireEvent.click(screen.getByRole('button', { name: 'Trang 2' }));
      await waitForCards([511]);

      fireEvent.click(cardScope(511).getByRole('button', { name: 'Đánh dấu đúng hết' }));
      fireEvent.click(cardScope(511).getByRole('button', { name: 'Lưu' }));

      await waitForCards([501, 502, 503, 504, 505, 506, 507, 508, 509, 510]);
      await settle();

      expectSafe(
        consoleErrorSpy.mock.calls.length === 0,
        'Chạy trong StrictMode và lùi trang không được phát sinh cảnh báo React',
      );
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it('T05-28: after discarding draft A while PUT A is pending and creating draft B on new filter, late PUT A outcomes leave B/focus/notice intact while 403 wipes all', async () => {
    const outcomes: Array<'succeeded' | '409' | '404' | '429' | '403'> = [
      'succeeded',
      '409',
      '404',
      '429',
      '403',
    ];

    for (const outcome of outcomes) {
      const putA = createDeferred<EmailReviewItemDto>();
      let putAStarted = false;
      const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
      const itemB = makeReviewItem({
        id: 502,
        reading_hash: REVIEW_HASH_2,
        review: {
          version: 1,
          stale: true,
          correct: allCorrect(),
          note: null,
          reviewed_by: { id: 5, full_name: 'Điều Phối Mẫu' },
          reviewed_at: '2026-12-28T10:00:00+07:00',
        },
      });
      const items = [itemA, itemB];

      mockEmailReviewsApi({
        items,
        handler: (req) => {
          if (req.method === 'PUT' && req.path === '/emails/501/review') {
            putAStarted = true;
            return putA.promise;
          }
          return NOT_HANDLED;
        },
      });

      const { queryClient, unmount } = renderEmailReviews();
      await waitForCards([501]);

      // Start PUT A on TODO.
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
      await waitForSafe(() => putAStarted, `[${outcome}] PUT A phải đã bắt đầu`);

      // Switch tab to STALE and choose Discard.
      fireEvent.click(screen.getByTestId('review-tab-STALE'));
      await waitForSafe(
        () => screen.queryByRole('dialog') !== null,
        `[${outcome}] Đổi thẻ phải mở hộp hỏi`,
      );
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ' }));
      await waitForCards([502]);

      // Create draft B on STALE and focus B's note input.
      pickFieldAnswer(502, 'tower', false);
      const noteB = cardScope(502).getByLabelText<HTMLTextAreaElement>('Ghi chú');
      noteB.focus();
      fireEvent.change(noteB, { target: { value: 'Nháp B mới' } });
      seedMailboxAndEquipmentCaches(queryClient);

      if (outcome === 'succeeded') {
        const savedA: EmailReviewItemDto = {
          ...itemA,
          review: {
            version: 1,
            stale: false,
            correct: allCorrect(),
            note: null,
            reviewed_by: { id: 5, full_name: 'Điều Phối Mẫu' },
            reviewed_at: '2026-12-29T10:00:00+07:00',
          },
        };
        items[0] = savedA;
        putA.resolve(savedA);
      } else if (outcome === '409') {
        putA.reject(apiError(409, 'STALE_VERSION', { current_version: 2 }));
      } else if (outcome === '404') {
        putA.reject(apiError(404, 'NOT_FOUND'));
      } else if (outcome === '429') {
        putA.reject(apiError(429, 'RATE_LIMITED'));
      } else {
        putA.reject(apiError(403, 'FORBIDDEN'));
      }

      if (outcome === '403') {
        await waitForSafe(
          () => screen.queryByRole('button', { name: 'Thử lại' }) !== null,
          '[403] PUT cũ trả 403 phải ưu tiên dọn toàn màn',
        );
        await settle();
        expectNoSensitiveTextOnScreen();
        expectUserCachesClean(queryClient);
      } else {
        await settle();
        expectExactIdSet(cardIds(), [502], `[${outcome}] Thẻ B phải còn nguyên`);
        expectCardState(502, {
          answers: { ...allNullAnswers(), tower: false },
          note: 'Nháp B mới',
          locked: false,
          errorIncludes: null,
        });
        expectSafe(
          document.activeElement === noteB,
          'Tiêu điểm đang ở B không được bị đổi bởi PUT muộn của A',
        );
        expect(screen.queryAllByRole('alert').length).toBe(0);
      }

      unmount();
    }
  }, 15_000);
});
