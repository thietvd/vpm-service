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
import { isRefusal, readDenial, settleRefusal } from './read-denials';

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

/** Dọn những bản khác trong cache đi theo khóa vừa bị từ chối. Màn có thể đã gỡ, nên không được đụng state. */
type RefusedHandler = (error: ApiRequestError) => void;

/** Lượt GET gửi sau cùng của mỗi truy vấn. Tin từ chối của lượt đã bị lượt khác thay thì không còn giá trị. */
const latestSends = new WeakMap<Query, object>();

/** Điều kiện và cách đọc của một nơi, gắn vào `meta` của observer nơi đó. */
interface ScopedRead {
  /** Lần dựng mới nhất còn xem đúng khóa đó và đủ điều kiện. Observer áp tùy chọn mới chậm hơn lần dựng. */
  canRead: () => boolean;
  /** Lần dựng mới nhất của nơi này còn bật. */
  isWanted: () => boolean;
  queryFn: (signal: AbortSignal) => Promise<unknown>;
  onForbidden: ForbiddenHandler | undefined;
  onRefused: RefusedHandler | undefined;
}

/**
 * Các nơi dùng `useScopedQuery` đang xem truy vấn mà lúc này đủ điều kiện đọc. TanStack dùng chung một lượt
 * đọc cho mọi nơi cùng khóa và chạy nó bằng tùy chọn của một nơi bất kỳ, nên phải hỏi mọi nơi, không chỉ nơi
 * đó.
 */
function findReads(query: Query | undefined): { read: ScopedRead; isEnabled: boolean }[] {
  return (query?.observers ?? []).flatMap(({ options }) => {
    const read = options.meta?.scopedRead as ScopedRead | undefined;
    return read?.canRead() === true
      ? [{ read, isEnabled: options.enabled !== false && read.isWanted() }]
      : [];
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
  /** Gọi đúng một lần cho mỗi lượt nhận 403 hoặc 404, xem `settleRefusal`. Lấy từ nơi gửi, lúc gửi. */
  onRefused?: RefusedHandler | undefined;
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
  const { onForbidden, onRefused } = opts;
  const capturedScope = getScopeGeneration();

  const queryHash = hashKey(queryKey);
  const isOn = enabled && ready;
  const committed = useRef({ ready, isReadyNow, queryHash, isOn, isGone: false });
  // Không khai phụ thuộc: mỗi lần dựng xong đều ghi lại, nên không thể quên một trường.
  useInsertionEffect(() => {
    committed.current = { ready, isReadyNow, queryHash, isOn, isGone: false };
    return () => {
      // Khung bị gỡ: observer của nó còn đăng ký tới hết loạt effect, nhưng nơi này không còn đọc gì.
      committed.current = { ...committed.current, isGone: true };
    };
  });

  const checkReadyNow = (): boolean => {
    const { ready: currentReady, isReadyNow: currentIsReadyNow } = committed.current;
    if (currentIsReadyNow !== undefined) {
      return currentIsReadyNow();
    }
    return currentReady && isLiveSessionReady(getLiveSession());
  };

  const scopedRead: ScopedRead = {
    // The ref holds the latest render: once that render reads another key, this place has left the
    // query, even if its observer has not moved yet.
    canRead: () =>
      getScopeGeneration() === capturedScope &&
      !committed.current.isGone &&
      committed.current.queryHash === queryHash &&
      checkReadyNow(),
    isWanted: () => committed.current.isOn,
    queryFn,
    onForbidden,
    onRefused,
  };

  const { retry: defaultRetry, networkMode = 'online' } = queryClient.defaultQueryOptions({
    queryKey,
  });

  /**
   * Một lượt đọc của `query`. Phải nhận chính truy vấn đang chạy, không tra cache theo khóa: truy vấn có thể bị
   * thay ngay lúc bắt đầu, tra thì gặp bản thay và lượt này gửi, khóa hay hủy nhầm cho bản đó.
   */
  const read = async (query: Query, signal: AbortSignal): Promise<T> => {
    const isInCache = (): boolean => queryClient.getQueryCache().get(queryHash) === query;
    if (!isInCache()) {
      throw new StaleScopeAbortError();
    }
    const drop = (): never => {
      // Lượt này đã bị hủy thì truy vấn có thể đang chạy lượt khác thay nó, không được đụng tới.
      if (!signal.aborted) {
        void query.cancel({ revert: true });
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

    const send = {};
    latestSends.set(query, send);
    const { onForbidden: forbidden, onRefused: refused } = sender;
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
      // Máy chủ từ chối là tin về chính khóa này: chặn và dọn ngay, dù mọi nơi đã gỡ hay đang tạm mất điều kiện
      // đọc, hay lượt này vừa bị hủy mà không có lượt nào thay.
      if (
        isRefusal(error) &&
        getScopeGeneration() === sentScope &&
        isInCache() &&
        latestSends.get(query) === send
      ) {
        settleRefusal(queryClient, query, error, refused);
      }
      assertCurrent();
      throw error;
    }
    assertCurrent();
    return result;
  };

  return useQuery<T, Error>({
    queryKey,
    // TanStack chỉ đưa truy vấn đang chạy cho `persister`. Có `persister` thì `queryFn` không được gọi.
    queryFn: () => Promise.reject(new StaleScopeAbortError()),
    persister: (_queryFn, { signal }, query) => read(query as Query, signal),
    // Có `persister` mà không khai thì TanStack đổi sang `offlineFirst`: mất mạng vẫn gửi GET.
    networkMode,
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
    enabled: isOn,
    ...(gcTime !== undefined ? { gcTime } : {}),
    ...(refetchInterval !== undefined ? { refetchInterval } : {}),
  });
}
