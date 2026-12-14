import { useQuery } from '@tanstack/react-query';
import { listSlaLevels, type SlaLevelItem } from '@vpm/api-client';
import { http } from '../api/http';
import { useSession } from '../session/useSession';

export function useListSlaLevels(enabled = true) {
  const { me } = useSession();
  const userId = me?.id ?? null;
  return useQuery<SlaLevelItem[]>({
    queryKey: ['sla', 'listSlaLevels', userId],
    queryFn: ({ signal }) => listSlaLevels(http, signal),
    enabled: enabled && userId !== null,
  });
}
