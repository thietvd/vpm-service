import {
  createTeamSchema,
  listTeamsQuerySchema,
  updateTeamSchema,
  type CreateTeamInput,
  type ListTeamsQuery,
  type TeamDto,
  type UpdateTeamInput,
} from '@vpm/shared';
import type { Http, QueryValue } from '../http.js';

export function listTeams(
  http: Http,
  query?: Partial<ListTeamsQuery>,
  signal?: AbortSignal,
): Promise<TeamDto[]> {
  let q: Record<string, QueryValue> | undefined;
  if (query !== undefined) {
    const parsed = listTeamsQuerySchema.parse(query);
    if (parsed.station_id !== undefined) {
      q = { station_id: parsed.station_id };
    }
  }
  return http.request<TeamDto[]>('GET', '/teams', {
    ...(q ? { query: q } : {}),
    ...(signal ? { signal } : {}),
  });
}

export function createTeam(
  http: Http,
  input: CreateTeamInput,
  signal?: AbortSignal,
): Promise<TeamDto> {
  const parsed = createTeamSchema.parse(input);
  return http.request<TeamDto>('POST', '/teams', {
    body: {
      station_id: parsed.station_id,
      name: parsed.name,
      lead_user_id: parsed.lead_user_id,
      active: parsed.active,
    },
    ...(signal ? { signal } : {}),
  });
}

export function updateTeam(
  http: Http,
  id: number,
  input: UpdateTeamInput,
  signal?: AbortSignal,
): Promise<TeamDto> {
  const parsed = updateTeamSchema.parse(input);
  return http.request<TeamDto>('PUT', `/teams/${encodeURIComponent(String(id))}`, {
    body: {
      name: parsed.name,
      lead_user_id: parsed.lead_user_id,
      active: parsed.active,
      member_ids: parsed.member_ids,
      base_version: parsed.base_version,
    },
    ...(signal ? { signal } : {}),
  });
}
