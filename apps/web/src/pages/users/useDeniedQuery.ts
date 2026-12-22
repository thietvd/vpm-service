import { hashKey, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { ApiRequestError } from '@vpm/api-client';
import { useCallback, useEffect, useState } from 'react';

export interface DeniedQueryHandle {
  deniedError: ApiRequestError | null;
  retry: () => void;
}

/**
 * GET trả 403 hoặc 404 thì hủy và xóa đúng khóa đó. Màn dùng `deniedError` để tắt truy vấn
 * cho đến khi người dùng bấm thử lại.
 */
export function useDeniedQuery(queryKey: QueryKey): DeniedQueryHandle {
  const queryClient = useQueryClient();
  const keyHash = hashKey(queryKey);
  const [denied, setDenied] = useState<{ keyHash: string; error: ApiRequestError } | null>(null);

  useEffect(() => {
    return queryClient.getQueryCache().subscribe((event) => {
      if (
        event.type !== 'updated' ||
        event.action.type !== 'error' ||
        event.query.queryHash !== keyHash
      ) {
        return;
      }
      const error: unknown = event.action.error;
      if (error instanceof ApiRequestError && (error.status === 403 || error.status === 404)) {
        const deniedKey = event.query.queryKey as QueryKey;
        setDenied({ keyHash, error });
        void queryClient.cancelQueries({ queryKey: deniedKey, exact: true });
        queryClient.removeQueries({ queryKey: deniedKey, exact: true });
      }
    });
  }, [queryClient, keyHash]);

  const retry = useCallback(() => setDenied(null), []);

  return { deniedError: denied?.keyHash === keyHash ? denied.error : null, retry };
}
