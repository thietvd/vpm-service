import { ApiRequestError } from '@vpm/api-client';
import type { MeDto, TeamDto } from '@vpm/shared';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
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
import {
  hasOwnTeamRelationChanged,
  TEAM_CANCEL_KEYS,
  TEAM_INVALIDATION_KEYS,
  TEAM_LOCK_ID,
  teamsKeys,
  useListTeams,
  useTeamMutations,
} from './teams';

function makeTeam(overrides: Partial<TeamDto> = {}): TeamDto {
  return {
    id: 10,
    station_id: 2,
    name: 'Nhóm KTV A',
    lead_user_id: 50,
    active: true,
    members: [
      { id: 60, full_name: 'KTV 1' },
      { id: 61, full_name: 'KTV 2' },
    ],
    created_at: '2026-12-20T08:00:00+07:00',
    updated_at: '2026-12-20T09:00:00+07:00',
    ...overrides,
  };
}

describe('queries/teams (AD-06)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    clearScopedWriteState();
  });

  it('07B-4: useListTeams requires team.view or team.manage even when enabled is omitted and uses K7 key', async () => {
    const requestSpy = vi.spyOn(http, 'request').mockResolvedValue([makeTeam()]);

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
    expect(viewOnlyQc.getQueryData(teamsKeys.listTeams(8, { station_id: 2 }))).toEqual([
      makeTeam(),
    ]);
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
    expect(manageQc.getQueryData(teamsKeys.listTeams(9))).toEqual([makeTeam()]);
    manageHook.unmount();
  });

  it('07B-W1: wiring — create (empty team) passes exact lockId, permission, expectedScope, cancelKeys, invalidateKeys, refreshSession policy, and sends POST only', async () => {
    const coreSpy = vi.spyOn(scopedWrites, 'runScopedWrite');
    const created = makeTeam({ id: 42, lead_user_id: 50, members: [] });
    const requestSpy = vi.spyOn(http, 'request').mockResolvedValue(created);

    // Without team.manage -> ready=false -> stale, 0 HTTP
    const noPermSession = createFakeSession({
      me: makeMe({ id: 5, permissions: ['team.view'] }),
      scopeGeneration: 3,
    });
    const noPermHook = renderHook(() => useTeamMutations(), {
      wrapper: noPermSession.createWrapper(createTestQueryClient()),
    });
    const staleRes = await noPermHook.result.current.create({
      input: { station_id: 2, name: 'Nhóm Mới', lead_user_id: 50, active: true },
      expectedScope: noPermHook.result.current.scopeGenAtRender,
    });
    expect(staleRes).toEqual({ status: 'stale' });
    expect(requestSpy).toHaveBeenCalledTimes(0);
    expect(coreSpy).toHaveBeenCalledTimes(1);
    const noPermOpts = coreSpy.mock.calls[0]![1];
    expect(noPermOpts.ready).toBe(false);
    expect(noPermOpts.lockId).toBe(TEAM_LOCK_ID);
    expect(noPermOpts.expectedScope).toBe(3);
    noPermHook.unmount();

    // With team.manage -> ready=true, exact keys and refreshSession predicate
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
    expect(opts.lockId).toBe('teams');
    expect(opts.cancelKeys).toEqual(TEAM_CANCEL_KEYS);
    expect(opts.invalidateKeys).toEqual(TEAM_INVALIDATION_KEYS);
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

  it('07B-W2: wiring — create with members runs POST then PUT in one scoped write with exact options', async () => {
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
    });

    expect(res.status).toBe('succeeded');
    if (res.status === 'succeeded') {
      expect(res.data).toEqual({ kind: 'created', team: updatedWithMembers });
    }
    expect(coreSpy).toHaveBeenCalledTimes(1);
    const opts = coreSpy.mock.calls[0]![1];
    expect(opts.lockId).toBe('teams');
    expect(opts.ready).toBe(true);
    expect(opts.expectedScope).toBe(11);
    expect(opts.cancelKeys).toEqual(TEAM_CANCEL_KEYS);
    expect(opts.invalidateKeys).toEqual(TEAM_INVALIDATION_KEYS);

    expect(requestSpy).toHaveBeenCalledTimes(2);
    expect(requestSpy.mock.calls[0]?.[0]).toBe('POST');
    expect(requestSpy.mock.calls[0]?.[1]).toBe('/teams');
    expect(requestSpy.mock.calls[1]?.[0]).toBe('PUT');
    expect(requestSpy.mock.calls[1]?.[1]).toBe('/teams/77');
    expect(requestSpy.mock.calls[1]?.[2]?.body).toEqual({
      name: createdEmpty.name,
      lead_user_id: 50,
      active: false,
      member_ids: [60, 61],
    });
    hook.unmount();
  });

  it('07B-W3: wiring — update passes exact lockId, permission, expectedScope, cancelKeys, invalidateKeys, and refreshSession policy', async () => {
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
    const requestSpy = vi.spyOn(http, 'request').mockResolvedValueOnce(afterTeam);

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
      input: { name: afterTeam.name, lead_user_id: 50, active: true, member_ids: [] },
      expectedScope: hook.result.current.scopeGenAtRender,
    });

    expect(res.status).toBe('succeeded');
    expect(requestSpy).toHaveBeenCalledTimes(1);
    expect(coreSpy).toHaveBeenCalledTimes(1);
    const opts = coreSpy.mock.calls[0]![1];
    expect(opts.ready).toBe(true);
    expect(opts.lockId).toBe('teams');
    expect(opts.expectedScope).toBe(4);
    expect(opts.cancelKeys).toEqual(TEAM_CANCEL_KEYS);
    expect(opts.invalidateKeys).toEqual(TEAM_INVALIDATION_KEYS);
    const predicate = opts.refreshSession as (data: TeamDto) => boolean;
    // Member removed -> changed
    expect(predicate(afterTeam)).toBe(true);
    // Unchanged relation -> false
    expect(predicate(beforeTeam)).toBe(false);
    // Pure helper checks lead & member transitions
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

  it('07B-R3: create, update, and retrySessionRefresh return stale when scope changes post-core, but preserve results when only isSessionReady flips in same scope', async () => {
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
              })
            : await hook.result.current.update({
                id: 10,
                beforeTeam: makeTeam(),
                input: { name: 'T', lead_user_id: 50, active: true, member_ids: [] },
                expectedScope: 2,
              });

        expectSafe(
          coreStatus === (fail ? 'error' : 'succeeded'),
          'Core must have settled before post-core scope bump',
        );
        expect(res).toEqual({ status: 'stale' });
        hook.unmount();
      }
    }

    // 2. Scope changes right after retryScopedSessionRefresh settles -> stale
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
      expect(retried).toEqual({ status: 'stale' });
      hook.unmount();
    }

    // 3. Per khung-crud §3.8: ONLY isSessionReady flipping false in the SAME scope MUST NOT discard partial success or error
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
      });
      expect(res.status).toBe('succeeded');
      if (res.status === 'succeeded') {
        expect(res.data.kind).toBe('created_without_members');
        if (res.data.kind === 'created_without_members') {
          expect(res.data.team.id).toBe(88);
          expect(res.data.error).toBe(putErr);
        }
      }
      hook.unmount();
    }
  });

  it('07B-8 & 07B-S3 & KC-12: PUT failure after POST returns created_without_members, invalidates exact K7 prefixes once, and scope change between POST and PUT aborts PUT', async () => {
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
    const requestSpy = vi
      .spyOn(http, 'request')
      .mockResolvedValueOnce(created)
      .mockRejectedValueOnce(putErr);

    const session = createFakeSession({
      me: makeMe({ id: userId, permissions: ['team.manage'] }),
      scopeGeneration: 1,
    });
    const hook = renderHook(() => useTeamMutations(), {
      wrapper: session.createWrapper(queryClient),
    });

    const partialRes = await hook.result.current.create({
      input: { station_id: 2, name: 'Nhóm Lỗi Bước 2', lead_user_id: 50, active: true },
      memberIds: [60],
      expectedScope: 1,
    });

    expect(partialRes.status).toBe('succeeded');
    if (partialRes.status === 'succeeded') {
      expect(partialRes.data).toEqual({
        kind: 'created_without_members',
        team: created,
        error: putErr,
      });
    }
    expect(invalidateSpy).toHaveBeenCalledTimes(TEAM_INVALIDATION_KEYS.length);
    expectK7Invalidated(
      queryClient,
      k7TeamKeys,
      'KC-12: partial create must invalidate all 5 K7 prefixes exactly once',
    );
    expectK7Untouched(
      queryClient,
      untouchedKeys,
      'KC-12: stations, equipment, and sla caches must remain untouched',
    );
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
    });

    session2.bumpScopeGeneration();
    postDeferred.resolve(created);

    const staleRes = await pCreate;
    expect(staleRes).toEqual({ status: 'stale' });
    expect(requestSpy).toHaveBeenCalledTimes(1);
    expect(inv2).not.toHaveBeenCalled();
    expectK7Untouched(qc2, k7TeamKeys, 'Scope change between POST and PUT must not invalidate');
    hook2.unmount();
  });

  it('07B-8 & 07B-S4: leaving screen while write in flight still invalidates exact K7 prefixes (counted + cache refreshed) and refreshes session when own relation changes; duplicate create clicks send only 1 write', async () => {
    const queryClient = createTestQueryClient();
    const userId = 5;
    seedK7Cache(queryClient, userId);
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    const writeDeferred = createDeferred<TeamDto>();
    const requestSpy = vi.spyOn(http, 'request').mockImplementation(() => writeDeferred.promise);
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
    const hook = renderHook(() => useTeamMutations(), {
      wrapper: session.createWrapper(queryClient),
    });

    // Trigger write that makes current user the team lead (own relation changes!)
    const p1 = hook.result.current.create({
      input: { station_id: 2, name: 'Nhóm Của Mình', lead_user_id: userId, active: true },
      expectedScope: 0,
    });

    // Duplicate click while first write is in flight -> busy, 0 extra HTTP
    const dup = await hook.result.current.create({
      input: { station_id: 2, name: 'Nhóm Của Mình', lead_user_id: userId, active: true },
      expectedScope: 0,
    });
    expect(dup).toEqual({ status: 'busy' });
    expect(requestSpy).toHaveBeenCalledTimes(1);

    // Leave screen (unmount hook) BEFORE write completes
    hook.unmount();

    const saved = makeTeam({ id: 55, lead_user_id: userId, members: [] });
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

    expect(invalidateSpy).toHaveBeenCalledTimes(TEAM_INVALIDATION_KEYS.length);
    const invalidatedPrefixes = invalidateSpy.mock.calls.map((c) => c[0]?.queryKey);
    expect(invalidatedPrefixes).toEqual([...TEAM_INVALIDATION_KEYS]);
    expectK7Invalidated(
      queryClient,
      [
        teamsKeys.listTeams(userId),
        orgKeys.listCandidates(userId, { station_id: 10 }),
        orgKeys.listUsers(userId, { page: 1, page_size: 50 }),
        ['org', 'getUser', userId, 7] as const,
        auditKeys.listAudit(userId, { page: 1, page_size: 50 }),
      ],
      'Must invalidate all 5 K7 prefixes even after unmount',
    );
    expectK7Untouched(
      queryClient,
      [
        orgKeys.listStations(userId),
        equipmentKeys.listEquipment(userId, { page: 1, page_size: 50 }),
        slaKeys.listSlaLevels(userId),
      ],
      'Unrelated K7 prefixes must remain untouched after unmount',
    );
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
      input: { name: afterTeam.name, lead_user_id: 51, active: true, member_ids: [60] },
      expectedScope: 0,
    });

    // Second update while first PUT is in flight -> busy, 0 extra HTTP
    const dup = await hook.result.current.update({
      id: 10,
      beforeTeam,
      input: { name: afterTeam.name, lead_user_id: 51, active: true, member_ids: [60] },
      expectedScope: 0,
    });
    expect(dup).toEqual({ status: 'busy' });
    expect(requestSpy).toHaveBeenCalledTimes(1);

    putDeferred.resolve(afterTeam);
    const r1 = await p1;
    expect(r1.status).toBe('succeeded');
    // Own team relation did NOT change (userId=5 is neither lead nor member before/after) -> 0 refreshSession calls
    expect(refreshSpy).toHaveBeenCalledTimes(0);
    expect(invalidateSpy).toHaveBeenCalledTimes(TEAM_INVALIDATION_KEYS.length);
    expect(invalidateSpy.mock.calls.map((c) => c[0]?.queryKey)).toEqual([
      ...TEAM_INVALIDATION_KEYS,
    ]);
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

  it('07B-8 & 07B-S4: session_refresh_failed retry only calls refreshSession (0 write re-send), counts exact K7 invalidations, and acknowledgeReload returns to idle', async () => {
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

    expect(retryRes).toEqual({ status: 'succeeded' });
    expect(requestSpy).toHaveBeenCalledTimes(1);
    expect(meCalls).toBe(2);
    expect(hook.result.current.syncState.phase).toBe('awaiting_reload');
    expect(invalidateSpy).toHaveBeenCalledTimes(TEAM_INVALIDATION_KEYS.length);
    expect(invalidateSpy.mock.calls.map((c) => c[0]?.queryKey)).toEqual([
      ...TEAM_INVALIDATION_KEYS,
    ]);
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
});
