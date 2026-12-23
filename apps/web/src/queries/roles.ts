import type { UseQueryResult } from '@tanstack/react-query';
import { createRole, listRoles, updateRole } from '@vpm/api-client';
import type { CreateRoleInput, RoleDto, UpdateRoleInput } from '@vpm/shared';
import { useCallback } from 'react';
import { http } from '../api/http';
import { useSession } from '../session/useSession';
import { useSessionReady } from '../session/useSessionReady';
import { useScopedQuery } from './scoped-query';
import {
  acknowledgeScopedReload,
  retryScopedSessionRefresh,
  runScopedWrite,
  useScopedWrite,
  useScopedWriteState,
  type RetryScopedSessionRefreshResult,
  type ScopedSyncState,
  type ScopedWriteDeps,
  type ScopedWriteResult,
} from './scoped-write';

export const ROLE_LOCK_ID = 'roles' as const;

export const ROLE_CANCEL_KEYS = [['roles']] as const;

export const ROLE_INVALIDATION_KEYS = [
  ['roles'],
  ['org', 'listUsers'],
  ['org', 'getUser'],
  ['org', 'listCandidates'],
  ['teams'],
  ['audit'],
] as const;

export const rolesKeys = {
  listRoles: (userId: number | null) => ['roles', 'listRoles', userId] as const,
};

export type RoleWriteResult = ScopedWriteResult<RoleDto>;

export interface RoleMutationsHandle {
  deps: ScopedWriteDeps;
  scopeGenAtRender: number;
  syncState: ScopedSyncState;
  create: (params: { input: CreateRoleInput; expectedScope: number }) => Promise<RoleWriteResult>;
  update: (params: {
    id: number;
    code: string;
    input: UpdateRoleInput;
    expectedScope: number;
  }) => Promise<RoleWriteResult>;
  retrySessionRefresh: (expectedScope: number) => Promise<RetryScopedSessionRefreshResult>;
  acknowledgeReload: (expectedScope: number) => void;
}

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

export function useRoleMutations(): RoleMutationsHandle {
  const { getLiveSession } = useSession();
  const { userId, isReadyNow } = useSessionReady({ permission: 'role.manage' });
  const { deps, scopeGenAtRender } = useScopedWrite();
  const syncState = useScopedWriteState(userId, scopeGenAtRender, ROLE_LOCK_ID);

  const create = useCallback<RoleMutationsHandle['create']>(
    async ({ input, expectedScope }) => {
      const result = await runScopedWrite<RoleDto>(deps, {
        ready: isReadyNow(),
        userId,
        expectedScope,
        lockId: ROLE_LOCK_ID,
        cancelKeys: ROLE_CANCEL_KEYS,
        invalidateKeys: ROLE_INVALIDATION_KEYS,
        refreshSession: 'never',
        request: () => createRole(http, input),
      });
      if (deps.getScopeGeneration() !== expectedScope) {
        return { status: 'stale' };
      }
      return result;
    },
    [deps, isReadyNow, userId],
  );

  const update = useCallback<RoleMutationsHandle['update']>(
    async ({ id, code, input, expectedScope }) => {
      // Quyền của chính mình đổi theo vai trò đang giữ, nên phải đọc lại phiên trước khi làm mới.
      const holdsRole = getLiveSession().me?.roles.includes(code) ?? false;
      const result = await runScopedWrite<RoleDto>(deps, {
        ready: isReadyNow(),
        userId,
        expectedScope,
        lockId: ROLE_LOCK_ID,
        cancelKeys: ROLE_CANCEL_KEYS,
        invalidateKeys: ROLE_INVALIDATION_KEYS,
        refreshSession: () => holdsRole,
        request: () => updateRole(http, id, input),
      });
      if (deps.getScopeGeneration() !== expectedScope) {
        return { status: 'stale' };
      }
      return result;
    },
    [deps, getLiveSession, isReadyNow, userId],
  );

  const retrySessionRefresh = useCallback(
    async (expectedScope: number): Promise<RetryScopedSessionRefreshResult> => {
      const result = await retryScopedSessionRefresh(deps, {
        ready: isReadyNow(),
        userId,
        expectedScope,
        lockId: ROLE_LOCK_ID,
        cancelKeys: ROLE_CANCEL_KEYS,
        invalidateKeys: ROLE_INVALIDATION_KEYS,
      });
      if (deps.getScopeGeneration() !== expectedScope) {
        return { status: 'stale' };
      }
      return result;
    },
    [deps, isReadyNow, userId],
  );

  const acknowledgeReload = useCallback(
    (expectedScope: number) => {
      acknowledgeScopedReload(userId, expectedScope, ROLE_LOCK_ID);
    },
    [userId],
  );

  return {
    deps,
    scopeGenAtRender,
    syncState,
    create,
    update,
    retrySessionRefresh,
    acknowledgeReload,
  };
}
