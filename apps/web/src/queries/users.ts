import type { UseQueryResult } from '@tanstack/react-query';
import { createUser, getUser, resetUserPassword, updateUser } from '@vpm/api-client';
import type { CreateUserInput, UpdateUserInput, UserDto } from '@vpm/shared';
import { useCallback } from 'react';
import { http } from '../api/http';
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

export const USER_LOCK_ID = 'users' as const;

export const USER_CANCEL_KEYS = [
  ['org', 'listUsers'],
  ['org', 'getUser'],
  ['org', 'listCandidates'],
  ['teams'],
] as const;

export const USER_INVALIDATION_KEYS = [
  ['org', 'listUsers'],
  ['org', 'getUser'],
  ['org', 'listCandidates'],
  ['teams'],
  ['roles'],
  ['audit'],
] as const;

export const usersKeys = {
  getUser: (userId: number | null, id: number | null) => ['org', 'getUser', userId, id] as const,
};

/** Đường duy nhất để mật khẩu tạm ra khỏi lệnh ghi. Kết quả hook không bao giờ chứa nó. */
export type OnTempPassword = (tempPassword: string) => void;

export type UserCreateResult = ScopedWriteResult<{ user: UserDto }>;
export type UserUpdateResult = ScopedWriteResult<UserDto>;
export type UserResetResult = ScopedWriteResult<{ userId: number }>;

export interface UserMutationsHandle {
  deps: ScopedWriteDeps;
  scopeGenAtRender: number;
  syncState: ScopedSyncState;
  create: (params: {
    input: CreateUserInput;
    expectedScope: number;
    onTempPassword: OnTempPassword;
  }) => Promise<UserCreateResult>;
  update: (params: {
    id: number;
    input: UpdateUserInput;
    expectedScope: number;
  }) => Promise<UserUpdateResult>;
  resetPassword: (params: {
    id: number;
    expectedScope: number;
    onTempPassword: OnTempPassword;
  }) => Promise<UserResetResult>;
  retrySessionRefresh: (expectedScope: number) => Promise<RetryScopedSessionRefreshResult>;
  acknowledgeReload: (expectedScope: number) => void;
}

export function useGetUser(id: number | null, enabled = true): UseQueryResult<UserDto, Error> {
  const { ready, userId, isReadyNow } = useSessionReady({ permission: 'user.manage' });
  return useScopedQuery<UserDto>({
    queryKey: usersKeys.getUser(userId, id),
    ready,
    isReadyNow,
    queryFn: (signal) => {
      if (id === null) {
        throw new Error('Invalid user id');
      }
      return getUser(http, id, signal);
    },
    enabled: enabled && id !== null,
  });
}

export function useUserMutations(): UserMutationsHandle {
  const { userId, isReadyNow } = useSessionReady({ permission: 'user.manage' });
  const { deps, scopeGenAtRender } = useScopedWrite();
  const syncState = useScopedWriteState(userId, scopeGenAtRender, USER_LOCK_ID);

  const create = useCallback<UserMutationsHandle['create']>(
    async ({ input, expectedScope, onTempPassword }) => {
      const result = await runScopedWrite<{ user: UserDto }>(deps, {
        ready: isReadyNow(),
        userId,
        expectedScope,
        lockId: USER_LOCK_ID,
        cancelKeys: USER_CANCEL_KEYS,
        invalidateKeys: USER_INVALIDATION_KEYS,
        refreshSession: 'never',
        request: async (ctx) => {
          const res = await createUser(http, input);
          ctx.assertScope();
          onTempPassword(res.temp_password);
          return { user: res.user };
        },
      });
      if (deps.getScopeGeneration() !== expectedScope) {
        return { status: 'stale' };
      }
      return result;
    },
    [deps, isReadyNow, userId],
  );

  const update = useCallback<UserMutationsHandle['update']>(
    async ({ id, input, expectedScope }) => {
      const result = await runScopedWrite<UserDto>(deps, {
        ready: isReadyNow(),
        userId,
        expectedScope,
        lockId: USER_LOCK_ID,
        cancelKeys: USER_CANCEL_KEYS,
        invalidateKeys: USER_INVALIDATION_KEYS,
        refreshSession: () => id === userId,
        request: () => updateUser(http, id, input),
      });
      if (deps.getScopeGeneration() !== expectedScope) {
        return { status: 'stale' };
      }
      return result;
    },
    [deps, isReadyNow, userId],
  );

  const resetPassword = useCallback<UserMutationsHandle['resetPassword']>(
    async ({ id, expectedScope, onTempPassword }) => {
      const result = await runScopedWrite<{ userId: number }>(deps, {
        ready: isReadyNow(),
        userId,
        expectedScope,
        lockId: USER_LOCK_ID,
        cancelKeys: USER_CANCEL_KEYS,
        invalidateKeys: USER_INVALIDATION_KEYS,
        refreshSession: 'never',
        request: async (ctx) => {
          const res = await resetUserPassword(http, id);
          ctx.assertScope();
          onTempPassword(res.temp_password);
          return { userId: id };
        },
      });
      if (deps.getScopeGeneration() !== expectedScope) {
        return { status: 'stale' };
      }
      return result;
    },
    [deps, isReadyNow, userId],
  );

  const retrySessionRefresh = useCallback(
    async (expectedScope: number): Promise<RetryScopedSessionRefreshResult> => {
      const result = await retryScopedSessionRefresh(deps, {
        ready: isReadyNow(),
        userId,
        expectedScope,
        lockId: USER_LOCK_ID,
        cancelKeys: USER_CANCEL_KEYS,
        invalidateKeys: USER_INVALIDATION_KEYS,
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
      acknowledgeScopedReload(userId, expectedScope, USER_LOCK_ID);
    },
    [userId],
  );

  return {
    deps,
    scopeGenAtRender,
    syncState,
    create,
    update,
    resetPassword,
    retrySessionRefresh,
    acknowledgeReload,
  };
}
