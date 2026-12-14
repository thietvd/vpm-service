import { useQuery } from '@tanstack/react-query';
import { listEquipment, type EquipmentItem, type ListEquipmentQuery } from '@vpm/api-client';
import type { Page } from '@vpm/shared';
import { http } from '../api/http';
import { useSession } from '../session/useSession';

export function useListEquipment(query?: ListEquipmentQuery, enabled = true) {
  const { me } = useSession();
  const userId = me?.id ?? null;
  return useQuery<Page<EquipmentItem>>({
    queryKey: ['equipment', 'listEquipment', userId, query ?? null],
    queryFn: ({ signal }) => listEquipment(http, query, signal),
    enabled: enabled && userId !== null,
  });
}
