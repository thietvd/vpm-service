import {
  createRoleSchema,
  updateRoleSchema,
  type CreateRoleInput,
  type RoleDto,
  type UpdateRoleInput,
} from '@vpm/shared';
import type { Http } from '../http.js';

export function listRoles(http: Http, signal?: AbortSignal): Promise<RoleDto[]> {
  return http.request<RoleDto[]>('GET', '/roles', signal ? { signal } : undefined);
}

export function createRole(http: Http, input: CreateRoleInput): Promise<RoleDto> {
  const parsed = createRoleSchema.parse(input);
  return http.request<RoleDto>('POST', '/roles', {
    body: {
      code: parsed.code,
      name_vi: parsed.name_vi,
      name_en: parsed.name_en,
      permissions: parsed.permissions,
    },
  });
}

export function updateRole(http: Http, id: number, input: UpdateRoleInput): Promise<RoleDto> {
  const parsed = updateRoleSchema.parse(input);
  return http.request<RoleDto>('PUT', `/roles/${encodeURIComponent(String(id))}`, {
    body: {
      name_vi: parsed.name_vi,
      name_en: parsed.name_en,
      permissions: parsed.permissions,
      base_version: parsed.base_version,
    },
  });
}
