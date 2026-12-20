import { act, renderHook, waitFor } from '@testing-library/react';
import { ApiRequestError } from '@vpm/api-client';
import { useLayoutEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { createDeferred } from '../../test/helpers/deferred';
import { createTestQueryClient } from '../../test/helpers/query';
import { createFakeSession, makeMe } from '../../test/helpers/session';
import { useSessionReady } from '../session/useSessionReady';
import { useScopedQuery } from './scoped-query';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('useScopedQuery (KC-2, KC-3)', () => {
  it('KC-2a: does not fetch when ready=false and enabled is omitted', () => {
    const queryClient = createTestQueryClient();
    const session = createFakeSession({
      me: makeMe({ id: 10, permissions: [] }),
    });
    let queryFnCalls = 0;
    let clientCalls = 0;

    const { result } = renderHook(
      () =>
        useScopedQuery({
          queryKey: ['teams', 'listTeams', 10],
          ready: false,
          queryFn: () => {
            queryFnCalls += 1;
            clientCalls += 1;
            return Promise.resolve(['a']);
          },
        }),
      { wrapper: session.createWrapper(queryClient) },
    );

    expect(result.current.isEnabled).toBe(false);
    expect(result.current.fetchStatus).toBe('idle');
    expect(queryFnCalls).toBe(0);
    expect(clientCalls).toBe(0);
  });

  it('KC-2b: does not fetch when ready=true and enabled=false', () => {
    const queryClient = createTestQueryClient();
    const session = createFakeSession({
      me: makeMe({ id: 10, permissions: ['team.view'] }),
    });
    let queryFnCalls = 0;
    let clientCalls = 0;

    const { result } = renderHook(
      () =>
        useScopedQuery({
          queryKey: ['teams', 'listTeams', 10],
          ready: true,
          enabled: false,
          queryFn: () => {
            queryFnCalls += 1;
            clientCalls += 1;
            return Promise.resolve(['a']);
          },
        }),
      { wrapper: session.createWrapper(queryClient) },
    );

    expect(result.current.isEnabled).toBe(false);
    expect(result.current.fetchStatus).toBe('idle');
    expect(queryFnCalls).toBe(0);
    expect(clientCalls).toBe(0);
  });

  it('KC-2c: blocks client before HTTP on refetch() when ready=false or when scope generation changes while keeping permission', async () => {
    // Sub-case 1: ready=false -> refetch() must not call client
    const queryClient1 = createTestQueryClient();
    const session1 = createFakeSession({
      me: makeMe({ id: 10, permissions: [] }),
    });
    let clientCalls1 = 0;

    const hook1 = renderHook(
      () =>
        useScopedQuery({
          queryKey: ['teams', 'listTeams', 10],
          ready: false,
          queryFn: () => {
            clientCalls1 += 1;
            return Promise.resolve(['should-not-run']);
          },
        }),
      { wrapper: session1.createWrapper(queryClient1) },
    );

    await hook1.result.current.refetch();
    expect(clientCalls1).toBe(0);
    expect(queryClient1.getQueryData(['teams', 'listTeams', 10])).toBeUndefined();

    // Sub-case 2: ready=true (permission kept), scope generation changes before refetch() -> 0 client calls
    const queryClient2 = createTestQueryClient();
    const session2 = createFakeSession({
      me: makeMe({ id: 10, permissions: ['team.view'] }),
      scopeGeneration: 5,
    });
    let clientCalls2 = 0;

    const hook2 = renderHook(
      () =>
        useScopedQuery({
          queryKey: ['teams', 'listTeams', 10],
          ready: true,
          enabled: false,
          queryFn: () => {
            clientCalls2 += 1;
            return Promise.resolve(['stale-scope-data']);
          },
        }),
      { wrapper: session2.createWrapper(queryClient2) },
    );

    session2.bumpScopeGeneration();
    await hook2.result.current.refetch();
    expect(clientCalls2).toBe(0);
    expect(queryClient2.getQueryData(['teams', 'listTeams', 10])).toBeUndefined();
  });

  it('KC-2d: control case with ready=true fetches exactly once and caches data', async () => {
    const queryClient = createTestQueryClient();
    const session = createFakeSession({
      me: makeMe({ id: 10, permissions: ['team.view'] }),
    });
    let clientCalls = 0;
    const expected = [{ id: 1, name: 'Nhóm A' }];

    const { result } = renderHook(
      () =>
        useScopedQuery({
          queryKey: ['teams', 'listTeams', 10],
          ready: true,
          queryFn: () => {
            clientCalls += 1;
            return Promise.resolve(expected);
          },
        }),
      { wrapper: session.createWrapper(queryClient) },
    );

    await waitFor(() => {
      expect(result.current.status).toBe('success');
    });

    expect(clientCalls).toBe(1);
    expect(queryClient.getQueryData(['teams', 'listTeams', 10])).toEqual(expected);
  });

  it('KC-3: discards late GET result when scope generation changes mid-flight while keeping permission and signal un-aborted', async () => {
    const queryClient = createTestQueryClient();
    const session = createFakeSession({
      me: makeMe({ id: 10, permissions: ['team.view'] }),
      scopeGeneration: 1,
    });
    const started = createDeferred<void>();
    const response = createDeferred<{ version: string }>();
    const key = ['teams', 'listTeams', 10] as const;

    const { result } = renderHook(
      () =>
        useScopedQuery({
          queryKey: key,
          ready: true,
          queryFn: (signal) => {
            expectSafe(!signal.aborted, 'signal must not be aborted when GET starts');
            started.resolve();
            return response.promise;
          },
        }),
      { wrapper: session.createWrapper(queryClient) },
    );

    await started.promise;
    // Change scope generation while keeping permission and NOT aborting signal
    session.bumpScopeGeneration();
    response.resolve({ version: 'stale-payload' });

    await waitFor(() => {
      expect(result.current.fetchStatus).toBe('idle');
    });

    expect(queryClient.getQueryData(key)).toBeUndefined();
    expect(result.current.data).toBeUndefined();
    expect(result.current.isError).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it('KC-3 (late error): suppresses late GET error after scope generation changes while signal is un-aborted', async () => {
    const queryClient = createTestQueryClient();
    const session = createFakeSession({
      me: makeMe({ id: 10, permissions: ['team.view'] }),
      scopeGeneration: 2,
    });
    const started = createDeferred<void>();
    const response = createDeferred<{ version: string }>();
    const key = ['teams', 'listTeams', 10] as const;
    const staleError = new ApiRequestError(500, 'INTERNAL_ERROR', 'Old scope error');

    const { result } = renderHook(
      () =>
        useScopedQuery({
          queryKey: key,
          ready: true,
          queryFn: () => {
            started.resolve();
            return response.promise;
          },
        }),
      { wrapper: session.createWrapper(queryClient) },
    );

    await started.promise;
    session.bumpScopeGeneration();
    response.reject(staleError);

    await waitFor(() => {
      expect(result.current.fetchStatus).toBe('idle');
    });

    expect(queryClient.getQueryData(key)).toBeUndefined();
    expect(result.current.isError).toBe(false);
    expect(result.current.error).toBeNull();
    expectSafe(
      queryClient.getQueryState(key)?.error !== staleError,
      'stale API error must not be stored in query state after scope change',
    );
  });

  it('S1(a): same hook blocks refetch and invalidateQueries when isLoggingOut, isRevalidating, or extra flips within same scope generation, then resumes when ready again', async () => {
    const queryClient = createTestQueryClient();
    const session = createFakeSession({
      me: makeMe({ id: 15, permissions: ['team.view'] }),
      scopeGeneration: 3,
    });
    let clientCalls = 0;
    const key = ['teams', 'listTeams', 15] as const;

    const { result, rerender } = renderHook(
      ({ extra, triggerInLayout }: { extra: boolean; triggerInLayout: boolean }) => {
        const { ready, isReadyNow } = useSessionReady({ permission: 'team.view', extra });
        const query = useScopedQuery({
          queryKey: key,
          ready,
          isReadyNow,
          enabled: false,
          queryFn: () => {
            clientCalls += 1;
            return Promise.resolve([{ id: clientCalls }]);
          },
        });
        useLayoutEffect(() => {
          if (triggerInLayout) {
            void query.refetch();
            void queryClient.invalidateQueries({ queryKey: key });
          }
        }, [triggerInLayout, query]);
        return query;
      },
      {
        wrapper: session.createWrapper(queryClient),
        initialProps: { extra: true, triggerInLayout: false },
      },
    );

    // Flip extra -> false and invoke refetch + invalidateQueries inside layout effect before useEffect syncs observer options
    rerender({ extra: false, triggerInLayout: true });
    await act(async () => {
      await Promise.resolve();
    });
    expect(clientCalls).toBe(0);
    expect(queryClient.getQueryData(key)).toBeUndefined();

    // Restore extra -> true
    rerender({ extra: true, triggerInLayout: false });

    // Flip isLoggingOut live WITHOUT bumping scopeGeneration or forcing observer re-sync
    session.setLiveState({ isLoggingOut: true });
    await act(async () => {
      await result.current.refetch();
      await queryClient.invalidateQueries({ queryKey: key });
    });
    expect(clientCalls).toBe(0);
    expect(queryClient.getQueryData(key)).toBeUndefined();

    // Flip isRevalidating live WITHOUT bumping scopeGeneration
    session.setLiveState({ isLoggingOut: false, isRevalidating: true });
    await act(async () => {
      await result.current.refetch();
      await queryClient.invalidateQueries({ queryKey: key });
    });
    expect(clientCalls).toBe(0);
    expect(queryClient.getQueryData(key)).toBeUndefined();

    // Control: session becomes ready again -> GET runs
    session.setLiveState({ isLoggingOut: false, isRevalidating: false });
    await act(async () => {
      await result.current.refetch();
    });
    expect(clientCalls).toBe(1);
    expect(queryClient.getQueryData(key)).toEqual([{ id: 1 }]);
  });
});
