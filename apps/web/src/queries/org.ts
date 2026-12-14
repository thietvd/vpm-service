import { useQuery } from '@tanstack/react-query';
import { listCandidates, listCatalog, listStations, listUsers } from '@vpm/api-client';
import type {
  CatalogItemDto,
  ListUsersQuery,
  Page,
  StationDto,
  TeamCandidateDto,
  UserDto,
} from '@vpm/shared';
import { http } from '../api/http';
import { useSession } from '../session/useSession';

export function useListStations(enabled = true) {
  const { me } = useSession();
  const userId = me?.id ?? null;
  return useQuery<StationDto[]>({
    queryKey: ['org', 'listStations', userId],
    queryFn: ({ signal }) => listStations(http, signal),
    enabled: enabled && userId !== null,
  });
}

export function useListCandidates(query: { station_id: number }, enabled = true) {
  const { me } = useSession();
  const userId = me?.id ?? null;
  return useQuery<TeamCandidateDto[]>({
    queryKey: ['org', 'listCandidates', userId, query],
    queryFn: ({ signal }) => listCandidates(http, query, signal),
    enabled: enabled && userId !== null && query.station_id > 0,
  });
}

export function useListUsers(query?: Partial<ListUsersQuery>, enabled = true) {
  const { me } = useSession();
  const userId = me?.id ?? null;
  return useQuery<Page<UserDto>>({
    queryKey: ['org', 'listUsers', userId, query ?? null],
    queryFn: ({ signal }) => listUsers(http, query, signal),
    enabled: enabled && userId !== null,
  });
}

export function useListCatalog(
  group: string,
  query?: { include_inactive?: boolean },
  enabled = true,
) {
  const { me } = useSession();
  const userId = me?.id ?? null;
  return useQuery<CatalogItemDto[]>({
    queryKey: ['org', 'listCatalog', userId, group, query ?? null],
    queryFn: ({ signal }) => listCatalog(http, group, query, signal),
    enabled: enabled && userId !== null && group.length > 0,
  });
}
