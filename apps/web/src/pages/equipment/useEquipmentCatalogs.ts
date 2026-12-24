import type { CatalogItemDto } from '@vpm/shared';
import { useListCatalog } from '../../queries/org';
import { useSession } from '../../session/useSession';
import { toSourceState, useDeniedQuery, type SourceState } from '../users/useDeniedQuery';
import type { EquipmentCatalogGroup } from './equipment-filters';

export type EquipmentCatalogs = Record<EquipmentCatalogGroup, SourceState<CatalogItemDto[]>>;

/** Lấy cả mã đã ngừng, vì máy cũ và lọc đã lưu vẫn có thể mang mã đó. */
const CATALOG_QUERY = { include_inactive: true } as const;

function useCatalog(group: EquipmentCatalogGroup, enabled: boolean): SourceState<CatalogItemDto[]> {
  const { me } = useSession();
  const denied = useDeniedQuery(['org', 'listCatalog', me?.id ?? null, group, CATALOG_QUERY]);
  const query = useListCatalog(group, CATALOG_QUERY, enabled && denied.deniedError === null);
  return toSourceState(query, denied);
}

export function useEquipmentCatalogs(enabled: boolean): EquipmentCatalogs {
  const equipmentStatus = useCatalog('EQUIPMENT_STATUS', enabled);
  const serviceStatus = useCatalog('SERVICE_STATUS', enabled);
  const equipmentType = useCatalog('EQUIPMENT_TYPE', enabled);
  const equipmentLine = useCatalog('EQUIPMENT_LINE', enabled);
  return {
    EQUIPMENT_STATUS: equipmentStatus,
    SERVICE_STATUS: serviceStatus,
    EQUIPMENT_TYPE: equipmentType,
    EQUIPMENT_LINE: equipmentLine,
  };
}
