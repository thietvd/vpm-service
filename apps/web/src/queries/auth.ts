import { useMutation, useQuery } from '@tanstack/react-query';
import { getMe, login, logout } from '@vpm/api-client';
import type { LoginInput, MeDto } from '@vpm/shared';
import { http } from '../api/http';

export const ME_QUERY_KEY = ['auth', 'me'] as const;

export function useMe(enabled = true) {
  return useQuery<MeDto>({
    queryKey: ME_QUERY_KEY,
    queryFn: () => getMe(http),
    enabled,
  });
}

export function useLogin() {
  return useMutation<{ user: MeDto }, Error, LoginInput>({
    mutationFn: (input) => login(http, input),
  });
}

export function useLogout() {
  return useMutation<void, Error, void>({
    mutationFn: () => logout(http),
  });
}
