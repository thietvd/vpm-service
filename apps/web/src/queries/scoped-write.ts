import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { MeDto } from '@vpm/shared';
import { useMemo, useSyncExternalStore } from 'react';
import { useSession } from '../session/useSession';
import { isLiveSessionReady } from '../session/useSessionReady';

export type ScopedSyncPhase =
  'idle' | 'writing' | 'refreshing_session' | 'session_refresh_failed' | 'awaiting_reload';

export type ScopedSyncState =
  | { phase: 'idle' }
  | { phase: 'writing' }
  | { phase: 'refreshing_session' }
  | { phase: 'session_refresh_failed' }
  | { phase: 'awaiting_reload'; writeCompletedAt: number };

export interface ScopedWriteDeps {
  queryClient: QueryClient;
  getScopeGeneration: () => number;
  isSessionReady: () => boolean;
  refreshSession: () => Promise<MeDto | null>;
}

export interface ScopedWriteContext {
  assertScope: () => void;
}

export interface ScopedWriteOptions<T> {
  ready: boolean;
  userId: number | null;
  expectedScope: number;
  lockId?: string;
  request: (ctx: ScopedWriteContext) => Promise<T>;
  refreshSession?: 'never' | 'always' | ((data: T) => boolean);
  cancelKeys: readonly (readonly unknown[])[];
  invalidateKeys: readonly (readonly unknown[])[];
}

export type ScopedWriteResult<T> =
  | { status: 'succeeded'; data: T; writeCompletedAt: number }
  | { status: 'error'; error: unknown }
  | { status: 'session_refresh_failed'; data: T; error: unknown }
  | { status: 'stale' }
  | { status: 'busy' };

export interface RetryScopedSessionRefreshOptions {
  ready: boolean;
  userId: number | null;
  expectedScope: number;
  lockId: string;
  cancelKeys: readonly (readonly unknown[])[];
  invalidateKeys: readonly (readonly unknown[])[];
}

export type RetryScopedSessionRefreshResult =
  | { status: 'succeeded' }
  | { status: 'session_refresh_failed'; error: unknown }
  | { status: 'stale' }
  | { status: 'busy' };

export class StaleScopeError extends Error {
  constructor() {
    super('StaleScopeError');
    this.name = 'StaleScopeError';
  }
}

/**
 * Lệnh hỏng sau khi phạm vi đã đổi cũng là kết quả quá phạm vi: nơi gọi nhận lỗi gốc thì có thể đọc lại
 * bằng khóa của phạm vi cũ. Còn đúng phạm vi thì trả nguyên lỗi.
 */
export function rejectStaleError<TVariables, TData>(
  getScopeGeneration: () => number,
  mutationFn: (variables: TVariables) => Promise<TData>,
): (variables: TVariables) => Promise<TData> {
  return async (variables) => {
    const scopeAtSend = getScopeGeneration();
    try {
      return await mutationFn(variables);
    } catch (error) {
      if (scopeAtSend !== getScopeGeneration()) throw new StaleScopeError();
      throw error;
    }
  };
}

const IDLE_SYNC_STATE: ScopedSyncState = { phase: 'idle' };

const activeLocks = new Map<string, symbol>();
const syncStates = new Map<string, ScopedSyncState>();
const storeListeners = new Set<() => void>();
let storeEpoch = 0;

function makeLockKey(userId: number | null, expectedScope: number, lockId: string): string {
  return `${userId}:${expectedScope}:${lockId}`;
}

function notifyStoreListeners(): void {
  for (const listener of storeListeners) {
    listener();
  }
}

function subscribeStore(listener: () => void): () => void {
  storeListeners.add(listener);
  return () => {
    storeListeners.delete(listener);
  };
}

function getSyncState(lockKey: string): ScopedSyncState {
  return syncStates.get(lockKey) ?? IDLE_SYNC_STATE;
}

function setSyncState(lockKey: string, next: ScopedSyncState): void {
  if (next.phase === 'idle') {
    if (syncStates.delete(lockKey)) {
      notifyStoreListeners();
    }
    return;
  }
  syncStates.set(lockKey, next);
  notifyStoreListeners();
}

export function clearScopedWriteState(): void {
  storeEpoch += 1;
  const hadAny = activeLocks.size > 0 || syncStates.size > 0;
  activeLocks.clear();
  syncStates.clear();
  if (hadAny) {
    notifyStoreListeners();
  }
}

export function acknowledgeScopedReload(
  userId: number | null,
  expectedScope: number,
  lockId: string,
): void {
  const lockKey = makeLockKey(userId, expectedScope, lockId);
  if (getSyncState(lockKey).phase === 'awaiting_reload') {
    setSyncState(lockKey, IDLE_SYNC_STATE);
  }
}

export function useScopedWriteState(
  userId: number | null,
  expectedScope: number,
  lockId: string,
): ScopedSyncState {
  const lockKey = makeLockKey(userId, expectedScope, lockId);
  return useSyncExternalStore(
    subscribeStore,
    () => (userId !== null ? getSyncState(lockKey) : IDLE_SYNC_STATE),
    () => IDLE_SYNC_STATE,
  );
}

export function useScopedWrite(): { deps: ScopedWriteDeps; scopeGenAtRender: number } {
  const queryClient = useQueryClient();
  const { getScopeGeneration, getLiveSession, refreshSession } = useSession();
  const scopeGenAtRender = getScopeGeneration();

  const deps = useMemo<ScopedWriteDeps>(
    () => ({
      queryClient,
      getScopeGeneration,
      isSessionReady: () => isLiveSessionReady(getLiveSession()),
      refreshSession: () => refreshSession({ broadcast: true }),
    }),
    [queryClient, getScopeGeneration, getLiveSession, refreshSession],
  );

  return { deps, scopeGenAtRender };
}

async function cancelKeysSequentially(
  deps: ScopedWriteDeps,
  expectedScope: number,
  expectedStoreEpoch: number,
  cancelKeys: readonly (readonly unknown[])[],
): Promise<boolean> {
  if (deps.getScopeGeneration() !== expectedScope || expectedStoreEpoch !== storeEpoch) {
    return false;
  }
  for (const queryKey of cancelKeys) {
    await deps.queryClient.cancelQueries({ queryKey });
    if (deps.getScopeGeneration() !== expectedScope || expectedStoreEpoch !== storeEpoch) {
      return false;
    }
  }
  return true;
}

interface SessionRefreshTailOptions {
  expectedScope: number;
  expectedStoreEpoch: number;
  cancelKeys: readonly (readonly unknown[])[];
  invalidateKeys: readonly (readonly unknown[])[];
  writeCompletedAt?: number;
  onPhase: (phase: Exclude<ScopedSyncPhase, 'writing'>, at?: number) => void;
}

type SessionRefreshTailResult =
  | { status: 'succeeded'; at: number }
  | { status: 'session_refresh_failed'; error: unknown }
  | { status: 'stale' };

async function runSessionRefreshTail(
  deps: ScopedWriteDeps,
  opts: SessionRefreshTailOptions,
): Promise<SessionRefreshTailResult> {
  const { expectedScope, expectedStoreEpoch, cancelKeys, invalidateKeys, onPhase } = opts;
  const isScopeCurrent = () =>
    deps.getScopeGeneration() === expectedScope && expectedStoreEpoch === storeEpoch;

  onPhase('refreshing_session');

  if (!deps.isSessionReady() || !isScopeCurrent()) {
    onPhase('idle');
    return { status: 'stale' };
  }

  let refreshedMe: MeDto | null;
  try {
    refreshedMe = await deps.refreshSession();
  } catch (error) {
    if (!isScopeCurrent()) {
      onPhase('idle');
      return { status: 'stale' };
    }
    onPhase('session_refresh_failed');
    return { status: 'session_refresh_failed', error };
  }

  if (refreshedMe === null || refreshedMe.must_change_password || !isScopeCurrent()) {
    onPhase('idle');
    return { status: 'stale' };
  }

  const cancelledOk = await cancelKeysSequentially(
    deps,
    expectedScope,
    expectedStoreEpoch,
    cancelKeys,
  );
  if (!cancelledOk || !isScopeCurrent()) {
    onPhase('idle');
    return { status: 'stale' };
  }

  const at = opts.writeCompletedAt ?? Date.now();
  onPhase('awaiting_reload', at);

  for (const queryKey of invalidateKeys) {
    void deps.queryClient.invalidateQueries({ queryKey });
  }

  return { status: 'succeeded', at };
}

export async function runScopedWrite<T>(
  deps: ScopedWriteDeps,
  opts: ScopedWriteOptions<T>,
): Promise<ScopedWriteResult<T>> {
  const {
    ready,
    userId,
    expectedScope,
    lockId,
    request,
    refreshSession = 'never',
    cancelKeys,
    invalidateKeys,
  } = opts;

  const capturedStoreEpoch = storeEpoch;
  const isScopeCurrent = () =>
    deps.getScopeGeneration() === expectedScope && capturedStoreEpoch === storeEpoch;

  if (!ready || !deps.isSessionReady() || !isScopeCurrent()) {
    return { status: 'stale' };
  }

  const lockKey = lockId !== undefined ? makeLockKey(userId, expectedScope, lockId) : null;
  let lockToken: symbol | null = null;

  const setStateIfOwned = (next: ScopedSyncState) => {
    if (lockKey === null || capturedStoreEpoch !== storeEpoch) {
      return;
    }
    setSyncState(lockKey, next);
  };

  if (lockKey !== null) {
    if (activeLocks.has(lockKey) || getSyncState(lockKey).phase !== 'idle') {
      return { status: 'busy' };
    }
    lockToken = Symbol(lockKey);
    activeLocks.set(lockKey, lockToken);
    setSyncState(lockKey, { phase: 'writing' });
  }

  try {
    const ctx: ScopedWriteContext = {
      assertScope() {
        if (!isScopeCurrent() || !deps.isSessionReady()) {
          throw new StaleScopeError();
        }
      },
    };

    let data: T;
    try {
      data = await request(ctx);
    } catch (error) {
      setStateIfOwned(IDLE_SYNC_STATE);
      if (error instanceof StaleScopeError || !isScopeCurrent()) {
        return { status: 'stale' };
      }
      return { status: 'error', error };
    }

    const writeCompletedAt = Date.now();
    if (!isScopeCurrent()) {
      setStateIfOwned(IDLE_SYNC_STATE);
      return { status: 'stale' };
    }

    const shouldRefresh =
      refreshSession === 'always'
        ? true
        : typeof refreshSession === 'function'
          ? refreshSession(data)
          : false;

    if (shouldRefresh) {
      const tail = await runSessionRefreshTail(deps, {
        expectedScope,
        expectedStoreEpoch: capturedStoreEpoch,
        cancelKeys,
        invalidateKeys,
        writeCompletedAt,
        onPhase(phase, at) {
          if (phase === 'refreshing_session') {
            setStateIfOwned({ phase: 'refreshing_session' });
          } else if (phase === 'session_refresh_failed') {
            setStateIfOwned({ phase: 'session_refresh_failed' });
          } else if (phase === 'awaiting_reload') {
            setStateIfOwned({
              phase: 'awaiting_reload',
              writeCompletedAt: at ?? writeCompletedAt,
            });
          } else {
            setStateIfOwned(IDLE_SYNC_STATE);
          }
        },
      });

      if (tail.status === 'stale' || !isScopeCurrent()) {
        return { status: 'stale' };
      }
      if (tail.status === 'session_refresh_failed') {
        return { status: 'session_refresh_failed', data, error: tail.error };
      }
      return { status: 'succeeded', data, writeCompletedAt };
    }

    const cancelledOk = await cancelKeysSequentially(
      deps,
      expectedScope,
      capturedStoreEpoch,
      cancelKeys,
    );
    if (!cancelledOk || !isScopeCurrent()) {
      setStateIfOwned(IDLE_SYNC_STATE);
      return { status: 'stale' };
    }

    setStateIfOwned({ phase: 'awaiting_reload', writeCompletedAt });
    for (const queryKey of invalidateKeys) {
      void deps.queryClient.invalidateQueries({ queryKey });
    }
    return { status: 'succeeded', data, writeCompletedAt };
  } finally {
    if (lockKey !== null && lockToken !== null && activeLocks.get(lockKey) === lockToken) {
      activeLocks.delete(lockKey);
    }
  }
}

export async function retryScopedSessionRefresh(
  deps: ScopedWriteDeps,
  opts: RetryScopedSessionRefreshOptions,
): Promise<RetryScopedSessionRefreshResult> {
  const { ready, userId, expectedScope, lockId, cancelKeys, invalidateKeys } = opts;

  const capturedStoreEpoch = storeEpoch;
  const isScopeCurrent = () =>
    deps.getScopeGeneration() === expectedScope && capturedStoreEpoch === storeEpoch;

  if (!ready || !deps.isSessionReady() || !isScopeCurrent()) {
    return { status: 'stale' };
  }

  const lockKey = makeLockKey(userId, expectedScope, lockId);
  const currentPhase = getSyncState(lockKey).phase;

  if (currentPhase === 'idle') {
    return { status: 'stale' };
  }
  if (currentPhase !== 'session_refresh_failed') {
    return { status: 'busy' };
  }

  setSyncState(lockKey, { phase: 'refreshing_session' });

  const setStateIfOwned = (next: ScopedSyncState) => {
    if (capturedStoreEpoch !== storeEpoch) {
      return;
    }
    setSyncState(lockKey, next);
  };

  const tail = await runSessionRefreshTail(deps, {
    expectedScope,
    expectedStoreEpoch: capturedStoreEpoch,
    cancelKeys,
    invalidateKeys,
    onPhase(phase, at) {
      if (phase === 'refreshing_session') {
        return;
      }
      if (phase === 'session_refresh_failed') {
        setStateIfOwned({ phase: 'session_refresh_failed' });
      } else if (phase === 'awaiting_reload') {
        setStateIfOwned({
          phase: 'awaiting_reload',
          writeCompletedAt: at ?? Date.now(),
        });
      } else {
        setStateIfOwned(IDLE_SYNC_STATE);
      }
    },
  });

  if (tail.status === 'stale' || !isScopeCurrent()) {
    return { status: 'stale' };
  }
  if (tail.status === 'session_refresh_failed') {
    return { status: 'session_refresh_failed', error: tail.error };
  }
  return { status: 'succeeded' };
}
