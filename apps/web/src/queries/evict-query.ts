import type { Query, QueryClient } from '@tanstack/react-query';

/**
 * Replaces an observed query so a fetch that already settled can only write to the orphan.
 * When `seed` is provided, builds the replacement with the original options (preserving `gcTime: 0`),
 * writes the filtered seed (`manual: true`), and invalidates it before re-attaching observers so
 * they render the filtered snapshot and issue exact 1 fresh GET.
 */
export function replaceObservedQuery<TData = unknown>(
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

/**
 * Drops everything a query holds. `query.reset()` and `resetQueries` keep the same Query, so a fetch
 * that already settled still writes to it; here it can only write to an orphan nobody watches.
 * Observers that are enabled read again from the server.
 */
export function evictQuery(queryClient: QueryClient, query: Query): void {
  if (query.getObserversCount() === 0) {
    queryClient.getQueryCache().remove(query);
  } else {
    replaceObservedQuery(queryClient, query);
  }
}

/**
 * Moves every observer to an empty query under the same key, without reading from the server.
 *
 * An observer still points at the last query that had data, but only hands it to `placeholderData`,
 * which nothing in this app uses. A query read through one of these functions must not start using it.
 * An observer rebuilds its `refetchInterval` the next time the query under it changes.
 */
function detachObservers(queryClient: QueryClient, query: Query): void {
  const observers = query.observers.slice();
  queryClient.getQueryCache().remove(query);
  for (const observer of observers) {
    const { options } = observer;
    // Gắn sang truy vấn mới khi đang tắt thì không GET. Trả lại đúng tùy chọn cũ để lần làm mới sau vẫn tính nơi này.
    observer.setOptions({ ...options, enabled: false });
    observer.options = options;
  }
}

/** Empties a query and keeps its key for whoever watches it. Nothing is read: the caller refreshes. */
export function emptyQuery(queryClient: QueryClient, query: Query): void {
  detachObservers(queryClient, query);
}

/** Drops a query and its key. Whoever still watches it sees nothing, and a refresh skips it. */
export function discardQuery(queryClient: QueryClient, query: Query): void {
  detachObservers(queryClient, query);
  const cache = queryClient.getQueryCache();
  const replacement = cache.get(query.queryHash);
  if (replacement !== undefined) {
    cache.remove(replacement);
  }
}
