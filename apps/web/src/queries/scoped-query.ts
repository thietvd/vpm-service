import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { useSession } from '../session/useSession';

class StaleScopeAbortError extends DOMException {
  constructor() {
    super('Aborted', 'AbortError');
  }
}

export interface UseScopedQueryOptions<T> {
  queryKey: readonly unknown[];
  ready: boolean;
  queryFn: (signal: AbortSignal) => Promise<T>;
  enabled?: boolean;
}

export function useScopedQuery<T>(opts: UseScopedQueryOptions<T>): UseQueryResult<T, Error> {
  const { getScopeGeneration } = useSession();
  const { queryKey, ready, queryFn, enabled = true } = opts;
  const capturedScope = getScopeGeneration();

  const query = useQuery<T, Error>({
    queryKey,
    queryFn: async ({ signal }) => {
      if (!ready || signal.aborted || getScopeGeneration() !== capturedScope) {
        throw new StaleScopeAbortError();
      }
      let result: T;
      try {
        result = await queryFn(signal);
      } catch (error) {
        if (signal.aborted || getScopeGeneration() !== capturedScope) {
          throw new StaleScopeAbortError();
        }
        throw error;
      }
      if (signal.aborted || getScopeGeneration() !== capturedScope) {
        throw new StaleScopeAbortError();
      }
      return result;
    },
    enabled: enabled && ready,
  });

  if (query.error instanceof StaleScopeAbortError) {
    const hasData = query.data !== undefined;
    return new Proxy(query, {
      get(target, prop, receiver) {
        if (prop === 'error') {
          return null;
        }
        if (prop === 'isError') {
          return false;
        }
        if (prop === 'status') {
          return hasData ? 'success' : 'pending';
        }
        if (prop === 'isPending') {
          return !hasData;
        }
        if (prop === 'isSuccess') {
          return hasData;
        }
        return Reflect.get(target, prop, receiver) as unknown;
      },
    });
  }

  return query;
}
