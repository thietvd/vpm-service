import {
  hashKey,
  useQueryClient,
  type Query,
  type QueryKey,
  type UseQueryResult,
} from '@tanstack/react-query';
import { ApiRequestError } from '@vpm/api-client';
import { useCallback, useEffect, useState } from 'react';
import { discardQuery } from '../../queries/evict-query';

export interface DeniedQueryHandle {
  deniedError: ApiRequestError | null;
  retry: () => void;
}

/**
 * GET trả 403 hoặc 404 thì hủy, xóa đúng khóa đó và làm trống ngay mọi nơi đang xem. Màn dùng
 * `deniedError` để tắt truy vấn cho đến khi người dùng bấm thử lại.
 */
export function useDeniedQuery(queryKey: QueryKey, onDenied?: () => void): DeniedQueryHandle {
  const queryClient = useQueryClient();
  const keyHash = hashKey(queryKey);
  const [denied, setDenied] = useState<{ keyHash: string; error: ApiRequestError } | null>(null);

  useEffect(() => {
    return queryClient.getQueryCache().subscribe((event) => {
      if (
        event.type !== 'updated' ||
        event.action.type !== 'error' ||
        event.query.queryHash !== keyHash
      ) {
        return;
      }
      const current = queryClient.getQueryCache().get(event.query.queryHash);
      if (current !== undefined && current !== event.query) {
        return;
      }
      const error: unknown = event.action.error;
      if (error instanceof ApiRequestError && (error.status === 403 || error.status === 404)) {
        const deniedKey = event.query.queryKey as QueryKey;
        setDenied({ keyHash, error });
        onDenied?.();
        void queryClient.cancelQueries({ queryKey: deniedKey, exact: true });
        discardQuery(queryClient, event.query as Query);
      }
    });
  }, [queryClient, keyHash, onDenied]);

  const retry = useCallback(() => setDenied(null), []);

  return { deniedError: denied?.keyHash === keyHash ? denied.error : null, retry };
}

/** Một nguồn chọn của màn. Bị từ chối thì không còn dữ liệu, dù truy vấn vẫn giữ bản cũ. */
export interface SourceState<T> {
  data: T | undefined;
  isPending: boolean;
  isReady: boolean;
  isFailed: boolean;
  retry: () => void;
}

export function toSourceState<T>(
  query: UseQueryResult<T, Error>,
  denied: DeniedQueryHandle,
): SourceState<T> {
  const isDenied = denied.deniedError !== null;
  return {
    data: isDenied ? undefined : query.data,
    isPending: !isDenied && query.isPending,
    isReady: !isDenied && query.isSuccess,
    isFailed: isDenied || query.isError,
    retry: isDenied ? denied.retry : () => void query.refetch(),
  };
}
