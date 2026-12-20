import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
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
import { useScopedQuery } from './scoped-query';
import { useUpdateSettings, useUpsertCatalog } from './settings';
import * as scopedWrites from './scoped-write';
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
    setScope: (next: number) => {
      scope = next;
    },
    bumpScope: () => {
      scope += 1;
      return scope;
    },
  };
}

function containsMarkerDeep(
  value: unknown,
  markers: readonly string[],
  seen = new WeakSet<object>(),
): boolean {
  if (typeof value === 'string') {
    return markers.some((marker) => value.includes(marker));
  }
  if (value === null || typeof value !== 'object') {
    return false;
  }
  if (seen.has(value)) {
    return false;
  }
  seen.add(value);

  if (value instanceof Error) {
    if (
      containsMarkerDeep(value.name, markers, seen) ||
      containsMarkerDeep(value.message, markers, seen) ||
      containsMarkerDeep(value.stack, markers, seen) ||
      containsMarkerDeep((value as { cause?: unknown }).cause, markers, seen)
    ) {
      return true;
    }
  }

  if (value instanceof Map) {
    for (const [k, v] of value.entries()) {
      if (containsMarkerDeep(k, markers, seen) || containsMarkerDeep(v, markers, seen)) {
        return true;
      }
    }
  } else if (value instanceof Set) {
    for (const item of value.values()) {
      if (containsMarkerDeep(item, markers, seen)) {
        return true;
      }
    }
  }

  for (const key of Reflect.ownKeys(value)) {
    if (typeof key === 'string' && markers.some((marker) => key.includes(marker))) {
      return true;
    }
    const propVal = (value as Record<PropertyKey, unknown>)[key];
    if (containsMarkerDeep(propVal, markers, seen)) {
      return true;
    }
  }

  return false;
}

function hasOnlyAllowedSyncKeys(sync: unknown): boolean {
  if (sync === null || typeof sync !== 'object') {
    return false;
  }
  const keys = Reflect.ownKeys(sync);
  const phase = (sync as { phase?: unknown }).phase;
  if (phase === 'awaiting_reload') {
    return (
      keys.length === 2 &&
      keys.includes('phase') &&
      keys.includes('writeCompletedAt') &&
      typeof (sync as { writeCompletedAt?: unknown }).writeCompletedAt === 'number'
    );
  }
  return keys.length === 1 && keys[0] === 'phase';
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

  it('KC-6: handles error in same scope and error after scope change with 0 refresh/cancel/invalidate and releases lock on both branches', async () => {
    const { deps, queryClient, bumpScope, setScope } = createDirectDeps();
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

    // Verify lock was released after same-scope error by immediately starting another write on same lock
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

    // Verify lock was ALSO released after stale-scope error by restoring old scope and reusing exact same lock
    setScope(0);
    const resAfterStaleErr = await runScopedWrite(deps, {
      ready: true,
      userId: 5,
      expectedScope: 0,
      lockId: 'teams',
      request: () => Promise.resolve('lock-released-after-stale-error'),
      refreshSession: 'never',
      cancelKeys: [],
      invalidateKeys: [],
    });
    expect(resAfterStaleErr.status).toBe('succeeded');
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

  it('KC-8: awaits refreshSession for always and predicate=true before cancel completes and then invalidates, and skips /me when predicate=false', async () => {
    // Part 1: refreshSession = 'always' with strict event ordering (/me -> cancelQueries awaited -> invalidateQueries)
    const meDeferred1 = createDeferred<MeDto | null>();
    const holdCancel1 = createDeferred<void>();
    const events: string[] = [];
    let meCalls = 0;
    const { deps, queryClient } = createDirectDeps({
      refreshSession: async () => {
        meCalls += 1;
        events.push('me:start');
        const me = await meDeferred1.promise;
        events.push('me:done');
        return me;
      },
    });
    const realCancel = queryClient.cancelQueries.bind(queryClient);
    const realInvalidate = queryClient.invalidateQueries.bind(queryClient);
    const cancelSpy = vi.spyOn(queryClient, 'cancelQueries').mockImplementation(async (filters) => {
      events.push(`cancel:start:${JSON.stringify(filters?.queryKey)}`);
      if (events.filter((e) => e.startsWith('cancel:start')).length === 1) {
        await holdCancel1.promise;
      }
      await realCancel(filters);
      events.push(`cancel:done:${JSON.stringify(filters?.queryKey)}`);
    });
    const invalidateSpy = vi
      .spyOn(queryClient, 'invalidateQueries')
      .mockImplementation((filters, options) => {
        events.push(`invalidate:${JSON.stringify(filters?.queryKey)}`);
        return realInvalidate(filters, options);
      });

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
    await waitFor(() => {
      expect(cancelSpy).toHaveBeenCalledTimes(1);
    });
    // While cancelQueries is still pending after /me, 0 invalidateQueries calls may occur
    expect(invalidateSpy).toHaveBeenCalledTimes(0);

    holdCancel1.resolve();
    expect((await pAlways).status).toBe('succeeded');
    expect(events).toEqual([
      'me:start',
      'me:done',
      'cancel:start:["teams"]',
      'cancel:done:["teams"]',
      'invalidate:["teams"]',
    ]);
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

  it('KC-9: persists session_refresh_failed across remount, blocks duplicate retries with busy, retries only /me with exact caller keys and reloads cache data', async () => {
    const queryClient = createTestQueryClient();
    let meCalls = 0;
    let writeCalls = 0;
    let teamsVersion = 1;
    let rolesVersion = 1;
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
    queryClient.setQueryData(untouchedKey, ['c1']);

    // Mount active observers for teams and roles so real invalidation refetches distinct before/after data
    const observers = renderHook(
      () => ({
        teams: useScopedQuery({
          queryKey: teamsKey,
          ready: true,
          queryFn: () => Promise.resolve([`v${teamsVersion}`]),
        }),
        roles: useScopedQuery({
          queryKey: customPrefixKey,
          ready: true,
          queryFn: () => Promise.resolve([`r${rolesVersion}`]),
        }),
      }),
      { wrapper },
    );
    await waitFor(() => {
      expect(observers.result.current.teams.status).toBe('success');
      expect(observers.result.current.roles.status).toBe('success');
    });
    expect(queryClient.getQueryData(teamsKey)).toEqual(['v1']);
    expect(queryClient.getQueryData(customPrefixKey)).toEqual(['r1']);

    const cancelKeysCalled: unknown[] = [];
    const invalidateKeysCalled: unknown[] = [];
    const realCancel = queryClient.cancelQueries.bind(queryClient);
    const realInvalidate = queryClient.invalidateQueries.bind(queryClient);
    vi.spyOn(queryClient, 'cancelQueries').mockImplementation((filters) => {
      cancelKeysCalled.push(filters?.queryKey);
      return realCancel(filters);
    });
    vi.spyOn(queryClient, 'invalidateQueries').mockImplementation((filters, options) => {
      invalidateKeysCalled.push(filters?.queryKey);
      return realInvalidate(filters, options);
    });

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
    expect(cancelKeysCalled).toEqual([]);
    expect(invalidateKeysCalled).toEqual([]);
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
    expect(cancelKeysCalled).toEqual([]);
    expect(invalidateKeysCalled).toEqual([]);
    expectK7Untouched(
      queryClient,
      [teamsKey, customPrefixKey],
      'failed retry must still not invalidate caches',
    );

    // Second retry succeeds -> cancels & invalidates each caller-supplied prefix exactly once and refreshes cache data
    teamsVersion = 2;
    rolesVersion = 2;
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
    expect(cancelKeysCalled).toEqual([['teams']]);
    expect(invalidateKeysCalled).toEqual([['teams'], ['roles']]);
    await waitFor(() => {
      expect(queryClient.getQueryState(teamsKey)?.fetchStatus).toBe('idle');
      expect(queryClient.getQueryState(customPrefixKey)?.fetchStatus).toBe('idle');
      expect(queryClient.getQueryData(teamsKey)).toEqual(['v2']);
      expect(queryClient.getQueryData(customPrefixKey)).toEqual(['r2']);
    });
    expect(queryClient.getQueryData(untouchedKey)).toEqual(['c1']);
    expectK7Untouched(queryClient, [untouchedKey], 'unrelated prefix must remain untouched');
    observers.unmount();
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

  it('KC-12: returns partial-success data as succeeded and runs session refresh, cancel, and invalidate exactly once per prefix', async () => {
    let meCalls = 0;
    const { deps, queryClient } = createDirectDeps({
      refreshSession: () => {
        meCalls += 1;
        return Promise.resolve(makeMe());
      },
    });
    const cancelledKeys: unknown[] = [];
    const invalidatedKeys: unknown[] = [];
    const realCancel = queryClient.cancelQueries.bind(queryClient);
    const realInvalidate = queryClient.invalidateQueries.bind(queryClient);
    vi.spyOn(queryClient, 'cancelQueries').mockImplementation((filters) => {
      cancelledKeys.push(filters?.queryKey);
      return realCancel(filters);
    });
    vi.spyOn(queryClient, 'invalidateQueries').mockImplementation((filters, options) => {
      invalidatedKeys.push(filters?.queryKey);
      return realInvalidate(filters, options);
    });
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
    expect(cancelledKeys).toEqual([['teams']]);
    expect(invalidatedKeys).toEqual([['teams'], ['audit']]);
  });

  it('KC-13: completes cancel and K7 invalidation after child screen unmounts under persistent provider, and remounting loads fresh data via real useScopedQuery', async () => {
    const queryClient = createTestQueryClient();
    const session = createFakeSession({ me: makeMe({ id: 12 }), scopeGeneration: 0 });
    const Wrapper = session.createWrapper(queryClient);

    const teamsKey = ['teams', 'listTeams', 12] as const;
    const auditKey = ['audit', 'listAudit', 12] as const;
    queryClient.setQueryData(auditKey, { total: 1, items: [] });

    let getCount = 0;
    const remountGetDeferred = createDeferred<{ id: number; name: string }[]>();
    const writeDeferred = createDeferred<{ id: number }>();
    let pendingWrite: Promise<ScopedWriteResult<{ id: number }>> | null = null;

    function ChildTeamsScreen() {
      const { deps, scopeGenAtRender } = useScopedWrite();
      const query = useScopedQuery({
        queryKey: teamsKey,
        ready: true,
        queryFn: () => {
          getCount += 1;
          if (getCount === 1) {
            return Promise.resolve([{ id: 1, name: 'Before' }]);
          }
          return remountGetDeferred.promise;
        },
      });

      return (
        <div>
          <span data-testid="team-label">{query.data?.[0]?.name ?? 'loading'}</span>
          <button
            type="button"
            onClick={() => {
              pendingWrite = runScopedWrite(deps, {
                ready: true,
                userId: 12,
                expectedScope: scopeGenAtRender,
                lockId: 'teams',
                request: () => writeDeferred.promise,
                cancelKeys: [['teams']],
                invalidateKeys: [['teams'], ['audit']],
              });
            }}
          >
            save-team
          </button>
        </div>
      );
    }

    function HostShell({ showScreen }: { showScreen: boolean }) {
      return (
        <Wrapper>{showScreen ? <ChildTeamsScreen /> : <div data-testid="other-page" />}</Wrapper>
      );
    }

    const view = render(<HostShell showScreen />);
    await waitFor(() => {
      expect(screen.getByTestId('team-label').textContent).toBe('Before');
    });
    expect(queryClient.getQueryData(teamsKey)).toEqual([{ id: 1, name: 'Before' }]);

    const cancelledKeys: unknown[] = [];
    const invalidatedKeys: unknown[] = [];
    const realCancel = queryClient.cancelQueries.bind(queryClient);
    const realInvalidate = queryClient.invalidateQueries.bind(queryClient);
    vi.spyOn(queryClient, 'cancelQueries').mockImplementation((filters) => {
      cancelledKeys.push(filters?.queryKey);
      return realCancel(filters);
    });
    vi.spyOn(queryClient, 'invalidateQueries').mockImplementation((filters, options) => {
      invalidatedKeys.push(filters?.queryKey);
      return realInvalidate(filters, options);
    });

    // Trigger write from mounted child screen
    act(() => {
      screen.getByRole('button', { name: 'save-team' }).click();
    });
    expect(pendingWrite).not.toBeNull();

    // Unmount ONLY the child screen while parent keeps provider + QueryClient mounted
    view.rerender(<HostShell showScreen={false} />);
    expect(screen.getByTestId('other-page')).toBeTruthy();

    writeDeferred.resolve({ id: 2 });
    const res = await pendingWrite!;
    expect(res.status).toBe('succeeded');

    expect(cancelledKeys).toEqual([['teams']]);
    expect(invalidatedKeys).toEqual([['teams'], ['audit']]);
    expectK7Invalidated(
      queryClient,
      [teamsKey, auditKey],
      'write completing after child screen unmount must cancel and invalidate all K7 prefixes',
    );

    // Remount child screen -> real useScopedQuery fetches fresh data cleanly
    view.rerender(<HostShell showScreen />);
    remountGetDeferred.resolve([{ id: 2, name: 'After' }]);
    await waitFor(() => {
      expect(screen.getByTestId('team-label').textContent).toBe('After');
    });
    expect(queryClient.getQueryData(teamsKey)).toEqual([{ id: 2, name: 'After' }]);
    view.unmount();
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

  it('KC-19: module store and sync state never retain write payload data or error markers on direct success or refresh-failure paths', async () => {
    const queryClient = createTestQueryClient();
    const markerDirect = 'SYNTH-MARKER-DIRECT-4821';
    const markerA = 'SYNTH-MARKER-A-9042';
    const markerErrMsg = 'SYNTH-ERR-MSG-7315';
    const markerErrEnum = 'SYNTH-ERR-ENUM-6190';
    const allMarkers = [markerDirect, markerA, markerErrMsg, markerErrEnum] as const;

    const session = createFakeSession({
      me: makeMe({ id: 19 }),
      scopeGeneration: 0,
    });
    const wrapper = session.createWrapper(queryClient);

    const assertSyncClean = (expectedPhase: string, sync: unknown) => {
      expectSafe(
        sync !== null &&
          typeof sync === 'object' &&
          (sync as { phase?: unknown }).phase === expectedPhase,
        'sync state must reach expected phase before inspection',
      );
      expectSafe(
        hasOnlyAllowedSyncKeys(sync),
        'module sync state must only expose allowed keys (phase, writeCompletedAt)',
      );
      expectSafe(
        !containsMarkerDeep(sync, allMarkers),
        'module sync state must never retain payload or error markers',
      );
    };

    // Path 1: direct runScopedWrite success (refreshSession: 'never') with lockId and marker in T
    const directDeferred = createDeferred<{ secretLike: string }>();
    const directHook = renderHook(
      () => ({
        write: useScopedWrite(),
        sync: useScopedWriteState(19, 0, 'items-direct'),
      }),
      { wrapper },
    );

    let directPromise!: Promise<ScopedWriteResult<{ secretLike: string }>>;
    act(() => {
      directPromise = runScopedWrite(directHook.result.current.write.deps, {
        ready: true,
        userId: 19,
        expectedScope: 0,
        lockId: 'items-direct',
        request: () => directDeferred.promise,
        refreshSession: 'never',
        cancelKeys: [['items']],
        invalidateKeys: [['items']],
      });
    });

    await waitFor(() => {
      expectSafe(
        directHook.result.current.sync.phase === 'writing',
        'direct path must enter writing phase',
      );
    });
    assertSyncClean('writing', directHook.result.current.sync);

    await act(async () => {
      directDeferred.resolve({ secretLike: markerDirect });
      await directPromise;
    });
    await waitFor(() => {
      expectSafe(
        directHook.result.current.sync.phase === 'awaiting_reload',
        'direct path must enter awaiting_reload phase',
      );
    });
    assertSyncClean('awaiting_reload', directHook.result.current.sync);

    act(() => clearScopedWriteState());
    assertSyncClean('idle', directHook.result.current.sync);
    directHook.unmount();

    // Path 2: refreshSession: 'always' -> /me throws Error with non-enumerable message AND enumerable prop -> retry -> clear
    const writeDeferred = createDeferred<{ label: string }>();
    const meDeferred = createDeferred<MeDto | null>();
    session.update({ refreshSession: () => meDeferred.promise });

    const { result } = renderHook(
      () => ({
        write: useScopedWrite(),
        sync: useScopedWriteState(19, 0, 'items'),
      }),
      { wrapper },
    );

    let writePromise!: Promise<ScopedWriteResult<{ label: string }>>;
    act(() => {
      writePromise = runScopedWrite(result.current.write.deps, {
        ready: true,
        userId: 19,
        expectedScope: 0,
        lockId: 'items',
        request: () => writeDeferred.promise,
        refreshSession: 'always',
        cancelKeys: [['items']],
        invalidateKeys: [['items']],
      });
    });

    await waitFor(() => {
      expectSafe(result.current.sync.phase === 'writing', 'refresh path must enter writing phase');
    });
    assertSyncClean('writing', result.current.sync);

    writeDeferred.resolve({ label: markerA });
    await waitFor(() => {
      expectSafe(
        result.current.sync.phase === 'refreshing_session',
        'refresh path must enter refreshing_session phase',
      );
    });
    assertSyncClean('refreshing_session', result.current.sync);

    const errWithMarkers = Object.assign(new Error(markerErrMsg), { detail: markerErrEnum });
    await act(async () => {
      meDeferred.reject(errWithMarkers);
      await writePromise;
    });
    assertSyncClean('session_refresh_failed', result.current.sync);

    // Retry succeeds -> awaiting_reload still has only allowed keys and no markers
    session.update({ refreshSession: () => Promise.resolve(makeMe({ id: 19 })) });
    await act(async () => {
      await retryScopedSessionRefresh(result.current.write.deps, {
        ready: true,
        userId: 19,
        expectedScope: 0,
        lockId: 'items',
        cancelKeys: [['items']],
        invalidateKeys: [['items']],
      });
    });
    assertSyncClean('awaiting_reload', result.current.sync);

    act(() => clearScopedWriteState());
    assertSyncClean('idle', result.current.sync);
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
    const staleRetryPromise = retryScopedSessionRefresh(hookA.result.current.write.deps, {
      ready: true,
      userId: 20,
      expectedScope: 1,
      lockId: 'lockA',
      cancelKeys: [['teams']],
      invalidateKeys: [['teams']],
    });
    expect(meCallsA).toBe(1);
    const staleRetryRes = await staleRetryPromise;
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

    // KC-20(c): awaiting_reload + new timestamp recorded BEFORE first real invalidateQueries;
    // while active GET observer has fetchStatus='fetching', second retry and write B return busy;
    // only after GET resolves to idle and cache updates do we call acknowledgeScopedReload
    const queryClientC = createTestQueryClient();
    const teamsKeyC = ['teams', 'listTeams', 22] as const;
    let nowMs = 1_700_000_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => nowMs);
    let meCallsC = 0;
    let getCallsC = 0;
    const reloadGetDeferred = createDeferred<string[]>();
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
        teams: useScopedQuery({
          queryKey: teamsKeyC,
          ready: true,
          queryFn: () => {
            getCallsC += 1;
            if (getCallsC === 1) {
              return Promise.resolve(['v1']);
            }
            return reloadGetDeferred.promise;
          },
        }),
      }),
      { wrapper: wrapperC },
    );

    await waitFor(() => {
      expect(hookC.result.current.teams.status).toBe('success');
      expect(hookC.result.current.teams.fetchStatus).toBe('idle');
    });
    expect(queryClientC.getQueryData(teamsKeyC)).toEqual(['v1']);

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
    const realInvalidateC = queryClientC.invalidateQueries.bind(queryClientC);
    const invalidateSpyC = vi
      .spyOn(queryClientC, 'invalidateQueries')
      .mockImplementation((filters, options) => {
        if (observedPhaseAtFirstInvalidate === null) {
          const probe = renderHook(() => useScopedWriteState(22, 0, 'lockC'), {
            wrapper: wrapperC,
          });
          const currentSync = probe.result.current;
          observedPhaseAtFirstInvalidate = currentSync.phase;
          observedAtAtFirstInvalidate =
            currentSync.phase === 'awaiting_reload' ? currentSync.writeCompletedAt : null;
          probe.unmount();
        }
        return realInvalidateC(filters, options);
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

    // Wait for real active observer refetch triggered by invalidateQueries to be actively fetching
    await waitFor(() => {
      expect(queryClientC.getQueryState(teamsKeyC)?.fetchStatus).toBe('fetching');
      expect(hookC.result.current.sync).toEqual({
        phase: 'awaiting_reload',
        writeCompletedAt: expectedRetryAt,
      });
    });

    const meBeforeDup = meCallsC;
    const cancelBeforeDup = cancelSpyC.mock.calls.length;
    const invalidateBeforeDup = invalidateSpyC.mock.calls.length;

    // While GET is actively fetching: retry -> busy, 0 extra calls, phase & timestamp preserved
    nowMs += 1_000;
    const retryWhileFetching = await retryScopedSessionRefresh(hookC.result.current.write.deps, {
      ready: true,
      userId: 22,
      expectedScope: 0,
      lockId: 'lockC',
      cancelKeys: [['teams']],
      invalidateKeys: [['teams'], ['audit']],
    });
    expect(retryWhileFetching).toEqual({ status: 'busy' });
    expect(meCallsC).toBe(meBeforeDup);
    expect(cancelSpyC.mock.calls.length).toBe(cancelBeforeDup);
    expect(invalidateSpyC.mock.calls.length).toBe(invalidateBeforeDup);
    expect(hookC.result.current.sync).toEqual({
      phase: 'awaiting_reload',
      writeCompletedAt: expectedRetryAt,
    });

    // While GET is actively fetching: write B -> busy, 0 requests
    let writeBCalls = 0;
    const writeBBlocked = await runScopedWrite(hookC.result.current.write.deps, {
      ready: true,
      userId: 22,
      expectedScope: 0,
      lockId: 'lockC',
      request: () => {
        writeBCalls += 1;
        return Promise.resolve('blockedB');
      },
      cancelKeys: [['teams']],
      invalidateKeys: [['teams']],
    });
    expect(writeBBlocked).toEqual({ status: 'busy' });
    expect(writeBCalls).toBe(0);

    // Release pending GET -> wait for idle & fresh cache before acknowledging reload
    reloadGetDeferred.resolve(['v2']);
    await waitFor(() => {
      expect(queryClientC.getQueryState(teamsKeyC)?.fetchStatus).toBe('idle');
      expect(queryClientC.getQueryData(teamsKeyC)).toEqual(['v2']);
    });

    act(() => acknowledgeScopedReload(22, 0, 'lockC'));
    const writeBAllowed = await runScopedWrite(hookC.result.current.write.deps, {
      ready: true,
      userId: 22,
      expectedScope: 0,
      lockId: 'lockC',
      request: () => {
        writeBCalls += 1;
        return Promise.resolve('okB');
      },
      cancelKeys: [['teams']],
      invalidateKeys: [['teams']],
    });
    expect(writeBAllowed.status).toBe('succeeded');
    expect(writeBCalls).toBe(1);
    hookC.unmount();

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

  it('R1: callbacks first invoked after provider replacement cannot write or retry against B', async () => {
    const me = makeMe({ id: 56 });
    server.use(mswHttp.get('*/api/v1/me', () => HttpResponse.json(me)));
    const wrapper = createRealSessionWrapper();
    function useScreen() {
      const session = useSession();
      const { deps, scopeGenAtRender } = useScopedWrite();
      return {
        deps,
        scopeGenAtRender,
        session,
        update: useUpdateSettings().mutateAsync,
        sync: useScopedWriteState(me.id, scopeGenAtRender, 'teams'),
      };
    }
    const first = renderHook(useScreen, { wrapper, reactStrictMode: true });
    await waitFor(() =>
      expectSafe(
        first.result.current.session.me?.id === me.id && first.result.current.deps.isSessionReady(),
        'A must be ready after StrictMode reconnect',
      ),
    );
    const a = first.result.current;
    const options = {
      ready: true,
      userId: me.id,
      expectedScope: a.scopeGenAtRender,
      lockId: 'teams',
      cancelKeys: [['teams']],
      invalidateKeys: [['teams']],
    };
    const retry = () => retryScopedSessionRefresh(a.deps, options);
    first.unmount();

    const second = renderHook(useScreen, { wrapper, reactStrictMode: true });
    await waitFor(() =>
      expectSafe(
        second.result.current.session.me?.id === me.id &&
          second.result.current.deps.isSessionReady(),
        'B must authenticate',
      ),
    );
    const b = second.result.current;
    expectSafe(
      a.scopeGenAtRender === b.scopeGenAtRender && a.deps.queryClient === b.deps.queryClient,
      'B must reuse generation and client',
    );
    await act(async () => {
      await runScopedWrite(
        { ...b.deps, refreshSession: () => Promise.reject(new Error('probe')) },
        {
          ...options,
          request: () => Promise.resolve('saved'),
          refreshSession: 'always',
        },
      );
    });
    const failed = second.result.current.sync;
    expectSafe(failed.phase === 'session_refresh_failed', 'B must own a failed refresh');
    const request = vi.spyOn(http, 'request').mockResolvedValue([]);
    const refresh = vi.spyOn(a.deps, 'refreshSession').mockResolvedValue(me);
    const cancel = vi.spyOn(sharedQueryClient, 'cancelQueries');
    const invalidate = vi.spyOn(sharedQueryClient, 'invalidateQueries');
    const writeResult = await a.update({
      expectedScope: a.scopeGenAtRender,
      patch: { bam_don_threshold_seconds: 90 },
    });
    const retryResult = await retry();
    expectSafe(
      writeResult.status === 'stale' && retryResult.status === 'stale',
      'both A callbacks must return stale',
    );
    expectSafe(
      request.mock.calls.length === 0 && refresh.mock.calls.length === 0,
      'A must not PUT or request a session',
    );
    expectSafe(
      cancel.mock.calls.length === 0 && invalidate.mock.calls.length === 0,
      'A must not affect the cache',
    );
    const blocked = await runScopedWrite(b.deps, {
      ...options,
      request: () => Promise.resolve('blocked'),
    });
    expectSafe(
      second.result.current.sync === failed && blocked.status === 'busy',
      'B must retain its phase and lock',
    );
    second.unmount();
  });

  it('R2: automatic refresh checks live readiness and scope immediately before /me', async () => {
    const me = makeMe();
    for (const policy of ['always', () => true] as const) {
      for (const change of [
        { isLoggingOut: true },
        { isRevalidating: true },
        { me: makeMe({ must_change_password: true }) },
        null,
      ]) {
        const client = createTestQueryClient();
        const refresh = vi.fn(() => Promise.resolve(me));
        const session = createFakeSession({ me, refreshSession: refresh });
        const { result, unmount } = renderHook(() => useScopedWrite(), {
          wrapper: session.createWrapper(client),
        });
        const cancel = vi.spyOn(client, 'cancelQueries');
        const invalidate = vi.spyOn(client, 'invalidateQueries');
        const response = createDeferred<string>();
        const request = vi.fn(() => response.promise);
        const pending = runScopedWrite(result.current.deps, {
          ready: true,
          userId: me.id,
          expectedScope: 0,
          lockId: 'automatic',
          request,
          refreshSession: policy,
          cancelKeys: [['teams']],
          invalidateKeys: [['teams']],
        });
        expectSafe(request.mock.calls.length === 1, 'write must start before the session changes');
        if (change) session.setLiveState(change);
        response.resolve('saved');
        const outcome = await pending;
        const expectedCalls = change ? 0 : 1;
        const state = renderHook(() => useScopedWriteState(me.id, 0, 'automatic'));
        expectSafe(
          outcome.status === (change ? 'stale' : 'succeeded') && session.getScopeGeneration() === 0,
          'result must reflect readiness alone',
        );
        expectSafe(
          refresh.mock.calls.length === expectedCalls &&
            cancel.mock.calls.length === expectedCalls &&
            invalidate.mock.calls.length === expectedCalls,
          'only a ready session may refresh and reload',
        );
        expectSafe(
          state.result.current.phase === (change ? 'idle' : 'awaiting_reload'),
          'automatic refresh must leave the correct phase',
        );
        state.unmount();
        unmount();
        clearScopedWriteState();
      }
    }
    const refresh = vi.fn(() => Promise.resolve(me));
    const { deps, bumpScope } = createDirectDeps({ refreshSession: refresh });
    const outcome = await runScopedWrite(deps, {
      ready: true,
      userId: me.id,
      expectedScope: 0,
      request: () => Promise.resolve('saved'),
      refreshSession: () => {
        bumpScope();
        return true;
      },
      cancelKeys: [],
      invalidateKeys: [],
    });
    expectSafe(
      outcome.status === 'stale' && refresh.mock.calls.length === 0,
      'scope change inside predicate must block refresh',
    );
  });

  it('R3: both adapters discard settled data and errors before mapping when scope or readiness changes', async () => {
    const original = scopedWrites.runScopedWrite;
    const core = vi.spyOn(scopedWrites, 'runScopedWrite');
    const request = vi.spyOn(http, 'request');
    for (const adapter of ['settings', 'catalog']) {
      for (const failure of [false, true]) {
        for (const change of ['scope', 'readiness']) {
          const session = createFakeSession();
          const { result, unmount } = renderHook(
            () => ({
              settings: useUpdateSettings(),
              catalog: useUpsertCatalog(),
            }),
            { wrapper: session.createWrapper(createTestQueryClient()) },
          );
          if (failure) request.mockRejectedValueOnce(new Error('old write'));
          else request.mockResolvedValueOnce([]);
          let settled: string | undefined;
          core.mockImplementationOnce((deps, options) => {
            const pending = original(deps, options);
            // Register first on the very same promise, before the adapter's await.
            void pending.then((value) => {
              settled = value.status;
              if (change === 'scope') session.bumpScopeGeneration();
              else session.setLiveState({ isLoggingOut: true });
            });
            return pending;
          });
          const pending =
            adapter === 'settings'
              ? result.current.settings.mutateAsync({
                  expectedScope: 0,
                  patch: { bam_don_threshold_seconds: 90 },
                })
              : result.current.catalog.mutateAsync({
                  expectedScope: 0,
                  group: 'OS',
                  input: { items: [] },
                });
          const outcome = await pending.catch(() => null);
          expectSafe(
            settled === (failure ? 'error' : 'succeeded'),
            'real core must have settled before the change',
          );
          expectSafe(
            outcome?.status === 'stale' && !('data' in outcome) && !('error' in outcome),
            'adapter must discard old data and errors',
          );
          unmount();
        }
      }
    }
  });

  it('R6 S1(b): adapters check live permissions independently of the core session check', async () => {
    const session = createFakeSession();
    const { result } = renderHook(
      () => ({
        settings: useUpdateSettings(),
        catalog: useUpsertCatalog(),
        write: useScopedWrite(),
      }),
      { wrapper: session.createWrapper(createTestQueryClient()) },
    );
    const request = vi.spyOn(http, 'request').mockResolvedValue([]);
    session.setLiveState({ me: makeMe({ permissions: [] }) });
    expectSafe(
      result.current.write.deps.isSessionReady(),
      'session alone must still permit writes',
    );
    const settings = await result.current.settings.mutateAsync({
      patch: { bam_don_threshold_seconds: 90 },
      expectedScope: 0,
    });
    const catalog = await result.current.catalog.mutateAsync({
      group: 'OS',
      input: { items: [] },
      expectedScope: 0,
    });
    expectSafe(
      settings.status === 'stale' && catalog.status === 'stale' && request.mock.calls.length === 0,
      'both adapters must reject missing live permissions before HTTP',
    );
  });

  it('R6 S1b: core rejects a ready command when the live session alone is blocked', async () => {
    const { deps } = createDirectDeps({ isSessionReady: () => false });
    const request = vi.fn(() => Promise.resolve('unused'));
    const outcome = await runScopedWrite(deps, {
      ready: true,
      userId: 1,
      expectedScope: 0,
      request,
      cancelKeys: [],
      invalidateKeys: [],
    });
    expectSafe(
      outcome.status === 'stale' && request.mock.calls.length === 0,
      'live check must block the request independently',
    );
  });

  it('R7 F1: write and retry recheck scope after the tail settles success or failure', async () => {
    for (const retry of [false, true]) {
      for (const failure of [false, true]) {
        const { deps, queryClient, bumpScope } = createDirectDeps();
        const options = {
          ready: true,
          userId: 1,
          expectedScope: 0,
          lockId: 'tail',
          cancelKeys: [['teams']],
          invalidateKeys: [['teams'], ['audit']],
        };
        const write = () =>
          runScopedWrite(deps, {
            ...options,
            request: () => Promise.resolve('saved'),
            refreshSession: 'always',
          });
        if (retry) {
          deps.refreshSession = () => Promise.reject(new Error('initial'));
          expectSafe(
            (await write()).status === 'session_refresh_failed',
            'retry must start from failure',
          );
        }
        const started = createDeferred<void>();
        const response = createDeferred<MeDto>();
        deps.refreshSession = () => {
          started.resolve();
          return response.promise;
        };
        let published: string | undefined;
        const changeScope = () => {
          const probe = renderHook(() => useScopedWriteState(1, 0, 'tail'));
          published = probe.result.current.phase;
          probe.unmount();
          bumpScope();
          clearScopedWriteState();
        };
        const invalidations: number[] = [];
        const invalidate = queryClient.invalidateQueries.bind(queryClient);
        vi.spyOn(queryClient, 'invalidateQueries').mockImplementation((filters, opts) => {
          invalidations.push(deps.getScopeGeneration());
          if (filters?.queryKey?.[0] === 'audit') queueMicrotask(changeScope);
          return invalidate(filters, opts);
        });
        const pending = retry ? retryScopedSessionRefresh(deps, options) : write();
        await started.promise;
        if (failure) {
          // Reject queues the tail's catch first. It publishes failure and settles
          // the tail, queuing its caller behind this scope change.
          response.reject(new Error('late'));
          queueMicrotask(changeScope);
        } else {
          response.resolve(makeMe());
        }
        const outcome = await pending;
        expectSafe(
          published === (failure ? 'session_refresh_failed' : 'awaiting_reload'),
          'tail must publish before scope changes',
        );
        expectSafe(
          invalidations.length === (failure ? 0 : 2) && invalidations.every((scope) => scope === 0),
          'only successful old-scope invalidations are allowed',
        );
        expectSafe(
          outcome.status === 'stale' && !('data' in outcome) && !('error' in outcome),
          'caller must suppress the settled tail result',
        );
        const cleared = renderHook(() => useScopedWriteState(1, 0, 'tail'));
        expectSafe(
          cleared.result.current.phase === 'idle',
          'caller must not recreate cleared state',
        );
        cleared.unmount();
      }
    }
  });

  it('KC-10: old scope must be idle in the first continuation of a resolved or rejected /me', async () => {
    for (const failure of [false, true]) {
      const started = createDeferred<void>();
      const response = createDeferred<MeDto>();
      const { deps, bumpScope } = createDirectDeps({
        refreshSession: () => {
          started.resolve();
          return response.promise;
        },
      });
      const pending = runScopedWrite(deps, {
        ready: true,
        userId: 1,
        expectedScope: 0,
        lockId: 'early-stale',
        request: () => Promise.resolve('saved'),
        refreshSession: 'always',
        cancelKeys: [['teams']],
        invalidateKeys: [['teams']],
      });
      await started.promise;
      bumpScope();
      if (failure) response.reject(new Error('old session'));
      else response.resolve(makeMe());
      // Probe after the tail resumes but before it could resume from an extra
      // await cancelKeysSequentially (whose entry guard also blocks the cancel).
      await Promise.resolve();
      const state = renderHook(() => useScopedWriteState(1, 0, 'early-stale'));
      const phase = state.result.current.phase;
      state.unmount();
      const outcome = await pending;
      expectSafe(
        phase === 'idle' && outcome.status === 'stale',
        'stale /me must reset the phase immediately',
      );
    }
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

    // Start logout and immediately invoke stale mutateAsync BEFORE React commits the re-render/useEffect
    const signOutPromise = result.current.session.signOut();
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
