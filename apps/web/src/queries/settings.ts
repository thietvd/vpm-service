import {
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import { getSettings, updateSettings, upsertCatalog } from '@vpm/api-client';
import type {
  CatalogGroup,
  CatalogItemDto,
  SystemSettingsPatch,
  SystemSettingsResponse,
  UpsertCatalogInput,
} from '@vpm/shared';
import { http } from '../api/http';
import { useSession } from '../session/useSession';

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

export function useGetSettings(enabled = true): UseQueryResult<SystemSettingsResponse, Error> {
  const { me, status, isLoggingOut, isRevalidating, can, getScopeGeneration } = useSession();
  const userId = me?.id ?? null;
  const capturedScope = getScopeGeneration();
  const sessionReady =
    status === 'authenticated' &&
    me !== null &&
    !me.must_change_password &&
    !isLoggingOut &&
    !isRevalidating &&
    can('settings.manage');

  return useQuery<SystemSettingsResponse, Error>({
    queryKey: settingsKeys.getSettings(userId),
    queryFn: async ({ signal }) => {
      if (signal.aborted || getScopeGeneration() !== capturedScope) {
        throw new DOMException('Aborted', 'AbortError');
      }
      const result = await getSettings(http, signal);
      if (signal.aborted || getScopeGeneration() !== capturedScope) {
        throw new DOMException('Aborted', 'AbortError');
      }
      return result;
    },
    enabled: enabled && sessionReady,
  });
}

export function useUpdateSettings() {
  const { me, status, isLoggingOut, isRevalidating, can, getScopeGeneration } = useSession();
  const queryClient = useQueryClient();

  return useMutation<SettingsWriteResult<SystemSettingsResponse>, Error, UpdateSettingsVariables>({
    mutationFn: async ({ patch, expectedScope }) => {
      const sessionReady =
        status === 'authenticated' &&
        me !== null &&
        !me.must_change_password &&
        !isLoggingOut &&
        !isRevalidating &&
        can('settings.manage');

      if (!sessionReady || getScopeGeneration() !== expectedScope) {
        return { status: 'stale' };
      }

      let updated: SystemSettingsResponse;
      try {
        updated = await updateSettings(http, patch);
      } catch (error) {
        if (getScopeGeneration() !== expectedScope) {
          return { status: 'stale' };
        }
        throw error;
      }

      if (getScopeGeneration() !== expectedScope) {
        return { status: 'stale' };
      }

      await queryClient.cancelQueries({ queryKey: ['settings'] });
      if (getScopeGeneration() !== expectedScope) {
        return { status: 'stale' };
      }

      for (const queryKey of SETTINGS_INVALIDATION_KEYS) {
        void queryClient.invalidateQueries({ queryKey });
      }

      return { status: 'succeeded', data: updated };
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
  const { me, status, isLoggingOut, isRevalidating, can, getScopeGeneration } = useSession();
  const queryClient = useQueryClient();

  return useMutation<SettingsWriteResult<CatalogItemDto[]>, Error, UpsertCatalogVariables>({
    mutationKey: catalogWriteKey,
    mutationFn: async ({ group, input, expectedScope }) => {
      const sessionReady =
        status === 'authenticated' &&
        me !== null &&
        !me.must_change_password &&
        !isLoggingOut &&
        !isRevalidating &&
        can('catalog.manage');

      if (!sessionReady || getScopeGeneration() !== expectedScope) {
        return { status: 'stale' };
      }

      let updated: CatalogItemDto[];
      try {
        updated = await upsertCatalog(http, group, input);
      } catch (error) {
        if (getScopeGeneration() !== expectedScope) {
          return { status: 'stale' };
        }
        throw error;
      }

      if (getScopeGeneration() !== expectedScope) {
        return { status: 'stale' };
      }

      await queryClient.cancelQueries({ queryKey: ['org', 'listCatalog'] });
      if (getScopeGeneration() !== expectedScope) {
        return { status: 'stale' };
      }

      for (const queryKey of CATALOG_INVALIDATION_KEYS) {
        void queryClient.invalidateQueries({ queryKey });
      }

      return { status: 'succeeded', data: updated };
    },
  });
}
