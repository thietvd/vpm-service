import {
  hashKey,
  notifyManager,
  type Query,
  type QueryClient,
  type QueryKey,
} from '@tanstack/react-query';
import { ApiRequestError } from '@vpm/api-client';
import { discardQuery } from './evict-query';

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

type RefusalListener = (query: Query, error: ApiRequestError) => void;

const refusalListeners = new WeakMap<QueryClient, Set<RefusalListener>>();

export function isRefusal(error: unknown): error is ApiRequestError {
  return error instanceof ApiRequestError && (error.status === 403 || error.status === 404);
}

/** Các lần từ chối đã xử lý của mỗi truy vấn, nhận theo chính đối tượng lỗi: hai GET không bao giờ chung một lỗi. */
const settledRefusals = new WeakMap<Query, WeakSet<ApiRequestError>>();

/** Ghi nhận lần từ chối này. `false` là đã ghi từ trước. */
function markSettled(query: Query, error: ApiRequestError): boolean {
  const settled = settledRefusals.get(query) ?? new WeakSet<ApiRequestError>();
  if (settled.has(error)) {
    return false;
  }
  settledRefusals.set(query, settled.add(error));
  return true;
}

/**
 * Máy chủ vừa từ chối GET của `query`: chặn khóa, dọn những gì đi theo khóa (`onRefused`), hủy và bỏ đúng truy
 * vấn đó, rồi mới báo nơi nghe. Tất cả trong một nhịp và không nhờ React, nên màn đã gỡ, đang đổi khóa hay chưa
 * dựng lại thì vẫn dọn đủ.
 *
 * Khóa còn nơi đọc mà không nơi nào khai `watchDenial` thì để nguyên, lỗi tới màn như lỗi thường: bỏ truy vấn mà
 * không chặn được khóa thì nơi đọc đó tự GET lại mãi. Lần đó chưa xử lý gì nên không ghi nhận.
 *
 * Tin của lần đã xử lý mà tới lại thì bỏ: người dùng có thể đã bấm thử lại, xử lý nữa là mất yêu cầu mở khóa.
 */
export function settleRefusal(
  queryClient: QueryClient,
  query: Query,
  error: ApiRequestError,
  onRefused?: (error: ApiRequestError) => void,
): void {
  const isWatched = watchedKeys.get(queryClient)?.has(query.queryHash) === true;
  if (!isWatched && query.getObserversCount() > 0) {
    return;
  }
  // Ghi trước khi dọn và phát tin: hai bước đó có thể gây ra chính tin này lần nữa.
  if (!markSettled(query, error)) {
    return;
  }
  notifyManager.batch(() => {
    denyReads(queryClient, query.queryKey, error);
    onRefused?.(error);
    // Rời cache là lượt đọc đang chạy của truy vấn bị hủy luôn.
    discardQuery(queryClient, query);
    // Chụp trước khi phát: nơi nghe có thể gỡ nhau hoặc tự đăng ký lại ngay trong lúc nhận tin.
    for (const listener of Array.from(listenersOf(queryClient))) {
      listener(query, error);
    }
  });
}

/**
 * Nơi nghe của client. Lần đầu dùng thì nghe luôn sự kiện lỗi của TanStack: khóa đọc bằng `useQuery` thường chỉ có
 * tin đó. Chỉ một lượt nghe cho cả client, nên mỗi lỗi chỉ được dọn một lần dù có bao nhiêu nơi nghe.
 */
function listenersOf(queryClient: QueryClient): Set<RefusalListener> {
  const known = refusalListeners.get(queryClient);
  if (known !== undefined) {
    return known;
  }
  const listeners = new Set<RefusalListener>();
  refusalListeners.set(queryClient, listeners);
  const cache = queryClient.getQueryCache();
  cache.subscribe((event) => {
    if (event.type !== 'updated' || event.action.type !== 'error') {
      return;
    }
    const error: unknown = event.action.error;
    const current = cache.get(event.query.queryHash);
    // Truy vấn đã bị thay: tin này không còn nói về bản đang ở cache.
    if (isRefusal(error) && (current === undefined || current === event.query)) {
      settleRefusal(queryClient, event.query as Query, error);
    }
  });
  return listeners;
}

/**
 * Nghe mọi lần GET bị từ chối, của mọi khóa, để làm việc giao diện. Nơi nghe tự lọc khóa. Lúc nhận tin thì khóa đã
 * bị chặn và cache đã dọn xong.
 */
export function subscribeRefusals(queryClient: QueryClient, listener: RefusalListener): () => void {
  const listeners = listenersOf(queryClient);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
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
  watched.opening = null;
  announce(watched, {});
}

/** Khóa đang bị chặn đọc. */
export function readDenial(queryClient: QueryClient, queryHash: string): ApiRequestError | null {
  return watchedKeys.get(queryClient)?.get(queryHash)?.denial ?? null;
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
  // Không màn nào nghe tin thì lỗi của `useQuery` thường vẫn phải chặn được khóa.
  listenersOf(queryClient);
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
