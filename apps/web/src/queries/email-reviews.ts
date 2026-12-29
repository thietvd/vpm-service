import type { QueryClient, UseQueryResult } from '@tanstack/react-query';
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
import { useCallback } from 'react';
import { http } from '../api/http';
import { useSessionReady } from '../session/useSessionReady';
import type { CustomerWriteBase } from './customers';
import { dropEquipmentSearches, purgeMails } from './mailbox';
import { useScopedQuery } from './scoped-query';
import {
  acknowledgeScopedReload,
  runScopedWrite,
  useScopedWrite,
  useScopedWriteState,
  type ScopedWriteResult,
} from './scoped-write';

export type ReviewAccessEvent =
  | { type: 'denied'; userId: number | null; error: ApiRequestError }
  | { type: 'gone'; userId: number | null; emailId: number };

const reviewAccessListeners = new Set<(event: ReviewAccessEvent) => void>();
let reviewDenySeq = 0;
let reviewViewCounter = 0;

function notifyReviewAccess(event: ReviewAccessEvent): void {
  for (const listener of Array.from(reviewAccessListeners)) {
    listener(event);
  }
}

const userReviewFilter = (userId: number | null) => ({
  queryKey: ['emailReviews'] as const,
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
export function refreshReviewsAfterCancel(queryClient: QueryClient, userId: number | null): void {
  const seq = reviewDenySeq;
  const filter = userReviewFilter(userId);
  void queryClient.cancelQueries(filter).then(() => {
    if (reviewDenySeq === seq) {
      void queryClient.invalidateQueries(filter);
    }
  });
}

/**
 * Single revocation path for any 403 across list, summary, source, or PUT.
 * Notifies mounted screens synchronously first, then purges all cached copies for `userId`.
 */
export function denyReviews(
  queryClient: QueryClient,
  userId: number | null,
  error: ApiRequestError,
): void {
  reviewDenySeq += 1;
  notifyReviewAccess({ type: 'denied', userId, error });
  purgeMails(queryClient, userId);
  dropEquipmentSearches(queryClient, userId);
  const filter = userReviewFilter(userId);
  void queryClient.cancelQueries(filter);
  queryClient.removeQueries(filter);
}

/**
 * Single path for a PUT returning 404 (mail missing or moved out of scope).
 * Hides the mail immediately, purges mailbox copies, cancels in-flight GETs, then reloads.
 */
export function dropReviewedMail(
  queryClient: QueryClient,
  userId: number | null,
  emailId: number,
): void {
  notifyReviewAccess({ type: 'gone', userId, emailId });
  purgeMails(queryClient, userId);
  refreshReviewsAfterCancel(queryClient, userId);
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
): UseQueryResult<Page<EmailReviewItemDto>, Error> {
  const { ready, userId, isReadyNow } = useSessionReady({ permission: 'email.handle' });
  return useScopedQuery<Page<EmailReviewItemDto>>({
    queryKey: emailReviewKeys.list(userId, view, q),
    ready,
    isReadyNow,
    queryFn: (signal) => listEmailReviews(http, q, signal),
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
    isReadyNow,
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

export function useEmailReviewWrite(emailId: number): EmailReviewHandle {
  const { userId, isReadyNow } = useSessionReady({ permission: 'email.handle' });
  const { deps, scopeGenAtRender } = useScopedWrite();
  const lockId = reviewLockId(emailId);
  const syncState = useScopedWriteState(userId, scopeGenAtRender, lockId);

  const save = useCallback<EmailReviewHandle['save']>(
    async ({ input, expectedScope }) => {
      const result = await runScopedWrite<EmailReviewItemDto>(deps, {
        ready: isReadyNow(),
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
          dropReviewedMail(deps.queryClient, userId, emailId);
        }
      }
      return result;
    },
    [deps, isReadyNow, userId, lockId, emailId],
  );

  const acknowledgeReload = useCallback(
    (expectedScope: number) => {
      acknowledgeScopedReload(userId, expectedScope, lockId);
    },
    [userId, lockId],
  );

  return { deps, scopeGenAtRender, syncState, save, acknowledgeReload };
}
