import { ApiRequestError } from '@vpm/api-client';
import type { MeDto, TeamDto } from '@vpm/shared';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../e2e/helpers-core';
import { createDeferred } from '../../test/helpers/deferred';
import { expectK7Invalidated, expectK7Untouched, seedK7Cache } from '../../test/helpers/k7';
import { createTestQueryClient } from '../../test/helpers/query';
import { createFakeSession, makeMe } from '../../test/helpers/session';
import { http } from '../api/http';
import { auditKeys } from './audit';
import { equipmentKeys } from './equipment';
import { orgKeys, useListCandidates } from './org';
import * as scopedWrites from './scoped-write';
import { clearScopedWriteState } from './scoped-write';
import { slaKeys } from './sla';
import { hasOwnTeamRelationChanged, teamsKeys, useListTeams, useTeamMutations } from './teams';

// Independent contract expectations (must NOT import product key arrays).
const EXPECTED_LOCK_ID = 'teams';
const EXPECTED_CANCEL_PREFIXES = [['teams'], ['org', 'listCandidates']] as const;
const EXPECTED_INVALIDATION_PREFIXES = [
  ['teams'],
  ['org', 'listCandidates'],
  ['org', 'listUsers'],
  ['org', 'getUser'],
  ['audit'],
] as const;

function makeTeam(overrides: Partial<TeamDto> = {}): TeamDto {
  return {
    id: 10,
    station_id: 2,
    name: 'Nhóm KTV A',
    lead_user_id: 50,
    lead_full_name: 'Trưởng A',
    active: true,
    members: [
      { id: 60, full_name: 'KTV 1' },
      { id: 61, full_name: 'KTV 2' },
    ],
    version: 1,
    created_at: '2026-12-20T08:00:00+07:00',
    updated_at: '2026-12-20T09:00:00+07:00',
    ...overrides,
  };
}

function expectKeyPrefixesMatch(
  actual: readonly (readonly unknown[])[] | undefined,
  expected: readonly (readonly unknown[])[],
  label: string,
): void {
  expectSafe(
    Array.isArray(actual) &&
      actual.length === expected.length &&
      actual.every(
        (key, idx) =>
          Array.isArray(key) &&
          key.length === expected[idx]!.length &&
          key.every((part, partIdx) => part === expected[idx]![partIdx]),
      ),
    label,
  );
}

function expectExactInvalidationCounts(
  invalidateSpy: {
    mock: { calls: ReadonlyArray<readonly [{ queryKey?: readonly unknown[] }?, ...unknown[]]> };
  },
  expectedPrefixes: readonly (readonly unknown[])[],
  fixedMessage: string,
): void {
  const actualKeys = invalidateSpy.mock.calls.map((c) => c[0]?.queryKey ?? []);
  expectSafe(actualKeys.length === expectedPrefixes.length, fixedMessage);
  for (const prefix of expectedPrefixes) {
    const matches = actualKeys.filter(
      (k) => k.length === prefix.length && k.every((p, i) => p === prefix[i]),
    );
    expectSafe(matches.length === 1, fixedMessage);
  }
}

function expectStaleOutcome(result: { status: string }, label: string): void {
  expectSafe(result.status === 'stale' && !('data' in result) && !('error' in result), label);
}

describe('queries/teams (AD-06)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    clearScopedWriteState();
  });

  it('07B-4: useListTeams requires team.view or team.manage even when enabled is omitted and uses K7 key', async () => {
    const expectedTeam = makeTeam();
    const requestSpy = vi.spyOn(http, 'request').mockResolvedValue([expectedTeam]);

    // Missing both team.view and team.manage -> 0 GET even with default enabled
    const noPermSession = createFakeSession({
      me: makeMe({ id: 7, permissions: ['station.manage', 'audit.view'] }),
    });
    const noPermQc = createTestQueryClient();
    const noPermHook = renderHook(() => useListTeams(), {
      wrapper: noPermSession.createWrapper(noPermQc),
    });
    expect(noPermHook.result.current.isEnabled).toBe(false);
    expect(noPermHook.result.current.fetchStatus).toBe('idle');
    expect(requestSpy).toHaveBeenCalledTimes(0);
    noPermHook.unmount();

    // Only team.view -> allowed to GET /teams
    const viewOnlySession = createFakeSession({
      me: makeMe({ id: 8, permissions: ['team.view'] }),
    });
    const viewOnlyQc = createTestQueryClient();
    const viewHook = renderHook(() => useListTeams({ station_id: 2 }), {
      wrapper: viewOnlySession.createWrapper(viewOnlyQc),
    });
    await waitFor(() => {
      expect(viewHook.result.current.isSuccess).toBe(true);
    });
    expect(requestSpy).toHaveBeenCalledTimes(1);
    const cachedView = viewOnlyQc.getQueryData<TeamDto[]>(
      teamsKeys.listTeams(8, { station_id: 2 }),
    );
    expectSafe(
      Array.isArray(cachedView) && cachedView.length === 1,
      'team.view query must cache expected TeamDto under K7 key',
    );
    const cachedViewTeam = cachedView?.[0];
    expectSafe(
      cachedViewTeam?.id === expectedTeam.id &&
        cachedViewTeam?.station_id === expectedTeam.station_id &&
        cachedViewTeam?.name === expectedTeam.name &&
        cachedViewTeam?.lead_user_id === expectedTeam.lead_user_id &&
        cachedViewTeam?.active === expectedTeam.active,
      'Team view cache metadata must match',
    );
    expectSafe(Array.isArray(cachedViewTeam?.members), 'Team view cache must include members');
    expectExactIdSet(
      (cachedViewTeam?.members ?? []).map((member) => member.id),
      expectedTeam.members.map((member) => member.id),
      'Team view cache member ids',
      { ordered: true },
    );
    expectSafe(
      cachedViewTeam?.members.every(
        (member, index) => member.full_name === expectedTeam.members[index]?.full_name,
      ) === true,
      'Team view cache member names must match',
    );
    viewHook.unmount();

    // Only team.manage -> allowed to GET /teams with null query slot when omitted
    const manageSession = createFakeSession({
      me: makeMe({ id: 9, permissions: ['team.manage'] }),
    });
    const manageQc = createTestQueryClient();
    const manageHook = renderHook(() => useListTeams(), {
      wrapper: manageSession.createWrapper(manageQc),
    });
    await waitFor(() => {
      expect(manageHook.result.current.isSuccess).toBe(true);
    });
    expect(requestSpy).toHaveBeenCalledTimes(2);
    const cachedManage = manageQc.getQueryData<TeamDto[]>(teamsKeys.listTeams(9));
    expectSafe(
      Array.isArray(cachedManage) && cachedManage.length === 1,
      'team.manage query must cache expected TeamDto under default null query slot',
    );
    const cachedManageTeam = cachedManage?.[0];
    expectSafe(
      cachedManageTeam?.id === expectedTeam.id &&
        cachedManageTeam?.station_id === expectedTeam.station_id &&
        cachedManageTeam?.name === expectedTeam.name &&
        cachedManageTeam?.lead_user_id === expectedTeam.lead_user_id &&
        cachedManageTeam?.active === expectedTeam.active,
      'Team manage cache metadata must match',
    );
    expectSafe(Array.isArray(cachedManageTeam?.members), 'Team manage cache must include members');
    expectExactIdSet(
      (cachedManageTeam?.members ?? []).map((member) => member.id),
      expectedTeam.members.map((member) => member.id),
      'Team manage cache member ids',
      { ordered: true },
    );
    expectSafe(
      cachedManageTeam?.members.every(
        (member, index) => member.full_name === expectedTeam.members[index]?.full_name,
      ) === true,
      'Team manage cache member names must match',
    );
    manageHook.unmount();
  });

  it('07B-W1: wiring — create (empty team) passes exact lockId, permission, expectedScope, 2 cancel prefixes, 5 invalidate prefixes, refreshSession policy, and rejects scope drift with unchanged permissions', async () => {
    const coreSpy = vi.spyOn(scopedWrites, 'runScopedWrite');
    const created = makeTeam({ id: 42, lead_user_id: 50, members: [] });
    const requestSpy = vi.spyOn(http, 'request').mockResolvedValue(created);

    // 1. Without team.manage -> ready=false -> stale, 0 HTTP
    const noPermSession = createFakeSession({
      me: makeMe({ id: 5, permissions: ['team.view'] }),
      scopeGeneration: 3,
    });
    const noPermHook = renderHook(() => useTeamMutations(), {
      wrapper: noPermSession.createWrapper(createTestQueryClient()),
    });
    const noPermRes = await noPermHook.result.current.create({
      input: { station_id: 2, name: 'Nhóm Mới', lead_user_id: 50, active: true },
      expectedScope: noPermHook.result.current.scopeGenAtRender,
      shouldContinue: () => true,
    });
    expectStaleOutcome(noPermRes, 'W1: create without team.manage must return stale');
    expect(requestSpy).toHaveBeenCalledTimes(0);
    expect(coreSpy).toHaveBeenCalledTimes(1);
    const noPermOpts = coreSpy.mock.calls[0]![1];
    expect(noPermOpts.ready).toBe(false);
    expect(noPermOpts.lockId).toBe(EXPECTED_LOCK_ID);
    expect(noPermOpts.expectedScope).toBe(3);
    noPermHook.unmount();

    // 2. Scope changes BEFORE send while permissions stay unchanged -> passes original expectedScope (NOT live gen), stale, 0 HTTP
    coreSpy.mockClear();
    const driftSession = createFakeSession({
      me: makeMe({ id: 5, permissions: ['team.manage'] }),
      scopeGeneration: 7,
    });
    const driftHook = renderHook(() => useTeamMutations(), {
      wrapper: driftSession.createWrapper(createTestQueryClient()),
    });
    const capturedScope = driftHook.result.current.scopeGenAtRender;
    driftSession.bumpScopeGeneration();
    const driftRes = await driftHook.result.current.create({
      input: { station_id: 2, name: 'Nhóm Lệch Phạm Vi', lead_user_id: 50, active: true },
      expectedScope: capturedScope,
      shouldContinue: () => true,
    });
    expectStaleOutcome(
      driftRes,
      'W1: create after scope bump with same permission must return stale',
    );
    expect(requestSpy).toHaveBeenCalledTimes(0);
    expect(coreSpy).toHaveBeenCalledTimes(1);
    expect(coreSpy.mock.calls[0]![1].expectedScope).toBe(7);
    driftHook.unmount();

    // 3. With team.manage -> ready=true, exact independent cancel/invalidate keys & refreshSession predicate
    coreSpy.mockClear();
    const manageSession = createFakeSession({
      me: makeMe({ id: 5, permissions: ['team.manage'] }),
      scopeGeneration: 7,
    });
    const manageHook = renderHook(() => useTeamMutations(), {
      wrapper: manageSession.createWrapper(createTestQueryClient()),
    });
    const res = await manageHook.result.current.create({
      input: { station_id: 2, name: 'Nhóm Mới', lead_user_id: 50, active: true },
      expectedScope: manageHook.result.current.scopeGenAtRender,
      shouldContinue: () => true,
    });
    expect(res.status).toBe('succeeded');
    expect(requestSpy).toHaveBeenCalledTimes(1);
    expect(requestSpy.mock.calls[0]?.[0]).toBe('POST');
    expect(requestSpy.mock.calls[0]?.[1]).toBe('/teams');

    expect(coreSpy).toHaveBeenCalledTimes(1);
    const opts = coreSpy.mock.calls[0]![1];
    expect(opts.ready).toBe(true);
    expect(opts.userId).toBe(5);
    expect(opts.expectedScope).toBe(7);
    expect(opts.lockId).toBe(EXPECTED_LOCK_ID);
    expectKeyPrefixesMatch(opts.cancelKeys, EXPECTED_CANCEL_PREFIXES, 'W1 cancelKeys mismatch');
    expectKeyPrefixesMatch(
      opts.invalidateKeys,
      EXPECTED_INVALIDATION_PREFIXES,
      'W1 invalidateKeys mismatch',
    );
    expect(typeof opts.refreshSession).toBe('function');
    const predicate = opts.refreshSession as (data: { kind: string; team: TeamDto }) => boolean;
    expect(predicate({ kind: 'created', team: makeTeam({ lead_user_id: 50, members: [] }) })).toBe(
      false,
    );
    expect(predicate({ kind: 'created', team: makeTeam({ lead_user_id: 5, members: [] }) })).toBe(
      true,
    );
    expect(
      predicate({
        kind: 'created',
        team: makeTeam({ lead_user_id: 50, members: [{ id: 5, full_name: 'Me' }] }),
      }),
    ).toBe(true);
    manageHook.unmount();
  });

  it('07B-W2: wiring — create with members runs POST then PUT in one scoped write with exact independent options and refreshSession policy', async () => {
    const coreSpy = vi.spyOn(scopedWrites, 'runScopedWrite');
    const createdEmpty = makeTeam({ id: 77, lead_user_id: 50, active: false, members: [] });
    const updatedWithMembers = makeTeam({
      id: 77,
      lead_user_id: 50,
      active: false,
      members: [
        { id: 60, full_name: 'KTV 1' },
        { id: 61, full_name: 'KTV 2' },
      ],
    });
    const requestSpy = vi
      .spyOn(http, 'request')
      .mockResolvedValueOnce(createdEmpty)
      .mockResolvedValueOnce(updatedWithMembers);

    const session = createFakeSession({
      me: makeMe({ id: 5, permissions: ['team.manage'] }),
      scopeGeneration: 11,
    });
    const hook = renderHook(() => useTeamMutations(), {
      wrapper: session.createWrapper(createTestQueryClient()),
    });

    const res = await hook.result.current.create({
      input: { station_id: 2, name: 'Nhóm Đủ TV', lead_user_id: 50, active: false },
      memberIds: [60, 61, 60],
      expectedScope: hook.result.current.scopeGenAtRender,
      shouldContinue: () => true,
    });

    expectSafe(
      res.status === 'succeeded' && res.data.kind === 'created',
      'W2: create with members must return created TeamDto with deduplicated members',
    );
    const resTeam =
      res.status === 'succeeded' && res.data.kind === 'created' ? res.data.team : undefined;
    expectSafe(
      resTeam?.id === updatedWithMembers.id &&
        resTeam?.station_id === updatedWithMembers.station_id &&
        resTeam?.name === updatedWithMembers.name &&
        resTeam?.lead_user_id === updatedWithMembers.lead_user_id &&
        resTeam?.active === updatedWithMembers.active,
      'W2 returned team metadata must match',
    );
    expectSafe(Array.isArray(resTeam?.members), 'W2 returned team must include members');
    expectExactIdSet(
      (resTeam?.members ?? []).map((member) => member.id),
      updatedWithMembers.members.map((member) => member.id),
      'W2 returned team member ids',
      { ordered: true },
    );
    expectSafe(
      resTeam?.members.every(
        (member, index) => member.full_name === updatedWithMembers.members[index]?.full_name,
      ) === true,
      'W2 returned team member names must match',
    );
    expect(coreSpy).toHaveBeenCalledTimes(1);
    const opts = coreSpy.mock.calls[0]![1];
    expect(opts.lockId).toBe(EXPECTED_LOCK_ID);
    expect(opts.ready).toBe(true);
    expect(opts.expectedScope).toBe(11);
    expectKeyPrefixesMatch(opts.cancelKeys, EXPECTED_CANCEL_PREFIXES, 'W2 cancelKeys mismatch');
    expectKeyPrefixesMatch(
      opts.invalidateKeys,
      EXPECTED_INVALIDATION_PREFIXES,
      'W2 invalidateKeys mismatch',
    );

    // W2: verify BOTH branches of refreshSession predicate
    const predicate = opts.refreshSession as (data: { kind: string; team: TeamDto }) => boolean;
    expect(predicate({ kind: 'created', team: updatedWithMembers })).toBe(false);
    expect(
      predicate({
        kind: 'created',
        team: makeTeam({ id: 77, lead_user_id: 50, members: [{ id: 5, full_name: 'Me' }] }),
      }),
    ).toBe(true);

    expect(requestSpy).toHaveBeenCalledTimes(2);
    expect(requestSpy.mock.calls[0]?.[0]).toBe('POST');
    expect(requestSpy.mock.calls[0]?.[1]).toBe('/teams');
    expect(requestSpy.mock.calls[1]?.[0]).toBe('PUT');
    expect(requestSpy.mock.calls[1]?.[1]).toBe('/teams/77');
    const putBody = requestSpy.mock.calls[1]?.[2]?.body as Record<string, unknown> | undefined;
    expectSafe(
      putBody?.['name'] === createdEmpty.name &&
        putBody?.['lead_user_id'] === 50 &&
        putBody?.['active'] === false,
      'W2: PUT step must preserve created team metadata',
    );
    expectExactIdSet(
      (putBody?.['member_ids'] as number[]) ?? [],
      [60, 61],
      'W2: PUT step must send deduplicated member_ids',
    );
    hook.unmount();
  });

  it('07B-W2: creating with members requires team.manage before POST and PUT', async () => {
    const coreSpy = vi.spyOn(scopedWrites, 'runScopedWrite');
    const requestSpy = vi.spyOn(http, 'request').mockResolvedValue(makeTeam());
    const session = createFakeSession({
      me: makeMe({ id: 5, permissions: ['team.view'] }),
      scopeGeneration: 11,
    });
    const hook = renderHook(() => useTeamMutations(), {
      wrapper: session.createWrapper(createTestQueryClient()),
    });
    const result = await hook.result.current.create({
      input: { station_id: 2, name: 'Nhóm đủ thành viên', lead_user_id: 50, active: true },
      memberIds: [60, 61],
      expectedScope: 11,
      shouldContinue: () => true,
    });

    expect(coreSpy).toHaveBeenCalledTimes(1);
    expect(coreSpy.mock.calls[0]?.[1].ready).toBe(false);
    expect(requestSpy).toHaveBeenCalledTimes(0);
    expectStaleOutcome(result, 'W2: create with members without team.manage must return stale');
  });

  it('07B-W3: wiring — update enforces team.manage permission, rejects scope drift with unchanged permission, and passes exact independent options', async () => {
    const coreSpy = vi.spyOn(scopedWrites, 'runScopedWrite');
    const beforeTeam = makeTeam({
      id: 10,
      lead_user_id: 50,
      members: [{ id: 5, full_name: 'Me' }],
    });
    const afterTeam = makeTeam({
      id: 10,
      lead_user_id: 50,
      members: [],
    });
    const requestSpy = vi.spyOn(http, 'request').mockResolvedValue(afterTeam);

    // 1. Missing team.manage -> ready=false, stale, 0 HTTP
    const noPermSession = createFakeSession({
      me: makeMe({ id: 5, permissions: ['team.view'] }),
      scopeGeneration: 4,
    });
    const noPermHook = renderHook(() => useTeamMutations(), {
      wrapper: noPermSession.createWrapper(createTestQueryClient()),
    });
    const noPermRes = await noPermHook.result.current.update({
      id: 10,
      beforeTeam,
      input: {
        name: afterTeam.name,
        lead_user_id: 50,
        active: true,
        member_ids: [],
        base_version: beforeTeam.version,
      },
      expectedScope: noPermHook.result.current.scopeGenAtRender,
    });
    expectStaleOutcome(noPermRes, 'W3: update without team.manage must return stale');
    expect(requestSpy).toHaveBeenCalledTimes(0);
    expect(coreSpy).toHaveBeenCalledTimes(1);
    expect(coreSpy.mock.calls[0]![1].ready).toBe(false);
    expect(coreSpy.mock.calls[0]![1].expectedScope).toBe(4);
    noPermHook.unmount();

    // 2. Scope bump before send with unchanged permissions -> passes old expectedScope, stale, 0 HTTP
    coreSpy.mockClear();
    const driftSession = createFakeSession({
      me: makeMe({ id: 5, permissions: ['team.manage'] }),
      scopeGeneration: 4,
    });
    const driftHook = renderHook(() => useTeamMutations(), {
      wrapper: driftSession.createWrapper(createTestQueryClient()),
    });
    const capturedScope = driftHook.result.current.scopeGenAtRender;
    driftSession.bumpScopeGeneration();
    const driftRes = await driftHook.result.current.update({
      id: 10,
      beforeTeam,
      input: {
        name: afterTeam.name,
        lead_user_id: 50,
        active: true,
        member_ids: [],
        base_version: beforeTeam.version,
      },
      expectedScope: capturedScope,
    });
    expectStaleOutcome(driftRes, 'W3: update after scope bump must return stale');
    expect(requestSpy).toHaveBeenCalledTimes(0);
    expect(coreSpy).toHaveBeenCalledTimes(1);
    expect(coreSpy.mock.calls[0]![1].expectedScope).toBe(4);
    driftHook.unmount();

    // 3. With team.manage -> ready=true, exact keys & refreshSession policy
    coreSpy.mockClear();
    const session = createFakeSession({
      me: makeMe({ id: 5, permissions: ['team.manage'] }),
      scopeGeneration: 4,
    });
    const hook = renderHook(() => useTeamMutations(), {
      wrapper: session.createWrapper(createTestQueryClient()),
    });

    const res = await hook.result.current.update({
      id: 10,
      beforeTeam,
      input: {
        name: afterTeam.name,
        lead_user_id: 50,
        active: true,
        member_ids: [],
        base_version: beforeTeam.version,
      },
      expectedScope: hook.result.current.scopeGenAtRender,
    });

    expect(res.status).toBe('succeeded');
    expect(requestSpy).toHaveBeenCalledTimes(1);
    expect(coreSpy).toHaveBeenCalledTimes(1);
    const opts = coreSpy.mock.calls[0]![1];
    expect(opts.ready).toBe(true);
    expect(opts.lockId).toBe(EXPECTED_LOCK_ID);
    expect(opts.expectedScope).toBe(4);
    expectKeyPrefixesMatch(opts.cancelKeys, EXPECTED_CANCEL_PREFIXES, 'W3 cancelKeys mismatch');
    expectKeyPrefixesMatch(
      opts.invalidateKeys,
      EXPECTED_INVALIDATION_PREFIXES,
      'W3 invalidateKeys mismatch',
    );
    const predicate = opts.refreshSession as (data: TeamDto) => boolean;
    expect(predicate(afterTeam)).toBe(true);
    expect(predicate(beforeTeam)).toBe(false);
    expect(
      hasOwnTeamRelationChanged(
        5,
        makeTeam({ lead_user_id: 5, members: [] }),
        makeTeam({ lead_user_id: 99, members: [] }),
      ),
    ).toBe(true);
    expect(
      hasOwnTeamRelationChanged(
        5,
        makeTeam({ lead_user_id: 99, members: [] }),
        makeTeam({ lead_user_id: 99, members: [] }),
      ),
    ).toBe(false);
    hook.unmount();
  });

  it('07B-R3: create, update, and retrySessionRefresh return stale when scope changes post-core or without permission, and preserve results when only isSessionReady flips in same scope', async () => {
    const origRun = scopedWrites.runScopedWrite;
    const origRetry = scopedWrites.retryScopedSessionRefresh;
    const coreSpy = vi.spyOn(scopedWrites, 'runScopedWrite');
    const retrySpy = vi.spyOn(scopedWrites, 'retryScopedSessionRefresh');
    const requestSpy = vi.spyOn(http, 'request');

    // 1. Scope changes right after runScopedWrite resolves (both success and error) -> stale
    for (const op of ['create', 'update'] as const) {
      for (const fail of [false, true]) {
        clearScopedWriteState();
        const session = createFakeSession({
          me: makeMe({ id: 5, permissions: ['team.manage'] }),
          scopeGeneration: 2,
        });
        const hook = renderHook(() => useTeamMutations(), {
          wrapper: session.createWrapper(createTestQueryClient()),
        });

        if (fail) {
          requestSpy.mockRejectedValueOnce(new ApiRequestError(409, 'CONFLICT', 'conflict'));
        } else {
          requestSpy.mockResolvedValueOnce(makeTeam());
        }

        let coreStatus: string | undefined;
        coreSpy.mockImplementationOnce((deps, opts) => {
          const p = origRun(deps, opts);
          void p.then((val) => {
            coreStatus = val.status;
            session.bumpScopeGeneration();
          });
          return p;
        });

        const res =
          op === 'create'
            ? await hook.result.current.create({
                input: { station_id: 2, name: 'T', lead_user_id: 50, active: true },
                expectedScope: 2,
                shouldContinue: () => true,
              })
            : await hook.result.current.update({
                id: 10,
                beforeTeam: makeTeam(),
                input: {
                  name: 'T',
                  lead_user_id: 50,
                  active: true,
                  member_ids: [],
                  base_version: 1,
                },
                expectedScope: 2,
              });

        expectSafe(
          coreStatus === (fail ? 'error' : 'succeeded'),
          'Core must have settled before post-core scope bump',
        );
        expectStaleOutcome(res, 'R3: post-core scope bump must return stale without data/error');
        hook.unmount();
      }
    }

    // 2. retrySessionRefresh: missing team.manage OR pre-send scope drift -> stale (0 /me)
    {
      clearScopedWriteState();
      const refreshSpy = vi.fn(() => Promise.resolve(makeMe({ id: 5 })));
      const noPermSession = createFakeSession({
        me: makeMe({ id: 5, permissions: ['team.view'] }),
        scopeGeneration: 2,
        refreshSession: refreshSpy,
      });
      const noPermHook = renderHook(() => useTeamMutations(), {
        wrapper: noPermSession.createWrapper(createTestQueryClient()),
      });
      retrySpy.mockClear();
      const rNoPerm = await noPermHook.result.current.retrySessionRefresh(2);
      expect(retrySpy).toHaveBeenCalledTimes(1);
      expect(retrySpy.mock.calls[0]?.[1].ready).toBe(false);
      expectStaleOutcome(rNoPerm, 'R3: retrySessionRefresh without team.manage must return stale');
      expect(refreshSpy).toHaveBeenCalledTimes(0);
      noPermHook.unmount();

      clearScopedWriteState();
      const driftSession = createFakeSession({
        me: makeMe({ id: 5, permissions: ['team.manage'] }),
        scopeGeneration: 2,
        refreshSession: refreshSpy,
      });
      const driftHook = renderHook(() => useTeamMutations(), {
        wrapper: driftSession.createWrapper(createTestQueryClient()),
      });
      driftSession.bumpScopeGeneration();
      const rDrift = await driftHook.result.current.retrySessionRefresh(2);
      expectStaleOutcome(rDrift, 'R3: retrySessionRefresh after scope drift must return stale');
      expect(refreshSpy).toHaveBeenCalledTimes(0);
      driftHook.unmount();
    }

    // 3. Scope changes right after retryScopedSessionRefresh settles -> stale
    {
      clearScopedWriteState();
      let meCalls = 0;
      const session = createFakeSession({
        me: makeMe({ id: 5, permissions: ['team.manage'] }),
        scopeGeneration: 2,
        refreshSession: () => {
          meCalls += 1;
          if (meCalls === 1) {
            return Promise.reject(new Error('net'));
          }
          return Promise.resolve(makeMe({ id: 5, permissions: ['team.manage'] }));
        },
      });
      const hook = renderHook(() => useTeamMutations(), {
        wrapper: session.createWrapper(createTestQueryClient()),
      });
      requestSpy.mockResolvedValueOnce(makeTeam({ lead_user_id: 5, members: [] }));
      const first = await hook.result.current.create({
        input: { station_id: 2, name: 'T', lead_user_id: 5, active: true },
        expectedScope: 2,
        shouldContinue: () => true,
      });
      expect(first.status).toBe('session_refresh_failed');

      let retryCoreStatus: string | undefined;
      retrySpy.mockImplementationOnce((deps, opts) => {
        const p = origRetry(deps, opts);
        void p.then((val) => {
          retryCoreStatus = val.status;
          session.bumpScopeGeneration();
        });
        return p;
      });
      const retried = await hook.result.current.retrySessionRefresh(2);
      expect(retryCoreStatus).toBe('succeeded');
      expectStaleOutcome(retried, 'R3: post-core scope bump on retry must return stale');
      hook.unmount();
    }

    // 4. Per khung-crud §3.8: ONLY isSessionReady flipping false in the SAME scope MUST NOT discard partial success or error
    {
      clearScopedWriteState();
      const session = createFakeSession({
        me: makeMe({ id: 5, permissions: ['team.manage'] }),
        scopeGeneration: 2,
      });
      const hook = renderHook(() => useTeamMutations(), {
        wrapper: session.createWrapper(createTestQueryClient()),
      });
      const created = makeTeam({ id: 88, members: [] });
      const putErr = new ApiRequestError(409, 'CONFLICT', 'conflict', { user_id: 60 });
      requestSpy.mockResolvedValueOnce(created).mockRejectedValueOnce(putErr);

      coreSpy.mockImplementationOnce((deps, opts) => {
        const p = origRun(deps, opts);
        void p.then(() => {
          session.setLiveState({ isRevalidating: true });
        });
        return p;
      });

      const res = await hook.result.current.create({
        input: { station_id: 2, name: 'Partial', lead_user_id: 50, active: true },
        memberIds: [60],
        expectedScope: 2,
        shouldContinue: () => true,
      });
      expectSafe(
        res.status === 'succeeded' &&
          res.data.kind === 'created_without_members' &&
          res.data.team.id === 88 &&
          res.data.error === putErr,
        'R3: same-scope revalidation must preserve created_without_members team id and PUT error',
      );
      hook.unmount();
    }
  });

  it('07B-8 & 07B-S3 & KC-12: PUT failure after POST returns created_without_members, invalidates exact 5 K7 prefixes once, refreshes active team cache, and scope change between POST and PUT aborts PUT', async () => {
    const queryClient = createTestQueryClient();
    const userId = 5;
    seedK7Cache(queryClient, userId);

    const k7TeamKeys = [
      teamsKeys.listTeams(userId),
      orgKeys.listCandidates(userId, { station_id: 10 }),
      orgKeys.listUsers(userId, { page: 1, page_size: 50 }),
      ['org', 'getUser', userId, 7] as const,
      auditKeys.listAudit(userId, { page: 1, page_size: 50 }),
    ];
    const untouchedKeys = [
      orgKeys.listStations(userId),
      equipmentKeys.listEquipment(userId, { page: 1, page_size: 50 }),
      slaKeys.listSlaLevels(userId),
    ];

    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    const created = makeTeam({ id: 91, lead_user_id: 50, members: [] });
    const putErr = new ApiRequestError(409, 'CONFLICT', 'conflict', { user_id: 60 });

    const requestSpy = vi.spyOn(http, 'request').mockImplementation((method, path) => {
      if (method === 'GET' && path === '/teams') {
        return Promise.resolve([created]);
      }
      if (method === 'POST' && path === '/teams') {
        return Promise.resolve(created);
      }
      if (method === 'PUT' && path === '/teams/91') {
        return Promise.reject(putErr);
      }
      return Promise.reject(new Error(`Unexpected ${method} ${path}`));
    });

    const session = createFakeSession({
      me: makeMe({ id: userId, permissions: ['team.manage'] }),
      scopeGeneration: 1,
    });
    const wrapper = session.createWrapper(queryClient);
    // Mount an active list observer so invalidation actually triggers refetch and updates cache value.
    const listHook = renderHook(() => useListTeams(), { wrapper });
    await waitFor(() => {
      expect(listHook.result.current.isSuccess).toBe(true);
    });
    // Reset seeded initial value to observe fresh replacement on KC-12 invalidation
    queryClient.setQueryData(teamsKeys.listTeams(userId), []);

    const hook = renderHook(() => useTeamMutations(), { wrapper });

    const partialRes = await hook.result.current.create({
      input: { station_id: 2, name: 'Nhóm Lỗi Bước 2', lead_user_id: 50, active: true },
      memberIds: [60],
      expectedScope: 1,
      shouldContinue: () => true,
    });

    // Check K7 invalidation count AND cache state independently of partialRes.status check (A10)
    expectExactInvalidationCounts(
      invalidateSpy,
      EXPECTED_INVALIDATION_PREFIXES,
      'KC-12 partial create',
    );
    expectK7Invalidated(
      queryClient,
      k7TeamKeys.slice(1),
      'KC-12: all 5 K7 prefixes must be invalidated after partial create',
    );
    await waitFor(() => {
      const updatedList = queryClient.getQueryData<TeamDto[]>(teamsKeys.listTeams(userId));
      expectSafe(
        Array.isArray(updatedList) && updatedList.length === 1,
        'KC-12: active teams cache must refresh with newly created team',
      );
      const updatedListTeam = updatedList?.[0];
      expectSafe(
        updatedListTeam?.id === created.id &&
          updatedListTeam?.station_id === created.station_id &&
          updatedListTeam?.name === created.name &&
          updatedListTeam?.lead_user_id === created.lead_user_id &&
          updatedListTeam?.active === created.active,
        'KC-12 refreshed cache metadata must match',
      );
      expectSafe(
        Array.isArray(updatedListTeam?.members),
        'KC-12 refreshed cache must include members',
      );
      expectExactIdSet(
        (updatedListTeam?.members ?? []).map((member) => member.id),
        created.members.map((member) => member.id),
        'KC-12 refreshed cache member ids',
        { ordered: true },
      );
      expectSafe(
        updatedListTeam?.members.every(
          (member, index) => member.full_name === created.members[index]?.full_name,
        ) === true,
        'KC-12 refreshed cache member names must match',
      );
    });
    expectK7Untouched(
      queryClient,
      untouchedKeys,
      'KC-12: stations, equipment, and sla caches must remain untouched',
    );
    expectSafe(
      queryClient.getQueryData<{ seeded?: boolean }>(orgKeys.listStations(userId))?.seeded === true,
      'KC-12: untouched stations cache data must remain intact',
    );
    expectSafe(
      partialRes.status === 'succeeded' &&
        partialRes.data.kind === 'created_without_members' &&
        partialRes.data.error === putErr,
      'KC-12: PUT failure after POST must return created_without_members with created team and PUT error',
    );
    const partialResTeam =
      partialRes.status === 'succeeded' && partialRes.data.kind === 'created_without_members'
        ? partialRes.data.team
        : undefined;
    expectSafe(
      partialResTeam?.id === created.id &&
        partialResTeam?.station_id === created.station_id &&
        partialResTeam?.name === created.name &&
        partialResTeam?.lead_user_id === created.lead_user_id &&
        partialResTeam?.active === created.active,
      'KC-12 partial team metadata must match',
    );
    expectSafe(Array.isArray(partialResTeam?.members), 'KC-12 partial team must include members');
    expectExactIdSet(
      (partialResTeam?.members ?? []).map((member) => member.id),
      created.members.map((member) => member.id),
      'KC-12 partial team member ids',
      { ordered: true },
    );
    expectSafe(
      partialResTeam?.members.every(
        (member, index) => member.full_name === created.members[index]?.full_name,
      ) === true,
      'KC-12 partial team member names must match',
    );
    listHook.unmount();
    hook.unmount();

    // Scope change between POST and PUT -> 0 PUT, 0 invalidation, stale
    clearScopedWriteState();
    const qc2 = createTestQueryClient();
    seedK7Cache(qc2, userId);
    const inv2 = vi.spyOn(qc2, 'invalidateQueries');
    const postDeferred = createDeferred<TeamDto>();
    requestSpy.mockReset();
    requestSpy.mockImplementationOnce(() => postDeferred.promise);

    const session2 = createFakeSession({
      me: makeMe({ id: userId, permissions: ['team.manage'] }),
      scopeGeneration: 1,
    });
    const hook2 = renderHook(() => useTeamMutations(), {
      wrapper: session2.createWrapper(qc2),
    });

    const pCreate = hook2.result.current.create({
      input: { station_id: 2, name: 'Đổi phạm vi giữa 2 bước', lead_user_id: 50, active: true },
      memberIds: [60],
      expectedScope: 1,
      shouldContinue: () => true,
    });

    session2.bumpScopeGeneration();
    postDeferred.resolve(created);

    const staleRes = await pCreate;
    expectStaleOutcome(staleRes, 'KC-12: scope change between POST and PUT must return stale');
    expect(requestSpy).toHaveBeenCalledTimes(1);
    expect(inv2).not.toHaveBeenCalled();
    expectK7Untouched(qc2, k7TeamKeys, 'Scope change between POST and PUT must not invalidate');
    hook2.unmount();
  });

  it('07B-8 & 07B-S4: leaving screen while write in flight still invalidates exact 5 K7 prefixes (counted + cache refreshed) and refreshes session when own relation changes; duplicate create clicks send only 1 write', async () => {
    const queryClient = createTestQueryClient();
    const userId = 5;
    seedK7Cache(queryClient, userId);
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    const writeDeferred = createDeferred<TeamDto>();
    const saved = makeTeam({ id: 55, lead_user_id: userId, members: [] });
    const requestSpy = vi.spyOn(http, 'request').mockImplementation((method, path) => {
      if (method === 'GET' && path === '/teams') {
        return Promise.resolve([saved]);
      }
      return writeDeferred.promise;
    });
    const refreshDeferred = createDeferred<MeDto | null>();
    let refreshCalls = 0;

    const session = createFakeSession({
      me: makeMe({ id: userId, permissions: ['team.manage'] }),
      scopeGeneration: 0,
      refreshSession: () => {
        refreshCalls += 1;
        return refreshDeferred.promise;
      },
    });
    const wrapper = session.createWrapper(queryClient);
    const listHook = renderHook(() => useListTeams(), { wrapper });
    await waitFor(() => {
      expect(listHook.result.current.isSuccess).toBe(true);
    });
    queryClient.setQueryData(teamsKeys.listTeams(userId), []);

    const hook = renderHook(() => useTeamMutations(), { wrapper });

    // Trigger write that makes current user the team lead (own relation changes!)
    const p1 = hook.result.current.create({
      input: { station_id: 2, name: 'Nhóm Của Mình', lead_user_id: userId, active: true },
      expectedScope: 0,
      shouldContinue: () => true,
    });

    // Duplicate click while first write is in flight -> busy, 0 extra HTTP
    const dup = await hook.result.current.create({
      input: { station_id: 2, name: 'Nhóm Của Mình', lead_user_id: userId, active: true },
      expectedScope: 0,
      shouldContinue: () => true,
    });
    expectSafe(dup.status === 'busy', 'Duplicate create while in-flight must return busy');
    expect(requestSpy.mock.calls.filter((c) => c[0] === 'POST').length).toBe(1);

    // Leave screen (unmount mutation hook) BEFORE write completes
    hook.unmount();

    writeDeferred.resolve(saved);

    await waitFor(() => {
      expect(refreshCalls).toBe(1);
    });
    // Still not invalidated while refreshSession is pending
    expect(invalidateSpy).toHaveBeenCalledTimes(0);
    expectK7Untouched(
      queryClient,
      [teamsKeys.listTeams(userId)],
      'Must wait for refreshSession before invalidating K7',
    );

    refreshDeferred.resolve(makeMe({ id: userId, permissions: ['team.manage'] }));
    const r1 = await p1;
    expect(r1.status).toBe('succeeded');

    expectExactInvalidationCounts(
      invalidateSpy,
      EXPECTED_INVALIDATION_PREFIXES,
      'Unmount in-flight write',
    );
    expectK7Invalidated(
      queryClient,
      [
        orgKeys.listCandidates(userId, { station_id: 10 }),
        orgKeys.listUsers(userId, { page: 1, page_size: 50 }),
        ['org', 'getUser', userId, 7] as const,
        auditKeys.listAudit(userId, { page: 1, page_size: 50 }),
      ],
      'Must invalidate all 5 K7 prefixes even after unmount',
    );
    await waitFor(() => {
      const updated = queryClient.getQueryData<TeamDto[]>(teamsKeys.listTeams(userId));
      expectSafe(
        Array.isArray(updated) && updated.length === 1,
        'Active teams cache must refresh to saved team after unmount write',
      );
      const updatedTeam = updated?.[0];
      expectSafe(
        updatedTeam?.id === saved.id &&
          updatedTeam?.station_id === saved.station_id &&
          updatedTeam?.name === saved.name &&
          updatedTeam?.lead_user_id === saved.lead_user_id &&
          updatedTeam?.active === saved.active,
        'Cache refreshed after unmount metadata must match',
      );
      expectSafe(
        Array.isArray(updatedTeam?.members),
        'Cache refreshed after unmount must include members',
      );
      expectExactIdSet(
        (updatedTeam?.members ?? []).map((member) => member.id),
        saved.members.map((member) => member.id),
        'Cache refreshed after unmount member ids',
        { ordered: true },
      );
      expectSafe(
        updatedTeam?.members.every(
          (member, index) => member.full_name === saved.members[index]?.full_name,
        ) === true,
        'Cache refreshed after unmount member names must match',
      );
    });
    expectK7Untouched(
      queryClient,
      [
        orgKeys.listStations(userId),
        equipmentKeys.listEquipment(userId, { page: 1, page_size: 50 }),
        slaKeys.listSlaLevels(userId),
      ],
      'Unrelated K7 prefixes must remain untouched after unmount',
    );
    listHook.unmount();
  });

  it('07B-8 & 07B-S4: duplicate update clicks while PUT is pending return busy and send only 1 PUT; unrelated team write calls refreshSession 0 times', async () => {
    const queryClient = createTestQueryClient();
    const userId = 5;
    seedK7Cache(queryClient, userId);
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    const putDeferred = createDeferred<TeamDto>();
    const requestSpy = vi.spyOn(http, 'request').mockImplementation(() => putDeferred.promise);
    const refreshSpy = vi.fn(() => Promise.resolve(makeMe({ id: userId })));

    const session = createFakeSession({
      me: makeMe({ id: userId, permissions: ['team.manage'] }),
      scopeGeneration: 0,
      refreshSession: refreshSpy,
    });
    const hook = renderHook(() => useTeamMutations(), {
      wrapper: session.createWrapper(queryClient),
    });

    const beforeTeam = makeTeam({
      id: 10,
      lead_user_id: 50,
      members: [{ id: 60, full_name: 'K1' }],
    });
    const afterTeam = makeTeam({
      id: 10,
      lead_user_id: 51,
      members: [{ id: 60, full_name: 'K1' }],
    });

    const p1 = hook.result.current.update({
      id: 10,
      beforeTeam,
      input: {
        name: afterTeam.name,
        lead_user_id: 51,
        active: true,
        member_ids: [60],
        base_version: beforeTeam.version,
      },
      expectedScope: 0,
    });

    // Second update while first PUT is in flight -> busy, 0 extra HTTP
    const dup = await hook.result.current.update({
      id: 10,
      beforeTeam,
      input: {
        name: afterTeam.name,
        lead_user_id: 51,
        active: true,
        member_ids: [60],
        base_version: beforeTeam.version,
      },
      expectedScope: 0,
    });
    expectSafe(dup.status === 'busy', 'Duplicate update while PUT pending must return busy');
    expect(requestSpy).toHaveBeenCalledTimes(1);

    putDeferred.resolve(afterTeam);
    const r1 = await p1;
    expect(r1.status).toBe('succeeded');
    expect(refreshSpy).toHaveBeenCalledTimes(0);
    expectExactInvalidationCounts(invalidateSpy, EXPECTED_INVALIDATION_PREFIXES, 'Update K7');
    hook.unmount();
  });

  it('07B-4 (hook): useListCandidates sends 0 GET when disabled for user lacking team.manage', () => {
    const requestSpy = vi.spyOn(http, 'request').mockResolvedValue([]);
    const viewOnlySession = createFakeSession({
      me: makeMe({ id: 8, permissions: ['team.view'] }),
    });
    const qc = createTestQueryClient();
    const canManage = viewOnlySession.getValue().can('team.manage');
    const hook = renderHook(() => useListCandidates({ station_id: 10 }, canManage), {
      wrapper: viewOnlySession.createWrapper(qc),
    });
    expect(canManage).toBe(false);
    expect(hook.result.current.isEnabled).toBe(false);
    expect(hook.result.current.fetchStatus).toBe('idle');
    expect(requestSpy).toHaveBeenCalledTimes(0);
    hook.unmount();
  });

  it('07B-8 & 07B-S4: session_refresh_failed retry only calls refreshSession (0 write re-send), counts exact 5 K7 invalidations, and acknowledgeReload returns to idle', async () => {
    const queryClient = createTestQueryClient();
    const userId = 5;
    seedK7Cache(queryClient, userId);
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    const requestSpy = vi
      .spyOn(http, 'request')
      .mockResolvedValueOnce(makeTeam({ id: 70, lead_user_id: userId, members: [] }));
    let meCalls = 0;
    const session = createFakeSession({
      me: makeMe({ id: userId, permissions: ['team.manage'] }),
      scopeGeneration: 0,
      refreshSession: () => {
        meCalls += 1;
        if (meCalls === 1) {
          return Promise.reject(new Error('me-network-fail'));
        }
        return Promise.resolve(makeMe({ id: userId, permissions: ['team.manage'] }));
      },
    });
    const hook = renderHook(() => useTeamMutations(), {
      wrapper: session.createWrapper(queryClient),
    });

    let writeRes!: Awaited<ReturnType<typeof hook.result.current.create>>;
    await act(async () => {
      writeRes = await hook.result.current.create({
        input: { station_id: 2, name: 'Nhóm Retry', lead_user_id: userId, active: true },
        expectedScope: 0,
        shouldContinue: () => true,
      });
    });

    expect(writeRes.status).toBe('session_refresh_failed');
    expect(hook.result.current.syncState.phase).toBe('session_refresh_failed');
    expect(requestSpy).toHaveBeenCalledTimes(1);
    expect(meCalls).toBe(1);
    expect(invalidateSpy).toHaveBeenCalledTimes(0);
    expectK7Untouched(
      queryClient,
      [teamsKeys.listTeams(userId)],
      'Failed session refresh must not invalidate caches yet',
    );

    let retryRes!: Awaited<ReturnType<typeof hook.result.current.retrySessionRefresh>>;
    await act(async () => {
      retryRes = await hook.result.current.retrySessionRefresh(0);
    });

    expectSafe(retryRes.status === 'succeeded', 'Session retry must succeed');
    expect(requestSpy).toHaveBeenCalledTimes(1);
    expect(meCalls).toBe(2);
    expect(hook.result.current.syncState.phase).toBe('awaiting_reload');
    expectExactInvalidationCounts(
      invalidateSpy,
      EXPECTED_INVALIDATION_PREFIXES,
      'Retry session K7',
    );
    expectK7Invalidated(
      queryClient,
      [
        teamsKeys.listTeams(userId),
        orgKeys.listCandidates(userId, { station_id: 10 }),
        orgKeys.listUsers(userId, { page: 1, page_size: 50 }),
        ['org', 'getUser', userId, 7] as const,
        auditKeys.listAudit(userId, { page: 1, page_size: 50 }),
      ],
      'Successful session retry must invalidate all 5 K7 prefixes',
    );
    expectK7Untouched(
      queryClient,
      [
        orgKeys.listStations(userId),
        equipmentKeys.listEquipment(userId, { page: 1, page_size: 50 }),
        slaKeys.listSlaLevels(userId),
      ],
      'Successful session retry must leave unrelated K7 prefixes untouched',
    );

    act(() => {
      hook.result.current.acknowledgeReload(0);
    });
    expect(hook.result.current.syncState.phase).toBe('idle');
    hook.unmount();
  });

  it('T10-12 (M8 hook): create sends created.version (distinguishable 7) on step-2 PUT and preserves real fetch transport rejection', async () => {
    const queryClient = createTestQueryClient();
    const userId = 5;
    const createdV7 = makeTeam({
      id: 770,
      station_id: 2,
      name: 'Nhóm M8 Hook',
      lead_user_id: 50,
      active: true,
      members: [],
      version: 7,
    });
    const updatedV8 = makeTeam({
      ...createdV7,
      members: [{ id: 60, full_name: 'KTV 60' }],
      version: 8,
    });

    const putBodies: Array<Record<string, unknown>> = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? 'GET';
      if (method === 'POST' && url.endsWith('/teams')) {
        return Promise.resolve(
          new Response(JSON.stringify(createdV7), {
            status: 201,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      if (method === 'PUT' && url.endsWith('/teams/770')) {
        const rawBody = typeof init?.body === 'string' ? init.body : '{}';
        const parsedBody = JSON.parse(rawBody) as Record<string, unknown>;
        putBodies.push(parsedBody);
        if (putBodies.length === 1) {
          return Promise.resolve(
            new Response(JSON.stringify(updatedV8), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }),
          );
        }
        return Promise.reject(new TypeError('Failed to fetch'));
      }
      return Promise.reject(new Error(`Unexpected fetch ${method} ${url}`));
    });

    const session = createFakeSession({
      me: makeMe({ id: userId, permissions: ['team.manage'] }),
      scopeGeneration: 3,
    });
    const hook = renderHook(() => useTeamMutations(), {
      wrapper: session.createWrapper(queryClient),
    });

    // 1. Step-2 PUT sends base_version = created.version (7), not hardcoded 1.
    const okRes = await hook.result.current.create({
      input: { station_id: 2, name: 'Nhóm M8 Hook', lead_user_id: 50, active: true },
      memberIds: [60],
      expectedScope: 3,
      shouldContinue: () => true,
    });
    expectSafe(
      okRes.status === 'succeeded' && okRes.data.kind === 'created',
      'M8 hook: create with members must succeed',
    );
    expect(putBodies).toHaveLength(1);
    expect(putBodies[0]).toStrictEqual({
      name: 'Nhóm M8 Hook',
      lead_user_id: 50,
      active: true,
      member_ids: [60],
      base_version: 7,
    });
    act(() => {
      hook.result.current.acknowledgeReload(3);
    });

    // 2. Step-2 PUT transport rejection via real fetch rejects -> created_without_members with TypeError.
    const netRes = await hook.result.current.create({
      input: { station_id: 2, name: 'Nhóm M8 Hook', lead_user_id: 50, active: true },
      memberIds: [60],
      expectedScope: 3,
      shouldContinue: () => true,
    });
    expectSafe(
      netRes.status === 'succeeded' &&
        netRes.data.kind === 'created_without_members' &&
        netRes.data.team.version === 7 &&
        netRes.data.error instanceof TypeError,
      'M8 hook: real fetch rejection must return created_without_members with TypeError',
    );
    expect(putBodies).toHaveLength(2);
    expect(putBodies[1]?.['base_version']).toBe(7);

    fetchSpy.mockRestore();
    hook.unmount();
  });

  it('M1 (hook): when shouldContinue returns false after POST resolves, returns created_without_members with error=null, sends 0 PUT, and still invalidates K7', async () => {
    const queryClient = createTestQueryClient();
    const userId = 5;
    seedK7Cache(queryClient, userId);
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    const createdTeam = makeTeam({
      id: 775,
      station_id: 2,
      name: 'Nhóm M1 Hook',
      lead_user_id: 50,
      active: true,
      members: [],
      version: 1,
    });

    const postDeferred = createDeferred<TeamDto>();
    const calls: Array<{ method: string; path: string }> = [];
    vi.spyOn(http, 'request').mockImplementation((method, path) => {
      calls.push({ method, path });
      if (method === 'POST' && path === '/teams') {
        return postDeferred.promise;
      }
      return Promise.reject(new Error(`Unexpected request: ${method} ${path}`));
    });

    const session = createFakeSession({
      me: makeMe({ id: userId, permissions: ['team.manage'] }),
      scopeGeneration: 2,
    });
    const hook = renderHook(() => useTeamMutations(), {
      wrapper: session.createWrapper(queryClient),
    });

    let allowContinue = true;
    const pending = hook.result.current.create({
      input: { station_id: 2, name: 'Nhóm M1 Hook', lead_user_id: 50, active: true },
      memberIds: [60],
      expectedScope: 2,
      shouldContinue: () => allowContinue,
    });

    await waitFor(() => {
      expectSafe(
        calls.length === 1 && calls[0]?.method === 'POST' && calls[0]?.path === '/teams',
        'M1 hook: POST /teams must start before shouldContinue flips',
      );
    });

    allowContinue = false;
    postDeferred.resolve(createdTeam);

    const res = await pending;
    expectSafe(
      res.status === 'succeeded' &&
        res.data.kind === 'created_without_members' &&
        res.data.team.id === createdTeam.id &&
        res.data.error === null,
      'M1 hook: shouldContinue=false must return created_without_members with error=null',
    );
    expectSafe(
      calls.length === 1 && calls[0]?.method === 'POST' && calls[0]?.path === '/teams',
      'M1 hook: shouldContinue=false must issue only POST /teams and 0 PUT',
    );
    expectExactInvalidationCounts(
      invalidateSpy,
      EXPECTED_INVALIDATION_PREFIXES,
      'M1 hook: K7 must still be invalidated after POST succeeded',
    );
    hook.unmount();
  });

  it.each([
    {
      label: 'members: [null]',
      corrupt: (t: TeamDto) => ({ ...t, members: [null] }) as unknown as TeamDto,
    },
    {
      label: 'version: 1.5',
      corrupt: (t: TeamDto) => ({ ...t, version: 1.5 }),
    },
    {
      label: 'id: 0',
      corrupt: (t: TeamDto) => ({ ...t, id: 0 }),
    },
    {
      label: 'missing id',
      corrupt: (t: TeamDto) => ({ ...t, id: undefined }) as unknown as TeamDto,
    },
    {
      label: 'id: 1.5',
      corrupt: (t: TeamDto) => ({ ...t, id: 1.5 }),
    },
    {
      label: 'id wrong type string',
      corrupt: (t: TeamDto) => ({ ...t, id: '1' }) as unknown as TeamDto,
    },
  ])(
    'B3 (hook): unusable POST response ($label) does not call PUT members, returns created_without_members with error=null, and invalidates K7',
    async ({ corrupt }) => {
      const queryClient = createTestQueryClient();
      const userId = 5;
      seedK7Cache(queryClient, userId);
      const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
      const unusableCreated = corrupt(
        makeTeam({
          id: 776,
          station_id: 2,
          name: 'Nhóm B3 Hook',
          lead_user_id: 50,
          active: true,
          members: [],
          version: 1,
        }),
      );

      const calls: Array<{ method: string; path: string }> = [];
      vi.spyOn(http, 'request').mockImplementation((method, path) => {
        calls.push({ method, path });
        if (method === 'POST' && path === '/teams') {
          return Promise.resolve(unusableCreated);
        }
        if (method === 'PUT' && path.startsWith('/teams/')) {
          return Promise.resolve(
            makeTeam({
              id: 776,
              station_id: 2,
              name: 'Nhóm B3 Hook',
              lead_user_id: 50,
              active: true,
              members: [{ id: 60, full_name: 'KTV 60' }],
              version: 2,
            }),
          );
        }
        return Promise.reject(new Error(`Unexpected request: ${method} ${path}`));
      });

      const session = createFakeSession({
        me: makeMe({ id: userId, permissions: ['team.manage'] }),
        scopeGeneration: 2,
      });
      const hook = renderHook(() => useTeamMutations(), {
        wrapper: session.createWrapper(queryClient),
      });

      const res = await hook.result.current.create({
        input: { station_id: 2, name: 'Nhóm B3 Hook', lead_user_id: 50, active: true },
        memberIds: [60],
        expectedScope: 2,
        shouldContinue: () => true,
      });

      expectSafe(
        res.status === 'succeeded' &&
          res.data.kind === 'created_without_members' &&
          res.data.team.id === unusableCreated.id &&
          res.data.error === null,
        'B3 hook: unusable POST response must return created_without_members with error=null',
      );
      expectSafe(
        calls.length === 1 && calls[0]?.method === 'POST' && calls[0]?.path === '/teams',
        'B3 hook: unusable POST response must issue only POST /teams and 0 PUT',
      );
      expectExactInvalidationCounts(
        invalidateSpy,
        EXPECTED_INVALIDATION_PREFIXES,
        'B3 hook: K7 must still be invalidated after unusable POST response',
      );
      hook.unmount();
    },
  );
});
