import {
  environmentManager,
  hashKey,
  useQuery,
  useQueryClient,
  type Query,
  type UseQueryResult,
} from '@tanstack/react-query';
import { ApiRequestError } from '@vpm/api-client';
import { useInsertionEffect, useRef } from 'react';
import { useSession } from '../session/useSession';
import { isLiveSessionReady } from '../session/useSessionReady';
import { readDenial } from './read-denials';

class StaleScopeAbortError extends DOMException {
  constructor() {
    super('Aborted', 'AbortError');
  }
}

/** Told about a 403 as soon as it arrives, before cancelling or removing the query can swallow it. */
export interface ForbiddenHandler {
  /** Read when the GET starts; given back to `handle`. */
  mark: () => number;
  handle: (error: ApiRequestError, mark: number) => void;
}

/** Điều kiện và cách đọc của một nơi, gắn vào `meta` của observer nơi đó. */
interface ScopedRead {
  canRead: () => boolean;
  queryFn: (signal: AbortSignal) => Promise<unknown>;
  onForbidden: ForbiddenHandler | undefined;
}

/**
 * Các nơi dùng `useScopedQuery` đang xem truy vấn mà lúc này đủ điều kiện đọc. TanStack dùng chung một lượt
 * đọc cho mọi nơi cùng khóa và chạy nó bằng tùy chọn của một nơi bất kỳ, nên phải hỏi mọi nơi, không chỉ nơi
 * đó.
 */
function findReads(query: Query | undefined): { read: ScopedRead; isEnabled: boolean }[] {
  return (query?.observers ?? []).flatMap(({ options }) => {
    const read = options.meta?.scopedRead as ScopedRead | undefined;
    return read?.canRead() === true ? [{ read, isEnabled: options.enabled !== false }] : [];
  });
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
  onForbidden?: ForbiddenHandler | undefined;
}

/**
 * Đọc dữ liệu trong phạm vi phiên hiện tại. GET chỉ gửi khi có nơi đang bật và đủ điều kiện, bằng `queryFn`
 * của chính nơi đó: `refetch()` khi mọi nơi đều tắt thì không gửi gì. Kết quả được nhận khi còn bất kỳ nơi nào
 * đủ điều kiện, dù nơi gửi đã rời đi.
 */
export function useScopedQuery<T>(opts: UseScopedQueryOptions<T>): UseQueryResult<T, Error> {
  const queryClient = useQueryClient();
  const { getScopeGeneration, getLiveSession } = useSession();
  const { queryKey, ready, isReadyNow, queryFn, enabled = true, gcTime, refetchInterval } = opts;
  const { onForbidden } = opts;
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

  const scopedRead: ScopedRead = {
    // The ref holds the latest render, so a query left from an older render must also meet the
    // condition it was created with.
    canRead: () =>
      getScopeGeneration() === capturedScope &&
      (isReadyNow === undefined || isReadyNow()) &&
      checkReadyNow(),
    queryFn,
    onForbidden,
  };

  const defaultRetry = queryClient.defaultQueryOptions({ queryKey }).retry;

  return useQuery<T, Error>({
    queryKey,
    queryFn: async ({ signal }) => {
      const queryHash = hashKey(queryKey);
      const query = queryClient.getQueryCache().get(queryHash);
      const drop = (): never => {
        // Lượt này đã bị hủy thì truy vấn có thể đang chạy lượt khác thay nó, không được đụng tới.
        if (!signal.aborted) {
          void queryClient.cancelQueries({ queryKey, exact: true });
        }
        throw new StaleScopeAbortError();
      };

      const sender = findReads(query).find(({ isEnabled }) => isEnabled)?.read;
      if (sender === undefined || readDenial(queryClient, queryHash) !== null) {
        return drop();
      }
      const sentScope = getScopeGeneration();
      const assertCurrent = (): void => {
        if (
          getScopeGeneration() !== sentScope ||
          readDenial(queryClient, queryHash) !== null ||
          findReads(query).length === 0
        ) {
          drop();
        }
      };

      const { onForbidden: forbidden } = sender;
      const mark = forbidden?.mark() ?? 0;
      let result: T;
      try {
        result = (await sender.queryFn(signal)) as T;
      } catch (error) {
        if (
          forbidden !== undefined &&
          error instanceof ApiRequestError &&
          error.status === 403 &&
          getScopeGeneration() === sentScope
        ) {
          forbidden.handle(error, mark);
        }
        assertCurrent();
        throw error;
      }
      assertCurrent();
      return result;
    },
    meta: { scopedRead },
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
