import { onlineManager, QueryObserver, type QueryClient } from '@tanstack/react-query';
import { act, render, renderHook, waitFor } from '@testing-library/react';
import { ApiRequestError } from '@vpm/api-client';
import { startTransition, Suspense, use, useLayoutEffect, useState } from 'react';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { settle } from '../../test/helpers/customers';
import { createDeferred } from '../../test/helpers/deferred';
import { createTestQueryClient } from '../../test/helpers/query';
import { createFakeSession, makeMe } from '../../test/helpers/session';
import { useSessionReady } from '../session/useSessionReady';
import { evictQuery } from './evict-query';
import {
  allowReads,
  commitWatcher,
  denyReads,
  readDenial,
  subscribeRefusals,
  watchDenial,
} from './read-denials';
import { useScopedQuery, type ForbiddenHandler } from './scoped-query';
import { runScopedWrite, useScopedWrite } from './scoped-write';

function trackFetchStarts(queryClient: QueryClient): () => number {
  let fetchStarts = 0;
  queryClient.getQueryCache().subscribe((event) => {
    if (event.type === 'updated' && event.action.type === 'fetch') {
      fetchStarts += 1;
    }
  });
  return () => fetchStarts;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('useScopedQuery (KC-2, KC-3)', () => {
  it('KC-2a: does not fetch when ready=false and enabled is omitted', () => {
    const queryClient = createTestQueryClient();
    const getFetchStarts = trackFetchStarts(queryClient);
    const session = createFakeSession({
      me: makeMe({ id: 10, permissions: [] }),
    });
    let clientCalls = 0;

    const { result } = renderHook(
      () =>
        useScopedQuery({
          queryKey: ['teams', 'listTeams', 10],
          ready: false,
          queryFn: () => {
            clientCalls += 1;
            return Promise.resolve(['a']);
          },
        }),
      { wrapper: session.createWrapper(queryClient) },
    );

    expect(result.current.isEnabled).toBe(false);
    expect(result.current.fetchStatus).toBe('idle');
    expect(getFetchStarts()).toBe(0);
    expect(clientCalls).toBe(0);
  });

  it('KC-2b: does not fetch when ready=true and enabled=false', () => {
    const queryClient = createTestQueryClient();
    const getFetchStarts = trackFetchStarts(queryClient);
    const session = createFakeSession({
      me: makeMe({ id: 10, permissions: ['team.view'] }),
    });
    let clientCalls = 0;

    const { result } = renderHook(
      () =>
        useScopedQuery({
          queryKey: ['teams', 'listTeams', 10],
          ready: true,
          enabled: false,
          queryFn: () => {
            clientCalls += 1;
            return Promise.resolve(['a']);
          },
        }),
      { wrapper: session.createWrapper(queryClient) },
    );

    expect(result.current.isEnabled).toBe(false);
    expect(result.current.fetchStatus).toBe('idle');
    expect(getFetchStarts()).toBe(0);
    expect(clientCalls).toBe(0);
  });

  it('KC-2c: enters fetch path on refetch() but blocks client before HTTP when ready=false or when scope generation changes while keeping permission', async () => {
    // Sub-case 1: ready=false -> refetch() enters fetch path but must not call client
    const queryClient1 = createTestQueryClient();
    const getFetchStarts1 = trackFetchStarts(queryClient1);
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
    expect(getFetchStarts1()).toBe(1);
    expect(clientCalls1).toBe(0);
    expect(queryClient1.getQueryData(['teams', 'listTeams', 10])).toBeUndefined();

    // Sub-case 2: ready=true (permission kept), scope generation changes before refetch() -> enters fetch path, 0 client calls
    const queryClient2 = createTestQueryClient();
    const getFetchStarts2 = trackFetchStarts(queryClient2);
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
          queryFn: () => {
            clientCalls2 += 1;
            return Promise.resolve(['stale-scope-data']);
          },
        }),
      { wrapper: session2.createWrapper(queryClient2) },
    );

    await settle();
    expect([getFetchStarts2(), clientCalls2]).toEqual([1, 1]);
    session2.bumpScopeGeneration();
    await hook2.result.current.refetch();
    expect(getFetchStarts2()).toBe(2);
    expect(clientCalls2).toBe(1);
    expect(queryClient2.getQueryState(['teams', 'listTeams', 10])).toMatchObject({
      data: ['stale-scope-data'],
      dataUpdateCount: 1,
      status: 'success',
      fetchStatus: 'idle',
    });
  });

  it('KC-2d: control case with ready=true starts exactly one fetch, calls client once, and caches data', async () => {
    const queryClient = createTestQueryClient();
    const getFetchStarts = trackFetchStarts(queryClient);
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

    expect(getFetchStarts()).toBe(1);
    expect(clientCalls).toBe(1);
    expect(queryClient.getQueryData(['teams', 'listTeams', 10])).toEqual(expected);
  });

  it('gcTime: 0 removes the cached result after unmount, and the default keeps it', async () => {
    const queryClient = createTestQueryClient();
    const session = createFakeSession({
      me: makeMe({ id: 10, permissions: ['team.view'] }),
    });

    const { result, unmount } = renderHook(
      () => ({
        dropped: useScopedQuery({
          queryKey: ['scoped', 'dropped'],
          ready: true,
          queryFn: () => Promise.resolve('dropped'),
          gcTime: 0,
        }),
        kept: useScopedQuery({
          queryKey: ['scoped', 'kept'],
          ready: true,
          queryFn: () => Promise.resolve('kept'),
        }),
      }),
      { wrapper: session.createWrapper(queryClient) },
    );
    await waitFor(() => {
      expect([result.current.dropped.data, result.current.kept.data]).toEqual(['dropped', 'kept']);
    });

    unmount();

    await waitFor(() => {
      expect(queryClient.getQueryCache().find({ queryKey: ['scoped', 'dropped'] })).toBeUndefined();
    });
    expect(queryClient.getQueryData(['scoped', 'kept'])).toBe('kept');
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

  it('R6 S1(a): active refetch and invalidation independently check live readiness', async () => {
    const client = createTestQueryClient();
    const starts = trackFetchStarts(client);
    const me = makeMe({ permissions: ['team.view'] });
    const session = createFakeSession({ me });
    const queryKey = ['teams', 'active'];
    const get = vi.fn(() => Promise.resolve('cached'));
    const { result } = renderHook(
      () => {
        const { ready, isReadyNow } = useSessionReady({ permission: 'team.view' });
        return useScopedQuery({ queryKey, ready, isReadyNow, queryFn: get });
      },
      { wrapper: session.createWrapper(client) },
    );

    await waitFor(() =>
      expectSafe(result.current.isSuccess && !result.current.isFetching, 'initial GET must settle'),
    );
    expectSafe(get.mock.calls.length === 1 && result.current.isEnabled, 'observer must be active');
    for (const change of [
      { isLoggingOut: true },
      { isRevalidating: true },
      { me: makeMe({ permissions: [] }) },
    ]) {
      session.setLiveState(change);
      const before = starts();
      await result.current.refetch();
      expectSafe(
        starts() === before + 1 && get.mock.calls.length === 1,
        'refetch must enter fetch but skip HTTP',
      );
      await client.invalidateQueries({ queryKey });
      expectSafe(
        starts() === before + 2 && get.mock.calls.length === 1,
        'active invalidation must enter fetch but skip HTTP',
      );
      session.setLiveState({ me, isLoggingOut: false, isRevalidating: false });
    }
    await result.current.refetch();
    expectSafe(get.mock.calls.length === 2, 'ready refetch must reach HTTP');
    await client.invalidateQueries({ queryKey });
    expectSafe(
      get.mock.calls.length === 3 && session.getScopeGeneration() === 0,
      'ready invalidation must reach HTTP in the same scope',
    );
  });

  it('R6 S1b: restores the cached result for both late data and late errors when only readiness changes', async () => {
    for (const reject of [false, true]) {
      const client = createTestQueryClient();
      const session = createFakeSession();
      const queryKey = ['teams', 'live'];
      client.setQueryData(queryKey, 'before');
      const started = createDeferred<void>();
      const response = createDeferred<string>();
      const { result, unmount } = renderHook(
        () => {
          const { ready, isReadyNow } = useSessionReady();
          // Trải kết quả để TanStack theo dõi mọi thuộc tính, tránh đọc ảnh chụp cũ.
          return {
            ...useScopedQuery({
              queryKey,
              ready,
              isReadyNow,
              queryFn: () => {
                started.resolve();
                return response.promise;
              },
            }),
          };
        },
        { wrapper: session.createWrapper(client) },
      );
      // Nơi đang bật tự đọc nền khi dựng; `pending` chờ chung lượt đó.
      const pending = result.current.refetch({ cancelRefetch: false });
      await started.promise;
      await waitFor(() => expectSafe(result.current.isFetching, 'background GET must start'));
      session.setLiveState({ isRevalidating: true });
      if (reject) response.reject(new Error('late'));
      else response.resolve('late');
      const returned = await pending;
      await waitFor(() =>
        expectSafe(result.current.fetchStatus === 'idle', 'observer must settle'),
      );
      for (const view of [returned, result.current]) {
        expectSafe(
          view.data === 'before' &&
            view.status === 'success' &&
            view.fetchStatus === 'idle' &&
            !view.isError &&
            !view.isLoadingError &&
            !view.isRefetchError &&
            view.error === null &&
            view.failureReason === null,
          'late response must restore a consistent successful result',
        );
      }
      expectSafe(
        client.getQueryData(queryKey) === 'before' && session.getScopeGeneration() === 0,
        'cache and scope must remain unchanged',
      );
      unmount();
    }
  });

  it('R4: late data or error from cancelled A cannot cancel B on the same Query', async () => {
    for (const reject of [false, true]) {
      const client = createTestQueryClient();
      const session = createFakeSession();
      const queryKey = ['teams', 'replacement'];
      client.setQueryData(queryKey, 'before');
      const original = client.getQueryCache().find({ queryKey });
      const a = createDeferred<string>();
      const b = createDeferred<string>();
      const signals: AbortSignal[] = [];
      const { result, unmount } = renderHook(
        () =>
          useScopedQuery({
            queryKey,
            ready: true,
            queryFn: (signal) => {
              signals.push(signal);
              return signals.length === 1 ? a.promise : b.promise;
            },
          }),
        { wrapper: session.createWrapper(client) },
      );
      await waitFor(() => expectSafe(signals.length === 1, 'A must start'));
      await client.cancelQueries({ queryKey });
      const replacement = client.invalidateQueries({ queryKey });
      await waitFor(() =>
        expectSafe(signals.length === 2 && result.current.isFetching, 'B must start'),
      );
      expectSafe(
        signals[0]?.aborted === true &&
          original !== undefined &&
          client.getQueryCache().find({ queryKey }) === original,
        'A must be cancelled on the same Query',
      );
      // Also exercise the case where A would fail the live guard: it still
      // must not cancel B, which will complete after readiness is restored.
      if (reject) session.setLiveState({ isRevalidating: true });
      await act(async () => {
        if (reject) a.reject(new Error('late A'));
        else a.resolve('late A');
        await a.promise.catch(() => undefined);
      });
      expectSafe(
        signals[1]?.aborted === false && original?.state.fetchStatus === 'fetching',
        'B must remain in flight',
      );
      expectSafe(
        result.current.data === 'before' &&
          !result.current.isError &&
          result.current.error === null,
        'observer must ignore A',
      );
      session.setLiveState({ isRevalidating: false });
      b.resolve('fresh B');
      await replacement;
      await waitFor(() =>
        expectSafe(
          result.current.fetchStatus === 'idle' && result.current.data === 'fresh B',
          'observer must settle with B',
        ),
      );
      expectSafe(
        client.getQueryData(queryKey) === 'fresh B' &&
          result.current.failureReason === null &&
          signals.length === 2 &&
          signals[1]?.aborted === false,
        'only B must update the cache',
      );
      unmount();
    }
  });

  it('R5: suspended permission expansion cannot enable committed reads or writes', async () => {
    const client = createTestQueryClient();
    const session = createFakeSession();
    const gate = createDeferred<void>();
    const attempted = vi.fn();
    const get = vi.fn(() => Promise.resolve('allowed'));
    const put = vi.fn(() => Promise.resolve('saved'));
    const committed = vi.fn();
    function SuspendedChild() {
      attempted();
      use(gate.promise);
      return null;
    }
    function Screen() {
      const [extra, setExtra] = useState(false);
      const { ready, isReadyNow, userId } = useSessionReady({ extra });
      const { deps, scopeGenAtRender } = useScopedWrite();
      // Exercise the query's own committed ready ref, independently of isReadyNow.
      const { refetch } = useScopedQuery({
        queryKey: ['teams', 'transition'],
        ready,
        queryFn: get,
      });
      useLayoutEffect(() => {
        committed(extra);
      }, [extra]);
      return (
        <>
          <button onClick={() => startTransition(() => setExtra(true))}>expand</button>
          <button
            onClick={() => {
              void refetch();
              void runScopedWrite(deps, {
                ready: isReadyNow(),
                userId,
                expectedScope: scopeGenAtRender,
                request: put,
                cancelKeys: [],
                invalidateKeys: [],
              });
            }}
          >
            invoke
          </button>
          {extra && <SuspendedChild />}
        </>
      );
    }
    const view = render(
      <Suspense fallback={null}>
        <Screen />
      </Suspense>,
      { wrapper: session.createWrapper(client) },
    );
    await act(async () => {
      view.getByText('expand').click();
      await Promise.resolve();
    });
    expectSafe(
      attempted.mock.calls.length > 0 && committed.mock.lastCall?.[0] === false,
      'wider render must suspend before commit',
    );
    await act(async () => {
      view.getByText('invoke').click();
      await Promise.resolve();
    });
    expectSafe(
      get.mock.calls.length === 0 && put.mock.calls.length === 0,
      'pending expansion must not allow HTTP',
    );
    await act(async () => {
      gate.resolve();
      await gate.promise;
    });
    await waitFor(() =>
      expectSafe(
        committed.mock.lastCall?.[0] === true && get.mock.calls.length === 1,
        'committed expansion must fetch',
      ),
    );
    view.unmount();
  });

  it('R5: child layout refetch sees a committed restriction before observer effects', async () => {
    for (const withGetter of [false, true]) {
      const client = createTestQueryClient();
      const session = createFakeSession();
      const queryKey = ['teams', 'layout'];
      const get = vi.fn(() => Promise.resolve('cached'));
      const starts = trackFetchStarts(client);
      function Child({ blocked, refetch }: { blocked: boolean; refetch: () => Promise<unknown> }) {
        useLayoutEffect(() => {
          if (blocked) {
            void refetch();
            void client.invalidateQueries({ queryKey });
          }
        }, [blocked, refetch]);
        return null;
      }
      function Parent({ extra }: { extra: boolean }) {
        const { ready, isReadyNow } = useSessionReady({ extra });
        const query = useScopedQuery({
          queryKey,
          ready,
          ...(withGetter ? { isReadyNow } : {}),
          queryFn: get,
        });
        return <Child blocked={!extra} refetch={query.refetch} />;
      }
      const view = render(<Parent extra />, { wrapper: session.createWrapper(client) });
      await waitFor(() =>
        expectSafe(client.getQueryData(queryKey) === 'cached', 'initial GET must finish'),
      );
      view.rerender(<Parent extra={false} />);
      expectSafe(
        starts() >= 2 && get.mock.calls.length === 1,
        'child layout must attempt refetch without HTTP',
      );
      view.rerender(<Parent extra />);
      await waitFor(() => expectSafe(get.mock.calls.length === 2, 're-enabling must fetch'));
      view.unmount();
    }
  });

  it('N3: key defaults retry HTTP once with the configured delay but never retry the stale marker', async () => {
    const client = createTestQueryClient();
    const session = createFakeSession();
    const delay = vi.fn(() => 0);
    client.setQueryDefaults(['teams'], { retry: 1, retryDelay: delay });
    const get = vi.fn(() =>
      Promise.reject<string>(new ApiRequestError(500, 'INTERNAL_ERROR', 'failed')),
    );
    const { result } = renderHook(
      () =>
        useScopedQuery({
          queryKey: ['teams', 'retry'],
          ready: true,
          queryFn: get,
        }),
      { wrapper: session.createWrapper(client) },
    );
    const failed = await result.current.refetch();
    expectSafe(
      failed.isError && get.mock.calls.length === 2 && delay.mock.calls.length === 2,
      'HTTP must use the key retry and delay policy',
    );
    // Normally cancellation settles the retryer before it sees the marker. Isolate retry here.
    const query = client.getQueryCache().find({ queryKey: ['teams', 'retry'], exact: true })!;
    const cancel = vi.spyOn(query, 'cancel').mockResolvedValue(undefined);
    session.setLiveState({ isLoggingOut: true });
    const marked = await result.current.refetch();
    expectSafe(
      marked.error?.name === 'AbortError' &&
        cancel.mock.calls.length === 1 &&
        get.mock.calls.length === 2,
      'marker must stop retries before another attempt',
    );
  });

  it('F2: returns consistent non-error state across hook and refetch() for first GET, background GET with cache, late error after clear, and control real HTTP error', async () => {
    // 1. First GET (no cache) rejected by scope mismatch -> consistent pending non-error state on hook AND refetch()
    {
      const queryClient = createTestQueryClient();
      const session = createFakeSession({
        me: makeMe({ id: 20, permissions: ['team.view'] }),
        scopeGeneration: 1,
      });
      const key = ['teams', 'f2-first', 20] as const;

      const { result } = renderHook(
        () =>
          useScopedQuery({
            queryKey: key,
            ready: false,
            queryFn: () => Promise.resolve(['never']),
          }),
        { wrapper: session.createWrapper(queryClient) },
      );

      const refetchRes = await result.current.refetch();

      for (const view of [result.current, refetchRes]) {
        expect(view.status).toBe('pending');
        expect(view.isPending).toBe(true);
        expect(view.isError).toBe(false);
        expect(view.isLoadingError).toBe(false);
        expect(view.isRefetchError).toBe(false);
        expect(view.error).toBeNull();
        expect(view.failureReason).toBeNull();
        expect(view.fetchStatus).toBe('idle');
        expect(view.data).toBeUndefined();
      }
    }

    // 2. Background GET with existing cache rejected by scope change -> keeps cached data, no isRefetchError/failureReason
    {
      const queryClient = createTestQueryClient();
      const session = createFakeSession({
        me: makeMe({ id: 21, permissions: ['team.view'] }),
        scopeGeneration: 1,
      });
      const key = ['teams', 'f2-bg', 21] as const;
      const initialData = [{ id: 1, name: 'Cached' }];
      let callCount = 0;
      const bgDeferred = createDeferred<typeof initialData>();
      const bgStarted = createDeferred<void>();

      const { result } = renderHook(
        () =>
          useScopedQuery({
            queryKey: key,
            ready: true,
            queryFn: () => {
              callCount += 1;
              if (callCount === 1) {
                return Promise.resolve(initialData);
              }
              bgStarted.resolve();
              return bgDeferred.promise;
            },
          }),
        { wrapper: session.createWrapper(queryClient) },
      );

      await waitFor(() => {
        expect(result.current.status).toBe('success');
      });
      expect(result.current.data).toEqual(initialData);

      const refetchPromise = result.current.refetch();
      await bgStarted.promise;
      session.bumpScopeGeneration();
      bgDeferred.resolve([{ id: 2, name: 'Stale' }]);

      const refetchRes = await refetchPromise;
      await waitFor(() => {
        expect(result.current.fetchStatus).toBe('idle');
      });

      for (const view of [result.current, refetchRes]) {
        expect(view.status).toBe('success');
        expect(view.isSuccess).toBe(true);
        expect(view.isError).toBe(false);
        expect(view.isLoadingError).toBe(false);
        expect(view.isRefetchError).toBe(false);
        expect(view.error).toBeNull();
        expect(view.failureReason).toBeNull();
        expect(view.fetchStatus).toBe('idle');
        expect(view.data).toEqual(initialData);
      }
    }

    // 3. Late error after scope change + queryClient.clear() does NOT cancel new scope's GET on same key
    {
      const queryClient = createTestQueryClient();
      const session = createFakeSession({
        me: makeMe({ id: 22, permissions: ['team.view'] }),
        scopeGeneration: 1,
      });
      const key = ['teams', 'f2-late-clear', 22] as const;
      const oldStarted = createDeferred<void>();
      const oldResponse = createDeferred<string[]>();
      const newStarted = createDeferred<void>();
      const newResponse = createDeferred<string[]>();
      let newSignalAborted = false;
      let fetchIndex = 0;

      const wrapper = session.createWrapper(queryClient);
      const hook = renderHook(
        () =>
          useScopedQuery({
            queryKey: key,
            ready: true,
            queryFn: (signal) => {
              fetchIndex += 1;
              if (fetchIndex === 1) {
                oldStarted.resolve();
                return oldResponse.promise;
              }
              signal.addEventListener('abort', () => {
                newSignalAborted = true;
              });
              newStarted.resolve();
              return newResponse.promise;
            },
          }),
        { wrapper },
      );

      await oldStarted.promise;
      // Simulate clearScope: bump generation and clear cache, then mount fresh scope observer on same key
      session.bumpScopeGeneration();
      act(() => {
        queryClient.clear();
        session.update({ scopeSeq: 1 });
      });

      await newStarted.promise;

      // Old GET fails late while new GET is active on the same key
      oldResponse.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'Old scope boom'));
      await act(async () => {
        await Promise.resolve();
      });

      expect(newSignalAborted).toBe(false);
      newResponse.resolve(['scope-2-fresh']);

      await waitFor(() => {
        expect(hook.result.current.status).toBe('success');
      });
      expect(hook.result.current.isError).toBe(false);
      expect(hook.result.current.error).toBeNull();
      expect(hook.result.current.failureReason).toBeNull();
      expect(hook.result.current.data).toEqual(['scope-2-fresh']);
      hook.unmount();
    }

    // 4. Control: real HTTP error in same scope surfaces as isError
    {
      const queryClient = createTestQueryClient();
      const session = createFakeSession({
        me: makeMe({ id: 23, permissions: ['team.view'] }),
        scopeGeneration: 1,
      });
      const key = ['teams', 'f2-real-err', 23] as const;
      const realError = new ApiRequestError(500, 'INTERNAL_ERROR', 'Server failure');

      const { result } = renderHook(
        () =>
          useScopedQuery({
            queryKey: key,
            ready: true,
            queryFn: () => Promise.reject(realError),
          }),
        { wrapper: session.createWrapper(queryClient) },
      );

      await waitFor(() => {
        expect(result.current.status).toBe('error');
      });
      expect(result.current.isError).toBe(true);
      expect(result.current.isLoadingError).toBe(true);
      expect(result.current.error).toBe(realError);
      expect(result.current.fetchStatus).toBe('idle');
    }
  });
});

describe('E-12: useScopedQuery báo 403 ngay khi nhận', () => {
  const FORBIDDEN_KEY = ['scoped', 'forbidden'] as const;

  /** GET số 1 đang chạy. `mark` trả lần lượt 7, 8, 9… để biết dấu được lấy lúc nào. */
  async function open(handler: 'có' | 'không' = 'có') {
    const queryClient = createTestQueryClient();
    const session = createFakeSession({ me: makeMe({ id: 10, permissions: ['team.view'] }) });
    const gets: ReturnType<typeof createDeferred<string>>[] = [];
    const reports: { error: string; mark: number; isAborted: boolean }[] = [];
    let sent: unknown;
    let nextMark = 7;
    let lastSignal: AbortSignal | undefined;
    const onForbidden: ForbiddenHandler = {
      mark: () => nextMark++,
      handle: (error, mark) => {
        reports.push({
          error: `${error === sent ? 'đúng lỗi vừa nhận' : 'lỗi khác'}: ${error.status} ${error.code}`,
          mark,
          isAborted: lastSignal!.aborted,
        });
      },
    };
    const hook = renderHook(
      () =>
        useScopedQuery({
          queryKey: FORBIDDEN_KEY,
          ready: true,
          queryFn: (signal) => {
            lastSignal = signal;
            const next = createDeferred<string>();
            gets.push(next);
            return next.promise;
          },
          onForbidden: handler === 'có' ? onForbidden : undefined,
        }),
      { wrapper: session.createWrapper(queryClient) },
    );
    await waitFor(() => expect(gets.length).toBe(1));
    const finish = async (error: unknown) => {
      sent = error;
      await act(async () => {
        gets.at(-1)!.reject(error);
        await Promise.resolve();
      });
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    };
    return { queryClient, session, reports, hook, finish, nextMark: () => nextMark };
  }

  const forbidden = () => new ApiRequestError(403, 'FORBIDDEN', 'FORBIDDEN');
  const FORBIDDEN_REPORT = 'đúng lỗi vừa nhận: 403 FORBIDDEN';

  it('403 thì báo đúng một lần, kèm dấu lấy lúc GET bắt đầu, và màn vẫn nhận lỗi', async () => {
    const { reports, hook, finish, nextMark } = await open();
    // Dấu lấy khi gửi, không phải khi nhận.
    expect(nextMark()).toBe(8);
    await finish(forbidden());
    expect(reports).toEqual([{ error: FORBIDDEN_REPORT, mark: 7, isAborted: false }]);
    expect(nextMark()).toBe(8);
    await waitFor(() => expect(hook.result.current.isError).toBe(true));
  });

  it('mỗi GET lấy một dấu riêng', async () => {
    const { reports, hook, finish } = await open();
    await finish(forbidden());
    act(() => void hook.result.current.refetch());
    await finish(forbidden());
    expect(reports).toEqual([
      { error: FORBIDDEN_REPORT, mark: 7, isAborted: false },
      { error: FORBIDDEN_REPORT, mark: 8, isAborted: false },
    ]);
  });

  it.each(['hủy truy vấn', 'gỡ truy vấn', 'rời màn'] as const)(
    '403 đã về rồi mới %s cùng nhịp thì vẫn báo',
    async (step) => {
      const { queryClient, reports, hook, finish } = await open();
      const pending = finish(forbidden());
      if (step === 'hủy truy vấn') {
        void queryClient.cancelQueries({ queryKey: FORBIDDEN_KEY });
      } else if (step === 'gỡ truy vấn') {
        queryClient.removeQueries({ queryKey: FORBIDDEN_KEY });
      } else {
        hook.unmount();
      }
      await pending;
      expect(reports).toEqual([{ error: FORBIDDEN_REPORT, mark: 7, isAborted: true }]);
    },
  );

  it.each([
    ['404', () => new ApiRequestError(404, 'NOT_FOUND', 'NOT_FOUND')],
    ['500', () => new ApiRequestError(500, 'INTERNAL_ERROR', 'INTERNAL_ERROR')],
    ['lỗi mạng', () => new TypeError('Failed to fetch')],
    [
      'lỗi khác loại nhưng có status 403',
      () => Object.assign(new Error('không phải máy chủ'), { status: 403 }),
    ],
  ])('%s thì không báo', async (_label, makeError) => {
    const { reports, hook, finish } = await open();
    await finish(makeError());
    await waitFor(() => expect(hook.result.current.isError).toBe(true));
    expect(reports).toEqual([]);
  });

  it('phạm vi phiên đã đổi thì 403 của phiên cũ không báo', async () => {
    const { session, reports, finish } = await open();
    session.bumpScopeGeneration();
    await finish(forbidden());
    expect(reports).toEqual([]);
  });

  it('[Hồi quy] không khai onForbidden thì 403 là lỗi thường của truy vấn', async () => {
    const { reports, hook, finish } = await open('không');
    await finish(forbidden());
    await waitFor(() => expect(hook.result.current.isError).toBe(true));
    expect(hook.result.current.error instanceof ApiRequestError).toBe(true);
    expect(reports).toEqual([]);
  });
});

describe('khóa đang có bản ghi từ chối', () => {
  const KEY = ['held', 'a'];

  function open() {
    const client = createTestQueryClient();
    const gets: ReturnType<typeof createDeferred<string>>[] = [];
    const handled: number[] = [];
    const errors: unknown[] = [];
    client.getQueryCache().subscribe((event) => {
      if (event.type === 'updated' && event.action.type === 'error')
        errors.push(event.action.error);
    });
    const start = () =>
      renderHook(
        ({ enabled }) =>
          useScopedQuery<string>({
            queryKey: KEY,
            ready: true,
            isReadyNow: () => true,
            queryFn: () => {
              const next = createDeferred<string>();
              gets.push(next);
              return next.promise;
            },
            onForbidden: { mark: () => 0, handle: ({ status }) => handled.push(status) },
            enabled,
          }),
        {
          wrapper: createFakeSession({ me: makeMe({ id: 10 }) }).createWrapper(client),
          initialProps: { enabled: true },
        },
      );
    const flush = () => settle();
    /** Có bản ghi từ chối, giữ bởi một nơi xem riêng. Hàm trả về là bấm thử lại và nơi đó dựng xong. */
    const block = () => {
      let seen: object | null = null;
      const listener = (change: object) => {
        seen = change;
      };
      watchDenial(client, KEY, listener);
      denyReads(client, KEY, new ApiRequestError(403, 'FORBIDDEN', 'x'));
      return async () => {
        allowReads(client, JSON.stringify(KEY));
        const commit = async () => {
          commitWatcher(client, JSON.stringify(KEY), listener, seen);
          await Promise.resolve();
        };
        // Dựng xong khi còn tắt thì khóa mở, dựng xong lần nữa thì các nơi khác được xét đọc lại.
        await commit();
        await commit();
      };
    };
    return { client, gets, handled, errors, start, flush, block };
  }

  it('chặn lúc gửi: 0 GET, không báo 403, không lỗi; bỏ chặn rồi bật lại thì đúng một GET', async () => {
    const { gets, handled, errors, start, flush, block } = open();
    const release = block();
    const { result, rerender } = start();
    await flush();
    expect([gets.length, handled, errors]).toEqual([0, [], []]);
    expect(result.current).toMatchObject({ status: 'pending', fetchStatus: 'idle', error: null });

    rerender({ enabled: false });
    await release();
    rerender({ enabled: true });
    await flush();
    expect(gets.length).toBe(1);
    gets[0]!.resolve('bản mới');
    await flush();
    expect(result.current.data).toBe('bản mới');
    expect(gets.length).toBe(1);
  });

  it('chặn lúc GET đang chạy: kết quả trả về không được ghi, không lỗi; hết chặn thì tự đọc lại một lần', async () => {
    const { gets, errors, start, flush, block } = open();
    const { result } = start();
    expect(gets.length).toBe(1);
    const release = block();
    gets[0]!.resolve('bản cũ');
    await flush();
    expect(result.current).toMatchObject({
      data: undefined,
      status: 'pending',
      fetchStatus: 'idle',
    });
    expect([gets.length, errors]).toEqual([1, []]);

    // Nơi này đang bật mà không qua `useDeniedQuery`, nên không ai bật lại giúp.
    await act(release);
    await flush();
    expect(gets.length).toBe(2);
    gets[1]!.resolve('bản mới');
    await flush();
    expect(result.current.data).toBe('bản mới');
    expect([gets.length, errors]).toEqual([2, []]);
  });

  it('chặn lúc GET đang chạy mà GET đó nhận 403: vẫn báo 403, vì 403 là tin mất quyền', async () => {
    const { gets, handled, errors, start, flush, block } = open();
    start();
    const release = block();
    gets[0]!.reject(new ApiRequestError(403, 'FORBIDDEN', 'x'));
    await flush();
    await release();
    expect([handled, errors]).toEqual([[403], []]);
  });
});

describe('nhiều nơi cùng khóa dùng chung một lượt đọc: chỉ nơi bật và đủ điều kiện được gửi', () => {
  const KEY = ['shared', 'a'];
  const KEY_B = ['shared', 'b'];
  type Name = 'x' | 'y';
  interface Read {
    key?: string[];
    ready?: boolean;
    enabled?: boolean;
  }
  type Reads = Partial<Record<Name, Read>>;

  afterEach(() => onlineManager.setOnline(true));

  function open(isOnline: boolean) {
    onlineManager.setOnline(isOnline);
    const client = createTestQueryClient();
    const session = createFakeSession({ me: makeMe({ id: 10 }) });
    const canRead = { x: true, y: true };
    let checks = 0;
    const isReadyNow = (by: Name) => {
      checks += 1;
      // Hỏi nhau mãi thì ca phải đỏ, không treo.
      if (checks > 100) throw new Error('hỏi lặp mãi');
      return canRead[by];
    };
    const gets: { by: Name; key: string; reply: ReturnType<typeof createDeferred<string>> }[] = [];
    const handled: { by: Name; mark: number; status: number }[] = [];
    const marks = { x: 1, y: 2 };
    const useRead = (by: Name, { key = KEY, ready = true, enabled = true }: Read = {}) =>
      useScopedQuery<string>({
        queryKey: key,
        ready,
        isReadyNow: () => ready && isReadyNow(by),
        enabled,
        queryFn: () => {
          const reply = createDeferred<string>();
          gets.push({ by, key: key[1]!, reply });
          return reply.promise;
        },
        onForbidden: {
          mark: () => marks[by],
          handle: ({ status }, mark) => handled.push({ by, mark, status }),
        },
      });
    const wrapper = session.createWrapper(client);
    const start = (initialProps: Reads = {}) =>
      renderHook(({ x, y }: Reads) => [useRead('x', x).data, useRead('y', y).data], {
        wrapper,
        initialProps,
      });
    const startOne = (initialProps: Read = {}) =>
      renderHook((read: Read) => useRead('x', read), { wrapper, initialProps });
    const senders = () => gets.map(({ by }) => by);
    return { client, session, canRead, startOne, gets, handled, start, senders };
  }

  async function reconnect() {
    act(() => onlineManager.setOnline(true));
    await settle();
  }

  it.each(['x', 'y'] as const)(
    'mất mạng rồi có lại, chỉ %s đủ điều kiện: đúng nơi đó gửi một GET, cả hai có bản mới',
    async (reader) => {
      const { canRead, gets, start, senders } = open(false);
      canRead[reader === 'x' ? 'y' : 'x'] = false;
      const { result } = start();
      await settle();
      expect(senders()).toEqual([]);
      await reconnect();
      expect(senders()).toEqual([reader]);
      gets[0]!.reply.resolve('bản mới');
      await settle();
      expect(result.current).toEqual(['bản mới', 'bản mới']);
      expect(senders()).toEqual([reader]);
    },
  );

  it.each([
    ['cả hai bật mà không đủ điều kiện', ['x', 'y'], {}],
    ['X bật mà không đủ điều kiện, Y đủ mà tắt', ['x'], { y: { enabled: false } }],
    ['X đủ mà tắt, Y bật mà không đủ điều kiện', ['y'], { x: { enabled: false } }],
  ] as const)('mất mạng rồi có lại, %s: 0 GET và dừng hẳn', async (_, closed, reads) => {
    const { client, canRead, start, senders } = open(false);
    closed.forEach((name) => (canRead[name] = false));
    start(reads);
    await settle();
    // Đối chứng: có lượt đọc treo thật.
    expect(client.getQueryState(KEY)?.fetchStatus).toBe('paused');
    const getFetchStarts = trackFetchStarts(client);
    await reconnect();
    await settle();
    expect([senders(), getFetchStarts()]).toEqual([[], 0]);
    expect(client.getQueryState(KEY)).toMatchObject({ status: 'pending', fetchStatus: 'idle' });
  });

  it('chỉ có một nơi, tắt khi lượt đọc còn treo: có mạng lại thì 0 GET; bật lên thì đúng một GET', async () => {
    const { client, startOne, senders } = open(false);
    const { rerender } = startOne();
    expect(client.getQueryState(KEY)?.fetchStatus).toBe('paused');
    rerender({ enabled: false });
    await reconnect();
    expect(senders()).toEqual([]);
    rerender({ enabled: true });
    await settle();
    expect(senders()).toEqual(['x']);
  });

  it('gọi refetch() ở nơi đang tắt: 0 GET khi không nơi nào bật, nơi đang bật gửi thay khi có', async () => {
    const alone = open(true);
    const { result } = alone.startOne({ enabled: false });
    await act(() => result.current.refetch());
    expect(alone.senders()).toEqual([]);

    const pair = open(true);
    pair.start({ x: { enabled: false } });
    pair.gets[0]!.reply.resolve('bản đầu');
    await settle();
    const [off] = pair.client.getQueryCache().find({ queryKey: KEY, exact: true })!.observers;
    expect(off!.options.enabled).toBe(false);
    act(() => void off!.refetch());
    expect(pair.senders()).toEqual(['y', 'y']);
  });

  it.each([
    ['sang khóa khác chưa sẵn sàng', { key: KEY_B, ready: false }],
    ['ở lại nhưng không còn sẵn sàng', { ready: false }],
    ['ở lại nhưng tắt', { enabled: false }],
  ])('nơi gửi %s khi GET đang chạy: đúng một GET, nơi còn lại có bản mới', async (_, next) => {
    for (const [sender, other] of [
      ['x', 'y'],
      ['y', 'x'],
    ] as const) {
      const { gets, start, senders, client } = open(true);
      const { result, rerender } = start({ [other]: { enabled: false } });
      expect(senders()).toEqual([sender]);
      rerender({});
      rerender({ [sender]: next });
      const getFetchStarts = trackFetchStarts(client);
      gets[0]!.reply.resolve('bản mới');
      await settle();
      expect(result.current[other === 'x' ? 0 : 1]).toBe('bản mới');
      expect([senders(), getFetchStarts()]).toEqual([[sender], 0]);
    }
  });

  it.each([
    ['mọi nơi tắt mà vẫn đủ điều kiện', { enabled: false }],
    ['nơi gửi mất điều kiện, nơi kia đủ mà tắt', { ready: false }],
  ])('gửi rồi %s: nhận bản đó, không gửi thêm', async (_, x) => {
    const { client, gets, start, senders } = open(true);
    const { result, rerender } = start();
    rerender({ x, y: { enabled: false } });
    const getFetchStarts = trackFetchStarts(client);
    gets[0]!.reply.resolve('bản mới');
    await settle();
    expect(result.current).toEqual(['bản mới', 'bản mới']);
    expect([senders(), getFetchStarts()]).toEqual([['x'], 0]);
  });

  it.each([
    ['tắt', { enabled: false }],
    ['sang khóa của X', { key: KEY_B }],
  ])('cùng lần dựng X sang khóa của Y còn Y %s: X là nơi gửi', async (_, nextY) => {
    const { client, gets, handled, start } = open(true);
    const { rerender } = start({ x: { key: KEY_B } });
    gets.forEach(({ reply }) => reply.resolve('bản đầu'));
    await settle();
    const before = gets.length;
    const senders = () => gets.slice(before).filter(({ key }) => key === KEY[1]);
    rerender({ y: nextY });
    expect(senders().map(({ by }) => by)).toEqual(['x']);
    senders()[0]!.reply.reject(new ApiRequestError(403, 'FORBIDDEN', 'x'));
    await settle();
    expect(handled).toEqual([{ by: 'x', mark: 1, status: 403 }]);
    expect(client.getQueryState(KEY)?.status).toBe('error');
    expect(senders().length).toBe(1);
  });

  it('nơi gửi không còn đủ điều kiện lúc nhận mà nơi kia còn: nhận bản đó, không gửi thêm', async () => {
    const { client, canRead, gets, start, senders } = open(true);
    const { result } = start();
    expect(senders()).toEqual(['x']);
    const getFetchStarts = trackFetchStarts(client);
    canRead.x = false;
    gets[0]!.reply.resolve('bản mới');
    await settle();
    expect(result.current).toEqual(['bản mới', 'bản mới']);
    expect([senders(), getFetchStarts()]).toEqual([['x'], 0]);
  });

  it('không còn nơi nào đủ điều kiện lúc nhận: bỏ bản đó, không tự đọc lại', async () => {
    const { client, canRead, gets, start, senders } = open(true);
    const { result } = start();
    const getFetchStarts = trackFetchStarts(client);
    canRead.x = false;
    canRead.y = false;
    gets[0]!.reply.resolve('bản bị bỏ');
    await settle();
    expect(result.current).toEqual([undefined, undefined]);
    expect([senders(), getFetchStarts()]).toEqual([['x'], 0]);
    expect(client.getQueryState(KEY)).toMatchObject({ status: 'pending', fetchStatus: 'idle' });
  });

  it('observer bị tắt trực tiếp, màn chưa dựng lại: làm mới thì 0 GET', async () => {
    const { client, gets, startOne, senders } = open(true);
    startOne();
    gets[0]!.reply.resolve('bản đầu');
    await settle();
    const query = client.getQueryCache().find({ queryKey: KEY, exact: true })!;
    const [observer] = query.observers;
    let atEnd: unknown;
    await act(async () => {
      observer!.setOptions({ ...observer!.options, enabled: false });
      await query.fetch().catch(() => undefined);
      // Đọc ngay: màn dựng lại sau đó thì bật lại observer và được đọc.
      atEnd = { isOn: observer!.options.enabled, sent: senders() };
    });
    expect(atEnd).toEqual({ isOn: false, sent: ['x'] });
  });

  it.each([
    ['còn bật', true, ['x', 'y']],
    ['cũng tắt', false, ['x']],
  ])('màn vừa tắt X, Y %s và làm mới trước khi observer áp tùy chọn mới', async (_, isYOn, all) => {
    const client = createTestQueryClient();
    const sent: string[] = [];
    const { rerender } = renderHook(
      ({ x, y }: { x: boolean; y: boolean }) => {
        const read = (by: string, enabled: boolean) => ({
          queryKey: KEY,
          ready: true,
          isReadyNow: () => true,
          enabled,
          queryFn: () => {
            sent.push(by);
            return Promise.resolve(by);
          },
        });
        useScopedQuery<string>(read('x', x));
        const { refetch } = useScopedQuery<string>(read('y', y));
        useLayoutEffect(() => {
          if (!x) void refetch();
        }, [x, refetch]);
      },
      {
        wrapper: createFakeSession({ me: makeMe({ id: 10 }) }).createWrapper(client),
        initialProps: { x: true, y: isYOn },
      },
    );
    await settle();
    expect(sent).toEqual(['x']);
    rerender({ x: false, y: isYOn });
    await settle();
    expect(sent).toEqual(all);
  });

  it.each([
    ['mất điều kiện', false],
    ['còn đủ điều kiện', true],
  ])('màn sang khóa khác, observer còn ở khóa cũ, khóa cũ %s: GET về thì bỏ', async (_, isA) => {
    const client = createTestQueryClient();
    const reply = createDeferred<string>();
    const canRead: Record<string, boolean> = { a: true, b: true };
    const { rerender } = renderHook(
      ({ name }: { name: string }) =>
        useScopedQuery<string>({
          queryKey: ['shared', name],
          ready: true,
          isReadyNow: () => canRead[name]!,
          queryFn: () => (name === 'a' ? reply.promise : Promise.resolve('bản của b')),
        }),
      {
        wrapper: createFakeSession({ me: makeMe({ id: 10 }) }).createWrapper(client),
        initialProps: { name: 'a' },
      },
    );
    await settle();
    const query = client.getQueryCache().find({ queryKey: KEY, exact: true })!;
    const { options } = query.observers[0]!;
    // Giữ tùy chọn của lần dựng cũ ở khóa cũ, như lúc React chưa chạy effect của observer.
    const late = new QueryObserver(client, { ...options, enabled: false });
    const leave = late.subscribe(() => undefined);
    canRead.a = isA;
    rerender({ name: 'b' });
    // Đối chứng: GET của khóa cũ chưa bị hủy.
    expect([query.state.fetchStatus, query.observers.length]).toEqual(['fetching', 1]);
    reply.resolve('bản của a');
    await settle();
    expect(client.getQueryState(KEY)).toMatchObject({ status: 'pending', fetchStatus: 'idle' });
    expect(client.getQueryData(KEY)).toBeUndefined();
    leave();
  });

  it('403 báo cho đúng nơi đã gửi, dù lượt đọc do nơi khác khởi động', async () => {
    const { client, canRead, gets, handled, start, senders } = open(true);
    canRead.x = false;
    canRead.y = false;
    start();
    await settle();
    canRead.y = true;
    const [first] = client.getQueryCache().find({ queryKey: KEY, exact: true })!.observers;
    act(() => void first!.refetch());
    expect(senders()).toEqual(['y']);
    gets[0]!.reply.reject(new ApiRequestError(403, 'FORBIDDEN', 'x'));
    await settle();
    expect(handled).toEqual([{ by: 'y', mark: 2, status: 403 }]);
  });

  it.each([
    ['sang khóa khác, khóa cũ mất điều kiện', 'b', true, false],
    ['sang khóa khác, khóa cũ còn đủ điều kiện', 'b', true, true],
    ['tắt', 'a', false, true],
  ])('màn vừa %s, observer chưa áp tùy chọn mới: 0 GET cho khóa cũ', async (_, next, isOn, isA) => {
    const client = createTestQueryClient();
    // Như `useSessionReady`: hàm không đổi giữa các lần dựng, chỉ khóa hoặc `enabled` đổi.
    const alwaysReady = () => true;
    const sent: string[] = [];
    const canRead: Record<string, boolean> = { a: true, b: true };
    let duringCommit: unknown;
    const { rerender } = renderHook(
      ({ name, enabled }: { name: string; enabled: boolean }) => {
        useScopedQuery<string>({
          queryKey: ['shared', name],
          ready: true,
          enabled,
          isReadyNow: isA ? alwaysReady : () => canRead[name]!,
          queryFn: () => {
            sent.push(name);
            return Promise.resolve(name);
          },
        });
        useLayoutEffect(() => {
          if (name === 'a' && enabled) return;
          const query = client.getQueryCache().find({ queryKey: KEY, exact: true })!;
          duringCommit = query.observers.length;
          void query.fetch().catch(() => undefined);
        }, [name, enabled]);
      },
      {
        wrapper: createFakeSession({ me: makeMe({ id: 10 }) }).createWrapper(client),
        initialProps: { name: 'a', enabled: true },
      },
    );
    await settle();
    expect(sent).toEqual(['a']);
    canRead.a = isA;
    rerender({ name: next, enabled: isOn });
    await settle();
    // Đối chứng: lúc làm mới, observer còn xem khóa cũ.
    expect(duringCommit).toBe(1);
    expect(sent).toEqual(next === 'b' ? ['a', 'b'] : ['a']);
  });

  it('chỉ hàm đủ điều kiện đổi, khóa và trạng thái bật giữ nguyên: hỏi hàm của lần dựng mới nhất', async () => {
    const client = createTestQueryClient();
    let sent = 0;
    const { rerender } = renderHook(
      ({ isReadyNow }: { isReadyNow: () => boolean }) =>
        useScopedQuery<string>({
          queryKey: KEY,
          ready: true,
          isReadyNow,
          queryFn: () => {
            sent += 1;
            return Promise.resolve('bản đầu');
          },
        }),
      {
        wrapper: createFakeSession({ me: makeMe({ id: 10 }) }).createWrapper(client),
        initialProps: { isReadyNow: (): boolean => true },
      },
    );
    await settle();
    expect(sent).toBe(1);
    rerender({ isReadyNow: () => false });
    act(() => void client.refetchQueries({ queryKey: KEY }));
    await settle();
    expect(sent).toBe(1);
    // Đối chứng: đủ điều kiện lại thì gửi.
    rerender({ isReadyNow: () => true });
    act(() => void client.refetchQueries({ queryKey: KEY }));
    await settle();
    expect(sent).toBe(2);
  });

  it.each([
    ['cũng không còn sẵn sàng', false, undefined],
    ['vẫn sẵn sàng', true, 'bản mới'],
  ])(
    'X tắt sẵn, không có hàm đủ điều kiện; nơi gửi mất điều kiện khi GET đang chạy, X %s',
    async (_, isXReady, expected) => {
      const client = createTestQueryClient();
      const reply = createDeferred<string>();
      const queryFn = () => reply.promise;
      const { result, rerender } = renderHook(
        ({ x, y }: { x: boolean; y: boolean }) => {
          const first = useScopedQuery<string>({
            queryKey: KEY,
            ready: x,
            enabled: false,
            queryFn,
          });
          useScopedQuery<string>({ queryKey: KEY, ready: y, isReadyNow: () => y, queryFn });
          return first.data;
        },
        {
          wrapper: createFakeSession({ me: makeMe({ id: 10 }) }).createWrapper(client),
          initialProps: { x: true, y: true },
        },
      );
      expect(client.getQueryState(KEY)?.fetchStatus).toBe('fetching');
      rerender({ x: isXReady, y: false });
      reply.resolve('bản mới');
      await settle();
      expect(result.current).toBe(expected);
    },
  );

  it.each([
    ['còn bật', true, false, ['x', 'y']],
    ['còn bật', true, true, ['x', 'y']],
    ['đang tắt', false, false, ['x']],
    ['đang tắt', false, true, ['x']],
  ])(
    'khung X vừa bị gỡ, Y %s và làm mới khi observer của X còn đăng ký (StrictMode: %s)',
    async (_, isYOn, reactStrictMode, expected) => {
      const client = createTestQueryClient();
      const sent: string[] = [];
      let observersThen = 0;
      function Reader({ by, isOn }: { by: string; isOn: boolean }) {
        useScopedQuery<string>({
          queryKey: KEY,
          ready: true,
          isReadyNow: () => true,
          enabled: isOn,
          queryFn: () => {
            sent.push(by);
            return Promise.resolve(by);
          },
        });
        return null;
      }
      function Screen({ isXOpen }: { isXOpen: boolean }) {
        useLayoutEffect(() => {
          if (isXOpen) return;
          const query = client.getQueryCache().find({ queryKey: KEY, exact: true })!;
          observersThen = query.observers.length;
          void query.fetch().catch(() => undefined);
        }, [isXOpen]);
        return (
          <>
            {isXOpen ? <Reader by="x" isOn /> : null}
            <Reader by="y" isOn={isYOn} />
          </>
        );
      }
      const wrapper = createFakeSession({ me: makeMe({ id: 10 }) }).createWrapper(client);
      const { rerender } = render(<Screen isXOpen />, { wrapper, reactStrictMode });
      await settle();
      expect([...new Set(sent)]).toEqual(['x']);
      sent.length = 1;
      rerender(<Screen isXOpen={false} />);
      await settle();
      expect(observersThen).toBe(2);
      expect(sent).toEqual(expected);
    },
  );

  it('phạm vi phiên đổi khi GET đang chạy, màn đã dựng lại với phạm vi mới: vẫn bỏ bản cũ', async () => {
    const { session, gets, handled, start, senders } = open(true);
    const { result, rerender } = start();
    session.bumpScopeGeneration();
    rerender({});
    gets[0]!.reply.resolve('bản của phạm vi cũ');
    await settle();
    expect(result.current).toEqual([undefined, undefined]);
    expect([senders(), handled]).toEqual([['x'], []]);
  });

  it('làm mới khi trống bằng tùy chọn của nơi không đủ điều kiện: nơi kia gửi, ai chờ chung lượt đó cũng nhận bản mới', async () => {
    const { client, canRead, gets, start, senders } = open(true);
    canRead.x = false;
    canRead.y = false;
    start();
    await settle();
    canRead.x = true;
    act(() => void client.refetchQueries({ queryKey: KEY }));
    await settle();
    expect(senders()).toEqual(['x']);
    const query = client.getQueryCache().find({ queryKey: KEY, exact: true })!;
    const joined = query.fetch();
    joined.catch(() => undefined);
    gets[0]!.reply.resolve('bản mới');
    await settle();
    expect(await joined).toBe('bản mới');
    expect(senders()).toEqual(['x']);
  });

  it('truy vấn bị gỡ khi GET đang chạy rồi đọc lại cùng khóa: GET cũ về muộn không đụng lượt mới', async () => {
    const { client, gets, start, senders } = open(true);
    const { result, rerender } = start();
    const old = client.getQueryCache().find({ queryKey: KEY, exact: true });
    act(() => client.removeQueries({ queryKey: KEY, exact: true }));
    rerender({ x: { key: KEY_B, ready: false }, y: { key: KEY_B, ready: false } });
    rerender({});
    expect(client.getQueryCache().find({ queryKey: KEY, exact: true })).not.toBe(old);
    expect(senders()).toEqual(['x', 'x']);
    gets[0]!.reply.resolve('bản bị bỏ');
    await settle();
    expect(result.current).toEqual([undefined, undefined]);
    expect(client.getQueryState(KEY)?.fetchStatus).toBe('fetching');
    gets[1]!.reply.resolve('bản mới');
    await settle();
    expect(result.current).toEqual(['bản mới', 'bản mới']);
    expect(senders()).toEqual(['x', 'x']);
  });

  it('khóa bị từ chối khi GET đang chạy: bỏ bản đó, 0 GET thêm', async () => {
    const { client, gets, start, senders } = open(true);
    const { result } = start();
    const unwatch = watchDenial(client, KEY, () => undefined);
    denyReads(client, KEY, new ApiRequestError(403, 'FORBIDDEN', 'x'));
    const getFetchStarts = trackFetchStarts(client);
    gets[0]!.reply.resolve('bản bị bỏ');
    await settle();
    expect(result.current).toEqual([undefined, undefined]);
    expect([senders(), getFetchStarts()]).toEqual([['x'], 0]);
    unwatch();
  });

  it.each(['nơi xem cuối cùng rời đi', 'bấm thử lại'])(
    'khóa hết bị từ chối vì %s, nơi bật đầu tiên không đủ điều kiện: nơi sau gửi đúng một GET',
    async (ending) => {
      const { client, canRead, gets, start, senders } = open(true);
      let seen: object | null = null;
      const listener = (change: object) => {
        seen = change;
      };
      const unwatch = watchDenial(client, KEY, listener);
      denyReads(client, KEY, new ApiRequestError(403, 'FORBIDDEN', 'x'));
      canRead.x = false;
      const { result } = start();
      await settle();
      expect(senders()).toEqual([]);
      if (ending === 'bấm thử lại') {
        allowReads(client, JSON.stringify(KEY));
        // Dựng xong khi còn tắt thì khóa mở, dựng xong lần nữa thì các nơi khác được xét đọc lại.
        commitWatcher(client, JSON.stringify(KEY), listener, seen);
        await settle();
        commitWatcher(client, JSON.stringify(KEY), listener, seen);
        await settle();
      } else unwatch();
      await settle();
      expect(senders()).toEqual(['y']);
      gets[0]!.reply.resolve('bản mới');
      await settle();
      expect(result.current).toEqual(['bản mới', 'bản mới']);
      expect(senders()).toEqual(['y']);
      unwatch();
    },
  );
});

describe('GET bị từ chối: lõi tự chặn khóa và dọn, không nhờ màn nào', () => {
  const KEY = ['refused', 'a'];
  const HASH = '["refused","a"]';
  type Name = 'x' | 'y';
  const refusal = (status: number) =>
    new ApiRequestError(status, status === 404 ? 'NOT_FOUND' : 'FORBIDDEN', 'x');

  function open({
    isWatched,
    x = true,
    y = false,
  }: {
    isWatched: boolean;
    x?: boolean;
    y?: boolean;
  }) {
    const client = createTestQueryClient();
    const session = createFakeSession({ me: makeMe({ id: 10 }) });
    const gets: { by: Name; reply: ReturnType<typeof createDeferred<string>> }[] = [];
    /** Việc xảy ra khi bị từ chối, theo thứ tự, kèm khóa đã bị chặn chưa và bản cũ còn không. */
    const events: unknown[] = [];
    const now = () => [readDenial(client, HASH)?.status, client.getQueryData(KEY)];
    onTestFinished(
      subscribeRefusals(client, (_query, { status }) => {
        events.push(['nơi nghe', status, ...now()]);
      }),
    );
    const unwatch = isWatched ? watchDenial(client, KEY, () => undefined) : () => undefined;
    const useRead = (by: Name, enabled: boolean, version: number) =>
      useScopedQuery<string>({
        queryKey: KEY,
        ready: true,
        isReadyNow: () => true,
        enabled,
        queryFn: () => {
          const reply = createDeferred<string>();
          gets.push({ by, reply });
          return reply.promise;
        },
        onRefused: ({ status }) => events.push([`dọn kèm ${by}${version}`, status, ...now()]),
      });
    const { result, rerender, unmount } = renderHook(
      ({ x, y, version }: { x: boolean; y: boolean; version: number }) => [
        useRead('x', x, version),
        useRead('y', y, version),
      ],
      {
        wrapper: session.createWrapper(client),
        initialProps: { x, y, version: 1 },
      },
    );
    const answer = async (data: string) => {
      gets.at(-1)!.reply.resolve(data);
      await settle();
    };
    const query = () => client.getQueryCache().find({ queryKey: KEY, exact: true });
    /** Đang hiện bản cũ, GET nền đã gửi. */
    const refresh = async () => {
      await answer('bản cũ');
      act(() => void client.refetchQueries({ queryKey: KEY }));
      expect([gets.length, client.getQueryData(KEY)]).toEqual([2, 'bản cũ']);
    };
    return {
      client,
      session,
      gets,
      events,
      unwatch,
      result,
      rerender,
      unmount,
      answer,
      query,
      refresh,
    };
  }

  describe.each([403, 404])('nhận %i', (status) => {
    it('chặn khóa, dọn kèm bằng nơi gửi của lúc gửi, bỏ bản cũ, rồi mới báo nơi nghe; mỗi việc đúng một lần', async () => {
      const { client, gets, events, refresh, rerender, result, query } = open({ isWatched: true });
      await refresh();
      const old = query();
      // Nơi gửi đã tắt, nơi kia bật, cả hai có hàm dọn mới: vẫn dùng hàm của lúc gửi.
      rerender({ x: false, y: true, version: 2 });
      gets[1]!.reply.reject(refusal(status));
      await settle();
      expect(events).toEqual([
        ['dọn kèm x1', status, status, 'bản cũ'],
        ['nơi nghe', status, status, undefined],
      ]);
      // Khung còn dựng nên khóa có thể có truy vấn trống mới, không phải truy vấn cũ.
      expect([query() === old, client.getQueryData(KEY), gets.length]).toEqual([
        false,
        undefined,
        2,
      ]);
      expect(result.current.map(({ data }) => data)).toEqual([undefined, undefined]);
      expect(client.isFetching()).toBe(0);
    });

    it('nơi đứng đầu đủ điều kiện nhưng tắt, nơi sau gửi rồi đổi hàm dọn: chỉ gọi hàm của nơi gửi, bản lúc gửi, đúng một lần', async () => {
      const { client, gets, events, refresh, rerender, query } = open({
        isWatched: true,
        x: false,
        y: true,
      });
      await refresh();
      expect(gets.map(({ by }) => by)).toEqual(['y', 'y']);
      const old = query();
      rerender({ x: false, y: true, version: 2 });
      gets[1]!.reply.reject(refusal(status));
      await settle();
      expect(events).toEqual([
        ['dọn kèm y1', status, status, 'bản cũ'],
        ['nơi nghe', status, status, undefined],
      ]);
      expect([query() === old, client.getQueryData(KEY), gets.length]).toEqual([
        false,
        undefined,
        2,
      ]);
    });

    it.each([0, 1, 2, 3, 4, 5, 6, 7])(
      'mọi khung gỡ %i vi tác vụ sau khi máy chủ trả lời: vẫn dọn kèm đúng một lần, bản cũ rời cache, 0 GET',
      async (ticks) => {
        const { gets, events, refresh, unmount, unwatch, query } = open({ isWatched: true });
        await refresh();
        gets[1]!.reply.reject(refusal(status));
        for (let tick = 0; tick < ticks; tick += 1) await Promise.resolve();
        unwatch();
        unmount();
        await settle();
        expect(events.map((event) => (event as unknown[]).slice(0, 2))).toEqual([
          ['dọn kèm x1', status],
          ['nơi nghe', status],
        ]);
        expect([query(), gets.length]).toEqual([undefined, 2]);
      },
    );

    it('không nơi nào khai `watchDenial` mà còn khung đọc: không dọn, màn nhận lỗi, không tự GET lại', async () => {
      const { client, gets, events, refresh, result } = open({ isWatched: false });
      await refresh();
      gets[1]!.reply.reject(refusal(status));
      await settle();
      expect(events).toEqual([]);
      expect(result.current[0]).toMatchObject({ status: 'error', data: 'bản cũ' });
      expect(result.current[0]!.error).toMatchObject({ status });
      expect([client.getQueryData(KEY), gets.length]).toEqual(['bản cũ', 2]);
    });

    it('không nơi nào khai `watchDenial`, khung đọc gỡ trước khi mã nhận được: dọn kèm, bản cũ rời cache', async () => {
      const { gets, events, refresh, unmount, query } = open({ isWatched: false });
      await refresh();
      gets[1]!.reply.reject(refusal(status));
      unmount();
      await settle();
      expect(events).toEqual([
        ['dọn kèm x1', status, undefined, 'bản cũ'],
        ['nơi nghe', status, undefined, undefined],
      ]);
      expect([query(), gets.length]).toEqual([undefined, 2]);
    });

    it('phạm vi phiên đã đổi: không chặn, không dọn, không báo', async () => {
      const { client, session, gets, events, refresh } = open({ isWatched: true });
      await refresh();
      act(() => void session.bumpScopeGeneration());
      gets[1]!.reply.reject(refusal(status));
      await settle();
      expect([events, readDenial(client, HASH), client.getQueryData(KEY)]).toEqual([
        [],
        null,
        'bản cũ',
      ]);
    });

    it('đã có GET sau thay, trước khi mã nhận được: bỏ tin cũ, nhận bản mới', async () => {
      const { client, gets, events, refresh, answer, result } = open({ isWatched: true });
      await refresh();
      await act(async () => {
        gets[1]!.reply.reject(refusal(status));
        void client.refetchQueries({ queryKey: KEY });
        await Promise.resolve();
      });
      await settle();
      expect([events, readDenial(client, HASH), gets.length]).toEqual([[], null, 3]);
      await answer('bản mới');
      expect(result.current[0]!.data).toBe('bản mới');
    });

    it('lỗi thường mang `status` này: không chặn, không dọn, không báo, bản cũ còn nguyên', async () => {
      const { client, gets, events, refresh, result } = open({ isWatched: true });
      await refresh();
      gets[1]!.reply.reject(Object.assign(new Error('không phải máy chủ'), { status }));
      await settle();
      expect([events, readDenial(client, HASH)]).toEqual([[], null]);
      expect([client.getQueryData(KEY), result.current[0]!.data]).toEqual(['bản cũ', 'bản cũ']);
      expect(result.current[0]!.status).toBe('error');
    });
  });

  it('đang mất mạng: chờ có mạng mới gửi GET', async () => {
    onTestFinished(() => onlineManager.setOnline(true));
    onlineManager.setOnline(false);
    const { gets, answer, query, result } = open({ isWatched: true });
    await settle();
    expect([gets.length, query()?.state.fetchStatus]).toEqual([0, 'paused']);
    act(() => onlineManager.setOnline(true));
    await settle();
    expect(gets.length).toBe(1);
    await answer('bản mới');
    expect(result.current[0]!.data).toBe('bản mới');
  });

  it('mặc định của khóa khai `networkMode` khác thì giữ theo mặc định đó', async () => {
    onTestFinished(() => onlineManager.setOnline(true));
    onlineManager.setOnline(false);
    const client = createTestQueryClient();
    client.setQueryDefaults(KEY, { networkMode: 'always' });
    const get = vi.fn(() => Promise.resolve('bản mới'));
    const { result } = renderHook(
      () => useScopedQuery({ queryKey: KEY, ready: true, queryFn: get }),
      { wrapper: createFakeSession().createWrapper(client) },
    );
    await settle();
    expect([get.mock.calls.length, result.current.data]).toEqual([1, 'bản mới']);
  });

  describe('truy vấn Q0 bị thay đúng lúc bắt đầu làm mới, trước khi gửi', () => {
    /** Nơi nghe sự kiện `fetch` thay Q0 bằng Q1 một lần, Q1 tự gửi GET ngay trong đó. */
    async function replaceAtFetch() {
      const context = open({ isWatched: true });
      const { client, gets, answer, query } = context;
      await answer('bản cũ');
      const old = query()!;
      let isReplaced = false;
      const stop = client.getQueryCache().subscribe((event) => {
        if (event.type !== 'updated' || event.action.type !== 'fetch' || event.query !== old)
          return;
        if (isReplaced) return;
        isReplaced = true;
        evictQuery(client, old);
      });
      onTestFinished(stop);
      act(() => void client.refetchQueries({ queryKey: KEY }));
      const next = query()!;
      expect([isReplaced, next === old]).toEqual([true, false]);
      return { ...context, next, extra: () => gets.slice(2) };
    }

    it('Q0 rời cache mà nơi xem còn gắn vào nó: không gửi GET', async () => {
      const { client, gets, answer, query, result } = open({ isWatched: true });
      await answer('bản cũ');
      const old = query()!;
      const stop = client.getQueryCache().subscribe((event) => {
        if (event.type === 'updated' && event.action.type === 'fetch' && event.query === old) {
          client.getQueryCache().remove(old);
        }
      });
      onTestFinished(stop);
      act(() => {
        void old.observers[0]!.refetch();
        // Kiểm trước khi React dựng lại: nơi xem còn gắn vào truy vấn đã rời cache, và truy vấn đó không gửi gì.
        expect([query(), old.getObserversCount(), gets.length]).toEqual([undefined, 2, 1]);
      });
      await settle();
      expect(gets.length).toBe(2);
      await answer('bản mới');
      expect([gets.length, result.current[0]!.data]).toEqual([2, 'bản mới']);
    });

    it('chỉ GET của Q1 ra mạng, không hủy lượt của Q1, Q1 nhận bản mới', async () => {
      const { gets, next, result } = await replaceAtFetch();
      await settle();
      expect([gets.length, next.state.fetchStatus]).toEqual([2, 'fetching']);
      gets[1]!.reply.resolve('bản mới');
      await settle();
      expect([gets.length, result.current[0]!.data]).toEqual([2, 'bản mới']);
    });

    it.each([403, 404])('mọi GET khác của Q0 nhận %i: không khóa được Q1', async (status) => {
      const { client, gets, extra, events, next, result } = await replaceAtFetch();
      for (const { reply } of extra()) reply.reject(refusal(status));
      await settle();
      expect([events, readDenial(client, HASH), next.state.fetchStatus]).toEqual([
        [],
        null,
        'fetching',
      ]);
      gets[1]!.reply.resolve('bản mới');
      await settle();
      expect(result.current[0]!.data).toBe('bản mới');
    });

    it.each([403, 404])('Q1 nhận %i rồi bị hủy ngay: tin vẫn tới, 0 GET thêm', async (status) => {
      const { client, gets, events } = await replaceAtFetch();
      await act(async () => {
        gets[1]!.reply.reject(refusal(status));
        await client.cancelQueries({ queryKey: KEY });
      });
      await settle();
      expect(events).toEqual([
        ['dọn kèm x1', status, status, undefined],
        ['nơi nghe', status, status, undefined],
      ]);
      expect([readDenial(client, HASH)?.status, gets.length]).toEqual([status, 2]);
    });
  });
});
