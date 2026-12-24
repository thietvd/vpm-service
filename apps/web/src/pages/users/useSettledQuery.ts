import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';
import { readSettledQuery } from '../../queries/settled-query';

/**
 * Bản đã tải xong và còn mới của một khóa. Theo dõi thẳng cache, vì kết quả của useQuery
 * không đổi khi khóa chỉ bị đánh dấu cũ. Chỉ nghe sự kiện của đúng khóa: truy vấn khác được tạo
 * ngay trong lúc dựng, báo lúc đó thì React cảnh báo cập nhật thành phần này khi đang dựng thành phần khác.
 */
export function useSettledQuery<T>(queryKey: QueryKey): T | undefined {
  const queryClient = useQueryClient();
  // Cùng cách tính khóa với getQueryState trong readSettledQuery.
  const { queryHash } = queryClient.defaultQueryOptions({ queryKey });
  const subscribe = useCallback(
    (listener: () => void) =>
      queryClient.getQueryCache().subscribe((event) => {
        if (event.query.queryHash === queryHash) {
          listener();
        }
      }),
    [queryClient, queryHash],
  );
  return useSyncExternalStore(subscribe, () => readSettledQuery<T>(queryClient, queryKey));
}
