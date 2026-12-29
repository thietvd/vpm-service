import {
  environmentManager,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import { useInsertionEffect, useRef } from 'react';
import { useSession } from '../session/useSession';
import { isLiveSessionReady } from '../session/useSessionReady';

class StaleScopeAbortError extends DOMException {
  constructor() {
    super('Aborted', 'AbortError');
  }
}

export interface UseScopedQueryOptions<T> {
  queryKey: readonly unknown[];
  ready: boolean;
  isReadyNow?: () => boolean;
  queryFn: (signal: AbortSignal) => Promise<T>;
  enabled?: boolean;
  gcTime?: number;
  /** In milliseconds. The query is not repeated while the tab is hidden or the query is disabled. */
  refetchInterval?: number;
}

export function useScopedQuery<T>(opts: UseScopedQueryOptions<T>): UseQueryResult<T, Error> {
  const queryClient = useQueryClient();
  const { getScopeGeneration, getLiveSession } = useSession();
  const { queryKey, ready, isReadyNow, queryFn, enabled = true, gcTime, refetchInterval } = opts;
  const capturedScope = getScopeGeneration();

  const committedReadiness = useRef({ ready, isReadyNow });
  useInsertionEffect(() => {
    committedReadiness.current = { ready, isReadyNow };
  }, [ready, isReadyNow]);

  const checkReadyNow = (): boolean => {
    const { ready: currentReady, isReadyNow: currentIsReadyNow } = committedReadiness.current;
    if (currentIsReadyNow !== undefined) {
      return currentIsReadyNow();
    }
    return currentReady && isLiveSessionReady(getLiveSession());
  };

  const defaultRetry = queryClient.defaultQueryOptions({ queryKey }).retry;

  return useQuery<T, Error>({
    queryKey,
    queryFn: async ({ signal }) => {
      const activeQuery = queryClient.getQueryCache().find({ queryKey, exact: true });
      const assertCurrent = (): void => {
        // The same Query may already own a replacement fetch after cancellation.
        if (signal.aborted) {
          throw new StaleScopeAbortError();
        }
        // The ref holds the latest render, so a query left from an older render must also meet the
        // condition it was created with.
        if (
          getScopeGeneration() === capturedScope &&
          (isReadyNow === undefined || isReadyNow()) &&
          checkReadyNow()
        ) {
          return;
        }
        if (
          activeQuery !== undefined &&
          queryClient.getQueryCache().find({ queryKey, exact: true }) === activeQuery
        ) {
          void queryClient.cancelQueries({ queryKey, exact: true });
        }
        throw new StaleScopeAbortError();
      };

      assertCurrent();
      let result: T;
      try {
        result = await queryFn(signal);
      } catch (error) {
        assertCurrent();
        throw error;
      }
      assertCurrent();
      return result;
    },
    retry: (failureCount, error) => {
      if (error instanceof StaleScopeAbortError) {
        return false;
      }
      if (defaultRetry === undefined) {
        return failureCount < (environmentManager.isServer() ? 0 : 3);
      }
      if (typeof defaultRetry === 'boolean') {
        return defaultRetry;
      }
      if (typeof defaultRetry === 'number') {
        return failureCount < defaultRetry;
      }
      return defaultRetry(failureCount, error);
    },
    enabled: enabled && ready,
    ...(gcTime !== undefined ? { gcTime } : {}),
    ...(refetchInterval !== undefined ? { refetchInterval } : {}),
  });
}
