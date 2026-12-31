import '../../../test/helpers/safe-dom';
import { hashKey } from '@tanstack/react-query';
import { act, fireEvent, screen, within } from '@testing-library/react';
import type {
  EmailDetailDto,
  EmailReviewItemDto,
  EmailReviewSummaryDto,
  EmailSourceDto,
  Page,
} from '@vpm/shared';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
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
  moveReviewItem,
  NOT_HANDLED,
  pickFieldAnswer,
  refetchInBackground,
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
  type CustomerHandler,
  type ExpectedRequest,
} from '../../../test/helpers/email-reviews';
import { makeEquipment } from '../../../test/helpers/equipment';
import { makeManual, makeQueued, pick } from '../../../test/helpers/mailbox';
import { createLabeler, expectRequestSet, holdLateGets } from '../../../test/helpers/revocation';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import { expectSafeEqual } from '../../../test/helpers/safe-expect';
import { makeMe } from '../../../test/helpers/session';
import i18n from '../../i18n';
import enMailbox from '../../i18n/en/mailbox.json';
import viMailbox from '../../i18n/vi/mailbox.json';
import { getNavItems } from '../../layout/nav-items';
import {
  dropReviewedMail,
  subscribeReviewAccess,
  type ReviewListPage,
} from '../../queries/email-reviews';
import { equipmentKeys } from '../../queries/equipment';
import {
  clearMailMarks,
  currentMarkSeq,
  getRevocations,
  markMailHidden,
  markMailsReloaded,
  markMailsRevoked,
  subscribeMailHidden,
} from '../../queries/mail-marks';
import * as mailboxQueries from '../../queries/mailbox';
import { currentQueueEpoch, mailboxKeys } from '../../queries/mailbox';
import { subscribeRefusals } from '../../queries/read-denials';
import { evictReviews } from '../../queries/review-cache';
import { managementRoutes } from '../../routes/management';
import { canEnter } from '../../routes/route-access';
import { clearLeftScope, isLeftScopeAnnounced } from '../mailbox/mail-return';
import { formatUserDateTime } from '../users/user-helpers';

const SLOW = { timeout: 15_000 };
/** Nguyên câu trong tệp dịch, viết cứng: phép kiểm có và phép kiểm vắng phải dùng chung chuỗi này. */
const READING_CHANGED =
  'Kết quả đọc thư vừa thay đổi nên phần đang chọn đã được xóa để kiểm lại theo bản mới.';

function countTextOccurrences(needle: string, container: HTMLElement = document.body): number {
  const text = container.textContent ?? '';
  return needle.length === 0 ? 0 : text.split(needle).length - 1;
}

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

/** `textContent` never holds what the user typed, so input values are listed too. */
const screenTexts = () => [
  document.body.textContent ?? '',
  ...Array.from(
    document.querySelectorAll('input, textarea'),
    (el) => (el as HTMLInputElement | HTMLTextAreaElement).value,
  ),
];

function expectNoSensitiveTextOnScreen() {
  const texts = screenTexts();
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
  'card.withheldTitle',
  'card.withheldNotice',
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

    expect(countTextOccurrences('Còn trường chưa chọn Đúng hoặc Sai')).toBe(1);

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
      () => countTextOccurrences(READING_CHANGED) === 1,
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
      queryClient.setQueryData(oldListKey, { total: 1, items: [items[0]!], startedSeq: 0 });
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
      () => countTextOccurrences(READING_CHANGED) === 1,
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
    expectSafe(
      screenTexts().some((text) => text.includes('INC-NHAP-B-TREO')),
      'Đối ứng: chữ nháp phải đang có trong hộp sửa B',
    );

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
      screenTexts().every((text) => !text.includes('INC-NHAP-B-TREO')),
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

  it('T05-32j: modal opened AFTER revocation signal is not closed (403 or 404) and saves with full body', async () => {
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

    // Part 2: after 404 (markMailsReloaded), opening modal AFTER signal stays open and saves exact 1 PUT with full body.
    {
      const putA = createDeferred<EmailReviewItemDto>();
      let putAStarted = false;
      let manualPuts = 0;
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
            manualPuts += 1;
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
      await waitForSafe(
        () => screen.queryByTestId('email-actions') !== null,
        'Trang B đọc lại 200 phải sẵn sàng',
      );

      fireEvent.click(screen.getByRole('button', { name: 'Sửa gợi ý' }));
      await waitForSafe(
        () => screen.queryByRole('button', { name: 'Chọn máy SN-SAU-404' }) !== null,
        'Hộp mở sau 404 phải tìm được máy',
      );
      fireEvent.click(screen.getByRole('button', { name: 'Chọn máy SN-SAU-404' }));
      await settle();

      expectSafe(
        screen.queryByRole('dialog') !== null,
        'Hộp mở sau tín hiệu 404 không được bị đóng',
      );
      const pickerText =
        within(screen.getByRole('dialog')).getByTestId('email-equipment-picker').textContent ?? '';
      expectSafe(pickerText.includes('SN-SAU-404'), 'Máy chọn sau tín hiệu 404 phải giữ nguyên');

      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Lưu' }));
      await waitForSafe(() => patchBody !== null, 'Phải lưu được máy chọn sau 404');
      expect(manualPuts).toBe(1);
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
    let listCalls = 0;
    const heldAutoGet = createDeferred<Page<EmailReviewItemDto>>();

    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });

    mockEmailReviewsApi({
      items: [itemA],
      handler: (req) => {
        if (req.method === 'GET' && req.path === '/emails/reviews') {
          listCalls += 1;
          // GET #2 is the automatic reload after the hide mark: it must not rebuild the card.
          return listCalls === 2 ? heldAutoGet.promise : NOT_HANDLED;
        }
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

    const currentListQuery = () =>
      queryClient.getQueryCache().findAll({ queryKey: ['emailReviews', 'list'] })[0];
    const queryBeforeMark = currentListQuery();
    expectSafe(queryBeforeMark !== undefined, 'Phải có khóa danh sách kiểm tay trong cache');

    // Mark A hidden AND deliver fresh list response [A] inside the SAME synchronous act so A never leaves DOM!
    // The mark replaces the Query, so the response must go to the CURRENT one; the orphan is ignored.
    let queryAfterMark: ReturnType<typeof currentListQuery>;
    act(() => {
      dropReviewedMail(queryClient, ME_ID, 501, 0, apiError(404, 'NOT_FOUND'));
      queryAfterMark = currentListQuery();
      queryAfterMark?.setData({ total: 1, items: [itemA], startedSeq: currentMarkSeq() });
    });
    expectSafe(
      queryAfterMark !== undefined && queryAfterMark !== queryBeforeMark,
      'Dấu ẩn phải thay Query danh sách, và dữ liệu mới phải ghi vào Query hiện hành',
    );
    await settle();

    expectSafe(cardIds().join() === '501', 'Thẻ A phải đang hiện trên màn');
    expect(listCalls).toBe(2);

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

  it.each([
    [
      'vi',
      'Đánh dấu đúng hết',
      'Lưu',
      'Bỏ',
      'Sửa gợi ý',
      'Đang chọn máy SN-GOC-X',
      'Mã sự cố',
      'Giờ lỗi',
      'Tháp',
      'Phải',
      'Tên liên hệ',
      'Điện thoại liên hệ',
      'Mô tả lỗi',
      'Phạm vi xem thư vừa thay đổi nên hộp đã đóng và dữ liệu được tải lại. Mở lại hộp để nhập.',
    ],
    [
      'en',
      'Mark all correct',
      'Save',
      'Discard',
      'Correct suggestion',
      'Device SN-GOC-X is chosen',
      'Incident no.',
      'Fault time',
      'Tower',
      'Right',
      'Contact name',
      'Contact phone',
      'Fault description',
      'Your email scope just changed, so the dialog was closed and the data reloaded. Open it again to continue.',
    ],
  ] as const)(
    'T05-43a (%s): edit modal B open with all 6 fields and searched device X -> PUT A 404 with GET B held closes modal, shows scopeChanged notice, wipes X/station X everywhere, 0 PUTs',
    async (
      locale,
      markAllLabel,
      saveLabel,
      discardLabel,
      editLabel,
      pickXLabel,
      refLabel,
      timeLabel,
      towerLabel,
      rightLabel,
      contactNameLabel,
      contactPhoneLabel,
      descLabel,
      expectedScopeChanged,
    ) => {
      await i18n.changeLanguage(locale);
      try {
        const putA = createDeferred<EmailReviewItemDto>();
        const secondGetB = createDeferred<EmailDetailDto>();
        let putAStarted = false;
        let detailBGets = 0;
        let manualPuts = 0;

        const deviceX = makeEquipment({
          id: 101,
          serial_no: 'SN-GOC-X',
          terminal_no: '00908881',
          station: { id: 11, name: 'Trạm Gốc X' },
        });
        const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
        const detailB = makeQueued({
          id: 502,
          subject: 'Thư B đang sửa khi 404',
          version: 3,
          equipment: {
            id: 101,
            serial_no: 'SN-GOC-X',
            terminal_no: '00908881',
            equipment_type: 'I60XL',
            station: { id: 11, name: 'Trạm Gốc X' },
          },
          manual: makeManual({
            equipment: {
              id: 101,
              serial_no: 'SN-GOC-X',
              terminal_no: '00908881',
              equipment_type: 'I60XL',
              station: { id: 11, name: 'Trạm Gốc X' },
            },
          }),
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
              return detailBGets === 1 ? detailB : secondGetB.promise;
            }
            if (req.method === 'GET' && req.path === '/equipment') {
              return { total: 1, items: [deviceX] };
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

        fireEvent.click(cardScope(501).getByRole('button', { name: markAllLabel }));
        fireEvent.click(cardScope(501).getByRole('button', { name: saveLabel }));
        await waitForSafe(() => putAStarted, 'PUT A phải đã bắt đầu');

        act(() => {
          router().navigate('/hop-thu/502');
        });
        await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Rời màn phải mở hộp hỏi');
        fireEvent.click(
          within(screen.getByRole('dialog')).getByRole('button', { name: discardLabel }),
        );
        await waitForSafe(
          () => screen.queryByTestId('email-actions') !== null,
          'Trang chi tiết B phải mở xong',
        );

        fireEvent.click(screen.getByRole('button', { name: editLabel }));
        await waitForSafe(
          () => screen.queryByRole('button', { name: pickXLabel }) !== null,
          'Hộp sửa B phải đã tìm xong máy X',
        );

        const dlg = screen.getByRole('dialog');
        fireEvent.change(within(dlg).getByLabelText(refLabel), {
          target: { value: 'INC-NHAP-6' },
        });
        fireEvent.change(within(dlg).getByLabelText(timeLabel), {
          target: { value: '2026-12-25T14:30' },
        });
        await pick(towerLabel, rightLabel);
        fireEvent.change(within(dlg).getByLabelText(contactNameLabel), {
          target: { value: 'Liên Hệ Nháp 6' },
        });
        fireEvent.change(within(dlg).getByLabelText(contactPhoneLabel), {
          target: { value: '0900000066' },
        });
        fireEvent.change(within(dlg).getByLabelText(descLabel), {
          target: { value: 'Mô tả nháp sáu trường' },
        });

        // PUT A returns 404 while GET B #2 is held!
        putA.reject(apiError(404, 'NOT_FOUND'));
        await waitForSafe(
          () =>
            screen.queryByRole('dialog') === null &&
            countTextOccurrences(expectedScopeChanged) === 1,
          'PUT A 404 phải đóng hộp B và hiện thông báo scopeChanged đúng một lần theo ngôn ngữ',
        );
        await settle();
        expect(countTextOccurrences(expectedScopeChanged)).toBe(1);

        const bodyText = document.body.textContent ?? '';
        expectSafe(
          !bodyText.includes('SN-GOC-X'),
          'Không được còn S/N máy X ở bất cứ đâu trên màn',
        );
        expectSafe(!bodyText.includes('00908881'), 'Không được còn mã máy X ở bất cứ đâu trên màn');
        expectSafe(
          !bodyText.includes('Trạm Gốc X'),
          'Không được còn tên trạm X ở bất cứ đâu trên màn',
        );
        expect(detailBGets).toBe(2);
        expect(manualPuts).toBe(0);
      } finally {
        await i18n.changeLanguage('vi');
      }
    },
  );

  it.each(['200', '500', '404'] as const)(
    'T05-43b (%s): after PUT A 404 closes modal B, GET B #2 returning 200(Y) / 500 / 404 updates page cleanly without X',
    async (branch) => {
      const putA = createDeferred<EmailReviewItemDto>();
      const secondGetB = createDeferred<EmailDetailDto>();
      let putAStarted = false;
      let detailBGets = 0;
      let manualPuts = 0;
      let patchBody: Record<string, unknown> | null = null;

      const deviceX = {
        id: 101,
        serial_no: 'SN-GOC-X',
        terminal_no: '00908881',
        equipment_type: 'I60XL',
        station: { id: 11, name: 'Trạm Gốc X' },
      };
      const deviceY = {
        id: 102,
        serial_no: 'SN-MOI-Y',
        terminal_no: '00908882',
        equipment_type: 'I60XL',
        station: { id: 12, name: 'Trạm Mới Y' },
      };
      const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
      const detailBX = makeQueued({
        id: 502,
        subject: 'Thư B nhánh tải lại',
        version: 3,
        equipment: deviceX,
        manual: makeManual({ equipment: deviceX }),
      });
      const detailBY = makeQueued({
        id: 502,
        subject: 'Thư B nhánh tải lại',
        version: 4,
        equipment: deviceY,
        manual: makeManual({
          equipment: deviceY,
          reference_no: 'INC-MAY-CHU-Y',
          fault_start_time: '2026-12-26T10:15:00+07:00',
          fault_description: 'Mô tả từ máy chủ Y',
          tower: 'LEFT',
          contact_name: 'Liên Hệ Máy Chủ',
          contact_phone: '0900000077',
        }),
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
            if (detailBGets === 1) {
              return detailBX;
            }
            if (detailBGets === 2) {
              return secondGetB.promise;
            }
            return detailBY;
          }
          if (req.method === 'GET' && req.path === '/equipment') {
            return { total: 0, items: [] };
          }
          if (req.method === 'PUT' && req.path === '/emails/502/manual') {
            manualPuts += 1;
            patchBody = req.body;
            return { email: { ...detailBY, version: 5 } };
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

      // Open modal B and edit all 6 fields so we verify reopened modal shows server values instead of old draft!
      fireEvent.click(screen.getByRole('button', { name: 'Sửa gợi ý' }));
      await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Hộp sửa B phải mở');
      const dlg = screen.getByRole('dialog');
      fireEvent.change(within(dlg).getByLabelText('Mã sự cố'), {
        target: { value: 'INC-NHAP-CU' },
      });
      fireEvent.change(within(dlg).getByLabelText('Giờ lỗi'), {
        target: { value: '2026-12-25T14:30' },
      });
      await pick('Tháp', 'Phải');
      fireEvent.change(within(dlg).getByLabelText('Tên liên hệ'), {
        target: { value: 'Liên Hệ Cũ' },
      });
      fireEvent.change(within(dlg).getByLabelText('Điện thoại liên hệ'), {
        target: { value: '0900000011' },
      });
      fireEvent.change(within(dlg).getByLabelText('Mô tả lỗi'), {
        target: { value: 'Mô tả nháp cũ' },
      });

      // PUT A returns 404 -> closes modal and triggers GET B #2!
      putA.reject(apiError(404, 'NOT_FOUND'));
      await waitForSafe(
        () => screen.queryByRole('dialog') === null && detailBGets === 2,
        'PUT A 404 phải đóng hộp và phát GET B #2',
      );

      if (branch === '200') {
        secondGetB.resolve(detailBY);
        await waitForSafe(
          () => (document.body.textContent ?? '').includes('SN-MOI-Y'),
          'GET B #2 trả 200 phải hiện máy Y',
        );
        const pageText = document.body.textContent ?? '';
        expectSafe(
          !pageText.includes('SN-GOC-X') && !pageText.includes('Trạm Gốc X'),
          'Không được còn X trên trang',
        );
        expectSafe(pageText.includes('Trạm Mới Y'), 'Trang phải hiện trạm của máy Y');

        // Reopen edit modal -> must show Y and server values for all 6 inputs!
        fireEvent.click(screen.getByRole('button', { name: 'Sửa gợi ý' }));
        await waitForSafe(
          () => screen.queryByRole('dialog') !== null,
          'Mở lại hộp sửa B phải được',
        );
        const reopened = screen.getByRole('dialog');
        const pickedText = within(reopened).getByTestId('picked-equipment').textContent ?? '';
        expectSafe(
          pickedText.includes('SN-MOI-Y') && pickedText.includes('Trạm Mới Y'),
          'Mở lại hộp phải hiện máy Y',
        );
        expectSafe(
          within(reopened).getByLabelText<HTMLInputElement>('Mã sự cố').value === 'INC-MAY-CHU-Y',
          'Ô Mã sự cố phải là giá trị máy chủ',
        );
        expectSafe(
          within(reopened).getByLabelText<HTMLInputElement>('Giờ lỗi').value === '2026-12-26T10:15',
          'Ô Giờ lỗi phải là giá trị máy chủ',
        );
        expectSafe(
          within(reopened).getByLabelText<HTMLInputElement>('Tháp', { selector: 'input' }).value ===
            'Trái',
          'Ô Tháp phải là giá trị máy chủ',
        );
        expectSafe(
          within(reopened).getByLabelText<HTMLInputElement>('Tên liên hệ').value ===
            'Liên Hệ Máy Chủ',
          'Ô Tên liên hệ phải là giá trị máy chủ',
        );
        expectSafe(
          within(reopened).getByLabelText<HTMLInputElement>('Điện thoại liên hệ').value ===
            '0900000077',
          'Ô Điện thoại liên hệ phải là giá trị máy chủ',
        );
        expectSafe(
          within(reopened).getByLabelText<HTMLTextAreaElement>('Mô tả lỗi').value ===
            'Mô tả từ máy chủ Y',
          'Ô Mô tả lỗi phải là giá trị máy chủ',
        );

        // Save sends exact full PUT body with base_version 4, equipment_id 102, and all 6 server values!
        fireEvent.click(within(reopened).getByRole('button', { name: 'Lưu' }));
        await waitForSafe(() => patchBody !== null, 'Lưu từ hộp mở lại phải gửi PUT');
        expect(manualPuts).toBe(1);
        expectSafeEqual(
          patchBody,
          {
            base_version: 4,
            equipment_id: 102,
            reference_no: 'INC-MAY-CHU-Y',
            fault_start_time: '2026-12-26T10:15:00+07:00',
            fault_description: 'Mô tả từ máy chủ Y',
            tower: 'LEFT',
            contact_name: 'Liên Hệ Máy Chủ',
            contact_phone: '0900000077',
          },
          'Thân PUT lưu lại phải khớp đủ toàn bộ giá trị máy chủ và máy Y',
        );
        await waitForSafe(() => screen.queryByRole('dialog') === null, 'Hộp phải đóng sau khi lưu');
        expect(countTextOccurrences('Đã lưu bản sửa.')).toBe(1);
      } else if (branch === '500') {
        secondGetB.reject(apiError(500, 'INTERNAL_ERROR'));
        await waitForSafe(
          () => countTextOccurrences('Máy chủ gặp sự cố. Vui lòng thử lại sau.') === 1,
          'GET B #2 trả 500 phải hiện thông báo lỗi máy chủ đúng một lần',
        );
        expect(countTextOccurrences('Máy chủ gặp sự cố. Vui lòng thử lại sau.')).toBe(1);
        const bodyText = document.body.textContent ?? '';
        expectSafe(
          !bodyText.includes('SN-GOC-X') && !bodyText.includes('Trạm Gốc X'),
          'Nhánh 500 không được hiện lại máy hay trạm X',
        );
        expectSafe(screen.queryByRole('dialog') === null, 'Nhánh 500 không được mở lại hộp');
      } else {
        secondGetB.reject(apiError(404, 'NOT_FOUND'));
        await waitForSafe(
          () => countTextOccurrences('Không tìm thấy dữ liệu yêu cầu.') === 1,
          'GET B #2 trả 404 phải ẩn thư và báo lỗi 404 đúng một lần',
        );
        expect(countTextOccurrences('Không tìm thấy dữ liệu yêu cầu.')).toBe(1);
        const bodyText = document.body.textContent ?? '';
        expectSafe(screen.queryByTestId('email-header') === null, 'Nhánh 404 phải ẩn chi tiết B');
        expectSafe(
          !bodyText.includes('SN-GOC-X') && !bodyText.includes('Trạm Gốc X'),
          'Nhánh 404 không được còn máy hay trạm X',
        );
        expectSafe(screen.queryByRole('dialog') === null, 'Nhánh 404 không được mở lại hộp');
      }
    },
  );

  it('T05-43c: first GET B hanging when PUT A 404 fires drops late GET #1 (X) and lets fresh GET #2 (Y) decide; normal hidesMore still closes modal with dataHidden', async () => {
    // Part 1: first GET B hanging -> PUT A 404 -> release old GET #1 (X) -> X never appears -> release GET #2 (Y) -> Y appears!
    {
      const putA = createDeferred<EmailReviewItemDto>();
      const firstGetB = createDeferred<EmailDetailDto>();
      const secondGetB = createDeferred<EmailDetailDto>();
      let putAStarted = false;
      let detailBGets = 0;

      const deviceX = {
        id: 101,
        serial_no: 'SN-CU-X',
        terminal_no: '00908801',
        equipment_type: 'I60XL',
        station: { id: 11, name: 'Trạm Cũ X' },
      };
      const deviceY = {
        id: 102,
        serial_no: 'SN-MOI-Y',
        terminal_no: '00908802',
        equipment_type: 'I60XL',
        station: { id: 12, name: 'Trạm Mới Y' },
      };
      const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
      const detailBX = makeQueued({
        id: 502,
        subject: 'Thư B bản cũ X',
        version: 3,
        equipment: deviceX,
      });
      const detailBY = makeQueued({
        id: 502,
        subject: 'Thư B bản mới Y',
        version: 4,
        equipment: deviceY,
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
            if (detailBGets === 1) return firstGetB.promise;
            return detailBGets === 2 ? secondGetB.promise : detailBX;
          }
          return NOT_HANDLED;
        },
      });

      const { queryClient, router, unmount } = renderEmailReviews({ realMailboxRoutes: true });
      await waitForCards([501]);

      fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
      await waitForSafe(() => putAStarted, 'PUT A phải đã bắt đầu');

      act(() => {
        router().navigate('/hop-thu/502');
      });
      await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Rời màn phải mở hộp hỏi');
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ' }));
      await waitForSafe(() => detailBGets === 1, 'GET B đầu tiên phải đã bắt đầu và đang treo');

      // PUT A returns 404 while GET B #1 is still hanging -> reset() cancels GET #1 and starts GET #2!
      putA.reject(apiError(404, 'NOT_FOUND'));
      await waitForSafe(() => detailBGets === 2, 'PUT A 404 phải hủy GET #1 và phát GET #2');

      // Releasing stale GET #1 returning X MUST NOT display X!
      firstGetB.resolve(detailBX);
      await settle();

      const bodyAfterStale = document.body.textContent ?? '';
      expectSafe(
        screen.queryByTestId('email-header') === null &&
          !bodyAfterStale.includes('SN-CU-X') &&
          !bodyAfterStale.includes('Trạm Cũ X'),
        'GET B cũ về muộn không được hiện máy hay trạm X',
      );

      // Only fresh GET #2 decides -> releasing Y displays Y!
      secondGetB.resolve(detailBY);
      await waitForSafe(
        () => (document.body.textContent ?? '').includes('SN-MOI-Y'),
        'GET B mới trả Y phải hiển thị Y',
      );
      expectSafe(
        !(document.body.textContent ?? '').includes('SN-CU-X'),
        'Sau khi GET mới về vẫn không được có X',
      );

      // Positive control: the same X payload does show these words when it is the current answer.
      refetchInBackground(queryClient, mailboxKeys.detail(ME_ID, 502));
      await waitForSafe(
        () => countTextOccurrences('SN-CU-X') > 0 && countTextOccurrences('Trạm Cũ X') > 0,
        'Đối ứng: X là bản hiện hành thì phải hiện máy và trạm X',
      );
      unmount();
    }

    // Part 2: hidesMore (equipment_hidden: true on background refetch) still closes modal and shows dataHidden!
    {
      let detailBGets = 0;
      const deviceX = {
        id: 101,
        serial_no: 'SN-CHE-X',
        terminal_no: '00908803',
        equipment_type: 'I60XL',
        station: { id: 11, name: 'Trạm Che X' },
      };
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
        items: [],
        handler: (req) => {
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
      await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Hộp sửa B phải mở');
      expectSafe(
        countTextOccurrences('SN-CHE-X') > 0,
        'Đối ứng: máy X phải đang hiện trước khi bị che',
      );

      refetchInBackground(queryClient, mailboxKeys.detail(ME_ID, 502));
      await waitForSafe(
        () =>
          screen.queryByRole('dialog') === null &&
          countTextOccurrences(
            'Bạn không còn xem được máy hoặc liên hệ của thư này nên hộp đã đóng.',
          ) === 1,
        'hidesMore vẫn phải đóng hộp và báo dataHidden đúng một lần',
      );
      expect(
        countTextOccurrences(
          'Bạn không còn xem được máy hoặc liên hệ của thư này nên hộp đã đóng.',
        ),
      ).toBe(1);
      expectSafe(
        !(document.body.textContent ?? '').includes('SN-CHE-X'),
        'Không được còn máy X sau khi hidesMore đóng hộp',
      );
      unmount();
    }
  });

  it('T05-43d: clicking Save on modal B synchronously in the SAME act right after scope signal sends 0 PUTs (full dropReviewedMail, isolated markMailsReloaded, and isolated empty cache)', async () => {
    for (const mode of ['full', 'onlyMark', 'onlyCacheCleared'] as const) {
      let manualPuts = 0;
      const detailB = makeQueued({ id: 502, subject: 'Thư B chặn đồng bộ', version: 3 });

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
            manualPuts += 1;
            return { email: { ...detailB, version: 4 } };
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
      await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Hộp sửa B phải mở');
      const saveBtn = within(screen.getByRole('dialog')).getByRole('button', { name: 'Lưu' });

      act(() => {
        if (mode === 'full') {
          dropReviewedMail(queryClient, ME_ID, 501, 0, apiError(404, 'NOT_FOUND'));
        } else if (mode === 'onlyMark') {
          markMailsReloaded(ME_ID);
        } else {
          queryClient.removeQueries({ queryKey: mailboxKeys.detail(ME_ID, 502), exact: true });
        }
        fireEvent.click(saveBtn);
      });
      await settle();

      expect(manualPuts).toBe(0);
      unmount();
    }
  });

  it.each(['200', '409', '500', 'leftScope'] as const)(
    'T05-43e (%s): PUT B in flight when PUT A 404 arrives still processes PUT B outcome (saved / error notice without reopening modal / back to list) with full PUT B body',
    async (branch) => {
      clearLeftScope();
      const putA = createDeferred<EmailReviewItemDto>();
      const putB = createDeferred<{ email: EmailDetailDto | null }>();
      const secondGetB = createDeferred<EmailDetailDto>();
      let putAStarted = false;
      let detailBGets = 0;
      const putBodies: Record<string, unknown>[] = [];

      const deviceX = {
        id: 101,
        serial_no: 'SN-GOC-X',
        terminal_no: '00908881',
        equipment_type: 'I60XL',
        station: { id: 11, name: 'Trạm Gốc X' },
      };
      const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
      const detailB = makeQueued({
        id: 502,
        subject: 'Thư B đang lưu khi 404',
        version: 3,
        equipment: deviceX,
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
            return detailBGets === 1 ? detailB : secondGetB.promise;
          }
          if (req.method === 'GET' && req.path === '/emails') {
            return { total: 0, items: [] };
          }
          if (req.method === 'GET' && req.path === '/me/preferences') {
            return { screen_code: 'EM-01', columns_json: null, filters_json: null };
          }
          if (req.method === 'GET' && req.path === '/equipment') {
            return { total: 0, items: [] };
          }
          if (req.method === 'PUT' && req.path === '/emails/502/manual') {
            putBodies.push(req.body);
            return putB.promise;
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
      const dlg = screen.getByRole('dialog');
      fireEvent.change(within(dlg).getByLabelText('Mã sự cố'), { target: { value: 'INC-43E' } });
      fireEvent.change(within(dlg).getByLabelText('Giờ lỗi'), {
        target: { value: '2026-12-27T08:45' },
      });
      await pick('Tháp', 'Phải');
      fireEvent.change(within(dlg).getByLabelText('Tên liên hệ'), {
        target: { value: 'Liên Hệ 43E' },
      });
      fireEvent.change(within(dlg).getByLabelText('Điện thoại liên hệ'), {
        target: { value: '0900000043' },
      });
      fireEvent.change(within(dlg).getByLabelText('Mô tả lỗi'), {
        target: { value: 'Mô tả 43E đủ sáu trường' },
      });
      fireEvent.click(within(dlg).getByRole('button', { name: 'Lưu' }));
      await waitForSafe(() => putBodies.length === 1, 'PUT B phải đã gửi');
      expect(putBodies.length).toBe(1);

      const expectedPutBody = {
        base_version: 3,
        equipment_id: 101,
        reference_no: 'INC-43E',
        fault_start_time: '2026-12-27T08:45:00+07:00',
        fault_description: 'Mô tả 43E đủ sáu trường',
        tower: 'RIGHT',
        contact_name: 'Liên Hệ 43E',
        contact_phone: '0900000043',
      };
      expectSafeEqual(
        putBodies,
        [expectedPutBody],
        'Phải gửi đúng một PUT B với đủ toàn bộ trường và base_version',
      );

      // PUT A returns 404 while PUT B is in flight -> closes modal with scopeChanged!
      putA.reject(apiError(404, 'NOT_FOUND'));
      const scopeChangedText =
        'Phạm vi xem thư vừa thay đổi nên hộp đã đóng và dữ liệu được tải lại. Mở lại hộp để nhập.';
      await waitForSafe(
        () => screen.queryByRole('dialog') === null && countTextOccurrences(scopeChangedText) === 1,
        'PUT A 404 phải đóng hộp B và hiện scopeChanged đúng một lần',
      );
      expect(countTextOccurrences(scopeChangedText)).toBe(1);

      if (branch === '200') {
        putB.resolve({ email: { ...detailB, version: 4 } });
        await waitForSafe(
          () => countTextOccurrences('Đã lưu bản sửa.') === 1,
          'PUT B trả 200 sau 404 vẫn phải báo đã lưu đúng một lần',
        );
        expect(countTextOccurrences('Đã lưu bản sửa.')).toBe(1);
        expectSafe(screen.queryByRole('dialog') === null, 'Hộp không được mở lại sau 200');
        expectSafe(router().pathname === '/hop-thu/502', 'Vẫn ở trang chi tiết B');
      } else if (branch === '409') {
        putB.reject(apiError(409, 'STALE_VERSION'));
        const staleMsg = 'Dữ liệu đã được người khác cập nhật. Vui lòng tải lại trước khi lưu.';
        await waitForSafe(
          () => countTextOccurrences(staleMsg) === 1,
          'PUT B trả 409 sau 404 phải báo lỗi ở thông báo đúng một lần',
        );
        expect(countTextOccurrences(staleMsg)).toBe(1);
        expectSafe(screen.queryByRole('dialog') === null, 'Hộp không được mở lại khi 409');
      } else if (branch === '500') {
        putB.reject(apiError(500, 'INTERNAL_ERROR'));
        const serverErrMsg = 'Máy chủ gặp sự cố. Vui lòng thử lại sau.';
        await waitForSafe(
          () => countTextOccurrences(serverErrMsg) === 1,
          'PUT B trả 500 sau 404 phải báo lỗi ở thông báo đúng một lần',
        );
        expect(countTextOccurrences(serverErrMsg)).toBe(1);
        expectSafe(screen.queryByRole('dialog') === null, 'Hộp không được mở lại khi 500');
      } else {
        putB.resolve({ email: null });
        const leftMsg = 'Đã lưu. Thư này thuộc trạm khác nên không còn trong danh sách của bạn.';
        await waitForSafe(
          () => router().pathname === '/hop-thu' && countTextOccurrences(leftMsg) === 1,
          'PUT B trả email null sau 404 phải quay về danh sách và hiện câu báo rời phạm vi đúng một lần',
        );
        expect(countTextOccurrences(leftMsg)).toBe(1);
      }
      await settle();
      expectSafeEqual(
        putBodies,
        [expectedPutBody],
        'Toàn ca T05-43e chỉ được gửi đúng một PUT B với nguyên thân đã kiểm',
      );
    },
  );

  it('T05-43f (IGNORE): IGNORE modal open closes with scopeChanged on PUT A 404', async () => {
    const putA = createDeferred<EmailReviewItemDto>();
    const secondGetB = createDeferred<EmailDetailDto>();
    let putAStarted = false;
    let detailBGets = 0;

    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const detailB = makeQueued({ id: 502, subject: 'Thư B mở hộp bỏ qua', version: 3 });

    mockEmailReviewsApi({
      items: [itemA],
      handler: (req) => {
        if (req.method === 'PUT' && req.path === '/emails/501/review') {
          putAStarted = true;
          return putA.promise;
        }
        if (req.method === 'GET' && req.path === '/emails/502') {
          detailBGets += 1;
          return detailBGets === 1 ? detailB : secondGetB.promise;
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

    fireEvent.click(screen.getByRole('button', { name: 'Bỏ qua' }));
    await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Hộp Bỏ qua phải mở');

    const scopeChangedText =
      'Phạm vi xem thư vừa thay đổi nên hộp đã đóng và dữ liệu được tải lại. Mở lại hộp để nhập.';
    putA.reject(apiError(404, 'NOT_FOUND'));
    await waitForSafe(
      () => screen.queryByRole('dialog') === null && countTextOccurrences(scopeChangedText) === 1,
      'PUT A 404 phải đóng hộp Bỏ qua và hiện thông báo scopeChanged đúng một lần',
    );
    expect(countTextOccurrences(scopeChangedText)).toBe(1);
  });

  it('T05-43f (source): page with only source panel open closes source on PUT A 404 while keeping existing notice intact', async () => {
    const putA = createDeferred<EmailReviewItemDto>();
    let putAStarted = false;
    let detailBGets = 0;

    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const detailB = makeQueued({ id: 502, subject: 'Thư B mở thư gốc', version: 3 });

    mockEmailReviewsApi({
      items: [itemA],
      handler: (req) => {
        if (req.method === 'PUT' && req.path === '/emails/501/review') {
          putAStarted = true;
          return putA.promise;
        }
        if (req.method === 'GET' && req.path === '/emails/502') {
          detailBGets += 1;
          return detailB;
        }
        if (req.method === 'POST' && req.path === '/emails/502/reprocess') {
          return { email: { ...detailB, version: 4, state: 'DA_PHAN_TICH', reason: null } };
        }
        if (req.method === 'GET' && req.path === '/emails/502/source') {
          return DEFAULT_SOURCE;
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

    // Produce an existing notice ("Đã phân tích xong."), then open original email source panel!
    fireEvent.click(screen.getByRole('button', { name: 'Chạy lại' }));
    await waitForSafe(
      () => countTextOccurrences('Đã phân tích xong.') === 1,
      'Phải có thông báo cũ từ lệnh Chạy lại đúng một lần',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Xem thư gốc' }));
    await waitForSafe(
      () => screen.queryByTestId('email-source-content') !== null,
      'Khung thư gốc B phải mở',
    );

    const getsBefore404 = detailBGets;
    putA.reject(apiError(404, 'NOT_FOUND'));
    await waitForSafe(
      () => screen.queryByTestId('email-source-content') === null && detailBGets > getsBefore404,
      'PUT A 404 phải đóng khung thư gốc và tải lại B',
    );
    await settle();

    expect(countTextOccurrences('Đã phân tích xong.')).toBe(1);
    expect(countTextOccurrences('Phạm vi xem thư vừa thay đổi')).toBe(0);
  });

  it.each(['404', 'leftScope'] as const)(
    'T05-44a (%s): reprocess A hanging -> on EM-03 PUT A hanging -> reprocess returns 404 / email null -> fresh GET without A never resurrects A, 0 source GETs, no orphan draft',
    async (mode) => {
      const reprocessA = createDeferred<{ email: EmailDetailDto | null }>();
      const putA = createDeferred<EmailReviewItemDto>();
      const secondList = createDeferred<Page<EmailReviewItemDto>>();
      let reprocessStarted = false;
      let putAStarted = false;
      let listCalls = 0;
      let sourceAGets = 0;

      const detailA = makeQueued({ id: 501, subject: 'Thư A chạy lại treo', version: 3 });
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
          if (req.method === 'PUT' && req.path === '/emails/501/review') {
            putAStarted = true;
            return putA.promise;
          }
          if (req.method === 'GET' && req.path === '/emails/reviews') {
            if (req.query['status'] === 'DONE') {
              return { total: 0, items: [] };
            }
            listCalls += 1;
            return listCalls === 1 ? { total: 2, items: [itemA, itemB] } : secondList.promise;
          }
          return NOT_HANDLED;
        },
      });

      const { router } = renderEmailReviews({
        initialPath: '/hop-thu/501',
        realMailboxRoutes: true,
      });
      await waitForSafe(
        () => screen.queryByTestId('email-actions') !== null,
        'Trang chi tiết A phải mở xong',
      );

      fireEvent.click(screen.getByRole('button', { name: 'Chạy lại' }));
      await waitForSafe(() => reprocessStarted, 'Chạy lại A phải đã gửi');

      act(() => {
        router().navigate('/kiem-tra-doc-thu');
      });
      await waitForCards([501, 502]);

      // Start manual review PUT A and hold it!
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
      await waitForSafe(() => putAStarted, 'PUT kiểm tay A phải đã gửi');

      // Reprocess A finishes with 404 or email: null -> A hides immediately & fresh GET starts!
      if (mode === '404') {
        reprocessA.reject(apiError(404, 'NOT_FOUND'));
      } else {
        reprocessA.resolve({ email: null });
      }
      await waitForCards([502]);
      await waitForSafe(() => listCalls === 2, 'Phải phát GET danh sách mới sau dấu mất thư');

      // Fresh GET #2 returns ONLY [B] (no A) -> A must NOT reappear, 0 source GETs!
      secondList.resolve({ total: 1, items: [itemB] });
      await settle();

      expectExactIdSet(cardIds(), [502], 'A không được hiện lại khi GET mới không có A');
      expect(sourceAGets).toBe(0);

      // Verify NO invisible orphan draft remains for A: switching tab to DONE does NOT open discard modal!
      fireEvent.click(screen.getByTestId('review-tab-DONE'));
      await settle();
      expectSafe(
        screen.queryByRole('dialog') === null,
        'mailGone phải đã bỏ nháp A nên đổi thẻ không được mở hộp hỏi bỏ nháp',
      );
    },
  );

  it.each(['200', '409', '500', '404'] as const)(
    'T05-44b (%s): after cut by reprocess 404 and GET without A, late PUT A returning 200/409/500/404 follows cut notice table, keeps A hidden, and releases saving so returning A can save again',
    async (branch) => {
      const reprocessA = createDeferred<{ email: EmailDetailDto | null }>();
      const putA1 = createDeferred<EmailReviewItemDto>();
      let reprocessStarted = false;
      let putACalls = 0;
      let serverHasA = true;
      let listCalls = 0;

      const detailA = makeQueued({ id: 501, subject: 'Thư A cắt lượt lưu', version: 3 });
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
          if (req.method === 'PUT' && req.path === '/emails/501/review') {
            putACalls += 1;
            if (putACalls === 1) {
              return putA1.promise;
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
          if (req.method === 'GET' && req.path === '/emails/reviews') {
            if (req.query['status'] === 'STALE') {
              return { total: 0, items: [] };
            }
            listCalls += 1;
            return serverHasA ? { total: 2, items: [itemA, itemB] } : { total: 1, items: [itemB] };
          }
          return NOT_HANDLED;
        },
      });

      const { router } = renderEmailReviews({
        initialPath: '/hop-thu/501',
        realMailboxRoutes: true,
      });
      await waitForSafe(
        () => screen.queryByTestId('email-actions') !== null,
        'Trang chi tiết A phải mở xong',
      );

      fireEvent.click(screen.getByRole('button', { name: 'Chạy lại' }));
      await waitForSafe(() => reprocessStarted, 'Chạy lại A phải đã gửi');

      act(() => {
        router().navigate('/kiem-tra-doc-thu');
      });
      await waitForCards([501, 502]);

      fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
      await waitForSafe(() => putACalls === 1, 'PUT A #1 phải đã gửi');

      // Reprocess returns 404 while server no longer returns A -> cut[501] recorded, A hidden!
      serverHasA = false;
      reprocessA.reject(apiError(404, 'NOT_FOUND'));
      await waitForSafe(() => listCalls >= 2, 'GET mới không có A phải hoàn tất');
      await settle();
      expectExactIdSet(cardIds(), [502], 'A phải đang ẩn trước khi PUT A #1 về');

      // Now resolve/reject the cut PUT A #1!
      if (branch === '200') {
        putA1.resolve({
          ...itemA,
          review: {
            version: 1,
            stale: false,
            correct: allCorrect(),
            note: null,
            reviewed_at: '2026-12-28T10:00:00.000Z',
            reviewed_by: { id: ME_ID, full_name: 'Người Kiểm' },
          },
        });
        await settle();
        expectSafe(screen.queryByRole('alert') === null, 'Nhánh cut 200 không hiện câu báo');
      } else if (branch === '409') {
        putA1.reject(apiError(409, 'STALE_VERSION'));
        await settle();
        expectSafe(screen.queryByRole('alert') === null, 'Nhánh cut 409 không hiện câu báo');
      } else if (branch === '500') {
        putA1.reject(apiError(500, 'INTERNAL_ERROR'));
        const serverErrMsg = 'Máy chủ gặp sự cố. Vui lòng thử lại sau.';
        await waitForSafe(
          () => countTextOccurrences(serverErrMsg) === 1,
          'Nhánh cut 500 phải báo lỗi máy chủ đúng một lần',
        );
        expect(countTextOccurrences(serverErrMsg)).toBe(1);
      } else {
        putA1.reject(apiError(404, 'NOT_FOUND'));
        const notFoundMsg = 'Không tìm thấy dữ liệu yêu cầu.';
        await waitForSafe(
          () => countTextOccurrences(notFoundMsg) === 1,
          'Nhánh cut 404 phải báo lỗi 404 đúng một lần',
        );
        expect(countTextOccurrences(notFoundMsg)).toBe(1);
      }

      // A MUST STILL BE HIDDEN after PUT A #1 finishes!
      expectExactIdSet(cardIds(), [502], 'Sau khi PUT A bị cắt trả về, A vẫn phải ẩn');

      // Now server returns A again on a fresh GET (switch to STALE then back to TODO) -> saving was released so A can be edited and saved!
      serverHasA = true;
      fireEvent.click(screen.getByTestId('review-tab-STALE'));
      await waitForSafe(() => cardIds().length === 0, 'Chuyển sang thẻ STALE');
      fireEvent.click(screen.getByTestId('review-tab-TODO'));
      await waitForCards([501, 502]);

      fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
      await waitForSafe(
        () => putACalls === 2,
        'saving đã nhả nên khi GET mới có A thì A phải lưu được bình thường',
      );
      expect(putACalls).toBe(2);
    },
  );

  it('T05-44d: on DONE tab, PUT A hanging -> mailGone -> fresh GET returns A v1 -> PUT A resolves with v2 -> card stays on GET v1, not overwritten by PUT v2', async () => {
    const putA = createDeferred<EmailReviewItemDto>();
    const postPutGet = createDeferred<Page<EmailReviewItemDto>>();
    let listCalls = 0;
    let putStarted = false;

    const baseA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const aV1: EmailReviewItemDto = {
      ...baseA,
      review: {
        version: 1,
        stale: false,
        correct: allCorrect(),
        note: 'Ghi chú bản GET 1',
        reviewed_by: { id: ME_ID, full_name: 'Người Kiểm GET' },
        reviewed_at: '2026-12-28T09:00:00+07:00',
      },
    };
    const aV2: EmailReviewItemDto = {
      ...baseA,
      review: {
        version: 2,
        stale: false,
        correct: allCorrect('tower'),
        note: 'Ghi chú bản PUT 2',
        reviewed_by: { id: ME_ID, full_name: 'Người Kiểm PUT' },
        reviewed_at: '2026-12-28T10:00:00+07:00',
      },
    };

    mockEmailReviewsApi({
      items: [],
      handler: (req) => {
        if (req.method === 'GET' && req.path === '/emails/reviews') {
          if (req.query['status'] !== 'DONE') {
            return { total: 0, items: [] };
          }
          listCalls += 1;
          if (listCalls <= 2) {
            return { total: 1, items: [aV1] };
          }
          return postPutGet.promise;
        }
        if (req.method === 'PUT' && req.path === '/emails/501/review') {
          putStarted = true;
          return putA.promise;
        }
        return NOT_HANDLED;
      },
    });

    const { queryClient } = renderEmailReviews();
    fireEvent.click(screen.getByTestId('review-tab-DONE'));
    await waitForCards([501]);
    expect(listCalls).toBe(1);

    // Edit A on DONE and start PUT A (held)!
    pickFieldAnswer(501, 'tower', false);
    typeCardNote(501, 'Ghi chú bản PUT 2');
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(() => putStarted, 'PUT A trên thẻ Đã kiểm phải đã gửi');

    // mailGone fires -> cuts PUT A and triggers fresh GET #2 returning A v1!
    act(() => {
      dropReviewedMail(queryClient, ME_ID, 501, 0, apiError(404, 'NOT_FOUND'));
    });
    await waitForSafe(
      () => listCalls === 2 && cardIds().join() === '501',
      'GET #2 sau dấu phải trả A bản 1 và hiện lại thẻ 501',
    );
    await settle();

    // Now cut PUT A resolves with A v2 (while post-PUT GET #3 is held)!
    putA.resolve(aV2);
    await settle();

    // Card 501 MUST keep GET v1 (tower: true, note: 'Ghi chú bản GET 1', reviewer: 'Người Kiểm GET'), NOT overwritten by PUT v2!
    expectCardState(501, {
      answers: allCorrect(),
      note: 'Ghi chú bản GET 1',
      locked: false,
    });
    expectSafe(
      (screen.getByTestId('review-meta-501').textContent ?? '').includes('Người Kiểm GET'),
      'Thông tin người kiểm phải theo bản GET v1, không bị bản PUT v2 đè',
    );
  });

  it('T05-44e: leaving EM-03 -> mark arrives while old list key STILL has cached data -> re-entering EM-03 reloads via new view and never shows A from old key', async () => {
    const secondListGet = createDeferred<Page<EmailReviewItemDto>>();
    let listCalls = 0;

    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const itemB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 });

    mockEmailReviewsApi({
      items: [itemA, itemB],
      handler: (req) => {
        if (req.method === 'GET' && req.path === '/emails/reviews') {
          listCalls += 1;
          return listCalls === 1 ? { total: 2, items: [itemA, itemB] } : secondListGet.promise;
        }
        if (req.method === 'GET' && req.path === '/emails') {
          return { total: 0, items: [] };
        }
        if (req.method === 'GET' && req.path === '/me/preferences') {
          return { screen_code: 'EM-01', columns_json: null, filters_json: null };
        }
        return NOT_HANDLED;
      },
    });

    const { queryClient, router } = renderEmailReviews({ realMailboxRoutes: true });
    await waitForCards([501, 502]);
    expect(listCalls).toBe(1);

    const oldListQuery = queryClient
      .getQueryCache()
      .findAll({ queryKey: ['emailReviews', 'list'] })[0]!;
    expectSafe(oldListQuery !== undefined, 'Phải có khóa danh sách cũ trong cache');
    const oldListKey = oldListQuery.queryKey;

    // Leave EM-03 WITHOUT flushing gcTime: 0 timer -> assert old key STILL holds data containing A!
    act(() => {
      router().navigate('/hop-thu');
    });
    const cachedBeforeMark = queryClient.getQueryData<ReviewListPage>(oldListKey);
    expectSafe(
      cachedBeforeMark !== undefined &&
        cachedBeforeMark.items.some((item) => item.email.id === 501),
      'Sau khi rời EM-03 trước lúc hẹn giờ dọn chạy, khóa cũ phải vẫn còn dữ liệu chứa A',
    );

    // Mark A hidden while EM-03 is unmounted -> old key STILL holds A because no mounted listener scrubbed it!
    act(() => {
      markMailHidden(ME_ID, 0, 501, apiError(404, 'NOT_FOUND'));
    });
    const cachedAfterMark = queryClient.getQueryData<ReviewListPage>(oldListKey);
    expectSafe(
      cachedAfterMark !== undefined && cachedAfterMark.items.some((item) => item.email.id === 501),
      'Khóa cũ vẫn còn dữ liệu chứa A ngay trước khi quay lại EM-03',
    );

    // Re-enter EM-03 immediately while old key still has A and fresh GET #2 is held!
    act(() => {
      router().navigate('/kiem-tra-doc-thu');
    });
    await waitForSafe(
      () => listCalls === 2,
      'Vào lại EM-03 phải phát GET danh sách mới với view mới',
    );

    // While GET #2 hangs, A from oldListKey MUST NOT appear on screen!
    expectSafe(
      screen.queryByTestId('review-card-501') === null && cardIds().length === 0,
      'Vào lại EM-03 không được hiện A từ khóa cũ đang còn trong cache',
    );

    secondListGet.resolve({ total: 1, items: [itemB] });
    await waitForCards([502]);
    expectExactIdSet(cardIds(), [502], 'Sau khi GET mới trả về chỉ hiện B, không có A');
  });

  it('T05-43g (M23 screen): GET #1 hits exact gap between retryer resolved and setData before 404 mark -> cache and screen never show X, exact 1 new GET -> releasing GET #2 shows Y (both detail and list)', async () => {
    // Part 1: EmailDetailPage
    {
      const firstGetB = createDeferred<EmailDetailDto>();
      const secondGetB = createDeferred<EmailDetailDto>();
      let detailBGets = 0;

      const deviceX = {
        id: 101,
        serial_no: 'SN-KHE-X',
        terminal_no: '00908891',
        equipment_type: 'I60XL',
        station: { id: 11, name: 'Trạm Khe X' },
      };
      const deviceY = {
        id: 102,
        serial_no: 'SN-KHE-Y',
        terminal_no: '00908892',
        equipment_type: 'I60XL',
        station: { id: 12, name: 'Trạm Khe Y' },
      };
      const detailBX = makeQueued({
        id: 502,
        subject: 'Thư chi tiết khe X',
        version: 3,
        equipment: deviceX,
      });
      const detailBY = makeQueued({
        id: 502,
        subject: 'Thư chi tiết khe Y',
        version: 4,
        equipment: deviceY,
      });

      mockEmailReviewsApi({
        items: [],
        handler: (req) => {
          if (req.method === 'GET' && req.path === '/emails/502') {
            detailBGets += 1;
            if (detailBGets === 1) return firstGetB.promise;
            return detailBGets === 2 ? secondGetB.promise : detailBX;
          }
          return NOT_HANDLED;
        },
      });

      const { queryClient, unmount } = renderEmailReviews({
        initialPath: '/hop-thu/502',
        realMailboxRoutes: true,
      });
      await waitForSafe(() => detailBGets === 1, 'GET chi tiết B #1 phải đã bắt đầu');
      const detailKey = mailboxKeys.detail(ME_ID, 502);
      const oldQuery = queryClient.getQueryCache().find({ queryKey: detailKey, exact: true })!;
      expectSafe(oldQuery !== undefined, 'Phải có Query chi tiết cũ trong cache');

      let dataBeforeDrop: unknown = 'UNSET';
      await act(async () => {
        firstGetB.resolve(detailBX);
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        dataBeforeDrop = oldQuery.state.data;
        dropReviewedMail(queryClient, ME_ID, 501, 0, apiError(404, 'NOT_FOUND'));
      });
      await settle();

      expectSafe(dataBeforeDrop === undefined, 'Chi tiết: phải phát dấu trước khi setData chạy');
      expectSafe(
        (oldQuery.state.data as EmailDetailDto | undefined)?.subject === 'Thư chi tiết khe X',
        'Chi tiết: đối chứng retryer đã resolved nên setData ghi vào Query mồ côi',
      );
      expectSafe(
        queryClient.getQueryData(detailKey) === undefined,
        'Chi tiết: cache đang dùng không được chứa X',
      );
      const bodyWhileHanging = document.body.textContent ?? '';
      expectSafe(
        screen.queryByTestId('email-header') === null &&
          !bodyWhileHanging.includes('SN-KHE-X') &&
          !bodyWhileHanging.includes('Trạm Khe X') &&
          !bodyWhileHanging.includes('Thư chi tiết khe X'),
        'Chi tiết: màn hình không được hiện X khi GET mới đang treo',
      );
      expect(detailBGets).toBe(2);

      secondGetB.resolve(detailBY);
      await waitForSafe(
        () => (document.body.textContent ?? '').includes('SN-KHE-Y'),
        'Chi tiết: thả GET mới phải hiện bản mới Y',
      );
      expectSafe(
        !(document.body.textContent ?? '').includes('SN-KHE-X'),
        'Chi tiết: sau khi hiện Y vẫn không được có X',
      );
      expect(detailBGets).toBe(2);

      // Positive control: the same X payload does show these words when it is the current answer.
      refetchInBackground(queryClient, detailKey);
      await waitForSafe(
        () =>
          ['SN-KHE-X', 'Trạm Khe X', 'Thư chi tiết khe X'].every(
            (text) => countTextOccurrences(text) > 0,
          ),
        'Chi tiết: đối ứng X là bản hiện hành thì phải hiện đủ chữ dùng để dò',
      );
      unmount();
    }

    // Part 2: MailboxPage list
    {
      const firstList = createDeferred<Page<Record<string, unknown>>>();
      const secondList = createDeferred<Page<Record<string, unknown>>>();
      let listGets = 0;

      const rowX = {
        id: 502,
        subject: 'Thư danh sách khe X',
        sender: 'tms.mau@example.com',
        received_at: '2026-12-27T08:00:00+07:00',
        state: 'HANG_DOI_TAY',
        reason: 'KHONG_TIM_THAY_THIET_BI',
        reference_no: 'REF-KHE-X',
        step: 'Mở',
        terminal_no: '00908893',
        equipment: {
          id: 101,
          serial_no: 'SN-LIST-KHE-X',
          terminal_no: '00908893',
          equipment_type: 'I60XL',
          station: { id: 11, name: 'Trạm List Khe X' },
        },
        equipment_from: 'MAIL',
      };
      const rowY = {
        ...rowX,
        id: 503,
        subject: 'Thư danh sách khe Y',
        reference_no: 'REF-KHE-Y',
        terminal_no: '00908894',
        equipment: {
          id: 102,
          serial_no: 'SN-LIST-KHE-Y',
          terminal_no: '00908894',
          equipment_type: 'I60XL',
          station: { id: 12, name: 'Trạm List Khe Y' },
        },
      };

      mockEmailReviewsApi({
        items: [],
        handler: (req) => {
          if (req.method === 'GET' && req.path === '/me/preferences') {
            return { screen_code: 'EM-01', columns_json: null, filters_json: null };
          }
          if (req.method === 'GET' && req.path === '/emails') {
            listGets += 1;
            if (listGets === 1) return firstList.promise;
            return listGets === 2 ? secondList.promise : { total: 1, items: [rowX] };
          }
          return NOT_HANDLED;
        },
      });

      const { queryClient, unmount } = renderEmailReviews({
        initialPath: '/hop-thu',
        realMailboxRoutes: true,
      });
      await waitForSafe(() => listGets === 1, 'GET danh sách hộp thư #1 phải đã bắt đầu');
      const oldListQuery = queryClient
        .getQueryCache()
        .findAll({ queryKey: ['mailbox', 'list', ME_ID] })[0]!;
      expectSafe(oldListQuery !== undefined, 'Phải có Query danh sách hộp thư cũ trong cache');
      const listKey = oldListQuery.queryKey;

      let dataBeforeDrop: unknown = 'UNSET';
      await act(async () => {
        firstList.resolve({ total: 1, items: [rowX] });
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        dataBeforeDrop = oldListQuery.state.data;
        dropReviewedMail(queryClient, ME_ID, 501, 0, apiError(404, 'NOT_FOUND'));
      });
      await settle();

      expectSafe(dataBeforeDrop === undefined, 'Danh sách: phải phát dấu trước khi setData chạy');
      expectSafe(
        (oldListQuery.state.data as Page<{ id: number }> | undefined)?.items[0]?.id === 502,
        'Danh sách: đối chứng retryer đã resolved nên setData ghi vào Query mồ côi',
      );
      expectSafe(
        queryClient.getQueryData(listKey) === undefined,
        'Danh sách: cache đang dùng không được chứa X',
      );
      const bodyWhileHanging = document.body.textContent ?? '';
      expectSafe(
        !bodyWhileHanging.includes('Thư danh sách khe X') &&
          !bodyWhileHanging.includes('00908893') &&
          !bodyWhileHanging.includes('REF-KHE-X'),
        'Danh sách: màn hình không được hiện X khi GET mới đang treo',
      );
      expect(listGets).toBe(2);

      secondList.resolve({ total: 1, items: [rowY] });
      await waitForSafe(
        () => (document.body.textContent ?? '').includes('Thư danh sách khe Y'),
        'Danh sách: thả GET mới phải hiện bản mới Y',
      );
      expectSafe(
        !(document.body.textContent ?? '').includes('Thư danh sách khe X'),
        'Danh sách: sau khi hiện Y vẫn không được có X',
      );
      expect(listGets).toBe(2);

      // Positive control: the same X row does show these words when it is the current answer.
      refetchInBackground(queryClient, listKey);
      await waitForSafe(
        () =>
          ['Thư danh sách khe X', '00908893', 'REF-KHE-X'].every(
            (text) => countTextOccurrences(text) > 0,
          ),
        'Danh sách: đối ứng X là bản hiện hành thì phải hiện đủ chữ dùng để dò',
      );
      unmount();
    }
  });

  it.each(['500', '409'] as const)(
    'T05-43h (M24 handleError, %s): PUT B error arriving in the SAME tick as 404 mark before React re-renders closes modal and shows PUT error notice once instead of scopeChanged',
    async (branch) => {
      const putB = createDeferred<{ email: EmailDetailDto | null }>();
      const putBodies: Record<string, unknown>[] = [];
      const detailB = makeQueued({ id: 502, subject: 'Thư B lỗi cùng nhịp', version: 3 });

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
            putBodies.push(req.body);
            return putB.promise;
          }
          return NOT_HANDLED;
        },
      });

      // Attach reaction #1 on the real updateManual promise BEFORE run() awaits it (reaction #2):
      // when PUT B settles, V8 runs reaction #1 (markMailsReloaded) immediately BEFORE reaction #2
      // (run() -> handleError) in the same microtask turn before React can commit setModal(null).
      // At handleError time: isModalOpenRef.current is STILL true and isMailAllowedNow() is ALREADY false!
      const realUseEmailActions = mailboxQueries.useEmailActions;
      vi.spyOn(mailboxQueries, 'useEmailActions').mockImplementation((id) => {
        const real = realUseEmailActions(id);
        return {
          ...real,
          updateManual: (params) => {
            const pending = real.updateManual(params);
            void pending.then(() => {
              markMailsReloaded(ME_ID);
            });
            return pending;
          },
        };
      });

      renderEmailReviews({
        initialPath: '/hop-thu/502',
        realMailboxRoutes: true,
        session: reviewSession(['email.handle', 'equipment.view']),
      });
      await waitForSafe(
        () => screen.queryByTestId('email-actions') !== null,
        'Trang chi tiết B phải mở xong',
      );

      fireEvent.click(screen.getByRole('button', { name: 'Sửa gợi ý' }));
      await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Hộp sửa B phải mở');
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Lưu' }));
      await waitForSafe(() => putBodies.length === 1, 'PUT B phải đã gửi');

      const expectedErrText =
        branch === '500'
          ? 'Máy chủ gặp sự cố. Vui lòng thử lại sau.'
          : 'Dữ liệu đã được người khác cập nhật. Vui lòng tải lại trước khi lưu.';
      const scopeChangedText =
        'Phạm vi xem thư vừa thay đổi nên hộp đã đóng và dữ liệu được tải lại. Mở lại hộp để nhập.';

      putB.reject(
        branch === '500' ? apiError(500, 'INTERNAL_ERROR') : apiError(409, 'STALE_VERSION'),
      );
      await settle();

      expectSafe(screen.queryByRole('dialog') === null, 'Hộp sửa B phải đóng');
      expect(countTextOccurrences(expectedErrText)).toBe(1);
      expect(countTextOccurrences(scopeChangedText)).toBe(0);
      expect(putBodies.length).toBe(1);
    },
  );

  it.each(['200', 'leftScope', '500', '403', '404', 'full403'] as const)(
    'T05-43i (A3, %s): GET B #2 returns 404 first (clearing prior scopeChanged notice), then PUT B outcome renders cleanly without B data (and full 403 drops PUT result)',
    async (branch) => {
      clearLeftScope();
      const putB = createDeferred<{ email: EmailDetailDto | null }>();
      const secondGetB = createDeferred<EmailDetailDto>();
      let detailBGets = 0;
      const putBodies: Record<string, unknown>[] = [];

      const deviceX = {
        id: 101,
        serial_no: 'SN-A3-X',
        terminal_no: '00908855',
        equipment_type: 'I60XL',
        station: { id: 11, name: 'Trạm A3 X' },
      };
      const detailB = makeQueued({
        id: 502,
        subject: 'Thư B nhánh A3',
        version: 3,
        equipment: deviceX,
        manual: makeManual({ equipment: deviceX }),
      });

      mockEmailReviewsApi({
        items: [],
        handler: (req) => {
          if (req.method === 'GET' && req.path === '/emails/502') {
            detailBGets += 1;
            return detailBGets === 1 ? detailB : secondGetB.promise;
          }
          if (req.method === 'GET' && req.path === '/emails') {
            return { total: 0, items: [] };
          }
          if (req.method === 'GET' && req.path === '/me/preferences') {
            return { screen_code: 'EM-01', columns_json: null, filters_json: null };
          }
          if (req.method === 'GET' && req.path === '/equipment') {
            return { total: 0, items: [] };
          }
          if (req.method === 'PUT' && req.path === '/emails/502/manual') {
            putBodies.push(req.body);
            return putB.promise;
          }
          return NOT_HANDLED;
        },
      });

      const { queryClient, router } = renderEmailReviews({
        initialPath: '/hop-thu/502',
        realMailboxRoutes: true,
        session: reviewSession(['email.handle', 'equipment.view']),
      });
      await waitForSafe(
        () => screen.queryByTestId('email-actions') !== null,
        'Trang chi tiết B phải mở xong',
      );

      fireEvent.click(screen.getByRole('button', { name: 'Sửa gợi ý' }));
      await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Hộp sửa B phải mở');
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Lưu' }));
      await waitForSafe(() => putBodies.length === 1, 'PUT B phải đã gửi');

      const scopeChangedText =
        'Phạm vi xem thư vừa thay đổi nên hộp đã đóng và dữ liệu được tải lại. Mở lại hộp để nhập.';
      const notFoundText = 'Không tìm thấy dữ liệu yêu cầu.';
      const forbiddenText = 'Bạn không có quyền thực hiện thao tác này.';
      const savedText = 'Đã lưu bản sửa.';
      const serverErrText = 'Máy chủ gặp sự cố. Vui lòng thử lại sau.';
      const leftScopeText =
        'Đã lưu. Thư này thuộc trạm khác nên không còn trong danh sách của bạn.';

      if (branch === 'full403') {
        // Full 403 revocation bumps denied -> closes modal, clears notice, triggers reload!
        act(() => {
          markMailsRevoked(ME_ID);
          void queryClient.invalidateQueries({
            queryKey: mailboxKeys.detail(ME_ID, 502),
            exact: true,
          });
        });
        await waitForSafe(() => screen.queryByRole('dialog') === null, '403 phải đóng hộp B');
      } else {
        // PUT A 404 -> closes modal with pre-existing scopeChanged notice and starts GET B #2!
        act(() => {
          dropReviewedMail(queryClient, ME_ID, 501, 0, apiError(404, 'NOT_FOUND'));
        });
        await waitForSafe(
          () =>
            screen.queryByRole('dialog') === null &&
            countTextOccurrences(scopeChangedText) === 1 &&
            detailBGets === 2,
          'PUT A 404 phải đóng hộp, hiện scopeChanged và phát GET B #2',
        );
      }

      // Now GET B #2 returns 404 FIRST -> page becomes denied, pre-existing scopeChanged notice MUST vanish!
      secondGetB.reject(apiError(404, 'NOT_FOUND'));
      await waitForSafe(
        () =>
          screen.queryByTestId('email-header') === null && countTextOccurrences(notFoundText) === 1,
        'GET B #2 trả 404 phải ẩn chi tiết và hiện lỗi 404 của trang đúng một lần',
      );
      await settle();
      expect(countTextOccurrences(scopeChangedText)).toBe(0);
      expect(countTextOccurrences(notFoundText)).toBe(1);

      // Now PUT B finishes!
      if (branch === '200') {
        putB.resolve({ email: { ...detailB, version: 4 } });
        await waitForSafe(
          () => countTextOccurrences(savedText) === 1,
          'PUT B trả 200 sau khi GET B 404 phải hiện Đã lưu đúng một lần',
        );
        await settle();
        expect(countTextOccurrences(notFoundText)).toBe(1);
        expect(countTextOccurrences(savedText)).toBe(1);
        const bodyText = document.body.textContent ?? '';
        expectSafe(
          screen.queryByTestId('email-header') === null &&
            !bodyText.includes('SN-A3-X') &&
            !bodyText.includes('Trạm A3 X') &&
            !bodyText.includes('Thư B nhánh A3'),
          'Không được hiện lại dữ liệu B khi báo đã lưu trên trang 404',
        );
      } else if (branch === 'leftScope') {
        putB.resolve({ email: null });
        await waitForSafe(
          () => router().pathname === '/hop-thu' && countTextOccurrences(leftScopeText) === 1,
          'PUT B trả email null sau khi GET B 404 phải quay về danh sách',
        );
        expect(countTextOccurrences(leftScopeText)).toBe(1);
      } else if (branch === '500') {
        putB.reject(apiError(500, 'INTERNAL_ERROR'));
        await waitForSafe(
          () => countTextOccurrences(serverErrText) === 1,
          'PUT B trả 500 sau khi GET B 404 phải hiện lỗi máy chủ đúng một lần',
        );
        await settle();
        expect(countTextOccurrences(notFoundText)).toBe(1);
        expect(countTextOccurrences(serverErrText)).toBe(1);
        const bodyText = document.body.textContent ?? '';
        expectSafe(
          screen.queryByTestId('email-header') === null &&
            !bodyText.includes('SN-A3-X') &&
            !bodyText.includes('Trạm A3 X') &&
            !bodyText.includes('Thư B nhánh A3'),
          'Không được hiện lại dữ liệu B khi báo lỗi 500 trên trang 404',
        );
      } else if (branch === '403') {
        putB.reject(apiError(403, 'FORBIDDEN'));
        await waitForSafe(
          () => countTextOccurrences(forbiddenText) === 1,
          'PUT B trả 403 sau khi GET B 404 phải chỉ hiện lỗi 403 của trang',
        );
        await settle();
        expect(countTextOccurrences(forbiddenText)).toBe(1);
        expect(countTextOccurrences(notFoundText)).toBe(0);
        expect(countTextOccurrences(savedText)).toBe(0);
        expect(countTextOccurrences(scopeChangedText)).toBe(0);
      } else if (branch === '404') {
        putB.reject(apiError(404, 'NOT_FOUND'));
        await settle();
        expect(countTextOccurrences(notFoundText)).toBe(1);
        expect(countTextOccurrences(savedText)).toBe(0);
        expect(countTextOccurrences(scopeChangedText)).toBe(0);
      } else {
        // full403: PUT B returning 200 MUST be dropped completely!
        putB.resolve({ email: { ...detailB, version: 4 } });
        await settle();
        expect(countTextOccurrences(savedText)).toBe(0);
        expect(countTextOccurrences(notFoundText)).toBe(1);
      }
      expect(putBodies.length).toBe(1);
    },
  );

  it('T05-44f (M18 screen): reprocess A hanging -> DONE PUT A hanging -> switch tab & discard draft -> back to DONE -> reprocess 404 -> fresh GET returns A v1 -> old PUT returns v2 -> card stays on GET v1 with no alert', async () => {
    const reprocessA = createDeferred<{ email: EmailDetailDto | null }>();
    const putA = createDeferred<EmailReviewItemDto>();
    const postPutGet = createDeferred<Page<EmailReviewItemDto>>();
    let reprocessStarted = false;
    let putStarted = false;
    let doneGets = 0;

    const detailA = makeQueued({ id: 501, subject: 'Thư A M18 bỏ nháp', version: 3 });
    const baseA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const aV1: EmailReviewItemDto = {
      ...baseA,
      review: {
        version: 1,
        stale: false,
        correct: allCorrect(),
        note: 'Ghi chú bản GET 1',
        reviewed_by: { id: ME_ID, full_name: 'Người Kiểm GET' },
        reviewed_at: '2026-12-28T09:00:00+07:00',
      },
    };
    const aV2: EmailReviewItemDto = {
      ...baseA,
      review: {
        version: 2,
        stale: false,
        correct: allCorrect('tower'),
        note: 'Ghi chú bản PUT 2',
        reviewed_by: { id: ME_ID, full_name: 'Người Kiểm PUT' },
        reviewed_at: '2026-12-28T10:00:00+07:00',
      },
    };

    mockEmailReviewsApi({
      items: [],
      handler: (req) => {
        if (req.method === 'GET' && req.path === '/emails/501') {
          return detailA;
        }
        if (req.method === 'POST' && req.path === '/emails/501/reprocess') {
          reprocessStarted = true;
          return reprocessA.promise;
        }
        if (req.method === 'GET' && req.path === '/emails/reviews') {
          if (req.query['status'] !== 'DONE') {
            return { total: 0, items: [] };
          }
          doneGets += 1;
          if (doneGets <= 3) {
            return { total: 1, items: [aV1] };
          }
          return postPutGet.promise;
        }
        if (req.method === 'PUT' && req.path === '/emails/501/review') {
          putStarted = true;
          return putA.promise;
        }
        return NOT_HANDLED;
      },
    });

    const { router } = renderEmailReviews({
      initialPath: '/hop-thu/501',
      realMailboxRoutes: true,
    });
    await waitForSafe(
      () => screen.queryByTestId('email-actions') !== null,
      'Trang chi tiết A phải mở xong',
    );

    // 1. Start reprocess A and hold it.
    fireEvent.click(screen.getByRole('button', { name: 'Chạy lại' }));
    await waitForSafe(() => reprocessStarted, 'Chạy lại A phải đã gửi');

    // 2. Navigate to EM-03 -> DONE tab -> edit A -> send PUT A (held).
    act(() => {
      router().navigate('/kiem-tra-doc-thu');
    });
    await waitForSafe(() => screen.queryByTestId('review-tab-DONE') !== null, 'Tab phải hiện');
    fireEvent.click(screen.getByTestId('review-tab-DONE'));
    await waitForCards([501]);

    pickFieldAnswer(501, 'tower', false);
    typeCardNote(501, 'Ghi chú bản PUT 2');
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(() => putStarted, 'PUT A phải đã gửi');

    // 3. Switch tab & confirm Discard -> draft is gone while PUT A is still hanging!
    fireEvent.click(screen.getByTestId('review-tab-TODO'));
    await waitForSafe(
      () => screen.queryByRole('dialog') !== null,
      'Đổi thẻ phải mở hộp hỏi bỏ nháp',
    );
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ' }));
    await waitForCards([]);

    // 4. Return to DONE tab -> loads aV1 (doneGets === 2).
    fireEvent.click(screen.getByTestId('review-tab-DONE'));
    await waitForCards([501]);
    expect(doneGets).toBe(2);

    // 5. Reprocess A returns 404 -> mailGone cuts PUT A even without draft, fresh GET #3 returns aV1!
    reprocessA.reject(apiError(404, 'NOT_FOUND'));
    await waitForSafe(
      () => doneGets === 3 && cardIds().join() === '501',
      'GET DONE #3 sau dấu 404 phải trả A bản 1',
    );
    await settle();

    // 6. Old PUT A resolves with aV2 while post-PUT GET #4 is held!
    putA.resolve(aV2);
    await settle();

    // Card 501 MUST keep GET v1 and show NO alert!
    expectCardState(501, {
      answers: allCorrect(),
      note: 'Ghi chú bản GET 1',
      locked: false,
    });
    expectSafe(
      (screen.getByTestId('review-meta-501').textContent ?? '').includes('Người Kiểm GET'),
      'Thẻ 501 phải giữ thông tin người kiểm bản GET v1, không bị bản PUT v2 đè',
    );
    expect(screen.queryAllByRole('alert').length).toBe(0);
  });

  it('T05-44g (A4 screen): A and B share device X, B is STALE_VERSION with open source -> PUT A 404 & fresh GET drops both A and B -> B hides all email content & drops source cache while keeping 7 choices, note, conflict alert, and Load latest', async () => {
    let serverHasItems = true;
    let sourceBGets = 0;

    const sharedEquipment = {
      id: 101,
      serial_no: 'SN-CHUNG-A4-X',
      terminal_no: '00907777',
      equipment_type: 'I60XL',
      station: { id: 11, name: 'Trạm Chung A4 X' },
    };
    const itemA = makeReviewItem({
      id: 501,
      reading_hash: REVIEW_HASH_1,
      reading: { equipment: sharedEquipment },
      review: {
        version: 1,
        stale: false,
        correct: allCorrect(),
        note: null,
        reviewed_by: { id: 8, full_name: 'Người Kiểm A A4' },
        reviewed_at: '2026-12-27T12:00:00+07:00',
      },
    });
    const baseItemB = makeReviewItem({
      id: 502,
      subject: 'Tiêu đề nhạy cảm B A4',
      reading_hash: REVIEW_HASH_2,
      reading: {
        reference_no: 'REF-B-A4',
        equipment: sharedEquipment,
        fault_start_time: '2026-12-27T11:00:00+07:00',
        fault_description: 'Mô tả lỗi nhạy cảm B A4',
        tower: 'RIGHT',
        tower_inferred: false,
        contact: {
          name: 'Liên Hệ B A4',
          phone: '0900000999',
          source: 'EMAIL',
        },
        lifecycle: 'TAO_MOI',
      },
      review: {
        version: 1,
        stale: false,
        correct: allCorrect(),
        note: null,
        reviewed_by: { id: 8, full_name: 'Người Kiểm B A4' },
        reviewed_at: '2026-12-27T12:00:00+07:00',
      },
    });
    const itemB: EmailReviewItemDto = {
      ...baseItemB,
      email: {
        ...baseItemB.email,
        received_at: '2026-12-27T11:22:00+07:00',
      },
    };
    const receivedTimeB = formatUserDateTime('2026-12-27T11:22:00+07:00', '—');

    const api = mockEmailReviewsApi({
      items: [itemA, itemB],
      handler: (req) => {
        if (req.method === 'GET' && req.path === '/emails/reviews') {
          if (req.query['status'] !== 'DONE') {
            return { total: 0, items: [] };
          }
          return serverHasItems ? { total: 2, items: [itemA, itemB] } : { total: 0, items: [] };
        }
        if (req.method === 'GET' && req.path === '/emails/502/source') {
          sourceBGets += 1;
          return DEFAULT_SOURCE;
        }
        if (req.method === 'PUT' && req.path === '/emails/502/review') {
          return Promise.reject(apiError(409, 'STALE_VERSION', { current_version: 2 }));
        }
        if (req.method === 'PUT' && req.path === '/emails/501/review') {
          serverHasItems = false;
          return Promise.reject(apiError(404, 'NOT_FOUND'));
        }
        return NOT_HANDLED;
      },
    });

    const { queryClient } = renderEmailReviews();
    fireEvent.click(screen.getByTestId('review-tab-DONE'));
    await waitForCards([501, 502]);

    // Open source panel on B and verify source is cached.
    fireEvent.click(cardScope(502).getByRole('button', { name: 'Xem thư gốc' }));
    await waitForSafe(
      () => cardScope(502).queryByTestId('email-source-content') !== null,
      'Khung thư gốc B phải mở trước khi mất phạm vi',
    );
    expect(sourceBGets).toBe(1);

    // Put B into STALE_VERSION with 7 answers + custom note.
    pickFieldAnswer(502, 'equipment', false);
    typeCardNote(502, 'Ghi chú giữ lại của B');
    fireEvent.click(cardScope(502).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(
      () => cardScope(502).queryByRole('button', { name: 'Tải bản mới' }) !== null,
      'Thẻ B phải vào trạng thái xung đột STALE_VERSION',
    );

    // Save A -> PUT A returns 404 -> fresh GET returns [] (neither A nor B)!
    pickFieldAnswer(501, 'tower', false);
    fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
    await waitForSafe(
      () =>
        cardIds().join() === '502' &&
        countTextOccurrences('Nội dung thư đã ẩn', screen.getByTestId('review-card-502')) === 1,
      'Sau PUT A 404 và GET mới không có A lẫn B, thẻ B phải ẩn toàn bộ nội dung thư',
    );
    await settle();

    // Assert NO leaked content of B (device, station, contact, subject, time, reviewer, source)!
    const pageText = document.body.textContent ?? '';
    for (const leaked of [
      'SN-CHUNG-A4-X',
      '00907777',
      'Trạm Chung A4 X',
      'Liên Hệ B A4',
      '0900000999',
      'Tiêu đề nhạy cảm B A4',
      receivedTimeB,
      'Người Kiểm B A4',
      'REF-B-A4',
      'Mô tả lỗi nhạy cảm B A4',
      SOURCE_CANARY,
    ]) {
      expectSafe(
        !pageText.includes(leaked),
        'Không được còn nội dung thư, máy, trạm, liên hệ, tiêu đề, giờ hay tên người kiểm của B',
      );
    }

    const cardB = screen.getByTestId('review-card-502');
    expect(countTextOccurrences('Nội dung thư đã ẩn', cardB)).toBe(1);
    expect(
      countTextOccurrences(
        'Thư không còn trong danh sách bạn được xem, hoặc nội dung vừa đổi. Các lựa chọn của bạn vẫn giữ.',
        cardB,
      ),
    ).toBe(1);
    expectSafe(
      within(cardB).queryByRole('button', { name: 'Xem thư gốc' }) === null &&
        within(cardB).queryByRole('button', { name: 'Ẩn thư gốc' }) === null &&
        within(cardB).queryByTestId('email-source-content') === null,
      'Không được dựng nút xem thư gốc hay EmailSourcePanel khi nội dung đã ẩn',
    );
    for (const field of TEST_FIELDS) {
      const fieldBox = within(cardB).getByTestId(`review-field-502-${field}`);
      expectSafe(
        countTextOccurrences('—', fieldBox) === 1,
        'Giá trị máy đọc của cả bảy trường phải thay bằng dấu gạch ngang',
      );
    }

    // Source of B MUST leave cache and NOT be re-fetched!
    await waitForSafe(
      () =>
        queryClient.getQueryCache().find({ queryKey: mailboxKeys.source(ME_ID, 502) }) ===
        undefined,
      'Thư gốc của thẻ bị ẩn phải rời khỏi cache như khi đóng khung',
    );
    expect(sourceBGets).toBe(1);

    // All 7 choices, note, conflict alert, and Load latest stay intact!
    expectCardState(502, {
      answers: allCorrect('equipment'),
      note: 'Ghi chú giữ lại của B',
      locked: true,
      saveDisabled: true,
      hasConflict: true,
    });

    // Check en translation as well!
    await act(async () => {
      await i18n.changeLanguage('en');
    });
    try {
      expect(countTextOccurrences('Email content hidden', cardB)).toBe(1);
      expect(
        countTextOccurrences(
          'This email is no longer in the list you can view, or its content just changed. Your answers are kept.',
          cardB,
        ),
      ).toBe(1);
    } finally {
      await act(async () => {
        await i18n.changeLanguage('vi');
      });
    }

    // Clicking "Tải bản mới" works as before and does not re-GET source!
    const markLoadLatest = api.mark();
    fireEvent.click(cardScope(502).getByRole('button', { name: 'Tải bản mới' }));
    await waitForCards([]);
    await settle();
    expectExactRequestsSince(
      api.requests,
      markLoadLatest,
      [listReq({ status: 'DONE' }), summaryReq()],
      'Bấm Tải bản mới phải gửi đúng 1 GET danh sách và 1 GET tổng hợp',
    );
    expect(sourceBGets).toBe(1);
  });

  it.each(['hanging', '500'] as const)(
    'T05-45a (M26 screen, %s): background GET with A and B resolved-before-setData -> PUT A 404 -> orphan GET finishes -> new GET hanging/500 -> cache drops A & keeps B, pagination 11->10 disappears, no orphan listLoaded drops B draft, unmount leaves cache empty',
    async (reloadOutcome) => {
      const putA = createDeferred<EmailReviewItemDto>();
      const bgGet = createDeferred<Page<EmailReviewItemDto>>();
      const reloadGet = createDeferred<Page<EmailReviewItemDto>>();
      const reloadSummary = createDeferred<EmailReviewSummaryDto>();
      let putAStarted = false;
      let listCalls = 0;
      let summaryCalls = 0;

      const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
      const itemB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 });
      const itemBHash3 = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_3 });

      mockEmailReviewsApi({
        items: [itemA, itemB],
        handler: (req) => {
          if (req.method === 'PUT' && req.path === '/emails/501/review') {
            putAStarted = true;
            return putA.promise;
          }
          if (req.method === 'GET' && req.path === '/emails/reviews') {
            listCalls += 1;
            if (listCalls === 1) return { total: 11, items: [itemA, itemB] };
            if (listCalls === 2) return bgGet.promise;
            return reloadGet.promise;
          }
          if (req.method === 'GET' && req.path === '/emails/reviews/summary') {
            summaryCalls += 1;
            if (summaryCalls === 2) return reloadSummary.promise;
          }
          return NOT_HANDLED;
        },
      });

      let oldListQueryRef: { state: { dataUpdateCount: number } } | null = null;
      let updateCountAtForget = -1;
      const unsub = subscribeMailHidden(() => {
        if (oldListQueryRef !== null) {
          updateCountAtForget = oldListQueryRef.state.dataUpdateCount;
        }
      });

      try {
        const { queryClient, unmount } = renderEmailReviews();
        await waitForCards([501, 502]);
        expect(listCalls).toBe(1);
        expect(summaryCalls).toBe(1);
        expectSafe(
          screen.queryByRole('button', { name: 'Trang 2' }) !== null,
          'Với tổng 11 (PAGE_SIZE 10) phải hiện nút phân trang Trang 2 trước khi 404',
        );

        // Keep a draft on B (HASH_2) so an orphan listLoaded with HASH_3 would drop it and show readingChanged!
        pickFieldAnswer(502, 'tower', false);
        typeCardNote(502, 'Nháp B M26');

        // Start PUT A.
        fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
        fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
        await waitForSafe(() => putAStarted, 'PUT A phải đã bắt đầu');

        const oldListQuery = queryClient
          .getQueryCache()
          .findAll({ queryKey: ['emailReviews', 'list'] })[0]!;
        expectSafe(oldListQuery !== undefined, 'Phải có Query danh sách cũ');
        oldListQueryRef = oldListQuery;
        const listKey = oldListQuery.queryKey;

        // Start background GET #2.
        void queryClient.refetchQueries({ queryKey: listKey, exact: true });
        await waitForSafe(() => listCalls === 2, 'GET nền #2 phải đang chạy');

        await act(async () => {
          // bgGet reaches retryer.resolve on tick 4 and setData on tick 5; putA reaches
          // dropReviewedMail on tick 4 -> bgGet first, putA second hits the exact gap!
          bgGet.resolve({ total: 11, items: [itemA, itemBHash3] });
          putA.reject(apiError(404, 'NOT_FOUND'));
          await Promise.resolve();
          await Promise.resolve();
          await Promise.resolve();
          await Promise.resolve();
          await Promise.resolve();
          await Promise.resolve();
        });
        await settle();

        expectSafe(
          updateCountAtForget === 1,
          'Phải cắt ở đúng khe trước khi setData của GET nền #2 chạy',
        );
        expectSafe(
          oldListQuery.state.dataUpdateCount === 2,
          'Đối chứng rằng GET nền #2 đã resolved trước khi 404 nên setData ghi vào Query mồ côi',
        );

        const freshQuery = queryClient.getQueryCache().find({ queryKey: listKey, exact: true });
        expectSafe(
          freshQuery !== undefined && freshQuery !== oldListQuery,
          'Khóa đang dùng phải gắn Query mới thay thế Query mồ côi',
        );
        const cached = queryClient.getQueryData<ReviewListPage>(listKey);
        expectSafe(
          cached !== undefined &&
            cached.total === 10 &&
            cached.items.length === 1 &&
            cached.items[0]?.email.id === 502 &&
            cached.items[0]?.reading_hash === REVIEW_HASH_2,
          'Cache đang dùng phải bỏ A, còn B bản gốc và total giảm còn 10',
        );
        expectExactIdSet(cardIds(), [502], 'Màn hình chỉ còn thẻ B');
        expectSafe(
          screen.queryByRole('button', { name: 'Trang 2' }) === null,
          'Phân trang theo total mới (11 -> 10) phải ẩn ngay Trang 2',
        );
        expectCardState(502, {
          answers: { ...allNullAnswers(), tower: false },
          note: 'Nháp B M26',
          locked: false,
        });
        expect(countTextOccurrences(READING_CHANGED)).toBe(0);
        expect(listCalls).toBe(3);
        expect(summaryCalls).toBe(2);

        if (reloadOutcome === '500') {
          reloadGet.reject(apiError(500, 'INTERNAL_ERROR'));
          reloadSummary.reject(apiError(500, 'INTERNAL_ERROR'));
          await waitForSafe(
            () => countTextOccurrences('Máy chủ gặp sự cố. Vui lòng thử lại sau.') >= 1,
            'GET mới trả 500 phải hiện lỗi',
          );
          const cachedAfter500 = queryClient.getQueryData<ReviewListPage>(listKey);
          expectSafe(
            cachedAfter500 !== undefined &&
              cachedAfter500.total === 10 &&
              cachedAfter500.items.length === 1 &&
              cachedAfter500.items[0]?.email.id === 502,
            'Sau khi GET mới trả 500, cache vẫn bỏ A, giữ B và total 10',
          );
          expectSafe(
            screen.queryByRole('button', { name: 'Trang 2' }) === null,
            'Sau lỗi 500 phân trang vẫn ẩn Trang 2',
          );
          expectCardState(502, {
            answers: { ...allNullAnswers(), tower: false },
            note: 'Nháp B M26',
            locked: false,
          });
        } else {
          reloadGet.resolve({ total: 10, items: [itemB] });
          reloadSummary.resolve(makeSummary([itemB]));
          await settle();
        }

        // Unmount screen -> seeded query MUST leave cache immediately (gcTime: 0)!
        unmount();
        await settle();
        expectSafe(
          queryClient.getQueryCache().find({ queryKey: listKey, exact: true }) === undefined,
          'Tháo màn thì Query danh sách đã gieo phải rời cache ngay (gcTime: 0)',
        );
      } finally {
        unsub();
      }
    },
  );

  it('T05-45b (M26 screen initial load): first GET of DONE resolved-before-setData -> PUT A 404 -> orphan GET writes only to orphan, no listLoaded, active cache stays empty until fresh GET #2 resolves', async () => {
    const putA = createDeferred<EmailReviewItemDto>();
    const firstDoneGet = createDeferred<Page<EmailReviewItemDto>>();
    const secondDoneGet = createDeferred<Page<EmailReviewItemDto>>();
    let putAStarted = false;
    let doneCalls = 0;

    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const itemB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 });

    mockEmailReviewsApi({
      items: [itemA],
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
          doneCalls += 1;
          return doneCalls === 1 ? firstDoneGet.promise : secondDoneGet.promise;
        }
        return NOT_HANDLED;
      },
    });

    let oldDoneQueryRef: { state: { data: unknown } } | null = null;
    let dataBeforeForget: unknown = 'UNSET';
    const unsub = subscribeMailHidden(() => {
      if (oldDoneQueryRef !== null) {
        dataBeforeForget = oldDoneQueryRef.state.data;
      }
    });

    try {
      const { queryClient } = renderEmailReviews();
      await waitForCards([501]);

      // Start PUT A on TODO, then Discard & switch to DONE so DONE's first GET (data === undefined) is in flight!
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
      fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
      await waitForSafe(() => putAStarted, 'PUT A phải đang chạy');

      fireEvent.click(screen.getByTestId('review-tab-DONE'));
      await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Đổi thẻ phải mở hộp hỏi');
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ' }));
      await waitForSafe(() => doneCalls === 1, 'GET lần đầu của DONE phải đang chạy');

      const oldDoneQuery = queryClient.getQueryCache().findAll({
        queryKey: ['emailReviews', 'list'],
        predicate: (q) => (q.queryKey[4] as { status?: string } | null)?.status === 'DONE',
      })[0]!;
      expectSafe(oldDoneQuery !== undefined, 'Phải có Query DONE đang tải lần đầu');
      oldDoneQueryRef = oldDoneQuery;
      const doneKey = oldDoneQuery.queryKey;

      await act(async () => {
        firstDoneGet.resolve({ total: 2, items: [itemA, itemB] });
        putA.reject(apiError(404, 'NOT_FOUND'));
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      await settle();

      expectSafe(dataBeforeForget === undefined, 'Phải cắt trước khi setData của GET lần đầu chạy');
      expectSafe(
        (oldDoneQuery.state.data as ReviewListPage | undefined)?.items.length === 2,
        'GET lần đầu đã resolved chỉ được ghi vào Query mồ côi',
      );
      expectSafe(
        queryClient.getQueryData(doneKey) === undefined,
        'Cache DONE đang dùng phải trống khi GET mới đang treo',
      );
      expectExactIdSet(cardIds(), [], 'Màn DONE không được dựng thẻ từ Query mồ côi');
      expect(doneCalls).toBe(2);

      secondDoneGet.resolve({ total: 1, items: [itemB] });
      await waitForCards([502]);
      expect(doneCalls).toBe(2);
    } finally {
      unsub();
    }
  });

  it('T05-46 (A2): B in STALE_VERSION with in-flight source GET -> fresh list drops B & source GET returns 403 in same act before unmount -> denies whole screen, cleans caches, 0 extra source GETs; source 403 for another userId does not deny', async () => {
    // Part 1: B in STALE_VERSION, source GET in flight, list drops B, source returns 403 in same act.
    {
      const sourceB = createDeferred<EmailSourceDto>();
      const bgList = createDeferred<Page<EmailReviewItemDto>>();
      let listCalls = 0;
      let sourceBGets = 0;

      const itemA = makeReviewItem({
        id: 501,
        subject: 'Thư A cùng màn A2',
        reading_hash: REVIEW_HASH_1,
        review: {
          version: 1,
          stale: false,
          correct: allCorrect(),
          note: null,
          reviewed_by: { id: 8, full_name: 'Người Kiểm A' },
          reviewed_at: '2026-12-27T12:00:00+07:00',
        },
      });
      const itemB = makeReviewItem({
        id: 502,
        subject: 'Thư B xung đột A2',
        reading_hash: REVIEW_HASH_2,
        review: {
          version: 1,
          stale: false,
          correct: allCorrect(),
          note: null,
          reviewed_by: { id: 8, full_name: 'Người Kiểm B' },
          reviewed_at: '2026-12-27T12:00:00+07:00',
        },
      });

      mockEmailReviewsApi({
        items: [itemA, itemB],
        handler: (req) => {
          if (req.method === 'GET' && req.path === '/emails/reviews') {
            if (req.query['status'] !== 'DONE') {
              return { total: 0, items: [] };
            }
            listCalls += 1;
            return listCalls === 1 ? { total: 2, items: [itemA, itemB] } : bgList.promise;
          }
          if (req.method === 'PUT' && req.path === '/emails/502/review') {
            return Promise.reject(apiError(409, 'STALE_VERSION', { current_version: 2 }));
          }
          if (req.method === 'GET' && req.path === '/emails/502/source') {
            sourceBGets += 1;
            return sourceB.promise;
          }
          return NOT_HANDLED;
        },
      });

      const { queryClient, unmount } = renderEmailReviews();
      fireEvent.click(screen.getByTestId('review-tab-DONE'));
      await waitForCards([501, 502]);
      expect(listCalls).toBe(1);

      // Put B into STALE_VERSION conflict.
      pickFieldAnswer(502, 'equipment', false);
      fireEvent.click(cardScope(502).getByRole('button', { name: 'Lưu' }));
      await waitForSafe(
        () => cardScope(502).queryByRole('button', { name: 'Tải bản mới' }) !== null,
        'Thẻ B phải vào trạng thái xung đột STALE_VERSION',
      );

      // Open source on B while its GET hangs.
      fireEvent.click(cardScope(502).getByRole('button', { name: 'Xem thư gốc' }));
      await waitForSafe(() => sourceBGets === 1, 'GET thư gốc B phải đang chạy');

      // Seed mailbox & equipment caches to prove full wipe on 403.
      seedMailboxAndEquipmentCaches(queryClient);

      // Start background list GET #2.
      const doneQuery = queryClient.getQueryCache().findAll({
        queryKey: ['emailReviews', 'list'],
        predicate: (q) => (q.queryKey[4] as { status?: string } | null)?.status === 'DONE',
      })[0]!;
      void queryClient.refetchQueries({ queryKey: doneQuery.queryKey, exact: true });
      await waitForSafe(() => listCalls === 2, 'GET danh sách #2 phải đang chạy');

      // The 403 is handled as soon as it arrives, so the order is pinned by events, not by counting
      // microtasks: the source fails right after `success` of the new list, when the page has already
      // run listLoaded and deleted openSource[502], and the denial must come BEFORE React unmounts B.
      const denied = createDeferred<void>();
      let listItemCountAtDenial = -1;
      let isCardBMountedAtDenial = false;
      const unsubAccess = subscribeReviewAccess(() => {
        listItemCountAtDenial =
          (doneQuery.state.data as ReviewListPage | undefined)?.items.length ?? -2;
        isCardBMountedAtDenial = screen.queryByTestId('review-card-502') !== null;
        denied.resolve();
      });
      const unsubCache = queryClient.getQueryCache().subscribe((event) => {
        if (
          event.type === 'updated' &&
          event.action.type === 'success' &&
          event.query === doneQuery
        ) {
          sourceB.reject(apiError(403, 'FORBIDDEN'));
        }
      });
      try {
        await act(async () => {
          bgList.resolve({ total: 1, items: [itemA] });
          await denied.promise;
        });
      } finally {
        unsubCache();
        unsubAccess();
      }
      await settle();

      expectSafe(
        listItemCountAtDenial === 1,
        'Đối chứng rằng danh sách mới (1 thư, thiếu B) đã chạy listLoaded trước khi nguồn 403 tới',
      );
      expectSafe(
        isCardBMountedAtDenial,
        'Đối chứng rằng nguồn 403 tới trước khi React gỡ thẻ B khỏi màn',
      );

      expectSafe(
        countTextOccurrences('Bạn không có quyền thực hiện thao tác này.') === 1,
        'GET nguồn trả 403 sau khi openSource[B] vừa xóa vẫn phải thu hồi toàn màn EM-03',
      );
      expectExactIdSet(cardIds(), [], 'Toàn bộ thẻ phải biến mất sau khi thu hồi');
      const bodyText = document.body.textContent ?? '';
      expectSafe(
        !bodyText.includes('Thư A cùng màn A2') && !bodyText.includes('Thư B xung đột A2'),
        'Không được còn dữ liệu thư nào trên màn sau 403',
      );
      expectSafe(
        queryClient
          .getQueryCache()
          .findAll({ queryKey: ['emailReviews'] })
          .every((q) => q.state.data === undefined),
        'Cache danh sách và tổng hợp kiểm tay phải được dọn sạch',
      );
      expectSafe(
        queryClient
          .getQueryCache()
          .findAll({ queryKey: ['mailbox'] })
          .every((q) => q.state.data === undefined),
        'Cache hộp thư của người dùng phải được dọn sạch',
      );
      expectSafe(
        queryClient
          .getQueryCache()
          .findAll({ queryKey: ['equipment'] })
          .every((q) => q.state.data === undefined),
        'Cache tìm máy của người dùng phải được dọn sạch',
      );
      expect(sourceBGets).toBe(1);
      unmount();
    }

    // Part 2: Source 403 belonging to ANOTHER userId must NOT deny the mounted EM-03 screen!
    {
      const itemA = makeReviewItem({
        id: 501,
        subject: 'Thư A của user hiện tại',
        reading_hash: REVIEW_HASH_1,
      });
      mockEmailReviewsApi({ items: [itemA] });

      const { queryClient } = renderEmailReviews();
      await waitForCards([501]);

      await act(async () => {
        await queryClient
          .fetchQuery({
            queryKey: mailboxKeys.source(ME_ID + 1, 502),
            queryFn: () => Promise.reject(apiError(403, 'FORBIDDEN')),
            retry: false,
          })
          .catch(() => undefined);
      });
      await settle();

      expectExactIdSet(
        cardIds(),
        [501],
        'Lỗi 403 của khóa thư gốc thuộc userId khác không được thu hồi màn EM-03',
      );
      expect(countTextOccurrences('Bạn không có quyền thực hiện thao tác này.')).toBe(0);
    }
  });

  it('T05-46b (A2, key kind): detail GET 403 of the same user while EM-03 holds a draft keeps every card, the draft and the summary, with 0 extra GETs', async () => {
    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const itemB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 });
    const { requests } = mockEmailReviewsApi({ items: [itemA, itemB] });

    const { queryClient } = renderEmailReviews();
    await waitForCards([501, 502]);
    pickFieldAnswer(502, 'tower', false);
    typeCardNote(502, 'Nháp B khóa chi tiết');
    await settle();
    const before = requests.length;

    let detailError: unknown = null;
    await act(async () => {
      await queryClient
        .fetchQuery({
          queryKey: mailboxKeys.detail(ME_ID, 502),
          queryFn: () => Promise.reject(apiError(403, 'FORBIDDEN')),
          retry: false,
        })
        .catch((error: unknown) => {
          detailError = error;
        });
    });
    await settle();

    expectSafe(
      (detailError as { status?: number } | null)?.status === 403,
      'Đối chứng: GET chi tiết phải thật sự hỏng vì 403',
    );
    expectExactIdSet(cardIds(), [501, 502], 'GET chi tiết trả 403 không được thu hồi màn EM-03');
    expectCardState(501, { answers: allNullAnswers(), note: '', locked: false });
    expectCardState(502, {
      answers: { ...allNullAnswers(), tower: false },
      note: 'Nháp B khóa chi tiết',
      locked: false,
    });
    expect(countTextOccurrences('Đã kiểm 0/2 thư')).toBe(1);
    expect(countTextOccurrences('Bạn không có quyền thực hiện thao tác này.')).toBe(0);
    expect(requests.length).toBe(before);
  });

  it.each([
    'denied-then-200',
    'denied-then-500',
    '200-then-denied',
    '500-then-denied',
    'hidden-then-200',
    'hidden-then-500',
    '200-then-hidden',
    '200-then-unrelated-hidden',
    '500-then-hidden',
  ] as const)(
    'T05-47 (A3 same-act, %s): GET 404 / markMailHidden and PUT B settling in the same act without intermediate render preserve post-denial result once and clear pre-denial notice',
    async (mode) => {
      clearLeftScope();
      const putB = createDeferred<{ email: EmailDetailDto | null }>();
      const secondGetB = createDeferred<EmailDetailDto>();
      let detailBGets = 0;
      const putBodies: Record<string, unknown>[] = [];

      const deviceX = {
        id: 101,
        serial_no: 'SN-A3-BATCH',
        terminal_no: '00908866',
        equipment_type: 'I60XL',
        station: { id: 11, name: 'Trạm A3 Batch' },
      };
      const detailB = makeQueued({
        id: 502,
        subject: 'Thư B cùng nhịp A3',
        version: 3,
        equipment: deviceX,
        manual: makeManual({ equipment: deviceX }),
      });

      mockEmailReviewsApi({
        items: [],
        handler: (req) => {
          if (req.method === 'GET' && req.path === '/emails/502') {
            detailBGets += 1;
            if (detailBGets === 1) return detailB;
            if (mode === '200-then-denied') {
              return Promise.reject(apiError(404, 'NOT_FOUND'));
            }
            return secondGetB.promise;
          }
          if (req.method === 'GET' && req.path === '/equipment') {
            return { total: 0, items: [] };
          }
          if (req.method === 'PUT' && req.path === '/emails/502/manual') {
            putBodies.push(req.body);
            return putB.promise;
          }
          return NOT_HANDLED;
        },
      });

      if (mode === 'hidden-then-200' || mode === 'hidden-then-500') {
        // Attach reaction #1 on updateManual promise BEFORE run() awaits it (reaction #2):
        // markMailHidden runs in the EXACT same microtask turn right before run() calls setNotice,
        // so React batches hidden + setNotice into ONE single render with zero renders in between!
        const realUseEmailActions = mailboxQueries.useEmailActions;
        vi.spyOn(mailboxQueries, 'useEmailActions').mockImplementation((id) => {
          const real = realUseEmailActions(id);
          return {
            ...real,
            updateManual: (params) => {
              const pending = real.updateManual(params);
              void pending.then(() => {
                markMailHidden(ME_ID, 0, 502, apiError(404, 'NOT_FOUND'));
              });
              return pending;
            },
          };
        });
      }

      const { queryClient } = renderEmailReviews({
        initialPath: '/hop-thu/502',
        realMailboxRoutes: true,
        session: reviewSession(['email.handle', 'equipment.view']),
      });
      await waitForSafe(
        () => screen.queryByTestId('email-actions') !== null,
        'Trang chi tiết B phải mở xong',
      );

      fireEvent.click(screen.getByRole('button', { name: 'Sửa gợi ý' }));
      await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Hộp sửa B phải mở');
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Lưu' }));
      await waitForSafe(() => putBodies.length === 1, 'PUT B phải đã gửi');

      const scopeChangedText =
        'Phạm vi xem thư vừa thay đổi nên hộp đã đóng và dữ liệu được tải lại. Mở lại hộp để nhập.';
      const notFoundText = 'Không tìm thấy dữ liệu yêu cầu.';
      const savedText = 'Đã lưu bản sửa.';
      const serverErrText = 'Máy chủ gặp sự cố. Vui lòng thử lại sau.';

      if (
        mode !== '200-then-denied' &&
        mode !== '200-then-hidden' &&
        mode !== '200-then-unrelated-hidden'
      ) {
        // Trigger PUT A 404 first so modal closes with scopeChanged notice and GET B #2 is in flight.
        act(() => {
          dropReviewedMail(queryClient, ME_ID, 501, 0, apiError(404, 'NOT_FOUND'));
        });
        await waitForSafe(
          () =>
            screen.queryByRole('dialog') === null &&
            countTextOccurrences(scopeChangedText) === 1 &&
            detailBGets === 2,
          'PUT A 404 phải đóng hộp, hiện scopeChanged và phát GET B #2',
        );
      }

      const flushMicrotasks = async (rounds = 20) => {
        for (let i = 0; i < rounds; i += 1) {
          await Promise.resolve();
        }
      };

      if (mode === 'denied-then-200') {
        // secondGetB rejects 404 on tick 4; putB runs purgeMails on tick +2 -> start secondGetB at
        // tick 0 and putB at tick 3 so useDeniedQuery runs setDenied+onDenied on tick 4 BEFORE putB
        // sets saved notice, all in the SAME act without an intermediate render!
        await act(async () => {
          secondGetB.reject(apiError(404, 'NOT_FOUND'));
          await Promise.resolve();
          await Promise.resolve();
          await Promise.resolve();
          putB.resolve({ email: { ...detailB, version: 4 } });
          await flushMicrotasks();
        });
        await settle();
        expect(detailBGets).toBe(2);
        expect(countTextOccurrences(savedText)).toBe(1);
        expect(countTextOccurrences(notFoundText)).toBe(1);
        expect(countTextOccurrences(scopeChangedText)).toBe(0);
      } else if (mode === 'denied-then-500') {
        // secondGetB rejects 404 first and putB rejects 500 second on the SAME tick -> useDeniedQuery
        // runs setDenied+onDenied immediately before run() calls setNotice(500) in ONE render batch!
        await act(async () => {
          secondGetB.reject(apiError(404, 'NOT_FOUND'));
          putB.reject(apiError(500, 'INTERNAL_ERROR'));
          await flushMicrotasks();
        });
        await settle();
        expect(detailBGets).toBe(2);
        expect(countTextOccurrences(serverErrText)).toBe(1);
        expect(countTextOccurrences(notFoundText)).toBe(1);
        expect(countTextOccurrences(scopeChangedText)).toBe(0);
      } else if (mode === '200-then-denied') {
        // PUT B 200 sets saved notice FIRST, then GET B #2 triggered by invalidation returns 404 -> old notice MUST vanish!
        await act(async () => {
          putB.resolve({ email: { ...detailB, version: 4 } });
          await flushMicrotasks();
        });
        await waitForSafe(
          () =>
            screen.queryByTestId('email-header') === null &&
            countTextOccurrences(notFoundText) === 1,
          'GET B #2 trả 404 phải ẩn chi tiết và hiện lỗi 404',
        );
        await settle();
        expect(countTextOccurrences(savedText)).toBe(0);
        expect(countTextOccurrences(notFoundText)).toBe(1);
      } else if (mode === '500-then-denied') {
        // PUT B 500 sets error notice FIRST, then GET B 404 arrives in the SAME act -> old 500 notice MUST vanish!
        await act(async () => {
          putB.reject(apiError(500, 'INTERNAL_ERROR'));
          await flushMicrotasks(15);
          secondGetB.reject(apiError(404, 'NOT_FOUND'));
          await flushMicrotasks(15);
        });
        await settle();
        expect(countTextOccurrences(serverErrText)).toBe(0);
        expect(countTextOccurrences(scopeChangedText)).toBe(0);
        expect(countTextOccurrences(notFoundText)).toBe(1);
      } else if (mode === 'hidden-then-200') {
        // Spy fires markMailHidden synchronously right before run() calls setNotice(saved) in ONE render batch!
        await act(async () => {
          putB.resolve({ email: { ...detailB, version: 4 } });
          await flushMicrotasks();
        });
        await settle();
        expect(countTextOccurrences(savedText)).toBe(1);
        expect(countTextOccurrences(notFoundText)).toBe(1);
        expect(countTextOccurrences(scopeChangedText)).toBe(0);
      } else if (mode === 'hidden-then-500') {
        // Spy fires markMailHidden synchronously right before run() calls setNotice(500) in ONE render batch!
        await act(async () => {
          putB.reject(apiError(500, 'INTERNAL_ERROR'));
          await flushMicrotasks();
        });
        await settle();
        expect(countTextOccurrences(serverErrText)).toBe(1);
        expect(countTextOccurrences(notFoundText)).toBe(1);
        expect(countTextOccurrences(scopeChangedText)).toBe(0);
      } else if (mode === '200-then-hidden') {
        // PUT B 200 sets the saved notice FIRST, then markMailHidden fires in the SAME act -> it vanishes!
        // A successful write cancels each mailbox key in turn before run() sets the notice, hence more
        // rounds. The reload GET proves the write finished before the mark.
        let detailGetsAtMark = 0;
        await act(async () => {
          putB.resolve({ email: { ...detailB, version: 4 } });
          await flushMicrotasks(200);
          detailGetsAtMark = detailBGets;
          markMailHidden(ME_ID, 0, 502, apiError(404, 'NOT_FOUND'));
          await flushMicrotasks();
        });
        await settle();
        expect(detailGetsAtMark).toBe(2);
        expect(countTextOccurrences(savedText)).toBe(0);
        expect(countTextOccurrences(notFoundText)).toBe(1);
      } else if (mode === '200-then-unrelated-hidden') {
        // Non-matching userId / scope / emailId must NOT clear the notice!
        await act(async () => {
          putB.resolve({ email: { ...detailB, version: 4 } });
          await flushMicrotasks(200);
          markMailHidden(ME_ID + 1, 0, 502, apiError(404, 'NOT_FOUND'));
          markMailHidden(ME_ID, 99, 502, apiError(404, 'NOT_FOUND'));
          markMailHidden(ME_ID, 0, 501, apiError(404, 'NOT_FOUND'));
          await flushMicrotasks();
        });
        await settle();
        expect(countTextOccurrences(savedText)).toBe(1);
        expect(countTextOccurrences(notFoundText)).toBe(0);
      } else {
        // 500-then-hidden: PUT B 500 sets error notice FIRST, then markMailHidden fires in the SAME act -> old notice vanishes!
        await act(async () => {
          putB.reject(apiError(500, 'INTERNAL_ERROR'));
          await flushMicrotasks(15);
          markMailHidden(ME_ID, 0, 502, apiError(404, 'NOT_FOUND'));
          await flushMicrotasks(15);
        });
        await settle();
        expect(countTextOccurrences(serverErrText)).toBe(0);
        expect(countTextOccurrences(scopeChangedText)).toBe(0);
        expect(countTextOccurrences(notFoundText)).toBe(1);
      }

      const bodyText = document.body.textContent ?? '';
      expectSafe(
        screen.queryByTestId('email-header') === null &&
          !bodyText.includes('SN-A3-BATCH') &&
          !bodyText.includes('Trạm A3 Batch') &&
          !bodyText.includes('Thư B cùng nhịp A3'),
        'Không được hiện lại dữ liệu B trên trang đã bị từ chối/ẩn',
      );
      expect(putBodies.length).toBe(1);
    },
  );

  it.each(['denied', 'hidden'] as const)(
    'T05-47b (A3, dialog B still open, %s): GET B 404 / hide mark of B then PUT B 500 in the same act, with no prior 404 of A, shows the 500 once on the page instead of losing it in the closed dialog',
    async (mode) => {
      clearLeftScope();
      const putB = createDeferred<{ email: EmailDetailDto | null }>();
      const secondGetB = createDeferred<EmailDetailDto>();
      let detailBGets = 0;
      const putBodies: Record<string, unknown>[] = [];
      const detailB = makeQueued({ id: 502, subject: 'Thư B hộp còn mở', version: 3 });

      mockEmailReviewsApi({
        items: [],
        handler: (req) => {
          if (req.method === 'GET' && req.path === '/emails/502') {
            detailBGets += 1;
            return detailBGets === 1 ? detailB : secondGetB.promise;
          }
          if (req.method === 'GET' && req.path === '/equipment') {
            return { total: 0, items: [] };
          }
          if (req.method === 'PUT' && req.path === '/emails/502/manual') {
            putBodies.push(req.body);
            return putB.promise;
          }
          return NOT_HANDLED;
        },
      });

      // A failed write publishes its idle state, so React commits once BEFORE run() handles the error.
      // The ref only matters when B is denied after that commit and before run() resumes. Reaction #1 on
      // the updateManual promise runs right before run() (reaction #2), so it marks that exact gap.
      let isDeniedSeen = false;
      let isGapHit = false;
      const realUseEmailActions = mailboxQueries.useEmailActions;
      vi.spyOn(mailboxQueries, 'useEmailActions').mockImplementation((id) => {
        const real = realUseEmailActions(id);
        return {
          ...real,
          updateManual: (params) => {
            const pending = real.updateManual(params);
            void pending.then(() => {
              if (mode === 'hidden') {
                markMailHidden(ME_ID, 0, 502, apiError(404, 'NOT_FOUND'));
                isDeniedSeen = true;
              }
              isGapHit = isDeniedSeen && document.querySelector('[role="dialog"]') !== null;
            });
            return pending;
          },
        };
      });

      const { queryClient } = renderEmailReviews({
        initialPath: '/hop-thu/502',
        realMailboxRoutes: true,
        session: reviewSession(['email.handle', 'equipment.view']),
      });
      await waitForSafe(
        () => screen.queryByTestId('email-actions') !== null,
        'Trang chi tiết B phải mở xong',
      );
      expect(countTextOccurrences('Thư B hộp còn mở')).toBe(1);

      fireEvent.click(screen.getByRole('button', { name: 'Sửa gợi ý' }));
      await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Hộp sửa B phải mở');
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Lưu' }));
      await waitForSafe(() => putBodies.length === 1, 'PUT B phải đã gửi');

      if (mode === 'denied') {
        act(() => refetchInBackground(queryClient, mailboxKeys.detail(ME_ID, 502)));
        await waitForSafe(() => detailBGets === 2, 'GET B #2 phải đang chạy');
      }
      await settle();
      expectSafe(
        screen.queryByRole('dialog') !== null && screen.queryByTestId('email-header') !== null,
        'Ngay trước khi B bị từ chối hoặc ẩn, hộp sửa B phải còn mở',
      );

      const unsubscribe = subscribeRefusals(queryClient, ({ queryHash }) => {
        if (queryHash === hashKey(mailboxKeys.detail(ME_ID, 502))) {
          isDeniedSeen = true;
        }
      });
      try {
        await act(async () => {
          // Rejected three microtasks later, GET B 404 reaches the screen right before run() resumes from
          // PUT B 500. `isGapHit` below fails loudly if that order ever shifts.
          putB.reject(apiError(500, 'INTERNAL_ERROR'));
          if (mode === 'denied') {
            // B is denied the moment its GET is received, three microtasks sooner than PUT B reaches run().
            for (let i = 0; i < 3; i += 1) await Promise.resolve();
            secondGetB.reject(apiError(404, 'NOT_FOUND'));
          }
          for (let i = 0; i < 30; i += 1) await Promise.resolve();
        });
      } finally {
        unsubscribe();
      }
      await settle();

      expectSafe(
        isGapHit,
        'Đối chứng: B bị từ chối hoặc ẩn ngay trước khi run() xử lý lỗi, lúc React chưa đóng hộp',
      );
      expectSafe(screen.queryByRole('dialog') === null, 'Hộp sửa B phải đóng');
      expect(countTextOccurrences('Máy chủ gặp sự cố. Vui lòng thử lại sau.')).toBe(1);
      expect(countTextOccurrences('Không tìm thấy dữ liệu yêu cầu.')).toBe(1);
      expect(countTextOccurrences('Phạm vi xem thư vừa thay đổi')).toBe(0);
      expect(countTextOccurrences('Thư B hộp còn mở')).toBe(0);
      expectSafe(
        screen.queryByTestId('email-header') === null,
        'Trang đã bị từ chối hoặc ẩn không được hiện lại nội dung B',
      );
      expect(detailBGets).toBe(mode === 'denied' ? 2 : 1);
      expect(putBodies.length).toBe(1);
    },
  );

  it.each(['missing', 'hashChanged'] as const)(
    'T05-48 (M28 screen, saving card, %s): while PUT B is in flight (not STALE_VERSION), fresh list withholds B reading & drops source cache with 0 extra GETs while keeping all 7 choices and note',
    async (variant) => {
      const putB = createDeferred<EmailReviewItemDto>();
      let putBStarted = false;
      let listCalls = 0;
      let sourceBGets = 0;

      const equipmentB = {
        id: 102,
        serial_no: 'SN-SAVING-M28',
        terminal_no: '00908828',
        equipment_type: 'I60XL',
        station: { id: 12, name: 'Trạm Lưu M28' },
      };
      const baseB = makeReviewItem({
        id: 502,
        subject: 'Tiêu đề nhạy cảm B đang lưu M28',
        reading_hash: REVIEW_HASH_2,
        reading: {
          reference_no: 'REF-SAVING-M28',
          equipment: equipmentB,
          fault_start_time: '2026-12-27T11:00:00+07:00',
          fault_description: 'Mô tả lỗi nhạy cảm B đang lưu M28',
          tower: 'RIGHT',
          tower_inferred: false,
          contact: {
            name: 'Liên Hệ Lưu M28',
            phone: '0900000828',
            source: 'EMAIL',
          },
          lifecycle: 'TAO_MOI',
        },
        review: {
          version: 1,
          stale: false,
          correct: allCorrect(),
          note: null,
          reviewed_by: { id: 8, full_name: 'Người Kiểm Lưu M28' },
          reviewed_at: '2026-12-27T12:00:00+07:00',
        },
      });
      const itemB: EmailReviewItemDto = {
        ...baseB,
        email: { ...baseB.email, received_at: '2026-12-27T11:28:00+07:00' },
      };
      const itemBHash3: EmailReviewItemDto = {
        ...itemB,
        reading_hash: REVIEW_HASH_3,
      };
      const receivedTimeB = formatUserDateTime('2026-12-27T11:28:00+07:00', '—');

      mockEmailReviewsApi({
        items: [itemB],
        handler: (req) => {
          if (req.method === 'GET' && req.path === '/emails/reviews') {
            if (req.query['status'] !== 'DONE') {
              return { total: 0, items: [] };
            }
            listCalls += 1;
            if (listCalls === 1) return { total: 1, items: [itemB] };
            return variant === 'missing'
              ? { total: 0, items: [] }
              : { total: 1, items: [itemBHash3] };
          }
          if (req.method === 'GET' && req.path === '/emails/502/source') {
            sourceBGets += 1;
            return DEFAULT_SOURCE;
          }
          if (req.method === 'PUT' && req.path === '/emails/502/review') {
            putBStarted = true;
            return putB.promise;
          }
          return NOT_HANDLED;
        },
      });

      const { queryClient } = renderEmailReviews();
      fireEvent.click(screen.getByTestId('review-tab-DONE'));
      await waitForCards([502]);

      // Open source on B so we also verify source leaves cache on withhold.
      fireEvent.click(cardScope(502).getByRole('button', { name: 'Xem thư gốc' }));
      await waitForSafe(
        () => cardScope(502).queryByTestId('email-source-content') !== null,
        'Khung thư gốc B phải mở trước khi danh sách đổi',
      );
      expect(sourceBGets).toBe(1);

      // Edit B and click Save -> card B is SAVING (NOT STALE_VERSION!).
      pickFieldAnswer(502, 'equipment', false);
      typeCardNote(502, 'Ghi chú B đang lưu M28');
      fireEvent.click(cardScope(502).getByRole('button', { name: 'Lưu' }));
      await waitForSafe(() => putBStarted, 'PUT B phải đang chạy');

      // Background list reload drops B or changes B reading_hash while PUT B is STILL hanging!
      void queryClient.refetchQueries({ queryKey: ['emailReviews', 'list'] });
      await waitForSafe(
        () =>
          listCalls === 2 &&
          countTextOccurrences('Nội dung thư đã ẩn', screen.getByTestId('review-card-502')) === 1,
        'Khi thẻ B đang lưu mà danh sách mới mất B hoặc đổi vân tay thì phải ẩn nội dung B ngay',
      );
      await settle();

      const cardB = screen.getByTestId('review-card-502');
      const pageText = document.body.textContent ?? '';
      for (const leaked of [
        'SN-SAVING-M28',
        '00908828',
        'Trạm Lưu M28',
        'Liên Hệ Lưu M28',
        '0900000828',
        'Tiêu đề nhạy cảm B đang lưu M28',
        receivedTimeB,
        'Người Kiểm Lưu M28',
        'REF-SAVING-M28',
        'Mô tả lỗi nhạy cảm B đang lưu M28',
        SOURCE_CANARY,
      ]) {
        expectSafe(
          !pageText.includes(leaked),
          'Thẻ B đang lưu bị ẩn không được còn nội dung thư, máy, trạm, liên hệ, tiêu đề, giờ hay người kiểm',
        );
      }

      for (const field of TEST_FIELDS) {
        const fieldBox = within(cardB).getByTestId(`review-field-502-${field}`);
        expectSafe(
          countTextOccurrences('—', fieldBox) === 1,
          'Cả bảy giá trị đọc trên thẻ B đang lưu phải thay bằng dấu gạch ngang',
        );
      }

      expectSafe(
        within(cardB).queryByRole('button', { name: 'Xem thư gốc' }) === null &&
          within(cardB).queryByRole('button', { name: 'Ẩn thư gốc' }) === null &&
          within(cardB).queryByTestId('email-source-content') === null,
        'Thẻ B đang lưu bị ẩn không được dựng nút hay khung thư gốc',
      );
      await waitForSafe(
        () =>
          queryClient.getQueryCache().find({ queryKey: mailboxKeys.source(ME_ID, 502) }) ===
          undefined,
        'Thư gốc B phải rời cache khi thẻ B đang lưu bị ẩn',
      );
      expect(sourceBGets).toBe(1);

      expectCardState(502, {
        answers: allCorrect('equipment'),
        note: 'Ghi chú B đang lưu M28',
        locked: true,
        saveDisabled: true,
      });

      // Clean up pending PUT.
      putB.reject(apiError(500, 'INTERNAL_ERROR'));
      await settle();
    },
  );

  describe('E-12: 403 đã nhận luôn thu hồi, đúng lượt và đúng phiên', () => {
    const DENIED_TEXT = 'Bạn không có quyền thực hiện thao tác này.';
    const GET_PATHS = {
      source: '/emails/501/source',
      list: '/emails/reviews',
      summary: '/emails/reviews/summary',
    } as const;
    type GetKind = keyof typeof GET_PATHS;
    const GET_KINDS = ['source', 'list', 'summary'] as const;

    /** Màn có thẻ A, B. PUT A treo, PUT B trả 404 (thư B mất). Mọi GET khác chạy thường. */
    async function openPage() {
      const putA = createDeferred<never>();
      const items = [
        makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 }),
        makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 }),
      ];
      const held = new Map<string, ReturnType<typeof createDeferred<never>>>();
      const taken = new Set<string>();
      const api = mockEmailReviewsApi({
        items,
        handler: (req) => {
          if (req.method === 'PUT') {
            if (req.path === '/emails/501/review') return putA.promise;
            items.splice(1, 1);
            return Promise.reject(apiError(404, 'NOT_FOUND'));
          }
          const next = held.get(req.path);
          if (next === undefined) return NOT_HANDLED;
          held.delete(req.path);
          taken.add(req.path);
          return next.promise;
        },
      });
      const page = renderEmailReviews();
      await waitForCards([501, 502]);
      seedMailboxAndEquipmentCaches(page.queryClient);

      /** Mọi sự kiện thu hồi màn từ lúc mở, so cả lỗi có đúng là lỗi vừa nhận không. */
      const denials: string[] = [];
      let sentError: unknown;
      const stopListening = subscribeReviewAccess(({ type, userId, error }) => {
        const isSent = error === sentError ? 'đúng lỗi vừa nhận' : 'lỗi khác';
        denials.push(`${type} ${userId}: ${isSent} ${error.status} ${error.code}`);
      });
      onTestFinished(stopListening);
      const save = async (id: number) => {
        const sent = api.puts().length;
        fireEvent.click(cardScope(id).getByRole('button', { name: 'Đánh dấu đúng hết' }));
        fireEvent.click(cardScope(id).getByRole('button', { name: 'Lưu' }));
        await waitForSafe(() => api.puts().length === sent + 1, 'PUT phải đã gửi');
      };
      return {
        ...page,
        api,
        denials,
        /** Mở một GET thật của loại này và giữ lại. Trả về lệnh cho nó nhận 403. */
        holdGet: async (kind: GetKind) => {
          const get = createDeferred<never>();
          const path = GET_PATHS[kind];
          taken.delete(path);
          held.set(path, get);
          if (kind === 'source') {
            fireEvent.click(cardScope(501).getByRole('button', { name: 'Xem thư gốc' }));
          } else {
            const query = page.queryClient.getQueryCache().find({
              queryKey: ['emailReviews', kind],
              exact: false,
              type: 'active',
            })!;
            refetchInBackground(page.queryClient, query.queryKey);
          }
          await waitForSafe(() => taken.has(path), 'GET cần giữ phải đang chạy');
          return () => {
            sentError = apiError(403, 'FORBIDDEN');
            get.reject(sentError);
          };
        },
        startPutA: () => save(501),
        rejectPutA: (status: 403 | 404) => {
          sentError = apiError(status, status === 403 ? 'FORBIDDEN' : 'NOT_FOUND');
          putA.reject(sentError);
        },
        loseB: async () => {
          await save(502);
          await waitForCards([501]);
          await settle();
        },
        retry: () => fireEvent.click(screen.getByRole('button', { name: 'Thử lại' })),
      };
    }
    const deniedCount = () => countTextOccurrences(DENIED_TEXT);
    const DENIED_BY_SENT_ERROR = 'denied 5: đúng lỗi vừa nhận 403 FORBIDDEN';

    it('thư gốc A nhận 403 cùng nhịp với PUT A 404: màn bị thu hồi, mọi cache sạch', async () => {
      const page = await openPage();
      const reject403 = await page.holdGet('source');
      await page.startPutA();
      const mark = page.api.mark();
      // 403 về trước khi lượt gỡ thư A hủy và gỡ truy vấn, truy vấn chưa kịp xử lý.
      const unsub = subscribeMailHidden(reject403);
      try {
        page.rejectPutA(404);
        await waitForSafe(() => deniedCount() === 1, 'Cả màn phải bị thu hồi');
      } finally {
        unsub();
      }
      await settle();
      expect(deniedCount()).toBe(1);
      expect(page.denials).toEqual([DENIED_BY_SENT_ERROR]);
      expectExactIdSet(cardIds(), [], 'Không còn thẻ nào');
      expectNoSensitiveTextOnScreen();
      expectUserCachesClean(page.queryClient);
      expectExactRequestsSince(
        page.api.requests,
        mark,
        [listReq(), summaryReq()],
        'Chỉ có hai GET của lượt gỡ thư A',
      );
    });

    it.each(GET_KINDS)(
      'rời màn trước khi GET %s nhận 403: mọi cache vẫn sạch, 0 GET',
      async (kind) => {
        const { queryClient, api, router, denials, holdGet } = await openPage();
        const reject403 = await holdGet(kind);
        act(() => router().navigate('/tai-khoan'));
        await waitForSafe(() => router().pathname === '/tai-khoan', 'Phải rời được màn');
        await settle();
        expectSafe(
          queryClient.getQueryData(mailboxKeys.detail(ME_ID, 501)) !== undefined,
          'Đối chứng: rời màn chưa dọn cache thư',
        );
        const mark = api.mark();
        reject403();
        await settle();
        expect(denials).toEqual([DENIED_BY_SENT_ERROR]);
        expectUserCachesClean(queryClient);
        expectExactRequestsSince(api.requests, mark, [], 'Không được GET gì sau khi thu hồi');
      },
    );

    it.each(GET_KINDS)('phạm vi phiên đã đổi thì 403 của GET %s không dọn gì', async (kind) => {
      const { queryClient, session, api, denials, holdGet } = await openPage();
      const reject403 = await holdGet(kind);
      /** Toàn bộ dữ liệu trong cache: khóa, bản dữ liệu, lúc ghi, số lần ghi. */
      const readAll = () =>
        structuredClone(
          queryClient
            .getQueryCache()
            .getAll()
            .map(({ queryKey, state }) => ({
              queryKey,
              data: state.data,
              dataUpdatedAt: state.dataUpdatedAt,
              dataUpdateCount: state.dataUpdateCount,
            })),
        );
      const before = readAll();
      expect(before.filter(({ data }) => data !== undefined).length).toBe(6);
      const mark = api.mark();
      session.bumpScopeGeneration();
      reject403();
      await settle();
      expect(denials).toEqual([]);
      expectSafeEqual(readAll(), before, 'Cache của phiên mới phải còn nguyên');
      expectExactRequestsSince(api.requests, mark, [], 'Không được GET gì');
    });

    it.each(GET_KINDS)(
      '403 của GET %s thuộc lượt cũ về sau khi thử lại thì không khóa màn, 403 của chính GET đó ở lượt mới thì khóa',
      async (kind) => {
        const page = await openPage();
        const rejectOld403 = await page.holdGet(kind);
        await page.startPutA();
        page.rejectPutA(403);
        await waitForSafe(() => deniedCount() === 1, 'PUT A 403 phải thu hồi màn');
        expect(page.denials).toEqual([DENIED_BY_SENT_ERROR]);
        page.retry();
        await waitForCards([501, 502]);
        await settle();
        const mark = page.api.mark();

        rejectOld403();
        await settle();
        expect(deniedCount()).toBe(0);
        expect(page.denials.length).toBe(1);
        expectExactIdSet(cardIds(), [501, 502], 'Lượt vừa thử lại phải còn đủ thẻ');
        expectExactRequestsSince(page.api.requests, mark, [], '403 cũ không được gây GET');

        const rejectNew403 = await page.holdGet(kind);
        rejectNew403();
        await waitForSafe(() => deniedCount() === 1, 'Đối chứng: 403 của lượt mới phải khóa');
        await settle();
        expect(page.denials).toEqual([DENIED_BY_SENT_ERROR, DENIED_BY_SENT_ERROR]);
        expectUserCachesClean(page.queryClient);
      },
    );

    it.each(GET_KINDS)(
      'đã có một lần 404 rồi GET %s mới nhận 403: vẫn thu hồi đúng một lần, thử lại rồi 403 nữa thì thu hồi lần nữa',
      async (kind) => {
        const page = await openPage();
        await page.loseB();
        const { mails, denied } = getRevocations(ME_ID);
        // Đối chứng: 404 chỉ tăng `mails`. GET dưới đây bắt đầu khi hai dấu đang lệch nhau.
        expect([mails > denied, page.denials]).toEqual([true, []]);
        seedMailboxAndEquipmentCaches(page.queryClient);

        const reject403 = await page.holdGet(kind);
        const mark = page.api.mark();
        reject403();
        await waitForSafe(() => deniedCount() === 1, '403 phải thu hồi màn');
        await settle();
        expect(page.denials).toEqual([DENIED_BY_SENT_ERROR]);
        expectExactIdSet(cardIds(), [], 'Không còn thẻ nào');
        expectNoSensitiveTextOnScreen();
        expectUserCachesClean(page.queryClient);
        expectExactRequestsSince(page.api.requests, mark, [], 'Thu hồi xong không GET gì');

        page.retry();
        await waitForCards([501]);
        await settle();
        const rejectAgain = await page.holdGet(kind);
        rejectAgain();
        await waitForSafe(() => deniedCount() === 1, '403 sau khi thử lại phải thu hồi lần nữa');
        await settle();
        expect(page.denials).toEqual([DENIED_BY_SENT_ERROR, DENIED_BY_SENT_ERROR]);
        expectUserCachesClean(page.queryClient);
      },
    );
  });

  describe('E-13 (màn): PUT A 403 khi đang ở màn thư khác', () => {
    const get = (path: string, query: Record<string, unknown> = {}): ExpectedRequest => ({
      method: 'GET',
      path,
      query,
      body: {},
    });

    /** Bản trả về của từng lượt GET. Mỗi khóa, mỗi lượt một tiêu đề hoặc số đếm riêng. */
    const replyOf = (name: string, round: number): unknown => {
      if (name === 'queueAlert') {
        return {
          waiting: 10 + round,
          over_count: false,
          longest_wait_ms: 60_000,
          over_wait: false,
          max_waiting: 10,
          wait_minutes: 15,
        };
      }
      const mail = makeQueued({ id: 502, subject: `${REVIEW_CANARY_SUBJECT} ${name}#${round}` });
      return name === 'detail' ? mail : { total: 1, items: [mail] };
    };
    const nameOf = (path: string, query: Record<string, unknown>) => {
      switch (path) {
        case '/emails':
          return 'list';
        case '/emails/502':
          return 'detail';
        case '/emails/queue/alert':
          return 'queueAlert';
        default:
          return query['handled'] === true ? 'queue đã xử lý' : 'queue chưa xử lý';
      }
    };
    const NAMES = ['list', 'detail', 'queueAlert', 'queue đã xử lý', 'queue chưa xử lý'];

    it.each([
      {
        label: 'EM-01 hộp thư',
        path: '/hop-thu',
        table: { list: 'trống' },
        sent: [get('/emails', { page: 1, page_size: 50 })],
      },
      {
        label: 'EM-02 hàng đợi',
        path: '/hang-doi-thu',
        table: { 'queue chưa xử lý': 'trống', 'queue đã xử lý': 'trống', queueAlert: 'trống' },
        sent: [
          get('/emails/queue', { handled: false, page: 1, page_size: 50 }),
          get('/emails/queue', { handled: true, page: 1, page_size: 1 }),
          get('/emails/queue/alert'),
        ],
      },
      {
        label: 'chi tiết thư B',
        path: '/hop-thu/502',
        table: { detail: 'trống' },
        sent: [get('/emails/502')],
      },
    ])(
      'đang ở $label, mọi GET cũ đã xong ở mạng, GET mới lỗi 500: màn, cache và observer sạch',
      async ({ path, table, sent }) => {
        const putA = createDeferred<never>();
        const rounds = new Map<string, number>();
        const api = mockEmailReviewsApi({
          items: [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 })],
          handler: (req) => {
            if (req.method === 'PUT') return putA.promise;
            if (req.path === '/me/preferences') {
              return { screen_code: 'EM-01', columns_json: null, filters_json: null };
            }
            if (!req.path.startsWith('/emails') || req.path.startsWith('/emails/reviews')) {
              return NOT_HANDLED;
            }
            const name = nameOf(req.path, req.query);
            const round = (rounds.get(name) ?? 0) + 1;
            rounds.set(name, round);
            return round > 2
              ? Promise.reject(apiError(500, 'INTERNAL_ERROR'))
              : replyOf(name, round);
          },
        });
        const { queryClient, router } = renderEmailReviews({ realMailboxRoutes: true });
        await waitForCards([501]);
        fireEvent.click(cardScope(501).getByRole('button', { name: 'Đánh dấu đúng hết' }));
        fireEvent.click(cardScope(501).getByRole('button', { name: 'Lưu' }));
        await waitForSafe(() => api.puts().length === 1, 'PUT A phải đã gửi');
        act(() => router().navigate(path));
        await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Rời màn phải mở hộp hỏi');
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ' }));
        await waitForSafe(
          () => screenTexts().some((text) => text.includes(REVIEW_CANARY_SUBJECT)),
          'Đối chứng: màn phải đang hiện thư B',
        );
        await settle();

        const labelOf = createLabeler(
          Object.fromEntries(
            NAMES.flatMap((name) =>
              [1, 2].map((round) => [`${name}#${round}`, replyOf(name, round)]),
            ),
          ),
        );
        const keys = Object.fromEntries(
          queryClient
            .getQueryCache()
            .findAll({ queryKey: ['mailbox'], type: 'active' })
            .map(({ queryKey }) => {
              const [, kind, , query] = queryKey;
              const isHandled = (query as { handled?: boolean } | null)?.handled === true;
              const name = isHandled ? 'queue đã xử lý' : 'queue chưa xử lý';
              return [kind === 'queue' ? name : String(kind), queryKey];
            }),
        );
        const late = await holdLateGets(queryClient, keys, labelOf);
        const mark = api.mark();

        const read = createDeferred<unknown>();
        const unsub = subscribeReviewAccess(() => {
          // Ghi và đọc ngay sau khi lượt thu hồi chạy xong, trước khi màn dựng lại.
          void Promise.resolve()
            .then(() => {
              late.release();
              return { cache: late.cache(), observers: late.observers() };
            })
            .then(read.resolve, read.reject);
        });
        try {
          await act(async () => {
            putA.reject(apiError(403, 'FORBIDDEN'));
            expect(await read.promise).toEqual({ cache: table, observers: table });
          });
        } finally {
          unsub();
        }
        await settle();

        late.expectLateWritten();
        expect({ cache: late.cache(), observers: late.observers() }).toEqual({
          cache: table,
          observers: table,
        });
        expectNoSensitiveTextOnScreen();
        expectUserCachesClean(queryClient);
        expectRequestSet(api.since(mark), sent, 'Phải GET lại đúng các khóa của màn đang mở');
      },
    );
  });

  describe('K3: mất quyền xem thư ở màn khác khi EM-03 đang mở, thẻ B đang lưu hoặc xung đột', () => {
    const TITLE_B = `${REVIEW_CANARY_SUBJECT} #502`;
    const RECEIVED_AT = '20/12/2026 09:30';
    /** Bảy giá trị máy đọc của B, viết cứng. */
    const READING_B: Record<(typeof TEST_FIELDS)[number], string> = {
      reference_no: 'INC000000000502',
      equipment: '00900001 · SN-0101 (Trạm Mẫu)',
      fault_start_time: '20/12/2026 09:15',
      fault_description: 'Lỗi đầu đọc thẻ mẫu',
      tower: 'Trái',
      contact: `${REVIEW_CANARY_NAME} — ${REVIEW_CANARY_PHONE} (từ thư)`,
      lifecycle: 'Tạo ticket mới',
    };
    const NOTE = 'Nháp phải còn';
    type BState = 'đang lưu' | 'xung đột' | 'chưa chỉnh sửa';
    const B_STATES = ['đang lưu', 'xung đột'] as const;

    /** Gửi lệnh ở thư A trên trang chi tiết rồi sang EM-03. `rejectCommand`: lệnh đó nhận 403. */
    async function openAfterCommandOnA(items: EmailReviewItemDto[], handler: CustomerHandler) {
      const command = createDeferred<never>();
      const api = mockEmailReviewsApi({
        items,
        handler: (req, serve) => {
          if (req.path === '/emails/501') return makeQueued({ id: 501, subject: 'Thư A' });
          if (req.path === '/emails/501/reprocess') return command.promise;
          return handler(req, serve);
        },
      });
      const page = renderEmailReviews({ initialPath: '/hop-thu/501', realMailboxRoutes: true });
      await waitForSafe(
        () => screen.queryByRole('button', { name: 'Chạy lại' }) !== null,
        'Trang thư A phải mở',
      );
      fireEvent.click(screen.getByRole('button', { name: 'Chạy lại' }));
      await waitForSafe(
        () => api.requests.some(({ path }) => path === '/emails/501/reprocess'),
        'Lệnh ở A phải đã gửi',
      );
      act(() => page.router().navigate('/kiem-tra-doc-thu'));
      const rejectCommand = async () => {
        await act(async () => {
          command.reject(apiError(403, 'FORBIDDEN'));
          await Promise.resolve();
        });
        await settle();
      };
      return { ...page, api, rejectCommand };
    }

    /** Có lệnh đang chờ ở A, đưa thẻ B vào trạng thái cần kiểm. */
    async function openWithB(bState: BState) {
      const putB = createDeferred<never>();
      const itemB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 });
      let nextList: (() => unknown) | null = null;
      let nextSource: (() => unknown) | null = null;
      let nextPut: (() => unknown) | null = null;
      const page = await openAfterCommandOnA([itemB], (req) => {
        if (req.path === '/emails/502/source' && nextSource !== null) return nextSource();
        if (req.method === 'PUT' && nextPut !== null) return nextPut();
        if (req.method === 'PUT') {
          return bState === 'đang lưu'
            ? putB.promise
            : Promise.reject(apiError(409, 'STALE_VERSION', { current_version: 2 }));
        }
        if (req.path === '/emails/reviews' && nextList !== null) return nextList();
        return NOT_HANDLED;
      });
      const { api } = page;
      await waitForCards([502]);
      if (bState !== 'chưa chỉnh sửa') {
        fireEvent.click(cardScope(502).getByRole('button', { name: 'Đánh dấu đúng hết' }));
        pickFieldAnswer(502, 'tower', false);
        typeCardNote(502, NOTE);
        fireEvent.click(cardScope(502).getByRole('button', { name: 'Lưu' }));
        await waitForSafe(
          () =>
            cardScope(502).queryByRole('button', {
              name: bState === 'đang lưu' ? 'Đang lưu...' : 'Tải bản mới',
            }) !== null,
          'Thẻ B phải vào đúng trạng thái',
        );
      }
      await settle();
      expectShown(bState);
      const mark = api.mark();
      return {
        ...page,
        itemB,
        putB,
        serveNextList: (reply: () => unknown) => {
          nextList = reply;
        },
        serveNextSource: (reply: () => unknown) => {
          nextSource = reply;
        },
        serveNextPut: (reply: () => unknown) => {
          nextPut = reply;
        },
        sent: () => api.since(mark).map(({ method, path }) => `${method} ${path}`),
      };
    }

    const reviewedB = (version: number, reviewer = 'Người Kiểm Mẫu') =>
      makeReviewItem({
        id: 502,
        reading_hash: REVIEW_HASH_2,
        review: {
          version,
          stale: false,
          correct: allCorrect(),
          note: null,
          reviewed_by: { id: 8, full_name: reviewer },
          reviewed_at: '2026-12-27T12:00:00+07:00',
        },
      });

    /** Tab Đã kiểm, B ở bản 1, có lệnh đang chờ ở A. Máy chủ còn trả bản 1 cho tới khi ca đổi danh sách. */
    async function openAtDone(replyPut: () => unknown) {
      let replyList: () => unknown = () => ({ total: 1, items: [reviewedB(1)] });
      const page = await openAfterCommandOnA([], (req) => {
        if (req.method === 'PUT') return replyPut();
        return req.path === '/emails/reviews' && req.query['status'] === 'DONE'
          ? replyList()
          : NOT_HANDLED;
      });
      await waitForSafe(() => screen.queryByTestId('review-tab-DONE') !== null, 'EM-03 phải mở');
      fireEvent.click(screen.getByTestId('review-tab-DONE'));
      await waitForCards([502]);
      pickFieldAnswer(502, 'tower', false);
      fireEvent.click(cardScope(502).getByRole('button', { name: 'Lưu' }));
      await waitForSafe(() => page.api.puts().length === 1, 'PUT phải đã gửi');
      await settle();
      expect(countTextOccurrences(TITLE_B)).toBe(1);
      return {
        ...page,
        serveList: (reply: () => unknown) => {
          replyList = reply;
        },
        doneGets: () =>
          page.api.listGets().filter(({ query }) => query['status'] === 'DONE').length,
      };
    }

    const fieldText = (field: (typeof TEST_FIELDS)[number]) =>
      screen.getByTestId(`review-field-502-${field}`).textContent ?? '';

    function expectDraftKept(bState: BState) {
      expectExactIdSet(cardIds(), [502], 'Thẻ B phải còn');
      const isTouched = bState !== 'chưa chỉnh sửa';
      expectCardState(502, {
        answers: isTouched ? allCorrect('tower') : allNullAnswers(),
        note: isTouched ? NOTE : '',
        locked: isTouched,
        saveDisabled: isTouched,
        hasConflict: bState === 'xung đột',
      });
    }

    function expectShown(bState: BState) {
      const card = screen.getByTestId('review-card-502');
      expect([
        countTextOccurrences(TITLE_B, card),
        countTextOccurrences(RECEIVED_AT, card),
        countTextOccurrences('Nội dung thư đã ẩn', card),
      ]).toEqual([1, 1, 0]);
      for (const field of TEST_FIELDS) {
        expectSafe(fieldText(field).includes(READING_B[field]), 'Cả bảy trường phải hiện giá trị');
      }
      expectDraftKept(bState);
    }

    const NEW_TITLE = 'Tiêu đề đã đổi #502';
    const NEW_RECEIVED_AT = '21/12/2026 11:45';
    /** Bảy giá trị máy đọc của `moveReviewItem`, viết cứng. */
    const MOVED_READING: typeof READING_B = {
      ...READING_B,
      equipment: '00900002 · SN-0202 (Trạm Mới)',
    };
    const STALE_TEXTS = [TITLE_B, RECEIVED_AT, '00900001', 'SN-0101', 'Trạm Mẫu'];

    function expectNoStaleText() {
      const texts = screenTexts();
      for (const stale of STALE_TEXTS) {
        expectSafe(
          texts.every((text) => !text.includes(stale)),
          'Không được còn tiêu đề, giờ nhận, máy, trạm cũ',
        );
      }
    }

    /** Đủ bảy trường với giá trị mới, không nơi nào trên màn còn giá trị cũ. */
    function expectMovedShown() {
      expectExactIdSet(cardIds(), [502], 'Thẻ B phải còn');
      const card = screen.getByTestId('review-card-502');
      expect([
        countTextOccurrences(NEW_TITLE, card),
        countTextOccurrences(NEW_RECEIVED_AT, card),
        countTextOccurrences('Nội dung thư đã ẩn', card),
      ]).toEqual([1, 1, 0]);
      for (const field of TEST_FIELDS) {
        expectSafe(
          fieldText(field).includes(MOVED_READING[field]),
          'Cả bảy trường phải hiện giá trị mới',
        );
      }
      expectNoStaleText();
    }

    /** Theo dõi mọi lần màn đổi: có lúc nào hiện lại nội dung cũ không. */
    function watchStaleText(): () => boolean {
      let hasShown = false;
      const observer = new MutationObserver(() => {
        const text = document.body.textContent ?? '';
        hasShown ||= STALE_TEXTS.some((stale) => text.includes(stale));
      });
      observer.observe(document.body, { subtree: true, childList: true, characterData: true });
      onTestFinished(() => observer.disconnect());
      return () => hasShown;
    }

    function expectContentWithheld() {
      const texts = screenTexts();
      for (const secret of [TITLE_B, RECEIVED_AT, ...Object.values(READING_B)]) {
        // `Trái` cũng là một phần chữ tĩnh, nên trường tháp kiểm bằng dấu gạch ở dưới.
        if (secret === READING_B.tower) continue;
        expectSafe(
          texts.every((text) => !text.includes(secret)),
          'Không được còn nội dung thư B trên màn',
        );
      }
      const card = screen.getByTestId('review-card-502');
      expect(countTextOccurrences('Nội dung thư đã ẩn', card)).toBe(1);
      for (const field of TEST_FIELDS) {
        expectSafe(
          fieldText(field).includes('—') && !fieldText(field).includes(READING_B[field]),
          'Cả bảy trường phải thay bằng dấu gạch',
        );
      }
    }

    function expectWithheld(bState: BState) {
      expectContentWithheld();
      expectDraftKept(bState);
    }

    const RELOADED = ['GET /emails/reviews', 'GET /emails/reviews/summary'];

    describe.each(B_STATES)('B %s', (bState) => {
      it('GET danh sách mới còn chờ thì che, về có B cùng vân tay, khác trạm, giờ nhận, tiêu đề: hiện đủ bản mới, nháp còn nguyên, lưu tiếp được', async () => {
        const page = await openWithB(bState);
        const list = createDeferred<unknown>();
        page.serveNextList(() => list.promise);
        await page.rejectCommand();
        expectWithheld(bState);
        list.resolve({ total: 1, items: [moveReviewItem(page.itemB)] });
        await settle();
        expectMovedShown();
        expectDraftKept(bState);
        expect(page.sent().toSorted()).toEqual(RELOADED);

        page.serveNextPut(() => Promise.reject(apiError(500, 'INTERNAL_ERROR')));
        if (bState === 'đang lưu') {
          await act(async () => {
            page.putB.reject(apiError(500, 'INTERNAL_ERROR'));
            await Promise.resolve();
          });
          await settle();
          expectMovedShown();
        } else {
          fireEvent.click(cardScope(502).getByRole('button', { name: 'Tải bản mới' }));
          await settle();
          expectMovedShown();
          fireEvent.click(cardScope(502).getByRole('button', { name: 'Đánh dấu đúng hết' }));
          pickFieldAnswer(502, 'tower', false);
          typeCardNote(502, NOTE);
        }
        const sent = page.api.puts().length;
        fireEvent.click(cardScope(502).getByRole('button', { name: 'Lưu' }));
        await waitForSafe(() => page.api.puts().length === sent + 1, 'PUT mới phải đã gửi');
        expectSafeEqual(
          page.api.puts().at(-1)!.body,
          {
            reading_hash: REVIEW_HASH_2,
            base_version: 0,
            correct: allCorrect('tower'),
            note: NOTE,
          },
          'PUT phải mang đúng nháp, phiên bản gốc và vân tay',
        );
        await settle();
      });

      it('GET danh sách mới lỗi 500: vẫn che, nháp còn nguyên', async () => {
        const page = await openWithB(bState);
        page.serveNextList(() => Promise.reject(apiError(500, 'INTERNAL_ERROR')));
        await page.rejectCommand();
        expectWithheld(bState);
        expect(page.sent().toSorted()).toEqual(RELOADED);
      });

      it('GET danh sách mới về không có B: vẫn che, nháp còn nguyên', async () => {
        const page = await openWithB(bState);
        page.serveNextList(() => ({ total: 0, items: [] }));
        await page.rejectCommand();
        expectWithheld(bState);
        expect(page.sent().toSorted()).toEqual(RELOADED);
      });

      it('forbidMails khi EM-03 đang mở: che ngay, nháp còn nguyên', async () => {
        const page = await openWithB(bState);
        page.serveNextList(() => new Promise(() => undefined));
        act(() => void mailboxQueries.forbidMails(page.queryClient, ME_ID));
        await settle();
        expectWithheld(bState);
        expect(page.sent().toSorted()).toEqual(RELOADED);
      });

      it('dữ liệu của người khác bị dọn thì thẻ B vẫn hiện, 0 GET', async () => {
        const page = await openWithB(bState);
        act(() => evictReviews(page.queryClient, ME_ID + 1));
        await settle();
        expectShown(bState);
        expect(page.sent()).toEqual([]);
      });
    });

    it.each([
      { label: 'thẻ chưa đụng tới', isConflict: false },
      { label: 'thẻ đang xung đột', isConflict: true },
    ])(
      '$label đang mở thư gốc, tùy chọn cũ của khung được áp lại ngay sau khi mất quyền: 0 GET thư gốc; danh sách mới có thư đó thì đọc lại một lần',
      async ({ isConflict }) => {
        const itemB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 });
        const list = createDeferred<unknown>();
        let isRevoked = false;
        const api = mockEmailReviewsApi({
          items: [itemB],
          handler: (req) => {
            if (req.method === 'PUT') {
              return Promise.reject(apiError(409, 'STALE_VERSION', { current_version: 2 }));
            }
            return req.path === '/emails/reviews' && isRevoked ? list.promise : NOT_HANDLED;
          },
        });
        const { queryClient } = renderEmailReviews();
        await waitForCards([502]);
        if (isConflict) {
          fireEvent.click(cardScope(502).getByRole('button', { name: 'Đánh dấu đúng hết' }));
          fireEvent.click(cardScope(502).getByRole('button', { name: 'Lưu' }));
          await waitForSafe(
            () => cardScope(502).queryByRole('button', { name: 'Tải bản mới' }) !== null,
            'Thẻ B phải xung đột',
          );
        }
        fireEvent.click(cardScope(502).getByRole('button', { name: 'Xem thư gốc' }));
        await waitForSafe(() => countTextOccurrences(SOURCE_CANARY) === 1, 'Thư gốc phải hiện');
        await settle();
        const sourceKey = mailboxKeys.source(ME_ID, 502);
        const observer = queryClient.getQueryCache().find({ queryKey: sourceKey })!.observers[0]!;
        const { options } = observer;
        expect(options.enabled).toBe(true);
        const mark = api.mark();
        const sourceGets = () =>
          api.since(mark).filter(({ path }) => path === '/emails/502/source').length;
        isRevoked = true;
        act(() => {
          mailboxQueries.forbidMails(queryClient, ME_ID);
          observer.setOptions(options);
        });
        await settle();
        expect(sourceGets()).toBe(0);
        expect(countTextOccurrences(SOURCE_CANARY)).toBe(0);
        list.resolve({ total: 1, items: [itemB] });
        await waitForSafe(() => countTextOccurrences(SOURCE_CANARY) === 1, 'Khung phải tự đọc lại');
        await settle();
        expect(sourceGets()).toBe(1);
      },
    );

    describe('thư gốc của B đã nhận 404', () => {
      async function openDeniedSource(bState: BState = 'xung đột') {
        const page = await openWithB(bState);
        page.serveNextSource(() => Promise.reject(apiError(404, 'NOT_FOUND')));
        fireEvent.click(cardScope(502).getByRole('button', { name: 'Xem thư gốc' }));
        await waitForSafe(
          () => cardScope(502).queryByRole('button', { name: 'Thử lại' }) !== null,
          'Khung thư gốc phải báo lỗi',
        );
        await settle();
        const sourceGets = () =>
          page.api.requests.filter(({ path }) => path === '/emails/502/source').length;
        expect(sourceGets()).toBe(1);
        page.serveNextSource(() => NOT_HANDLED);
        return { ...page, sourceGets };
      }

      it('thẻ bị che rồi hết che: khung hiện lỗi cũ, 0 GET; bấm thử lại thì đúng một GET', async () => {
        const page = await openDeniedSource();
        const list = createDeferred<unknown>();
        page.serveNextList(() => list.promise);
        await page.rejectCommand();
        expectWithheld('xung đột');
        expect(cardScope(502).queryByRole('button', { name: 'Thử lại' })).toBeNull();
        list.resolve({ total: 1, items: [page.itemB] });
        await settle();
        expectShown('xung đột');
        expect(cardScope(502).queryAllByRole('button', { name: 'Thử lại' }).length).toBe(1);
        expect(page.sourceGets()).toBe(1);

        fireEvent.click(cardScope(502).getByRole('button', { name: 'Thử lại' }));
        await waitForSafe(() => countTextOccurrences(SOURCE_CANARY) === 1, 'Thư gốc phải hiện');
        await settle();
        expect(page.sourceGets()).toBe(2);
      });

      it.each(['xung đột', 'chưa chỉnh sửa'] as const)(
        'B %s, mất quyền, danh sách lỗi 500 rồi tải lại được: khung hiện lỗi cũ, 0 GET; bấm thử lại thì đúng một GET',
        async (bState) => {
          const page = await openDeniedSource(bState);
          page.serveNextList(() => Promise.reject(apiError(500, 'INTERNAL_ERROR')));
          await page.rejectCommand();
          if (bState === 'xung đột') {
            expectWithheld(bState);
          } else {
            expectExactIdSet(cardIds(), [], 'Danh sách lỗi thì không còn thẻ chưa chỉnh sửa');
          }
          expect(page.sourceGets()).toBe(1);

          // Chỉ còn nút thử lại của danh sách.
          page.serveNextList(() => ({ total: 1, items: [page.itemB] }));
          fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
          await waitForSafe(
            () => cardIds().length === 1 && countTextOccurrences(TITLE_B) === 1,
            'Thẻ B phải hiện lại',
          );
          await settle();
          expectShown(bState);
          expect(cardScope(502).queryAllByRole('button', { name: 'Thử lại' }).length).toBe(1);
          expect([page.sourceGets(), countTextOccurrences(SOURCE_CANARY)]).toEqual([1, 0]);

          fireEvent.click(cardScope(502).getByRole('button', { name: 'Thử lại' }));
          await waitForSafe(() => countTextOccurrences(SOURCE_CANARY) === 1, 'Thư gốc phải hiện');
          await settle();
          expect(page.sourceGets()).toBe(2);
        },
      );

      it('người dùng tự đóng rồi mở lại: đúng một GET', async () => {
        const page = await openDeniedSource();
        fireEvent.click(cardScope(502).getByRole('button', { name: 'Ẩn thư gốc' }));
        await settle();
        fireEvent.click(cardScope(502).getByRole('button', { name: 'Xem thư gốc' }));
        await waitForSafe(() => countTextOccurrences(SOURCE_CANARY) === 1, 'Thư gốc phải hiện');
        await settle();
        expect(page.sourceGets()).toBe(2);
      });
    });

    it('thư vừa lưu ở tab đã kiểm, danh sách mới trả bản cũ hơn, cùng vân tay, khác trạm: hiện nội dung mới, lưu tiếp đúng phiên bản', async () => {
      let replyPut: () => unknown = () => reviewedB(2);
      const page = await openAtDone(() => replyPut());
      page.serveList(() => ({ total: 1, items: [moveReviewItem(reviewedB(1))] }));
      await page.rejectCommand();
      expectMovedShown();

      replyPut = () => Promise.reject(apiError(500, 'INTERNAL_ERROR'));
      pickFieldAnswer(502, 'contact', false);
      fireEvent.click(cardScope(502).getByRole('button', { name: 'Lưu' }));
      await waitForSafe(() => page.api.puts().length === 2, 'PUT thứ hai phải đã gửi');
      expectSafeEqual(
        page.api.puts()[1]!.body,
        {
          reading_hash: REVIEW_HASH_2,
          base_version: 2,
          correct: allCorrect('contact'),
          note: null,
        },
        'PUT phải dựa trên bản vừa lưu',
      );
      await settle();
      expectMovedShown();
    });

    describe('PUT của B về muộn, sau khi mất quyền và danh sách mới đã về', () => {
      /** B đang lưu → A nhận 403 → danh sách mới → PUT thành công với nội dung cũ, GET kế tiếp còn treo. */
      async function finishLate(reloaded: EmailReviewItemDto, expectReloaded: () => void) {
        const put = createDeferred<EmailReviewItemDto>();
        const page = await openAtDone(() => put.promise);
        page.serveList(() => ({ total: 1, items: [reloaded] }));
        await page.rejectCommand();
        const hasShownStale = watchStaleText();
        expectReloaded();
        expect(page.doneGets()).toBe(2);
        const list = createDeferred<unknown>();
        page.serveList(() => list.promise);
        await act(async () => {
          put.resolve(reviewedB(2, 'Người Lưu Mẫu'));
          await Promise.resolve();
        });
        await settle();
        expect(page.doneGets()).toBe(3);
        return { ...page, list, hasShownStale };
      }

      it('danh sách xác nhận cùng vân tay, khác trạm: luôn hiện trạm mới, phần kiểm là bản vừa lưu, cả khi GET kế tiếp lỗi 500', async () => {
        const page = await finishLate(moveReviewItem(reviewedB(1)), expectMovedShown);
        const expectSavedShown = () => {
          expectMovedShown();
          expect([
            countTextOccurrences('Đã kiểm bởi Người Lưu Mẫu'),
            countTextOccurrences('Đã kiểm bởi Người Kiểm Mẫu'),
          ]).toEqual([1, 0]);
          expectCardState(502, {
            answers: allCorrect(),
            note: '',
            locked: false,
            saveDisabled: true,
            hasConflict: false,
          });
        };
        expectSavedShown();
        await act(async () => {
          page.list.reject(apiError(500, 'INTERNAL_ERROR'));
          await Promise.resolve();
        });
        await settle();
        expectSafe(
          screen.queryAllByRole('button', { name: 'Thử lại' }).length === 1,
          'GET kế tiếp phải báo lỗi',
        );
        expectSavedShown();
        expect(page.hasShownStale()).toBe(false);
      });

      it('danh sách xác nhận khác vân tay: không hiện nội dung cũ, có danh sách mới hơn thì hiện bản mới', async () => {
        const changed = (version: number) => ({
          ...moveReviewItem(reviewedB(version, version === 2 ? 'Người Lưu Mẫu' : undefined)),
          reading_hash: REVIEW_HASH_3,
        });
        const page = await finishLate(changed(1), expectContentWithheld);
        expectExactIdSet(cardIds(), [], 'Chưa có bản nào được xác nhận thì chưa có thẻ');
        expectNoStaleText();
        page.list.resolve({ total: 1, items: [changed(2)] });
        await settle();
        expectMovedShown();
        expect(countTextOccurrences('Đã kiểm bởi Người Lưu Mẫu')).toBe(1);
        expect(page.hasShownStale()).toBe(false);
      });
    });

    it('B vừa lưu rồi có nháp mới, mất quyền, danh sách trả bản cũ hơn khác vân tay: thẻ còn, bị che, nháp còn; bỏ nháp thì mới đổi được thẻ', async () => {
      const page = await openAtDone(() => reviewedB(2));
      pickFieldAnswer(502, 'contact', false);
      const reloaded = { ...moveReviewItem(reviewedB(1)), reading_hash: REVIEW_HASH_3 };
      page.serveList(() => ({ total: 1, items: [reloaded] }));
      await page.rejectCommand();
      expectContentWithheld();
      expectExactIdSet(cardIds(), [502], 'Nháp còn thì thẻ phải còn');
      expectCardState(502, {
        answers: allCorrect('contact'),
        note: '',
        locked: false,
        saveDisabled: false,
        hasConflict: false,
      });

      fireEvent.click(screen.getByTestId('review-tab-TODO'));
      await waitForSafe(() => screen.queryByRole('dialog') !== null, 'Còn nháp thì phải hỏi');
      expectExactIdSet(cardIds(), [502], 'Hộp hỏi nói về đúng thẻ đang thấy');
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Bỏ' }));
      await waitForSafe(() => cardIds().length === 0, 'Bỏ nháp thì sang thẻ kia');
      expectNoStaleText();
    });

    it.each([
      { label: 'còn chờ', reply: () => new Promise(() => undefined) },
      { label: 'lỗi 500', reply: () => Promise.reject(apiError(500, 'INTERNAL_ERROR')) },
      { label: 'không có thư đó', reply: () => ({ total: 0, items: [] }) },
    ])(
      'thư vừa lưu ở tab đã kiểm, danh sách mới $label: bản vừa lưu không hiện ra',
      async ({ reply }) => {
        const page = await openAtDone(() => reviewedB(2));
        page.serveList(reply);
        await page.rejectCommand();
        expectExactIdSet(cardIds(), [], 'Không còn thẻ nào');
        expectNoSensitiveTextOnScreen();
      },
    );
  });
});
