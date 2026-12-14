import { useMutation } from '@tanstack/react-query';
import { reset, switchRole as apiSwitchRole } from '@vpm/api-client/demo';
import type { MeDto } from '@vpm/shared';
import { useCallback } from 'react';
import { useNavigate } from 'react-router';
import { http } from '../../api/http';
import { queryClient } from '../../queries/query-client';
import { canEnter } from '../../routes/route-access';
import { extractRoleCodes, landingFor } from '../../session/landing';
import { useSession } from '../../session/useSession';
import { clearDemoAction } from './events';

export function useDemoSession() {
  const navigate = useNavigate();
  const { replaceSession } = useSession();

  const switchMutation = useMutation<{ user: MeDto }, Error, string>({
    mutationFn: (username) => apiSwitchRole(http, username),
  });

  const resetMutation = useMutation<{ user: MeDto }, Error, void>({
    mutationFn: () => reset(http),
  });

  const switchRole = useCallback(
    async (username: string, target?: string): Promise<void> => {
      const { user } = await switchMutation.mutateAsync(username);
      await queryClient.cancelQueries();
      clearDemoAction();
      queryClient.clear();
      replaceSession(user);

      const nextRoles = extractRoleCodes(user.roles);
      const dest = target && canEnter(target, user) ? target : landingFor(nextRoles);
      void navigate(dest);
    },
    [navigate, replaceSession, switchMutation],
  );

  const resetDemo = useCallback(async (): Promise<void> => {
    const { user } = await resetMutation.mutateAsync();
    clearDemoAction();
    replaceSession(user);
    await queryClient.cancelQueries();
    await queryClient.invalidateQueries();
  }, [replaceSession, resetMutation]);

  return {
    switchRole,
    resetDemo,
    isSwitching: switchMutation.isPending,
    isResetting: resetMutation.isPending,
  };
}
