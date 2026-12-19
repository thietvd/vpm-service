import { updateMe } from '@vpm/api-client';
import type { MeDto, UpdateMeInput } from '@vpm/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { http } from '../api/http';
import { queryClient } from './query-client';

export function useUpdateMe() {
  const [isPending, setIsPending] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const mutateAsync = useCallback(async (input: UpdateMeInput): Promise<MeDto> => {
    setIsPending(true);
    try {
      return await updateMe(http, input);
    } finally {
      if (mountedRef.current) {
        setIsPending(false);
      }
    }
  }, []);

  return {
    isPending,
    mutateAsync,
  };
}

export async function invalidateSelfAccountQueries(): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ['org', 'listUsers'] }),
    queryClient.invalidateQueries({ queryKey: ['org', 'getUser'] }),
    queryClient.invalidateQueries({ queryKey: ['org', 'listCandidates'] }),
    queryClient.invalidateQueries({ queryKey: ['audit'] }),
  ]);
}
