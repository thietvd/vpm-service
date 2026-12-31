import { hashKey, type Query, type QueryClient, type QueryKey } from '@tanstack/react-query';
import type { ApiRequestError } from '@vpm/api-client';

/** Mỗi lần bị từ chối hay được mở là một `change` riêng. */
export type DenialListener = (change: object) => void;

interface WatchedKey {
  denial: ApiRequestError | null;
  /** Lần được mở còn chờ React dựng xong rồi mới đọc lại. */
  resuming: object | null;
  /** Các nơi đang xem khóa. Mỗi nơi một hàm riêng. */
  watchers: Set<DenialListener>;
  /** Nơi vừa rời trong nhịp này, có thể là effect chạy lại chứ chưa rời hẳn. */
  leaving: Set<DenialListener>;
}

/**
 * Bản duy nhất ghi khóa nào đang bị máy chủ từ chối. Nằm ngoài React nên có hiệu lực ngay và không mất
 * khi một khung bị gỡ rồi dựng lại.
 */
const watchedKeys = new WeakMap<QueryClient, Map<string, WatchedKey>>();

/**
 * Cho nơi đang bật mà trống và không có lượt đọc nào đọc lại. Đọc bằng tùy chọn của chính nơi đó: tùy chọn
 * chung của truy vấn có thể là của một nơi khác, đang tắt hoặc chưa sẵn sàng.
 */
function readAgain(query: Query): void {
  if (query.state.data !== undefined || query.state.fetchStatus !== 'idle') {
    return;
  }
  const active = query.observers.find(({ options: { enabled } }) => enabled !== false);
  void active?.refetch();
}

/** Lượt đọc còn treo mà không nơi nào bật thì hủy, nếu không có mạng lại là nó tự chạy. */
function cancelUnwatched(queryClient: QueryClient, query: Query): void {
  if (!query.isActive()) {
    void queryClient.cancelQueries({ queryKey: query.queryKey, exact: true });
  }
}

/**
 * Nơi xem cuối cùng đã rời khóa. Nơi còn bật lúc này là nơi đọc khóa mà không qua `useDeniedQuery`, vừa
 * bị chặn: cho nó đọc lại.
 */
function settleReads(queryClient: QueryClient, queryHash: string): void {
  const query = queryClient.getQueryCache().get(queryHash);
  if (query === undefined || readDenial(queryClient, queryHash) !== null) {
    return;
  }
  cancelUnwatched(queryClient, query);
  readAgain(query);
}

function forgetKey(queryClient: QueryClient, queryHash: string, watched: WatchedKey): void {
  watchedKeys.get(queryClient)?.delete(queryHash);
  if (watched.denial !== null || watched.resuming !== null) {
    // Chờ hết loạt effect đang chạy: observer của nơi vừa rời có thể chưa chuyển sang khóa mới.
    queueMicrotask(() => settleReads(queryClient, queryHash));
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
  watched.resuming = null;
  const change = {};
  for (const notify of Array.from(watched.watchers)) {
    notify(change);
  }
}

export function readDenial(queryClient: QueryClient, queryHash: string): ApiRequestError | null {
  return watchedKeys.get(queryClient)?.get(queryHash)?.denial ?? null;
}

/**
 * Người dùng bấm thử lại. Khóa không bị từ chối thì không làm gì. Không tự đọc ở đây: người dùng có thể
 * vừa đổi luôn sang khóa khác, chỉ sau khi React dựng xong mới biết khóa này còn được xem hay không.
 */
export function allowReads(queryClient: QueryClient, queryHash: string): void {
  const watched = watchedKeys.get(queryClient)?.get(queryHash);
  if (watched === undefined || watched.denial === null) {
    return;
  }
  watched.denial = null;
  const change = {};
  watched.resuming = change;
  const query = queryClient.getQueryCache().get(queryHash);
  if (query !== undefined) {
    cancelUnwatched(queryClient, query);
  }
  for (const notify of Array.from(watched.watchers)) {
    notify(change);
  }
}

/**
 * Gọi sau mỗi lần dựng, với khóa và lần báo mới nhất mà lần dựng đó đã nhận. Khóa vừa được mở mà nơi xem
 * vẫn đang bật thì không có thay đổi tùy chọn nào để nó tự đọc, nên phải cho đọc lại ở đây.
 *
 * Chờ hết loạt effect đang chạy mới xét: lúc này observer của nơi gọi và của các nơi khác có thể còn giữ
 * khóa hay tùy chọn của lần dựng trước.
 *
 * Thử lại trong một transition thì React có thể dựng gấp một lần trước đó, chưa có cả việc thử lại lẫn
 * việc đổi khóa đi cùng: lần dựng đó chưa nhận `change` nên không đọc.
 */
export function resumeReads(
  queryClient: QueryClient,
  queryHash: string,
  seenChange: object | null,
): void {
  const watched = watchedKeys.get(queryClient)?.get(queryHash);
  if (watched === undefined || watched.resuming === null || watched.resuming !== seenChange) {
    return;
  }
  queueMicrotask(() => {
    // Nơi khác đã xét xong, vừa bị từ chối lần nữa, hoặc không còn ai xem.
    if (
      watched.resuming !== seenChange ||
      watchedKeys.get(queryClient)?.get(queryHash) !== watched
    ) {
      return;
    }
    watched.resuming = null;
    const query = queryClient.getQueryCache().get(queryHash);
    if (query !== undefined) {
      readAgain(query);
    }
  });
}

/**
 * Đăng ký một nơi xem. Nơi cuối cùng rời đi thì bỏ bản ghi, và hủy lượt đọc còn treo của khóa đó.
 *
 * `StrictMode` gỡ rồi chạy lại effect của cùng một nơi, nên số nơi xem có lúc về 0 mà màn vẫn còn: bản
 * ghi chờ tới cuối nhịp. `listener` là danh tính của nơi xem, mỗi nơi phải có một hàm riêng và giữ nguyên
 * hàm đó. Chỉ chính nơi vừa rời đăng ký lại đúng khóa đó ngay sau đó mới giữ được bản ghi: nơi đó sang
 * khóa khác, hoặc nơi khác đến khi các nơi cũ đã rời hết, thì bắt đầu lại từ đầu.
 */
export function watchDenial(
  queryClient: QueryClient,
  queryKey: QueryKey,
  listener: DenialListener,
): () => void {
  const queryHash = hashKey(queryKey);
  const keys = watchedKeys.get(queryClient) ?? new Map<string, WatchedKey>();
  watchedKeys.set(queryClient, keys);
  for (const [hash, left] of Array.from(keys)) {
    const isBack = left.leaving.delete(listener) && hash === queryHash;
    const isNobodyBack = hash === queryHash ? !isBack : left.leaving.size === 0;
    if (left.watchers.size === 0 && isNobodyBack) {
      forgetKey(queryClient, hash, left);
    }
  }
  const watched: WatchedKey = keys.get(queryHash) ?? {
    denial: null,
    resuming: null,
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
