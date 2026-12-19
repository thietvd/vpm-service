import type { SystemSettingsPatch, SystemSettingsResponse } from '@vpm/shared';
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
  return http.request<SystemSettingsResponse>('PUT', '/settings', {
    body: patch,
    ...(signal ? { signal } : {}),
  });
}
