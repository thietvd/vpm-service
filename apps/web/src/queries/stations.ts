import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { createStation, updateStation } from '@vpm/api-client';
import type { CreateStationInput, MeDto, StationDto, UpdateStationInput } from '@vpm/shared';
import { useCallback, useSyncExternalStore } from 'react';
import { http } from '../api/http';
import { useSession } from '../session/useSession';
import { listStationsPrefix } from './org';

export const STATION_INVALIDATION_KEYS = [
  listStationsPrefix(),
  ['org', 'listCandidates'],
  ['org', 'listUsers'],
  ['org', 'getUser'],
  ['teams'],
  ['equipment'],
  ['sla'],
  ['audit'],
] as const;

export function invalidateAfterStationWrite(queryClient: QueryClient): void {
  for (const queryKey of STATION_INVALIDATION_KEYS) {
    void queryClient.invalidateQueries({ queryKey });
  }
}

export type StationSyncState =
  | { phase: 'idle' }
  | { phase: 'writing' }
  | { phase: 'refreshing_session'; station: StationDto }
  | { phase: 'session_refresh_failed'; station: StationDto; error: unknown }
  | { phase: 'awaiting_tree_reload'; station: StationDto; writeCompletedAt: number };

const IDLE_SYNC_STATE: StationSyncState = { phase: 'idle' };

export type StationWriteResult =
  | { status: 'succeeded'; station: StationDto }
  | { status: 'error'; error: unknown }
  | { status: 'session_refresh_failed'; station: StationDto; error: unknown }
  | { status: 'stale' }
  | { status: 'busy' };

export type StationSessionRetryResult =
  | { status: 'succeeded' }
  | { status: 'session_refresh_failed'; error: unknown }
  | { status: 'stale' }
  | { status: 'busy' };

export interface StationMutationsState {
  isSaving: boolean;
  isRetryingSession: boolean;
  syncState: StationSyncState;
  create: (input: CreateStationInput) => Promise<StationWriteResult>;
  update: (id: number, input: UpdateStationInput) => Promise<StationWriteResult>;
  retrySessionRefresh: () => Promise<StationSessionRetryResult>;
  acknowledgeTreeReloaded: () => void;
}

const inFlightWrites = new Set<string>();
const inFlightSessionRetries = new Set<string>();
const scopeSyncStates = new Map<string, StationSyncState>();
const storeListeners = new Set<() => void>();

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

function acquireLock(set: Set<string>, key: string): boolean {
  if (set.has(key)) {
    return false;
  }
  set.add(key);
  notifyStoreListeners();
  return true;
}

function releaseLock(set: Set<string>, key: string): void {
  if (set.delete(key)) {
    notifyStoreListeners();
  }
}

function setScopeSyncState(key: string, next: StationSyncState): void {
  if (next.phase === 'idle') {
    if (scopeSyncStates.delete(key)) {
      notifyStoreListeners();
    }
    return;
  }
  scopeSyncStates.set(key, next);
  notifyStoreListeners();
}

function getScopeSyncState(key: string): StationSyncState {
  return scopeSyncStates.get(key) ?? IDLE_SYNC_STATE;
}

/** Clears module-level station sync state when the session scope ends. */
export function clearStationSyncState(): void {
  inFlightWrites.clear();
  inFlightSessionRetries.clear();
  scopeSyncStates.clear();
  notifyStoreListeners();
}

export function useStationMutations(): StationMutationsState {
  const { me, status, isLoggingOut, isRevalidating, can, getScopeGeneration, refreshSession } =
    useSession();
  const queryClient = useQueryClient();

  const userId = me?.id ?? null;
  const capturedScopeGen = getScopeGeneration();
  const scopeKey = `${userId ?? 'anon'}:${capturedScopeGen}`;

  const sessionReady =
    status === 'authenticated' &&
    me !== null &&
    !me.must_change_password &&
    !isLoggingOut &&
    !isRevalidating &&
    can('station.manage');

  const isSaving = useSyncExternalStore(
    subscribeStore,
    () => inFlightWrites.has(scopeKey),
    () => false,
  );

  const isRetryingSession = useSyncExternalStore(
    subscribeStore,
    () => inFlightSessionRetries.has(scopeKey),
    () => false,
  );

  const syncState = useSyncExternalStore(
    subscribeStore,
    () => (userId !== null ? getScopeSyncState(scopeKey) : IDLE_SYNC_STATE),
    () => IDLE_SYNC_STATE,
  );

  const executeWrite = useCallback(
    async (request: () => Promise<StationDto>): Promise<StationWriteResult> => {
      if (!sessionReady || getScopeGeneration() !== capturedScopeGen) {
        return { status: 'stale' };
      }
      if (!acquireLock(inFlightWrites, scopeKey)) {
        return { status: 'busy' };
      }

      setScopeSyncState(scopeKey, { phase: 'writing' });

      try {
        let saved: StationDto;
        try {
          saved = await request();
        } catch (error) {
          if (getScopeGeneration() !== capturedScopeGen) {
            setScopeSyncState(scopeKey, IDLE_SYNC_STATE);
            return { status: 'stale' };
          }
          setScopeSyncState(scopeKey, IDLE_SYNC_STATE);
          return { status: 'error', error };
        }

        const writeCompletedAt = Date.now();
        if (getScopeGeneration() !== capturedScopeGen) {
          setScopeSyncState(scopeKey, IDLE_SYNC_STATE);
          return { status: 'stale' };
        }

        setScopeSyncState(scopeKey, { phase: 'refreshing_session', station: saved });

        let refreshedMe: MeDto | null;
        try {
          refreshedMe = await refreshSession({ broadcast: true });
        } catch (error) {
          if (getScopeGeneration() !== capturedScopeGen) {
            setScopeSyncState(scopeKey, IDLE_SYNC_STATE);
            return { status: 'stale' };
          }
          setScopeSyncState(scopeKey, {
            phase: 'session_refresh_failed',
            station: saved,
            error,
          });
          return { status: 'session_refresh_failed', station: saved, error };
        }

        if (
          refreshedMe === null ||
          refreshedMe.must_change_password ||
          getScopeGeneration() !== capturedScopeGen
        ) {
          setScopeSyncState(scopeKey, IDLE_SYNC_STATE);
          return { status: 'stale' };
        }

        // Cancel any pre-write in-flight GET /stations so a stale snapshot can never win.
        await queryClient.cancelQueries({ queryKey: listStationsPrefix() });
        if (getScopeGeneration() !== capturedScopeGen) {
          setScopeSyncState(scopeKey, IDLE_SYNC_STATE);
          return { status: 'stale' };
        }

        setScopeSyncState(scopeKey, {
          phase: 'awaiting_tree_reload',
          station: saved,
          writeCompletedAt,
        });
        invalidateAfterStationWrite(queryClient);
        return { status: 'succeeded', station: saved };
      } finally {
        releaseLock(inFlightWrites, scopeKey);
      }
    },
    [sessionReady, getScopeGeneration, capturedScopeGen, scopeKey, refreshSession, queryClient],
  );

  const create = useCallback(
    (input: CreateStationInput) => executeWrite(() => createStation(http, input)),
    [executeWrite],
  );

  const update = useCallback(
    (id: number, input: UpdateStationInput) => executeWrite(() => updateStation(http, id, input)),
    [executeWrite],
  );

  const retrySessionRefresh = useCallback(async (): Promise<StationSessionRetryResult> => {
    if (!sessionReady || getScopeGeneration() !== capturedScopeGen) {
      return { status: 'stale' };
    }
    if (!acquireLock(inFlightSessionRetries, scopeKey)) {
      return { status: 'busy' };
    }

    const current = getScopeSyncState(scopeKey);
    const savedStation =
      current.phase === 'session_refresh_failed' || current.phase === 'refreshing_session'
        ? current.station
        : null;

    if (savedStation) {
      setScopeSyncState(scopeKey, { phase: 'refreshing_session', station: savedStation });
    }

    try {
      let refreshedMe: MeDto | null;
      try {
        refreshedMe = await refreshSession({ broadcast: true });
      } catch (error) {
        if (getScopeGeneration() !== capturedScopeGen) {
          setScopeSyncState(scopeKey, IDLE_SYNC_STATE);
          return { status: 'stale' };
        }
        if (savedStation) {
          setScopeSyncState(scopeKey, {
            phase: 'session_refresh_failed',
            station: savedStation,
            error,
          });
        }
        return { status: 'session_refresh_failed', error };
      }

      if (
        refreshedMe === null ||
        refreshedMe.must_change_password ||
        getScopeGeneration() !== capturedScopeGen
      ) {
        setScopeSyncState(scopeKey, IDLE_SYNC_STATE);
        return { status: 'stale' };
      }

      await queryClient.cancelQueries({ queryKey: listStationsPrefix() });
      if (getScopeGeneration() !== capturedScopeGen) {
        setScopeSyncState(scopeKey, IDLE_SYNC_STATE);
        return { status: 'stale' };
      }

      if (savedStation) {
        setScopeSyncState(scopeKey, {
          phase: 'awaiting_tree_reload',
          station: savedStation,
          writeCompletedAt: Date.now(),
        });
      } else {
        setScopeSyncState(scopeKey, IDLE_SYNC_STATE);
      }
      invalidateAfterStationWrite(queryClient);
      return { status: 'succeeded' };
    } finally {
      releaseLock(inFlightSessionRetries, scopeKey);
    }
  }, [sessionReady, getScopeGeneration, capturedScopeGen, scopeKey, refreshSession, queryClient]);

  const acknowledgeTreeReloaded = useCallback(() => {
    if (getScopeSyncState(scopeKey).phase === 'awaiting_tree_reload') {
      setScopeSyncState(scopeKey, IDLE_SYNC_STATE);
    }
  }, [scopeKey]);

  return {
    isSaving,
    isRetryingSession,
    syncState,
    create,
    update,
    retrySessionRefresh,
    acknowledgeTreeReloaded,
  };
}
