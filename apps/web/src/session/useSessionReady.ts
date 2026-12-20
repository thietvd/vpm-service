import type { Permission } from '@vpm/shared';
import { useCallback, useInsertionEffect, useRef } from 'react';
import type { LiveSessionSnapshot } from './SessionProvider';
import { useSession } from './useSession';

export interface UseSessionReadyOptions {
  permission?: Permission | readonly Permission[];
  extra?: boolean;
}

export interface SessionReadyResult {
  ready: boolean;
  userId: number | null;
  isReadyNow: () => boolean;
}

export function isLiveSessionReady(live: LiveSessionSnapshot): boolean {
  return (
    live.connected &&
    live.status === 'authenticated' &&
    live.me !== null &&
    !live.me.must_change_password &&
    !live.isLoggingOut &&
    !live.isRevalidating
  );
}

function hasRequiredPermission(
  permissions: readonly string[],
  permission?: Permission | readonly Permission[],
): boolean {
  if (permission === undefined) {
    return true;
  }
  if (typeof permission === 'string') {
    return permissions.includes(permission);
  }
  return permission.some((item) => permissions.includes(item));
}

export function useSessionReady(opts?: UseSessionReadyOptions): SessionReadyResult {
  const { me, status, isLoggingOut, isRevalidating, can, getLiveSession } = useSession();
  const userId = me?.id ?? null;

  const permission = opts?.permission;
  const hasPermission =
    permission === undefined
      ? true
      : typeof permission === 'string'
        ? can(permission)
        : permission.some((item) => can(item));

  const extra = opts?.extra ?? true;

  const committedOptions = useRef({ permission, extra });
  // Publish only committed requirements, before even a child's layout effects.
  useInsertionEffect(() => {
    committedOptions.current = { permission, extra };
  }, [permission, extra]);

  const isReadyNow = useCallback(() => {
    const live = getLiveSession();
    const { permission: currentPermission, extra: currentExtra } = committedOptions.current;
    return (
      isLiveSessionReady(live) &&
      live.me !== null &&
      hasRequiredPermission(live.me.permissions, currentPermission) &&
      currentExtra
    );
  }, [getLiveSession]);

  const ready =
    status === 'authenticated' &&
    me !== null &&
    !me.must_change_password &&
    !isLoggingOut &&
    !isRevalidating &&
    hasPermission &&
    extra;

  return { ready, userId, isReadyNow };
}
