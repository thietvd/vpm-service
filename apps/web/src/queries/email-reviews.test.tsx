import { act, renderHook } from '@testing-library/react';
import type {
  EmailDetailDto,
  EmailListItemDto,
  EmailReviewItemDto,
  Page,
  SaveEmailReviewInput,
} from '@vpm/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { createDeferred } from '../../test/helpers/deferred';
import {
  apiError,
  makeReviewItem,
  makeSummary,
  ME_ID,
  mockEmailReviewsApi,
  NOT_HANDLED,
  REVIEW_HASH_1,
  REVIEW_HASH_2,
  reviewSession,
  settle,
  setupEmailReviewTests,
} from '../../test/helpers/email-reviews';
import { createTestQueryClient } from '../../test/helpers/query';
import { waitForSafe } from '../../test/helpers/safe-dom';
import { expectSafeEqual } from '../../test/helpers/safe-expect';
import {
  createInitialReviewState,
  reviewReducer,
  visibleReviewCards,
} from '../pages/email-reviews/review-state';
import { useDeniedQuery } from '../pages/users/useDeniedQuery';
import { useLatestRecord } from '../pages/users/useLatestRecord';
import { useSettledQuery } from '../pages/users/useSettledQuery';
import { equipmentKeys } from './equipment';
import {
  clearMailMarks,
  currentMarkSeq,
  getRevocations,
  isMailHiddenSince,
  markMailHidden,
  markMailsReloaded,
  markMailsRevoked,
  subscribeMailHidden,
  useMailMarks,
  type MailHiddenEvent,
} from './mail-marks';
import { currentQueueEpoch, mailboxKeys, useEmailMessage, useListEmailMessages } from './mailbox';
import {
  denyReviews,
  dropReviewedMail,
  emailReviewKeys,
  nextReviewView,
  reviewLockId,
  subscribeReviewAccess,
  useEmailReviewSummary,
  useEmailReviewWrite,
  useListEmailReviews,
  type ReviewAccessEvent,
} from './email-reviews';
import { forgetReviewedMail, type ReviewListPage } from './review-cache';

const INPUT: SaveEmailReviewInput = {
  base_version: 0,
  reading_hash: REVIEW_HASH_1,
  correct: {
    reference_no: true,
    equipment: true,
    fault_start_time: true,
    fault_description: true,
    tower: true,
    contact: true,
    lifecycle: true,
  },
  note: null,
};

describe('email review query and write hooks', () => {
  setupEmailReviewTests();

  beforeEach(() => {
    vi.clearAllMocks();
    clearMailMarks();
  });

  afterEach(() => {
    clearMailMarks();
    vi.restoreAllMocks();
  });

  it('T05-01: without email.handle permission, list and summary hooks issue 0 GETs', async () => {
    const api = mockEmailReviewsApi();
    const session = reviewSession(['customer.view']);
    const queryClient = createTestQueryClient();
    const wrapper = session.createWrapper(queryClient);
    const view = nextReviewView();

    renderHook(
      () => ({
        list: useListEmailReviews(view, { line: 'CRS', status: 'TODO', page: 1, page_size: 10 }),
        summary: useEmailReviewSummary(view, { line: 'CRS' }),
      }),
      { wrapper },
    );

    await settle();
    expect(api.reviewGets().length).toBe(0);
  });

  it('nextReviewView increments monotonically and keys include view', () => {
    const v1 = nextReviewView();
    const v2 = nextReviewView();
    expect(v2).toBe(v1 + 1);
    expectSafeEqual(
      emailReviewKeys.list(5, v1, { line: 'CRS' }),
      ['emailReviews', 'list', 5, v1, { line: 'CRS' }],
      'list key phải chứa userId, view và query',
    );
    expectSafeEqual(
      emailReviewKeys.summary(5, v1, { line: 'CRS' }),
      ['emailReviews', 'summary', 5, v1, { line: 'CRS' }],
      'summary key phải chứa userId, view và query',
    );
    expect(reviewLockId(42)).toBe('email-review:42');
  });

  it('T05-08 & T05-28 (scope switch): changing scope generation while save is in flight allows new scope PUT immediately, returns stale for old PUT, skips extra invalidation, and preserves seeded new-scope cache', async () => {
    const deferred = createDeferred<EmailReviewItemDto>();
    let putCalls = 0;
    const item = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const seededItem = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 });
    mockEmailReviewsApi({
      items: [item],
      handler: (req) => {
        if (req.method === 'PUT') {
          putCalls += 1;
          return putCalls === 1 ? deferred.promise : NOT_HANDLED;
        }
        return NOT_HANDLED;
      },
    });
    const session = reviewSession(['email.handle']);
    const queryClient = createTestQueryClient();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    const wrapper = session.createWrapper(queryClient);

    const v1 = nextReviewView();
    const hook1 = renderHook(() => useEmailReviewWrite(501, v1), { wrapper });
    const scope1 = hook1.result.current.scopeGenAtRender;

    const save1 = hook1.result.current.save({ input: INPUT, expectedScope: scope1 });
    // Simulate Discard + scope change while PUT 1 is STILL pending!
    session.bumpScopeGeneration();
    hook1.unmount();

    // New scope sends PUT 2 WHILE PUT 1 is STILL hanging -> must NOT be blocked and must succeed!
    const v2 = nextReviewView();
    const hook2 = renderHook(() => useEmailReviewWrite(501, v2), { wrapper });
    const scope2 = hook2.result.current.scopeGenAtRender;
    expectSafe(scope2 !== scope1, 'Thế hệ phạm vi mới phải khác thế hệ cũ');

    const outcome2 = await hook2.result.current.save({ input: INPUT, expectedScope: scope2 });
    expectSafe(
      outcome2.status === 'succeeded',
      'PUT phiên mới trong lúc PUT cũ còn treo phải thành công (không bị khóa chung)',
    );
    expect(putCalls).toBe(2);

    // Seed real data into the new scope's list key and snapshot invalidateQueries count before old PUT returns.
    const scope2Key = emailReviewKeys.list(ME_ID, v2, { line: 'CRS' });
    const seededPage: ReviewListPage = { total: 1, items: [seededItem], startedSeq: 0 };
    const expectedSeededPage = structuredClone(seededPage);
    queryClient.setQueryData(scope2Key, seededPage);
    const invalidationsBeforeOldPut = invalidateSpy.mock.calls.length;
    expectSafe(invalidationsBeforeOldPut > 0, 'PUT phiên mới phải đã gọi invalidateQueries');

    // Now resolve old PUT 1 late -> must return stale, add 0 invalidations, and leave seeded data intact!
    deferred.resolve(item);
    const outcome1 = await save1;
    expectSafeEqual(outcome1, { status: 'stale' }, 'Đổi phạm vi giữa chừng phải trả về stale');
    expect(invalidateSpy.mock.calls.length).toBe(invalidationsBeforeOldPut);
    const cachedAfter = queryClient.getQueryData<ReviewListPage>(scope2Key);
    expectSafeEqual(
      cachedAfter,
      expectedSeededPage,
      'Dữ liệu cấy sẵn ở khóa danh sách phiên mới phải còn nguyên toàn trang sau khi PUT cũ về',
    );
  });

  it('per-email locks are independent and acknowledgeReload releases awaiting_reload', async () => {
    const deferredA = createDeferred<EmailReviewItemDto>();
    mockEmailReviewsApi({
      items: [makeReviewItem({ id: 501 }), makeReviewItem({ id: 502 })],
      handler: (req) =>
        req.method === 'PUT' && req.path === '/emails/501/review' ? deferredA.promise : NOT_HANDLED,
    });
    const session = reviewSession(['email.handle']);
    const queryClient = createTestQueryClient();
    const wrapper = session.createWrapper(queryClient);

    const view = nextReviewView();
    const { result } = renderHook(
      () => ({ a: useEmailReviewWrite(501, view), b: useEmailReviewWrite(502, view) }),
      { wrapper },
    );
    const scope = result.current.a.scopeGenAtRender;

    const saveA = result.current.a.save({ input: INPUT, expectedScope: scope });
    const saveB = await result.current.b.save({ input: INPUT, expectedScope: scope });
    expectSafe(saveB.status === 'succeeded', 'Lưu thư B phải thành công khi thư A đang chờ');

    const busyB = await result.current.b.save({ input: INPUT, expectedScope: scope });
    expectSafeEqual(busyB, { status: 'busy' }, 'Chưa acknowledgeReload thì lưu lại phải busy');

    act(() => {
      result.current.b.acknowledgeReload(scope);
    });
    const secondB = await result.current.b.save({
      input: { ...INPUT, base_version: 1 },
      expectedScope: scope,
    });
    expectSafe(secondB.status === 'succeeded', 'Sau acknowledgeReload phải gửi tiếp được');

    deferredA.resolve(makeReviewItem({ id: 501 }));
    await saveA;
  });

  it('T05-30: stale observer.setOptions(enabled: true) after 403/denyReviews issues 0 GETs and leaves old key empty for both list and summary; Retry issues exact 2 GETs', async () => {
    const api = mockEmailReviewsApi({
      items: [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 })],
    });
    const session = reviewSession(['email.handle']);
    const queryClient = createTestQueryClient();
    const wrapper = session.createWrapper(queryClient);

    const v1 = nextReviewView();
    const listParams = { line: 'CRS' as const, status: 'TODO' as const, page: 1, page_size: 10 };
    const summaryParams = { line: 'CRS' as const };

    const hook = renderHook(
      ({ view, enabled }) => ({
        list: useListEmailReviews(view, listParams, enabled),
        summary: useEmailReviewSummary(view, summaryParams, enabled),
      }),
      { wrapper, initialProps: { view: v1, enabled: true } },
    );

    await waitForSafe(
      () => hook.result.current.list.isSuccess && hook.result.current.summary.isSuccess,
      'Lượt đầu phải tải xong cả danh sách và tổng hợp',
    );
    expect(api.listGets().length).toBe(1);
    expect(api.summaryGets().length).toBe(1);

    const oldListKey = emailReviewKeys.list(ME_ID, v1, listParams);
    const oldSummaryKey = emailReviewKeys.summary(ME_ID, v1, summaryParams);
    const listObserver = queryClient.getQueryCache().find({ queryKey: oldListKey })!.observers[0]!;
    const summaryObserver = queryClient.getQueryCache().find({ queryKey: oldSummaryKey })!
      .observers[0]!;
    const staleListOptions = { ...listObserver.options };
    const staleSummaryOptions = { ...summaryObserver.options };
    expectSafe(
      staleListOptions.enabled === true && staleSummaryOptions.enabled === true,
      'Options cũ phải đang bật enabled: true',
    );

    // 403 arrives -> denyReviews revokes v1!
    act(() => {
      denyReviews(queryClient, ME_ID, apiError(403, 'FORBIDDEN'));
    });
    await settle();

    // Replay stale observer.setOptions for BOTH list and summary -> MUST issue 0 new GETs & leave old keys empty!
    act(() => {
      listObserver.setOptions(staleListOptions);
      summaryObserver.setOptions(staleSummaryOptions);
    });
    await settle();

    expect(api.listGets().length).toBe(1);
    expect(api.summaryGets().length).toBe(1);
    expectSafe(
      queryClient.getQueryCache().find({ queryKey: oldListKey })?.state.data === undefined,
      'Khóa danh sách cũ không được có dữ liệu sau khi setOptions lại',
    );
    expectSafe(
      queryClient.getQueryCache().find({ queryKey: oldSummaryKey })?.state.data === undefined,
      'Khóa tổng hợp cũ không được có dữ liệu sau khi setOptions lại',
    );

    // Retry with new view -> issues exact 2 fresh GETs (list + summary) and succeeds!
    const v2 = nextReviewView();
    hook.rerender({ view: v2, enabled: true });
    await waitForSafe(
      () => hook.result.current.list.isSuccess && hook.result.current.summary.isSuccess,
      'Thử lại với mã lượt mới phải tải xong cả hai',
    );
    expect(api.listGets().length).toBe(2);
    expect(api.summaryGets().length).toBe(2);
  });

  it('T05-30b: rerendering with new view + enabled: false BEFORE replaying stale observer.setOptions still issues 0 GETs for old key (both list and summary)', async () => {
    const api = mockEmailReviewsApi({
      items: [makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 })],
    });
    const session = reviewSession(['email.handle']);
    const queryClient = createTestQueryClient();
    const wrapper = session.createWrapper(queryClient);

    const v1 = nextReviewView();
    const listParams = { line: 'CRS' as const, status: 'TODO' as const, page: 1, page_size: 10 };
    const summaryParams = { line: 'CRS' as const };

    const hook = renderHook(
      ({ view, enabled }) => ({
        list: useListEmailReviews(view, listParams, enabled),
        summary: useEmailReviewSummary(view, summaryParams, enabled),
      }),
      { wrapper, initialProps: { view: v1, enabled: true } },
    );

    await waitForSafe(
      () => hook.result.current.list.isSuccess && hook.result.current.summary.isSuccess,
      'Lượt đầu phải tải xong cả hai',
    );
    expect(api.listGets().length).toBe(1);
    expect(api.summaryGets().length).toBe(1);

    const oldListKey = emailReviewKeys.list(ME_ID, v1, listParams);
    const oldSummaryKey = emailReviewKeys.summary(ME_ID, v1, summaryParams);
    const listObserver = queryClient.getQueryCache().find({ queryKey: oldListKey })!.observers[0]!;
    const summaryObserver = queryClient.getQueryCache().find({ queryKey: oldSummaryKey })!
      .observers[0]!;
    const staleListOptions = { ...listObserver.options };
    const staleSummaryOptions = { ...summaryObserver.options };

    // 403 -> revoke v1, allocate v2, and rerender with v2 + enabled: false FIRST!
    act(() => {
      denyReviews(queryClient, ME_ID, apiError(403, 'FORBIDDEN'));
    });
    const v2 = nextReviewView();
    hook.rerender({ view: v2, enabled: false });
    await settle();
    expect(api.listGets().length).toBe(1);
    expect(api.summaryGets().length).toBe(1);

    // Now replay stale options from v1 -> captured isReadyNow (v1 > v1 === false) MUST still block!
    act(() => {
      listObserver.setOptions(staleListOptions);
      summaryObserver.setOptions(staleSummaryOptions);
    });
    await settle();

    expect(api.listGets().length).toBe(1);
    expect(api.summaryGets().length).toBe(1);
    expectSafe(
      queryClient.getQueryCache().find({ queryKey: oldListKey })?.state.data === undefined,
      'Khóa danh sách cũ không được có dữ liệu',
    );
    expectSafe(
      queryClient.getQueryCache().find({ queryKey: oldSummaryKey })?.state.data === undefined,
      'Khóa tổng hợp cũ không được có dữ liệu',
    );

    // Enabling v2 issues exact 2 fresh GETs.
    hook.rerender({ view: v2, enabled: true });
    await waitForSafe(
      () => hook.result.current.list.isSuccess && hook.result.current.summary.isSuccess,
      'Bật mã lượt mới phải tải xong cả hai',
    );
    expect(api.listGets().length).toBe(2);
    expect(api.summaryGets().length).toBe(2);
  });

  it('T05-30d: calling a save handle captured from a revoked view after 403 returns stale with 0 PUTs; after Retry, new handle saves', async () => {
    let putCalls = 0;
    const item = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    mockEmailReviewsApi({
      items: [item],
      handler: (req) => {
        if (req.method === 'PUT') {
          putCalls += 1;
        }
        return NOT_HANDLED;
      },
    });

    const session = reviewSession(['email.handle']);
    const queryClient = createTestQueryClient();
    const wrapper = session.createWrapper(queryClient);

    const v1 = nextReviewView();
    const hook = renderHook(({ view }) => useEmailReviewWrite(501, view), {
      wrapper,
      initialProps: { view: v1 },
    });
    const staleHandle = hook.result.current;
    const scope = staleHandle.scopeGenAtRender;

    // 403 arrives -> denyReviews revokes v1!
    act(() => {
      denyReviews(queryClient, ME_ID, apiError(403, 'FORBIDDEN'));
    });

    // Calling old handle's save MUST return stale with 0 PUTs!
    const staleResult = await staleHandle.save({ input: INPUT, expectedScope: scope });
    expectSafeEqual(
      staleResult,
      { status: 'stale' },
      'Tay cầm lưu của lượt cũ sau 403 phải trả stale',
    );
    expect(putCalls).toBe(0);

    // After Retry (new view v2), fresh handle saves normally (1 PUT)!
    const v2 = nextReviewView();
    hook.rerender({ view: v2 });
    const freshResult = await hook.result.current.save({ input: INPUT, expectedScope: scope });
    expectSafe(freshResult.status === 'succeeded', 'Sau Thử lại, tay cầm mới phải lưu thành công');
    expect(putCalls).toBe(1);
  });

  it('denyReviews notifies denied first, purges user mailbox/equipment/review caches, and leaves other users intact', () => {
    const queryClient = createTestQueryClient();
    const v1 = nextReviewView();
    const otherUserId = 99;

    queryClient.setQueryData(emailReviewKeys.list(ME_ID, v1, { line: 'CRS' }), {
      total: 1,
      items: [makeReviewItem({ id: 501 })],
      startedSeq: 0,
    });
    queryClient.setQueryData(emailReviewKeys.list(otherUserId, v1, { line: 'CRS' }), {
      total: 1,
      items: [makeReviewItem({ id: 601 })],
      startedSeq: 0,
    });
    queryClient.setQueryData(mailboxKeys.list(ME_ID, { page: 1 }), { total: 1, items: [] });
    queryClient.setQueryData(mailboxKeys.queue(ME_ID, { page: 1 }, currentQueueEpoch()), {
      total: 1,
      items: [],
    });
    queryClient.setQueryData(mailboxKeys.detail(ME_ID, 501), { id: 501 });
    queryClient.setQueryData(mailboxKeys.source(ME_ID, 501), { blocks: [], truncated: false });
    queryClient.setQueryData(equipmentKeys.listEquipment(ME_ID, { page: 1 }), {
      total: 1,
      items: [],
    });

    const events: ReviewAccessEvent[] = [];
    let reviewCacheCountWhenNotified = -1;
    const unsubscribe = subscribeReviewAccess((event) => {
      events.push(event);
      reviewCacheCountWhenNotified = queryClient
        .getQueryCache()
        .findAll({ queryKey: ['emailReviews'] })
        .filter((q) => q.queryKey[2] === ME_ID).length;
    });

    const err = apiError(403, 'FORBIDDEN');
    try {
      denyReviews(queryClient, ME_ID, err);
    } finally {
      unsubscribe();
    }

    expectSafe(
      events.length === 1 && events[0]?.type === 'denied',
      'Phải phát đúng một sự kiện denied',
    );
    expectSafe(events[0]?.userId === ME_ID, 'Sự kiện denied phải mang đúng userId');
    expectSafe(
      reviewCacheCountWhenNotified === 1,
      'Phải phát sự kiện denied trước khi xóa cache emailReviews',
    );
    expectSafe(
      queryClient
        .getQueryCache()
        .findAll({ queryKey: ['emailReviews'] })
        .filter((q) => q.queryKey[2] === ME_ID).length === 0,
      'Mọi khóa emailReviews của userId phải bị gỡ',
    );
    expectSafe(
      queryClient
        .getQueryCache()
        .findAll({ queryKey: ['emailReviews'] })
        .filter((q) => q.queryKey[2] === otherUserId).length === 1,
      'Khóa của người dùng khác không được bị xóa',
    );
    expectSafe(
      queryClient.getQueryCache().findAll({ queryKey: ['mailbox'] }).length === 0,
      'Mọi khóa hộp thư của userId phải bị dọn sạch',
    );
    expectSafe(
      queryClient.getQueryCache().findAll({ queryKey: ['equipment'] }).length === 0,
      'Mọi khóa tìm thiết bị của userId phải bị dọn sạch',
    );
  });

  it('subscribeMailHidden fires synchronously once right after markMailHidden sets the mark', () => {
    const seqBefore = currentMarkSeq();
    const seen: { event: MailHiddenEvent; alreadyHidden: boolean }[] = [];
    const unsubscribe = subscribeMailHidden((event) => {
      seen.push({
        event,
        alreadyHidden: isMailHiddenSince(event.userId, event.scope, event.emailId, seqBefore),
      });
    });
    try {
      markMailHidden(ME_ID, 2, 501, apiError(404, 'NOT_FOUND'));
    } finally {
      unsubscribe();
    }
    expectSafeEqual(
      seen,
      [
        {
          event: { userId: ME_ID, scope: 2, emailId: 501, seq: seqBefore + 1 },
          alreadyHidden: true,
        },
      ],
      'markMailHidden phải đặt dấu xong rồi phát đồng bộ đúng một lần kèm seq',
    );
  });

  it('dropReviewedMail marks hidden, bumps mails (not denied), removes inactive other mail detail, drops equipment searches; forgetReviewedMail scrubs review cache and cancels in-flight GET before invalidating', async () => {
    const firstGet = createDeferred<Page<EmailReviewItemDto>>();
    const secondGet = createDeferred<Page<EmailReviewItemDto>>();
    let listCalls = 0;

    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const itemB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 });

    mockEmailReviewsApi({
      items: [itemA, itemB],
      handler: (req) => {
        if (req.method === 'GET' && req.path === '/emails/reviews') {
          listCalls += 1;
          return listCalls === 1 ? firstGet.promise : secondGet.promise;
        }
        return NOT_HANDLED;
      },
    });

    const session = reviewSession(['email.handle']);
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(mailboxKeys.detail(ME_ID, 501), { id: 501 });
    queryClient.setQueryData(mailboxKeys.source(ME_ID, 501), { blocks: [], truncated: false });
    queryClient.setQueryData(mailboxKeys.detail(ME_ID, 502), { id: 502 });
    queryClient.setQueryData(equipmentKeys.listEquipment(ME_ID, { page: 1 }), {
      total: 1,
      items: [],
    });

    const wrapper = session.createWrapper(queryClient);
    const view = nextReviewView();
    const q = { line: 'CRS' as const, status: 'TODO' as const, page: 1, page_size: 10 };
    const summaryKey = emailReviewKeys.summary(ME_ID, view, { line: 'CRS' });
    queryClient.setQueryData(summaryKey, makeSummary([itemA, itemB]));

    // M24 / A5: call markMailsRevoked once, then markMailsReloaded TWICE in a row ->
    // `denied` MUST keep the 403 seq (not `prev.mails`), while `mails` increments each time!
    markMailsRevoked(ME_ID);
    const revokedSeq = currentMarkSeq();
    expectSafe(revokedSeq > 0, 'markMailsRevoked phải đặt denied khác 0');
    markMailsReloaded(ME_ID);
    expectSafeEqual(
      getRevocations(ME_ID),
      { mails: revokedSeq + 1, denied: revokedSeq },
      'Lần markMailsReloaded thứ nhất phải tăng mails và giữ nguyên denied của lần 403',
    );
    markMailsReloaded(ME_ID);
    expectSafeEqual(
      getRevocations(ME_ID),
      { mails: revokedSeq + 2, denied: revokedSeq },
      'Lần markMailsReloaded thứ hai liên tiếp phải tăng mails và vẫn giữ nguyên denied của lần 403 (không gán prev.mails)',
    );
    const seqBeforeDrop = currentMarkSeq();
    const { result } = renderHook(
      () => ({
        list: useListEmailReviews(view, q),
        marks: useMailMarks(ME_ID, 0, 501),
      }),
      { wrapper },
    );
    await settle();
    expect(listCalls).toBe(1);

    const hiddenEvents: MailHiddenEvent[] = [];
    const accessEvents: ReviewAccessEvent[] = [];
    const unsubHidden = subscribeMailHidden((event) => hiddenEvents.push(event));
    const unsubAccess = subscribeReviewAccess((event) => accessEvents.push(event));
    try {
      act(() => {
        dropReviewedMail(queryClient, ME_ID, 501, 0, apiError(404, 'NOT_FOUND'));
      });
      await settle();
    } finally {
      unsubHidden();
      unsubAccess();
    }

    expectSafeEqual(
      hiddenEvents,
      [{ userId: ME_ID, scope: 0, emailId: 501, seq: seqBeforeDrop + 1 }],
      'dropReviewedMail phải phát sự kiện qua subscribeMailHidden đúng userId, scope, emailId và seq',
    );
    expectSafeEqual(
      getRevocations(ME_ID),
      { mails: seqBeforeDrop + 2, denied: revokedSeq },
      'dropReviewedMail phải tăng mails qua markMailsReloaded và giữ nguyên denied của lần 403',
    );
    expectSafe(
      accessEvents.length === 0,
      'dropReviewedMail không được phát thêm sự kiện gone qua subscribeReviewAccess',
    );
    expectSafe(
      result.current.marks.hidden?.error?.status === 404,
      'dropReviewedMail phải gọi markMailHidden cho chính thư đó',
    );
    expectSafe(
      queryClient.getQueryCache().find({ queryKey: mailboxKeys.detail(ME_ID, 501) }) ===
        undefined &&
        queryClient.getQueryCache().find({ queryKey: mailboxKeys.source(ME_ID, 501) }) ===
          undefined,
      'Phải gỡ hẳn chi tiết và thư gốc của thư 501',
    );
    expectSafe(
      queryClient.getQueryCache().find({ queryKey: mailboxKeys.detail(ME_ID, 502) }) === undefined,
      'Chi tiết thư khác (502) không còn màn theo dõi phải bị gỡ hẳn khỏi cache',
    );
    expectSafe(
      queryClient.getQueryCache().findAll({ queryKey: ['equipment'] }).length === 0,
      'dropReviewedMail phải gọi dropEquipmentSearches',
    );
    // dropReviewedMail no longer scrubs or refreshes review cache by itself; forgetReviewedMail does.
    expectSafe(
      queryClient.getQueryCache().find({ queryKey: summaryKey }) !== undefined,
      'dropReviewedMail không tự dọn cache tổng hợp khi màn EM-03 chưa gọi forgetReviewedMail',
    );
    expect(listCalls).toBe(1);

    // Now forgetReviewedMail scrubs review cache and cancels in-flight GET before invalidating.
    act(() => {
      forgetReviewedMail(queryClient, ME_ID, 501);
    });
    await settle();
    expectSafe(
      queryClient.getQueryCache().find({ queryKey: summaryKey }) === undefined,
      'forgetReviewedMail phải gỡ tổng hợp không có người theo dõi',
    );
    expect(listCalls).toBe(2);

    // Resolving the cancelled first GET late must NOT populate data!
    firstGet.resolve({ total: 2, items: [itemA, itemB] });
    await settle();
    expectSafe(
      result.current.list.data === undefined,
      'GET đầu đã hủy về muộn không được dựng lại thư',
    );

    // Resolving the second GET (started after cancel) populates the fresh page with startedSeq >= seq of mark.
    secondGet.resolve({ total: 1, items: [itemB] });
    await settle();
    expectSafe(
      result.current.list.data?.items.length === 1 &&
        result.current.list.data.items[0]?.email.id === 502 &&
        result.current.list.data.startedSeq === seqBeforeDrop + 2,
      'GET mới sau khi hủy phải cập nhật đúng và mang startedSeq đọc trước khi gửi',
    );
  });

  it('dropReviewedMail resets active other mail detail synchronously in the same tick and triggers exact 1 reload GET', async () => {
    const secondGet = createDeferred<EmailDetailDto>();
    let detail502Gets = 0;
    const detail502 = { id: 502, version: 3 } as EmailDetailDto;

    mockEmailReviewsApi({
      items: [],
      handler: (req) => {
        if (req.method === 'GET' && req.path === '/emails/502') {
          detail502Gets += 1;
          return detail502Gets === 1 ? detail502 : secondGet.promise;
        }
        return NOT_HANDLED;
      },
    });

    const session = reviewSession(['email.handle']);
    const queryClient = createTestQueryClient();
    const wrapper = session.createWrapper(queryClient);

    const hook = renderHook(() => useEmailMessage(502, true), { wrapper });
    await waitForSafe(() => hook.result.current.isSuccess, 'GET chi tiết 502 lần đầu phải xong');
    expect(detail502Gets).toBe(1);
    expectSafe(
      queryClient.getQueryData(mailboxKeys.detail(ME_ID, 502)) !== undefined,
      'Cache chi tiết 502 phải có dữ liệu trước khi dropReviewedMail chạy',
    );

    // Call dropReviewedMail for 501 -> 502 data MUST vanish synchronously in the same tick (without waiting for GET) and trigger exact 1 new GET!
    let dataRightAfterDrop: unknown = 'UNSET';
    act(() => {
      dropReviewedMail(queryClient, ME_ID, 501, 0, apiError(404, 'NOT_FOUND'));
      dataRightAfterDrop = queryClient.getQueryData(mailboxKeys.detail(ME_ID, 502));
    });

    expectSafe(
      dataRightAfterDrop === undefined,
      'Dữ liệu cũ của chi tiết 502 có màn theo dõi phải mất ngay trong cùng nhịp',
    );
    await waitForSafe(() => detail502Gets === 2, 'Phải phát đúng 1 GET đọc lại chi tiết 502');
    await settle();
    expect(detail502Gets).toBe(2);
    expectSafe(
      hook.result.current.data === undefined,
      'Trong lúc GET mới đang treo không được còn dữ liệu cũ của 502',
    );

    secondGet.resolve({ id: 502, version: 4 } as EmailDetailDto);
    await waitForSafe(
      () => hook.result.current.data?.version === 4,
      'GET mới trả bản 4 phải cập nhật lại chi tiết 502',
    );
    expect(detail502Gets).toBe(2);
  });

  it('useEmailReviewWrite triggers denyReviews on 403 even after unmount, and skips when scope changed', async () => {
    const put1 = createDeferred<EmailReviewItemDto>();
    const put2 = createDeferred<EmailReviewItemDto>();
    let putCalls = 0;

    mockEmailReviewsApi({
      handler: (req) => {
        if (req.method === 'PUT') {
          putCalls += 1;
          return putCalls === 1 ? put1.promise : put2.promise;
        }
        return NOT_HANDLED;
      },
    });

    const session = reviewSession(['email.handle']);
    const queryClient = createTestQueryClient();
    const wrapper = session.createWrapper(queryClient);

    const events: ReviewAccessEvent[] = [];
    const unsubscribe = subscribeReviewAccess((event) => events.push(event));

    try {
      const v1 = nextReviewView();
      const hook1 = renderHook(() => useEmailReviewWrite(501, v1), { wrapper });
      const scope1 = hook1.result.current.scopeGenAtRender;
      const save1 = hook1.result.current.save({ input: INPUT, expectedScope: scope1 });
      hook1.unmount();

      put1.reject(apiError(403, 'FORBIDDEN'));
      const res1 = await save1;
      expectSafe(res1.status === 'error', 'PUT 403 cùng phiên phải trả error');
      expectSafe(
        events.length === 1 && events[0]?.type === 'denied',
        'Lớp ghi vẫn phải gọi denyReviews sau khi component tháo',
      );

      // Now switch scope before PUT 2 returns 403 -> must return stale and NOT emit denied!
      const v2 = nextReviewView();
      const hook2 = renderHook(() => useEmailReviewWrite(502, v2), { wrapper });
      const scope2 = hook2.result.current.scopeGenAtRender;
      const save2 = hook2.result.current.save({ input: INPUT, expectedScope: scope2 });
      session.bumpScopeGeneration();

      put2.reject(apiError(403, 'FORBIDDEN'));
      const res2 = await save2;
      expectSafeEqual(res2, { status: 'stale' }, 'Đổi thế hệ trước khi 403 về phải trả stale');
      expectSafe(events.length === 1, 'Đổi thế hệ thì không được gọi denyReviews cho phiên mới');
    } finally {
      unsubscribe();
    }
  });

  it('useEmailReviewWrite triggers dropReviewedMail on 404 even after unmount, and skips when scope changed', async () => {
    const put1 = createDeferred<EmailReviewItemDto>();
    const put2 = createDeferred<EmailReviewItemDto>();
    let putCalls = 0;

    mockEmailReviewsApi({
      handler: (req) => {
        if (req.method === 'PUT') {
          putCalls += 1;
          return putCalls === 1 ? put1.promise : put2.promise;
        }
        return NOT_HANDLED;
      },
    });

    const session = reviewSession(['email.handle']);
    const queryClient = createTestQueryClient();
    const wrapper = session.createWrapper(queryClient);

    const events: MailHiddenEvent[] = [];
    const unsubscribe = subscribeMailHidden((event) => events.push(event));

    try {
      const seqBeforePut1 = currentMarkSeq();
      const v1 = nextReviewView();
      const hook1 = renderHook(() => useEmailReviewWrite(501, v1), { wrapper });
      const scope1 = hook1.result.current.scopeGenAtRender;
      const save1 = hook1.result.current.save({ input: INPUT, expectedScope: scope1 });
      hook1.unmount();

      put1.reject(apiError(404, 'NOT_FOUND'));
      const res1 = await save1;
      expectSafe(res1.status === 'error', 'PUT 404 cùng phiên phải trả error');
      expectSafeEqual(
        events,
        [{ userId: ME_ID, scope: scope1, emailId: 501, seq: seqBeforePut1 + 1 }],
        'Lớp ghi vẫn phải gọi dropReviewedMail sau khi component tháo',
      );

      const v2 = nextReviewView();
      const hook2 = renderHook(() => useEmailReviewWrite(502, v2), { wrapper });
      const scope2 = hook2.result.current.scopeGenAtRender;
      const save2 = hook2.result.current.save({ input: INPUT, expectedScope: scope2 });
      session.bumpScopeGeneration();

      put2.reject(apiError(404, 'NOT_FOUND'));
      const res2 = await save2;
      expectSafeEqual(res2, { status: 'stale' }, 'Đổi thế hệ trước khi 404 về phải trả stale');
      expectSafe(
        events.length === 1,
        'Đổi thế hệ thì không được gọi dropReviewedMail cho phiên mới',
      );
    } finally {
      unsubscribe();
    }
  });

  it('T05-36a: after PUT A 404 releases lock, calling captured stale save handle returns stale with 0 PUTs; B still saves; fresh A handle after return saves', async () => {
    let putACalls = 0;
    let putBCalls = 0;
    let failFirstA = true;
    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const itemB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 });

    mockEmailReviewsApi({
      items: [itemA, itemB],
      handler: (req) => {
        if (req.method === 'PUT' && req.path === '/emails/501/review') {
          putACalls += 1;
          if (failFirstA) {
            failFirstA = false;
            return Promise.reject(apiError(404, 'NOT_FOUND'));
          }
          return itemA;
        }
        if (req.method === 'PUT' && req.path === '/emails/502/review') {
          putBCalls += 1;
          return itemB;
        }
        return NOT_HANDLED;
      },
    });

    const session = reviewSession(['email.handle']);
    const queryClient = createTestQueryClient();
    const wrapper = session.createWrapper(queryClient);

    const view = nextReviewView();
    const openSeqA = currentMarkSeq();
    const openSeqB = currentMarkSeq();
    const hookA = renderHook(({ seq }) => useEmailReviewWrite(501, view, seq), {
      wrapper,
      initialProps: { seq: openSeqA },
    });
    const hookB = renderHook(() => useEmailReviewWrite(502, view, openSeqB), { wrapper });
    const staleHandleA = hookA.result.current;
    const scope = staleHandleA.scopeGenAtRender;

    // First PUT A returns 404 -> marks mail 501 hidden and releases write lock to idle.
    const firstA = await staleHandleA.save({ input: INPUT, expectedScope: scope });
    expectSafe(firstA.status === 'error', 'PUT A đầu tiên phải trả lỗi 404');
    expect(putACalls).toBe(1);
    expectSafe(
      hookA.result.current.syncState.phase === 'idle',
      'Sau 404 khóa ghi thư A phải đã nhả về idle',
    );

    // Calling the captured old handle for A after lock released MUST return stale with 0 PUTs!
    const retryStaleA = await staleHandleA.save({ input: INPUT, expectedScope: scope });
    expectSafeEqual(
      retryStaleA,
      { status: 'stale' },
      'Tay cầm lưu cũ của thư A sau 404 phải trả stale',
    );
    expect(putACalls).toBe(1);

    // B still saves normally.
    const saveB = await hookB.result.current.save({ input: INPUT, expectedScope: scope });
    expectSafe(saveB.status === 'succeeded', 'Thư B phải vẫn lưu được sau khi thư A bị 404');
    expect(putBCalls).toBe(1);

    // When A returns from a fresh GET, card remounts with a new openSeq -> A can save again!
    const freshOpenSeqA = currentMarkSeq();
    hookA.rerender({ seq: freshOpenSeqA });
    const saveFreshA = await hookA.result.current.save({ input: INPUT, expectedScope: scope });
    expectSafe(
      saveFreshA.status === 'succeeded',
      'Thư A quay lại với openSeq mới phải lưu thành công',
    );
    expect(putACalls).toBe(2);
  });

  it('M25 (startedSeq): mark arriving while list GET hangs yields startedSeq < markSeq and keeps mail hidden in reviewReducer', async () => {
    const firstGet = createDeferred<Page<EmailReviewItemDto>>();
    let listCalls = 0;
    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const itemB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 });

    mockEmailReviewsApi({
      items: [itemA, itemB],
      handler: (req) => {
        if (req.method === 'GET' && req.path === '/emails/reviews') {
          listCalls += 1;
          return firstGet.promise;
        }
        return NOT_HANDLED;
      },
    });

    const session = reviewSession(['email.handle']);
    const queryClient = createTestQueryClient();
    const wrapper = session.createWrapper(queryClient);
    const view = nextReviewView();
    const q = { line: 'CRS' as const, status: 'TODO' as const, page: 1, page_size: 10 };

    const seqWhenGetStarted = currentMarkSeq();
    const { result } = renderHook(() => useListEmailReviews(view, q), { wrapper });
    await waitForSafe(() => listCalls === 1, 'GET danh sách phải đã bắt đầu và đang treo');

    // Mark arrives WHILE GET is hanging -> currentMarkSeq increases after GET started!
    markMailHidden(ME_ID, 0, 501, apiError(404, 'NOT_FOUND'));
    const markSeq = currentMarkSeq();
    expectSafe(markSeq > seqWhenGetStarted, 'Dấu phải lớn hơn số thứ tự lúc GET bắt đầu');

    // Release GET -> startedSeq MUST equal seqWhenGetStarted (< markSeq), NOT markSeq!
    firstGet.resolve({ total: 2, items: [itemA, itemB] });
    await waitForSafe(() => result.current.isSuccess, 'GET danh sách phải hoàn tất');
    const page = result.current.data!;
    expectSafe(
      page.startedSeq === seqWhenGetStarted && page.startedSeq < markSeq,
      'startedSeq phải được chụp trước khi await listEmailReviews nên nhỏ hơn dấu phát lúc GET treo',
    );

    // Feed into reviewReducer: mail 501 MUST stay hidden!
    let state = createInitialReviewState(`${ME_ID}:0`, view);
    state = reviewReducer(state, { type: 'mailGone', id: 501, seq: markSeq });
    state = reviewReducer(state, {
      type: 'listLoaded',
      ownerKey: `${ME_ID}:0`,
      view,
      items: page.items,
      startedSeq: page.startedSeq,
    });
    expectSafe(state.hidden[501] === markSeq, 'Thư 501 phải vẫn giữ dấu ẩn');
    expectSafeEqual(
      visibleReviewCards(state, page.items).map((c) => c.email.id),
      [502],
      'Thư 501 phải vẫn ẩn vì startedSeq < dấu',
    );
  });

  it('M23 (detail & list gap): dropReviewedMail between retryer resolved and setData orphans old Query, leaves cache/hooks empty with 1 new GET, then loads new version cleanly', async () => {
    // Part 1: Detail query (useEmailMessage + useSettledQuery + useLatestRecord)
    {
      const firstGet = createDeferred<EmailDetailDto>();
      const secondGet = createDeferred<EmailDetailDto>();
      let detailGets = 0;
      const detailOldX = { id: 502, version: 3, subject: 'Bản cũ X' } as EmailDetailDto;
      const detailNewY = { id: 502, version: 4, subject: 'Bản mới Y' } as EmailDetailDto;

      mockEmailReviewsApi({
        items: [],
        handler: (req) => {
          if (req.method === 'GET' && req.path === '/emails/502') {
            detailGets += 1;
            return detailGets === 1 ? firstGet.promise : secondGet.promise;
          }
          return NOT_HANDLED;
        },
      });

      const session = reviewSession(['email.handle']);
      const queryClient = createTestQueryClient();
      const wrapper = session.createWrapper(queryClient);
      const detailKey = mailboxKeys.detail(ME_ID, 502);

      const hook = renderHook(
        () => {
          const query = useEmailMessage(502, true);
          const settled = useSettledQuery<EmailDetailDto>(detailKey);
          const latest = useLatestRecord<EmailDetailDto, EmailDetailDto>({
            queryKey: detailKey,
            query,
            pick: (data) => data,
          });
          return { query, settled, latest };
        },
        { wrapper },
      );

      await waitForSafe(() => detailGets === 1, 'GET chi tiết #1 phải đã bắt đầu');
      const oldQuery = queryClient.getQueryCache().find({ queryKey: detailKey, exact: true })!;
      expectSafe(oldQuery !== undefined, 'Phải có Query cũ trong cache');

      // Resolve GET #1 and step microtasks to the exact gap AFTER retryer resolved and BEFORE query.setData runs!
      let dataBeforeDrop: unknown = 'UNSET';
      await act(async () => {
        firstGet.resolve(detailOldX);
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        dataBeforeDrop = oldQuery.state.data;
        dropReviewedMail(queryClient, ME_ID, 501, 0, apiError(404, 'NOT_FOUND'));
      });
      await settle();

      expectSafe(
        dataBeforeDrop === undefined,
        'Chi tiết: phải phát dấu trước khi setData của GET cũ chạy',
      );
      expectSafe(
        (oldQuery.state.data as EmailDetailDto | undefined)?.version === 3,
        'Chi tiết: đối chứng rằng retryer đã resolved trước dấu nên setData vẫn chạy vào Query mồ côi',
      );
      expectSafe(
        queryClient.getQueryData(detailKey) === undefined,
        'Chi tiết: cache đang dùng không được chứa bản cũ X khi GET mới treo',
      );
      expectSafe(
        hook.result.current.query.data === undefined &&
          hook.result.current.settled === undefined &&
          hook.result.current.latest.status === 'loading',
        'Chi tiết: observer, useSettledQuery và useLatestRecord không được thấy bản cũ X',
      );
      expect(detailGets).toBe(2);

      // Release GET #2 returning Y -> cache and all hooks show Y with no extra GET!
      secondGet.resolve(detailNewY);
      await waitForSafe(
        () =>
          hook.result.current.query.data?.version === 4 &&
          hook.result.current.settled?.version === 4 &&
          hook.result.current.latest.status === 'ready',
        'Chi tiết: GET mới trả Y phải cập nhật đúng cả query, useSettledQuery và useLatestRecord',
      );
      expectSafeEqual(
        hook.result.current.latest.status === 'ready' ? hook.result.current.latest.record : null,
        detailNewY,
        'useLatestRecord phải trả đúng bản mới Y',
      );
      expect(detailGets).toBe(2);
    }

    // Part 2: List query (useListEmailMessages + useSettledQuery)
    {
      const firstList = createDeferred<Page<EmailListItemDto>>();
      const secondList = createDeferred<Page<EmailListItemDto>>();
      let listGets = 0;
      const pageOldX = {
        total: 1,
        items: [{ id: 502, subject: 'Danh sách cũ X' } as EmailListItemDto],
      };
      const pageNewY = {
        total: 1,
        items: [{ id: 503, subject: 'Danh sách mới Y' } as EmailListItemDto],
      };

      mockEmailReviewsApi({
        items: [],
        handler: (req) => {
          if (req.method === 'GET' && req.path === '/emails') {
            listGets += 1;
            return listGets === 1 ? firstList.promise : secondList.promise;
          }
          return NOT_HANDLED;
        },
      });

      const session = reviewSession(['email.handle']);
      const queryClient = createTestQueryClient();
      const wrapper = session.createWrapper(queryClient);
      const listQueryParams = { page: 1, page_size: 20 };
      const listKey = mailboxKeys.list(ME_ID, listQueryParams);

      const hook = renderHook(
        () => ({
          query: useListEmailMessages(listQueryParams, true),
          settled: useSettledQuery<Page<EmailListItemDto>>(listKey),
        }),
        { wrapper },
      );

      await waitForSafe(() => listGets === 1, 'GET danh sách #1 phải đã bắt đầu');
      const oldQuery = queryClient.getQueryCache().find({ queryKey: listKey, exact: true })!;
      expectSafe(oldQuery !== undefined, 'Phải có Query danh sách cũ trong cache');

      let dataBeforeDrop: unknown = 'UNSET';
      await act(async () => {
        firstList.resolve(pageOldX);
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        dataBeforeDrop = oldQuery.state.data;
        dropReviewedMail(queryClient, ME_ID, 501, 0, apiError(404, 'NOT_FOUND'));
      });
      await settle();

      expectSafe(
        dataBeforeDrop === undefined,
        'Danh sách: phải phát dấu trước khi setData của GET cũ chạy',
      );
      expectSafe(
        (oldQuery.state.data as Page<EmailListItemDto> | undefined)?.items[0]?.id === 502,
        'Danh sách: đối chứng rằng retryer đã resolved trước dấu nên setData vẫn chạy vào Query mồ côi',
      );
      expectSafe(
        queryClient.getQueryData(listKey) === undefined &&
          hook.result.current.query.data === undefined &&
          hook.result.current.settled === undefined,
        'Danh sách: cache, observer và useSettledQuery không được chứa bản cũ X khi GET mới treo',
      );
      expect(listGets).toBe(2);

      secondList.resolve(pageNewY);
      await waitForSafe(
        () =>
          hook.result.current.query.data?.items[0]?.id === 503 &&
          hook.result.current.settled?.items[0]?.id === 503,
        'Danh sách: GET mới trả Y phải cập nhật đúng cache, observer và useSettledQuery',
      );
      expect(listGets).toBe(2);
    }
  });

  it('M23 & M27 (useDeniedQuery): orphan Query rejecting 404 in gap before replaceObservedQuery does not kill new Query; when real Query rejects 404, BOTH useDeniedQuery hooks on the same key receive deniedError', async () => {
    const firstGet = createDeferred<EmailDetailDto>();
    const secondGet = createDeferred<EmailDetailDto>();
    let detailGets = 0;

    mockEmailReviewsApi({
      items: [],
      handler: (req) => {
        if (req.method === 'GET' && req.path === '/emails/502') {
          detailGets += 1;
          return detailGets === 1 ? firstGet.promise : secondGet.promise;
        }
        return NOT_HANDLED;
      },
    });

    const session = reviewSession(['email.handle']);
    const queryClient = createTestQueryClient();
    const wrapper = session.createWrapper(queryClient);
    const detailKey = mailboxKeys.detail(ME_ID, 502);

    const hook = renderHook(
      () => {
        const denied1 = useDeniedQuery(detailKey);
        const denied2 = useDeniedQuery(detailKey);
        const query = useEmailMessage(502, denied1.deniedError === null);
        return { denied1, denied2, query };
      },
      { wrapper },
    );

    await waitForSafe(() => detailGets === 1, 'GET #1 phải đã bắt đầu');
    const oldQuery = queryClient.getQueryCache().find({ queryKey: detailKey, exact: true })!;
    expectSafe(oldQuery !== undefined, 'Phải có Query cũ trong cache');

    let statusBeforeDrop: unknown = 'UNSET';
    await act(async () => {
      firstGet.reject(apiError(404, 'NOT_FOUND'));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      statusBeforeDrop = oldQuery.state.status;
      dropReviewedMail(queryClient, ME_ID, 501, 0, apiError(404, 'NOT_FOUND'));
    });
    await settle();

    expectSafe(
      statusBeforeDrop === 'pending',
      'Phải phát dấu trước khi nhánh catch của Query cũ chạy dispatch error',
    );
    expectSafe(
      oldQuery.state.status === 'error',
      'Đối chứng rằng retryer của Query cũ đã rejected nên catch vẫn chạy trên Query mồ côi',
    );
    const newQuery = queryClient.getQueryCache().find({ queryKey: detailKey, exact: true });
    expectSafe(
      newQuery !== undefined && newQuery !== oldQuery,
      'Query mới phải còn nguyên trong cache và khác Query mồ côi',
    );
    expectSafe(
      hook.result.current.denied1.deniedError === null &&
        hook.result.current.denied2.deniedError === null,
      'Lỗi 404 từ Query mồ côi không được đặt deniedError trên cả hai hook',
    );
    expect(detailGets).toBe(2);

    // Now the NEW Query returns 404 -> hook 1 removes it from cache (so hook 2 sees current === undefined),
    // yet BOTH hooks MUST receive deniedError = 404 and new Query MUST be removed!
    secondGet.reject(apiError(404, 'NOT_FOUND'));
    await waitForSafe(
      () => hook.result.current.denied1.deniedError?.status === 404,
      'GET mới trả 404 phải đặt deniedError = 404 trên hook thứ nhất',
    );
    await settle();
    expectSafe(
      hook.result.current.denied2.deniedError?.status === 404,
      'Hook useDeniedQuery thứ hai cùng khóa vẫn phải nhận deniedError = 404 dù hook thứ nhất đã gỡ Query khỏi cache',
    );
    const afterSecond = queryClient.getQueryCache().find({ queryKey: detailKey, exact: true });
    expectSafe(
      afterSecond !== newQuery &&
        afterSecond?.state.data === undefined &&
        afterSecond?.state.error === null,
      'GET mới trả 404 phải gỡ Query mới khỏi cache',
    );
    expect(detailGets).toBe(2);
  });

  it('M26 (review list gap & gcTime: 0): forgetReviewedMail replaces observed list query with seed, isolates resolved-before-setData GET (with & without data, with & without mail A), removes inactive lists, and drops seeded query immediately on unmount', async () => {
    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const itemB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 });

    // Part 1: background GET with [A, B] resolved-before-setData -> forgetReviewedMail -> hanging & 500 -> unmount drops cache immediately (gcTime: 0)
    for (const reloadOutcome of ['hanging', '500'] as const) {
      const bgGet = createDeferred<Page<EmailReviewItemDto>>();
      const reloadGet = createDeferred<Page<EmailReviewItemDto>>();
      let listCalls = 0;

      mockEmailReviewsApi({
        items: [itemA, itemB],
        handler: (req) => {
          if (req.method === 'GET' && req.path === '/emails/reviews') {
            listCalls += 1;
            if (listCalls === 1) return { total: 11, items: [itemA, itemB] };
            if (listCalls === 2) return bgGet.promise;
            return reloadGet.promise;
          }
          return NOT_HANDLED;
        },
      });

      const session = reviewSession(['email.handle']);
      const queryClient = createTestQueryClient();
      const wrapper = session.createWrapper(queryClient);
      const view = nextReviewView();
      const q = { line: 'CRS' as const, status: 'TODO' as const, page: 1, page_size: 10 };
      const listKey = emailReviewKeys.list(ME_ID, view, q);
      const inactiveKey = emailReviewKeys.list(ME_ID, view, {
        line: 'CRS',
        status: 'DONE',
        page: 1,
        page_size: 10,
      });
      queryClient.setQueryData<ReviewListPage>(inactiveKey, {
        total: 1,
        items: [itemB],
        startedSeq: 0,
      });

      const hook = renderHook(() => useListEmailReviews(view, q, true), { wrapper });
      await waitForSafe(() => hook.result.current.isSuccess, 'GET danh sách #1 phải xong');
      expect(listCalls).toBe(1);

      const oldQuery = queryClient.getQueryCache().find({ queryKey: listKey, exact: true })!;
      expectSafe(oldQuery !== undefined, 'Phải có Query danh sách cũ');

      void queryClient.refetchQueries({ queryKey: listKey, exact: true });
      await waitForSafe(() => listCalls === 2, 'GET nền #2 phải đang chạy');

      let updateCountBeforeForget = -1;
      await act(async () => {
        bgGet.resolve({ total: 11, items: [itemA, itemB] });
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        updateCountBeforeForget = oldQuery.state.dataUpdateCount;
        forgetReviewedMail(queryClient, ME_ID, 501);
      });
      await settle();

      expectSafe(
        updateCountBeforeForget === 1,
        'Phải gọi forgetReviewedMail trước khi setData của GET nền #2 chạy',
      );
      expectSafe(
        oldQuery.state.dataUpdateCount === 2,
        'Đối chứng rằng GET nền #2 đã resolved trước forgetReviewedMail nên setData vẫn ghi vào Query mồ côi',
      );
      expectSafe(
        queryClient.getQueryCache().find({ queryKey: inactiveKey, exact: true }) === undefined,
        'Danh sách không có observer (dù không chứa A) phải bị gỡ hẳn khỏi cache',
      );

      const freshQuery = queryClient.getQueryCache().find({ queryKey: listKey, exact: true });
      expectSafe(
        freshQuery !== undefined && freshQuery !== oldQuery,
        'Cache đang dùng phải là Query mới thay thế Query cũ',
      );
      const cached = queryClient.getQueryData<ReviewListPage>(listKey);
      expectSafe(
        cached !== undefined &&
          cached.total === 10 &&
          cached.items.length === 1 &&
          cached.items[0]?.email.id === 502,
        'Cache đang dùng phải bỏ A, còn B và giảm total từ 11 xuống 10',
      );
      expect(listCalls).toBe(3);

      if (reloadOutcome === '500') {
        reloadGet.reject(apiError(500, 'INTERNAL_ERROR'));
        await waitForSafe(
          () => hook.result.current.isError,
          'GET #3 trả 500 phải đưa hook vào trạng thái lỗi',
        );
        const cachedAfter500 = queryClient.getQueryData<ReviewListPage>(listKey);
        expectSafe(
          cachedAfter500 !== undefined &&
            cachedAfter500.total === 10 &&
            cachedAfter500.items.length === 1 &&
            cachedAfter500.items[0]?.email.id === 502,
          'Sau khi GET #3 trả 500, cache vẫn không có A, còn B và total 10',
        );
      } else {
        // Resolve GET #3 before unmount so fetchStatus is idle and gcTime: 0 runs immediately.
        reloadGet.resolve({ total: 10, items: [itemB] });
        await settle();
      }

      // Unmounting MUST drop the seeded list query immediately (gcTime: 0, NOT 5 min from setQueryData)!
      hook.unmount();
      await settle();
      expectSafe(
        queryClient.getQueryCache().find({ queryKey: listKey, exact: true }) === undefined,
        'Tháo màn thì Query danh sách đã gieo phải rời cache ngay (gcTime: 0)',
      );
    }

    // Part 2: Initial load in flight (data === undefined) resolved-before-setData -> no seed, orphan isolated, 1 fresh GET
    {
      const firstGet = createDeferred<Page<EmailReviewItemDto>>();
      const secondGet = createDeferred<Page<EmailReviewItemDto>>();
      let listCalls = 0;

      mockEmailReviewsApi({
        items: [],
        handler: (req) => {
          if (req.method === 'GET' && req.path === '/emails/reviews') {
            listCalls += 1;
            return listCalls === 1 ? firstGet.promise : secondGet.promise;
          }
          return NOT_HANDLED;
        },
      });

      const session = reviewSession(['email.handle']);
      const queryClient = createTestQueryClient();
      const wrapper = session.createWrapper(queryClient);
      const view = nextReviewView();
      const q = { line: 'CRS' as const, status: 'TODO' as const, page: 1, page_size: 10 };
      const listKey = emailReviewKeys.list(ME_ID, view, q);

      const hook = renderHook(() => useListEmailReviews(view, q, true), { wrapper });
      await waitForSafe(() => listCalls === 1, 'GET lần đầu #1 phải đang chạy');
      const oldQuery = queryClient.getQueryCache().find({ queryKey: listKey, exact: true })!;

      let dataBeforeForget: unknown = 'UNSET';
      await act(async () => {
        firstGet.resolve({ total: 2, items: [itemA, itemB] });
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        dataBeforeForget = oldQuery.state.data;
        forgetReviewedMail(queryClient, ME_ID, 501);
      });
      await settle();

      expectSafe(dataBeforeForget === undefined, 'Phải gọi forgetReviewedMail khi chưa có dữ liệu');
      expectSafe(
        (oldQuery.state.data as ReviewListPage | undefined)?.items.length === 2,
        'GET lần đầu đã resolved chỉ được ghi vào Query mồ côi',
      );
      expectSafe(
        queryClient.getQueryData(listKey) === undefined && hook.result.current.data === undefined,
        'Danh sách đang tải lần đầu không được nhận dữ liệu từ Query mồ côi',
      );
      expect(listCalls).toBe(2);

      secondGet.resolve({ total: 1, items: [itemB] });
      await waitForSafe(
        () => hook.result.current.data?.items[0]?.email.id === 502,
        'GET #2 trả về phải cập nhật đúng B',
      );
      expect(listCalls).toBe(2);
    }

    // Part 3: Active list NOT containing A with background GET resolved-before-setData -> still replaced so orphan cannot inject A!
    {
      const bgGet = createDeferred<Page<EmailReviewItemDto>>();
      const reloadGet = createDeferred<Page<EmailReviewItemDto>>();
      let listCalls = 0;

      mockEmailReviewsApi({
        items: [],
        handler: (req) => {
          if (req.method === 'GET' && req.path === '/emails/reviews') {
            listCalls += 1;
            if (listCalls === 1) return { total: 5, items: [itemB] };
            if (listCalls === 2) return bgGet.promise;
            return reloadGet.promise;
          }
          return NOT_HANDLED;
        },
      });

      const session = reviewSession(['email.handle']);
      const queryClient = createTestQueryClient();
      const wrapper = session.createWrapper(queryClient);
      const view = nextReviewView();
      const q = { line: 'CRS' as const, status: 'TODO' as const, page: 1, page_size: 10 };
      const listKey = emailReviewKeys.list(ME_ID, view, q);

      const hook = renderHook(() => useListEmailReviews(view, q, true), { wrapper });
      await waitForSafe(() => hook.result.current.isSuccess, 'GET #1 phải xong');
      const oldQuery = queryClient.getQueryCache().find({ queryKey: listKey, exact: true })!;

      void queryClient.refetchQueries({ queryKey: listKey, exact: true });
      await waitForSafe(() => listCalls === 2, 'GET nền #2 phải đang chạy');

      await act(async () => {
        bgGet.resolve({ total: 6, items: [itemA, itemB] });
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        forgetReviewedMail(queryClient, ME_ID, 501);
      });
      await settle();

      expectSafe(oldQuery.state.dataUpdateCount === 2, 'GET nền #2 chỉ được ghi vào Query mồ côi');
      const cached = queryClient.getQueryData<ReviewListPage>(listKey);
      expectSafe(
        cached !== undefined &&
          cached.total === 5 &&
          cached.items.length === 1 &&
          cached.items[0]?.email.id === 502,
        'Danh sách đang mở không chứa A vẫn phải bị thay Query để GET nền không bơm A vào cache',
      );
      expect(listCalls).toBe(3);
    }
  });

  it('M26 (two observers): every observer of the same list and summary key moves to the replacement query, gets the filtered copy then the fresh data, with exactly one GET each', async () => {
    const itemA = makeReviewItem({ id: 501, reading_hash: REVIEW_HASH_1 });
    const itemB = makeReviewItem({ id: 502, reading_hash: REVIEW_HASH_2 });
    const itemC = makeReviewItem({ id: 503, reading_hash: REVIEW_HASH_1 });
    // Bản mới khác bản cũ ở mọi số đếm, để bản cũ quay lại không bị nhận nhầm là bản mới.
    const oldSummary = makeSummary([itemA, itemB]);
    const newSummary = makeSummary([itemB, itemC], {
      total: 8,
      reviewed: 4,
      stale: 1,
      unreviewed: 3,
      unmatched: 3,
      unknown_line: 5,
      meets_target: false,
      fields: oldSummary.fields.map((field) => ({ ...field, correct: 3, wrong: 1, rate: 0.75 })),
    });
    const reloadList = createDeferred<Page<EmailReviewItemDto>>();
    const reloadSummary = createDeferred<ReturnType<typeof makeSummary>>();
    let listCalls = 0;
    let summaryCalls = 0;

    mockEmailReviewsApi({
      items: [],
      handler: (req) => {
        if (req.method === 'GET' && req.path === '/emails/reviews') {
          listCalls += 1;
          return listCalls === 1 ? { total: 11, items: [itemA, itemB] } : reloadList.promise;
        }
        if (req.method === 'GET' && req.path === '/emails/reviews/summary') {
          summaryCalls += 1;
          return summaryCalls === 1 ? structuredClone(oldSummary) : reloadSummary.promise;
        }
        return NOT_HANDLED;
      },
    });

    const session = reviewSession(['email.handle']);
    const queryClient = createTestQueryClient();
    const wrapper = session.createWrapper(queryClient);
    const view = nextReviewView();
    const q = { line: 'CRS' as const, status: 'TODO' as const, page: 1, page_size: 10 };
    const listKey = emailReviewKeys.list(ME_ID, view, q);
    const summaryKey = emailReviewKeys.summary(ME_ID, view, { line: 'CRS' });

    // Separate roots: inside one component a re-render would re-attach the forgotten observer by itself.
    const renderOne = () =>
      renderHook(
        () => ({
          list: useListEmailReviews(view, q, true),
          summary: useEmailReviewSummary(view, { line: 'CRS' }, true),
        }),
        { wrapper },
      );
    const hooks = [renderOne(), renderOne()];
    await waitForSafe(
      () =>
        hooks.every(
          ({ result }) => result.current.list.isSuccess && result.current.summary.isSuccess,
        ),
      'Cả hai nơi xem phải tải xong lần đầu',
    );
    await settle();
    const cache = queryClient.getQueryCache();
    const observersOf = (queryKey: readonly unknown[]) =>
      cache.find({ queryKey, exact: true })?.getObserversCount();
    expect([listCalls, summaryCalls]).toEqual([1, 1]);
    expect([observersOf(listKey), observersOf(summaryKey)]).toEqual([2, 2]);
    const startedSeq = queryClient.getQueryData<ReviewListPage>(listKey)!.startedSeq;
    for (const { result } of hooks) {
      expectSafeEqual(
        result.current.list.data,
        { total: 11, items: [itemA, itemB], startedSeq },
        'Trước khi mất thư, cả hai nơi xem phải có đủ A và B',
      );
      expectSafeEqual(
        result.current.summary.data,
        oldSummary,
        'Trước khi mất thư, cả hai nơi xem phải có tổng hợp cũ',
      );
    }

    // One mail is lost: later GETs start after the mark, so they carry a newer startedSeq.
    act(() => {
      markMailHidden(ME_ID, 0, 501, apiError(404, 'NOT_FOUND'));
      forgetReviewedMail(queryClient, ME_ID, 501);
    });
    await settle();

    expect([listCalls, summaryCalls]).toEqual([2, 2]);
    for (const { result } of hooks) {
      expectSafeEqual(
        result.current.list.data,
        { total: 10, items: [itemB], startedSeq },
        'Cả hai nơi xem phải nhận bản đã lọc A trong lúc chờ GET mới',
      );
      expectSafe(
        result.current.summary.data === undefined,
        'Cả hai nơi xem phải bỏ tổng hợp cũ trong lúc chờ GET mới',
      );
    }
    expect([observersOf(listKey), observersOf(summaryKey)]).toEqual([2, 2]);

    reloadList.resolve({ total: 9, items: [itemB, itemC] });
    reloadSummary.resolve(structuredClone(newSummary));
    await settle();

    const seqAfterMark = currentMarkSeq();
    expectSafe(seqAfterMark > startedSeq, 'GET mới phải bắt đầu sau dấu ẩn');
    for (const { result } of hooks) {
      expectSafeEqual(
        result.current.list.data,
        { total: 9, items: [itemB, itemC], startedSeq: seqAfterMark },
        'Cả hai nơi xem phải nhận đủ dữ liệu mới',
      );
      expectSafeEqual(
        result.current.summary.data,
        newSummary,
        'Cả hai nơi xem phải nhận tổng hợp mới',
      );
    }
    expect([listCalls, summaryCalls]).toEqual([2, 2]);
    for (const { unmount } of hooks) unmount();
  });
});
