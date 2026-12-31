import {
  hashKey,
  useQueryClient,
  type Query,
  type QueryKey,
  type UseQueryResult,
} from '@tanstack/react-query';
import { ApiRequestError } from '@vpm/api-client';
import { useCallback, useEffect, useInsertionEffect, useReducer, useRef, useState } from 'react';
import { discardQuery } from '../../queries/evict-query';
import {
  allowReads,
  commitWatcher,
  denyReads,
  lostDenial,
  shownDenial,
  watchDenial,
} from '../../queries/read-denials';

export interface DeniedQueryHandle {
  deniedError: ApiRequestError | null;
  retry: () => void;
}

/** Các lần từ chối đã gọi `onDenied`. Mỗi GET hỏng tạo một lỗi riêng nên lỗi là danh tính của lần đó. */
const cleanedDenials = new WeakSet<ApiRequestError>();

/**
 * GET trả 403 hoặc 404 thì hủy, xóa đúng khóa đó và làm trống ngay mọi nơi đang xem. Màn dùng
 * `deniedError` để tắt truy vấn cho đến khi người dùng bấm thử lại.
 *
 * `deniedError` đọc thẳng bản ghi chung của khóa ở `read-denials.ts`. Từ lúc có bản ghi, khóa bị chặn
 * đọc cho tới khi có nơi gọi `retry`, hoặc nơi xem cuối cùng rời khóa. Hai nơi cùng khóa thấy chung một
 * lỗi, một nơi thử lại thì cả hai mở, sau khi cả hai đã dựng xong với truy vấn tắt. Chỉ chặn được khóa đọc qua `useScopedQuery`.
 *
 * `onDenied` dọn những gì đi theo khóa này. Nhiều nơi cùng khóa cùng truyền vào thì mỗi lần từ chối chỉ
 * một nơi được gọi, nên phần dọn không được phụ thuộc vào nơi gọi.
 */
export function useDeniedQuery(queryKey: QueryKey, onDenied?: () => void): DeniedQueryHandle {
  const queryClient = useQueryClient();
  const keyHash = hashKey(queryKey);
  // Không dùng useSyncExternalStore: nó luôn dựng ở làn đồng bộ, nên `retry()` rồi đổi khóa trong một
  // transition sẽ dựng xen giữa với khóa cũ đang bật và gửi thừa một GET.
  const [seenChange, setSeenChange] = useState<object | null>(null);
  const [, rerender] = useReducer((count: number) => count + 1, 0);
  const deniedError = shownDenial(queryClient, keyHash);
  const rendered = useRef({ queryKey, deniedError });
  useInsertionEffect(() => {
    rendered.current = { queryKey, deniedError };
  });

  useEffect(() => {
    const unwatch = watchDenial(queryClient, rendered.current.queryKey, setSeenChange);
    // Bản ghi có thể đã đổi từ lúc dựng tới lúc này.
    if (shownDenial(queryClient, keyHash) !== rendered.current.deniedError) {
      rerender();
    }
    return unwatch;
  }, [queryClient, keyHash]);

  // Lần dựng đã nhận tin này vừa xong. Đứng sau effect đăng ký ở trên để báo lại mỗi khi đăng ký lại.
  useEffect(
    () => commitWatcher(queryClient, keyHash, setSeenChange, seenChange),
    [queryClient, keyHash, seenChange],
  );

  const clean = useCallback(
    (query: Query, error: ApiRequestError) => {
      const deniedKey = query.queryKey;
      denyReads(queryClient, deniedKey, error);
      if (onDenied !== undefined && !cleanedDenials.has(error)) {
        cleanedDenials.add(error);
        onDenied();
      }
      void queryClient.cancelQueries({ queryKey: deniedKey, exact: true });
      discardQuery(queryClient, query);
    },
    [queryClient, onDenied],
  );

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
        clean(event.query as Query, error);
      }
    });
  }, [queryClient, keyHash, clean]);

  // Lượt nhận từ chối bị hủy trước khi TanStack báo lỗi thì không có sự kiện nào ở trên: dọn ở đây.
  useEffect(() => {
    const error = lostDenial(queryClient, keyHash);
    const query = queryClient.getQueryCache().get(keyHash);
    if (error !== null && query !== undefined) {
      clean(query, error);
    }
  }, [queryClient, keyHash, clean, seenChange]);

  const retry = useCallback(() => allowReads(queryClient, keyHash), [queryClient, keyHash]);

  return { deniedError, retry };
}

/**
 * Giữ bản ghi từ chối của một khóa khi khung đọc nó tạm bị gỡ, để khung dựng lại vẫn chờ người dùng thử
 * lại. Nơi gọi phải sống lâu hơn khung đó.
 */
export function useKeepDenial(queryKey: QueryKey): void {
  const queryClient = useQueryClient();
  const keyHash = hashKey(queryKey);
  const [watcher] = useState(() => () => undefined);
  const latestKey = useRef(queryKey);
  useInsertionEffect(() => {
    latestKey.current = queryKey;
  });
  useEffect(
    () => watchDenial(queryClient, latestKey.current, watcher, false),
    [queryClient, keyHash, watcher],
  );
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
