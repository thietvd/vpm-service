import type { QueryClient } from '@tanstack/react-query';
import type { EmailReviewItemDto, Page } from '@vpm/shared';
import { evictQuery, replaceObservedQuery } from './evict-query';

export type ReviewListPage = Page<EmailReviewItemDto> & { startedSeq: number };

/**
 * Isolates every cached review list and summary of `userId` after a mail leaves scope:
 * inactive queries are removed; observed lists are replaced with a filtered seed (removing `emailId`
 * and decrementing `total`, or without seed on initial load) so a resolved-before-setData GET can
 * only write to the orphan, and observed summaries are replaced without seed. Each replacement
 * automatically triggers exact 1 fresh GET via its attached observer.
 *
 * Every write that finds a mail gone calls this itself: EM-03 may already be closed by then.
 */
export function forgetReviewedMail(
  queryClient: QueryClient,
  userId: number | null,
  emailId: number,
): void {
  const cache = queryClient.getQueryCache();
  for (const query of cache.findAll({
    queryKey: ['emailReviews', 'list'],
    predicate: (q) => q.queryKey[2] === userId,
  })) {
    const data = query.state.data as ReviewListPage | undefined;
    if (data === undefined || query.getObserversCount() === 0) {
      evictQuery(queryClient, query);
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
    evictQuery(queryClient, query);
  }
}

const evictedListeners = new Set<(userId: number | null) => void>();

/** Told synchronously, before the cache is cleared: an open EM-03 also holds mails in its own state. */
export function subscribeReviewsEvicted(listener: (userId: number | null) => void): () => void {
  evictedListeners.add(listener);
  return () => {
    evictedListeners.delete(listener);
  };
}

/**
 * Drops every cached review list and summary of `userId` when the right to read mail is gone, not just
 * one mail. Without a watcher nothing is read; a screen still open reads again and the server decides.
 */
export function evictReviews(queryClient: QueryClient, userId: number | null): void {
  for (const listener of Array.from(evictedListeners)) {
    listener(userId);
  }
  for (const query of queryClient.getQueryCache().findAll({
    queryKey: ['emailReviews'],
    predicate: (q) => q.queryKey[2] === userId,
  })) {
    evictQuery(queryClient, query);
  }
}
