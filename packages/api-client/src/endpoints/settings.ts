import type {
  CatalogItemDto,
  SystemSettingsPatch,
  SystemSettingsResponse,
  UpsertCatalogInput,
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
  return http.request<SystemSettingsResponse>('PUT', '/settings', {
    body: patch,
    ...(signal ? { signal } : {}),
  });
}

export function upsertCatalog(
  http: Http,
  group: string,
  input: UpsertCatalogInput,
  signal?: AbortSignal,
): Promise<CatalogItemDto[]> {
  return http.request<CatalogItemDto[]>('PUT', `/catalog/${encodeURIComponent(group)}`, {
    body: input,
    ...(signal ? { signal } : {}),
  });
}
