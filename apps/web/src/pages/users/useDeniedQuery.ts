import {
  hashKey,
  useQueryClient,
  type Query,
  type QueryKey,
  type UseQueryResult,
} from '@tanstack/react-query';
import { ApiRequestError } from '@vpm/api-client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { discardQuery } from '../../queries/evict-query';
import { holdReads } from '../../queries/held-reads';

export interface DeniedQueryHandle {
  deniedError: ApiRequestError | null;
  retry: () => void;
}

/**
 * GET trả 403 hoặc 404 thì hủy, xóa đúng khóa đó và làm trống ngay mọi nơi đang xem. Màn dùng
 * `deniedError` để tắt truy vấn cho đến khi người dùng bấm thử lại.
 *
 * Từ lúc bị từ chối tới lúc màn dựng xong với `deniedError`, truy vấn vẫn còn bật. Khoảng đó khóa bị
 * chặn đọc bằng `holdReads`, nên không GET nào tự phát. Chỉ có tác dụng với khóa đọc qua `useScopedQuery`.
 */
export function useDeniedQuery(queryKey: QueryKey, onDenied?: () => void): DeniedQueryHandle {
  const queryClient = useQueryClient();
  const keyHash = hashKey(queryKey);
  const [denied, setDenied] = useState<{ keyHash: string; error: ApiRequestError } | null>(null);
  const releaseRef = useRef<(() => void) | null>(null);
  const release = useCallback(() => {
    releaseRef.current?.();
    releaseRef.current = null;
  }, []);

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
        release();
        releaseRef.current = holdReads(queryClient, keyHash);
        setDenied({ keyHash, error });
        onDenied?.();
        void queryClient.cancelQueries({ queryKey: deniedKey, exact: true });
        discardQuery(queryClient, event.query as Query);
      }
    });
  }, [queryClient, keyHash, onDenied, release]);

  // Phải là effect thường và gọi hook này trước hook đọc: lúc bỏ dấu, truy vấn được tắt ngay sau đó.
  useEffect(() => {
    if (denied !== null) {
      release();
    }
  }, [denied, release]);
  // Màn bị gỡ trước khi kịp dựng lại.
  useEffect(() => release, [release]);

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
