import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { useRef } from 'react';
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
}

export function useScopedQuery<T>(opts: UseScopedQueryOptions<T>): UseQueryResult<T, Error> {
  const queryClient = useQueryClient();
  const { getScopeGeneration, getLiveSession } = useSession();
  const { queryKey, ready, isReadyNow, queryFn, enabled = true } = opts;
  const capturedScope = getScopeGeneration();

  const latestReadinessRef = useRef({ ready, isReadyNow });
  // eslint-disable-next-line react-hooks/refs -- sync during render so layout effects/refetch read latest readiness
  latestReadinessRef.current = { ready, isReadyNow };

  const checkReadyNow = (): boolean => {
    const { ready: currentReady, isReadyNow: currentIsReadyNow } = latestReadinessRef.current;
    if (currentIsReadyNow !== undefined) {
      return currentIsReadyNow();
    }
    return currentReady && isLiveSessionReady(getLiveSession());
  };

  const defaultRetry = queryClient.getDefaultOptions().queries?.retry;

  return useQuery<T, Error>({
    queryKey,
    queryFn: async ({ signal }) => {
      const activeQuery = queryClient.getQueryCache().find({ queryKey, exact: true });
      const abortStale = (): never => {
        if (
          activeQuery !== undefined &&
          queryClient.getQueryCache().find({ queryKey, exact: true }) === activeQuery
        ) {
          void queryClient.cancelQueries({ queryKey, exact: true });
        }
        throw new StaleScopeAbortError();
      };

      if (!checkReadyNow() || signal.aborted || getScopeGeneration() !== capturedScope) {
        abortStale();
      }
      let result: T;
      try {
        result = await queryFn(signal);
      } catch (error) {
        if (signal.aborted || getScopeGeneration() !== capturedScope || !checkReadyNow()) {
          abortStale();
        }
        throw error;
      }
      if (signal.aborted || getScopeGeneration() !== capturedScope || !checkReadyNow()) {
        abortStale();
      }
      return result;
    },
    retry: (failureCount, error) => {
      if (error instanceof StaleScopeAbortError) {
        return false;
      }
      if (defaultRetry === undefined) {
        return failureCount < 3;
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
  });
}
