import type { UseQueryResult } from '@tanstack/react-query';
import {
  createCalendar,
  createSlaLevel,
  getSlaConfig,
  listCalendars,
  listSlaLevels,
  updateCalendar,
  updateHolidays,
  updateSlaConfig,
  updateSlaLevel,
  type CreateCalendarBody,
  type UpdateCalendarBody,
} from '@vpm/api-client';
import type {
  CreateSlaLevelInput,
  SlaConfigDto,
  SlaLevelDto,
  UpdateHolidaysInput,
  UpdateSlaConfigInput,
  UpdateSlaLevelInput,
  WorkCalendarDto,
} from '@vpm/shared';
import { useCallback } from 'react';
import { http } from '../api/http';
import { useSessionReady } from '../session/useSessionReady';
import { useScopedQuery } from './scoped-query';
import {
  acknowledgeScopedReload,
  retryScopedSessionRefresh,
  runScopedWrite,
  useScopedWrite,
  useScopedWriteState,
  type RetryScopedSessionRefreshResult,
  type ScopedSyncState,
  type ScopedWriteDeps,
  type ScopedWriteResult,
} from './scoped-write';

export const SLA_LEVEL_LOCK_ID = 'sla-levels' as const;
export const SLA_CALENDAR_LOCK_ID = 'sla-calendars' as const;
const NO_CUSTOMER_LOCK_ID = 'sla-config:none' as const;

export function slaConfigLockId(customerId: number): string {
  return `sla-config:${customerId}`;
}

export const SLA_CANCEL_KEYS = [['sla']] as const;
export const SLA_LEVEL_INVALIDATION_KEYS = [['sla'], ['equipment'], ['audit']] as const;
export const SLA_INVALIDATION_KEYS = [['sla'], ['audit']] as const;

export const slaKeys = {
  listSlaLevels: (userId: number | null) => ['sla', 'listSlaLevels', userId] as const,
  getSlaConfig: (userId: number | null, customerId: number | null) =>
    ['sla', 'getSlaConfig', userId, customerId] as const,
  listCalendars: (userId: number | null) => ['sla', 'listCalendars', userId] as const,
};

export function useListSlaLevels(enabled = true): UseQueryResult<SlaLevelDto[], Error> {
  const { ready, userId, isReadyNow } = useSessionReady({ permission: 'sla.manage' });

  return useScopedQuery<SlaLevelDto[]>({
    queryKey: slaKeys.listSlaLevels(userId),
    ready,
    isReadyNow,
    queryFn: (signal) => listSlaLevels(http, signal),
    enabled,
  });
}

export function useGetSlaConfig(
  customerId: number | null,
  enabled = true,
): UseQueryResult<SlaConfigDto, Error> {
  const { ready, userId, isReadyNow } = useSessionReady({ permission: 'sla.manage' });
  const hasValidId = customerId !== null && Number.isSafeInteger(customerId) && customerId >= 1;

  return useScopedQuery<SlaConfigDto>({
    queryKey: slaKeys.getSlaConfig(userId, customerId),
    ready,
    isReadyNow,
    queryFn: (signal) => getSlaConfig(http, customerId!, signal),
    enabled: enabled && hasValidId,
  });
}

export function useListCalendars(enabled = true): UseQueryResult<WorkCalendarDto[], Error> {
  const { ready, userId, isReadyNow } = useSessionReady({ permission: 'sla.manage' });

  return useScopedQuery<WorkCalendarDto[]>({
    queryKey: slaKeys.listCalendars(userId),
    ready,
    isReadyNow,
    queryFn: (signal) => listCalendars(http, signal),
    enabled,
  });
}

export interface CreateSlaLevelMutationInput {
  input: CreateSlaLevelInput;
  expectedScope: number;
}

export interface UpdateSlaLevelMutationInput {
  id: number;
  input: UpdateSlaLevelInput;
  expectedScope: number;
}

export interface SlaLevelMutationsHandle {
  deps: ScopedWriteDeps;
  scopeGenAtRender: number;
  syncState: ScopedSyncState;
  create: (params: CreateSlaLevelMutationInput) => Promise<ScopedWriteResult<SlaLevelDto>>;
  update: (params: UpdateSlaLevelMutationInput) => Promise<ScopedWriteResult<SlaLevelDto>>;
  retrySessionRefresh: (expectedScope: number) => Promise<RetryScopedSessionRefreshResult>;
  acknowledgeReload: (expectedScope: number) => void;
}

export function useSlaLevelMutations(): SlaLevelMutationsHandle {
  const { userId, isReadyNow } = useSessionReady({ permission: 'sla.manage' });
  const { deps, scopeGenAtRender } = useScopedWrite();
  const syncState = useScopedWriteState(userId, scopeGenAtRender, SLA_LEVEL_LOCK_ID);

  const create = useCallback(
    async ({
      input,
      expectedScope,
    }: CreateSlaLevelMutationInput): Promise<ScopedWriteResult<SlaLevelDto>> => {
      const result = await runScopedWrite<SlaLevelDto>(deps, {
        ready: isReadyNow(),
        userId,
        expectedScope,
        lockId: SLA_LEVEL_LOCK_ID,
        cancelKeys: SLA_CANCEL_KEYS,
        invalidateKeys: SLA_LEVEL_INVALIDATION_KEYS,
        refreshSession: 'never',
        request: () => createSlaLevel(http, input),
      });
      if (deps.getScopeGeneration() !== expectedScope) {
        return { status: 'stale' };
      }
      return result;
    },
    [deps, isReadyNow, userId],
  );

  const update = useCallback(
    async ({
      id,
      input,
      expectedScope,
    }: UpdateSlaLevelMutationInput): Promise<ScopedWriteResult<SlaLevelDto>> => {
      const result = await runScopedWrite<SlaLevelDto>(deps, {
        ready: isReadyNow(),
        userId,
        expectedScope,
        lockId: SLA_LEVEL_LOCK_ID,
        cancelKeys: SLA_CANCEL_KEYS,
        invalidateKeys: SLA_LEVEL_INVALIDATION_KEYS,
        refreshSession: 'never',
        request: () => updateSlaLevel(http, id, input),
      });
      if (deps.getScopeGeneration() !== expectedScope) {
        return { status: 'stale' };
      }
      return result;
    },
    [deps, isReadyNow, userId],
  );

  const retrySessionRefresh = useCallback(
    async (expectedScope: number): Promise<RetryScopedSessionRefreshResult> => {
      const result = await retryScopedSessionRefresh(deps, {
        ready: isReadyNow(),
        userId,
        expectedScope,
        lockId: SLA_LEVEL_LOCK_ID,
        cancelKeys: SLA_CANCEL_KEYS,
        invalidateKeys: SLA_LEVEL_INVALIDATION_KEYS,
      });
      if (deps.getScopeGeneration() !== expectedScope) {
        return { status: 'stale' };
      }
      return result;
    },
    [deps, isReadyNow, userId],
  );

  const acknowledgeReload = useCallback(
    (expectedScope: number) => {
      acknowledgeScopedReload(userId, expectedScope, SLA_LEVEL_LOCK_ID);
    },
    [userId],
  );

  return {
    deps,
    scopeGenAtRender,
    syncState,
    create,
    update,
    retrySessionRefresh,
    acknowledgeReload,
  };
}

export interface UpdateSlaConfigMutationInput {
  customerId: number;
  input: UpdateSlaConfigInput;
  expectedScope: number;
}

export interface SlaConfigMutationHandle {
  deps: ScopedWriteDeps;
  scopeGenAtRender: number;
  syncState: ScopedSyncState;
  update: (params: UpdateSlaConfigMutationInput) => Promise<ScopedWriteResult<SlaConfigDto>>;
  retrySessionRefresh: (expectedScope: number) => Promise<RetryScopedSessionRefreshResult>;
  acknowledgeReload: (expectedScope: number) => void;
}

export function useSlaConfigMutation(customerId: number | null): SlaConfigMutationHandle {
  const { userId, isReadyNow } = useSessionReady({ permission: 'sla.manage' });
  const { deps, scopeGenAtRender } = useScopedWrite();
  const activeLockId = customerId !== null ? slaConfigLockId(customerId) : NO_CUSTOMER_LOCK_ID;
  const syncState = useScopedWriteState(userId, scopeGenAtRender, activeLockId);

  const update = useCallback(
    async ({
      customerId: targetCustomerId,
      input,
      expectedScope,
    }: UpdateSlaConfigMutationInput): Promise<ScopedWriteResult<SlaConfigDto>> => {
      const result = await runScopedWrite<SlaConfigDto>(deps, {
        ready: isReadyNow(),
        userId,
        expectedScope,
        lockId: slaConfigLockId(targetCustomerId),
        cancelKeys: SLA_CANCEL_KEYS,
        invalidateKeys: SLA_INVALIDATION_KEYS,
        refreshSession: 'never',
        request: () => updateSlaConfig(http, targetCustomerId, input),
      });
      if (deps.getScopeGeneration() !== expectedScope) {
        return { status: 'stale' };
      }
      return result;
    },
    [deps, isReadyNow, userId],
  );

  const retrySessionRefresh = useCallback(
    async (expectedScope: number): Promise<RetryScopedSessionRefreshResult> => {
      if (customerId === null) {
        return { status: 'stale' };
      }
      const result = await retryScopedSessionRefresh(deps, {
        ready: isReadyNow(),
        userId,
        expectedScope,
        lockId: slaConfigLockId(customerId),
        cancelKeys: SLA_CANCEL_KEYS,
        invalidateKeys: SLA_INVALIDATION_KEYS,
      });
      if (deps.getScopeGeneration() !== expectedScope) {
        return { status: 'stale' };
      }
      return result;
    },
    [customerId, deps, isReadyNow, userId],
  );

  const acknowledgeReload = useCallback(
    (expectedScope: number) => {
      if (customerId !== null) {
        acknowledgeScopedReload(userId, expectedScope, slaConfigLockId(customerId));
      }
    },
    [customerId, userId],
  );

  return {
    deps,
    scopeGenAtRender,
    syncState,
    update,
    retrySessionRefresh,
    acknowledgeReload,
  };
}

export interface CreateCalendarMutationInput {
  input: CreateCalendarBody;
  expectedScope: number;
}

export interface UpdateCalendarMutationInput {
  id: number;
  input: UpdateCalendarBody;
  expectedScope: number;
}

export interface UpdateHolidaysMutationInput {
  input: UpdateHolidaysInput;
  expectedScope: number;
}

export interface CalendarMutationsHandle {
  deps: ScopedWriteDeps;
  scopeGenAtRender: number;
  syncState: ScopedSyncState;
  create: (params: CreateCalendarMutationInput) => Promise<ScopedWriteResult<WorkCalendarDto>>;
  update: (params: UpdateCalendarMutationInput) => Promise<ScopedWriteResult<WorkCalendarDto>>;
  updateHolidays: (
    params: UpdateHolidaysMutationInput,
  ) => Promise<ScopedWriteResult<WorkCalendarDto>>;
  retrySessionRefresh: (expectedScope: number) => Promise<RetryScopedSessionRefreshResult>;
  acknowledgeReload: (expectedScope: number) => void;
}

export function useCalendarMutations(): CalendarMutationsHandle {
  const { userId, isReadyNow } = useSessionReady({ permission: 'sla.manage' });
  const { deps, scopeGenAtRender } = useScopedWrite();
  const syncState = useScopedWriteState(userId, scopeGenAtRender, SLA_CALENDAR_LOCK_ID);

  const create = useCallback(
    async ({
      input,
      expectedScope,
    }: CreateCalendarMutationInput): Promise<ScopedWriteResult<WorkCalendarDto>> => {
      const result = await runScopedWrite<WorkCalendarDto>(deps, {
        ready: isReadyNow(),
        userId,
        expectedScope,
        lockId: SLA_CALENDAR_LOCK_ID,
        cancelKeys: SLA_CANCEL_KEYS,
        invalidateKeys: SLA_INVALIDATION_KEYS,
        refreshSession: 'never',
        request: () => createCalendar(http, input),
      });
      if (deps.getScopeGeneration() !== expectedScope) {
        return { status: 'stale' };
      }
      return result;
    },
    [deps, isReadyNow, userId],
  );

  const update = useCallback(
    async ({
      id,
      input,
      expectedScope,
    }: UpdateCalendarMutationInput): Promise<ScopedWriteResult<WorkCalendarDto>> => {
      const result = await runScopedWrite<WorkCalendarDto>(deps, {
        ready: isReadyNow(),
        userId,
        expectedScope,
        lockId: SLA_CALENDAR_LOCK_ID,
        cancelKeys: SLA_CANCEL_KEYS,
        invalidateKeys: SLA_INVALIDATION_KEYS,
        refreshSession: 'never',
        request: () => updateCalendar(http, id, input),
      });
      if (deps.getScopeGeneration() !== expectedScope) {
        return { status: 'stale' };
      }
      return result;
    },
    [deps, isReadyNow, userId],
  );

  const updateHolidaysAction = useCallback(
    async ({
      input,
      expectedScope,
    }: UpdateHolidaysMutationInput): Promise<ScopedWriteResult<WorkCalendarDto>> => {
      const result = await runScopedWrite<WorkCalendarDto>(deps, {
        ready: isReadyNow(),
        userId,
        expectedScope,
        lockId: SLA_CALENDAR_LOCK_ID,
        cancelKeys: SLA_CANCEL_KEYS,
        invalidateKeys: SLA_INVALIDATION_KEYS,
        refreshSession: 'never',
        request: () => updateHolidays(http, input),
      });
      if (deps.getScopeGeneration() !== expectedScope) {
        return { status: 'stale' };
      }
      return result;
    },
    [deps, isReadyNow, userId],
  );

  const retrySessionRefresh = useCallback(
    async (expectedScope: number): Promise<RetryScopedSessionRefreshResult> => {
      const result = await retryScopedSessionRefresh(deps, {
        ready: isReadyNow(),
        userId,
        expectedScope,
        lockId: SLA_CALENDAR_LOCK_ID,
        cancelKeys: SLA_CANCEL_KEYS,
        invalidateKeys: SLA_INVALIDATION_KEYS,
      });
      if (deps.getScopeGeneration() !== expectedScope) {
        return { status: 'stale' };
      }
      return result;
    },
    [deps, isReadyNow, userId],
  );

  const acknowledgeReload = useCallback(
    (expectedScope: number) => {
      acknowledgeScopedReload(userId, expectedScope, SLA_CALENDAR_LOCK_ID);
    },
    [userId],
  );

  return {
    deps,
    scopeGenAtRender,
    syncState,
    create,
    update,
    updateHolidays: updateHolidaysAction,
    retrySessionRefresh,
    acknowledgeReload,
  };
}
