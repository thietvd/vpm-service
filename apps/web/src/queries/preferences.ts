import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getPreference, upsertPreference } from '@vpm/api-client';
import { SCREEN_CODE_RE, type UserPreferenceDto } from '@vpm/shared';
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { useLocation } from 'react-router';
import { http } from '../api/http';
import { useSession } from '../session/useSession';

export type ListFilters = Record<string, string | boolean>;

export type ListPreferenceOptions = {
  screenCode: string;
  tableKey?: string;
  allowedColumns: readonly string[];
  allowedFilters: Readonly<Record<string, 'boolean' | readonly string[]>>;
  sourcesReady?: boolean;
};

export type ListPreferenceState = {
  columns: readonly string[];
  filters: ListFilters;
  isPending: boolean;
  isSaving: boolean;
  error: unknown;
  retry: () => void;
  save: (columns: readonly string[], filters: Record<string, unknown>) => Promise<void>;
  reset: () => Promise<void>;
};

export class PreferencesNotReadyError extends Error {
  constructor(message = 'Preferences are not ready for writing') {
    super(message);
    this.name = 'PreferencesNotReadyError';
  }
}

const Q5_BOOLEAN_FILTER_KEYS: ReadonlySet<string> = new Set([
  'active',
  'locked',
  'has_sla',
  'has_modules',
]);

const Q5_ENUM_FILTER_KEYS: ReadonlySet<string> = new Set([
  'role',
  'equipment_status',
  'service_status',
  'equipment_type',
  'equipment_line',
  'entity',
]);

// Multi-table screens where only one specific table owns screen-level Q5 filters (plan Task 6).
const TABLE_FILTER_OWNERS: Readonly<Record<string, string>> = {
  'AD-01': 'users',
};

const inFlightScreenSaves = new Set<string>();
const screenWriteEpochs = new Map<string, number>();
const lockListeners = new Set<() => void>();

function subscribeScreenLocks(listener: () => void): () => void {
  lockListeners.add(listener);
  return () => {
    lockListeners.delete(listener);
  };
}

function notifyScreenLocks(): void {
  for (const listener of [...lockListeners]) {
    listener();
  }
}

function acquireScreenLock(lockKey: string): boolean {
  if (inFlightScreenSaves.has(lockKey)) {
    return false;
  }
  inFlightScreenSaves.add(lockKey);
  notifyScreenLocks();
  return true;
}

function releaseScreenLock(lockKey: string): void {
  if (inFlightScreenSaves.delete(lockKey)) {
    notifyScreenLocks();
  }
}

function getScreenWriteEpoch(lockKey: string): number {
  return screenWriteEpochs.get(lockKey) ?? 0;
}

function bumpScreenWriteEpoch(lockKey: string): void {
  screenWriteEpochs.set(lockKey, getScreenWriteEpoch(lockKey) + 1);
}

function dedupeStrings(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

export function sanitizePreferenceFilters(
  rawFilters: unknown,
  allowedFilters: Readonly<Record<string, 'boolean' | readonly string[]>>,
): ListFilters {
  if (typeof rawFilters !== 'object' || rawFilters === null || Array.isArray(rawFilters)) {
    return {};
  }
  const source = rawFilters as Record<string, unknown>;
  const result: ListFilters = {};

  for (const [key, rule] of Object.entries(allowedFilters)) {
    if (!Object.prototype.hasOwnProperty.call(source, key)) {
      continue;
    }
    const value = source[key];
    if (rule === 'boolean') {
      if (Q5_BOOLEAN_FILTER_KEYS.has(key) && typeof value === 'boolean') {
        result[key] = value;
      }
    } else if (Q5_ENUM_FILTER_KEYS.has(key) && typeof value === 'string' && rule.includes(value)) {
      result[key] = value;
    }
  }

  return result;
}

function extractTableAllowedColumns(
  allowedColumns: readonly string[],
  tableKey: string | undefined,
): string[] {
  if (tableKey === undefined) {
    return dedupeStrings(allowedColumns);
  }
  const prefix = `${tableKey}.`;
  return dedupeStrings(
    allowedColumns
      .filter((col) => col.startsWith(prefix) && col.length > prefix.length)
      .map((col) => col.slice(prefix.length)),
  );
}

function resolveVisibleColumns(
  savedColumns: readonly string[] | null | undefined,
  allowedColumns: readonly string[],
  tableKey: string | undefined,
): string[] {
  const screenAllowedSet = new Set(allowedColumns);
  const tableAllowed = extractTableAllowedColumns(allowedColumns, tableKey);

  if (savedColumns == null || savedColumns.length === 0) {
    return tableAllowed;
  }

  if (tableKey === undefined) {
    const valid = dedupeStrings(savedColumns.filter((col) => screenAllowedSet.has(col)));
    return valid.length > 0 ? valid : tableAllowed;
  }

  const prefix = `${tableKey}.`;
  const valid = dedupeStrings(
    savedColumns
      .filter(
        (col) => screenAllowedSet.has(col) && col.startsWith(prefix) && col.length > prefix.length,
      )
      .map((col) => col.slice(prefix.length)),
  );
  return valid.length > 0 ? valid : tableAllowed;
}

function mergeColumnsForPut(
  cachedColumns: readonly string[] | null | undefined,
  nextTableColumns: readonly string[] | null,
  allowedColumns: readonly string[],
  tableKey: string | undefined,
): string[] {
  const screenAllowedSet = new Set(allowedColumns);

  if (tableKey === undefined) {
    if (nextTableColumns === null) {
      return [];
    }
    return dedupeStrings(nextTableColumns.filter((col) => screenAllowedSet.has(col)));
  }

  const prefix = `${tableKey}.`;
  const otherValid = dedupeStrings(
    (cachedColumns ?? []).filter((col) => screenAllowedSet.has(col) && !col.startsWith(prefix)),
  );

  if (nextTableColumns === null) {
    return otherValid;
  }

  const nextPrefixed = dedupeStrings(
    nextTableColumns
      .map((col) => `${prefix}${col}`)
      .filter((prefixed) => screenAllowedSet.has(prefixed)),
  );
  return dedupeStrings([...otherValid, ...nextPrefixed]);
}

function tableOwnsScreenFilters(screenCode: string, tableKey: string | undefined): boolean {
  if (tableKey === undefined) {
    return true;
  }
  const owner = TABLE_FILTER_OWNERS[screenCode];
  return owner === undefined || owner === tableKey;
}

export function useListPreferences({
  screenCode,
  tableKey,
  allowedColumns,
  allowedFilters,
  sourcesReady = true,
}: ListPreferenceOptions): ListPreferenceState {
  const { me, status, scopeSeq, isLoggingOut, isRevalidating, getScopeGeneration } = useSession();
  const queryClient = useQueryClient();
  const userId = me?.id ?? null;

  // Capture scope generation at render time so stale callbacks from an older scope always reject.
  const capturedScopeGen = getScopeGeneration();

  const sessionReady =
    status === 'authenticated' &&
    me !== null &&
    !me.must_change_password &&
    !isLoggingOut &&
    !isRevalidating;

  const validScreenCode = SCREEN_CODE_RE.test(screenCode);
  const queryKey = useMemo(
    () => ['preferences', 'getPreference', userId, screenCode] as const,
    [userId, screenCode],
  );
  const lockKey = `${userId ?? 'anon'}:${scopeSeq}:${screenCode}`;

  const query = useQuery<UserPreferenceDto, Error>({
    queryKey,
    queryFn: async ({ signal }) => {
      const expectedScope = getScopeGeneration();
      const expectedWriteEpoch = getScreenWriteEpoch(lockKey);
      const dto = await getPreference(http, { screen_code: screenCode }, signal);
      if (
        signal.aborted ||
        getScopeGeneration() !== expectedScope ||
        getScreenWriteEpoch(lockKey) !== expectedWriteEpoch
      ) {
        throw new DOMException('Aborted', 'AbortError');
      }
      return dto;
    },
    enabled: sessionReady && validScreenCode,
  });

  const isSaving = useSyncExternalStore(
    subscribeScreenLocks,
    () => inFlightScreenSaves.has(lockKey),
    () => false,
  );

  const columns = useMemo(
    () => resolveVisibleColumns(query.data?.columns_json, allowedColumns, tableKey),
    [query.data?.columns_json, allowedColumns, tableKey],
  );

  const filters = useMemo(
    () => (sourcesReady ? sanitizePreferenceFilters(query.data?.filters_json, allowedFilters) : {}),
    [sourcesReady, query.data?.filters_json, allowedFilters],
  );

  const retry = useCallback(() => {
    if (sessionReady && validScreenCode) {
      void query.refetch();
    }
  }, [query, sessionReady, validScreenCode]);

  const performWrite = useCallback(
    async (
      nextTableColumns: readonly string[] | null,
      nextRawFilters: Record<string, unknown> | null,
    ): Promise<void> => {
      if (
        !sessionReady ||
        !validScreenCode ||
        !sourcesReady ||
        getScopeGeneration() !== capturedScopeGen
      ) {
        throw new PreferencesNotReadyError();
      }
      if (query.isPending || query.isFetching || query.isError) {
        throw new PreferencesNotReadyError();
      }
      const cached = queryClient.getQueryData<UserPreferenceDto>(queryKey);
      if (!cached) {
        throw new PreferencesNotReadyError();
      }
      if (!acquireScreenLock(lockKey)) {
        throw new PreferencesNotReadyError('A preference save is already in progress');
      }

      try {
        const columnsJson = mergeColumnsForPut(
          cached.columns_json,
          nextTableColumns,
          allowedColumns,
          tableKey,
        );
        const ownsFilters = tableOwnsScreenFilters(screenCode, tableKey);
        const filtersJson = ownsFilters
          ? nextRawFilters === null
            ? {}
            : sanitizePreferenceFilters(nextRawFilters, allowedFilters)
          : sanitizePreferenceFilters(cached.filters_json, allowedFilters);

        const saved = await upsertPreference(http, {
          screen_code: screenCode,
          columns_json: columnsJson,
          filters_json: filtersJson,
        });

        if (getScopeGeneration() !== capturedScopeGen) {
          throw new PreferencesNotReadyError('Session scope changed during preference save');
        }

        // Cancel any competing in-flight GET for this screen before committing PUT result.
        bumpScreenWriteEpoch(lockKey);
        await queryClient.cancelQueries({ queryKey });

        if (getScopeGeneration() !== capturedScopeGen) {
          throw new PreferencesNotReadyError('Session scope changed during preference save');
        }

        queryClient.setQueryData<UserPreferenceDto>(queryKey, saved);
        void queryClient.invalidateQueries({ queryKey: ['preferences', 'getPreference'] });
        void queryClient.invalidateQueries({ queryKey: ['audit'] });
      } catch (err) {
        if (err instanceof PreferencesNotReadyError) {
          throw err;
        }
        if (getScopeGeneration() !== capturedScopeGen) {
          throw new PreferencesNotReadyError('Session scope changed during preference save');
        }
        throw err;
      } finally {
        releaseScreenLock(lockKey);
      }
    },
    [
      sessionReady,
      validScreenCode,
      sourcesReady,
      capturedScopeGen,
      getScopeGeneration,
      query.isPending,
      query.isFetching,
      query.isError,
      queryClient,
      queryKey,
      lockKey,
      allowedColumns,
      allowedFilters,
      screenCode,
      tableKey,
    ],
  );

  const save = useCallback(
    (nextColumns: readonly string[], nextFilters: Record<string, unknown>) =>
      performWrite(nextColumns, nextFilters),
    [performWrite],
  );

  const reset = useCallback(() => performWrite(null, null), [performWrite]);

  return {
    columns,
    filters,
    isPending: query.isPending || query.isFetching || !sourcesReady,
    isSaving,
    error: query.error ?? null,
    retry,
    save,
    reset,
  };
}

export function useListView<T>(screenCode: 'CU-01' | 'EQ-01'): {
  restored: T | undefined;
  remember: (view: T) => void;
} {
  const { me, scopeSeq, status, isLoggingOut, isRevalidating, getScopeGeneration } = useSession();
  const location = useLocation();
  const queryClient = useQueryClient();

  const userId = me?.id ?? null;
  const locationKey = location.key || 'default';
  const capturedScopeGen = getScopeGeneration();
  const sessionReady =
    status === 'authenticated' &&
    me !== null &&
    !me.must_change_password &&
    !isLoggingOut &&
    !isRevalidating;

  const viewKey = useMemo(
    () => ['preferences', 'view', userId, scopeSeq, screenCode, locationKey] as const,
    [userId, scopeSeq, screenCode, locationKey],
  );

  const restored = sessionReady ? queryClient.getQueryData<T>(viewKey) : undefined;

  const remember = useCallback(
    (view: T) => {
      if (!sessionReady || userId === null || getScopeGeneration() !== capturedScopeGen) {
        return;
      }
      queryClient.setQueryDefaults(['preferences', 'view'], { gcTime: Infinity });
      queryClient.setQueryData<T>(viewKey, view);
    },
    [sessionReady, userId, capturedScopeGen, getScopeGeneration, queryClient, viewKey],
  );

  return { restored, remember };
}
