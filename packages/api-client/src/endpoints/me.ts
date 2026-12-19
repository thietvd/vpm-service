import {
  preferenceQuerySchema,
  upsertPreferenceSchema,
  type MeDto,
  type PreferenceQuery,
  type UpdateMeInput,
  type UpsertPreferenceInput,
  type UserPreferenceDto,
} from '@vpm/shared';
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

export async function getPreference(
  http: Http,
  query: PreferenceQuery,
  signal?: AbortSignal,
): Promise<UserPreferenceDto> {
  const parsed = preferenceQuerySchema.parse(query);
  return http.request<UserPreferenceDto>('GET', '/me/preferences', {
    query: { screen_code: parsed.screen_code },
    ...(signal ? { signal } : {}),
  });
}

export async function upsertPreference(
  http: Http,
  input: UpsertPreferenceInput,
): Promise<UserPreferenceDto> {
  const parsed = upsertPreferenceSchema.parse(input);
  return http.request<UserPreferenceDto>('PUT', '/me/preferences', {
    body: {
      screen_code: parsed.screen_code,
      columns_json: parsed.columns_json,
      filters_json: parsed.filters_json,
    },
  });
}
