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
