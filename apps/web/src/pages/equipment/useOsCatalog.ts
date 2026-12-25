import type { CatalogItemDto } from '@vpm/shared';
import { useListCatalog } from '../../queries/org';
import { useSession } from '../../session/useSession';
import { toSourceState, useDeniedQuery, type SourceState } from '../users/useDeniedQuery';

/** Lấy cả mã đã ngừng, vì máy cũ vẫn có thể mang mã đó. */
const CATALOG_QUERY = { include_inactive: true } as const;

/** Tách khỏi `useEquipmentCatalogs`, vì danh sách EQ-01 không cần hệ điều hành. */
export function useOsCatalog(enabled: boolean): SourceState<CatalogItemDto[]> {
  const { me } = useSession();
  const denied = useDeniedQuery(['org', 'listCatalog', me?.id ?? null, 'OS', CATALOG_QUERY]);
  const query = useListCatalog('OS', CATALOG_QUERY, enabled && denied.deniedError === null);
  return toSourceState(query, denied);
}
