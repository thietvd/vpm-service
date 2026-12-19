import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { getSettings, updateSettings } from '@vpm/api-client';
import type { SystemSettingsPatch, SystemSettingsResponse } from '@vpm/shared';
import { http } from '../api/http';
import { useSession } from '../session/useSession';

export const settingsKeys = {
  getSettings: (userId: number | null) => ['settings', 'getSettings', userId] as const,
};

export function useGetSettings(enabled = true): UseQueryResult<SystemSettingsResponse, Error> {
  const { me, status, isLoggingOut, isRevalidating, can, getScopeGeneration } = useSession();
  const userId = me?.id ?? null;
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
      const expectedScope = getScopeGeneration();
      const result = await getSettings(http, signal);
      if (signal.aborted || getScopeGeneration() !== expectedScope) {
        throw new DOMException('Aborted', 'AbortError');
      }
      return result;
    },
    enabled: enabled && sessionReady,
  });
}

export function useUpdateSettings() {
  const queryClient = useQueryClient();

  return useMutation<SystemSettingsResponse, Error, SystemSettingsPatch>({
    mutationFn: (patch) => updateSettings(http, patch),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
      void queryClient.invalidateQueries({ queryKey: ['audit'] });
    },
  });
}
