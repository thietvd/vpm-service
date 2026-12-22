import type { RoleDto } from '@vpm/shared';
import type { Http } from '../http.js';

export function listRoles(http: Http, signal?: AbortSignal): Promise<RoleDto[]> {
  return http.request<RoleDto[]>('GET', '/roles', signal ? { signal } : undefined);
}
