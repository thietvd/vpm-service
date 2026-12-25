import type { QueryClient, QueryKey } from '@tanstack/react-query';

export function readSettledQuery<T>(queryClient: QueryClient, queryKey: QueryKey): T | undefined {
  const state = queryClient.getQueryState<T>(queryKey);
  if (
    !state ||
    state.status !== 'success' ||
    state.fetchStatus !== 'idle' ||
    state.isInvalidated ||
    state.data === undefined
  ) {
    return undefined;
  }
  return state.data;
}
