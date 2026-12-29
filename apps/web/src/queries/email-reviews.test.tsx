import { act, renderHook } from '@testing-library/react';
import type { EmailReviewItemDto, Page, SaveEmailReviewInput } from '@vpm/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { createDeferred } from '../../test/helpers/deferred';
import {
  apiError,
  makeReviewItem,
  ME_ID,
  mockEmailReviewsApi,
  NOT_HANDLED,
  REVIEW_HASH_1,
  reviewSession,
  settle,
  setupEmailReviewTests,
} from '../../test/helpers/email-reviews';
import { createTestQueryClient } from '../../test/helpers/query';
import { expectSafeEqual } from '../../test/helpers/safe-expect';
import { equipmentKeys } from './equipment';
import { mailboxKeys } from './mailbox';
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
  });

  afterEach(() => {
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

  it('T05-08: changing scope generation while save is in flight returns stale and skips invalidation', async () => {
    const deferred = createDeferred<EmailReviewItemDto>();
    mockEmailReviewsApi({
      handler: (req) => (req.method === 'PUT' ? deferred.promise : NOT_HANDLED),
    });
    const session = reviewSession(['email.handle']);
    const queryClient = createTestQueryClient();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    const wrapper = session.createWrapper(queryClient);

    const { result } = renderHook(() => useEmailReviewWrite(501), { wrapper });
    const expectedScope = result.current.scopeGenAtRender;

    const savePromise = result.current.save({ input: INPUT, expectedScope });
    session.bumpScopeGeneration();
    deferred.resolve(makeReviewItem({ id: 501 }));

    const outcome = await savePromise;
    expectSafeEqual(outcome, { status: 'stale' }, 'Đổi phạm vi giữa chừng phải trả về stale');
    expect(invalidateSpy).not.toHaveBeenCalled();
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

    const { result } = renderHook(
      () => ({ a: useEmailReviewWrite(501), b: useEmailReviewWrite(502) }),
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

  it('denyReviews notifies denied first, purges user mailbox/equipment/review caches, and leaves other users intact', () => {
    const queryClient = createTestQueryClient();
    const v1 = nextReviewView();
    const otherUserId = 99;

    queryClient.setQueryData(emailReviewKeys.list(ME_ID, v1, { line: 'CRS' }), {
      total: 1,
      items: [makeReviewItem({ id: 501 })],
    });
    queryClient.setQueryData(emailReviewKeys.list(otherUserId, v1, { line: 'CRS' }), {
      total: 1,
      items: [makeReviewItem({ id: 601 })],
    });
    queryClient.setQueryData(mailboxKeys.list(ME_ID, { page: 1 }), { total: 1, items: [] });
    queryClient.setQueryData(mailboxKeys.queue(ME_ID, { page: 1 }), { total: 1, items: [] });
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

  it('dropReviewedMail notifies gone, purges mailbox cache, cancels in-flight first GET before invalidating', async () => {
    const firstGet = createDeferred<Page<EmailReviewItemDto>>();
    const secondGet = createDeferred<Page<EmailReviewItemDto>>();
    let listCalls = 0;

    mockEmailReviewsApi({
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

    const wrapper = session.createWrapper(queryClient);
    const view = nextReviewView();
    const q = { line: 'CRS' as const, status: 'TODO' as const, page: 1, page_size: 10 };

    const { result } = renderHook(() => useListEmailReviews(view, q), { wrapper });
    await settle();
    expect(listCalls).toBe(1);

    const events: ReviewAccessEvent[] = [];
    const unsubscribe = subscribeReviewAccess((event) => events.push(event));
    try {
      dropReviewedMail(queryClient, ME_ID, 501);
      await settle();
    } finally {
      unsubscribe();
    }

    expectSafeEqual(
      events,
      [{ type: 'gone', userId: ME_ID, emailId: 501 }],
      'dropReviewedMail phải phát sự kiện gone đúng userId và emailId',
    );
    expectSafe(
      queryClient.getQueryCache().findAll({ queryKey: ['mailbox'] }).length === 0,
      'dropReviewedMail phải gọi purgeMails dọn cache hộp thư',
    );
    expect(listCalls).toBe(2);

    // Resolving the cancelled first GET late must NOT populate data!
    firstGet.resolve({ total: 1, items: [makeReviewItem({ id: 501 })] });
    await settle();
    expectSafe(result.current.data === undefined, 'GET đầu đã hủy về muộn không được dựng lại thư');

    // Resolving the second GET (started after cancel) populates the fresh page.
    secondGet.resolve({ total: 0, items: [] });
    await settle();
    expectSafe(result.current.data?.items.length === 0, 'GET mới sau khi hủy phải cập nhật đúng');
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
      const hook1 = renderHook(() => useEmailReviewWrite(501), { wrapper });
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
      const hook2 = renderHook(() => useEmailReviewWrite(502), { wrapper });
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

    const events: ReviewAccessEvent[] = [];
    const unsubscribe = subscribeReviewAccess((event) => events.push(event));

    try {
      const hook1 = renderHook(() => useEmailReviewWrite(501), { wrapper });
      const scope1 = hook1.result.current.scopeGenAtRender;
      const save1 = hook1.result.current.save({ input: INPUT, expectedScope: scope1 });
      hook1.unmount();

      put1.reject(apiError(404, 'NOT_FOUND'));
      const res1 = await save1;
      expectSafe(res1.status === 'error', 'PUT 404 cùng phiên phải trả error');
      expectSafeEqual(
        events,
        [{ type: 'gone', userId: ME_ID, emailId: 501 }],
        'Lớp ghi vẫn phải gọi dropReviewedMail sau khi component tháo',
      );

      const hook2 = renderHook(() => useEmailReviewWrite(502), { wrapper });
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
});
