import type {
  CatalogItemDto,
  ListUsersQuery,
  Page,
  StationDto,
  TeamCandidateDto,
  UserDto,
} from '@vpm/shared';
import type { Http, QueryValue } from '../http.js';

export function listStations(http: Http, signal?: AbortSignal): Promise<StationDto[]> {
  return http.request<StationDto[]>('GET', '/stations', signal ? { signal } : undefined);
}

export function listCandidates(
  http: Http,
  query: { station_id: number },
  signal?: AbortSignal,
): Promise<TeamCandidateDto[]> {
  return http.request<TeamCandidateDto[]>('GET', '/teams/candidates', {
    query: { station_id: query.station_id },
    ...(signal ? { signal } : {}),
  });
}

export function listUsers(
  http: Http,
  query?: Partial<ListUsersQuery>,
  signal?: AbortSignal,
): Promise<Page<UserDto>> {
  const q: Record<string, QueryValue> | undefined = query
    ? {
        q: query.q,
        role: query.role,
        station_id: query.station_id,
        locked: query.locked,
        page: query.page,
        page_size: query.page_size,
      }
    : undefined;
  return http.request<Page<UserDto>>('GET', '/users', {
    ...(q ? { query: q } : {}),
    ...(signal ? { signal } : {}),
  });
}

export function listCatalog(
  http: Http,
  group: string,
  query?: { include_inactive?: boolean },
  signal?: AbortSignal,
): Promise<CatalogItemDto[]> {
  const q: Record<string, QueryValue> | undefined = query
    ? { include_inactive: query.include_inactive }
    : undefined;
  return http.request<CatalogItemDto[]>('GET', `/catalog/${encodeURIComponent(group)}`, {
    ...(q ? { query: q } : {}),
    ...(signal ? { signal } : {}),
  });
}
