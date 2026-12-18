import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { listEquipment } from '@vpm/api-client';
import type { EquipmentListItemDto, ListEquipmentQuery, Page } from '@vpm/shared';
import { http } from '../api/http';
import { useSession } from '../session/useSession';

export function useListEquipment(
  query?: Partial<ListEquipmentQuery>,
  enabled = true,
): UseQueryResult<Page<EquipmentListItemDto>, Error> {
  const { me } = useSession();
  const userId = me?.id ?? null;
  return useQuery<Page<EquipmentListItemDto>, Error>({
    queryKey: ['equipment', 'listEquipment', userId, query ?? null],
    queryFn: ({ signal }) => listEquipment(http, query, signal),
    enabled: enabled && userId !== null,
  });
}
