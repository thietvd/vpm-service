import type { UseQueryResult } from '@tanstack/react-query';
import { createTeam, listTeams, updateTeam } from '@vpm/api-client';
import type { CreateTeamInput, ListTeamsQuery, TeamDto, UpdateTeamInput } from '@vpm/shared';
import { useCallback } from 'react';
import { http } from '../api/http';
import { useSessionReady } from '../session/useSessionReady';
import { useScopedQuery } from './scoped-query';
import {
  acknowledgeScopedReload,
  retryScopedSessionRefresh,
  runScopedWrite,
  useScopedWrite,
  useScopedWriteState,
  type RetryScopedSessionRefreshResult,
  type ScopedSyncState,
  type ScopedWriteDeps,
  type ScopedWriteResult,
} from './scoped-write';

export const TEAM_LOCK_ID = 'teams' as const;

export const TEAM_CANCEL_KEYS = [['teams'], ['org', 'listCandidates']] as const;

export const TEAM_INVALIDATION_KEYS = [
  ['teams'],
  ['org', 'listCandidates'],
  ['org', 'listUsers'],
  ['org', 'getUser'],
  ['audit'],
] as const;

export const teamsKeys = {
  listTeams: (userId: number | null, query?: Partial<ListTeamsQuery>) =>
    ['teams', 'listTeams', userId, query ?? null] as const,
};

export type TeamCreateData =
  | { kind: 'created'; team: TeamDto }
  | { kind: 'created_without_members'; team: TeamDto; error: unknown };

export type TeamCreateResult = ScopedWriteResult<TeamCreateData>;
export type TeamUpdateResult = ScopedWriteResult<TeamDto>;

export interface CreateTeamMutationInput {
  input: CreateTeamInput;
  memberIds?: readonly number[];
  expectedScope: number;
  shouldContinue: () => boolean;
}

export interface UpdateTeamMutationInput {
  id: number;
  input: UpdateTeamInput;
  beforeTeam: TeamDto;
  expectedScope: number;
}

export interface TeamMutationsHandle {
  deps: ScopedWriteDeps;
  scopeGenAtRender: number;
  syncState: ScopedSyncState;
  create: (params: CreateTeamMutationInput) => Promise<TeamCreateResult>;
  update: (params: UpdateTeamMutationInput) => Promise<TeamUpdateResult>;
  retrySessionRefresh: (expectedScope: number) => Promise<RetryScopedSessionRefreshResult>;
  acknowledgeReload: (expectedScope: number) => void;
}

function isUsableTeamMember(member: unknown): member is { id: number } {
  if (typeof member !== 'object' || member === null) {
    return false;
  }
  const id = (member as { id?: unknown }).id;
  return typeof id === 'number' && Number.isSafeInteger(id) && id >= 1;
}

export function isUsableTeam(record: unknown): record is TeamDto {
  if (typeof record !== 'object' || record === null) {
    return false;
  }
  const candidate = record as Partial<TeamDto>;
  return (
    typeof candidate.id === 'number' &&
    Number.isSafeInteger(candidate.id) &&
    candidate.id >= 1 &&
    Array.isArray(candidate.members) &&
    candidate.members.every(isUsableTeamMember) &&
    typeof candidate.version === 'number' &&
    Number.isSafeInteger(candidate.version) &&
    candidate.version >= 1
  );
}

export function hasOwnTeamRelationChanged(
  meId: number | null,
  beforeTeam: TeamDto | null,
  afterTeam: TeamDto,
): boolean {
  if (meId === null) {
    return false;
  }
  const wasLead = beforeTeam !== null && beforeTeam.lead_user_id === meId;
  const isLead = afterTeam.lead_user_id === meId;
  const wasMember =
    beforeTeam !== null &&
    Array.isArray(beforeTeam.members) &&
    beforeTeam.members.some((m) => isUsableTeamMember(m) && m.id === meId);
  const isMember =
    Array.isArray(afterTeam.members) &&
    afterTeam.members.some((m) => isUsableTeamMember(m) && m.id === meId);
  return wasLead !== isLead || wasMember !== isMember;
}

export function useListTeams(
  query?: Partial<ListTeamsQuery>,
  enabled = true,
): UseQueryResult<TeamDto[], Error> {
  const { ready, userId, isReadyNow } = useSessionReady({
    permission: ['team.view', 'team.manage'],
  });

  return useScopedQuery<TeamDto[]>({
    queryKey: teamsKeys.listTeams(userId, query),
    ready,
    isReadyNow,
    queryFn: (signal) => listTeams(http, query, signal),
    enabled,
  });
}

export function useTeamMutations(): TeamMutationsHandle {
  const { userId, isReadyNow } = useSessionReady({ permission: 'team.manage' });
  const { deps, scopeGenAtRender } = useScopedWrite();
  const syncState = useScopedWriteState(userId, scopeGenAtRender, TEAM_LOCK_ID);

  const create = useCallback(
    async ({
      input,
      memberIds,
      expectedScope,
      shouldContinue,
    }: CreateTeamMutationInput): Promise<TeamCreateResult> => {
      const result = await runScopedWrite<TeamCreateData>(deps, {
        ready: isReadyNow(),
        userId,
        expectedScope,
        lockId: TEAM_LOCK_ID,
        cancelKeys: TEAM_CANCEL_KEYS,
        invalidateKeys: TEAM_INVALIDATION_KEYS,
        refreshSession: (data) => hasOwnTeamRelationChanged(userId, null, data.team),
        request: async (ctx) => {
          const created = await createTeam(http, input);
          const uniqueMemberIds = memberIds ? Array.from(new Set(memberIds)) : [];
          if (uniqueMemberIds.length === 0) {
            return { kind: 'created', team: created };
          }
          ctx.assertScope();
          if (!shouldContinue() || !isUsableTeam(created)) {
            return { kind: 'created_without_members', team: created, error: null };
          }
          try {
            const updated = await updateTeam(http, created.id, {
              name: created.name,
              lead_user_id: created.lead_user_id,
              active: created.active,
              member_ids: uniqueMemberIds,
              base_version: created.version,
            });
            return { kind: 'created', team: updated };
          } catch (error) {
            if (deps.getScopeGeneration() !== expectedScope) {
              throw error;
            }
            return { kind: 'created_without_members', team: created, error };
          }
        },
      });
      if (deps.getScopeGeneration() !== expectedScope) {
        return { status: 'stale' };
      }
      return result;
    },
    [deps, isReadyNow, userId],
  );

  const update = useCallback(
    async ({
      id,
      input,
      beforeTeam,
      expectedScope,
    }: UpdateTeamMutationInput): Promise<TeamUpdateResult> => {
      const result = await runScopedWrite<TeamDto>(deps, {
        ready: isReadyNow(),
        userId,
        expectedScope,
        lockId: TEAM_LOCK_ID,
        cancelKeys: TEAM_CANCEL_KEYS,
        invalidateKeys: TEAM_INVALIDATION_KEYS,
        refreshSession: (updated) => hasOwnTeamRelationChanged(userId, beforeTeam, updated),
        request: () => updateTeam(http, id, input),
      });
      if (deps.getScopeGeneration() !== expectedScope) {
        return { status: 'stale' };
      }
      return result;
    },
    [deps, isReadyNow, userId],
  );

  const retrySessionRefresh = useCallback(
    async (expectedScope: number): Promise<RetryScopedSessionRefreshResult> => {
      const result = await retryScopedSessionRefresh(deps, {
        ready: isReadyNow(),
        userId,
        expectedScope,
        lockId: TEAM_LOCK_ID,
        cancelKeys: TEAM_CANCEL_KEYS,
        invalidateKeys: TEAM_INVALIDATION_KEYS,
      });
      if (deps.getScopeGeneration() !== expectedScope) {
        return { status: 'stale' };
      }
      return result;
    },
    [deps, isReadyNow, userId],
  );

  const acknowledgeReload = useCallback(
    (expectedScope: number) => {
      acknowledgeScopedReload(userId, expectedScope, TEAM_LOCK_ID);
    },
    [userId],
  );

  return {
    deps,
    scopeGenAtRender,
    syncState,
    create,
    update,
    retrySessionRefresh,
    acknowledgeReload,
  };
}
