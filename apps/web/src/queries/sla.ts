import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { listSlaLevels } from '@vpm/api-client';
import type { SlaLevelDto } from '@vpm/shared';
import { http } from '../api/http';
import { useSession } from '../session/useSession';

export const slaKeys = {
  listSlaLevels: (userId: number | null) => ['sla', 'listSlaLevels', userId] as const,
};

export function useListSlaLevels(enabled = true): UseQueryResult<SlaLevelDto[], Error> {
  const { me } = useSession();
  const userId = me?.id ?? null;
  return useQuery<SlaLevelDto[], Error>({
    queryKey: slaKeys.listSlaLevels(userId),
    queryFn: ({ signal }) => listSlaLevels(http, signal),
    enabled: enabled && userId !== null,
  });
}
