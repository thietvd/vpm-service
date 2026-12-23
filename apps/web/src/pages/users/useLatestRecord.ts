import type { QueryKey, UseQueryResult } from '@tanstack/react-query';
import { useCallback } from 'react';
import { useSettledQuery } from './useSettledQuery';

export type LatestRecord<T> =
  | { status: 'ready'; record: T }
  | { status: 'missing' }
  | { status: 'loading' }
  | { status: 'failed' };

export interface UseLatestRecordOptions<S, T> {
  /** Đúng khóa của nguồn đang hiện. */
  queryKey: QueryKey;
  /** Chính hook đọc đang dựng. */
  query: Pick<UseQueryResult<S, Error>, 'fetchStatus' | 'refetch' | 'isEnabled'>;
  /** Tìm đúng id trong danh sách, hoặc trả thẳng chi tiết. */
  pick: (data: S) => T | undefined;
}

/**
 * Bản mới nhất của bản ghi đang sửa, dùng khi máy chủ báo lệch phiên bản. Chỉ `ready` khi GET đã
 * xong và còn mới. GET lỗi, bị hủy hoặc mất mạng đều là `failed`, vì cache vẫn là bản cũ.
 */
export function useLatestRecord<S, T>({
  queryKey,
  query,
  pick,
}: UseLatestRecordOptions<S, T>): LatestRecord<T> & { reload: () => void } {
  const settled = useSettledQuery<S>(queryKey);
  const { fetchStatus, isEnabled, refetch } = query;

  // refetch vẫn chạy khi truy vấn bị tắt, nên phải chặn ở đây.
  const reload = useCallback(() => {
    if (isEnabled) {
      void refetch();
    }
  }, [isEnabled, refetch]);

  if (!isEnabled) {
    return { status: 'failed', reload };
  }
  if (fetchStatus === 'fetching') {
    return { status: 'loading', reload };
  }
  if (fetchStatus === 'paused' || settled === undefined) {
    return { status: 'failed', reload };
  }
  const record = pick(settled);
  return record === undefined ? { status: 'missing', reload } : { status: 'ready', record, reload };
}
