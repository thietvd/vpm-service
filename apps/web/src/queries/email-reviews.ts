import type { UseQueryResult } from '@tanstack/react-query';
import { getEmailReviewSummary, listEmailReviews, saveEmailReview } from '@vpm/api-client';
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
import { useScopedQuery } from './scoped-query';
import {
  acknowledgeScopedReload,
  runScopedWrite,
  useScopedWrite,
  useScopedWriteState,
  type ScopedWriteResult,
} from './scoped-write';

let reviewViewCounter = 0;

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
    ({ input, expectedScope }) =>
      runScopedWrite<EmailReviewItemDto>(deps, {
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
      }),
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
