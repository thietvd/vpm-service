import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { ROLE_CODES, type TeamCandidateDto, type TeamDto } from '@vpm/shared';
import { readSettledQuery } from '../../queries/settled-query';

export const TEAM_COLUMNS = ['station', 'lead', 'members', 'active', 'updated_at'] as const;

export type TeamColumn = (typeof TEAM_COLUMNS)[number];

export const ALL_STATIONS_FILTER_VALUE = '__all__';

export const MAX_TEAM_MEMBERS = 500;

export const TEAM_FORM_FIELDS = ['name', 'lead_user_id', 'member_ids', 'active'] as const;

export const TEAM_ERROR_CODE_TO_FIELD: Readonly<Record<string, string>> = {
  TEAM_LEAD_NOT_ELIGIBLE: 'lead_user_id',
  TEAM_LEAD_OUT_OF_SCOPE: 'lead_user_id',
  TEAM_MEMBER_OUT_OF_SCOPE: 'member_ids',
};

const TEAM_LEAD_ROLE_CODE = ROLE_CODES.find((code) => code === 'TEAM_LEAD') ?? 'TEAM_LEAD';

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

export function formatTeamDateTime(iso: string | null | undefined, fallback: string): string {
  if (!iso) {
    return fallback;
  }
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) {
    return iso;
  }
  const shifted = new Date(ms + VN_OFFSET_MS);
  const dd = String(shifted.getUTCDate()).padStart(2, '0');
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = String(shifted.getUTCFullYear()).padStart(4, '0');
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const min = String(shifted.getUTCMinutes()).padStart(2, '0');
  return `${dd}/${mm}/${yyyy} ${hh}:${min}`;
}

export function resolveTeamLeadDisplayName(
  team: TeamDto,
  stationCandidates: readonly TeamCandidateDto[] | undefined,
  fallback: string,
): string {
  const fromMembers = Array.isArray(team.members)
    ? team.members.find((m) => m.id === team.lead_user_id)
    : undefined;
  if (fromMembers) {
    return fromMembers.full_name;
  }
  if (stationCandidates) {
    const fromCandidates = stationCandidates.find((c) => c.id === team.lead_user_id);
    if (fromCandidates) {
      return fromCandidates.full_name;
    }
  }
  return fallback;
}

export function filterEligibleLeads(candidates: readonly TeamCandidateDto[]): TeamCandidateDto[] {
  return candidates.filter((candidate) => candidate.roles.includes(TEAM_LEAD_ROLE_CODE));
}

export function readSettledTeamForEdit(
  queryClient: QueryClient,
  queryKey: QueryKey,
  teamId: number,
): TeamDto | undefined {
  const list = readSettledQuery<TeamDto[]>(queryClient, queryKey);
  if (!list) {
    return undefined;
  }
  const found = list.find((item) => item.id === teamId);
  if (!found || !Array.isArray(found.members)) {
    return undefined;
  }
  return found;
}

export function normalizeMemberIds(memberIds: readonly number[]): number[] {
  return Array.from(new Set(memberIds)).sort((a, b) => a - b);
}
