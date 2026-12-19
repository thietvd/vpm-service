import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { createStation, updateStation } from '@vpm/api-client';
import type { CreateStationInput, MeDto, StationDto, UpdateStationInput } from '@vpm/shared';
import { useCallback, useSyncExternalStore } from 'react';
import { http } from '../api/http';
import { useSession } from '../session/useSession';

export const STATION_INVALIDATION_KEYS = [
  ['org', 'listStations'],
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
  create: (input: CreateStationInput) => Promise<StationWriteResult>;
  update: (id: number, input: UpdateStationInput) => Promise<StationWriteResult>;
  retrySessionRefresh: () => Promise<StationSessionRetryResult>;
}

const inFlightWrites = new Set<string>();
const inFlightSessionRetries = new Set<string>();
const lockListeners = new Set<() => void>();

function notifyLockListeners(): void {
  for (const listener of lockListeners) {
    listener();
  }
}

function subscribeLocks(listener: () => void): () => void {
  lockListeners.add(listener);
  return () => {
    lockListeners.delete(listener);
  };
}

function acquireLock(set: Set<string>, key: string): boolean {
  if (set.has(key)) {
    return false;
  }
  set.add(key);
  notifyLockListeners();
  return true;
}

function releaseLock(set: Set<string>, key: string): void {
  if (set.delete(key)) {
    notifyLockListeners();
  }
}

export function useStationMutations(): StationMutationsState {
  const {
    me,
    status,
    scopeSeq,
    isLoggingOut,
    isRevalidating,
    can,
    getScopeGeneration,
    refreshSession,
  } = useSession();
  const queryClient = useQueryClient();

  const userId = me?.id ?? null;
  const capturedScopeGen = getScopeGeneration();
  const lockKey = `${userId ?? 'anon'}:${scopeSeq}`;

  const sessionReady =
    status === 'authenticated' &&
    me !== null &&
    !me.must_change_password &&
    !isLoggingOut &&
    !isRevalidating &&
    can('station.manage');

  const isSaving = useSyncExternalStore(
    subscribeLocks,
    () => inFlightWrites.has(lockKey),
    () => false,
  );

  const isRetryingSession = useSyncExternalStore(
    subscribeLocks,
    () => inFlightSessionRetries.has(lockKey),
    () => false,
  );

  const executeWrite = useCallback(
    async (request: () => Promise<StationDto>): Promise<StationWriteResult> => {
      if (!sessionReady || getScopeGeneration() !== capturedScopeGen) {
        return { status: 'stale' };
      }
      if (!acquireLock(inFlightWrites, lockKey)) {
        return { status: 'busy' };
      }

      try {
        let saved: StationDto;
        try {
          saved = await request();
        } catch (error) {
          if (getScopeGeneration() !== capturedScopeGen) {
            return { status: 'stale' };
          }
          return { status: 'error', error };
        }

        if (getScopeGeneration() !== capturedScopeGen) {
          return { status: 'stale' };
        }

        let refreshedMe: MeDto | null;
        try {
          refreshedMe = await refreshSession({ broadcast: true });
        } catch (error) {
          if (getScopeGeneration() !== capturedScopeGen) {
            return { status: 'stale' };
          }
          return { status: 'session_refresh_failed', station: saved, error };
        }

        if (
          refreshedMe === null ||
          refreshedMe.must_change_password ||
          getScopeGeneration() !== capturedScopeGen
        ) {
          return { status: 'stale' };
        }

        invalidateAfterStationWrite(queryClient);
        return { status: 'succeeded', station: saved };
      } finally {
        releaseLock(inFlightWrites, lockKey);
      }
    },
    [sessionReady, getScopeGeneration, capturedScopeGen, lockKey, refreshSession, queryClient],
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
    if (!acquireLock(inFlightSessionRetries, lockKey)) {
      return { status: 'busy' };
    }

    try {
      let refreshedMe: MeDto | null;
      try {
        refreshedMe = await refreshSession({ broadcast: true });
      } catch (error) {
        if (getScopeGeneration() !== capturedScopeGen) {
          return { status: 'stale' };
        }
        return { status: 'session_refresh_failed', error };
      }

      if (
        refreshedMe === null ||
        refreshedMe.must_change_password ||
        getScopeGeneration() !== capturedScopeGen
      ) {
        return { status: 'stale' };
      }

      invalidateAfterStationWrite(queryClient);
      return { status: 'succeeded' };
    } finally {
      releaseLock(inFlightSessionRetries, lockKey);
    }
  }, [sessionReady, getScopeGeneration, capturedScopeGen, lockKey, refreshSession, queryClient]);

  return {
    isSaving,
    isRetryingSession,
    create,
    update,
    retrySessionRefresh,
  };
}
