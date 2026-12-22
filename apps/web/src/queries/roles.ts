import type { UseQueryResult } from '@tanstack/react-query';
import { listRoles } from '@vpm/api-client';
import type { RoleDto } from '@vpm/shared';
import { http } from '../api/http';
import { useSessionReady } from '../session/useSessionReady';
import { useScopedQuery } from './scoped-query';

export const rolesKeys = {
  listRoles: (userId: number | null) => ['roles', 'listRoles', userId] as const,
};

export function useListRoles(enabled = true): UseQueryResult<RoleDto[], Error> {
  const { ready, userId, isReadyNow } = useSessionReady({ permission: 'role.manage' });
  return useScopedQuery<RoleDto[]>({
    queryKey: rolesKeys.listRoles(userId),
    ready,
    isReadyNow,
    queryFn: (signal) => listRoles(http, signal),
    enabled,
  });
}
