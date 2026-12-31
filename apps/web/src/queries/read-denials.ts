import { hashKey, type Query, type QueryClient, type QueryKey } from '@tanstack/react-query';
import type { ApiRequestError } from '@vpm/api-client';

/** Mỗi lần bị từ chối, xin mở hay được mở là một `change` riêng. */
export type DenialListener = (change: object) => void;

interface Watcher {
  /** Nơi này có tự đọc khóa không. Nơi chỉ giữ bản ghi thì không phải chờ nó dựng xong. */
  isReader: boolean;
  /** `change` mới nhất mà lần dựng đã xong của nơi này đã nhận. */
  committed: object | null;
}

interface WatchedKey {
  denial: ApiRequestError | null;
  /** Lần từ chối `useScopedQuery` vừa nhận mà TanStack chưa báo. `isLost`: lượt đọc đã bị hủy, sẽ không báo nữa. */
  unreported: { error: ApiRequestError; isLost: boolean } | null;
  /** Người dùng đã bấm thử lại, đang chờ mọi nơi đọc dựng xong ở trạng thái tắt. Khóa vẫn bị chặn. */
  opening: object | null;
  /** Khóa vừa mở, chờ một nơi đọc dựng xong để xét lại các nơi không dùng `useDeniedQuery`. */
  opened: object | null;
  watchers: Map<DenialListener, Watcher>;
  /** Nơi vừa rời trong nhịp này, có thể là effect chạy lại chứ chưa rời hẳn. */
  leaving: Set<DenialListener>;
}

/**
 * Bản duy nhất ghi khóa nào đang bị máy chủ từ chối. Nằm ngoài React nên có hiệu lực ngay và không mất
 * khi một khung bị gỡ rồi dựng lại.
 */
const watchedKeys = new WeakMap<QueryClient, Map<string, WatchedKey>>();

/**
 * Cho truy vấn đang trống và không có lượt đọc nào đọc lại, nếu còn nơi bật. Lượt đọc là chung cho mọi nơi,
 * `useScopedQuery` tự chọn nơi đủ điều kiện để gửi, nên chỉ cần xin một lần.
 */
function readAgain(query: Query): void {
  if (query.state.data !== undefined || query.state.fetchStatus !== 'idle') {
    return;
  }
  const observer = query.observers.find(({ options }) => options.enabled !== false);
  void observer?.refetch({ cancelRefetch: false });
}

/** Lượt đọc còn treo mà không nơi nào bật thì hủy, nếu không có mạng lại là nó tự chạy. */
function cancelUnwatched(queryClient: QueryClient, query: Query): void {
  if (!query.isActive()) {
    void queryClient.cancelQueries({ queryKey: query.queryKey, exact: true });
  }
}

/**
 * Khóa đã mở hoặc không còn nơi xem nào. Nơi còn bật mà trống lúc này là nơi đọc khóa không qua
 * `useDeniedQuery`, vừa bị chặn: cho nó đọc lại.
 */
function settleReads(queryClient: QueryClient, queryHash: string): void {
  const query = queryClient.getQueryCache().get(queryHash);
  if (query === undefined || readDenial(queryClient, queryHash) !== null) {
    return;
  }
  cancelUnwatched(queryClient, query);
  readAgain(query);
}

function readersOf(watched: WatchedKey): Watcher[] {
  return Array.from(watched.watchers.values()).filter(({ isReader }) => isReader);
}

function announce(watched: WatchedKey, change: object): void {
  for (const notify of Array.from(watched.watchers.keys())) {
    notify(change);
  }
}

/**
 * Mở khóa khi mọi nơi đọc đã dựng xong với tin xin mở. Bản ghi còn nguyên tới lúc này nên lần dựng đó chắc
 * chắn đã tắt truy vấn. Từ đây mỗi nơi tự bật và tự đọc theo điều kiện của chính nó.
 */
function openWhenClosed(queryClient: QueryClient, queryHash: string, watched: WatchedKey): void {
  const { opening } = watched;
  if (opening === null) {
    return;
  }
  const readers = readersOf(watched);
  if (readers.some(({ committed }) => committed !== opening)) {
    return;
  }
  const change = {};
  // Lượt đọc còn treo lúc này là của tùy chọn cũ, có mạng lại là nó tự chạy. Hủy trước khi bỏ bản ghi.
  const query = queryClient.getQueryCache().get(queryHash);
  if (query !== undefined) {
    void queryClient.cancelQueries({ queryKey: query.queryKey, exact: true });
  }
  watched.denial = null;
  watched.unreported = null;
  watched.opening = null;
  watched.opened = readers.length > 0 ? change : null;
  announce(watched, change);
  if (readers.length === 0) {
    settleReads(queryClient, queryHash);
  }
}

function forgetKey(queryClient: QueryClient, queryHash: string, watched: WatchedKey): void {
  watchedKeys.get(queryClient)?.delete(queryHash);
  // Việc xin mở đang chờ của bản ghi này bỏ luôn: nơi đến sau có lượt đọc riêng, không được hủy lượt đó.
  watched.opening = null;
  if (watched.denial !== null || watched.opened !== null) {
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
  watched.unreported = null;
  watched.opening = null;
  announce(watched, {});
}

/**
 * GET vừa nhận 403 hoặc 404: chặn khóa ngay trong nhịp đó. TanStack báo lỗi trễ vài vi tác vụ, trong lúc đó
 * một lệnh làm mới hay hủy có thể thay lượt đọc, làm mất lỗi và gửi thêm GET. Chưa báo các nơi xem: việc đó
 * và việc dọn đi theo sự kiện của TanStack, hoặc `loseDenialReport` khi sự kiện đó đã mất. Trả `false` khi không có nơi
 * đọc nào theo dõi khóa, hoặc khóa đã bị chặn từ trước.
 */
export function noteDenial(
  queryClient: QueryClient,
  queryKey: QueryKey,
  error: ApiRequestError,
): boolean {
  const watched = watchedKeys.get(queryClient)?.get(hashKey(queryKey));
  if (watched === undefined || watched.denial !== null || readersOf(watched).length === 0) {
    return false;
  }
  watched.denial = error;
  watched.unreported = { error, isLost: false };
  return true;
}

/** Lượt đọc của lần từ chối này đã bị hủy trước khi TanStack báo: các nơi xem phải tự dọn. */
export function loseDenialReport(
  queryClient: QueryClient,
  queryKey: QueryKey,
  error: ApiRequestError,
): void {
  const watched = watchedKeys.get(queryClient)?.get(hashKey(queryKey));
  if (watched?.unreported?.error === error) {
    watched.unreported = { error, isLost: true };
    announce(watched, {});
  }
}

/** Lần từ chối đã chặn khóa mà TanStack sẽ không báo, nên dữ liệu theo nó chưa được dọn. */
export function lostDenial(queryClient: QueryClient, queryHash: string): ApiRequestError | null {
  const unreported = watchedKeys.get(queryClient)?.get(queryHash)?.unreported;
  return unreported?.isLost === true ? unreported.error : null;
}

/**
 * Truy vấn sắp bị thay hay bỏ. Lần từ chối mà nó vừa nhận nhưng chưa báo thì không còn giá trị: bản thay nó
 * được đọc lại bình thường.
 */
export function dropUnreportedDenial(queryClient: QueryClient, queryHash: string): void {
  const watched = watchedKeys.get(queryClient)?.get(queryHash);
  if (watched === undefined || watched.unreported === null) {
    return;
  }
  watched.denial = null;
  watched.unreported = null;
  watched.opening = null;
  announce(watched, {});
}

/** Khóa đang bị chặn đọc, kể cả khi TanStack chưa báo. */
export function readDenial(queryClient: QueryClient, queryHash: string): ApiRequestError | null {
  return watchedKeys.get(queryClient)?.get(queryHash)?.denial ?? null;
}

/** Lần từ chối để hiện lên màn: chỉ khi TanStack đã báo, hoặc sẽ không báo nữa, để màn đổi cùng lúc với mọi nơi nghe lỗi. */
export function shownDenial(queryClient: QueryClient, queryHash: string): ApiRequestError | null {
  const watched = watchedKeys.get(queryClient)?.get(queryHash);
  return watched?.unreported?.isLost === false ? null : (watched?.denial ?? null);
}

/**
 * Người dùng bấm thử lại. Đây mới là xin mở: khóa vẫn bị chặn tới khi mọi nơi đọc dựng xong ở trạng thái tắt,
 * xem `openWhenClosed`. Người dùng có thể vừa đổi luôn sang khóa khác, và observer của một nơi có thể còn bật
 * với tùy chọn cũ; mở ngay thì hoặc gửi thừa một GET, hoặc nơi đó không thấy gì đổi nên không bao giờ đọc.
 */
export function allowReads(queryClient: QueryClient, queryHash: string): void {
  const watched = watchedKeys.get(queryClient)?.get(queryHash);
  if (watched === undefined || watched.denial === null || watched.opening !== null) {
    return;
  }
  watched.opening = {};
  announce(watched, watched.opening);
  queueMicrotask(() => openWhenClosed(queryClient, queryHash, watched));
}

/**
 * Gọi sau mỗi lần dựng của một nơi đọc, với `change` mới nhất mà lần dựng đó đã nhận. Thử lại trong một
 * transition thì React có thể dựng gấp một lần trước đó, chưa có cả việc thử lại lẫn việc đổi khóa đi cùng:
 * lần dựng đó chưa nhận `change` nên chưa mở khóa.
 */
export function commitWatcher(
  queryClient: QueryClient,
  queryHash: string,
  listener: DenialListener,
  change: object | null,
): void {
  const watched = watchedKeys.get(queryClient)?.get(queryHash);
  const watcher = watched?.watchers.get(listener);
  if (watched === undefined || watcher === undefined) {
    return;
  }
  watcher.committed = change;
  if (change === null || (change !== watched.opening && change !== watched.opened)) {
    return;
  }
  // Chờ hết loạt effect đang chạy: observer của các nơi khác có thể chưa nhận tùy chọn mới.
  queueMicrotask(() => {
    openWhenClosed(queryClient, queryHash, watched);
    if (watched.opened === change) {
      watched.opened = null;
      settleReads(queryClient, queryHash);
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
  isReader = true,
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
    unreported: null,
    opening: null,
    opened: null,
    watchers: new Map(),
    leaving: new Set(),
  };
  keys.set(queryHash, watched);
  watched.watchers.set(listener, { isReader, committed: null });
  // Nơi đến giữa chừng cũng phải nhận tin, nếu không khóa chờ nó mãi.
  const pending = watched.opening ?? watched.opened;
  if (pending !== null) {
    listener(pending);
  }

  return () => {
    watched.watchers.delete(listener);
    watched.leaving.add(listener);
    queueMicrotask(() => {
      watched.leaving.clear();
      if (watched.watchers.size === 0 && keys.get(queryHash) === watched) {
        forgetKey(queryClient, queryHash, watched);
        return;
      }
      // Nơi vừa rời có thể là nơi cuối cùng mà việc mở khóa đang chờ, hoặc nơi sẽ xét lại sau khi mở.
      openWhenClosed(queryClient, queryHash, watched);
      if (watched.opened !== null && readersOf(watched).length === 0) {
        watched.opened = null;
        settleReads(queryClient, queryHash);
      }
    });
  };
}
