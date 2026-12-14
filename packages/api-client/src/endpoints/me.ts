import type { MeDto } from '@vpm/shared';
import type { Http } from '../http.js';

export function getMe(http: Http, opts?: { authProbe?: boolean }): Promise<MeDto> {
  return http.request<MeDto>('GET', '/me', {
    authProbe: opts?.authProbe,
  });
}
