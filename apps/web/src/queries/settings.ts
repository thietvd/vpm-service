import { useMutation, useMutationState, type UseQueryResult } from '@tanstack/react-query';
import { getSettings, updateSettings, upsertCatalog } from '@vpm/api-client';
import type {
  CatalogGroup,
  CatalogItemDto,
  SystemSettingsPatch,
  SystemSettingsResponse,
  UpsertCatalogInput,
} from '@vpm/shared';
import { http } from '../api/http';
import { useSessionReady } from '../session/useSessionReady';
import { useScopedQuery } from './scoped-query';
import { runScopedWrite, useScopedWrite, type ScopedWriteResult } from './scoped-write';

export const settingsKeys = {
  getSettings: (userId: number | null) => ['settings', 'getSettings', userId] as const,
};

export const SETTINGS_INVALIDATION_KEYS = [['settings'], ['audit']] as const;

export const CATALOG_INVALIDATION_KEYS = [
  ['org', 'listCatalog'],
  ['equipment'],
  ['audit'],
] as const;

export type SettingsWriteResult<T> = { status: 'succeeded'; data: T } | { status: 'stale' };

export interface UpdateSettingsVariables {
  patch: SystemSettingsPatch;
  expectedScope: number;
}

export interface UpsertCatalogVariables {
  group: CatalogGroup;
  input: UpsertCatalogInput;
  expectedScope: number;
}

function mapScopedResultToSettingsWriteResult<T>(
  result: ScopedWriteResult<T>,
): SettingsWriteResult<T> {
  if (result.status === 'succeeded') {
    return { status: 'succeeded', data: result.data };
  }
  if (result.status === 'stale') {
    return { status: 'stale' };
  }
  if (result.status === 'error') {
    throw result.error;
  }
  throw new Error('scoped-write: unexpected status');
}

export function useGetSettings(enabled = true): UseQueryResult<SystemSettingsResponse, Error> {
  const { ready, userId, isReadyNow } = useSessionReady({ permission: 'settings.manage' });

  return useScopedQuery<SystemSettingsResponse>({
    queryKey: settingsKeys.getSettings(userId),
    ready,
    isReadyNow,
    queryFn: (signal) => getSettings(http, signal),
    enabled,
  });
}

export function useUpdateSettings() {
  const { userId, isReadyNow } = useSessionReady({ permission: 'settings.manage' });
  const { deps } = useScopedWrite();

  return useMutation<SettingsWriteResult<SystemSettingsResponse>, Error, UpdateSettingsVariables>({
    mutationFn: async ({ patch, expectedScope }) => {
      const result = await runScopedWrite(deps, {
        ready: isReadyNow(),
        userId,
        expectedScope,
        request: () => updateSettings(http, patch),
        refreshSession: 'never',
        cancelKeys: [['settings']],
        invalidateKeys: SETTINGS_INVALIDATION_KEYS,
      });
      if (deps.getScopeGeneration() !== expectedScope || !deps.isSessionReady()) {
        return { status: 'stale' };
      }
      return mapScopedResultToSettingsWriteResult(result);
    },
  });
}

const catalogWriteKey = ['org', 'upsertCatalog'] as const;

export function usePendingCatalogGroups() {
  return useMutationState({
    filters: { mutationKey: catalogWriteKey, status: 'pending' },
    select: (mutation) => (mutation.state.variables as UpsertCatalogVariables).group,
  });
}

export function useUpsertCatalog() {
  const { userId, isReadyNow } = useSessionReady({ permission: 'catalog.manage' });
  const { deps } = useScopedWrite();

  return useMutation<SettingsWriteResult<CatalogItemDto[]>, Error, UpsertCatalogVariables>({
    mutationKey: catalogWriteKey,
    mutationFn: async ({ group, input, expectedScope }) => {
      const result = await runScopedWrite(deps, {
        ready: isReadyNow(),
        userId,
        expectedScope,
        request: () => upsertCatalog(http, group, input),
        refreshSession: 'never',
        cancelKeys: [['org', 'listCatalog']],
        invalidateKeys: CATALOG_INVALIDATION_KEYS,
      });
      if (deps.getScopeGeneration() !== expectedScope || !deps.isSessionReady()) {
        return { status: 'stale' };
      }
      return mapScopedResultToSettingsWriteResult(result);
    },
  });
}
