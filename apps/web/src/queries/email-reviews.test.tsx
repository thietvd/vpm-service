import { act, renderHook } from '@testing-library/react';
import type { EmailReviewItemDto, SaveEmailReviewInput } from '@vpm/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { createDeferred } from '../../test/helpers/deferred';
import {
  allCorrect,
  makeReviewItem,
  mockEmailReviewsApi,
  NOT_HANDLED,
  REVIEW_HASH_1,
  reviewSession,
  settle,
  setupEmailReviewTests,
} from '../../test/helpers/email-reviews';
import { createTestQueryClient } from '../../test/helpers/query';
import { expectSafeEqual } from '../../test/helpers/safe-expect';
import {
  emailReviewKeys,
  nextReviewView,
  reviewLockId,
  useEmailReviewSummary,
  useEmailReviewWrite,
  useListEmailReviews,
} from './email-reviews';

const INPUT: SaveEmailReviewInput = {
  base_version: 0,
  reading_hash: REVIEW_HASH_1,
  correct: allCorrect(),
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

    // Without acknowledgeReload, saving B again returns busy; after acknowledgeReload it succeeds.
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
});
