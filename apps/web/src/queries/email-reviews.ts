import { useQueryClient, type QueryClient, type UseQueryResult } from '@tanstack/react-query';
import {
  ApiRequestError,
  getEmailReviewSummary,
  listEmailReviews,
  saveEmailReview,
} from '@vpm/api-client';
import type {
  EmailReviewItemDto,
  EmailReviewSummaryDto,
  EmailReviewSummaryQuery,
  ListEmailReviewsQuery,
  SaveEmailReviewInput,
} from '@vpm/shared';
import { useCallback, useMemo, useState } from 'react';
import { http } from '../api/http';
import { useSessionReady } from '../session/useSessionReady';
import type { CustomerWriteBase } from './customers';
import {
  currentMarkSeq,
  getRevocations,
  isMailHiddenSince,
  markMailHidden,
  markMailsReloaded,
  markMailsRevoked,
} from './mail-marks';
import { dropEquipmentSearches, purgeMails, refreshMails } from './mailbox';
import { discardQuery, evictQuery } from './evict-query';
import { forgetReviewedMail, type ReviewListPage } from './review-cache';
import { useScopedQuery, type ForbiddenHandler } from './scoped-query';
import {
  acknowledgeScopedReload,
  runScopedWrite,
  useScopedWrite,
  useScopedWriteState,
  type ScopedWriteResult,
} from './scoped-write';

export type { ReviewListPage };

export type ReviewAccessEvent = { type: 'denied'; userId: number | null; error: ApiRequestError };

const reviewAccessListeners = new Set<(event: ReviewAccessEvent) => void>();
const revokedReviewViews = new Map<number | null, number>();
let reviewDenySeq = 0;
let reviewViewCounter = 0;

const MAILBOX_LIST_KEYS = [
  ['mailbox', 'list'],
  ['mailbox', 'queue'],
  ['mailbox', 'queueAlert'],
] as const;

const MAILBOX_ITEM_KEYS = [
  ['mailbox', 'detail'],
  ['mailbox', 'source'],
] as const;

export function isReviewViewCurrent(userId: number | null, view: number): boolean {
  return view > (revokedReviewViews.get(userId) ?? 0);
}

function notifyReviewAccess(event: ReviewAccessEvent): void {
  for (const listener of Array.from(reviewAccessListeners)) {
    listener(event);
  }
}

const userReviewFilter = (
  userId: number | null,
  queryKey: readonly ['emailReviews'] | readonly ['emailReviews', 'list'] = ['emailReviews'],
) => ({
  queryKey,
  predicate: (query: { queryKey: readonly unknown[] }) => query.queryKey[2] === userId,
});

export function subscribeReviewAccess(listener: (event: ReviewAccessEvent) => void): () => void {
  reviewAccessListeners.add(listener);
  return () => {
    reviewAccessListeners.delete(listener);
  };
}

/**
 * Cancels every in-flight review query for `userId` and only starts a fresh invalidation after
 * cancellation settles, so an in-flight first GET (`data === undefined`) is never reused.
 */
export function refreshReviewsAfterCancel(
  queryClient: QueryClient,
  userId: number | null,
  queryKey: readonly ['emailReviews'] | readonly ['emailReviews', 'list'] = ['emailReviews'],
): void {
  const seq = reviewDenySeq;
  const filter = userReviewFilter(userId, queryKey);
  void queryClient.cancelQueries(filter).then(() => {
    if (reviewDenySeq === seq) {
      void queryClient.invalidateQueries(filter);
    }
  });
}

/**
 * Single revocation path for any 403 across list, summary, source, or PUT.
 * Revokes the current view token first so stale passive effects cannot issue GETs, then notifies
 * mounted screens synchronously, purges all cached copies for `userId`, and refreshes active
 * mailbox screens so they receive their own 403 and close any open edit modal.
 */
export function denyReviews(
  queryClient: QueryClient,
  userId: number | null,
  error: ApiRequestError,
): void {
  revokedReviewViews.set(userId, reviewViewCounter);
  reviewDenySeq += 1;
  markMailsRevoked(userId);
  notifyReviewAccess({ type: 'denied', userId, error });
  purgeMails(queryClient, userId);
  dropEquipmentSearches(queryClient, userId);
  const filter = userReviewFilter(userId);
  for (const query of queryClient.getQueryCache().findAll(filter)) {
    discardQuery(queryClient, query);
  }
  refreshMails(queryClient);
}

/**
 * Drops mailbox cache entries for `emailId` and replaces active mailbox queries of `userId`.
 * Other emails' detail and list queries without observers are removed; active ones are replaced
 * with a fresh Query object so a fetch that already settled cannot write stale data to the new
 * query, and the observer automatically issues one fresh GET when enabled.
 * Other emails' source queries are left intact so open source panels on EM-03 cards are not disrupted.
 */
function dropMailFromMailboxCache(
  queryClient: QueryClient,
  userId: number | null,
  emailId: number,
): void {
  const cache = queryClient.getQueryCache();

  for (const prefix of MAILBOX_ITEM_KEYS) {
    for (const query of cache.findAll({ queryKey: prefix })) {
      const [, kind, owner, target] = query.queryKey;
      if (owner !== userId) {
        continue;
      }
      if (target === emailId) {
        discardQuery(queryClient, query);
      } else if (kind === 'detail') {
        evictQuery(queryClient, query);
      }
    }
  }

  for (const prefix of MAILBOX_LIST_KEYS) {
    for (const query of cache.findAll({ queryKey: prefix })) {
      const [, , owner] = query.queryKey;
      if (owner !== userId) {
        continue;
      }
      evictQuery(queryClient, query);
    }
  }
}

/**
 * Single path for a PUT returning 404 (mail missing or moved out of scope).
 * Marks mail hidden (which synchronously notifies mounted EM-03 screens via `subscribeMailHidden`),
 * scrubs EM-03 lists and summaries whether or not that screen is open, marks mailbox views to close
 * open modals and reload, updates mailbox caches, and drops equipment searches.
 */
export function dropReviewedMail(
  queryClient: QueryClient,
  userId: number | null,
  emailId: number,
  scope: number,
  error: ApiRequestError | null,
): void {
  markMailHidden(userId, scope, emailId, error);
  forgetReviewedMail(queryClient, userId, emailId);
  markMailsReloaded(userId);
  dropMailFromMailboxCache(queryClient, userId, emailId);
  dropEquipmentSearches(queryClient, userId);
}

/** For every GET that feeds EM-03, so a 403 revokes even when nothing listens to the query any more. */
export function useReviewForbidden(userId: number | null): ForbiddenHandler {
  const queryClient = useQueryClient();
  return useMemo(
    () => ({
      mark: () => getRevocations(userId).denied,
      handle: (error, startedDenied) => {
        // Đã thu hồi sau khi GET này bắt đầu: kết quả của lượt cũ, không được khóa lượt vừa thử lại.
        if (getRevocations(userId).denied === startedDenied) {
          denyReviews(queryClient, userId, error);
        }
      },
    }),
    [queryClient, userId],
  );
}

/** Monotonic view token so stale responses from a denied view never resurface on retry. */
export function nextReviewView(): number {
  reviewViewCounter += 1;
  return reviewViewCounter;
}

export const emailReviewKeys = {
  list: (userId: number | null, view: number, q?: Partial<ListEmailReviewsQuery>) =>
    ['emailReviews', 'list', userId, view, q ?? null] as const,
  summary: (userId: number | null, view: number, q?: Partial<EmailReviewSummaryQuery>) =>
    ['emailReviews', 'summary', userId, view, q ?? null] as const,
};

export const reviewLockId = (emailId: number) => `email-review:${emailId}` as const;

export const REVIEW_CANCEL_KEYS = [['emailReviews']] as const;
export const REVIEW_INVALIDATION_KEYS = [['emailReviews'], ['audit']] as const;

export function useListEmailReviews(
  view: number,
  q?: Partial<ListEmailReviewsQuery>,
  enabled = true,
): UseQueryResult<ReviewListPage, Error> {
  const { ready, userId, isReadyNow } = useSessionReady({ permission: 'email.handle' });
  return useScopedQuery<ReviewListPage>({
    queryKey: emailReviewKeys.list(userId, view, q),
    ready,
    isReadyNow: () => isReadyNow() && isReviewViewCurrent(userId, view),
    queryFn: async (signal) => {
      const startedSeq = currentMarkSeq();
      const page = await listEmailReviews(http, q, signal);
      return { ...page, startedSeq };
    },
    onForbidden: useReviewForbidden(userId),
    enabled,
    gcTime: 0,
  });
}

export function useEmailReviewSummary(
  view: number,
  q?: Partial<EmailReviewSummaryQuery>,
  enabled = true,
): UseQueryResult<EmailReviewSummaryDto, Error> {
  const { ready, userId, isReadyNow } = useSessionReady({ permission: 'email.handle' });
  return useScopedQuery<EmailReviewSummaryDto>({
    queryKey: emailReviewKeys.summary(userId, view, q),
    ready,
    isReadyNow: () => isReadyNow() && isReviewViewCurrent(userId, view),
    queryFn: (signal) => getEmailReviewSummary(http, q, signal),
    onForbidden: useReviewForbidden(userId),
    enabled,
    gcTime: 0,
  });
}

export interface EmailReviewHandle extends CustomerWriteBase {
  save(p: {
    input: SaveEmailReviewInput;
    expectedScope: number;
  }): Promise<ScopedWriteResult<EmailReviewItemDto>>;
}

export function useEmailReviewWrite(
  emailId: number,
  view: number,
  openSeq?: number,
): EmailReviewHandle {
  const { userId, isReadyNow } = useSessionReady({ permission: 'email.handle' });
  const { deps, scopeGenAtRender } = useScopedWrite();
  const [mountSeq] = useState(currentMarkSeq);
  const effectiveOpenSeq = openSeq ?? mountSeq;
  const lockId = reviewLockId(emailId);
  const syncState = useScopedWriteState(userId, scopeGenAtRender, lockId);

  const save = useCallback<EmailReviewHandle['save']>(
    async ({ input, expectedScope }) => {
      const result = await runScopedWrite<EmailReviewItemDto>(deps, {
        ready:
          isReadyNow() &&
          isReviewViewCurrent(userId, view) &&
          !isMailHiddenSince(userId, expectedScope, emailId, effectiveOpenSeq),
        userId,
        expectedScope,
        lockId,
        cancelKeys: REVIEW_CANCEL_KEYS,
        invalidateKeys: REVIEW_INVALIDATION_KEYS,
        refreshSession: 'never',
        request: async (ctx) => {
          const data = await saveEmailReview(http, emailId, input);
          ctx.assertScope();
          return data;
        },
      });
      if (result.status === 'error' && result.error instanceof ApiRequestError) {
        if (result.error.status === 403) {
          denyReviews(deps.queryClient, userId, result.error);
        } else if (result.error.status === 404) {
          dropReviewedMail(deps.queryClient, userId, emailId, expectedScope, result.error);
        }
      }
      return result;
    },
    [deps, isReadyNow, userId, view, effectiveOpenSeq, lockId, emailId],
  );

  const acknowledgeReload = useCallback(
    (expectedScope: number) => {
      acknowledgeScopedReload(userId, expectedScope, lockId);
    },
    [userId, lockId],
  );

  return { deps, scopeGenAtRender, syncState, save, acknowledgeReload };
}
