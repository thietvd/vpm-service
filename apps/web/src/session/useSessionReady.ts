import type { Permission } from '@vpm/shared';
import { useSession } from './useSession';

export interface UseSessionReadyOptions {
  permission?: Permission | readonly Permission[];
  extra?: boolean;
}

export interface SessionReadyResult {
  ready: boolean;
  userId: number | null;
}

export function useSessionReady(opts?: UseSessionReadyOptions): SessionReadyResult {
  const { me, status, isLoggingOut, isRevalidating, can } = useSession();
  const userId = me?.id ?? null;

  const permission = opts?.permission;
  const hasPermission =
    permission === undefined
      ? true
      : typeof permission === 'string'
        ? can(permission)
        : permission.some((item) => can(item));

  const extra = opts?.extra ?? true;

  const ready =
    status === 'authenticated' &&
    me !== null &&
    !me.must_change_password &&
    !isLoggingOut &&
    !isRevalidating &&
    hasPermission &&
    extra;

  return { ready, userId };
}
