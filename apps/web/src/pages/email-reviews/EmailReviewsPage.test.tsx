import '../../../test/helpers/safe-dom';
import { act, fireEvent, screen, within } from '@testing-library/react';
import type {
  EmailDetailDto,
  EmailReviewItemDto,
  EmailReviewSummaryDto,
  EmailSourceDto,
  Page,
} from '@vpm/shared';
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
  type ExpectedRequest,
} from '../../../test/helpers/email-reviews';
import { makeEquipment } from '../../../test/helpers/equipment';
import { makeManual, makeQueued, pick } from '../../../test/helpers/mailbox';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import { expectSafeEqual } from '../../../test/helpers/safe-expect';
import { makeMe } from '../../../test/helpers/session';
import i18n from '../../i18n';
import enMailbox from '../../i18n/en/mailbox.json';
import viMailbox from '../../i18n/vi/mailbox.json';
import { getNavItems } from '../../layout/nav-items';
import { equipmentKeys } from '../../queries/equipment';
import { clearMailMarks, markEquipmentRevoked, markMailHidden } from '../../queries/mail-marks';
import { currentQueueEpoch, mailboxKeys } from '../../queries/mailbox';
import { managementRoutes } from '../../routes/management';
import { canEnter } from '../../routes/route-access';
import { clearLeftScope, isLeftScopeAnnounced } from '../mailbox/mail-return';
import { formatUserDateTime } from '../users/user-helpers';

const SLOW = { timeout: 15_000 };

function vnTodayPeriod(): { from: string; to: string } {
  const vnMs = Date.now() + 7 * 60 * 60 * 1000;
  const toDate = new Date(vnMs);
  const fromDate = new Date(vnMs - 6 * 24 * 60 * 60 * 1000);
  return {
    from: fromDate.toISOString().slice(0, 10),
    to: toDate.toISOString().slice(0, 10),
  };
}

function listReq(
  overrides: Partial<{
    line: string;
    from: string;
    to: string;
    status: string;
    page: number;
    page_size: number;
  }> = {},
): ExpectedRequest {
  const period = vnTodayPeriod();
  return {
    method: 'GET',
    path: '/emails/reviews',
    query: {
      line: 'CRS',
      from: period.from,
      to: period.to,
      status: 'TODO',
      page: 1,
      page_size: 10,
      ...overrides,
    },
    body: {},
  };
}

function summaryReq(
  overrides: Partial<{ line: string; from: string; to: string }> = {},
): ExpectedRequest {
  const period = vnTodayPeriod();
  return {
    method: 'GET',
    path: '/emails/reviews/summary',
    query: {
      line: 'CRS',
      from: period.from,
      to: period.to,
      ...overrides,
    },
    body: {},
  };
}

function putReq(id: number, body: Record<string, unknown>): ExpectedRequest {
  return {
    method: 'PUT',
    path: `/emails/${id}/review`,
    query: {},
    body,
  };
}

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
  queryClient.setQueryData(mailboxKeys.queue(userId, { page: 1 }, currentQueueEpoch()), {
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

describe('EmailReviewsPage (EM-03)', SLOW, () => {
  setupEmailReviewTests();

  afterEach(async () => {
    clearMailMarks();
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
        putReq(501, {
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
        }),
        listReq(),
        summaryReq(),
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
          putReq(501, {
            base_version: 0,
            reading_hash: REVIEW_HASH_1,
            correct: allCorrect(),
            note: null,
          }),
          listReq(),
          summaryReq(),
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
        [
          putReq(501, {
            base_version: 0,
            reading_hash: REVIEW_HASH_1,
            correct: allCorrect('tower'),
            note: 'Ghi chú giữ lại',
          }),
        ],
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
        [listReq(), summaryReq()],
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
          putReq(501, {
            base_version: 0,
            reading_hash: REVIEW_HASH_1,
            correct: allCorrect(),
            note: 'Ghi chú sẽ xóa',
          }),
          listReq(),
          summaryReq(),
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
          putReq(501, {
            base_version: 0,
            reading_hash: REVIEW_HASH_1,
            correct: allCorrect(),
            note: null,
          }),
          listReq(),
          summaryReq(),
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
          putReq(501, {
            base_version: 0,
            reading_hash: REVIEW_HASH_1,
            correct: allCorrect(),
            note: null,
          }),
          listReq(),
          summaryReq(),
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
        [
          putReq(501, {
            base_version: 0,
            reading_hash: REVIEW_HASH_1,
            correct: allCorrect('contact'),
            note: 'Ghi chú giữ nguyên',
          }),
        ],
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
        [
          putReq(501, {
            base_version: 0,
            reading_hash: REVIEW_HASH_1,
            correct: allCorrect('contact'),
            note: 'Ghi chú giữ nguyên',
          }),
        ],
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
      [
        putReq(501, {
          base_version: 0,
          reading_hash: REVIEW_HASH_1,
          correct: allCorrect(),
          note: null,
        }),
      ],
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
        listReq({ from: '2026-12-01', to: '2026-12-09' }),
        summaryReq({ from: '2026-12-01', to: '2026-12-09' }),
      ],
      'Áp bộ lọc ngày hợp lệ phải gửi đúng GET danh sách và GET tổng hợp',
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
        listReq({ from: '2026-12-02', to: '2026-12-09' }),
        summaryReq({ from: '2026-12-02', to: '2026-12-09' }),
      ],
      'Chọn Bỏ đổi ngày phải gửi đúng GET danh sách và GET tổng hợp',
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
      [listReq({ status: 'DONE' })],
      'Đổi thẻ khi tổng hợp không đổi kỳ chỉ gọi đúng 1 GET danh sách mới',
    );
    expectSafe(screen.queryByRole('dialog') === null, 'Không được mở hộp hỏi khi không còn nháp');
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
      [
        putReq(501, {
          base_version: 0,
          reading_hash: REVIEW_HASH_1,
          correct: allCorrect('equipment'),
          note: 'Ghi chú khi xung đột',
        }),
      ],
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
      [listReq(), summaryReq()],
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
    expectSafe(screen.queryByRole('dialog') === null, 'Hết phiên không được mở hộp hỏi');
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
    expectSafe(screen.queryByRole('dialog') === null, 'Buộc đổi mật khẩu không được mở hộp hỏi');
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
    expectSafe(
      screen.queryByTestId('email-reviews-summary') === null,
      'Tổng hợp phải biến mất sau 403',
    );
    expectSafe(screen.queryByRole('dialog') === null, 'Hộp hỏi phải đóng sau 403');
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

  it.each(['list', 'summary', 'put'] as const)(
    'T05-22b (%s): 403 with source panel open wipes all data/caches, isolates seeded old list & summary keys on Retry, and blocks late 200s',
    async (trigger) => {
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
      const { queryClient } = renderEmailReviews({ session });
      await waitForCards([501, 502]);

      // Capture exact old list and summary keys before 403 so we can seed BOTH after 403!
      const oldListKey = queryClient
        .getQueryCache()
        .findAll({ queryKey: ['emailReviews', 'list'] })[0]!.queryKey;
      const oldSummaryKey = queryClient
        .getQueryCache()
        .findAll({ queryKey: ['emailReviews', 'summary'] })[0]!.queryKey;
      const oldView = oldListKey[3];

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
      expectSafe(
        screen.queryByTestId('email-reviews-summary') === null,
        'Tổng hợp phải biến mất sau 403',
      );
      expectUserCachesClean(queryClient);

      // Late 200s arriving BEFORE clicking Retry must not resurrect data or enter readable cache.
      oldSource.resolve(DEFAULT_SOURCE);
      if (trigger === 'put') oldSummary.resolve(makeSummary(items));
      await settle();
      expectNoSensitiveTextOnScreen();
      expectUserCachesClean(queryClient);

      // Seed stale data into BOTH old list AND old summary keys so reusing `view` on Retry fails immediately!
      queryClient.setQueryData(oldListKey, { total: 1, items: [items[0]!] });
      queryClient.setQueryData(oldSummaryKey, makeSummary(items));

      // Click Retry while new GETs are pending -> exact 2 fresh GETs and old seeded data must NEVER appear!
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
        [listReq(), summaryReq()],
        `[${trigger}] Bấm Thử lại phải gửi đúng GET danh sách và GET tổng hợp`,
      );

      // While new GETs hang, neither seeded old list nor seeded old summary may appear!
      expectNoSensitiveTextOnScreen();
      expect(cardIds().length).toBe(0);
      expectSafe(
        screen.queryByTestId('email-reviews-summary') === null,
        'Khóa tổng hợp cũ cấy sẵn không được hiện khi bấm Thử lại',
      );

      // Late 200s arriving AFTER clicking Retry while new GETs are still pending must also never show or enter new view cache!
      if (trigger === 'list') oldSummary.resolve(makeSummary(items));
      if (trigger === 'summary' || trigger === 'put')
        oldList.resolve({ total: 1, items: [items[0]!] });
      await settle();
      expectNoSensitiveTextOnScreen();
      expect(cardIds().length).toBe(0);
      expectSafe(
        screen.queryByTestId('email-reviews-summary') === null,
        '200 cũ về sau Thử lại không được dựng tổng hợp cũ',
      );
      expectSafe(
        queryClient
          .getQueryCache()
          .findAll({ queryKey: ['emailReviews'] })
          .filter((q) => q.queryKey[3] !== oldView && q.state.data !== undefined).length === 0,
        '200 cũ về sau Thử lại không được vào cache của lượt mới',
      );

      newList.resolve({ total: 0, items: [] });
      newSummary.resolve(makeSummary([]));
      await waitForSafe(
        () => screen.queryByTestId('email-reviews-summary') !== null,
        `[${trigger}] GET mới trả rỗng phải hiện màn sạch`,
      );
      expectNoSensitiveTextOnScreen();
    },
  );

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
    expectSafe(
      screen.queryByRole('button', { name: 'Thử lại' }) === null,
      'Phiên mới không được vào trạng thái từ chối',
    );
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
    expectSafe(
      screen.queryByTestId('email-reviews-summary') !== null,
      'Tổng hợp phải giữ nguyên khi thư gốc 404',
    );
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

    // Re-selecting & saving A MUST send full PUT body with reading_hash = H3 (not H1)!
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    pickFieldAnswer(501, 'tower', false);
    typeCardNote(501, 'Lưu lại bản H3');
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForCards([]);
    expectSafeEqual(
      api.puts().at(-1)?.body,
      {
        base_version: 0,
        reading_hash: REVIEW_HASH_3,
        correct: allCorrect('tower'),
        note: 'Lưu lại bản H3',
      },
      'Chọn lại và lưu sau đổi hash phải gửi đủ toàn bộ thân PUT mới',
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
      expectSafe(screen.queryByRole('dialog') === null, 'Ngày sai không được mở hộp hỏi');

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
      'GET nền trả 500 phải hiện nút Thử lại',
    );
    expectSafe(
      (document.body.textContent ?? '').includes('Máy chủ gặp sự cố. Vui lòng thử lại sau.'),
      'GET nền trả 500 phải hiện đúng câu lỗi 500 trên màn',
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
  });

  it('T05-29a (screen): at DONE, PUT A 403 and PUT B 200 before unmount leave no saved DTO on Retry before new list arrives', async () => {
    const putA = createDeferred<EmailReviewItemDto>();
    const putB = createDeferred<EmailReviewItemDto>();
    const retryList = createDeferred<Page<EmailReviewItemDto>>();
    let putAStarted = false;
    let putBStarted = false;
    let holdNextList = false;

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
    const savedB = makeReviewItem({
      id: 502,
      reading_hash: REVIEW_HASH_2,
      review: {
        version: 2,
        stale: false,
        correct: allCorrect('tower'),
        note: NOTE_CANARY,
        reviewed_by: { id: 5, full_name: 'Điều Phối Mẫu' },
        reviewed_at: '2026-12-29T10:00:00+07:00',
      },
    });

    mockEmailReviewsApi({
      items: [itemA, itemB],
      handler: (req) => {
        if (req.method === 'PUT' && req.path === '/emails/501/review') {
          putAStarted = true;
          return putA.promise;
        }
        if (req.method === 'PUT' && req.path === '/emails/502/review') {
          putBStarted = true;
          return putB.promise;
        }
        if (req.method === 'GET' && req.path === '/emails/reviews' && holdNextList) {
          return retryList.promise;
        }
        return NOT_HANDLED;
      },
    });

    renderEmailReviews();
    await waitForSafe(() => screen.queryByTestId('review-tab-DONE') !== null, 'Tab phải hiện');
    fireEvent.click(screen.getByTestId('review-tab-DONE'));
    await waitForCards([501, 502]);

    pickFieldAnswer(501, 'tower', false);
    pickFieldAnswer(502, 'tower', false);
    typeCardNote(502, NOTE_CANARY);
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    fireEvent.click(cardScope(502).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(() => putAStarted && putBStarted, 'Cả PUT A và PUT B phải đã bắt đầu');

    // A returns 403 and B returns 200 in the same turn before React unmounts EmailReviewsBody!
    await act(async () => {
      putA.reject(apiError(403, 'FORBIDDEN'));
      putB.resolve(savedB);
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitForSafe(
      () => screen.queryByRole('button', { name: 'Thử lại' }) !== null,
      'Màn phải vào trạng thái từ chối sau khi A trả 403',
    );
    expectNoSensitiveTextOnScreen();

    // Retry while new list GET is still pending (or returns stale v1) -> B v2 must NEVER appear!
    holdNextList = true;
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    await settle();
    expect(cardIds().length).toBe(0);
    expectNoSensitiveTextOnScreen();

    retryList.resolve({ total: 1, items: [itemB] });
    await waitForCards([502]);
    // Because saved[502] was never written while denied, server's v1 renders directly (no NOTE_CANARY from savedB!).
    expectSafe(
      cardScope(502).getByLabelText<HTMLTextAreaElement>('Ghi chú').value === 'B v1',
      'Sau Thử lại không được còn bản lưu v2 của B trong state.saved',
    );
  });

  it('T05-31a: with list [A, B] and an in-flight list GET, PUT A 404 removes A from review list cache & screen, clears summary & equipment cache, and survives hanging/500 reload', async () => {
    const putA = createDeferred<EmailReviewItemDto>();
    const inflightListGet = createDeferred<Page<EmailReviewItemDto>>();
    const reloadListAfter404 = createDeferred<Page<EmailReviewItemDto>>();
    const reloadSummaryAfter404 = createDeferred<EmailReviewSummaryDto>();
    let putAStarted = false;
    let listCalls = 0;
    let summaryCalls = 0;

    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const itemB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 });

    mockEmailReviewsApi({
      items: [itemA, itemB],
      handler: (req) => {
        if (req.method === 'PUT' && req.path === '/emails/501/review') {
          putAStarted = true;
          return putA.promise;
        }
        if (req.method === 'GET' && req.path === '/emails/reviews') {
          listCalls += 1;
          if (listCalls === 2) return inflightListGet.promise;
          if (listCalls === 3) return reloadListAfter404.promise;
        }
        if (req.method === 'GET' && req.path === '/emails/reviews/summary') {
          summaryCalls += 1;
          if (summaryCalls === 2) return reloadSummaryAfter404.promise;
        }
        return NOT_HANDLED;
      },
    });

    const { queryClient } = renderEmailReviews();
    await waitForCards([501, 502]);
    expect(listCalls).toBe(1);
    expect(summaryCalls).toBe(1);

    queryClient.setQueryData(equipmentKeys.listEquipment(ME_ID, { page: 1 }), {
      total: 1,
      items: [{ id: 101 }],
    });

    // Start PUT A.
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(() => putAStarted, 'PUT A phải đã bắt đầu');

    // Start a background list GET (so Query.#revertState holds [A, B] while fetching!).
    void queryClient.refetchQueries({ queryKey: ['emailReviews', 'list'] });
    await waitForSafe(() => listCalls === 2, 'GET danh sách nền phải đang chạy');

    // PUT A returns 404 while list GET #2 is in flight -> cancels #2, starts #3 (held) & summary #2 (held)!
    putA.reject(apiError(404, 'NOT_FOUND'));
    await waitForCards([502]);
    await waitForSafe(() => listCalls === 3, 'GET danh sách mới sau 404 phải đã bắt đầu');
    await waitForSafe(() => summaryCalls === 2, 'GET tổng hợp mới sau 404 phải đã bắt đầu');

    // Verify list cache itself no longer contains A (even after cancelQueries settled!), keeps B, total = 1!
    const cachedLists = queryClient
      .getQueryCache()
      .findAll({ queryKey: ['emailReviews', 'list'] })
      .map((q) => q.state.data as Page<EmailReviewItemDto> | undefined)
      .filter((d): d is Page<EmailReviewItemDto> => d !== undefined);
    expectSafe(cachedLists.length === 1, 'Phải còn 1 bản cache danh sách kiểm tay');
    expectSafe(
      cachedLists[0]!.total === 1 &&
        cachedLists[0]!.items.length === 1 &&
        cachedLists[0]!.items[0]!.email.id === 502,
      'Cache danh sách kiểm tay phải bỏ A (total giảm còn 1), giữ nguyên B (không bị cancelQueries revert)',
    );
    // Summary must be empty (no old counts shown!) and equipment search cache must be cleaned.
    expectSafe(
      screen.queryByTestId('email-reviews-summary') === null,
      'Tổng hợp không được hiện số cũ khi GET tổng hợp mới còn treo',
    );
    expectSafe(
      queryClient
        .getQueryCache()
        .findAll({ queryKey: ['emailReviews', 'summary'] })
        .every((q) => q.state.data === undefined),
      'Cache tổng hợp phải trống sau 404',
    );
    expectSafe(
      queryClient
        .getQueryCache()
        .findAll({ queryKey: ['equipment'] })
        .every((q) => q.state.data === undefined),
      'Cache tìm máy phải được dọn khi 404',
    );

    // Now the fresh reload GET fails with 500 -> cache AND screen STILL have no A, keep B, summary has no old counts!
    reloadListAfter404.reject(apiError(500, 'INTERNAL_ERROR'));
    reloadSummaryAfter404.reject(apiError(500, 'INTERNAL_ERROR'));
    await waitForSafe(
      () => (document.body.textContent ?? '').includes('Máy chủ gặp sự cố. Vui lòng thử lại sau.'),
      'GET mới trả 500 phải hiện câu lỗi',
    );
    expectExactIdSet(cardIds(), [502], 'Sau khi GET mới lỗi 500, màn vẫn không còn A và còn B');
    expectSafe(
      screen.queryByTestId('email-reviews-summary') === null,
      'Sau khi GET tổng hợp mới lỗi 500, không được hiện số tổng hợp cũ',
    );
    const cachedListsAfter500 = queryClient
      .getQueryCache()
      .findAll({ queryKey: ['emailReviews', 'list'] })
      .map((q) => q.state.data as Page<EmailReviewItemDto> | undefined)
      .filter((d): d is Page<EmailReviewItemDto> => d !== undefined);
    expectSafe(
      cachedListsAfter500.length === 1 &&
        cachedListsAfter500[0]!.items.every((item) => item.email.id !== 501) &&
        cachedListsAfter500[0]!.items.some((item) => item.email.id === 502),
      'Sau lỗi 500, cache danh sách kiểm tay vẫn không còn A và giữ B',
    );
  });

  it('T05-31b: PUT A pending -> Discard, leave, reopen EM-03 with draft on A -> old PUT A 404 hides A and drops orphan draft immediately', async () => {
    const putA = createDeferred<EmailReviewItemDto>();
    const holdReloadAfter404 = createDeferred<Page<EmailReviewItemDto>>();
    let putAStarted = false;
    let todoCalls = 0;

    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const itemB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 });

    mockEmailReviewsApi({
      items: [itemA, itemB],
      handler: (req) => {
        if (req.method === 'PUT' && req.path === '/emails/501/review') {
          putAStarted = true;
          return putA.promise;
        }
        if (
          req.method === 'GET' &&
          req.path === '/emails/reviews' &&
          req.query['status'] === 'TODO'
        ) {
          todoCalls += 1;
          if (todoCalls === 3) return holdReloadAfter404.promise;
        }
        return NOT_HANDLED;
      },
    });

    const { router } = renderEmailReviews();
    await waitForCards([501, 502]);

    // Start PUT A, then leave via Discard.
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(() => putAStarted, 'PUT A phải đã bắt đầu');

    act(() => {
      router().navigate('/tai-khoan');
    });
    await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Rời màn phải mở hộp hỏi');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ' }));
    await waitForSafe(() => router().pathname === '/tai-khoan', 'Phải rời sang trang tài khoản');

    // Reopen EM-03 in the same session and create a draft on A.
    act(() => {
      router().navigate('/kiem-tra-doc-thu');
    });
    await waitForCards([501, 502]);
    pickFieldAnswer(501, 'tower', false);

    // Old PUT A returns 404 while reload GET is held -> A disappears IMMEDIATELY and its draft is gone!
    putA.reject(apiError(404, 'NOT_FOUND'));
    await waitForCards([502]);
    await waitForSafe(() => todoCalls === 3, 'GET mới sau 404 phải đã bắt đầu');

    // Because `mailGone` cleared entries[501], switching to DONE must NOT prompt Discard modal!
    fireEvent.click(screen.getByTestId('review-tab-DONE'));
    await settle();
    expectSafe(
      screen.queryByRole('dialog') === null,
      'Nhánh mailGone phải xóa nháp của thư A nên đổi thẻ không được mở hộp hỏi',
    );
  });

  it('T05-32a: PUT A pending -> leave -> open EmailDetailPage for B & type manual edit -> PUT A 404 keeps modal open, draft intact, and B saves', async () => {
    const putA = createDeferred<EmailReviewItemDto>();
    let putAStarted = false;
    let patchBody: Record<string, unknown> | null = null;

    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const detailB: EmailDetailDto = makeQueued({
      id: 502,
      subject: 'Thư B đang sửa tay',
      version: 3,
    });

    mockEmailReviewsApi({
      items: [itemA],
      handler: (req) => {
        if (req.method === 'PUT' && req.path === '/emails/501/review') {
          putAStarted = true;
          return putA.promise;
        }
        if (req.method === 'GET' && req.path === '/emails/502') {
          return detailB;
        }
        if (req.method === 'GET' && req.path === '/equipment') {
          return { total: 0, items: [] };
        }
        if (req.method === 'PUT' && req.path === '/emails/502/manual') {
          patchBody = req.body;
          return {
            email: {
              ...detailB,
              version: 4,
              manual: makeManual({ reference_no: 'INC-SUA-B-999' }),
            },
          };
        }
        return NOT_HANDLED;
      },
    });

    const { router } = renderEmailReviews({ realMailboxRoutes: true });
    await waitForCards([501]);

    // Start PUT A, then Discard and navigate to EmailDetailPage for B.
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(() => putAStarted, 'PUT A phải đã bắt đầu');

    act(() => {
      router().navigate('/hop-thu/502');
    });
    await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Rời màn phải mở hộp hỏi');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ' }));
    await waitForSafe(
      () => screen.queryByTestId('email-actions') !== null,
      'Trang chi tiết thư B phải mở xong',
    );

    // Open manual edit modal on B and type a draft!
    fireEvent.click(screen.getByRole('button', { name: 'Sửa gợi ý' }));
    await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Hộp sửa tay B phải mở');
    const dialogEl = screen.getByRole('dialog');
    const refInput = within(dialogEl).getByLabelText<HTMLInputElement>('Mã sự cố');
    fireEvent.change(refInput, { target: { value: 'INC-SUA-B-999' } });

    // Old PUT A returns 404 -> B's modal MUST stay open and draft MUST keep exact typed text!
    putA.reject(apiError(404, 'NOT_FOUND'));
    await settle();

    expectSafe(screen.queryByRole('dialog') !== null, 'Hộp sửa tay của thư B phải vẫn đang mở');
    const refInputAfter = within(screen.getByRole('dialog')).getByLabelText<HTMLInputElement>(
      'Mã sự cố',
    );
    expectSafe(
      refInputAfter.value === 'INC-SUA-B-999',
      'Nháp trong hộp sửa tay của thư B phải còn đủ chữ đã gõ',
    );

    // Saving B succeeds with full PUT body (including base_version: 3), closes dialog, and shows saved notice!
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(() => patchBody !== null, 'Thư B phải lưu được bản sửa tay');
    expectSafeEqual(
      patchBody,
      {
        base_version: 3,
        equipment_id: null,
        reference_no: 'INC-SUA-B-999',
        fault_start_time: null,
        fault_description: null,
        tower: null,
        contact_name: null,
        contact_phone: null,
      },
      'PUT lưu thư B phải gửi đủ toàn bộ thân gồm base_version: 3',
    );
    await waitForSafe(
      () => screen.queryByRole('dialog') === null,
      'Hộp sửa tay thư B phải đóng sau khi lưu thành công',
    );
    await waitForSafe(
      () => (document.body.textContent ?? '').includes('Đã lưu bản sửa.'),
      'Phải hiện thông báo lưu bản sửa thành công',
    );
  });

  it('T05-32b: PUT A pending -> leave -> on MailboxPage and on EmailQueuePage -> PUT A 404 hides A and triggers exact 1 reload GET', async () => {
    // Part 1: MailboxPage (/hop-thu)
    {
      const putA = createDeferred<EmailReviewItemDto>();
      const reloadMailbox = createDeferred<Page<EmailDetailDto>>();
      let putAStarted = false;
      let mailboxGets = 0;

      const mailA = makeQueued({ id: 501, subject: 'Thư A trên hộp thư' });
      const mailB = makeQueued({ id: 502, subject: 'Thư B trên hộp thư' });
      const reviewA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });

      mockEmailReviewsApi({
        items: [reviewA],
        handler: (req) => {
          if (req.method === 'PUT' && req.path === '/emails/501/review') {
            putAStarted = true;
            return putA.promise;
          }
          if (req.method === 'GET' && req.path === '/me/preferences') {
            return { screen_code: 'EM-01', columns_json: null, filters_json: null };
          }
          if (req.method === 'GET' && req.path === '/emails') {
            mailboxGets += 1;
            return mailboxGets === 1 ? { total: 2, items: [mailA, mailB] } : reloadMailbox.promise;
          }
          return NOT_HANDLED;
        },
      });

      const { router, unmount } = renderEmailReviews({ realMailboxRoutes: true });
      await waitForCards([501]);

      fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
      await waitForSafe(() => putAStarted, 'PUT A phải đã bắt đầu');

      act(() => {
        router().navigate('/hop-thu');
      });
      await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Rời màn phải mở hộp hỏi');
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ' }));
      await waitForSafe(
        () =>
          screen.queryByTestId('email-row-501') !== null &&
          screen.queryByTestId('email-row-502') !== null,
        'Danh sách hộp thư phải hiện đủ A và B',
      );
      expect(mailboxGets).toBe(1);

      // PUT A returns 404 -> A disappears immediately and exact 1 reload GET runs!
      putA.reject(apiError(404, 'NOT_FOUND'));
      await waitForSafe(
        () => screen.queryByTestId('email-row-501') === null,
        'A phải biến mất ngay khỏi danh sách hộp thư',
      );
      await waitForSafe(() => mailboxGets === 2, 'Danh sách hộp thư phải gửi đúng 1 GET đọc lại');
      await settle();
      expect(mailboxGets).toBe(2);

      reloadMailbox.resolve({ total: 1, items: [mailB] });
      await waitForSafe(
        () =>
          screen.queryByTestId('email-row-502') !== null &&
          screen.queryByTestId('email-row-501') === null,
        'Sau khi đọc lại chỉ còn B trên danh sách hộp thư',
      );
      unmount();
    }

    // Part 2: EmailQueuePage (/hang-doi-thu)
    {
      const putA = createDeferred<EmailReviewItemDto>();
      const reloadQueue = createDeferred<Page<EmailDetailDto>>();
      let putAStarted = false;
      let waitingQueueGets = 0;

      const mailA = makeQueued({ id: 501, subject: 'Thư A trên hàng đợi' });
      const mailB = makeQueued({ id: 502, subject: 'Thư B trên hàng đợi' });
      const reviewA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });

      mockEmailReviewsApi({
        items: [reviewA],
        handler: (req) => {
          if (req.method === 'PUT' && req.path === '/emails/501/review') {
            putAStarted = true;
            return putA.promise;
          }
          if (req.method === 'GET' && req.path === '/me/preferences') {
            return { screen_code: 'EM-02', columns_json: null, filters_json: null };
          }
          if (req.method === 'GET' && req.path === '/emails/queue/alert') {
            return {
              waiting: 1,
              max_waiting: 10,
              over_count: false,
              over_wait: false,
              wait_minutes: 0,
            };
          }
          if (req.method === 'GET' && req.path === '/emails/queue') {
            if (req.query['handled'] === true || req.query['handled'] === 'true') {
              return { total: 0, items: [] };
            }
            waitingQueueGets += 1;
            return waitingQueueGets === 1
              ? { total: 2, items: [mailA, mailB] }
              : reloadQueue.promise;
          }
          return NOT_HANDLED;
        },
      });

      const { router, unmount } = renderEmailReviews({ realMailboxRoutes: true });
      await waitForCards([501]);

      fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
      await waitForSafe(() => putAStarted, 'PUT A phải đã bắt đầu');

      act(() => {
        router().navigate('/hang-doi-thu');
      });
      await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Rời màn phải mở hộp hỏi');
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ' }));
      await waitForSafe(
        () =>
          screen.queryByTestId('email-row-501') !== null &&
          screen.queryByTestId('email-row-502') !== null,
        'Hàng đợi phải hiện đủ A và B',
      );
      expect(waitingQueueGets).toBe(1);

      // PUT A returns 404 -> A disappears immediately and exact 1 reload GET for waiting queue runs!
      putA.reject(apiError(404, 'NOT_FOUND'));
      await waitForSafe(
        () => screen.queryByTestId('email-row-501') === null,
        'A phải biến mất ngay khỏi hàng đợi',
      );
      await waitForSafe(
        () => waitingQueueGets === 2,
        'Hàng đợi phải gửi đúng 1 GET đọc lại danh sách chờ',
      );
      await settle();
      expect(waitingQueueGets).toBe(2);

      reloadQueue.resolve({ total: 1, items: [mailB] });
      await waitForSafe(
        () =>
          screen.queryByTestId('email-row-502') !== null &&
          screen.queryByTestId('email-row-501') === null,
        'Sau khi đọc lại chỉ còn B trên hàng đợi',
      );
      unmount();
    }
  });

  it('T05-32c: PUT A pending -> leave -> open EmailDetailPage for A itself -> PUT A 404 hides A and shows 404 error', async () => {
    const putA = createDeferred<EmailReviewItemDto>();
    let putAStarted = false;

    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const detailA = makeQueued({ id: 501, subject: REVIEW_CANARY_SUBJECT });

    mockEmailReviewsApi({
      items: [itemA],
      handler: (req) => {
        if (req.method === 'PUT' && req.path === '/emails/501/review') {
          putAStarted = true;
          return putA.promise;
        }
        if (req.method === 'GET' && req.path === '/emails/501') {
          return detailA;
        }
        return NOT_HANDLED;
      },
    });

    const { router } = renderEmailReviews({ realMailboxRoutes: true });
    await waitForCards([501]);

    fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(() => putAStarted, 'PUT A phải đã bắt đầu');

    act(() => {
      router().navigate('/hop-thu/501');
    });
    await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Rời màn phải mở hộp hỏi');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ' }));
    await waitForSafe(
      () => screen.queryByTestId('email-header') !== null,
      'Trang chi tiết chính thư A phải mở xong',
    );

    // PUT A returns 404 -> A hides immediately via markMailHidden and shows 404 error!
    putA.reject(apiError(404, 'NOT_FOUND'));
    await waitForSafe(
      () => screen.queryByTestId('email-header') === null,
      'Chi tiết chính thư A phải ẩn ngay khi PUT A trả 404',
    );
    expectSafe(
      (document.body.textContent ?? '').includes('Không tìm thấy dữ liệu yêu cầu.'),
      'Trang chi tiết A phải hiện câu báo lỗi 404',
    );
    expectNoSensitiveTextOnScreen();
  });

  it('T05-32d: PUT A 403 while EmailDetailPage for B has manual modal open triggers B reload -> 403 closes modal and leaves no B data', async () => {
    const putA = createDeferred<EmailReviewItemDto>();
    let putAStarted = false;
    let detailBGets = 0;

    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const detailB = makeQueued({ id: 502, subject: REVIEW_CANARY_SUBJECT });

    mockEmailReviewsApi({
      items: [itemA],
      handler: (req) => {
        if (req.method === 'PUT' && req.path === '/emails/501/review') {
          putAStarted = true;
          return putA.promise;
        }
        if (req.method === 'GET' && req.path === '/emails/502') {
          detailBGets += 1;
          return detailBGets === 1 ? detailB : Promise.reject(apiError(403, 'FORBIDDEN'));
        }
        if (req.method === 'GET' && req.path === '/equipment') {
          return { total: 0, items: [] };
        }
        return NOT_HANDLED;
      },
    });

    const { queryClient, router } = renderEmailReviews({ realMailboxRoutes: true });
    await waitForCards([501]);

    fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(() => putAStarted, 'PUT A phải đã bắt đầu');

    act(() => {
      router().navigate('/hop-thu/502');
    });
    await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Rời màn phải mở hộp hỏi');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ' }));
    await waitForSafe(
      () => screen.queryByTestId('email-actions') !== null,
      'Trang chi tiết thư B phải mở xong',
    );

    // Open manual edit modal on B!
    fireEvent.click(screen.getByRole('button', { name: 'Sửa gợi ý' }));
    await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Hộp sửa tay B phải đang mở');
    expect(detailBGets).toBe(1);

    // PUT A returns 403 -> denyReviews calls refreshMails -> B refetches, receives 403, closes modal, clears all B data!
    putA.reject(apiError(403, 'FORBIDDEN'));
    await waitForSafe(
      () => screen.queryByRole('dialog') === null && detailBGets === 2,
      'PUT A 403 phải kích hoạt đọc lại B và đóng hộp sửa khi B trả 403',
    );
    await waitForSafe(
      () =>
        (document.body.textContent ?? '').includes('Bạn không có quyền thực hiện thao tác này.'),
      'Trang chi tiết B phải hiện câu lỗi 403',
    );
    expectNoSensitiveTextOnScreen();
    expectSafe(
      queryClient.getQueryData(mailboxKeys.detail(ME_ID, 502)) === undefined,
      'Cache chi tiết thư B phải trống sau 403',
    );
  });

  it('T05-33a: PUT A hangs -> list 403 -> Retry -> edit A -> Save returns busy -> Save stays clickable with draft intact; after old PUT finishes, Save sends exact 1 PUT', async () => {
    const oldPutA = createDeferred<EmailReviewItemDto>();
    let putCalls = 0;
    let listCalls = 0;
    let denyNextList = false;

    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const api = mockEmailReviewsApi({
      items: [itemA],
      handler: (req) => {
        if (req.method === 'PUT' && req.path === '/emails/501/review') {
          putCalls += 1;
          return putCalls === 1 ? oldPutA.promise : NOT_HANDLED;
        }
        if (req.method === 'GET' && req.path === '/emails/reviews') {
          listCalls += 1;
          if (denyNextList) {
            denyNextList = false;
            return Promise.reject(apiError(403, 'FORBIDDEN'));
          }
        }
        return NOT_HANDLED;
      },
    });

    const { queryClient } = renderEmailReviews();
    await waitForCards([501]);

    // Step 1: Start PUT A (hangs).
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(() => putCalls === 1, 'PUT A cũ phải đã bắt đầu');

    // Step 2: List GET returns 403 -> screen enters denied.
    denyNextList = true;
    void queryClient.refetchQueries({ queryKey: ['emailReviews', 'list'] });
    await waitForSafe(
      () => screen.queryByRole('button', { name: 'Thử lại' }) !== null,
      'Danh sách 403 phải đưa màn sang trạng thái từ chối',
    );

    // Step 3: Click Retry -> screen reloads A while old PUT A is STILL hanging!
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    await waitForCards([501]);
    expectSafe(listCalls >= 3, 'Thử lại phải tải lại danh sách mới');

    // Step 4: Edit A and click Save -> runScopedWrite returns `busy`!
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    pickFieldAnswer(501, 'tower', false);
    typeCardNote(501, 'Nháp giữ qua busy');
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await settle();

    // Card MUST NOT be stuck in "saving": Save button is clickable again and draft is intact!
    expect(putCalls).toBe(1);
    expectCardState(501, {
      answers: allCorrect('tower'),
      note: 'Nháp giữ qua busy',
      locked: false,
      saveDisabled: false,
      hasConflict: false,
    });

    // Step 5: Old PUT A finishes (releases lock) -> clicking Save again sends exact 1 new PUT!
    oldPutA.reject(new TypeError('Failed to fetch'));
    await settle();

    const mark = api.mark();
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForCards([]);
    await settle();
    expect(putCalls).toBe(2);
    expectExactRequestsSince(
      api.requests,
      mark,
      [
        putReq(501, {
          base_version: 0,
          reading_hash: REVIEW_HASH_1,
          correct: allCorrect('tower'),
          note: 'Nháp giữ qua busy',
        }),
        listReq(),
        summaryReq(),
      ],
      'Sau khi PUT cũ xong, bấm Lưu lại phải gửi đúng 1 PUT và tải lại danh sách, tổng hợp',
    );
  });

  it('T05-33b: clicking Save twice synchronously in one tick sends 1 PUT and keeps card locked until PUT finishes', async () => {
    const putA = createDeferred<EmailReviewItemDto>();
    let putCalls = 0;

    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const items = [itemA];
    const api = mockEmailReviewsApi({
      items,
      handler: (req) => {
        if (req.method === 'PUT' && req.path === '/emails/501/review') {
          putCalls += 1;
          return putA.promise;
        }
        return NOT_HANDLED;
      },
    });

    renderEmailReviews();
    await waitForCards([501]);

    fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    const mark = api.mark();
    const saveBtn = cardScope(501).getByRole('button', { name: 'Lưu' });

    // Fire two clicks synchronously in the SAME React batch before stateRef updates!
    act(() => {
      fireEvent.click(saveBtn);
      fireEvent.click(saveBtn);
    });
    await waitForSafe(() => putCalls === 1, 'PUT đầu phải đã bắt đầu');
    await settle();

    // Must send ONLY 1 PUT, and card MUST stay locked (second click did NOT dispatch saveFinished/dropped)!
    expect(putCalls).toBe(1);
    expectExactRequestsSince(
      api.requests,
      mark,
      [
        putReq(501, {
          base_version: 0,
          reading_hash: REVIEW_HASH_1,
          correct: allCorrect(),
          note: null,
        }),
      ],
      'Bấm Lưu hai lần trong một nhịp chỉ gửi đúng 1 PUT',
    );
    expectCardState(501, {
      answers: allCorrect(),
      note: '',
      locked: true,
      saveDisabled: true,
    });

    // Finish PUT -> card leaves TODO cleanly.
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
    await waitForCards([]);
  });

  it('T05-34l: in a single act, clicking Wrong + typing note + identical list reload keeps both on screen and Save sends both in PUT body', async () => {
    const reloadDeferred = createDeferred<Page<EmailReviewItemDto>>();
    let listCalls = 0;

    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const items = [itemA];
    const api = mockEmailReviewsApi({
      items,
      handler: (req) => {
        if (req.method === 'GET' && req.path === '/emails/reviews') {
          listCalls += 1;
          if (listCalls === 2) {
            return reloadDeferred.promise;
          }
        }
        return NOT_HANDLED;
      },
    });

    const { queryClient } = renderEmailReviews();
    await waitForCards([501]);

    // Mark all correct first so all 7 fields are answered, then start background reload.
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    void queryClient.refetchQueries({ queryKey: ['emailReviews', 'list'] });
    await waitForSafe(() => listCalls === 2, 'GET tải lại danh sách phải đã bắt đầu');

    // In ONE act: click Wrong on tower, type note, and resolve identical list reload!
    await act(async () => {
      pickFieldAnswer(501, 'tower', false);
      typeCardNote(501, 'Ghi chú cùng một nhịp');
      reloadDeferred.resolve({
        total: 1,
        items: [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 })],
      });
      await Promise.resolve();
    });
    await settle();

    expectCardState(501, {
      answers: allCorrect('tower'),
      note: 'Ghi chú cùng một nhịp',
      locked: false,
      saveDisabled: false,
      hasConflict: false,
    });

    const mark = api.mark();
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForCards([]);
    await settle();

    expectExactRequestsSince(
      api.requests,
      mark,
      [
        putReq(501, {
          base_version: 0,
          reading_hash: REVIEW_HASH_1,
          correct: allCorrect('tower'),
          note: 'Ghi chú cùng một nhịp',
        }),
        listReq(),
        summaryReq(),
      ],
      'Bấm Lưu phải gửi đủ cả lựa chọn Sai lẫn ghi chú trong thân PUT',
    );
  });

  it('T05-30c: open source panel A, capture observer options, list returns 403, replay stale setOptions -> 0 source GETs after 403 and no source key in cache', async () => {
    let sourceGets = 0;
    let denyNextList = false;

    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    mockEmailReviewsApi({
      items: [itemA],
      handler: (req) => {
        if (req.method === 'GET' && req.path === '/emails/501/source') {
          sourceGets += 1;
          return DEFAULT_SOURCE;
        }
        if (req.method === 'GET' && req.path === '/emails/reviews' && denyNextList) {
          denyNextList = false;
          return Promise.reject(apiError(403, 'FORBIDDEN'));
        }
        return NOT_HANDLED;
      },
    });

    const { queryClient } = renderEmailReviews();
    await waitForCards([501]);

    // Open source panel for A and wait for source to load.
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Xem thư gốc' }));
    await waitForSafe(
      () => screen.queryByTestId('email-source-content') !== null,
      'Khung thư gốc A phải mở xong',
    );
    expect(sourceGets).toBe(1);

    const sourceKey = mailboxKeys.source(ME_ID, 501);
    const sourceQuery = queryClient.getQueryCache().find({ queryKey: sourceKey, exact: true });
    expectSafe(sourceQuery !== undefined, 'Phải tìm thấy khóa thư gốc A trong cache');
    const sourceObserver = sourceQuery!.observers[0]!;
    const staleOptions = { ...sourceObserver.options };

    // Replay stale options right when denyReviews removes sourceKey (while observer is still mounted)!
    let replayed = false;
    const sourceHash = sourceQuery!.queryHash;
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (!replayed && event.type === 'removed' && event.query.queryHash === sourceHash) {
        replayed = true;
        sourceObserver.setOptions(staleOptions);
      }
    });

    try {
      denyNextList = true;
      void queryClient.refetchQueries({ queryKey: ['emailReviews', 'list'] });
      await waitForSafe(
        () => screen.queryByRole('button', { name: 'Thử lại' }) !== null,
        'Danh sách trả 403 phải đưa màn vào trạng thái từ chối',
      );
      await settle();
    } finally {
      unsubscribe();
    }

    expectSafe(replayed, 'Phải đã chạy lại setOptions cũ ngay sau khi khóa thư gốc bị gỡ');
    expect(sourceGets).toBe(1);
    await waitForSafe(
      () => queryClient.getQueryCache().find({ queryKey: sourceKey, exact: true }) === undefined,
      'Cache không được còn khóa thư gốc sau 403',
    );
  });

  it('T05-32e: PUT A pending -> open edit modal B, type draft, open source -> PUT A 403 with GET B hanging clears modal, source, and B text immediately', async () => {
    const putA = createDeferred<EmailReviewItemDto>();
    const hangingGetB = createDeferred<EmailDetailDto>();
    let putAStarted = false;
    let detailBGets = 0;

    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const detailB = makeQueued({ id: 502, subject: REVIEW_CANARY_SUBJECT, version: 3 });

    mockEmailReviewsApi({
      items: [itemA],
      handler: (req) => {
        if (req.method === 'PUT' && req.path === '/emails/501/review') {
          putAStarted = true;
          return putA.promise;
        }
        if (req.method === 'GET' && req.path === '/emails/502') {
          detailBGets += 1;
          return detailBGets === 1 ? detailB : hangingGetB.promise;
        }
        if (req.method === 'GET' && req.path === '/emails/502/source') {
          return DEFAULT_SOURCE;
        }
        if (req.method === 'GET' && req.path === '/equipment') {
          return { total: 0, items: [] };
        }
        return NOT_HANDLED;
      },
    });

    const { router } = renderEmailReviews({ realMailboxRoutes: true });
    await waitForCards([501]);

    fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(() => putAStarted, 'PUT A phải đã bắt đầu');

    act(() => {
      router().navigate('/hop-thu/502');
    });
    await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Rời màn phải mở hộp hỏi');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ' }));
    await waitForSafe(
      () => screen.queryByTestId('email-actions') !== null,
      'Trang chi tiết B phải mở xong',
    );

    // Open source panel and edit modal on B, and type draft text.
    fireEvent.click(screen.getByRole('button', { name: 'Xem thư gốc' }));
    await waitForSafe(
      () => screen.queryByTestId('email-source-content') !== null,
      'Thư gốc B phải hiện',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Sửa gợi ý' }));
    await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Hộp sửa B phải mở');
    fireEvent.change(within(screen.getByRole('dialog')).getByLabelText('Mã sự cố'), {
      target: { value: 'INC-NHAP-B-TREO' },
    });

    // PUT A returns 403 while GET B #2 HANGS forever -> modal, source, and B text MUST disappear immediately!
    putA.reject(apiError(403, 'FORBIDDEN'));
    await waitForSafe(
      () =>
        screen.queryByRole('dialog') === null &&
        screen.queryByTestId('email-source-content') === null &&
        screen.queryByTestId('email-header') === null,
      'Hộp sửa, thư gốc và nội dung B phải mất ngay dù GET B đang treo',
    );
    expectSafe(detailBGets === 2, 'GET B đọc lại phải đang treo ở lần 2');
    expectNoSensitiveTextOnScreen();
    expectSafe(
      !(document.body.textContent ?? '').includes('INC-NHAP-B-TREO'),
      'Chữ nháp trong hộp sửa B không được còn trên màn',
    );

    // Even if hanging GET B later resolves 200, neither modal nor source panel may reopen.
    hangingGetB.resolve(detailB);
    await waitForSafe(
      () => screen.queryByTestId('email-header') !== null,
      'Khi GET B về 200 trang B hiện lại',
    );
    await settle();
    expectSafe(
      screen.queryByRole('dialog') === null &&
        screen.queryByTestId('email-source-content') === null,
      'Hộp sửa và thư gốc đã bị markMailsRevoked đóng thì không được tự mở lại khi GET B về 200',
    );
  });

  it('T05-32f: after PUT A 403, GET B returns 500 then Retry returns 200 -> B renders with no modal open (both EDIT and IGNORE)', async () => {
    for (const modalAction of ['Sửa gợi ý', 'Bỏ qua'] as const) {
      const putA = createDeferred<EmailReviewItemDto>();
      let putAStarted = false;
      let detailBGets = 0;

      const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
      const detailB = makeQueued({ id: 502, subject: 'Thư B hồi phục sau 500', version: 3 });

      mockEmailReviewsApi({
        items: [itemA],
        handler: (req) => {
          if (req.method === 'PUT' && req.path === '/emails/501/review') {
            putAStarted = true;
            return putA.promise;
          }
          if (req.method === 'GET' && req.path === '/emails/502') {
            detailBGets += 1;
            if (detailBGets === 2) {
              return Promise.reject(apiError(500, 'INTERNAL_ERROR'));
            }
            return detailB;
          }
          if (req.method === 'GET' && req.path === '/equipment') {
            return { total: 0, items: [] };
          }
          return NOT_HANDLED;
        },
      });

      const { router, unmount } = renderEmailReviews({ realMailboxRoutes: true });
      await waitForCards([501]);

      fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
      await waitForSafe(() => putAStarted, 'PUT A phải đã bắt đầu');

      act(() => {
        router().navigate('/hop-thu/502');
      });
      await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Rời màn phải mở hộp hỏi');
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ' }));
      await waitForSafe(
        () => screen.queryByTestId('email-actions') !== null,
        'Trang chi tiết B phải mở xong',
      );

      fireEvent.click(screen.getByRole('button', { name: modalAction }));
      await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Hộp trên B phải mở');

      // PUT A 403 -> GET B #2 fails with 500.
      putA.reject(apiError(403, 'FORBIDDEN'));
      await waitForSafe(
        () =>
          screen.queryByRole('dialog') === null &&
          screen.queryByRole('button', { name: 'Thử lại' }) !== null,
        'GET B 500 phải hiện nút Thử lại và không còn hộp mở',
      );
      expect(detailBGets).toBe(2);

      // Click Retry -> GET B #3 returns 200 -> page B shows with NO modal open!
      fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
      await waitForSafe(
        () => screen.queryByTestId('email-header') !== null,
        'Bấm Thử lại ra 200 phải hiện lại trang B',
      );
      await settle();
      expect(detailBGets).toBe(3);
      expectSafe(
        screen.queryByRole('dialog') === null,
        'Sau khi hồi phục 200, hộp đang mở trước 403 không được tự mở lại',
      );
      unmount();
    }
  });

  it('T05-32g: PUT A 404 while edit modal B picked device X clears X info, keeps all 6 other fields, shows repick error, and blocks Save (0 PUTs)', async () => {
    const putA = createDeferred<EmailReviewItemDto>();
    let putAStarted = false;
    let equipGets = 0;
    let manualPuts = 0;

    const deviceX = makeEquipment({
      id: 101,
      serial_no: 'SN-RIENG-X',
      terminal_no: '00908881',
      station: { id: 11, name: 'Trạm Riêng X' },
    });
    const deviceY = makeEquipment({
      id: 102,
      serial_no: 'SN-RIENG-Y',
      terminal_no: '00908882',
      station: { id: 12, name: 'Trạm Riêng Y' },
    });
    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const detailB = makeQueued({ id: 502, subject: 'Thư B chọn máy X', version: 3 });

    mockEmailReviewsApi({
      items: [itemA],
      handler: (req) => {
        if (req.method === 'PUT' && req.path === '/emails/501/review') {
          putAStarted = true;
          return putA.promise;
        }
        if (req.method === 'GET' && req.path === '/emails/502') {
          return detailB;
        }
        if (req.method === 'GET' && req.path === '/equipment') {
          equipGets += 1;
          return equipGets === 1 ? { total: 1, items: [deviceX] } : { total: 1, items: [deviceY] };
        }
        if (req.method === 'PUT' && req.path === '/emails/502/manual') {
          manualPuts += 1;
          return { email: { ...detailB, version: 4 } };
        }
        return NOT_HANDLED;
      },
    });

    const { router } = renderEmailReviews({
      realMailboxRoutes: true,
      session: reviewSession(['email.handle', 'equipment.view']),
    });
    await waitForCards([501]);

    fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(() => putAStarted, 'PUT A phải đã bắt đầu');

    act(() => {
      router().navigate('/hop-thu/502');
    });
    await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Rời màn phải mở hộp hỏi');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ' }));
    await waitForSafe(
      () => screen.queryByTestId('email-actions') !== null,
      'Trang chi tiết B phải mở xong',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Sửa gợi ý' }));
    await waitForSafe(
      () => screen.queryByRole('button', { name: 'Chọn máy SN-RIENG-X' }) !== null,
      'Kết quả tìm máy phải hiện máy X',
    );

    // Pick device X and fill all 6 other fields!
    fireEvent.click(screen.getByRole('button', { name: 'Chọn máy SN-RIENG-X' }));
    const dialogEl = screen.getByRole('dialog');
    expectSafe(
      (within(dialogEl).getByTestId('picked-equipment').textContent ?? '').includes('SN-RIENG-X'),
      'Phải đang chọn máy X',
    );

    fireEvent.change(within(dialogEl).getByLabelText('Mã sự cố'), {
      target: { value: 'INC-6-TRUONG' },
    });
    fireEvent.change(within(dialogEl).getByLabelText('Giờ lỗi'), {
      target: { value: '2026-12-25T14:30' },
    });
    await pick('Tháp', 'Phải');
    fireEvent.change(within(dialogEl).getByLabelText('Tên liên hệ'), {
      target: { value: 'Liên Hệ Sáu Trường' },
    });
    fireEvent.change(within(dialogEl).getByLabelText('Điện thoại liên hệ'), {
      target: { value: '0900000009' },
    });
    fireEvent.change(within(dialogEl).getByLabelText('Mô tả lỗi'), {
      target: { value: 'Mô tả lỗi sáu trường' },
    });

    // PUT A returns 404 -> device X disappears completely, 6 fields stay, repick error shows, Save sends 0 PUTs!
    putA.reject(apiError(404, 'NOT_FOUND'));
    await waitForSafe(
      () =>
        (
          within(screen.getByRole('dialog')).getByTestId('email-equipment-picker').textContent ?? ''
        ).includes('Phạm vi máy vừa thay đổi. Hãy tìm và chọn lại máy, hoặc bấm bỏ chọn.'),
      'Phải hiện câu lỗi yêu cầu chọn lại máy',
    );
    await waitForSafe(
      () => screen.queryByRole('button', { name: 'Chọn máy SN-RIENG-Y' }) !== null,
      'Kết quả tìm máy phải tải lại không còn X',
    );

    const bodyText = document.body.textContent ?? '';
    expectSafe(!bodyText.includes('SN-RIENG-X'), 'Số máy X không được còn trên màn');
    expectSafe(!bodyText.includes('00908881'), 'Mã đầu cuối của X không được còn trên màn');
    expectSafe(!bodyText.includes('Trạm Riêng X'), 'Tên trạm của X không được còn trên màn');

    const dlgAfter = screen.getByRole('dialog');
    expectSafe(
      within(dlgAfter).getByLabelText<HTMLInputElement>('Mã sự cố').value === 'INC-6-TRUONG',
      'Mã sự cố phải còn nguyên',
    );
    expectSafe(
      within(dlgAfter).getByLabelText<HTMLInputElement>('Giờ lỗi').value === '2026-12-25T14:30',
      'Giờ lỗi phải còn nguyên',
    );
    expectSafe(
      within(dlgAfter).getByLabelText<HTMLInputElement>('Tháp', { selector: 'input' }).value ===
        'Phải',
      'Tháp phải còn nguyên',
    );
    expectSafe(
      within(dlgAfter).getByLabelText<HTMLInputElement>('Tên liên hệ').value ===
        'Liên Hệ Sáu Trường',
      'Tên liên hệ phải còn nguyên',
    );
    expectSafe(
      within(dlgAfter).getByLabelText<HTMLInputElement>('Điện thoại liên hệ').value ===
        '0900000009',
      'Điện thoại liên hệ phải còn nguyên',
    );
    expectSafe(
      within(dlgAfter).getByLabelText<HTMLTextAreaElement>('Mô tả lỗi').value ===
        'Mô tả lỗi sáu trường',
      'Mô tả lỗi phải còn nguyên',
    );

    // Clicking Save MUST send 0 PUTs while needsRepick is active!
    fireEvent.click(within(dlgAfter).getByRole('button', { name: 'Lưu' }));
    await settle();
    expect(manualPuts).toBe(0);
    expectSafe(screen.queryByRole('dialog') !== null, 'Hộp vẫn phải mở khi bị chặn lưu');
  });

  it('T05-32h: after repick error, picking device Y sends equipment_id Y; in another branch, clicking Clear sends equipment_id null', async () => {
    for (const branch of ['pickY', 'clear'] as const) {
      const putA = createDeferred<EmailReviewItemDto>();
      let putAStarted = false;
      let equipGets = 0;
      let patchBody: Record<string, unknown> | null = null;

      const deviceX = makeEquipment({
        id: 101,
        serial_no: 'SN-RIENG-X',
        terminal_no: '00908881',
        station: { id: 11, name: 'Trạm Riêng X' },
      });
      const deviceY = makeEquipment({
        id: 102,
        serial_no: 'SN-RIENG-Y',
        terminal_no: '00908882',
        station: { id: 12, name: 'Trạm Riêng Y' },
      });
      const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
      const detailB = makeQueued({ id: 502, subject: 'Thư B chọn lại', version: 3 });

      mockEmailReviewsApi({
        items: [itemA],
        handler: (req) => {
          if (req.method === 'PUT' && req.path === '/emails/501/review') {
            putAStarted = true;
            return putA.promise;
          }
          if (req.method === 'GET' && req.path === '/emails/502') {
            return detailB;
          }
          if (req.method === 'GET' && req.path === '/equipment') {
            equipGets += 1;
            return equipGets === 1
              ? { total: 1, items: [deviceX] }
              : { total: 1, items: [deviceY] };
          }
          if (req.method === 'PUT' && req.path === '/emails/502/manual') {
            patchBody = req.body;
            return { email: { ...detailB, version: 4 } };
          }
          return NOT_HANDLED;
        },
      });

      const { router, unmount } = renderEmailReviews({
        realMailboxRoutes: true,
        session: reviewSession(['email.handle', 'equipment.view']),
      });
      await waitForCards([501]);

      fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
      await waitForSafe(() => putAStarted, 'PUT A phải đã bắt đầu');

      act(() => {
        router().navigate('/hop-thu/502');
      });
      await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Rời màn phải mở hộp hỏi');
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ' }));
      await waitForSafe(
        () => screen.queryByTestId('email-actions') !== null,
        'Trang chi tiết B phải mở xong',
      );

      fireEvent.click(screen.getByRole('button', { name: 'Sửa gợi ý' }));
      await waitForSafe(
        () => screen.queryByRole('button', { name: 'Chọn máy SN-RIENG-X' }) !== null,
        'Phải hiện máy X',
      );
      fireEvent.click(screen.getByRole('button', { name: 'Chọn máy SN-RIENG-X' }));
      fireEvent.change(within(screen.getByRole('dialog')).getByLabelText('Mã sự cố'), {
        target: { value: 'INC-CHON-LAI' },
      });

      putA.reject(apiError(404, 'NOT_FOUND'));
      await waitForSafe(
        () =>
          (
            within(screen.getByRole('dialog')).getByTestId('email-equipment-picker').textContent ??
            ''
          ).includes('Phạm vi máy vừa thay đổi. Hãy tìm và chọn lại máy, hoặc bấm bỏ chọn.'),
        'Phải hiện lỗi chọn lại máy',
      );

      if (branch === 'pickY') {
        await waitForSafe(
          () => screen.queryByRole('button', { name: 'Chọn máy SN-RIENG-Y' }) !== null,
          'Phải hiện máy Y',
        );
        fireEvent.click(screen.getByRole('button', { name: 'Chọn máy SN-RIENG-Y' }));
      } else {
        fireEvent.click(
          within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ chọn máy' }),
        );
      }

      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Lưu' }));
      await waitForSafe(
        () => patchBody !== null,
        'Sau khi chọn lại hoặc bỏ chọn phải gửi PUT thành công',
      );
      expectSafeEqual(
        patchBody,
        {
          base_version: 3,
          equipment_id: branch === 'pickY' ? 102 : null,
          reference_no: 'INC-CHON-LAI',
          fault_start_time: null,
          fault_description: null,
          tower: null,
          contact_name: null,
          contact_phone: null,
        },
        'Thân PUT sau khi chọn lại hoặc bỏ chọn phải khớp đầy đủ',
      );
      await waitForSafe(() => screen.queryByRole('dialog') === null, 'Hộp phải đóng sau khi lưu');
      unmount();
    }
  });

  it('T05-32i: when picked device equals base.manual.equipment, PUT A 404 keeps it intact and allows saving', async () => {
    const putA = createDeferred<EmailReviewItemDto>();
    let putAStarted = false;
    let patchBody: Record<string, unknown> | null = null;

    const baseDevice = {
      id: 101,
      serial_no: 'SN-GOC-101',
      terminal_no: '00900101',
      equipment_type: 'I60XL',
      station: { id: 1, name: 'Trạm Gốc' },
    };
    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const detailB = makeQueued({
      id: 502,
      subject: 'Thư B có sẵn máy gốc',
      version: 3,
      manual: makeManual({ equipment: baseDevice }),
    });

    mockEmailReviewsApi({
      items: [itemA],
      handler: (req) => {
        if (req.method === 'PUT' && req.path === '/emails/501/review') {
          putAStarted = true;
          return putA.promise;
        }
        if (req.method === 'GET' && req.path === '/emails/502') {
          return detailB;
        }
        if (req.method === 'GET' && req.path === '/equipment') {
          return { total: 0, items: [] };
        }
        if (req.method === 'PUT' && req.path === '/emails/502/manual') {
          patchBody = req.body;
          return { email: { ...detailB, version: 4 } };
        }
        return NOT_HANDLED;
      },
    });

    const { router } = renderEmailReviews({
      realMailboxRoutes: true,
      session: reviewSession(['email.handle', 'equipment.view']),
    });
    await waitForCards([501]);

    fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(() => putAStarted, 'PUT A phải đã bắt đầu');

    act(() => {
      router().navigate('/hop-thu/502');
    });
    await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Rời màn phải mở hộp hỏi');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ' }));
    await waitForSafe(
      () => screen.queryByTestId('email-actions') !== null,
      'Trang chi tiết B phải mở xong',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Sửa gợi ý' }));
    await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Hộp sửa B phải mở');

    // PUT A returns 404 -> base equipment MUST be kept with NO repick error!
    putA.reject(apiError(404, 'NOT_FOUND'));
    await settle();

    const pickerText =
      within(screen.getByRole('dialog')).getByTestId('email-equipment-picker').textContent ?? '';
    expectSafe(pickerText.includes('SN-GOC-101'), 'Máy của bản gốc phải được giữ nguyên');
    expectSafe(
      !pickerText.includes('Phạm vi máy vừa thay đổi'),
      'Không được hiện lỗi chọn lại cho máy của bản gốc',
    );

    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(() => patchBody !== null, 'Phải lưu được với máy của bản gốc');
    expectSafeEqual(
      patchBody,
      {
        base_version: 3,
        equipment_id: 101,
        reference_no: null,
        fault_start_time: null,
        fault_description: null,
        tower: null,
        contact_name: null,
        contact_phone: null,
      },
      'PUT phải gửi đủ thân với equipment_id của bản gốc (101)',
    );
    await waitForSafe(
      () => screen.queryByRole('dialog') === null,
      'Hộp phải đóng sau khi lưu với máy của bản gốc',
    );
    expectSafe(
      (document.body.textContent ?? '').includes('Đã lưu bản sửa.'),
      'Phải hiện thông báo đã lưu sau khi lưu với máy của bản gốc',
    );
  });

  it('T05-32j: modal opened AFTER revocation signal is neither closed (403) nor forced to repick (404)', async () => {
    // Part 1: after 403 (markMailsRevoked), reopening detail B and opening modal keeps modal open.
    {
      const putA = createDeferred<EmailReviewItemDto>();
      let putAStarted = false;
      const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
      const detailB = makeQueued({ id: 502, subject: 'Thư B sau 403', version: 3 });

      mockEmailReviewsApi({
        items: [itemA],
        handler: (req) => {
          if (req.method === 'PUT' && req.path === '/emails/501/review') {
            putAStarted = true;
            return putA.promise;
          }
          if (req.method === 'GET' && req.path === '/emails/502') {
            return detailB;
          }
          if (req.method === 'GET' && req.path === '/equipment') {
            return { total: 0, items: [] };
          }
          return NOT_HANDLED;
        },
      });

      const { router, unmount } = renderEmailReviews({
        realMailboxRoutes: true,
        session: reviewSession(['email.handle', 'equipment.view']),
      });
      await waitForCards([501]);

      fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
      await waitForSafe(() => putAStarted, 'PUT A phải đã bắt đầu');

      act(() => {
        router().navigate('/hop-thu/502');
      });
      await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Rời màn phải mở hộp hỏi');
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ' }));
      await waitForSafe(
        () => screen.queryByTestId('email-actions') !== null,
        'Trang chi tiết B phải mở xong',
      );

      // Signal fires BEFORE modal is opened.
      putA.reject(apiError(403, 'FORBIDDEN'));
      await settle();
      await waitForSafe(
        () => screen.queryByTestId('email-actions') !== null,
        'Trang B đọc lại 200 phải sẵn sàng',
      );

      fireEvent.click(screen.getByRole('button', { name: 'Sửa gợi ý' }));
      await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Hộp mở sau 403 phải mở được');
      await settle();
      expectSafe(
        screen.queryByRole('dialog') !== null,
        'Hộp mở sau tín hiệu 403 không được bị đóng',
      );
      unmount();
    }

    // Part 2: after 404 (markEquipmentRevoked), opening modal AFTER signal and picking X does NOT require repick.
    {
      const putA = createDeferred<EmailReviewItemDto>();
      let putAStarted = false;
      let patchBody: Record<string, unknown> | null = null;
      const deviceX = makeEquipment({
        id: 101,
        serial_no: 'SN-SAU-404',
        terminal_no: '00900404',
        station: { id: 11, name: 'Trạm Sau 404' },
      });
      const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
      const detailB = makeQueued({ id: 502, subject: 'Thư B sau 404', version: 3 });

      mockEmailReviewsApi({
        items: [itemA],
        handler: (req) => {
          if (req.method === 'PUT' && req.path === '/emails/501/review') {
            putAStarted = true;
            return putA.promise;
          }
          if (req.method === 'GET' && req.path === '/emails/502') {
            return detailB;
          }
          if (req.method === 'GET' && req.path === '/equipment') {
            return { total: 1, items: [deviceX] };
          }
          if (req.method === 'PUT' && req.path === '/emails/502/manual') {
            patchBody = req.body;
            return { email: { ...detailB, version: 4 } };
          }
          return NOT_HANDLED;
        },
      });

      const { router, unmount } = renderEmailReviews({
        realMailboxRoutes: true,
        session: reviewSession(['email.handle', 'equipment.view']),
      });
      await waitForCards([501]);

      fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
      await waitForSafe(() => putAStarted, 'PUT A phải đã bắt đầu');

      act(() => {
        router().navigate('/hop-thu/502');
      });
      await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Rời màn phải mở hộp hỏi');
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ' }));
      await waitForSafe(
        () => screen.queryByTestId('email-actions') !== null,
        'Trang chi tiết B phải mở xong',
      );

      // Signal 404 fires BEFORE modal is opened.
      putA.reject(apiError(404, 'NOT_FOUND'));
      await settle();

      fireEvent.click(screen.getByRole('button', { name: 'Sửa gợi ý' }));
      await waitForSafe(
        () => screen.queryByRole('button', { name: 'Chọn máy SN-SAU-404' }) !== null,
        'Hộp mở sau 404 phải tìm được máy',
      );
      fireEvent.click(screen.getByRole('button', { name: 'Chọn máy SN-SAU-404' }));
      await settle();

      const pickerText =
        within(screen.getByRole('dialog')).getByTestId('email-equipment-picker').textContent ?? '';
      expectSafe(pickerText.includes('SN-SAU-404'), 'Máy chọn sau tín hiệu 404 phải giữ nguyên');
      expectSafe(
        !pickerText.includes('Phạm vi máy vừa thay đổi'),
        'Hộp mở sau tín hiệu 404 không được đòi chọn lại',
      );

      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Lưu' }));
      await waitForSafe(() => patchBody !== null, 'Phải lưu được máy chọn sau 404');
      expectSafeEqual(
        patchBody,
        {
          base_version: 3,
          equipment_id: 101,
          reference_no: null,
          fault_start_time: null,
          fault_description: null,
          tower: null,
          contact_name: null,
          contact_phone: null,
        },
        'PUT phải gửi đủ thân với equipment_id 101 sau tín hiệu 404',
      );
      await waitForSafe(
        () => screen.queryByRole('dialog') === null,
        'Hộp phải đóng sau khi lưu máy chọn sau 404',
      );
      expectSafe(
        (document.body.textContent ?? '').includes('Đã lưu bản sửa.'),
        'Phải hiện thông báo đã lưu sau khi lưu máy chọn sau 404',
      );
      unmount();
    }
  });

  it('T05-35a: in one act on a TODO card with 7 choices, clicking Wrong then Save sends exact 1 PUT with NEW choice, and with hanging GET leaves no draft and does not block navigation', async () => {
    const hangingListGet = createDeferred<Page<EmailReviewItemDto>>();
    let listCalls = 0;

    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const api = mockEmailReviewsApi({
      items: [itemA],
      handler: (req) => {
        if (req.method === 'GET' && req.path === '/emails/reviews') {
          listCalls += 1;
          if (listCalls >= 2) {
            return hangingListGet.promise;
          }
        }
        return NOT_HANDLED;
      },
    });

    const { router } = renderEmailReviews();
    await waitForCards([501]);

    // Populate all 7 choices first (seq = 1).
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    await settle();

    const mark = api.mark();
    // In ONE act: flip tower to Wrong AND click Save synchronously!
    act(() => {
      pickFieldAnswer(501, 'tower', false);
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    });

    await waitForCards([]);
    await settle();

    expectExactRequestsSince(
      api.requests,
      mark,
      [
        putReq(501, {
          base_version: 0,
          reading_hash: REVIEW_HASH_1,
          correct: allCorrect('tower'),
          note: null,
        }),
        listReq(),
        summaryReq(),
      ],
      'Chọn Sai rồi bấm Lưu trong cùng một nhịp phải gửi đúng 1 PUT mang lựa chọn mới',
    );
    expectSafe(listCalls === 2, 'GET tải lại danh sách phải đang treo');

    // Navigating away while GET still hangs must NOT open discard dialog (no orphan draft).
    act(() => {
      router().navigate('/tai-khoan');
    });
    await waitForSafe(
      () => router().pathname === '/tai-khoan',
      'Không còn nháp nên chuyển trang không được bị hỏi khi GET đang treo',
    );
    expectSafe(screen.queryByRole('dialog') === null, 'Không được mở hộp hỏi bỏ nháp');
  });

  it('T05-35b: in one act, clicking Save A then Wrong on A rejects the edit on A (1 PUT with old draft, A leaves TODO after PUT), while clicking Save A then Wrong on B keeps draft B and card B', async () => {
    // Branch 1: Save A then Wrong on A in one act.
    {
      const putA = createDeferred<EmailReviewItemDto>();
      const hangingListGet = createDeferred<Page<EmailReviewItemDto>>();
      let listCalls = 0;

      const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
      const savedA = {
        ...itemA,
        review: {
          version: 1,
          stale: false,
          correct: allCorrect(),
          note: null,
          reviewed_at: '2026-12-28T10:00:00.000Z',
          reviewed_by: { id: ME_ID, full_name: 'Người Kiểm' },
        },
      };
      const api = mockEmailReviewsApi({
        items: [itemA],
        handler: (req) => {
          if (req.method === 'PUT' && req.path === '/emails/501/review') {
            return putA.promise;
          }
          if (req.method === 'GET' && req.path === '/emails/reviews') {
            listCalls += 1;
            if (listCalls >= 2) {
              return hangingListGet.promise;
            }
          }
          return NOT_HANDLED;
        },
      });

      const { router, unmount } = renderEmailReviews();
      await waitForCards([501]);

      fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
      await settle();

      const mark = api.mark();
      act(() => {
        fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
        pickFieldAnswer(501, 'tower', false);
      });

      // While PUT A is in flight, card A stays locked with the old choices (Wrong click rejected).
      expectCardState(501, {
        answers: allCorrect(),
        note: '',
        locked: true,
        saveDisabled: true,
        hasConflict: false,
      });

      // Resolve PUT A while reload GET hangs -> card A leaves TODO, no orphan draft.
      putA.resolve(savedA);
      await waitForCards([]);
      await settle();

      expectExactRequestsSince(
        api.requests,
        mark,
        [
          putReq(501, {
            base_version: 0,
            reading_hash: REVIEW_HASH_1,
            correct: allCorrect(),
            note: null,
          }),
          listReq(),
          summaryReq(),
        ],
        'Bấm Lưu A rồi chọn Sai trên A cùng nhịp phải gửi 1 PUT mang bản lúc bấm Lưu',
      );
      expectSafe(listCalls === 2, 'GET tải lại danh sách phải đang treo');

      act(() => {
        router().navigate('/tai-khoan');
      });
      await waitForSafe(
        () => router().pathname === '/tai-khoan',
        'PUT A xong không còn nháp nên chuyển trang không bị hỏi',
      );
      expectSafe(screen.queryByRole('dialog') === null, 'Không được mở hộp hỏi');
      unmount();
    }

    // Branch 2: Save A then Wrong on B in one act -> PUT A carries A draft, draft B and card B stay.
    {
      const putA = createDeferred<EmailReviewItemDto>();
      const hangingListGet = createDeferred<Page<EmailReviewItemDto>>();
      let listCalls = 0;

      const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
      const itemB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 });
      const savedA = {
        ...itemA,
        review: {
          version: 1,
          stale: false,
          correct: allCorrect(),
          note: null,
          reviewed_at: '2026-12-28T10:00:00.000Z',
          reviewed_by: { id: ME_ID, full_name: 'Người Kiểm' },
        },
      };
      const api = mockEmailReviewsApi({
        items: [itemA, itemB],
        handler: (req) => {
          if (req.method === 'PUT' && req.path === '/emails/501/review') {
            return putA.promise;
          }
          if (req.method === 'GET' && req.path === '/emails/reviews') {
            listCalls += 1;
            if (listCalls >= 2) {
              return hangingListGet.promise;
            }
          }
          return NOT_HANDLED;
        },
      });

      const { unmount } = renderEmailReviews();
      await waitForCards([501, 502]);

      fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
      await settle();

      const mark = api.mark();
      act(() => {
        fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
        pickFieldAnswer(502, 'tower', false);
      });

      putA.resolve(savedA);
      await waitForCards([502]);
      await settle();

      expectExactRequestsSince(
        api.requests,
        mark,
        [
          putReq(501, {
            base_version: 0,
            reading_hash: REVIEW_HASH_1,
            correct: allCorrect(),
            note: null,
          }),
          listReq(),
          summaryReq(),
        ],
        'Bấm Lưu A rồi chọn Sai trên B cùng nhịp phải gửi đúng 1 PUT cho A',
      );
      expectCardState(502, {
        answers: { ...allNullAnswers(), tower: false },
        note: '',
        locked: false,
        saveDisabled: false,
        hasConflict: false,
      });
      unmount();
    }
  });

  it('T05-35c: switching tab in one act rejects stale editDraft and stale handleSave from old card (no draft, no missing error, 0 PUTs)', async () => {
    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const itemADone = {
      ...itemA,
      review: {
        version: 1,
        stale: false,
        correct: allCorrect(),
        note: null,
        reviewed_at: '2026-12-28T10:00:00.000Z',
        reviewed_by: { id: ME_ID, full_name: 'Người Kiểm' },
      },
    };
    const api = mockEmailReviewsApi({
      items: [itemA],
      handler: (req) => {
        if (req.method === 'GET' && req.path === '/emails/reviews' && req.query.status === 'DONE') {
          return { total: 1, items: [itemADone] };
        }
        return NOT_HANDLED;
      },
    });

    const { router } = renderEmailReviews();
    await waitForCards([501]);

    // Capture the old card's DOM controls BEFORE switching tab in the same act.
    const oldSaveBtn = cardScope(501).getByRole('button', { name: 'Lưu' });
    const oldWrongBtn = within(screen.getByTestId('review-field-501-tower')).getByRole('radio', {
      name: 'Sai',
    });
    const doneTab = screen.getByTestId('review-tab-DONE');

    const mark = api.mark();
    act(() => {
      fireEvent.click(doneTab);
      fireEvent.click(oldWrongBtn);
      fireEvent.click(oldSaveBtn);
    });
    await waitForSafe(
      () => screen.queryByTestId('review-meta-501') !== null,
      'Thẻ Đã kiểm phải tải xong',
    );
    await settle();

    // Must have 0 PUTs, no draft on DONE, and no missing-fields alert from stale Save!
    expectExactRequestsSince(
      api.requests,
      mark,
      [listReq({ status: 'DONE' })],
      'Đổi tab rồi bấm sửa và lưu bằng tay cầm cũ cùng nhịp không được gửi PUT',
    );
    expectCardState(501, {
      answers: allCorrect(),
      note: '',
      locked: false,
      saveDisabled: true,
      hasConflict: false,
    });
    expectSafe(
      !(document.body.textContent ?? '').includes('Còn trường chưa chọn Đúng hoặc Sai'),
      'Tay cầm Lưu cũ sau khi đổi tab không được phát saveBlocked sang tab mới',
    );
    expectSafe(
      within(screen.getByTestId('review-field-501-tower'))
        .getByRole('radiogroup')
        .getAttribute('aria-invalid') === null,
      'Trường của thẻ trên tab mới không được bị đánh dấu thiếu do Lưu cũ',
    );

    // Navigating away must NOT open discard dialog (proving editDraft did not create a draft).
    act(() => {
      router().navigate('/tai-khoan');
    });
    await waitForSafe(
      () => router().pathname === '/tai-khoan',
      'Không có nháp nào được tạo nên chuyển trang không bị hỏi',
    );
    expectSafe(screen.queryByRole('dialog') === null, 'Không được mở hộp hỏi bỏ nháp');
  });

  it('T05-36b: after PUT A 404, replaying stale source observer setOptions issues 0 source GETs; B still reads source & saves; when A returns from fresh GET, A reads source & saves', async () => {
    let sourceAGets = 0;
    let sourceBGets = 0;
    let putACalls = 0;
    let putBCalls = 0;
    let listCalls = 0;
    const secondList = createDeferred<Page<EmailReviewItemDto>>();

    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const itemB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 });

    mockEmailReviewsApi({
      items: [itemA, itemB],
      handler: (req) => {
        if (req.method === 'GET' && req.path === '/emails/501/source') {
          sourceAGets += 1;
          return DEFAULT_SOURCE;
        }
        if (req.method === 'GET' && req.path === '/emails/502/source') {
          sourceBGets += 1;
          return DEFAULT_SOURCE;
        }
        if (req.method === 'PUT' && req.path === '/emails/501/review') {
          putACalls += 1;
          if (putACalls === 1) {
            return Promise.reject(apiError(404, 'NOT_FOUND'));
          }
          return {
            ...itemA,
            review: {
              version: 1,
              stale: false,
              correct: allCorrect(),
              note: null,
              reviewed_at: '2026-12-28T10:00:00.000Z',
              reviewed_by: { id: ME_ID, full_name: 'Người Kiểm' },
            },
          };
        }
        if (req.method === 'PUT' && req.path === '/emails/502/review') {
          putBCalls += 1;
          return {
            ...itemB,
            review: {
              version: 1,
              stale: false,
              correct: allCorrect(),
              note: null,
              reviewed_at: '2026-12-28T10:00:00.000Z',
              reviewed_by: { id: ME_ID, full_name: 'Người Kiểm' },
            },
          };
        }
        if (req.method === 'GET' && req.path === '/emails/reviews') {
          listCalls += 1;
          if (listCalls === 1) {
            return { total: 2, items: [itemA, itemB] };
          }
          if (listCalls === 2) {
            return secondList.promise;
          }
          return { total: 1, items: [itemA] };
        }
        return NOT_HANDLED;
      },
    });

    const { queryClient } = renderEmailReviews();
    await waitForCards([501, 502]);

    // Open source panel for A and wait for it to load.
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Xem thư gốc' }));
    await waitForSafe(
      () =>
        within(screen.getByTestId('review-card-501')).queryByTestId('email-source-content') !==
        null,
      'Khung thư gốc A phải mở xong',
    );
    expect(sourceAGets).toBe(1);

    const sourceKeyA = mailboxKeys.source(ME_ID, 501);
    const sourceQueryA = queryClient.getQueryCache().find({ queryKey: sourceKeyA, exact: true });
    expectSafe(sourceQueryA !== undefined, 'Phải có khóa thư gốc A trong cache');
    const sourceObserverA = sourceQueryA!.observers[0]!;
    const staleOptionsA = { ...sourceObserverA.options };
    const sourceHashA = sourceQueryA!.queryHash;

    // Replay stale setOptions right when dropReviewedMail removes sourceKeyA!
    let replayedA = false;
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (!replayedA && event.type === 'removed' && event.query.queryHash === sourceHashA) {
        replayedA = true;
        sourceObserverA.setOptions(staleOptionsA);
      }
    });

    try {
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
      await waitForCards([502]);
      await settle();
    } finally {
      unsubscribe();
    }

    expectSafe(replayedA, 'Phải đã phát lại setOptions cũ của thư gốc A sau 404');
    expect(sourceAGets).toBe(1);
    expect(putACalls).toBe(1);

    // B still reads source and saves normally!
    fireEvent.click(cardScope(502).getByRole('button', { name: 'Xem thư gốc' }));
    await waitForSafe(
      () =>
        within(screen.getByTestId('review-card-502')).queryByTestId('email-source-content') !==
        null,
      'Thư B vẫn phải đọc được thư gốc sau khi A bị 404',
    );
    expect(sourceBGets).toBe(1);

    fireEvent.click(cardScope(502).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    fireEvent.click(cardScope(502).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(() => putBCalls === 1, 'Thư B vẫn phải lưu được sau khi A bị 404');

    // Fresh GET brings A back -> A remounts with fresh openSeq, can read source AND save!
    secondList.resolve({ total: 1, items: [itemA] });
    await waitForCards([501]);
    await settle();

    fireEvent.click(cardScope(501).getByRole('button', { name: 'Xem thư gốc' }));
    await waitForSafe(
      () =>
        within(screen.getByTestId('review-card-501')).queryByTestId('email-source-content') !==
        null,
      'Thư A quay lại từ GET mới phải đọc lại được thư gốc',
    );
    expect(sourceAGets).toBe(2);

    fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(() => putACalls === 2, 'Thư A quay lại từ GET mới phải lưu thành công');
    await waitForCards([]);
  });

  it('T05-37a: with equipment.view, when edit modal B is searching equipment and source B is open, PUT A 403 issues 0 extra equipment GETs and 0 extra source GETs while detail B still refetches', async () => {
    const putA = createDeferred<EmailReviewItemDto>();
    const hangingGetB = createDeferred<EmailDetailDto>();
    let putAStarted = false;
    let detailBGets = 0;
    let equipGets = 0;
    let sourceGets = 0;

    const deviceX = makeEquipment({
      id: 101,
      serial_no: 'SN-SEARCH-101',
      terminal_no: '00901101',
      station: { id: 11, name: 'Trạm Tìm 101' },
    });
    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const detailB = makeQueued({ id: 502, subject: 'Thư B đang tìm máy', version: 3 });

    mockEmailReviewsApi({
      items: [itemA],
      handler: (req) => {
        if (req.method === 'PUT' && req.path === '/emails/501/review') {
          putAStarted = true;
          return putA.promise;
        }
        if (req.method === 'GET' && req.path === '/emails/502') {
          detailBGets += 1;
          return detailBGets === 1 ? detailB : hangingGetB.promise;
        }
        if (req.method === 'GET' && req.path === '/emails/502/source') {
          sourceGets += 1;
          return DEFAULT_SOURCE;
        }
        if (req.method === 'GET' && req.path === '/equipment') {
          equipGets += 1;
          return { total: 1, items: [deviceX] };
        }
        return NOT_HANDLED;
      },
    });

    const { router, queryClient } = renderEmailReviews({
      realMailboxRoutes: true,
      session: reviewSession(['email.handle', 'equipment.view']),
    });
    await waitForCards([501]);

    fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(() => putAStarted, 'PUT A phải đã bắt đầu');

    act(() => {
      router().navigate('/hop-thu/502');
    });
    await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Rời màn phải mở hộp hỏi');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ' }));
    await waitForSafe(
      () => screen.queryByTestId('email-actions') !== null,
      'Trang chi tiết B phải mở xong',
    );

    // Open source panel B and capture its observer to replay on 403.
    fireEvent.click(screen.getByRole('button', { name: 'Xem thư gốc' }));
    await waitForSafe(
      () => screen.queryByTestId('email-source-content') !== null,
      'Thư gốc B phải mở xong',
    );
    expect(sourceGets).toBe(1);

    const sourceKey = mailboxKeys.source(ME_ID, 502);
    const sourceQuery = queryClient.getQueryCache().find({ queryKey: sourceKey, exact: true });
    expectSafe(sourceQuery !== undefined, 'Phải có khóa thư gốc B trong cache');
    const sourceObserver = sourceQuery!.observers[0]!;
    const staleSourceOptions = { ...sourceObserver.options };
    const sourceHash = sourceQuery!.queryHash;

    // Open edit modal B so equipment search observer is active!
    fireEvent.click(screen.getByRole('button', { name: 'Sửa gợi ý' }));
    await waitForSafe(
      () => screen.queryByRole('button', { name: 'Chọn máy SN-SEARCH-101' }) !== null,
      'Hộp sửa B phải đã tải xong kết quả tìm máy',
    );
    expect(equipGets).toBe(1);

    let replayedSource = false;
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (!replayedSource && event.type === 'removed' && event.query.queryHash === sourceHash) {
        replayedSource = true;
        sourceObserver.setOptions(staleSourceOptions);
      }
    });

    try {
      putA.reject(apiError(403, 'FORBIDDEN'));
      await waitForSafe(
        () =>
          screen.queryByRole('dialog') === null &&
          screen.queryByTestId('email-source-content') === null &&
          screen.queryByTestId('email-header') === null,
        'PUT A 403 phải đóng ngay hộp sửa, thư gốc và ẩn dữ liệu B',
      );
      await settle();
    } finally {
      unsubscribe();
    }

    expectSafe(replayedSource, 'Phải đã phát lại setOptions cũ của thư gốc B sau 403');
    expect(equipGets).toBe(1);
    expect(sourceGets).toBe(1);
    expect(detailBGets).toBe(2);
  });

  it(
    'T05-37b: late mailbox EDIT/IGNORE/REPROCESS success or error after PUT A 403 drops UI result (no notice, no redirect, no modal), while without 403 all three report normally',
    SLOW,
    async () => {
      // Part 1: EDIT, IGNORE, REPROCESS late success (email !== null) after PUT A 403 -> no notice, no redirect!
      for (const action of ['EDIT', 'IGNORE', 'REPROCESS'] as const) {
        const putA = createDeferred<EmailReviewItemDto>();
        const actionB = createDeferred<{ email: EmailDetailDto | null }>();
        const hangingGetB = createDeferred<EmailDetailDto>();
        let putAStarted = false;
        let actionBStarted = false;
        let detailBGets = 0;

        const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
        const detailB = makeQueued({ id: 502, subject: 'Thư B lệnh chạy song song', version: 3 });

        mockEmailReviewsApi({
          items: [itemA],
          handler: (req) => {
            if (req.method === 'PUT' && req.path === '/emails/501/review') {
              putAStarted = true;
              return putA.promise;
            }
            if (req.method === 'GET' && req.path === '/emails/502') {
              detailBGets += 1;
              return detailBGets === 1 ? detailB : hangingGetB.promise;
            }
            if (req.method === 'GET' && req.path === '/equipment') {
              return { total: 0, items: [] };
            }
            if (
              (action === 'EDIT' && req.method === 'PUT' && req.path === '/emails/502/manual') ||
              (action === 'IGNORE' && req.method === 'POST' && req.path === '/emails/502/ignore') ||
              (action === 'REPROCESS' &&
                req.method === 'POST' &&
                req.path === '/emails/502/reprocess')
            ) {
              actionBStarted = true;
              return actionB.promise;
            }
            return NOT_HANDLED;
          },
        });

        const { router, unmount } = renderEmailReviews({ realMailboxRoutes: true });
        await waitForCards([501]);

        fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
        fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
        await waitForSafe(() => putAStarted, 'PUT A phải đã bắt đầu');

        act(() => {
          router().navigate('/hop-thu/502');
        });
        await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Rời màn phải mở hộp hỏi');
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ' }));
        await waitForSafe(
          () => screen.queryByTestId('email-actions') !== null,
          'Trang chi tiết B phải mở xong',
        );

        if (action === 'EDIT') {
          fireEvent.click(screen.getByRole('button', { name: 'Sửa gợi ý' }));
          await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Hộp sửa B phải mở');
          fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Lưu' }));
        } else if (action === 'IGNORE') {
          fireEvent.click(screen.getByRole('button', { name: 'Bỏ qua' }));
          await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Hộp bỏ qua B phải mở');
          fireEvent.change(within(screen.getByRole('dialog')).getByLabelText('Ghi chú'), {
            target: { value: 'Lý do bỏ qua' },
          });
          fireEvent.click(
            within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ qua' }),
          );
        } else {
          fireEvent.click(screen.getByRole('button', { name: 'Chạy lại' }));
        }
        await waitForSafe(() => actionBStarted, 'Lệnh của B phải đã gửi');

        // PUT A returns 403 while GET B hangs!
        putA.reject(apiError(403, 'FORBIDDEN'));
        await waitForSafe(
          () =>
            screen.queryByRole('dialog') === null && screen.queryByTestId('email-header') === null,
          'PUT A 403 phải đóng hộp và ẩn B ngay',
        );

        // Late success of B -> must show NO notice, NO dialog, NO navigation!
        actionB.resolve({
          email: { ...detailB, version: 4, state: 'DA_PHAN_TICH', reason: null },
        });
        await settle();

        const bodyText = document.body.textContent ?? '';
        expectSafe(
          screen.queryByRole('alert') === null &&
            screen.queryByRole('status') === null &&
            screen.queryByRole('dialog') === null &&
            !bodyText.includes('Đã lưu bản sửa.') &&
            !bodyText.includes('Đã bỏ qua thư.') &&
            !bodyText.includes('Đã phân tích xong.'),
          'Thành công muộn sau 403 không được hiện thông báo hay mở lại hộp',
        );
        expectSafe(
          router().pathname === '/hop-thu/502',
          'Thành công muộn sau 403 không được chuyển trang',
        );
        unmount();
      }

      // Part 2: late success with email: null after PUT A 403 -> does NOT announceLeftScope, does NOT redirect to list, no saved notice, shows outOfScope without B data!
      {
        clearLeftScope();
        const putA = createDeferred<EmailReviewItemDto>();
        const editB = createDeferred<{ email: EmailDetailDto | null }>();
        const hangingGetB = createDeferred<EmailDetailDto>();
        let putAStarted = false;
        let editBStarted = false;
        let detailBGets = 0;

        const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
        const detailB = makeQueued({ id: 502, subject: REVIEW_CANARY_SUBJECT, version: 3 });

        mockEmailReviewsApi({
          items: [itemA],
          handler: (req) => {
            if (req.method === 'PUT' && req.path === '/emails/501/review') {
              putAStarted = true;
              return putA.promise;
            }
            if (req.method === 'GET' && req.path === '/emails/502') {
              detailBGets += 1;
              return detailBGets === 1 ? detailB : hangingGetB.promise;
            }
            if (req.method === 'GET' && req.path === '/equipment') {
              return { total: 0, items: [] };
            }
            if (req.method === 'PUT' && req.path === '/emails/502/manual') {
              editBStarted = true;
              return editB.promise;
            }
            return NOT_HANDLED;
          },
        });

        const { router, unmount } = renderEmailReviews({ realMailboxRoutes: true });
        await waitForCards([501]);

        fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
        fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
        await waitForSafe(() => putAStarted, 'PUT A phải đã bắt đầu');

        act(() => {
          router().navigate('/hop-thu/502');
        });
        await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Rời màn phải mở hộp hỏi');
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ' }));
        await waitForSafe(
          () => screen.queryByTestId('email-actions') !== null,
          'Trang chi tiết B phải mở xong',
        );

        fireEvent.click(screen.getByRole('button', { name: 'Sửa gợi ý' }));
        await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Hộp sửa B phải mở');
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Lưu' }));
        await waitForSafe(() => editBStarted, 'PUT B phải đã gửi');

        putA.reject(apiError(403, 'FORBIDDEN'));
        await waitForSafe(
          () =>
            screen.queryByRole('dialog') === null && screen.queryByTestId('email-header') === null,
          'PUT A 403 phải đóng hộp và ẩn B ngay',
        );

        editB.resolve({ email: null });
        await settle();

        expectSafe(
          !isLeftScopeAnnounced({ userId: ME_ID, scope: 0 }),
          'Thành công muộn trả email null sau 403 không được gọi announceLeftScope',
        );
        expectSafe(
          router().pathname === '/hop-thu/502',
          'Thành công muộn trả email null sau 403 không được chuyển về danh sách',
        );
        expectSafe(
          !(document.body.textContent ?? '').includes('Đã lưu bản sửa.'),
          'Thành công muộn sau 403 không được hiện thông báo đã lưu',
        );
        expectSafe(
          (document.body.textContent ?? '').includes(
            'Thư này thuộc trạm khác nên bạn không còn xem được.',
          ),
          'Vẫn giữ trạng thái ngoài phạm vi từ dấu của lệnh B',
        );
        expectNoSensitiveTextOnScreen();
        unmount();
      }

      // Part 3: late error (500) on B after PUT A 403 -> no error notice, no modal!
      {
        const putA = createDeferred<EmailReviewItemDto>();
        const editB = createDeferred<{ email: EmailDetailDto | null }>();
        const hangingGetB = createDeferred<EmailDetailDto>();
        let putAStarted = false;
        let editBStarted = false;
        let detailBGets = 0;

        const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
        const detailB = makeQueued({ id: 502, subject: 'Thư B lỗi muộn', version: 3 });

        mockEmailReviewsApi({
          items: [itemA],
          handler: (req) => {
            if (req.method === 'PUT' && req.path === '/emails/501/review') {
              putAStarted = true;
              return putA.promise;
            }
            if (req.method === 'GET' && req.path === '/emails/502') {
              detailBGets += 1;
              return detailBGets === 1 ? detailB : hangingGetB.promise;
            }
            if (req.method === 'GET' && req.path === '/equipment') {
              return { total: 0, items: [] };
            }
            if (req.method === 'PUT' && req.path === '/emails/502/manual') {
              editBStarted = true;
              return editB.promise;
            }
            return NOT_HANDLED;
          },
        });

        const { router, unmount } = renderEmailReviews({ realMailboxRoutes: true });
        await waitForCards([501]);

        fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
        fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
        await waitForSafe(() => putAStarted, 'PUT A phải đã bắt đầu');

        act(() => {
          router().navigate('/hop-thu/502');
        });
        await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Rời màn phải mở hộp hỏi');
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ' }));
        await waitForSafe(
          () => screen.queryByTestId('email-actions') !== null,
          'Trang chi tiết B phải mở xong',
        );

        fireEvent.click(screen.getByRole('button', { name: 'Sửa gợi ý' }));
        await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Hộp sửa B phải mở');
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Lưu' }));
        await waitForSafe(() => editBStarted, 'PUT B phải đã gửi');

        putA.reject(apiError(403, 'FORBIDDEN'));
        await waitForSafe(
          () =>
            screen.queryByRole('dialog') === null && screen.queryByTestId('email-header') === null,
          'PUT A 403 phải đóng hộp và ẩn B ngay',
        );

        editB.reject(apiError(500, 'INTERNAL_ERROR'));
        await settle();

        expectSafe(
          screen.queryByRole('alert') === null &&
            screen.queryByRole('status') === null &&
            screen.queryByRole('dialog') === null,
          'Lỗi muộn sau 403 không được hiện thông báo lỗi hay mở lại hộp',
        );
        unmount();
      }

      // Part 4: without 403, EDIT, IGNORE, and REPROCESS all show their normal notices!
      for (const [action, expectedNotice] of [
        ['EDIT', 'Đã lưu bản sửa.'],
        ['IGNORE', 'Đã bỏ qua thư.'],
        ['REPROCESS', 'Đã phân tích xong.'],
      ] as const) {
        const detailB = makeQueued({ id: 502, subject: 'Thư B bình thường', version: 3 });

        mockEmailReviewsApi({
          items: [],
          handler: (req) => {
            if (req.method === 'GET' && req.path === '/emails/502') {
              return detailB;
            }
            if (req.method === 'GET' && req.path === '/equipment') {
              return { total: 0, items: [] };
            }
            if (req.method === 'PUT' && req.path === '/emails/502/manual') {
              return { email: { ...detailB, version: 4 } };
            }
            if (req.method === 'POST' && req.path === '/emails/502/ignore') {
              return { email: { ...detailB, version: 4, state: 'BO_QUA' } };
            }
            if (req.method === 'POST' && req.path === '/emails/502/reprocess') {
              return { email: { ...detailB, version: 4, state: 'DA_PHAN_TICH', reason: null } };
            }
            return NOT_HANDLED;
          },
        });

        const { unmount } = renderEmailReviews({
          initialPath: '/hop-thu/502',
          realMailboxRoutes: true,
        });
        await waitForSafe(
          () => screen.queryByTestId('email-actions') !== null,
          'Trang chi tiết B phải mở xong',
        );

        if (action === 'EDIT') {
          fireEvent.click(screen.getByRole('button', { name: 'Sửa gợi ý' }));
          await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Hộp sửa phải mở');
          fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Lưu' }));
        } else if (action === 'IGNORE') {
          fireEvent.click(screen.getByRole('button', { name: 'Bỏ qua' }));
          await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Hộp bỏ qua phải mở');
          fireEvent.change(within(screen.getByRole('dialog')).getByLabelText('Ghi chú'), {
            target: { value: 'Lý do bỏ qua' },
          });
          fireEvent.click(
            within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ qua' }),
          );
        } else {
          fireEvent.click(screen.getByRole('button', { name: 'Chạy lại' }));
        }

        await waitForSafe(
          () => (document.body.textContent ?? '').includes(expectedNotice),
          'Không có 403 thì phải hiện thông báo như cũ',
        );
        unmount();
      }
    },
  );

  it(
    'T05-38a: when base equipment X becomes Y on GET B after PUT A 404, X disappears from modal while 6 fields stay, 0 PUTs, and Load latest switches to Y and saves with new base_version; picked Z stays visible',
    SLOW,
    async () => {
      const deviceX = {
        id: 101,
        serial_no: 'SN-GOC-X',
        terminal_no: '00908101',
        equipment_type: 'I60XL',
        station: { id: 11, name: 'Trạm Gốc X' },
      };
      const deviceY = {
        id: 102,
        serial_no: 'SN-MOI-Y',
        terminal_no: '00908102',
        equipment_type: 'I60XL',
        station: { id: 12, name: 'Trạm Mới Y' },
      };
      const deviceZ = makeEquipment({
        id: 103,
        serial_no: 'SN-CHON-Z',
        terminal_no: '00908103',
        station: { id: 13, name: 'Trạm Chọn Z' },
      });

      // Branch 1: B has base X -> user edits 6 fields -> PUT A 404 -> GET B returns Y v4 -> X gone, 6 fields kept, 0 PUTs -> Load latest -> shows Y & saves v4.
      {
        const putA = createDeferred<EmailReviewItemDto>();
        let putAStarted = false;
        let detailBGets = 0;
        let manualPuts = 0;
        let patchBody: Record<string, unknown> | null = null;

        const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
        const detailBv3 = makeQueued({
          id: 502,
          subject: 'Thư B máy gốc X',
          version: 3,
          manual: makeManual({ equipment: deviceX }),
        });
        const detailBv4 = makeQueued({
          id: 502,
          subject: 'Thư B máy gốc X',
          version: 4,
          manual: makeManual({ equipment: deviceY }),
        });

        mockEmailReviewsApi({
          items: [itemA],
          handler: (req) => {
            if (req.method === 'PUT' && req.path === '/emails/501/review') {
              putAStarted = true;
              return putA.promise;
            }
            if (req.method === 'GET' && req.path === '/emails/502') {
              detailBGets += 1;
              return detailBGets === 1 ? detailBv3 : detailBv4;
            }
            if (req.method === 'GET' && req.path === '/equipment') {
              return { total: 0, items: [] };
            }
            if (req.method === 'PUT' && req.path === '/emails/502/manual') {
              manualPuts += 1;
              patchBody = req.body;
              return { email: { ...detailBv4, version: 5 } };
            }
            return NOT_HANDLED;
          },
        });

        const { router, unmount } = renderEmailReviews({
          realMailboxRoutes: true,
          session: reviewSession(['email.handle', 'equipment.view']),
        });
        await waitForCards([501]);

        fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
        fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
        await waitForSafe(() => putAStarted, 'PUT A phải đã bắt đầu');

        act(() => {
          router().navigate('/hop-thu/502');
        });
        await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Rời màn phải mở hộp hỏi');
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ' }));
        await waitForSafe(
          () => screen.queryByTestId('email-actions') !== null,
          'Trang chi tiết B phải mở xong',
        );

        fireEvent.click(screen.getByRole('button', { name: 'Sửa gợi ý' }));
        await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Hộp sửa B phải mở');

        const dlg = screen.getByRole('dialog');
        fireEvent.change(within(dlg).getByLabelText('Mã sự cố'), {
          target: { value: 'INC-S4-6' },
        });
        fireEvent.change(within(dlg).getByLabelText('Giờ lỗi'), {
          target: { value: '2026-12-25T15:45' },
        });
        await pick('Tháp', 'Phải');
        fireEvent.change(within(dlg).getByLabelText('Tên liên hệ'), {
          target: { value: 'Liên Hệ S4' },
        });
        fireEvent.change(within(dlg).getByLabelText('Điện thoại liên hệ'), {
          target: { value: '0900000044' },
        });
        fireEvent.change(within(dlg).getByLabelText('Mô tả lỗi'), {
          target: { value: 'Mô tả S4 sáu trường' },
        });

        // PUT A returns 404 -> GET B returns Y (v4) -> modal enters conflict and hides X completely!
        putA.reject(apiError(404, 'NOT_FOUND'));
        await waitForSafe(
          () =>
            within(screen.getByRole('dialog')).queryByRole('button', { name: 'Tải bản mới' }) !==
            null,
          'Đổi máy gốc sang Y phải hiện cảnh báo xung đột với nút Tải bản mới',
        );
        await settle();

        const dlgAfter = screen.getByRole('dialog');
        const bodyText = document.body.textContent ?? '';
        expectSafe(!bodyText.includes('SN-GOC-X'), 'Không được còn số máy X ở bất cứ đâu');
        expectSafe(!bodyText.includes('00908101'), 'Không được còn mã đầu cuối X ở bất cứ đâu');
        expectSafe(!bodyText.includes('Trạm Gốc X'), 'Không được còn tên trạm X ở bất cứ đâu');

        expectSafe(
          within(dlgAfter).getByLabelText<HTMLInputElement>('Mã sự cố').value === 'INC-S4-6',
          'Mã sự cố phải còn nguyên',
        );
        expectSafe(
          within(dlgAfter).getByLabelText<HTMLInputElement>('Giờ lỗi').value === '2026-12-25T15:45',
          'Giờ lỗi phải còn nguyên',
        );
        expectSafe(
          within(dlgAfter).getByLabelText<HTMLInputElement>('Tháp', { selector: 'input' }).value ===
            'Phải',
          'Tháp phải còn nguyên',
        );
        expectSafe(
          within(dlgAfter).getByLabelText<HTMLInputElement>('Tên liên hệ').value === 'Liên Hệ S4',
          'Tên liên hệ phải còn nguyên',
        );
        expectSafe(
          within(dlgAfter).getByLabelText<HTMLInputElement>('Điện thoại liên hệ').value ===
            '0900000044',
          'Điện thoại liên hệ phải còn nguyên',
        );
        expectSafe(
          within(dlgAfter).getByLabelText<HTMLTextAreaElement>('Mô tả lỗi').value ===
            'Mô tả S4 sáu trường',
          'Mô tả lỗi phải còn nguyên',
        );

        const saveBtn = within(dlgAfter).getByRole('button', { name: 'Lưu' });
        expectSafe(saveBtn.hasAttribute('disabled'), 'Lưu phải bị khóa bởi hasConflict');
        fireEvent.click(saveBtn);
        await settle();
        expect(manualPuts).toBe(0);

        // Click Load latest -> shows Y and allows saving with base_version 4!
        fireEvent.click(within(dlgAfter).getByRole('button', { name: 'Tải bản mới' }));
        await waitForSafe(
          () =>
            (
              within(screen.getByRole('dialog')).getByTestId('picked-equipment').textContent ?? ''
            ).includes('SN-MOI-Y'),
          'Bấm Tải bản mới phải hiện máy Y',
        );
        expectSafe(
          within(screen.getByRole('dialog')).queryByRole('button', { name: 'Tải bản mới' }) ===
            null,
          'Sau Tải bản mới phải gỡ cảnh báo xung đột',
        );

        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Lưu' }));
        await waitForSafe(() => manualPuts === 1, 'Sau Tải bản mới phải lưu được');
        expectSafeEqual(
          patchBody,
          {
            base_version: 4,
            equipment_id: 102,
            reference_no: null,
            fault_start_time: null,
            fault_description: null,
            tower: null,
            contact_name: null,
            contact_phone: null,
          },
          'PUT sau Tải bản mới phải gửi base_version mới (4) và máy Y (102)',
        );
        await waitForSafe(
          () => screen.queryByRole('dialog') === null,
          'Hộp phải đóng sau khi lưu thành công',
        );
        expectSafe(
          (document.body.textContent ?? '').includes('Đã lưu bản sửa.'),
          'Phải hiện thông báo đã lưu',
        );
        unmount();
      }

      // Branch 2: user picked Z !== base X, then GET B refreshes with Y (no 404) -> Z stays shown, X hidden, Save locked.
      {
        let detailBGets = 0;
        const detailBv3 = makeQueued({
          id: 502,
          subject: 'Thư B chọn Z',
          version: 3,
          manual: makeManual({ equipment: deviceX }),
        });
        const detailBv4 = makeQueued({
          id: 502,
          subject: 'Thư B chọn Z',
          version: 4,
          manual: makeManual({ equipment: deviceY }),
        });

        mockEmailReviewsApi({
          items: [],
          handler: (req) => {
            if (req.method === 'GET' && req.path === '/emails/502') {
              detailBGets += 1;
              return detailBGets === 1 ? detailBv3 : detailBv4;
            }
            if (req.method === 'GET' && req.path === '/equipment') {
              return { total: 1, items: [deviceZ] };
            }
            return NOT_HANDLED;
          },
        });

        const { queryClient, unmount } = renderEmailReviews({
          initialPath: '/hop-thu/502',
          realMailboxRoutes: true,
          session: reviewSession(['email.handle', 'equipment.view']),
        });
        await waitForSafe(
          () => screen.queryByTestId('email-actions') !== null,
          'Trang chi tiết B phải mở xong',
        );

        fireEvent.click(screen.getByRole('button', { name: 'Sửa gợi ý' }));
        await waitForSafe(
          () => screen.queryByRole('button', { name: 'Chọn máy SN-CHON-Z' }) !== null,
          'Phải hiện máy Z để chọn',
        );
        fireEvent.click(screen.getByRole('button', { name: 'Chọn máy SN-CHON-Z' }));

        await act(async () => {
          await queryClient.invalidateQueries({
            queryKey: mailboxKeys.detail(ME_ID, 502),
            exact: true,
          });
        });
        await waitForSafe(
          () =>
            within(screen.getByRole('dialog')).queryByRole('button', { name: 'Tải bản mới' }) !==
            null,
          'Đổi máy gốc sang Y phải bật xung đột',
        );

        const pickedText =
          within(screen.getByRole('dialog')).getByTestId('picked-equipment').textContent ?? '';
        expectSafe(
          pickedText.includes('SN-CHON-Z'),
          'Người dùng đã chọn máy khác (Z) thì vẫn phải hiện máy Z',
        );
        expectSafe(
          !(document.body.textContent ?? '').includes('SN-GOC-X'),
          'Máy gốc X không được còn xuất hiện ở đâu',
        );
        unmount();
      }
    },
  );

  it(
    'T05-38b: S4 boundary branches — GET returning same X keeps modal unlocked and savable; base equipment null does not conflict; hidesMore takes precedence and closes modal',
    SLOW,
    async () => {
      const deviceX = {
        id: 101,
        serial_no: 'SN-GOC-X',
        terminal_no: '00908101',
        equipment_type: 'I60XL',
        station: { id: 11, name: 'Trạm Gốc X' },
      };
      const deviceY = {
        id: 102,
        serial_no: 'SN-MOI-Y',
        terminal_no: '00908102',
        equipment_type: 'I60XL',
        station: { id: 12, name: 'Trạm Mới Y' },
      };

      // Branch 1: GET B still returns X after PUT A 404 -> no conflict, X stays, saves cleanly.
      {
        const putA = createDeferred<EmailReviewItemDto>();
        let putAStarted = false;
        let patchBody: Record<string, unknown> | null = null;
        const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
        const detailB = makeQueued({
          id: 502,
          subject: 'Thư B giữ nguyên X',
          version: 3,
          manual: makeManual({ equipment: deviceX }),
        });

        mockEmailReviewsApi({
          items: [itemA],
          handler: (req) => {
            if (req.method === 'PUT' && req.path === '/emails/501/review') {
              putAStarted = true;
              return putA.promise;
            }
            if (req.method === 'GET' && req.path === '/emails/502') {
              return detailB;
            }
            if (req.method === 'GET' && req.path === '/equipment') {
              return { total: 0, items: [] };
            }
            if (req.method === 'PUT' && req.path === '/emails/502/manual') {
              patchBody = req.body;
              return { email: { ...detailB, version: 4 } };
            }
            return NOT_HANDLED;
          },
        });

        const { router, unmount } = renderEmailReviews({
          realMailboxRoutes: true,
          session: reviewSession(['email.handle', 'equipment.view']),
        });
        await waitForCards([501]);

        fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
        fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
        await waitForSafe(() => putAStarted, 'PUT A phải đã bắt đầu');

        act(() => {
          router().navigate('/hop-thu/502');
        });
        await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Rời màn phải mở hộp hỏi');
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ' }));
        await waitForSafe(
          () => screen.queryByTestId('email-actions') !== null,
          'Trang chi tiết B phải mở xong',
        );

        fireEvent.click(screen.getByRole('button', { name: 'Sửa gợi ý' }));
        await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Hộp sửa B phải mở');
        fireEvent.change(within(screen.getByRole('dialog')).getByLabelText('Mã sự cố'), {
          target: { value: 'INC-VAN-X' },
        });

        putA.reject(apiError(404, 'NOT_FOUND'));
        await settle();

        const dlg = screen.getByRole('dialog');
        expectSafe(
          within(dlg).queryByRole('button', { name: 'Tải bản mới' }) === null,
          'GET trả vẫn X thì không được báo xung đột',
        );
        expectSafe(
          (within(dlg).getByTestId('picked-equipment').textContent ?? '').includes('SN-GOC-X'),
          'GET trả vẫn X thì phải giữ nguyên máy X',
        );

        fireEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }));
        await waitForSafe(() => patchBody !== null, 'GET trả vẫn X phải lưu được');
        expectSafeEqual(
          patchBody,
          {
            base_version: 3,
            equipment_id: 101,
            reference_no: 'INC-VAN-X',
            fault_start_time: null,
            fault_description: null,
            tower: null,
            contact_name: null,
            contact_phone: null,
          },
          'PUT khi máy gốc vẫn X phải gửi đủ thân',
        );
        await waitForSafe(() => screen.queryByRole('dialog') === null, 'Hộp phải đóng sau khi lưu');
        unmount();
      }

      // Branch 2: base equipment is null -> GET B returns Y -> NO conflict!
      {
        const putA = createDeferred<EmailReviewItemDto>();
        let putAStarted = false;
        let detailBGets = 0;
        const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
        const detailBNull = makeQueued({
          id: 502,
          subject: 'Thư B máy gốc null',
          version: 3,
          manual: null,
        });
        const detailBWithY = makeQueued({
          id: 502,
          subject: 'Thư B máy gốc null',
          version: 4,
          manual: makeManual({ equipment: deviceY }),
        });

        mockEmailReviewsApi({
          items: [itemA],
          handler: (req) => {
            if (req.method === 'PUT' && req.path === '/emails/501/review') {
              putAStarted = true;
              return putA.promise;
            }
            if (req.method === 'GET' && req.path === '/emails/502') {
              detailBGets += 1;
              return detailBGets === 1 ? detailBNull : detailBWithY;
            }
            if (req.method === 'GET' && req.path === '/equipment') {
              return { total: 0, items: [] };
            }
            return NOT_HANDLED;
          },
        });

        const { router, unmount } = renderEmailReviews({
          realMailboxRoutes: true,
          session: reviewSession(['email.handle', 'equipment.view']),
        });
        await waitForCards([501]);

        fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
        fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
        await waitForSafe(() => putAStarted, 'PUT A phải đã bắt đầu');

        act(() => {
          router().navigate('/hop-thu/502');
        });
        await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Rời màn phải mở hộp hỏi');
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ' }));
        await waitForSafe(
          () => screen.queryByTestId('email-actions') !== null,
          'Trang chi tiết B phải mở xong',
        );

        fireEvent.click(screen.getByRole('button', { name: 'Sửa gợi ý' }));
        await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Hộp sửa B phải mở');

        putA.reject(apiError(404, 'NOT_FOUND'));
        await waitForSafe(() => detailBGets === 2, 'GET B phải tải lại bản mới');
        await settle();

        const dlg = screen.getByRole('dialog');
        expectSafe(
          within(dlg).queryByRole('button', { name: 'Tải bản mới' }) === null,
          'Máy gốc là null thì không được coi là xung đột',
        );
        expectSafe(
          !within(dlg).getByRole('button', { name: 'Lưu' }).hasAttribute('disabled'),
          'Máy gốc là null thì nút Lưu không bị khóa',
        );
        unmount();
      }

      // Branch 3: hidesMore (equipment_hidden: true) still runs before S4 and closes modal!
      {
        const putA = createDeferred<EmailReviewItemDto>();
        let putAStarted = false;
        let detailBGets = 0;
        const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
        const detailBVisible = makeQueued({
          id: 502,
          subject: 'Thư B bị che máy',
          version: 3,
          manual: makeManual({ equipment: deviceX }),
        });
        const detailBHidden = makeQueued({
          id: 502,
          subject: 'Thư B bị che máy',
          version: 4,
          manual: makeManual({ equipment: null, equipment_hidden: true }),
        });

        mockEmailReviewsApi({
          items: [itemA],
          handler: (req) => {
            if (req.method === 'PUT' && req.path === '/emails/501/review') {
              putAStarted = true;
              return putA.promise;
            }
            if (req.method === 'GET' && req.path === '/emails/502') {
              detailBGets += 1;
              return detailBGets === 1 ? detailBVisible : detailBHidden;
            }
            if (req.method === 'GET' && req.path === '/equipment') {
              return { total: 0, items: [] };
            }
            return NOT_HANDLED;
          },
        });

        const { router, unmount } = renderEmailReviews({
          realMailboxRoutes: true,
          session: reviewSession(['email.handle', 'equipment.view']),
        });
        await waitForCards([501]);

        fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
        fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
        await waitForSafe(() => putAStarted, 'PUT A phải đã bắt đầu');

        act(() => {
          router().navigate('/hop-thu/502');
        });
        await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Rời màn phải mở hộp hỏi');
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ' }));
        await waitForSafe(
          () => screen.queryByTestId('email-actions') !== null,
          'Trang chi tiết B phải mở xong',
        );

        fireEvent.click(screen.getByRole('button', { name: 'Sửa gợi ý' }));
        await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Hộp sửa B phải mở');

        putA.reject(apiError(404, 'NOT_FOUND'));
        await waitForSafe(
          () => screen.queryByRole('dialog') === null,
          'hidesMore vẫn phải xét trước và đóng hộp khi máy bị che',
        );
        expectSafe(
          !(document.body.textContent ?? '').includes('SN-GOC-X'),
          'Không được còn chữ của máy X sau khi đóng hộp',
        );
        unmount();
      }
    },
  );

  it('T05-39: picking X != base -> PUT A 404 -> GET equipment 403 -> shows base equipment, Save sends exact 1 PUT with base equipment + all 6 edited fields, closes modal, shows saved notice', async () => {
    const putA = createDeferred<EmailReviewItemDto>();
    let putAStarted = false;
    let equipGets = 0;
    let manualPuts = 0;
    let patchBody: Record<string, unknown> | null = null;

    const baseDevice = {
      id: 100,
      serial_no: 'SN-GOC-100',
      terminal_no: '00900100',
      equipment_type: 'I60XL',
      station: { id: 1, name: 'Trạm Gốc 100' },
    };
    const deviceX = makeEquipment({
      id: 101,
      serial_no: 'SN-CHON-101',
      terminal_no: '00900101',
      station: { id: 11, name: 'Trạm Chọn 101' },
    });
    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const detailB = makeQueued({
      id: 502,
      subject: 'Thư B mất quyền tìm máy',
      version: 3,
      manual: makeManual({ equipment: baseDevice }),
    });

    mockEmailReviewsApi({
      items: [itemA],
      handler: (req) => {
        if (req.method === 'PUT' && req.path === '/emails/501/review') {
          putAStarted = true;
          return putA.promise;
        }
        if (req.method === 'GET' && req.path === '/emails/502') {
          return detailB;
        }
        if (req.method === 'GET' && req.path === '/equipment') {
          equipGets += 1;
          if (equipGets === 1) {
            return { total: 1, items: [deviceX] };
          }
          return Promise.reject(apiError(403, 'FORBIDDEN'));
        }
        if (req.method === 'PUT' && req.path === '/emails/502/manual') {
          manualPuts += 1;
          patchBody = req.body;
          return { email: { ...detailB, version: 4 } };
        }
        return NOT_HANDLED;
      },
    });

    const { router } = renderEmailReviews({
      realMailboxRoutes: true,
      session: reviewSession(['email.handle', 'equipment.view']),
    });
    await waitForCards([501]);

    fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(() => putAStarted, 'PUT A phải đã bắt đầu');

    act(() => {
      router().navigate('/hop-thu/502');
    });
    await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Rời màn phải mở hộp hỏi');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ' }));
    await waitForSafe(
      () => screen.queryByTestId('email-actions') !== null,
      'Trang chi tiết B phải mở xong',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Sửa gợi ý' }));
    await waitForSafe(
      () => screen.queryByRole('button', { name: 'Chọn máy SN-CHON-101' }) !== null,
      'Phải hiện máy X để chọn',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Chọn máy SN-CHON-101' }));

    const dlg = screen.getByRole('dialog');
    fireEvent.change(within(dlg).getByLabelText('Mã sự cố'), {
      target: { value: 'INC-S5-6' },
    });
    fireEvent.change(within(dlg).getByLabelText('Giờ lỗi'), {
      target: { value: '2026-12-25T16:20' },
    });
    await pick('Tháp', 'Phải');
    fireEvent.change(within(dlg).getByLabelText('Tên liên hệ'), {
      target: { value: 'Liên Hệ S5' },
    });
    fireEvent.change(within(dlg).getByLabelText('Điện thoại liên hệ'), {
      target: { value: '0900000055' },
    });
    fireEvent.change(within(dlg).getByLabelText('Mô tả lỗi'), {
      target: { value: 'Mô tả S5 sáu trường' },
    });

    // PUT A returns 404 -> triggers needsRepick AND GET /equipment 403 -> search.isAllowed becomes false!
    putA.reject(apiError(404, 'NOT_FOUND'));
    await waitForSafe(
      () =>
        equipGets >= 2 &&
        (
          within(screen.getByRole('dialog')).getByTestId('picked-equipment').textContent ?? ''
        ).includes('SN-GOC-100'),
      'Mất quyền tìm máy phải quay về hiện máy gốc SN-GOC-100',
    );
    await settle();

    const pickerText =
      within(screen.getByRole('dialog')).getByTestId('email-equipment-picker').textContent ?? '';
    expectSafe(
      !pickerText.includes('Phạm vi máy vừa thay đổi'),
      'Mất quyền tìm máy thì không được còn câu báo yêu cầu chọn lại',
    );
    expectSafe(
      !(document.body.textContent ?? '').includes('SN-CHON-101'),
      'Không được còn máy X đã chọn sau khi mất quyền tìm máy',
    );

    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(() => manualPuts === 1, 'Bấm Lưu phải gửi đúng một PUT');
    expect(manualPuts).toBe(1);
    expectSafeEqual(
      patchBody,
      {
        base_version: 3,
        equipment_id: 100,
        reference_no: 'INC-S5-6',
        fault_start_time: '2026-12-25T16:20:00+07:00',
        fault_description: 'Mô tả S5 sáu trường',
        tower: 'RIGHT',
        contact_name: 'Liên Hệ S5',
        contact_phone: '0900000055',
      },
      'PUT phải mang đủ máy gốc và cả 6 trường đã sửa',
    );
    await waitForSafe(
      () => screen.queryByRole('dialog') === null,
      'Hộp phải đóng sau khi lưu thành công',
    );
    expectSafe(
      (document.body.textContent ?? '').includes('Đã lưu bản sửa.'),
      'Phải hiện thông báo đã lưu sau khi đóng hộp',
    );
  });

  it(
    'T05-40a: reprocess A on detail -> switch to EM-03 while pending -> reprocess returns 404 or left-scope (email: null) hides A immediately with 0 source GET / 0 PUT from old handle; fresh GET returning A lets A read source and save',
    SLOW,
    async () => {
      for (const mode of ['404', 'leftScope'] as const) {
        const reprocessA = createDeferred<{ email: EmailDetailDto | null }>();
        const freshList = createDeferred<Page<EmailReviewItemDto>>();
        let reprocessStarted = false;
        let listCalls = 0;
        let sourceAGets = 0;
        let putACalls = 0;

        const detailA = makeQueued({ id: 501, subject: 'Thư A chạy lại', version: 3 });
        const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
        const itemB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 });

        mockEmailReviewsApi({
          items: [itemA, itemB],
          handler: (req) => {
            if (req.method === 'GET' && req.path === '/emails/501') {
              return detailA;
            }
            if (req.method === 'POST' && req.path === '/emails/501/reprocess') {
              reprocessStarted = true;
              return reprocessA.promise;
            }
            if (req.method === 'GET' && req.path === '/emails/501/source') {
              sourceAGets += 1;
              return DEFAULT_SOURCE;
            }
            if (req.method === 'GET' && req.path === '/emails/reviews') {
              listCalls += 1;
              if (listCalls === 1) {
                return { total: 2, items: [itemA, itemB] };
              }
              if (listCalls === 2) {
                return freshList.promise;
              }
              return { total: 1, items: [itemB] };
            }
            if (req.method === 'PUT' && req.path === '/emails/501/review') {
              putACalls += 1;
              return {
                ...itemA,
                review: {
                  version: 1,
                  stale: false,
                  correct: allCorrect(),
                  note: null,
                  reviewed_at: '2026-12-28T10:00:00.000Z',
                  reviewed_by: { id: ME_ID, full_name: 'Người Kiểm' },
                },
              };
            }
            return NOT_HANDLED;
          },
        });

        const { router, queryClient, unmount } = renderEmailReviews({
          initialPath: '/hop-thu/501',
          realMailboxRoutes: true,
        });
        await waitForSafe(
          () => screen.queryByTestId('email-actions') !== null,
          'Trang chi tiết A phải mở xong',
        );

        // Start reprocess on detail A, then navigate to EM-03 while reprocess is still pending.
        fireEvent.click(screen.getByRole('button', { name: 'Chạy lại' }));
        await waitForSafe(() => reprocessStarted, 'Lệnh chạy lại thư A phải đã gửi');

        act(() => {
          router().navigate('/kiem-tra-doc-thu');
        });
        await waitForCards([501, 502]);

        // Open source panel on A and mark all correct so old Save button and source observer exist.
        fireEvent.click(cardScope(501).getByRole('button', { name: 'Xem thư gốc' }));
        await waitForSafe(
          () =>
            within(screen.getByTestId('review-card-501')).queryByTestId('email-source-content') !==
            null,
          'Khung thư gốc A phải mở xong trên EM-03',
        );
        expect(sourceAGets).toBe(1);
        fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
        const oldSaveBtn = cardScope(501).getByRole('button', { name: 'Lưu' });

        const sourceKeyA = mailboxKeys.source(ME_ID, 501);
        const sourceQueryA = queryClient
          .getQueryCache()
          .find({ queryKey: sourceKeyA, exact: true });
        expectSafe(sourceQueryA !== undefined, 'Phải có khóa thư gốc A trong cache');
        const sourceObserverA = sourceQueryA!.observers[0]!;
        const staleSourceOptions = { ...sourceObserverA.options };
        const sourceHashA = sourceQueryA!.queryHash;

        // Replay stale source setOptions and click old Save right when mailbox hide removes sourceKeyA!
        let replayed = false;
        const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
          if (!replayed && event.type === 'removed' && event.query.queryHash === sourceHashA) {
            replayed = true;
            sourceObserverA.setOptions(staleSourceOptions);
            fireEvent.click(oldSaveBtn);
          }
        });

        try {
          if (mode === '404') {
            reprocessA.reject(apiError(404, 'NOT_FOUND'));
          } else {
            reprocessA.resolve({ email: null });
          }
          await waitForCards([502]);
          await settle();
        } finally {
          unsubscribe();
        }

        expectSafe(replayed, 'Phải đã phát lại tay cầm cũ sau khi lệnh chạy lại báo mất thư');
        expect(sourceAGets).toBe(1);
        expect(putACalls).toBe(0);
        expect(listCalls).toBe(2);

        // Fresh list GET still returns A -> A reappears with new openSeq, reads source & saves!
        freshList.resolve({ total: 2, items: [itemA, itemB] });
        await waitForCards([501, 502]);
        await settle();

        fireEvent.click(cardScope(501).getByRole('button', { name: 'Xem thư gốc' }));
        await waitForSafe(
          () =>
            within(screen.getByTestId('review-card-501')).queryByTestId('email-source-content') !==
            null,
          'Thư A hiện lại từ GET mới phải đọc lại được thư gốc',
        );
        expect(sourceAGets).toBe(2);

        fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
        fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
        await waitForSafe(() => putACalls === 1, 'Thư A hiện lại từ GET mới phải lưu được');
        await waitForCards([502]);
        unmount();
      }
    },
  );

  it('T05-40b: when A is marked hidden and returns from fresh GET within the SAME act (never leaving DOM), card remounts via goneGen and still reads source and saves', async () => {
    let sourceAGets = 0;
    let putACalls = 0;

    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });

    mockEmailReviewsApi({
      items: [itemA],
      handler: (req) => {
        if (req.method === 'GET' && req.path === '/emails/501/source') {
          sourceAGets += 1;
          return DEFAULT_SOURCE;
        }
        if (req.method === 'PUT' && req.path === '/emails/501/review') {
          putACalls += 1;
          return {
            ...itemA,
            review: {
              version: 1,
              stale: false,
              correct: allCorrect(),
              note: null,
              reviewed_at: '2026-12-28T10:00:00.000Z',
              reviewed_by: { id: ME_ID, full_name: 'Người Kiểm' },
            },
          };
        }
        return NOT_HANDLED;
      },
    });

    const { queryClient } = renderEmailReviews();
    await waitForCards([501]);

    const listQuery = queryClient
      .getQueryCache()
      .findAll({ queryKey: ['emailReviews', 'list'] })[0]!;
    expectSafe(listQuery !== undefined, 'Phải có khóa danh sách kiểm tay trong cache');

    // Mark A hidden AND deliver fresh list response [A] inside the SAME synchronous act so A never leaves DOM!
    act(() => {
      markMailHidden(ME_ID, 0, 501, apiError(404, 'NOT_FOUND'));
      listQuery.setData({ total: 1, items: [itemA] });
    });
    await settle();

    expectSafe(cardIds().join() === '501', 'Thẻ A phải đang hiện trên màn');

    fireEvent.click(cardScope(501).getByRole('button', { name: 'Xem thư gốc' }));
    await waitForSafe(
      () =>
        within(screen.getByTestId('review-card-501')).queryByTestId('email-source-content') !==
        null,
      'Thẻ A dựng lại trong cùng act phải đọc được thư gốc',
    );
    expect(sourceAGets).toBe(1);

    fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(() => putACalls === 1, 'Thẻ A dựng lại trong cùng act phải lưu được');
  });

  it(
    'T05-41a: F2 unconfirmed flow — B has X -> PUT A 404 -> GET B hangs (X hidden in picked & search results, 6 fields editable, Save locked, 0 PUTs) -> GET B 500 (shows latestFailed + reload) -> reload returns X (unlocks, X back, saves full body)',
    SLOW,
    async () => {
      const putA = createDeferred<EmailReviewItemDto>();
      const secondGetB = createDeferred<EmailDetailDto>();
      let putAStarted = false;
      let detailBGets = 0;
      let manualPuts = 0;
      let patchBody: Record<string, unknown> | null = null;

      const deviceX = makeEquipment({
        id: 101,
        serial_no: 'SN-GOC-X',
        terminal_no: '00908101',
        station: { id: 11, name: 'Trạm Gốc X' },
      });
      const deviceZ = makeEquipment({
        id: 103,
        serial_no: 'SN-CHON-Z',
        terminal_no: '00908103',
        station: { id: 13, name: 'Trạm Chọn Z' },
      });
      const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
      const detailB = makeQueued({
        id: 502,
        subject: 'Thư B chờ xác nhận X',
        version: 3,
        manual: makeManual({ equipment: deviceX }),
      });

      mockEmailReviewsApi({
        items: [itemA],
        handler: (req) => {
          if (req.method === 'PUT' && req.path === '/emails/501/review') {
            putAStarted = true;
            return putA.promise;
          }
          if (req.method === 'GET' && req.path === '/emails/502') {
            detailBGets += 1;
            if (detailBGets === 1) return detailB;
            if (detailBGets === 2) return secondGetB.promise;
            return detailB;
          }
          if (req.method === 'GET' && req.path === '/equipment') {
            return { total: 2, items: [deviceX, deviceZ] };
          }
          if (req.method === 'PUT' && req.path === '/emails/502/manual') {
            manualPuts += 1;
            patchBody = req.body;
            return { email: { ...detailB, version: 4 } };
          }
          return NOT_HANDLED;
        },
      });

      const { router } = renderEmailReviews({
        realMailboxRoutes: true,
        session: reviewSession(['email.handle', 'equipment.view']),
      });
      await waitForCards([501]);

      fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
      await waitForSafe(() => putAStarted, 'PUT A phải đã bắt đầu');

      act(() => {
        router().navigate('/hop-thu/502');
      });
      await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Rời màn phải mở hộp hỏi');
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ' }));
      await waitForSafe(
        () => screen.queryByTestId('email-actions') !== null,
        'Trang chi tiết B phải mở xong',
      );

      fireEvent.click(screen.getByRole('button', { name: 'Sửa gợi ý' }));
      await waitForSafe(
        () => screen.queryByTestId('picker-row-101') !== null,
        'Hộp sửa phải đã tải kết quả tìm máy có X và Z',
      );

      const dlg = screen.getByRole('dialog');
      fireEvent.change(within(dlg).getByLabelText('Mã sự cố'), {
        target: { value: 'INC-F2-1' },
      });
      fireEvent.change(within(dlg).getByLabelText('Giờ lỗi'), {
        target: { value: '2026-12-25T14:30' },
      });
      await pick('Tháp', 'Phải');
      fireEvent.change(within(dlg).getByLabelText('Tên liên hệ'), {
        target: { value: 'Liên Hệ F2' },
      });
      fireEvent.change(within(dlg).getByLabelText('Điện thoại liên hệ'), {
        target: { value: '0900000088' },
      });
      fireEvent.change(within(dlg).getByLabelText('Mô tả lỗi'), {
        target: { value: 'Mô tả F2 sáu trường' },
      });

      // Stage 1: PUT A 404 while GET B hangs -> unconfirmed!
      putA.reject(apiError(404, 'NOT_FOUND'));
      await waitForSafe(
        () =>
          detailBGets === 2 &&
          within(screen.getByRole('dialog'))
            .getByRole('button', { name: 'Lưu' })
            .hasAttribute('disabled'),
        'Khi GET B treo sau 404 thì nút Lưu phải bị khóa',
      );
      await settle();

      const assertNoXInDialog = () => {
        const dialogText = screen.getByRole('dialog').textContent ?? '';
        expectSafe(!dialogText.includes('SN-GOC-X'), 'Không được còn số máy X trong hộp');
        expectSafe(!dialogText.includes('00908101'), 'Không được còn mã đầu cuối X trong hộp');
        expectSafe(!dialogText.includes('Trạm Gốc X'), 'Không được còn tên trạm X trong hộp');
        expectSafe(
          within(screen.getByRole('dialog')).queryByTestId('picker-row-101') === null,
          'Không được hiện dòng X trong kết quả tìm máy',
        );
        expectSafe(
          within(screen.getByRole('dialog')).queryByTestId('picker-row-103') !== null,
          'Máy Z khác máy gốc vẫn phải hiện trong kết quả tìm',
        );
      };

      assertNoXInDialog();
      expectSafe(
        !(screen.getByRole('dialog').textContent ?? '').includes('Chưa tải được bản mới.'),
        'Đang tải thì chỉ khóa Lưu, chưa hiện cảnh báo lỗi tải bản mới',
      );
      // All 6 fields stay intact and editable while unconfirmed!
      const refInput = within(screen.getByRole('dialog')).getByLabelText<HTMLInputElement>(
        'Mã sự cố',
      );
      expectSafe(!refInput.disabled, 'Sáu trường vẫn phải gõ được khi unconfirmed');
      fireEvent.change(refInput, { target: { value: 'INC-F2-EDITED' } });
      expectSafe(refInput.value === 'INC-F2-EDITED', 'Phải giữ giá trị vừa gõ khi unconfirmed');
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Lưu' }));
      await settle();
      expect(manualPuts).toBe(0);

      // Stage 2: GET B fails 500 -> stays unconfirmed, shows latestFailed + reload button!
      secondGetB.reject(apiError(500, 'INTERNAL_ERROR'));
      await waitForSafe(
        () =>
          (screen.getByRole('dialog').textContent ?? '').includes('Chưa tải được bản mới.') &&
          within(screen.getByRole('dialog')).queryByRole('button', { name: 'Tải lại' }) !== null,
        'GET B lỗi 500 phải hiện cảnh báo Chưa tải được bản mới và nút Tải lại',
      );
      assertNoXInDialog();
      expectSafe(
        within(screen.getByRole('dialog'))
          .getByRole('button', { name: 'Lưu' })
          .hasAttribute('disabled'),
        'Khi GET B lỗi 500 thì nút Lưu vẫn phải bị khóa',
      );
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Lưu' }));
      await settle();
      expect(manualPuts).toBe(0);

      // Stage 3: Click Reload -> GET B returns X -> unlocks, X reappears, draft intact, saves full PUT body!
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Tải lại' }));
      await waitForSafe(
        () =>
          detailBGets === 3 &&
          !within(screen.getByRole('dialog'))
            .getByRole('button', { name: 'Lưu' })
            .hasAttribute('disabled') &&
          (
            within(screen.getByRole('dialog')).getByTestId('picked-equipment').textContent ?? ''
          ).includes('SN-GOC-X'),
        'GET B trả lại X phải mở khóa Lưu và hiện lại máy X',
      );
      expectSafe(
        !(screen.getByRole('dialog').textContent ?? '').includes('Chưa tải được bản mới.'),
        'Sau khi xác nhận X phải ẩn cảnh báo lỗi tải',
      );

      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Lưu' }));
      await waitForSafe(() => manualPuts === 1, 'Sau khi xác nhận lại X phải lưu được');
      expectSafeEqual(
        patchBody,
        {
          base_version: 3,
          equipment_id: 101,
          reference_no: 'INC-F2-EDITED',
          fault_start_time: '2026-12-25T14:30:00+07:00',
          fault_description: 'Mô tả F2 sáu trường',
          tower: 'RIGHT',
          contact_name: 'Liên Hệ F2',
          contact_phone: '0900000088',
        },
        'Thân PUT sau khi xác nhận lại X phải đủ máy gốc và 6 trường đã sửa',
      );
      await waitForSafe(
        () => screen.queryByRole('dialog') === null,
        'Hộp phải đóng sau khi lưu thành công',
      );
    },
  );

  it(
    'T05-41b: F2 picked Z then equipment 403 while GET B hangs -> hides base X (displayedBaseEquipment) and blocks Save; GET B returning Y enters changed without showing X and Load latest saves Y',
    SLOW,
    async () => {
      const putA = createDeferred<EmailReviewItemDto>();
      const secondGetB = createDeferred<EmailDetailDto>();
      let putAStarted = false;
      let detailBGets = 0;
      let equipGets = 0;
      let manualPuts = 0;
      let patchBody: Record<string, unknown> | null = null;

      const deviceX = makeEquipment({
        id: 101,
        serial_no: 'SN-GOC-X',
        terminal_no: '00908101',
        station: { id: 11, name: 'Trạm Gốc X' },
      });
      const deviceY = makeEquipment({
        id: 102,
        serial_no: 'SN-MOI-Y',
        terminal_no: '00908102',
        station: { id: 12, name: 'Trạm Mới Y' },
      });
      const deviceZ = makeEquipment({
        id: 103,
        serial_no: 'SN-CHON-Z',
        terminal_no: '00908103',
        station: { id: 13, name: 'Trạm Chọn Z' },
      });
      const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
      const detailBv3 = makeQueued({
        id: 502,
        subject: 'Thư B chọn Z rồi mất quyền tìm máy',
        version: 3,
        manual: makeManual({ equipment: deviceX }),
      });
      const detailBv4 = makeQueued({
        id: 502,
        subject: 'Thư B chọn Z rồi mất quyền tìm máy',
        version: 4,
        manual: makeManual({ equipment: deviceY }),
      });

      mockEmailReviewsApi({
        items: [itemA],
        handler: (req) => {
          if (req.method === 'PUT' && req.path === '/emails/501/review') {
            putAStarted = true;
            return putA.promise;
          }
          if (req.method === 'GET' && req.path === '/emails/502') {
            detailBGets += 1;
            return detailBGets === 1 ? detailBv3 : secondGetB.promise;
          }
          if (req.method === 'GET' && req.path === '/equipment') {
            equipGets += 1;
            if (equipGets === 1) {
              return { total: 2, items: [deviceX, deviceZ] };
            }
            return Promise.reject(apiError(403, 'FORBIDDEN'));
          }
          if (req.method === 'PUT' && req.path === '/emails/502/manual') {
            manualPuts += 1;
            patchBody = req.body;
            return { email: { ...detailBv4, version: 5 } };
          }
          return NOT_HANDLED;
        },
      });

      const { router } = renderEmailReviews({
        realMailboxRoutes: true,
        session: reviewSession(['email.handle', 'equipment.view']),
      });
      await waitForCards([501]);

      fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
      await waitForSafe(() => putAStarted, 'PUT A phải đã bắt đầu');

      act(() => {
        router().navigate('/hop-thu/502');
      });
      await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Rời màn phải mở hộp hỏi');
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ' }));
      await waitForSafe(
        () => screen.queryByTestId('email-actions') !== null,
        'Trang chi tiết B phải mở xong',
      );

      fireEvent.click(screen.getByRole('button', { name: 'Sửa gợi ý' }));
      await waitForSafe(
        () => screen.queryByRole('button', { name: 'Chọn máy SN-CHON-Z' }) !== null,
        'Phải hiện máy Z để chọn',
      );
      fireEvent.click(screen.getByRole('button', { name: 'Chọn máy SN-CHON-Z' }));

      const dlg = screen.getByRole('dialog');
      fireEvent.change(within(dlg).getByLabelText('Mã sự cố'), {
        target: { value: 'INC-Z-403' },
      });

      // PUT A 404 -> GET /equipment returns 403 while GET B hangs!
      putA.reject(apiError(404, 'NOT_FOUND'));
      await waitForSafe(
        () => equipGets >= 2 && detailBGets === 2,
        'PUT A 404 phải kích hoạt GET /equipment (403) và GET B',
      );
      await settle();

      const dialogTextBeforeY = screen.getByRole('dialog').textContent ?? '';
      expectSafe(
        !dialogTextBeforeY.includes('SN-GOC-X') &&
          !dialogTextBeforeY.includes('00908101') &&
          !dialogTextBeforeY.includes('Trạm Gốc X'),
        'Khi mất quyền tìm máy và chưa xác nhận GET B thì không được hiện X (displayedBaseEquipment)',
      );
      expectSafe(
        within(screen.getByRole('dialog'))
          .getByRole('button', { name: 'Lưu' })
          .hasAttribute('disabled'),
        'Nút Lưu phải bị khóa khi chưa xác nhận máy gốc',
      );
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Lưu' }));
      await settle();
      expect(manualPuts).toBe(0);

      // GET B returns Y -> goes to changed conflict path, still hides X, keeps 6 fields!
      secondGetB.resolve(detailBv4);
      await waitForSafe(
        () =>
          within(screen.getByRole('dialog')).queryByRole('button', { name: 'Tải bản mới' }) !==
          null,
        'GET B trả Y phải hiện cảnh báo xung đột với nút Tải bản mới',
      );
      const dialogTextAfterY = screen.getByRole('dialog').textContent ?? '';
      expectSafe(
        !dialogTextAfterY.includes('SN-GOC-X') &&
          !dialogTextAfterY.includes('00908101') &&
          !dialogTextAfterY.includes('Trạm Gốc X'),
        'Khi đổi sang Y và mất quyền tìm máy vẫn không được hiện X',
      );
      expectSafe(
        within(screen.getByRole('dialog')).getByLabelText<HTMLInputElement>('Mã sự cố').value ===
          'INC-Z-403',
        'Nháp 6 trường vẫn còn nguyên',
      );
      expect(manualPuts).toBe(0);

      fireEvent.click(
        within(screen.getByRole('dialog')).getByRole('button', { name: 'Tải bản mới' }),
      );
      await waitForSafe(
        () =>
          (
            within(screen.getByRole('dialog')).getByTestId('picked-equipment').textContent ?? ''
          ).includes('SN-MOI-Y'),
        'Tải bản mới phải hiện máy Y',
      );
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Lưu' }));
      await waitForSafe(() => manualPuts === 1, 'Sau Tải bản mới phải lưu được máy Y');
      expectSafeEqual(
        patchBody,
        {
          base_version: 4,
          equipment_id: 102,
          reference_no: null,
          fault_start_time: null,
          fault_description: null,
          tower: null,
          contact_name: null,
          contact_phone: null,
        },
        'PUT sau Tải bản mới phải gửi base_version 4 và equipment_id 102',
      );
    },
  );

  it('T05-41c: F2 changed filters X out of 200 equipment search results, run(EDIT) blocks synchronously before rerender, and ConflictAlert suppresses duplicate unconfirmed alert', async () => {
    const deviceX = makeEquipment({
      id: 101,
      serial_no: 'SN-GOC-X',
      terminal_no: '00908101',
      station: { id: 11, name: 'Trạm Gốc X' },
    });
    const deviceY = makeEquipment({
      id: 102,
      serial_no: 'SN-MOI-Y',
      terminal_no: '00908102',
      station: { id: 12, name: 'Trạm Mới Y' },
    });
    const deviceZ = makeEquipment({
      id: 103,
      serial_no: 'SN-CHON-Z',
      terminal_no: '00908103',
      station: { id: 13, name: 'Trạm Chọn Z' },
    });

    // Part 1: Synchronous Save click in same tick right after markEquipmentRevoked -> run('EDIT') blocks with 0 PUTs!
    {
      let manualPuts = 0;
      const detailB = makeQueued({
        id: 502,
        subject: 'Thư B chặn đồng bộ trong run',
        version: 3,
        manual: makeManual({ equipment: deviceX }),
      });

      mockEmailReviewsApi({
        items: [],
        handler: (req) => {
          if (req.method === 'GET' && req.path === '/emails/502') {
            return detailB;
          }
          if (req.method === 'GET' && req.path === '/equipment') {
            return { total: 2, items: [deviceX, deviceZ] };
          }
          if (req.method === 'PUT' && req.path === '/emails/502/manual') {
            manualPuts += 1;
            return { email: { ...detailB, version: 4 } };
          }
          return NOT_HANDLED;
        },
      });

      const { unmount } = renderEmailReviews({
        initialPath: '/hop-thu/502',
        realMailboxRoutes: true,
        session: reviewSession(['email.handle', 'equipment.view']),
      });
      await waitForSafe(
        () => screen.queryByTestId('email-actions') !== null,
        'Trang chi tiết B phải mở xong',
      );
      fireEvent.click(screen.getByRole('button', { name: 'Sửa gợi ý' }));
      await waitForSafe(
        () => screen.queryByTestId('picker-row-101') !== null,
        'Hộp sửa phải mở xong',
      );

      // Same synchronous act: markEquipmentRevoked fires BEFORE rerender, then Save is clicked immediately!
      act(() => {
        markEquipmentRevoked(ME_ID);
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Lưu' }));
      });
      await settle();

      expect(manualPuts).toBe(0);
      unmount();
    }

    // Part 2: GET B returns Y while GET /equipment STILL returns 200 [X, Z] -> X filtered from search results, Z stays!
    // Also verify when 409 ConflictAlert is active and latest fails while unconfirmed, no duplicate alert is shown.
    {
      let detailBGets = 0;
      const detailBv3 = makeQueued({
        id: 502,
        subject: 'Thư B lọc X trong tìm máy',
        version: 3,
        manual: makeManual({ equipment: deviceX }),
      });
      const detailBv4 = makeQueued({
        id: 502,
        subject: 'Thư B lọc X trong tìm máy',
        version: 4,
        manual: makeManual({ equipment: deviceY }),
      });

      mockEmailReviewsApi({
        items: [],
        handler: (req) => {
          if (req.method === 'GET' && req.path === '/emails/502') {
            detailBGets += 1;
            if (detailBGets === 1) return detailBv3;
            if (detailBGets === 2) return detailBv4;
            return Promise.reject(apiError(500, 'INTERNAL_ERROR'));
          }
          if (req.method === 'GET' && req.path === '/equipment') {
            return { total: 2, items: [deviceX, deviceZ] };
          }
          return NOT_HANDLED;
        },
      });

      const { queryClient, unmount } = renderEmailReviews({
        initialPath: '/hop-thu/502',
        realMailboxRoutes: true,
        session: reviewSession(['email.handle', 'equipment.view']),
      });
      await waitForSafe(
        () => screen.queryByTestId('email-actions') !== null,
        'Trang chi tiết B phải mở xong',
      );
      fireEvent.click(screen.getByRole('button', { name: 'Sửa gợi ý' }));
      await waitForSafe(
        () => screen.queryByTestId('picker-row-101') !== null,
        'Ban đầu kết quả tìm máy có X và Z',
      );

      // Refresh B -> returns Y (v4) -> baseEquipment becomes 'changed' while search results still hold [X, Z]!
      await act(async () => {
        await queryClient.invalidateQueries({
          queryKey: mailboxKeys.detail(ME_ID, 502),
          exact: true,
        });
      });
      await waitForSafe(
        () =>
          within(screen.getByRole('dialog')).queryByRole('button', { name: 'Tải bản mới' }) !==
          null,
        'Đổi sang Y phải hiện cảnh báo xung đột',
      );

      const dlg = screen.getByRole('dialog');
      expectSafe(
        within(dlg).queryByTestId('picker-row-101') === null &&
          !(dlg.textContent ?? '').includes('SN-GOC-X') &&
          !(dlg.textContent ?? '').includes('00908101') &&
          !(dlg.textContent ?? '').includes('Trạm Gốc X'),
        'Khi đổi sang Y thì kết quả tìm máy phải lọc bỏ X',
      );
      expectSafe(
        within(dlg).queryByTestId('picker-row-103') !== null,
        'Máy Z khác máy gốc vẫn phải hiện trong kết quả tìm máy',
      );

      // Trigger revocation + failed GET B while ConflictAlert is already active -> must NOT show a duplicate alert!
      await act(async () => {
        markEquipmentRevoked(ME_ID);
        await queryClient.invalidateQueries({
          queryKey: mailboxKeys.detail(ME_ID, 502),
          exact: true,
        });
      });
      await settle();
      const noticeRegion = within(screen.getByRole('dialog')).getByTestId('form-modal-notice');
      expect(within(noticeRegion).getAllByRole('alert').length).toBe(1);
      unmount();
    }
  });

  it(
    'T05-42: F3 while PUT B saving Y is in flight, GET B returning Y after PUT A 404 hides X without conflict alert; 200 closes with 1 saved notice; 409 shows conflict keeping draft; 500 shows conflict after PUT finishes keeping draft',
    SLOW,
    async () => {
      const deviceX = makeEquipment({
        id: 101,
        serial_no: 'SN-GOC-X',
        terminal_no: '00908101',
        station: { id: 11, name: 'Trạm Gốc X' },
      });
      const deviceY = makeEquipment({
        id: 102,
        serial_no: 'SN-MOI-Y',
        terminal_no: '00908102',
        station: { id: 12, name: 'Trạm Mới Y' },
      });

      for (const finish of ['200', '409', '500'] as const) {
        const putA = createDeferred<EmailReviewItemDto>();
        const putB = createDeferred<{ email: EmailDetailDto | null }>();
        let putAStarted = false;
        let putBStarted = false;
        let detailBGets = 0;

        const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
        const detailBv3 = makeQueued({
          id: 502,
          subject: 'Thư B đang tự lưu Y',
          version: 3,
          manual: makeManual({ equipment: deviceX }),
        });
        const detailBv4 = makeQueued({
          id: 502,
          subject: 'Thư B đang tự lưu Y',
          version: 4,
          manual: makeManual({ equipment: deviceY }),
        });

        mockEmailReviewsApi({
          items: [itemA],
          handler: (req) => {
            if (req.method === 'PUT' && req.path === '/emails/501/review') {
              putAStarted = true;
              return putA.promise;
            }
            if (req.method === 'GET' && req.path === '/emails/502') {
              detailBGets += 1;
              return detailBGets === 1 ? detailBv3 : detailBv4;
            }
            if (req.method === 'GET' && req.path === '/equipment') {
              return { total: 2, items: [deviceX, deviceY] };
            }
            if (req.method === 'PUT' && req.path === '/emails/502/manual') {
              putBStarted = true;
              return putB.promise;
            }
            return NOT_HANDLED;
          },
        });

        const { router, unmount } = renderEmailReviews({
          realMailboxRoutes: true,
          session: reviewSession(['email.handle', 'equipment.view']),
        });
        await waitForCards([501]);

        fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
        fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
        await waitForSafe(() => putAStarted, 'PUT A phải đã bắt đầu');

        act(() => {
          router().navigate('/hop-thu/502');
        });
        await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Rời màn phải mở hộp hỏi');
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ' }));
        await waitForSafe(
          () => screen.queryByTestId('email-actions') !== null,
          'Trang chi tiết B phải mở xong',
        );

        fireEvent.click(screen.getByRole('button', { name: 'Sửa gợi ý' }));
        await waitForSafe(
          () => screen.queryByRole('button', { name: 'Chọn máy SN-MOI-Y' }) !== null,
          'Phải hiện máy Y để chọn',
        );
        fireEvent.click(screen.getByRole('button', { name: 'Chọn máy SN-MOI-Y' }));
        fireEvent.change(within(screen.getByRole('dialog')).getByLabelText('Mã sự cố'), {
          target: { value: 'INC-F3-KEEP' },
        });
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Lưu' }));
        await waitForSafe(() => putBStarted, 'PUT B lưu Y phải đã bắt đầu và đang treo');

        // PUT A returns 404 -> GET B returns Y (v4) BEFORE PUT B finishes!
        putA.reject(apiError(404, 'NOT_FOUND'));
        await waitForSafe(() => detailBGets >= 2, 'GET B phải đã trả về bản Y');
        await settle();

        // While PUT B is still in flight: NO conflict alert, NO Load latest button, X hidden everywhere in dialog!
        const dlgWhilePending = screen.getByRole('dialog');
        const textWhilePending = dlgWhilePending.textContent ?? '';
        expectSafe(
          within(dlgWhilePending).queryByRole('button', { name: 'Tải bản mới' }) === null &&
            !textWhilePending.includes('Dữ liệu này vừa được thay đổi ở nơi khác'),
          'Khi chính mình đang lưu không được hiện cảnh báo xung đột hay nút Tải bản mới',
        );
        expectSafe(
          !textWhilePending.includes('SN-GOC-X') &&
            !textWhilePending.includes('00908101') &&
            !textWhilePending.includes('Trạm Gốc X'),
          'Máy gốc X phải bị che ngay trong khi đang lưu',
        );

        if (finish === '200') {
          putB.resolve({ email: detailBv4 });
          await waitForSafe(
            () => screen.queryByRole('dialog') === null,
            '[200] PUT thành công phải đóng hộp',
          );
          await settle();
          const savedMatches = (document.body.textContent ?? '').match(/Đã lưu bản sửa\./g) ?? [];
          expect(savedMatches.length).toBe(1);
        } else if (finish === '409') {
          putB.reject(apiError(409, 'STALE_VERSION'));
          await waitForSafe(
            () =>
              within(screen.getByRole('dialog')).queryByRole('button', { name: 'Tải bản mới' }) !==
              null,
            '[409] PUT trả 409 phải hiện cảnh báo xung đột với nút Tải bản mới',
          );
          expectSafe(
            within(screen.getByRole('dialog')).getByLabelText<HTMLInputElement>('Mã sự cố')
              .value === 'INC-F3-KEEP',
            '[409] Nháp phải còn nguyên',
          );
        } else {
          putB.reject(apiError(500, 'INTERNAL_ERROR'));
          await waitForSafe(
            () =>
              within(screen.getByRole('dialog')).queryByRole('button', { name: 'Tải bản mới' }) !==
              null,
            '[500] Sau khi PUT lỗi 500 xong mà máy gốc vẫn khác thì mới bật cảnh báo xung đột',
          );
          expectSafe(
            within(screen.getByRole('dialog')).getByLabelText<HTMLInputElement>('Mã sự cố')
              .value === 'INC-F3-KEEP',
            '[500] Nháp phải còn nguyên',
          );
        }

        unmount();
      }
    },
  );
});
