import type { MeDto, UpdateMeInput } from '@vpm/shared';
import type { Http } from '../http.js';

export function getMe(http: Http, opts?: { authProbe?: boolean }): Promise<MeDto> {
  return http.request<MeDto>('GET', '/me', {
    authProbe: opts?.authProbe,
  });
}

export function updateMe(http: Http, input: UpdateMeInput): Promise<MeDto> {
  return http.request<MeDto>('PUT', '/me', {
    body: input,
  });
}
