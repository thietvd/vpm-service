import {
  systemSettingsPatchSchema,
  type SystemSettingsPatch,
  type SystemSettingsResponse,
} from '@vpm/shared';
import type { Http } from '../http.js';

export function getSettings(http: Http, signal?: AbortSignal): Promise<SystemSettingsResponse> {
  return http.request<SystemSettingsResponse>('GET', '/settings', {
    ...(signal ? { signal } : {}),
  });
}

export function updateSettings(
  http: Http,
  patch: SystemSettingsPatch,
  signal?: AbortSignal,
): Promise<SystemSettingsResponse> {
  const parsed = systemSettingsPatchSchema.parse(patch);
  return http.request<SystemSettingsResponse>('PUT', '/settings', {
    body: parsed,
    ...(signal ? { signal } : {}),
  });
}
