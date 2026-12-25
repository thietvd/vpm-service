import {
  createUserSchema,
  updateUserSchema,
  type CreateUserInput,
  type CreateUserResponse,
  type ResetPasswordResponse,
  type UpdateUserInput,
  type UserDto,
} from '@vpm/shared';
import type { Http } from '../http.js';

function userPath(id: number): string {
  return `/users/${encodeURIComponent(String(id))}`;
}

export function getUser(http: Http, id: number, signal?: AbortSignal): Promise<UserDto> {
  return http.request<UserDto>('GET', userPath(id), signal ? { signal } : undefined);
}

export function createUser(http: Http, input: CreateUserInput): Promise<CreateUserResponse> {
  const parsed = createUserSchema.parse(input);
  return http.request<CreateUserResponse>('POST', '/users', {
    body: {
      username: parsed.username,
      full_name: parsed.full_name,
      email: parsed.email,
      phone: parsed.phone,
      locale: parsed.locale,
      role_codes: parsed.role_codes,
      station_ids: parsed.station_ids,
      all_stations: parsed.all_stations,
      team_id: parsed.team_id,
      customer_id: parsed.customer_id,
      branch_ids: parsed.branch_ids,
    },
  });
}

export function updateUser(http: Http, id: number, input: UpdateUserInput): Promise<UserDto> {
  const parsed = updateUserSchema.parse(input);
  return http.request<UserDto>('PUT', userPath(id), {
    body: {
      full_name: parsed.full_name,
      email: parsed.email,
      phone: parsed.phone,
      locale: parsed.locale,
      role_codes: parsed.role_codes,
      station_ids: parsed.station_ids,
      all_stations: parsed.all_stations,
      team_id: parsed.team_id,
      customer_id: parsed.customer_id,
      branch_ids: parsed.branch_ids,
      locked: parsed.locked,
      base_version: parsed.base_version,
    },
  });
}

export function resetUserPassword(http: Http, id: number): Promise<ResetPasswordResponse> {
  return http.request<ResetPasswordResponse>('POST', `${userPath(id)}/reset-password`, {
    body: {},
  });
}
