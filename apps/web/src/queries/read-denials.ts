import { hashKey, type QueryClient, type QueryKey } from '@tanstack/react-query';
import type { ApiRequestError } from '@vpm/api-client';

interface WatchedKey {
  denial: ApiRequestError | null;
  /** Các nơi đang xem khóa. Mỗi nơi một hàm riêng. */
  watchers: Set<() => void>;
  /** Nơi vừa rời trong nhịp này, có thể là effect chạy lại chứ chưa rời hẳn. */
  leaving: Set<() => void>;
}

/**
 * Bản duy nhất ghi khóa nào đang bị máy chủ từ chối. Nằm ngoài React nên có hiệu lực ngay và không mất
 * khi một khung bị gỡ rồi dựng lại.
 */
const watchedKeys = new WeakMap<QueryClient, Map<string, WatchedKey>>();

/**
 * Bản ghi vừa hết. Không còn nơi nào đang bật thì hủy lượt đọc còn treo, nếu không có mạng lại là nó tự
 * chạy. Nơi đang bật là nơi đọc khóa này mà không qua `useDeniedQuery`, vừa bị chặn: cho nó đọc lại.
 */
function settleReads(queryClient: QueryClient, queryHash: string): void {
  const query = queryClient.getQueryCache().get(queryHash);
  if (query === undefined) {
    return;
  }
  const filter = { queryKey: query.queryKey, exact: true };
  if (!query.isActive()) {
    void queryClient.cancelQueries(filter);
  } else if (query.state.data === undefined) {
    void queryClient.refetchQueries(filter);
  }
}

function forgetKey(queryClient: QueryClient, queryHash: string, watched: WatchedKey): void {
  watchedKeys.get(queryClient)?.delete(queryHash);
  if (watched.denial !== null) {
    settleReads(queryClient, queryHash);
  }
}

/** Khóa đang bị từ chối. Có bản ghi là mọi GET qua `useScopedQuery` của khóa bị chặn. */
export function denyReads(
  queryClient: QueryClient,
  queryKey: QueryKey,
  error: ApiRequestError,
): void {
  // Không nơi nào xem thì không có ai để bỏ bản ghi về sau.
  const watched = watchedKeys.get(queryClient)?.get(hashKey(queryKey));
  if (watched === undefined) {
    return;
  }
  watched.denial = error;
  for (const notify of Array.from(watched.watchers)) {
    notify();
  }
}

export function readDenial(queryClient: QueryClient, queryHash: string): ApiRequestError | null {
  return watchedKeys.get(queryClient)?.get(queryHash)?.denial ?? null;
}

/** Người dùng bấm thử lại. Khóa không bị từ chối thì không làm gì. */
export function allowReads(queryClient: QueryClient, queryHash: string): void {
  const watched = watchedKeys.get(queryClient)?.get(queryHash);
  if (watched === undefined || watched.denial === null) {
    return;
  }
  watched.denial = null;
  settleReads(queryClient, queryHash);
  for (const notify of Array.from(watched.watchers)) {
    notify();
  }
}

/**
 * Đăng ký một nơi xem. Nơi cuối cùng rời đi thì bỏ bản ghi, và hủy lượt đọc còn treo của khóa đó.
 *
 * Việc bỏ chờ tới cuối nhịp: `StrictMode` gỡ rồi chạy lại effect của cùng một nơi, nên số nơi xem có lúc
 * về 0 mà màn vẫn còn. `listener` là danh tính của nơi xem, mỗi nơi phải có một hàm riêng và giữ nguyên
 * hàm đó: nơi khác đăng ký khi các nơi cũ vừa rời hết là một màn mới, bắt đầu lại từ đầu.
 */
export function watchDenial(
  queryClient: QueryClient,
  queryKey: QueryKey,
  listener: () => void,
): () => void {
  const queryHash = hashKey(queryKey);
  const keys = watchedKeys.get(queryClient) ?? new Map<string, WatchedKey>();
  watchedKeys.set(queryClient, keys);
  const previous = keys.get(queryHash);
  if (previous?.watchers.size === 0 && !previous.leaving.has(listener)) {
    forgetKey(queryClient, queryHash, previous);
  }
  const watched: WatchedKey = keys.get(queryHash) ?? {
    denial: null,
    watchers: new Set(),
    leaving: new Set(),
  };
  keys.set(queryHash, watched);
  watched.watchers.add(listener);

  return () => {
    watched.watchers.delete(listener);
    watched.leaving.add(listener);
    queueMicrotask(() => {
      watched.leaving.clear();
      if (watched.watchers.size === 0 && keys.get(queryHash) === watched) {
        forgetKey(queryClient, queryHash, watched);
      }
    });
  };
}
