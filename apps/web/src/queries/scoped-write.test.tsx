import { act, renderHook, waitFor } from '@testing-library/react';
import type { MeDto } from '@vpm/shared';
import { http as mswHttp, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { createDeferred } from '../../test/helpers/deferred';
import { expectK7Invalidated, expectK7Untouched } from '../../test/helpers/k7';
import { createTestQueryClient } from '../../test/helpers/query';
import { createFakeSession, createRealSessionWrapper, makeMe } from '../../test/helpers/session';
import { http } from '../api/http';
import { server } from '../mock/node';
import { useSession } from '../session/useSession';
import { queryClient as sharedQueryClient } from './query-client';
import { useUpdateSettings } from './settings';
import {
  acknowledgeScopedReload,
  clearScopedWriteState,
  retryScopedSessionRefresh,
  runScopedWrite,
  useScopedWrite,
  useScopedWriteState,
  type ScopedWriteDeps,
  type ScopedWriteResult,
} from './scoped-write';

beforeAll(() => {
  server.listen();
});

afterEach(() => {
  clearScopedWriteState();
  server.resetHandlers();
  sharedQueryClient.clear();
  sharedQueryClient.getMutationCache().clear();
  http.setCsrfToken(null);
  vi.restoreAllMocks();
});

afterAll(() => {
  server.close();
});

function createDirectDeps(opts?: {
  scopeGen?: () => number;
  isSessionReady?: () => boolean;
  refreshSession?: () => Promise<MeDto | null>;
}) {
  const queryClient = createTestQueryClient();
  let scope = 0;
  const deps: ScopedWriteDeps = {
    queryClient,
    getScopeGeneration: opts?.scopeGen ?? (() => scope),
    isSessionReady: opts?.isSessionReady ?? (() => true),
    refreshSession: opts?.refreshSession ?? (() => Promise.resolve(makeMe())),
  };
  return {
    deps,
    queryClient,
    bumpScope: () => {
      scope += 1;
      return scope;
    },
  };
}

describe('scoped-write (KC-4 through KC-14, KC-19, KC-20)', () => {
  it('KC-4: returns stale with 0 requests when ready=false or scope mismatches', async () => {
    const { deps, bumpScope } = createDirectDeps();
    let requestCalls = 0;
    let refreshCalls = 0;
    deps.refreshSession = () => {
      refreshCalls += 1;
      return Promise.resolve(makeMe());
    };
    const cancelSpy = vi.spyOn(deps.queryClient, 'cancelQueries');
    const invalidateSpy = vi.spyOn(deps.queryClient, 'invalidateQueries');

    const resNotReady = await runScopedWrite(deps, {
      ready: false,
      userId: 1,
      expectedScope: 0,
      lockId: 'teams',
      request: () => {
        requestCalls += 1;
        return Promise.resolve('ok');
      },
      refreshSession: 'always',
      cancelKeys: [['teams']],
      invalidateKeys: [['teams'], ['audit']],
    });
    expect(resNotReady).toEqual({ status: 'stale' });
    expect(requestCalls).toBe(0);
    expect(refreshCalls).toBe(0);
    expect(cancelSpy).not.toHaveBeenCalled();
    expect(invalidateSpy).not.toHaveBeenCalled();

    bumpScope();
    const resWrongScope = await runScopedWrite(deps, {
      ready: true,
      userId: 1,
      expectedScope: 0,
      lockId: 'teams',
      request: () => {
        requestCalls += 1;
        return Promise.resolve('ok');
      },
      refreshSession: 'always',
      cancelKeys: [['teams']],
      invalidateKeys: [['teams'], ['audit']],
    });
    expect(resWrongScope).toEqual({ status: 'stale' });
    expect(requestCalls).toBe(0);
    expect(refreshCalls).toBe(0);
    expect(cancelSpy).not.toHaveBeenCalled();
    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it('KC-5: shares lock across two hooks, allows different lockId, and blocks until acknowledgeScopedReload', async () => {
    const queryClient = createTestQueryClient();
    const session = createFakeSession({ me: makeMe({ id: 7 }), scopeGeneration: 3 });
    const wrapper = session.createWrapper(queryClient);

    const hookA = renderHook(() => useScopedWrite(), { wrapper });
    const hookB = renderHook(() => useScopedWrite(), { wrapper });
    const stateHook = renderHook(() => useScopedWriteState(7, 3, 'teams'), { wrapper });

    const firstWrite = createDeferred<string>();
    const otherLockWrite = createDeferred<string>();
    let sameLockCalls = 0;
    let otherLockCalls = 0;

    let p1!: Promise<ScopedWriteResult<string>>;
    act(() => {
      p1 = runScopedWrite(hookA.result.current.deps, {
        ready: true,
        userId: 7,
        expectedScope: hookA.result.current.scopeGenAtRender,
        lockId: 'teams',
        request: () => {
          sameLockCalls += 1;
          return firstWrite.promise;
        },
        cancelKeys: [['teams']],
        invalidateKeys: [['teams']],
      });
    });

    // Second call from a DIFFERENT hook with same lockId -> busy, 0 requests
    const resBusyInFlight = await runScopedWrite(hookB.result.current.deps, {
      ready: true,
      userId: 7,
      expectedScope: hookB.result.current.scopeGenAtRender,
      lockId: 'teams',
      request: () => {
        sameLockCalls += 1;
        return Promise.resolve('should-not-send');
      },
      cancelKeys: [['teams']],
      invalidateKeys: [['teams']],
    });
    expect(resBusyInFlight).toEqual({ status: 'busy' });
    expect(sameLockCalls).toBe(1);
    expect(stateHook.result.current.phase).toBe('writing');

    // Different lockId runs concurrently
    const pOther = runScopedWrite(hookB.result.current.deps, {
      ready: true,
      userId: 7,
      expectedScope: hookB.result.current.scopeGenAtRender,
      lockId: 'roles',
      request: () => {
        otherLockCalls += 1;
        return otherLockWrite.promise;
      },
      cancelKeys: [['roles']],
      invalidateKeys: [['roles']],
    });
    expect(otherLockCalls).toBe(1);
    otherLockWrite.resolve('roles-ok');
    expect((await pOther).status).toBe('succeeded');

    // Resolve first write -> awaiting_reload
    let res1!: ScopedWriteResult<string>;
    await act(async () => {
      firstWrite.resolve('teams-ok');
      res1 = await p1;
    });
    expect(res1.status).toBe('succeeded');
    expect(stateHook.result.current.phase).toBe('awaiting_reload');

    // Call again BEFORE acknowledgeScopedReload -> busy, 0 requests
    const resBeforeAck = await runScopedWrite(hookB.result.current.deps, {
      ready: true,
      userId: 7,
      expectedScope: hookB.result.current.scopeGenAtRender,
      lockId: 'teams',
      request: () => {
        sameLockCalls += 1;
        return Promise.resolve('too-early');
      },
      cancelKeys: [['teams']],
      invalidateKeys: [['teams']],
    });
    expect(resBeforeAck).toEqual({ status: 'busy' });
    expect(sameLockCalls).toBe(1);

    // Acknowledge reload -> returns to idle -> next write succeeds
    act(() => acknowledgeScopedReload(7, 3, 'teams'));
    expect(stateHook.result.current.phase).toBe('idle');

    const resAfterAck = await runScopedWrite(hookB.result.current.deps, {
      ready: true,
      userId: 7,
      expectedScope: hookB.result.current.scopeGenAtRender,
      lockId: 'teams',
      request: () => {
        sameLockCalls += 1;
        return Promise.resolve('after-ack');
      },
      cancelKeys: [['teams']],
      invalidateKeys: [['teams']],
    });
    expect(resAfterAck.status).toBe('succeeded');
    expect(sameLockCalls).toBe(2);
  });

  it('KC-6: handles error in same scope and error after scope change with 0 refresh/cancel/invalidate and releases lock', async () => {
    const { deps, queryClient, bumpScope } = createDirectDeps();
    let refreshCalls = 0;
    deps.refreshSession = () => {
      refreshCalls += 1;
      return Promise.resolve(makeMe());
    };
    const cancelSpy = vi.spyOn(queryClient, 'cancelQueries');
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    // Same scope error -> returns exact error object, releases lock
    const exactError = new Error('write-failed-same-scope');
    const resSame = await runScopedWrite(deps, {
      ready: true,
      userId: 5,
      expectedScope: 0,
      lockId: 'teams',
      request: () => Promise.reject(exactError),
      refreshSession: 'always',
      cancelKeys: [['teams']],
      invalidateKeys: [['teams'], ['audit']],
    });
    expect(resSame).toEqual({ status: 'error', error: exactError });
    expect(resSame.status === 'error' && resSame.error === exactError).toBe(true);
    expect(refreshCalls).toBe(0);
    expect(cancelSpy).not.toHaveBeenCalled();
    expect(invalidateSpy).not.toHaveBeenCalled();

    // Verify lock was released by immediately starting another write on same lock
    const deferred = createDeferred<string>();
    const pStaleErr = runScopedWrite(deps, {
      ready: true,
      userId: 5,
      expectedScope: 0,
      lockId: 'teams',
      request: () => deferred.promise,
      refreshSession: 'always',
      cancelKeys: [['teams']],
      invalidateKeys: [['teams'], ['audit']],
    });

    bumpScope();
    deferred.reject(new Error('write-failed-after-scope-change'));
    const resStale = await pStaleErr;
    expect(resStale).toEqual({ status: 'stale' });
    expect(refreshCalls).toBe(0);
    expect(cancelSpy).not.toHaveBeenCalled();
    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it('KC-7a: awaits cancelQueries before invalidating exact K7 prefixes and preserves fresh GET over late old GET', async () => {
    const { deps, queryClient } = createDirectDeps();
    const teamsKey = ['teams', 'listTeams', 1] as const;
    const auditKey = ['audit', 'listAudit', 1] as const;
    const unrelatedKey = ['customers', 'listCustomers', 1] as const;

    queryClient.setQueryData(teamsKey, [{ id: 1, name: 'Old' }]);
    queryClient.setQueryData(auditKey, { total: 1, items: [] });
    queryClient.setQueryData(unrelatedKey, { total: 9, items: [] });

    // Start an in-flight old GET for teams
    const oldGetStarted = createDeferred<void>();
    const oldGetDeferred = createDeferred<{ id: number; name: string }[]>();
    const oldGetPromise = queryClient
      .fetchQuery({
        queryKey: teamsKey,
        queryFn: async ({ signal }) => {
          oldGetStarted.resolve();
          const data = await oldGetDeferred.promise;
          if (signal.aborted) {
            throw new DOMException('Aborted', 'AbortError');
          }
          return data;
        },
      })
      .catch(() => undefined);
    await oldGetStarted.promise;

    const events: string[] = [];
    const holdCancel = createDeferred<void>();
    const realCancel = queryClient.cancelQueries.bind(queryClient);
    const cancelSpy = vi.spyOn(queryClient, 'cancelQueries').mockImplementation(async (filters) => {
      events.push(`cancel:${JSON.stringify(filters?.queryKey)}`);
      await holdCancel.promise;
      await realCancel(filters);
    });
    const realInvalidate = queryClient.invalidateQueries.bind(queryClient);
    const invalidateSpy = vi
      .spyOn(queryClient, 'invalidateQueries')
      .mockImplementation((filters) => {
        events.push(`invalidate:${JSON.stringify(filters?.queryKey)}`);
        return realInvalidate(filters);
      });

    const writePromise = runScopedWrite(deps, {
      ready: true,
      userId: 1,
      expectedScope: 0,
      lockId: 'teams',
      request: () => Promise.resolve({ id: 2, name: 'Saved' }),
      refreshSession: 'never',
      cancelKeys: [['teams']],
      invalidateKeys: [['teams'], ['audit']],
    });

    await waitFor(() => {
      expect(cancelSpy).toHaveBeenCalledTimes(1);
    });
    // While cancelQueries is pending, 0 invalidateQueries calls may occur
    expect(invalidateSpy).toHaveBeenCalledTimes(0);

    holdCancel.resolve();
    const res = await writePromise;
    expect(res.status).toBe('succeeded');

    expect(events).toEqual(['cancel:["teams"]', 'invalidate:["teams"]', 'invalidate:["audit"]']);
    expectK7Invalidated(queryClient, [teamsKey, auditKey], 'teams and audit must be invalidated');
    expectK7Untouched(
      queryClient,
      [unrelatedKey],
      'unrelated customers branch must stay untouched',
    );

    // Fresh GET settles before old GET resolves -> old GET must not overwrite fresh data
    const freshData = [{ id: 2, name: 'Fresh' }];
    await queryClient.fetchQuery({
      queryKey: teamsKey,
      queryFn: () => Promise.resolve(freshData),
    });
    oldGetDeferred.resolve([{ id: 1, name: 'Stale' }]);
    await oldGetPromise;

    expect(queryClient.getQueryData(teamsKey)).toEqual(freshData);
  });

  it('KC-7b: stops cancelling remaining cancelKeys and skips invalidation when scope changes after first cancel', async () => {
    const { deps, queryClient, bumpScope } = createDirectDeps();
    const firstCancelEntered = createDeferred<void>();
    const holdFirstCancel = createDeferred<void>();
    const cancelledKeys: unknown[] = [];

    vi.spyOn(queryClient, 'cancelQueries').mockImplementation(async (filters) => {
      cancelledKeys.push(filters?.queryKey);
      if (cancelledKeys.length === 1) {
        firstCancelEntered.resolve();
        await holdFirstCancel.promise;
      }
    });
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    const writePromise = runScopedWrite(deps, {
      ready: true,
      userId: 1,
      expectedScope: 0,
      lockId: 'teams',
      request: () => Promise.resolve('ok'),
      refreshSession: 'never',
      cancelKeys: [['teams'], ['org', 'listCandidates']],
      invalidateKeys: [['teams'], ['audit']],
    });

    await firstCancelEntered.promise;
    bumpScope();
    holdFirstCancel.resolve();

    const res = await writePromise;
    expect(res).toEqual({ status: 'stale' });
    expect(cancelledKeys).toEqual([['teams']]);
    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it('KC-8: awaits refreshSession for always and predicate=true before cancel/invalidate, and skips /me when predicate=false', async () => {
    // Part 1: refreshSession = 'always'
    const meDeferred1 = createDeferred<MeDto | null>();
    let meCalls = 0;
    const { deps, queryClient } = createDirectDeps({
      refreshSession: () => {
        meCalls += 1;
        return meDeferred1.promise;
      },
    });
    const cancelSpy = vi.spyOn(queryClient, 'cancelQueries');
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    const pAlways = runScopedWrite(deps, {
      ready: true,
      userId: 1,
      expectedScope: 0,
      lockId: 'teams-always',
      request: () => Promise.resolve({ changed: true }),
      refreshSession: 'always',
      cancelKeys: [['teams']],
      invalidateKeys: [['teams']],
    });

    await waitFor(() => {
      expect(meCalls).toBe(1);
    });
    expect(cancelSpy).toHaveBeenCalledTimes(0);
    expect(invalidateSpy).toHaveBeenCalledTimes(0);

    meDeferred1.resolve(makeMe());
    expect((await pAlways).status).toBe('succeeded');
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(invalidateSpy).toHaveBeenCalledTimes(1);

    // Part 2: predicate returning true
    const meDeferred2 = createDeferred<MeDto | null>();
    deps.refreshSession = () => {
      meCalls += 1;
      return meDeferred2.promise;
    };
    const pPredTrue = runScopedWrite(deps, {
      ready: true,
      userId: 1,
      expectedScope: 0,
      lockId: 'teams-pred-true',
      request: () => Promise.resolve({ changed: true }),
      refreshSession: (data) => data.changed,
      cancelKeys: [['teams']],
      invalidateKeys: [['teams']],
    });
    await waitFor(() => {
      expect(meCalls).toBe(2);
    });
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(invalidateSpy).toHaveBeenCalledTimes(1);
    meDeferred2.resolve(makeMe());
    expect((await pPredTrue).status).toBe('succeeded');
    expect(cancelSpy).toHaveBeenCalledTimes(2);
    expect(invalidateSpy).toHaveBeenCalledTimes(2);

    // Part 3: predicate returning false -> 0 calls to /me
    const pPredFalse = await runScopedWrite(deps, {
      ready: true,
      userId: 1,
      expectedScope: 0,
      lockId: 'teams-pred-false',
      request: () => Promise.resolve({ changed: false }),
      refreshSession: (data) => data.changed,
      cancelKeys: [['teams']],
      invalidateKeys: [['teams']],
    });
    expect(pPredFalse.status).toBe('succeeded');
    expect(meCalls).toBe(2);
    expect(cancelSpy).toHaveBeenCalledTimes(3);
    expect(invalidateSpy).toHaveBeenCalledTimes(3);
  });

  it('KC-9: persists session_refresh_failed across remount, blocks duplicate retries with busy, retries only /me with caller keys', async () => {
    const queryClient = createTestQueryClient();
    let meCalls = 0;
    let writeCalls = 0;
    let nextMeImpl: () => Promise<MeDto | null> = () => Promise.reject(new Error('me-fail-1'));
    const session = createFakeSession({
      me: makeMe({ id: 9 }),
      scopeGeneration: 1,
      refreshSession: () => {
        meCalls += 1;
        return nextMeImpl();
      },
    });
    const wrapper = session.createWrapper(queryClient);

    const teamsKey = ['teams', 'listTeams', 9] as const;
    const customPrefixKey = ['roles', 'listRoles', 9] as const;
    const untouchedKey = ['customers', 'listCustomers', 9] as const;
    queryClient.setQueryData(teamsKey, ['v1']);
    queryClient.setQueryData(customPrefixKey, ['r1']);
    queryClient.setQueryData(untouchedKey, ['c1']);

    const hook1 = renderHook(
      () => ({
        write: useScopedWrite(),
        sync: useScopedWriteState(9, 1, 'teams'),
      }),
      { wrapper },
    );

    const writeRes = await runScopedWrite(hook1.result.current.write.deps, {
      ready: true,
      userId: 9,
      expectedScope: 1,
      lockId: 'teams',
      request: () => {
        writeCalls += 1;
        return Promise.resolve({ id: 99 });
      },
      refreshSession: 'always',
      cancelKeys: [['teams']],
      invalidateKeys: [['teams'], ['roles']],
    });
    expect(writeRes.status).toBe('session_refresh_failed');
    expect(writeCalls).toBe(1);
    expect(meCalls).toBe(1);
    expectK7Untouched(
      queryClient,
      [teamsKey, customPrefixKey],
      'failed session refresh must not invalidate caches yet',
    );

    // Unmount and remount -> state persists as session_refresh_failed
    hook1.unmount();
    const hook2 = renderHook(
      () => ({
        write: useScopedWrite(),
        sync: useScopedWriteState(9, 1, 'teams'),
      }),
      { wrapper },
    );
    expect(hook2.result.current.sync.phase).toBe('session_refresh_failed');

    // First retry holds /me -> synchronously enters refreshing_session; duplicate retry gets busy
    const retry1Deferred = createDeferred<MeDto | null>();
    nextMeImpl = () => retry1Deferred.promise;

    let retry1Promise!: ReturnType<typeof retryScopedSessionRefresh>;
    act(() => {
      retry1Promise = retryScopedSessionRefresh(hook2.result.current.write.deps, {
        ready: true,
        userId: 9,
        expectedScope: 1,
        lockId: 'teams',
        cancelKeys: [['teams']],
        invalidateKeys: [['teams'], ['roles']],
      });
    });

    // Synchronously in refreshing_session while /me is pending
    expect(hook2.result.current.sync.phase).toBe('refreshing_session');

    const duplicateRetry = await retryScopedSessionRefresh(hook2.result.current.write.deps, {
      ready: true,
      userId: 9,
      expectedScope: 1,
      lockId: 'teams',
      cancelKeys: [['teams']],
      invalidateKeys: [['teams'], ['roles']],
    });
    expect(duplicateRetry).toEqual({ status: 'busy' });
    expect(meCalls).toBe(2);
    expect(writeCalls).toBe(1);

    // Reject first retry -> back to session_refresh_failed
    const retryErr = new Error('me-fail-2');
    let retry1Res!: Awaited<ReturnType<typeof retryScopedSessionRefresh>>;
    await act(async () => {
      retry1Deferred.reject(retryErr);
      retry1Res = await retry1Promise;
    });
    expect(retry1Res).toEqual({ status: 'session_refresh_failed', error: retryErr });
    expect(hook2.result.current.sync.phase).toBe('session_refresh_failed');
    expectK7Untouched(
      queryClient,
      [teamsKey, customPrefixKey],
      'failed retry must still not invalidate caches',
    );

    // Second retry succeeds -> invalidates caller-supplied prefixes, 0 re-writes
    nextMeImpl = () => Promise.resolve(makeMe({ id: 9 }));
    let retry2Res!: Awaited<ReturnType<typeof retryScopedSessionRefresh>>;
    await act(async () => {
      retry2Res = await retryScopedSessionRefresh(hook2.result.current.write.deps, {
        ready: true,
        userId: 9,
        expectedScope: 1,
        lockId: 'teams',
        cancelKeys: [['teams']],
        invalidateKeys: [['teams'], ['roles']],
      });
    });
    expect(retry2Res).toEqual({ status: 'succeeded' });
    expect(writeCalls).toBe(1);
    expect(meCalls).toBe(3);
    expect(hook2.result.current.sync.phase).toBe('awaiting_reload');
    expectK7Invalidated(
      queryClient,
      [teamsKey, customPrefixKey],
      'successful retry must invalidate exact caller-supplied prefixes',
    );
    expectK7Untouched(queryClient, [untouchedKey], 'unrelated prefix must remain untouched');
  });

  it('KC-10: returns stale with 0 cancel/invalidate when /me returns null, requires password change, scope changes during /me, or /me throws after scope change', async () => {
    const cases: Array<{
      name: string;
      run: (bumpScope: () => number) => Promise<MeDto | null>;
    }> = [
      {
        name: 'null',
        run: () => Promise.resolve(null),
      },
      {
        name: 'must_change_password',
        run: () => Promise.resolve(makeMe({ must_change_password: true })),
      },
      {
        name: 'valid_me_but_scope_changed',
        run: (bumpScope) => {
          bumpScope();
          return Promise.resolve(makeMe());
        },
      },
      {
        name: 'throw_after_scope_change',
        run: (bumpScope) => {
          bumpScope();
          return Promise.reject(new Error('late-me-error'));
        },
      },
    ];

    for (const c of cases) {
      clearScopedWriteState();
      const { deps, queryClient, bumpScope } = createDirectDeps();
      deps.refreshSession = () => c.run(bumpScope);
      const cancelSpy = vi.spyOn(queryClient, 'cancelQueries');
      const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

      const res = await runScopedWrite(deps, {
        ready: true,
        userId: 1,
        expectedScope: 0,
        lockId: `kc10-${c.name}`,
        request: () => Promise.resolve('saved'),
        refreshSession: 'always',
        cancelKeys: [['teams']],
        invalidateKeys: [['teams'], ['audit']],
      });

      expect(res).toEqual({ status: 'stale' });
      expect(cancelSpy).not.toHaveBeenCalled();
      expect(invalidateSpy).not.toHaveBeenCalled();
    }
  });

  it('KC-11: ctx.assertScope aborts multi-step write before step 2 when scope changes between steps', async () => {
    const { deps, queryClient, bumpScope } = createDirectDeps();
    const step1Deferred = createDeferred<{ id: number }>();
    let step2Calls = 0;
    const cancelSpy = vi.spyOn(queryClient, 'cancelQueries');
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    const writePromise = runScopedWrite(deps, {
      ready: true,
      userId: 1,
      expectedScope: 0,
      lockId: 'teams',
      request: async (ctx) => {
        const created = await step1Deferred.promise;
        ctx.assertScope();
        step2Calls += 1;
        return created;
      },
      refreshSession: 'always',
      cancelKeys: [['teams']],
      invalidateKeys: [['teams']],
    });

    bumpScope();
    step1Deferred.resolve({ id: 50 });

    const res = await writePromise;
    expect(res).toEqual({ status: 'stale' });
    expect(step2Calls).toBe(0);
    expect(cancelSpy).not.toHaveBeenCalled();
    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it('KC-12: returns partial-success data as succeeded and runs session refresh, cancel, and invalidate exactly once', async () => {
    let meCalls = 0;
    const { deps, queryClient } = createDirectDeps({
      refreshSession: () => {
        meCalls += 1;
        return Promise.resolve(makeMe());
      },
    });
    const cancelSpy = vi.spyOn(queryClient, 'cancelQueries');
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    const step2Error = new Error('put-members-failed');

    const res = await runScopedWrite(deps, {
      ready: true,
      userId: 1,
      expectedScope: 0,
      lockId: 'teams',
      request: async (ctx) => {
        const created = await Promise.resolve({ id: 88, name: 'Team 88' });
        ctx.assertScope();
        try {
          await Promise.reject(step2Error);
          return { kind: 'full' as const, team: created };
        } catch (err) {
          ctx.assertScope();
          return { kind: 'created_without_members' as const, team: created, error: err };
        }
      },
      refreshSession: 'always',
      cancelKeys: [['teams']],
      invalidateKeys: [['teams'], ['audit']],
    });

    expect(res.status).toBe('succeeded');
    if (res.status === 'succeeded') {
      expect(res.data).toEqual({
        kind: 'created_without_members',
        team: { id: 88, name: 'Team 88' },
        error: step2Error,
      });
    }
    expect(meCalls).toBe(1);
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(invalidateSpy).toHaveBeenCalledTimes(2);
  });

  it('KC-13: completes cancel and K7 invalidation even after screen unmounts while write is pending', async () => {
    const queryClient = createTestQueryClient();
    const session = createFakeSession({ me: makeMe({ id: 12 }), scopeGeneration: 0 });
    const wrapper = session.createWrapper(queryClient);

    const teamsKey = ['teams', 'listTeams', 12] as const;
    const auditKey = ['audit', 'listAudit', 12] as const;
    queryClient.setQueryData(teamsKey, [{ id: 1, name: 'Before' }]);
    queryClient.setQueryData(auditKey, { total: 1, items: [] });

    const screenHook = renderHook(() => useScopedWrite(), { wrapper });
    const writeDeferred = createDeferred<{ id: number }>();

    const writePromise = runScopedWrite(screenHook.result.current.deps, {
      ready: true,
      userId: 12,
      expectedScope: screenHook.result.current.scopeGenAtRender,
      lockId: 'teams',
      request: () => writeDeferred.promise,
      cancelKeys: [['teams']],
      invalidateKeys: [['teams'], ['audit']],
    });

    // Unmount screen while write is in flight (provider and queryClient remain alive)
    screenHook.unmount();

    writeDeferred.resolve({ id: 2 });
    const res = await writePromise;
    expect(res.status).toBe('succeeded');

    expectK7Invalidated(
      queryClient,
      [teamsKey, auditKey],
      'write completing after unmount must still invalidate all K7 prefixes',
    );

    // Re-entering screen fetches fresh data cleanly
    const fresh = [{ id: 2, name: 'After' }];
    await queryClient.fetchQuery({
      queryKey: teamsKey,
      queryFn: () => Promise.resolve(fresh),
    });
    expect(queryClient.getQueryData(teamsKey)).toEqual(fresh);
  });

  it('KC-14: real SessionProvider clearScope clears locks before old request settles and allows fresh provider with same userId to write without resurrection', async () => {
    const initialMe = makeMe({ id: 55, stations: { all: true, ids: [] } });
    const narrowedMe = makeMe({ id: 55, stations: { all: false, ids: [1] } });

    server.use(mswHttp.get('*/api/v1/me', () => HttpResponse.json(initialMe)));

    const realWrapper = createRealSessionWrapper();
    const first = renderHook(
      () => ({
        session: useSession(),
        write: useScopedWrite(),
        sync: useScopedWriteState(55, 0, 'teams'),
      }),
      { wrapper: realWrapper },
    );

    await waitFor(() => {
      expectSafe(
        first.result.current.session.status === 'authenticated' &&
          first.result.current.session.me?.id === 55,
        'first real SessionProvider must authenticate user 55',
      );
    });

    const firstScopeGen = first.result.current.write.scopeGenAtRender;
    const oldWriteDeferred = createDeferred<string>();
    const oldWritePromise = runScopedWrite(first.result.current.write.deps, {
      ready: true,
      userId: 55,
      expectedScope: firstScopeGen,
      lockId: 'teams',
      request: () => oldWriteDeferred.promise,
      cancelKeys: [['teams']],
      invalidateKeys: [['teams']],
    });

    await waitFor(() => {
      expect(first.result.current.sync.phase).toBe('writing');
    });

    // Trigger real clearScope on same userId (changing station scope)
    act(() => {
      first.result.current.session.replaceSession(narrowedMe);
    });

    // Lock & sync state must be cleared BEFORE old write settles
    await waitFor(() => {
      expect(first.result.current.sync.phase).toBe('idle');
      expect(first.result.current.session.scopeSeq).toBe(1);
    });

    first.unmount();

    // Fresh SessionProvider boots at generation 0 with the SAME userId=55
    const second = renderHook(
      () => ({
        session: useSession(),
        write: useScopedWrite(),
        sync: useScopedWriteState(55, 0, 'teams'),
      }),
      { wrapper: realWrapper },
    );

    await waitFor(() => {
      expectSafe(
        second.result.current.session.status === 'authenticated' &&
          second.result.current.session.me?.id === 55,
        'second real SessionProvider must authenticate user 55 at generation 0',
      );
    });

    expect(second.result.current.sync.phase).toBe('idle');

    // New write on same userId + generation 0 + lockId succeeds immediately
    const newWriteDeferred = createDeferred<string>();
    let newWritePromise!: Promise<ScopedWriteResult<string>>;
    act(() => {
      newWritePromise = runScopedWrite(second.result.current.write.deps, {
        ready: true,
        userId: 55,
        expectedScope: second.result.current.write.scopeGenAtRender,
        lockId: 'teams',
        request: () => newWriteDeferred.promise,
        cancelKeys: [['teams']],
        invalidateKeys: [['teams']],
      });
    });

    expect(second.result.current.sync.phase).toBe('writing');

    // Old write finally settles late -> returns stale and does NOT corrupt or clear new write's lock/state
    let oldResult!: ScopedWriteResult<string>;
    await act(async () => {
      oldWriteDeferred.resolve('stale-from-first-provider');
      oldResult = await oldWritePromise;
    });
    expect(oldResult).toEqual({ status: 'stale' });
    expect(second.result.current.sync.phase).toBe('writing');

    // New write still blocks concurrent calls on same lock until it finishes
    const blockedByNew = await runScopedWrite(second.result.current.write.deps, {
      ready: true,
      userId: 55,
      expectedScope: second.result.current.write.scopeGenAtRender,
      lockId: 'teams',
      request: () => Promise.resolve('blocked'),
      cancelKeys: [['teams']],
      invalidateKeys: [['teams']],
    });
    expect(blockedByNew).toEqual({ status: 'busy' });

    let newResult!: ScopedWriteResult<string>;
    await act(async () => {
      newWriteDeferred.resolve('fresh-ok');
      newResult = await newWritePromise;
    });
    expect(newResult.status).toBe('succeeded');
    expect(second.result.current.sync.phase).toBe('awaiting_reload');
  });

  it('KC-19: module store and sync state never retain write payload data or error markers', async () => {
    const queryClient = createTestQueryClient();
    const markerA = 'SYNTH-MARKER-A-9042';
    const markerB = 'SYNTH-MARKER-B-7315';

    const writeDeferred = createDeferred<{ label: string }>();
    const meDeferred = createDeferred<MeDto | null>();
    const session = createFakeSession({
      me: makeMe({ id: 19 }),
      scopeGeneration: 0,
      refreshSession: () => meDeferred.promise,
    });
    const wrapper = session.createWrapper(queryClient);

    const { result } = renderHook(
      () => ({
        write: useScopedWrite(),
        sync: useScopedWriteState(19, 0, 'items'),
      }),
      { wrapper },
    );

    const assertNoMarker = (stage: string) => {
      const serialized = JSON.stringify(result.current.sync);
      const clean = !serialized.includes(markerA) && !serialized.includes(markerB);
      expectSafe(clean, 'module sync state must never retain payload or error markers');
      // Keep stage referenced without leaking markers
      expectSafe(stage.length > 0, 'stage label must be non-empty');
    };

    const writePromise = runScopedWrite(result.current.write.deps, {
      ready: true,
      userId: 19,
      expectedScope: 0,
      lockId: 'items',
      request: () => writeDeferred.promise,
      refreshSession: 'always',
      cancelKeys: [['items']],
      invalidateKeys: [['items']],
    });

    assertNoMarker('writing');

    writeDeferred.resolve({ label: markerA });
    await waitFor(() => {
      expect(result.current.sync.phase).toBe('refreshing_session');
    });
    assertNoMarker('refreshing_session');

    meDeferred.reject(new Error(markerB));
    await writePromise;
    expect(result.current.sync.phase).toBe('session_refresh_failed');
    assertNoMarker('session_refresh_failed');

    // Retry succeeds -> awaiting_reload still has no marker
    session.update({ refreshSession: () => Promise.resolve(makeMe({ id: 19 })) });
    await retryScopedSessionRefresh(result.current.write.deps, {
      ready: true,
      userId: 19,
      expectedScope: 0,
      lockId: 'items',
      cancelKeys: [['items']],
      invalidateKeys: [['items']],
    });
    expect(result.current.sync.phase).toBe('awaiting_reload');
    assertNoMarker('awaiting_reload');

    act(() => clearScopedWriteState());
    expect(result.current.sync.phase).toBe('idle');
    assertNoMarker('cleared');
  });

  it('KC-20: enforces state transition table for stale retry, write during retry, awaiting_reload ordering/dedup, and idle retry', async () => {
    // KC-20(a): lock A in session_refresh_failed, ready=true, fake getter bumps scope WITHOUT clearing A -> stale, 0 /me calls, phase unchanged
    const queryClientA = createTestQueryClient();
    let meCallsA = 0;
    const sessionA = createFakeSession({
      me: makeMe({ id: 20 }),
      scopeGeneration: 1,
      refreshSession: () => {
        meCallsA += 1;
        return Promise.reject(new Error('me-initial-fail'));
      },
    });
    const wrapperA = sessionA.createWrapper(queryClientA);
    const hookA = renderHook(
      () => ({
        write: useScopedWrite(),
        sync: useScopedWriteState(20, 1, 'lockA'),
      }),
      { wrapper: wrapperA },
    );

    let failRes!: ScopedWriteResult<string>;
    await act(async () => {
      failRes = await runScopedWrite(hookA.result.current.write.deps, {
        ready: true,
        userId: 20,
        expectedScope: 1,
        lockId: 'lockA',
        request: () => Promise.resolve('ok'),
        refreshSession: 'always',
        cancelKeys: [['teams']],
        invalidateKeys: [['teams']],
      });
    });
    expect(failRes.status).toBe('session_refresh_failed');
    expect(hookA.result.current.sync.phase).toBe('session_refresh_failed');
    expect(meCallsA).toBe(1);

    // Bump scope WITHOUT calling clearScopedWriteState()
    sessionA.bumpScopeGeneration();
    const staleRetryRes = await retryScopedSessionRefresh(hookA.result.current.write.deps, {
      ready: true,
      userId: 20,
      expectedScope: 1,
      lockId: 'lockA',
      cancelKeys: [['teams']],
      invalidateKeys: [['teams']],
    });
    expect(staleRetryRes).toEqual({ status: 'stale' });
    expect(meCallsA).toBe(1);
    expect(hookA.result.current.sync.phase).toBe('session_refresh_failed');

    act(() => clearScopedWriteState());

    // KC-20(b): while retry waits on /me, runScopedWrite on same lock returns busy; retry finishes and invalidates once
    const queryClientB = createTestQueryClient();
    const retryMeDeferred = createDeferred<MeDto | null>();
    let meCallsB = 0;
    let writeCallsB = 0;
    const sessionB = createFakeSession({
      me: makeMe({ id: 21 }),
      scopeGeneration: 0,
      refreshSession: () => {
        meCallsB += 1;
        if (meCallsB === 1) {
          return Promise.reject(new Error('fail-first'));
        }
        return retryMeDeferred.promise;
      },
    });
    const wrapperB = sessionB.createWrapper(queryClientB);
    const hookB = renderHook(
      () => ({
        write: useScopedWrite(),
        sync: useScopedWriteState(21, 0, 'lockB'),
      }),
      { wrapper: wrapperB },
    );
    const invalidateSpyB = vi.spyOn(queryClientB, 'invalidateQueries');

    await act(async () => {
      await runScopedWrite(hookB.result.current.write.deps, {
        ready: true,
        userId: 21,
        expectedScope: 0,
        lockId: 'lockB',
        request: () => {
          writeCallsB += 1;
          return Promise.resolve('ok');
        },
        refreshSession: 'always',
        cancelKeys: [['teams']],
        invalidateKeys: [['teams']],
      });
    });

    let retryBPromise!: ReturnType<typeof retryScopedSessionRefresh>;
    act(() => {
      retryBPromise = retryScopedSessionRefresh(hookB.result.current.write.deps, {
        ready: true,
        userId: 21,
        expectedScope: 0,
        lockId: 'lockB',
        cancelKeys: [['teams']],
        invalidateKeys: [['teams']],
      });
    });
    expect(hookB.result.current.sync.phase).toBe('refreshing_session');

    const writeDuringRetry = await runScopedWrite(hookB.result.current.write.deps, {
      ready: true,
      userId: 21,
      expectedScope: 0,
      lockId: 'lockB',
      request: () => {
        writeCallsB += 1;
        return Promise.resolve('blocked');
      },
      cancelKeys: [['teams']],
      invalidateKeys: [['teams']],
    });
    expect(writeDuringRetry).toEqual({ status: 'busy' });
    expect(writeCallsB).toBe(1);

    let retryBRes!: Awaited<ReturnType<typeof retryScopedSessionRefresh>>;
    await act(async () => {
      retryMeDeferred.resolve(makeMe({ id: 21 }));
      retryBRes = await retryBPromise;
    });
    expect(retryBRes).toEqual({ status: 'succeeded' });
    expect(invalidateSpyB).toHaveBeenCalledTimes(1);

    act(() => clearScopedWriteState());

    // KC-20(c): awaiting_reload + new timestamp recorded BEFORE first invalidateQueries;
    // second retry returns busy (0 /me, 0 cancel, 0 invalidate, phase & timestamp preserved);
    // write B returns busy until acknowledgeScopedReload
    const queryClientC = createTestQueryClient();
    let nowMs = 1_700_000_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => nowMs);
    let meCallsC = 0;
    const sessionC = createFakeSession({
      me: makeMe({ id: 22 }),
      scopeGeneration: 0,
      refreshSession: () => {
        meCallsC += 1;
        if (meCallsC === 1) {
          return Promise.reject(new Error('fail-once'));
        }
        return Promise.resolve(makeMe({ id: 22 }));
      },
    });
    const wrapperC = sessionC.createWrapper(queryClientC);
    const hookC = renderHook(
      () => ({
        write: useScopedWrite(),
        sync: useScopedWriteState(22, 0, 'lockC'),
      }),
      { wrapper: wrapperC },
    );

    let writeARes!: ScopedWriteResult<string>;
    await act(async () => {
      writeARes = await runScopedWrite(hookC.result.current.write.deps, {
        ready: true,
        userId: 22,
        expectedScope: 0,
        lockId: 'lockC',
        request: () => Promise.resolve('savedA'),
        refreshSession: 'always',
        cancelKeys: [['teams']],
        invalidateKeys: [['teams'], ['audit']],
      });
    });
    expect(writeARes.status).toBe('session_refresh_failed');

    // Advance clock before retry so new writeCompletedAt is strictly newer
    nowMs += 5_000;
    const expectedRetryAt = nowMs;

    let observedPhaseAtFirstInvalidate: string | null = null;
    let observedAtAtFirstInvalidate: number | null = null;
    const cancelSpyC = vi.spyOn(queryClientC, 'cancelQueries');
    const invalidateSpyC = vi.spyOn(queryClientC, 'invalidateQueries').mockImplementation(() => {
      if (observedPhaseAtFirstInvalidate === null) {
        const probe = renderHook(() => useScopedWriteState(22, 0, 'lockC'), { wrapper: wrapperC });
        const currentSync = probe.result.current;
        observedPhaseAtFirstInvalidate = currentSync.phase;
        observedAtAtFirstInvalidate =
          currentSync.phase === 'awaiting_reload' ? currentSync.writeCompletedAt : null;
        probe.unmount();
      }
      return Promise.resolve();
    });

    const retryCRes = await retryScopedSessionRefresh(hookC.result.current.write.deps, {
      ready: true,
      userId: 22,
      expectedScope: 0,
      lockId: 'lockC',
      cancelKeys: [['teams']],
      invalidateKeys: [['teams'], ['audit']],
    });
    expect(retryCRes).toEqual({ status: 'succeeded' });
    expect(observedPhaseAtFirstInvalidate).toBe('awaiting_reload');
    expect(observedAtAtFirstInvalidate).toBe(expectedRetryAt);
    await waitFor(() => {
      expect(hookC.result.current.sync).toEqual({
        phase: 'awaiting_reload',
        writeCompletedAt: expectedRetryAt,
      });
    });

    const meBeforeDup = meCallsC;
    const cancelBeforeDup = cancelSpyC.mock.calls.length;
    const invalidateBeforeDup = invalidateSpyC.mock.calls.length;

    // Retry while awaiting_reload -> busy, 0 extra calls, phase & timestamp preserved
    nowMs += 1_000;
    const retryWhileAwaiting = await retryScopedSessionRefresh(hookC.result.current.write.deps, {
      ready: true,
      userId: 22,
      expectedScope: 0,
      lockId: 'lockC',
      cancelKeys: [['teams']],
      invalidateKeys: [['teams'], ['audit']],
    });
    expect(retryWhileAwaiting).toEqual({ status: 'busy' });
    expect(meCallsC).toBe(meBeforeDup);
    expect(cancelSpyC.mock.calls.length).toBe(cancelBeforeDup);
    expect(invalidateSpyC.mock.calls.length).toBe(invalidateBeforeDup);
    expect(hookC.result.current.sync).toEqual({
      phase: 'awaiting_reload',
      writeCompletedAt: expectedRetryAt,
    });

    // Write B while awaiting_reload -> busy until acknowledgeScopedReload
    const writeBBlocked = await runScopedWrite(hookC.result.current.write.deps, {
      ready: true,
      userId: 22,
      expectedScope: 0,
      lockId: 'lockC',
      request: () => Promise.resolve('blockedB'),
      cancelKeys: [['teams']],
      invalidateKeys: [['teams']],
    });
    expect(writeBBlocked).toEqual({ status: 'busy' });

    act(() => acknowledgeScopedReload(22, 0, 'lockC'));
    const writeBAllowed = await runScopedWrite(hookC.result.current.write.deps, {
      ready: true,
      userId: 22,
      expectedScope: 0,
      lockId: 'lockC',
      request: () => Promise.resolve('okB'),
      cancelKeys: [['teams']],
      invalidateKeys: [['teams']],
    });
    expect(writeBAllowed.status).toBe('succeeded');

    clearScopedWriteState();

    // KC-20(d): retryScopedSessionRefresh from idle -> stale, 0 calls
    const { deps: depsD, queryClient: qcD } = createDirectDeps();
    let meCallsD = 0;
    depsD.refreshSession = () => {
      meCallsD += 1;
      return Promise.resolve(makeMe());
    };
    const cancelSpyD = vi.spyOn(qcD, 'cancelQueries');
    const invalidateSpyD = vi.spyOn(qcD, 'invalidateQueries');

    const idleRetry = await retryScopedSessionRefresh(depsD, {
      ready: true,
      userId: 23,
      expectedScope: 0,
      lockId: 'lockD',
      cancelKeys: [['teams']],
      invalidateKeys: [['teams']],
    });
    expect(idleRetry).toEqual({ status: 'stale' });
    expect(meCallsD).toBe(0);
    expect(cancelSpyD).not.toHaveBeenCalled();
    expect(invalidateSpyD).not.toHaveBeenCalled();
  });

  it('S1(b): stale useUpdateSettings callback returns stale with 0 PUT when isLoggingOut=true in same scope generation', async () => {
    const adminMe = makeMe({ id: 70, permissions: ['settings.manage'] });
    const logoutDeferred = createDeferred<void>();
    let putCalls = 0;

    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(adminMe)),
      mswHttp.post('*/api/v1/auth/logout', async () => {
        await logoutDeferred.promise;
        return HttpResponse.json(
          { code: 'INTERNAL_ERROR', message: 'logout failed' },
          { status: 500 },
        );
      }),
      mswHttp.put('*/api/v1/settings', () => {
        putCalls += 1;
        return HttpResponse.json({
          items: [],
          updated_at: '2026-01-01T00:00:00.000Z',
        });
      }),
    );

    const realWrapper = createRealSessionWrapper();
    const { result } = renderHook(
      () => ({
        session: useSession(),
        update: useUpdateSettings(),
      }),
      { wrapper: realWrapper },
    );

    await waitFor(() => {
      expectSafe(
        result.current.session.status === 'authenticated' && result.current.session.me?.id === 70,
        'real SessionProvider must authenticate admin user 70',
      );
    });

    const staleMutateAsync = result.current.update.mutateAsync;
    const scopeGen = result.current.session.getScopeGeneration();

    // Start logout (sets isLoggingOut=true synchronously without bumping scopeGeneration)
    let signOutPromise!: Promise<void>;
    act(() => {
      signOutPromise = result.current.session.signOut();
    });
    expect(result.current.session.getScopeGeneration()).toBe(scopeGen);

    const staleWriteRes = await staleMutateAsync({
      patch: { bam_don_threshold_seconds: 90 },
      expectedScope: scopeGen,
    });
    expect(staleWriteRes).toEqual({ status: 'stale' });
    expect(putCalls).toBe(0);

    // Control: logout fails -> session is ready again in same scope -> PUT runs
    await act(async () => {
      logoutDeferred.resolve();
      await signOutPromise;
    });
    expect(result.current.session.isLoggingOut).toBe(false);
    expect(result.current.session.getScopeGeneration()).toBe(scopeGen);

    const okRes = await result.current.update.mutateAsync({
      patch: { bam_don_threshold_seconds: 90 },
      expectedScope: scopeGen,
    });
    expect(okRes.status).toBe('succeeded');
    expect(putCalls).toBe(1);
  });

  it('S1b(c)-(d): blocks multi-step write step 2 and retry /me when isLoggingOut or isRevalidating flips true in same scope generation', async () => {
    // S1b(c): two-step write -> isLoggingOut=true between steps, same scope -> step 2 runs 0 times, stale
    const qc1 = createTestQueryClient();
    const session1 = createFakeSession({
      me: makeMe({ id: 71 }),
      scopeGeneration: 2,
    });
    const hook1 = renderHook(() => useScopedWrite(), { wrapper: session1.createWrapper(qc1) });
    const step1 = createDeferred<{ id: number }>();
    let step2Calls = 0;
    const cancelSpy1 = vi.spyOn(qc1, 'cancelQueries');
    const invalidateSpy1 = vi.spyOn(qc1, 'invalidateQueries');

    const writePromise = runScopedWrite(hook1.result.current.deps, {
      ready: true,
      userId: 71,
      expectedScope: 2,
      lockId: 'teams',
      request: async (ctx) => {
        const created = await step1.promise;
        ctx.assertScope();
        step2Calls += 1;
        return created;
      },
      refreshSession: 'always',
      cancelKeys: [['teams']],
      invalidateKeys: [['teams']],
    });

    session1.setLiveState({ isLoggingOut: true });
    step1.resolve({ id: 10 });
    const resMulti = await writePromise;
    expect(resMulti).toEqual({ status: 'stale' });
    expect(step2Calls).toBe(0);
    expect(cancelSpy1).not.toHaveBeenCalled();
    expect(invalidateSpy1).not.toHaveBeenCalled();

    clearScopedWriteState();

    // S1b(d): retry /me when isRevalidating=true in same scope -> 0 /me calls, stale, phase unchanged
    const qc2 = createTestQueryClient();
    let meCalls = 0;
    const session2 = createFakeSession({
      me: makeMe({ id: 72 }),
      scopeGeneration: 4,
      refreshSession: () => {
        meCalls += 1;
        return Promise.reject(new Error('me-fail'));
      },
    });
    const hook2 = renderHook(
      () => ({
        write: useScopedWrite(),
        sync: useScopedWriteState(72, 4, 'teams'),
      }),
      { wrapper: session2.createWrapper(qc2) },
    );

    await act(async () => {
      await runScopedWrite(hook2.result.current.write.deps, {
        ready: true,
        userId: 72,
        expectedScope: 4,
        lockId: 'teams',
        request: () => Promise.resolve('saved'),
        refreshSession: 'always',
        cancelKeys: [['teams']],
        invalidateKeys: [['teams']],
      });
    });
    expect(hook2.result.current.sync.phase).toBe('session_refresh_failed');
    expect(meCalls).toBe(1);

    session2.setLiveState({ isRevalidating: true });
    const retryRes = await retryScopedSessionRefresh(hook2.result.current.write.deps, {
      ready: true,
      userId: 72,
      expectedScope: 4,
      lockId: 'teams',
      cancelKeys: [['teams']],
      invalidateKeys: [['teams']],
    });
    expect(retryRes).toEqual({ status: 'stale' });
    expect(meCalls).toBe(1);
    expect(hook2.result.current.sync.phase).toBe('session_refresh_failed');
  });

  it('S2: unmounting real SessionProvider without replaceSession clears lock/phase and invalidates pending old write', async () => {
    const userMe = makeMe({ id: 56 });
    server.use(mswHttp.get('*/api/v1/me', () => HttpResponse.json(userMe)));

    const realWrapper = createRealSessionWrapper();
    const first = renderHook(
      () => ({
        session: useSession(),
        write: useScopedWrite(),
        sync: useScopedWriteState(56, 0, 'teams'),
      }),
      { wrapper: realWrapper },
    );

    await waitFor(() => {
      expectSafe(
        first.result.current.session.status === 'authenticated' &&
          first.result.current.session.me?.id === 56,
        'first real SessionProvider must authenticate user 56',
      );
    });

    const oldWriteDeferred = createDeferred<string>();
    const oldWritePromise = runScopedWrite(first.result.current.write.deps, {
      ready: true,
      userId: 56,
      expectedScope: first.result.current.write.scopeGenAtRender,
      lockId: 'teams',
      request: () => oldWriteDeferred.promise,
      cancelKeys: [['teams']],
      invalidateKeys: [['teams']],
    });

    await waitFor(() => {
      expect(first.result.current.sync.phase).toBe('writing');
    });

    // Unmount first provider WITHOUT calling replaceSession
    first.unmount();

    // Remount fresh SessionProvider with same userId=56 and same sharedQueryClient
    const second = renderHook(
      () => ({
        session: useSession(),
        write: useScopedWrite(),
        sync: useScopedWriteState(56, 0, 'teams'),
      }),
      { wrapper: realWrapper },
    );

    await waitFor(() => {
      expectSafe(
        second.result.current.session.status === 'authenticated' &&
          second.result.current.session.me?.id === 56,
        'second real SessionProvider must authenticate user 56 at generation 0',
      );
    });

    expect(second.result.current.sync.phase).toBe('idle');

    const newWriteDeferred = createDeferred<string>();
    let newWritePromise!: Promise<ScopedWriteResult<string>>;
    act(() => {
      newWritePromise = runScopedWrite(second.result.current.write.deps, {
        ready: true,
        userId: 56,
        expectedScope: second.result.current.write.scopeGenAtRender,
        lockId: 'teams',
        request: () => newWriteDeferred.promise,
        cancelKeys: [['teams']],
        invalidateKeys: [['teams']],
      });
    });
    expect(second.result.current.sync.phase).toBe('writing');

    const cancelSpy = vi.spyOn(sharedQueryClient, 'cancelQueries');
    const invalidateSpy = vi.spyOn(sharedQueryClient, 'invalidateQueries');

    // Old write from unmounted provider settles late -> stale, 0 cache invalidation, does not touch new phase
    let oldRes!: ScopedWriteResult<string>;
    await act(async () => {
      oldWriteDeferred.resolve('stale-from-unmounted-provider');
      oldRes = await oldWritePromise;
    });
    expect(oldRes).toEqual({ status: 'stale' });
    expect(cancelSpy).not.toHaveBeenCalled();
    expect(invalidateSpy).not.toHaveBeenCalled();
    expect(second.result.current.sync.phase).toBe('writing');

    let newRes!: ScopedWriteResult<string>;
    await act(async () => {
      newWriteDeferred.resolve('fresh-from-second-provider');
      newRes = await newWritePromise;
    });
    expect(newRes.status).toBe('succeeded');
    expect(second.result.current.sync.phase).toBe('awaiting_reload');
  });

  it('F1: re-checks scope generation immediately after cancel helper and /me tail across never, always, retry, and empty cancelKeys', async () => {
    // 1. refreshSession: 'never' — scope changes after cancelKeysSequentially's last check, before runScopedWrite resumes
    {
      clearScopedWriteState();
      const { deps, queryClient, bumpScope } = createDirectDeps();
      const holdCancel = createDeferred<void>();
      const cancelEntered = createDeferred<void>();
      const realCancel = queryClient.cancelQueries.bind(queryClient);
      const cancelSpy = vi
        .spyOn(queryClient, 'cancelQueries')
        .mockImplementation(async (filters) => {
          cancelEntered.resolve();
          await holdCancel.promise;
          await realCancel(filters);
        });
      const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
      const stateHook = renderHook(() => useScopedWriteState(1, 0, 'f1-never'));

      const pWrite = runScopedWrite(deps, {
        ready: true,
        userId: 1,
        expectedScope: 0,
        lockId: 'f1-never',
        request: () => Promise.resolve('ok'),
        refreshSession: 'never',
        cancelKeys: [['teams']],
        invalidateKeys: [['teams'], ['audit']],
      });

      await cancelEntered.promise;
      // Enqueue scope bump right after cancelQueries's await continuation inside cancelKeysSequentially
      const cancelPromise = cancelSpy.mock.results[0]?.value as Promise<void>;
      void cancelPromise.then(() => {
        bumpScope();
        clearScopedWriteState();
      });
      holdCancel.resolve();

      const res = await pWrite;
      expect(res).toEqual({ status: 'stale' });
      expect(invalidateSpy).not.toHaveBeenCalled();
      expect(stateHook.result.current.phase).toBe('idle');
      stateHook.unmount();
    }

    // 2. refreshSession: 'always' — scope changes after cancelKeysSequentially's last check, before runSessionRefreshTail resumes
    {
      clearScopedWriteState();
      const { deps, queryClient, bumpScope } = createDirectDeps();
      const holdCancel = createDeferred<void>();
      const cancelEntered = createDeferred<void>();
      const realCancel = queryClient.cancelQueries.bind(queryClient);
      const cancelSpy = vi
        .spyOn(queryClient, 'cancelQueries')
        .mockImplementation(async (filters) => {
          cancelEntered.resolve();
          await holdCancel.promise;
          await realCancel(filters);
        });
      const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
      const stateHook = renderHook(() => useScopedWriteState(1, 0, 'f1-always'));

      const pWrite = runScopedWrite(deps, {
        ready: true,
        userId: 1,
        expectedScope: 0,
        lockId: 'f1-always',
        request: () => Promise.resolve('ok'),
        refreshSession: 'always',
        cancelKeys: [['teams']],
        invalidateKeys: [['teams'], ['audit']],
      });

      await cancelEntered.promise;
      const cancelPromise = cancelSpy.mock.results[0]?.value as Promise<void>;
      void cancelPromise.then(() => {
        bumpScope();
        clearScopedWriteState();
      });
      holdCancel.resolve();

      const res = await pWrite;
      expect(res).toEqual({ status: 'stale' });
      expect(invalidateSpy).not.toHaveBeenCalled();
      expect(stateHook.result.current.phase).toBe('idle');
      stateHook.unmount();
    }

    // 3. retryScopedSessionRefresh — scope changes after cancelKeysSequentially's last check, before runSessionRefreshTail resumes
    {
      clearScopedWriteState();
      let meCalls = 0;
      const { deps, queryClient, bumpScope } = createDirectDeps({
        refreshSession: () => {
          meCalls += 1;
          if (meCalls === 1) {
            return Promise.reject(new Error('initial-me-fail'));
          }
          return Promise.resolve(makeMe());
        },
      });
      const stateHook = renderHook(() => useScopedWriteState(1, 0, 'f1-retry'));

      const initialRes = await runScopedWrite(deps, {
        ready: true,
        userId: 1,
        expectedScope: 0,
        lockId: 'f1-retry',
        request: () => Promise.resolve('ok'),
        refreshSession: 'always',
        cancelKeys: [['teams']],
        invalidateKeys: [['teams'], ['audit']],
      });
      expect(initialRes.status).toBe('session_refresh_failed');

      const holdCancel = createDeferred<void>();
      const cancelEntered = createDeferred<void>();
      const realCancel = queryClient.cancelQueries.bind(queryClient);
      const cancelSpy = vi
        .spyOn(queryClient, 'cancelQueries')
        .mockImplementation(async (filters) => {
          cancelEntered.resolve();
          await holdCancel.promise;
          await realCancel(filters);
        });
      const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

      const pRetry = retryScopedSessionRefresh(deps, {
        ready: true,
        userId: 1,
        expectedScope: 0,
        lockId: 'f1-retry',
        cancelKeys: [['teams']],
        invalidateKeys: [['teams'], ['audit']],
      });

      await cancelEntered.promise;
      const cancelPromise = cancelSpy.mock.results[0]?.value as Promise<void>;
      void cancelPromise.then(() => {
        bumpScope();
        clearScopedWriteState();
      });
      holdCancel.resolve();

      const retryRes = await pRetry;
      expect(retryRes).toEqual({ status: 'stale' });
      expect(invalidateSpy).not.toHaveBeenCalled();
      expect(stateHook.result.current.phase).toBe('idle');
      stateHook.unmount();
    }

    // 4. cancelKeys: [] + scope mismatch right after /me (between helper return and caller continuation)
    {
      clearScopedWriteState();
      const meDeferred = createDeferred<MeDto | null>();
      const { deps, queryClient, bumpScope } = createDirectDeps({
        refreshSession: () => meDeferred.promise,
      });
      const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
      const stateHook = renderHook(() => useScopedWriteState(1, 0, 'f1-empty-cancel'));

      const pWrite = runScopedWrite(deps, {
        ready: true,
        userId: 1,
        expectedScope: 0,
        lockId: 'f1-empty-cancel',
        request: () => Promise.resolve('ok'),
        refreshSession: 'always',
        cancelKeys: [],
        invalidateKeys: [['teams'], ['audit']],
      });

      await waitFor(() => {
        expect(stateHook.result.current.phase).toBe('refreshing_session');
      });

      void meDeferred.promise.then(() => {
        bumpScope();
        clearScopedWriteState();
      });
      meDeferred.resolve(makeMe());

      const res = await pWrite;
      expect(res).toEqual({ status: 'stale' });
      expect(invalidateSpy).not.toHaveBeenCalled();
      expect(stateHook.result.current.phase).toBe('idle');
      stateHook.unmount();
    }
  });
});
