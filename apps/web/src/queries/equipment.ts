import type { UseQueryResult } from '@tanstack/react-query';
import { listEquipment, lookupEquipment } from '@vpm/api-client';
import type {
  EquipmentListItemDto,
  EquipmentLookupResponse,
  ListEquipmentQuery,
  LookupEquipmentQuery,
  Page,
} from '@vpm/shared';
import { http } from '../api/http';
import { useSessionReady } from '../session/useSessionReady';
import { useScopedQuery } from './scoped-query';

export const equipmentKeys = {
  listEquipment: (userId: number | null, query?: Partial<ListEquipmentQuery>) =>
    ['equipment', 'listEquipment', userId, query ?? null] as const,
  lookupEquipment: (userId: number | null, query: LookupEquipmentQuery | null) =>
    ['equipment', 'lookupEquipment', userId, query] as const,
};

export function useListEquipment(
  query?: Partial<ListEquipmentQuery>,
  enabled = true,
  isAllowedNow: () => boolean = () => true,
): UseQueryResult<Page<EquipmentListItemDto>, Error> {
  const { ready, userId, isReadyNow } = useSessionReady({ permission: 'equipment.view' });
  return useScopedQuery<Page<EquipmentListItemDto>>({
    queryKey: equipmentKeys.listEquipment(userId, query),
    ready,
    isReadyNow: () => isReadyNow() && isAllowedNow(),
    queryFn: (signal) => listEquipment(http, query, signal),
    enabled,
  });
}

export function useEquipmentLookup(
  query: LookupEquipmentQuery | null,
  enabled = true,
): UseQueryResult<EquipmentLookupResponse, Error> {
  const { ready, userId, isReadyNow } = useSessionReady({ permission: 'equipment.view' });
  return useScopedQuery<EquipmentLookupResponse>({
    queryKey: equipmentKeys.lookupEquipment(userId, query),
    ready,
    isReadyNow,
    queryFn: (signal) => {
      if (query === null) {
        throw new Error('Invalid lookup query');
      }
      return lookupEquipment(http, query, signal);
    },
    enabled: enabled && query !== null,
  });
}
