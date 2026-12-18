import { useMutation } from '@tanstack/react-query';
import { updateMe } from '@vpm/api-client';
import type { MeDto, UpdateMeInput } from '@vpm/shared';
import { http } from '../api/http';

export function useUpdateMe() {
  return useMutation<MeDto, Error, UpdateMeInput>({
    mutationFn: (input) => updateMe(http, input),
  });
}
