import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';
import { readSettledQuery } from '../../queries/settled-query';

/**
 * Bản đã tải xong và còn mới của một khóa. Theo dõi thẳng cache, vì kết quả của useQuery
 * không đổi khi khóa chỉ bị đánh dấu cũ.
 */
export function useSettledQuery<T>(queryKey: QueryKey): T | undefined {
  const queryClient = useQueryClient();
  const subscribe = useCallback(
    (listener: () => void) => queryClient.getQueryCache().subscribe(listener),
    [queryClient],
  );
  return useSyncExternalStore(subscribe, () => readSettledQuery<T>(queryClient, queryKey));
}
