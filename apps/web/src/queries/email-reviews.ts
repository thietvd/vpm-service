import type { Query, QueryClient, UseQueryResult } from '@tanstack/react-query';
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
  Page,
  SaveEmailReviewInput,
} from '@vpm/shared';
import { useCallback, useState } from 'react';
import { http } from '../api/http';
import { useSessionReady } from '../session/useSessionReady';
import type { CustomerWriteBase } from './customers';
import {
  currentMarkSeq,
  isMailHiddenSince,
  markMailHidden,
  markMailsReloaded,
  markMailsRevoked,
} from './mail-marks';
import { dropEquipmentSearches, purgeMails, refreshMails } from './mailbox';
import { useScopedQuery } from './scoped-query';
import {
  acknowledgeScopedReload,
  runScopedWrite,
  useScopedWrite,
  useScopedWriteState,
  type ScopedWriteResult,
} from './scoped-write';

export type ReviewListPage = Page<EmailReviewItemDto> & { startedSeq: number };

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

/**
 * Replaces an observed query so a fetch that already settled can only write to the orphan.
 * When `seed` is provided, builds the replacement with the original options (preserving `gcTime: 0`),
 * writes the filtered seed (`manual: true`), and invalidates it before re-attaching observers so
 * they render the filtered snapshot and issue exact 1 fresh GET.
 */
function replaceObservedQuery<TData = unknown>(
  queryClient: QueryClient,
  query: Query,
  seed?: TData,
): void {
  const observers = query.observers.slice();
  const cache = queryClient.getQueryCache();
  cache.remove(query);
  if (seed !== undefined) {
    const fresh = cache.build(queryClient, { ...query.options, queryKey: query.queryKey });
    fresh.setData(seed, { updatedAt: query.state.dataUpdatedAt, manual: true });
    fresh.invalidate();
  }
  for (const observer of observers) {
    observer.setOptions(observer.options);
  }
}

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
  void queryClient.cancelQueries(filter);
  queryClient.removeQueries(filter);
  refreshMails(queryClient);
}

/**
 * Isolates every cached review list and summary of `userId` after a mail leaves scope:
 * inactive queries are removed; observed lists are replaced with a filtered seed (removing `emailId`
 * and decrementing `total`, or without seed on initial load) so a resolved-before-setData GET can
 * only write to the orphan, and observed summaries are replaced without seed. Each replacement
 * automatically triggers exact 1 fresh GET via its attached observer.
 */
function scrubReviewCacheForMail(
  queryClient: QueryClient,
  userId: number | null,
  emailId: number,
): void {
  const cache = queryClient.getQueryCache();
  for (const query of cache.findAll({
    queryKey: ['emailReviews', 'list'],
    predicate: (q) => q.queryKey[2] === userId,
  })) {
    if (query.getObserversCount() === 0) {
      cache.remove(query);
      continue;
    }
    const data = query.state.data as ReviewListPage | undefined;
    if (data === undefined) {
      replaceObservedQuery(queryClient, query);
      continue;
    }
    const nextItems = data.items.filter((item) => item.email.id !== emailId);
    const removed = data.items.length - nextItems.length;
    const seed: ReviewListPage =
      removed > 0 ? { ...data, total: Math.max(0, data.total - removed), items: nextItems } : data;
    replaceObservedQuery(queryClient, query, seed);
  }
  for (const query of cache.findAll({
    queryKey: ['emailReviews', 'summary'],
    predicate: (q) => q.queryKey[2] === userId,
  })) {
    if (query.getObserversCount() === 0) {
      cache.remove(query);
    } else {
      replaceObservedQuery(queryClient, query);
    }
  }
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
        cache.remove(query);
      } else if (kind === 'detail') {
        if (query.getObserversCount() === 0) {
          cache.remove(query);
        } else {
          replaceObservedQuery(queryClient, query);
        }
      }
    }
  }

  for (const prefix of MAILBOX_LIST_KEYS) {
    for (const query of cache.findAll({ queryKey: prefix })) {
      const [, , owner] = query.queryKey;
      if (owner !== userId) {
        continue;
      }
      if (query.getObserversCount() === 0) {
        cache.remove(query);
      } else {
        replaceObservedQuery(queryClient, query);
      }
    }
  }
}

/**
 * Removes inactive review caches and replaces every observed review list and summary query of
 * `userId` (triggering exact 1 fresh list GET and 1 fresh summary GET with no duplicate refresh).
 * Called by the mounted EM-03 screen when `subscribeMailHidden` fires.
 */
export function forgetReviewedMail(
  queryClient: QueryClient,
  userId: number | null,
  emailId: number,
): void {
  scrubReviewCacheForMail(queryClient, userId, emailId);
}

/**
 * Single path for a PUT returning 404 (mail missing or moved out of scope).
 * Marks mail hidden (which synchronously notifies mounted EM-03 screens via `subscribeMailHidden`),
 * marks mailbox views to close open modals and reload, updates mailbox caches, and drops equipment
 * searches.
 */
export function dropReviewedMail(
  queryClient: QueryClient,
  userId: number | null,
  emailId: number,
  scope: number,
  error: ApiRequestError | null,
): void {
  markMailHidden(userId, scope, emailId, error);
  markMailsReloaded(userId);
  dropMailFromMailboxCache(queryClient, userId, emailId);
  dropEquipmentSearches(queryClient, userId);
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
