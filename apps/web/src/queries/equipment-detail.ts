import { useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import {
  ApiRequestError,
  createEquipment,
  getEquipment,
  getEquipmentBiosPassword,
  getEquipmentLog,
  getEquipmentModules,
  getEquipmentTickets,
  updateEquipment,
  updateEquipmentContacts,
} from '@vpm/api-client';
import type {
  AuditLogDto,
  CreateEquipmentInput,
  EquipmentDetailDto,
  EquipmentModuleNodeDto,
  Page,
  PageQuery,
  Permission,
  UpdateEquipmentContactsInput,
  UpdateEquipmentInput,
} from '@vpm/shared';
import { useCallback } from 'react';
import { http } from '../api/http';
import { useSessionReady } from '../session/useSessionReady';
import type { CustomerWriteBase } from './customers';
import { useScopedQuery } from './scoped-query';
import {
  acknowledgeScopedReload,
  runScopedWrite,
  useScopedWrite,
  useScopedWriteState,
  type ScopedWriteResult,
} from './scoped-write';

export const EQUIPMENT_CREATE_LOCK_ID = 'equipment-create';

/**
 * Sửa máy và gắn liên hệ dùng chung khóa, vì hai hộp lấy bản gốc từ cùng một GET chi tiết: vừa đổi
 * khách mà chưa đọc lại thì hộp liên hệ vẫn còn khách cũ.
 */
export function equipmentLockId(id: number): string {
  return `equipment:${id}`;
}

export const EQUIPMENT_CANCEL_KEYS = [['equipment']] as const;

export const EQUIPMENT_INVALIDATION_KEYS = [['equipment'], ['audit']] as const;

export const equipmentDetailKeys = {
  getEquipment: (userId: number | null, id: number) =>
    ['equipment', 'getEquipment', userId, id] as const,
  getEquipmentModules: (userId: number | null, id: number) =>
    ['equipment', 'getEquipmentModules', userId, id] as const,
  getEquipmentTickets: (userId: number | null, id: number, query: PageQuery) =>
    ['equipment', 'getEquipmentTickets', userId, id, query] as const,
  getEquipmentLog: (userId: number | null, id: number, query: PageQuery) =>
    ['equipment', 'getEquipmentLog', userId, id, query] as const,
};

export function useGetEquipment(
  id: number,
  enabled = true,
): UseQueryResult<EquipmentDetailDto, Error> {
  const { ready, userId, isReadyNow } = useSessionReady({ permission: 'equipment.view' });
  return useScopedQuery<EquipmentDetailDto>({
    queryKey: equipmentDetailKeys.getEquipment(userId, id),
    ready,
    isReadyNow,
    queryFn: (signal) => getEquipment(http, id, signal),
    enabled,
  });
}

export function useGetEquipmentModules(
  id: number,
  enabled = true,
): UseQueryResult<EquipmentModuleNodeDto[], Error> {
  const { ready, userId, isReadyNow } = useSessionReady({ permission: 'equipment.view' });
  return useScopedQuery<EquipmentModuleNodeDto[]>({
    queryKey: equipmentDetailKeys.getEquipmentModules(userId, id),
    ready,
    isReadyNow,
    queryFn: (signal) => getEquipmentModules(http, id, signal),
    enabled,
  });
}

export function useGetEquipmentTickets(
  id: number,
  query: PageQuery,
  enabled = true,
): UseQueryResult<Page<never>, Error> {
  const { ready, userId, isReadyNow } = useSessionReady({ permission: 'equipment.view' });
  return useScopedQuery<Page<never>>({
    queryKey: equipmentDetailKeys.getEquipmentTickets(userId, id, query),
    ready,
    isReadyNow,
    queryFn: (signal) => getEquipmentTickets(http, id, query, signal),
    enabled,
  });
}

export function useGetEquipmentLog(
  id: number,
  query: PageQuery,
  enabled = true,
): UseQueryResult<Page<AuditLogDto>, Error> {
  const { ready, userId, isReadyNow } = useSessionReady({ permission: 'equipment.view' });
  return useScopedQuery<Page<AuditLogDto>>({
    queryKey: equipmentDetailKeys.getEquipmentLog(userId, id, query),
    ready,
    isReadyNow,
    queryFn: (signal) => getEquipmentLog(http, id, query, signal),
    enabled,
  });
}

export interface EquipmentCreateHandle extends CustomerWriteBase {
  create: (params: {
    input: CreateEquipmentInput;
    expectedScope: number;
  }) => Promise<ScopedWriteResult<EquipmentDetailDto>>;
}

export interface EquipmentUpdateHandle extends CustomerWriteBase {
  update: (params: {
    input: UpdateEquipmentInput;
    expectedScope: number;
  }) => Promise<ScopedWriteResult<EquipmentDetailDto>>;
}

export interface EquipmentContactsUpdateHandle extends CustomerWriteBase {
  /** Trả `base` kèm liên hệ mới, chỉ để thông báo nêu được S/N. Không ghi vào cache. */
  update: (params: {
    base: EquipmentDetailDto;
    input: UpdateEquipmentContactsInput;
    expectedScope: number;
  }) => Promise<ScopedWriteResult<EquipmentDetailDto>>;
}

/** Phần chung của ba hook ghi, như `useCustomerWrite`: chỉ khác khóa ghi và quyền. */
function useEquipmentWrite(
  lockId: string,
  permission: Permission,
): CustomerWriteBase & {
  write: <T>(expectedScope: number, request: () => Promise<T>) => Promise<ScopedWriteResult<T>>;
} {
  const { userId, isReadyNow } = useSessionReady({ permission });
  const { deps, scopeGenAtRender } = useScopedWrite();
  const syncState = useScopedWriteState(userId, scopeGenAtRender, lockId);

  const write = useCallback(
    async <T>(expectedScope: number, request: () => Promise<T>): Promise<ScopedWriteResult<T>> => {
      const result = await runScopedWrite<T>(deps, {
        ready: isReadyNow(),
        userId,
        expectedScope,
        lockId,
        cancelKeys: EQUIPMENT_CANCEL_KEYS,
        invalidateKeys: EQUIPMENT_INVALIDATION_KEYS,
        refreshSession: 'never',
        request,
      });
      if (deps.getScopeGeneration() !== expectedScope) {
        return { status: 'stale' };
      }
      return result;
    },
    [deps, isReadyNow, userId, lockId],
  );

  const acknowledgeReload = useCallback(
    (expectedScope: number) => {
      acknowledgeScopedReload(userId, expectedScope, lockId);
    },
    [userId, lockId],
  );

  return { deps, scopeGenAtRender, syncState, acknowledgeReload, write };
}

/**
 * 403, 404 có thể là máy đã ra ngoài phạm vi: đọc lại chi tiết để màn biết mà đóng. 409 thì không,
 * vì `useRecordModal` đã đọc lại.
 */
function useDetailReload(id: number): (error: unknown, otherCodes?: readonly string[]) => void {
  const queryClient = useQueryClient();
  const { userId } = useSessionReady();
  return useCallback(
    (error, otherCodes = []) => {
      if (
        error instanceof ApiRequestError &&
        (error.status === 403 || error.status === 404 || otherCodes.includes(error.code))
      ) {
        void queryClient.invalidateQueries({
          queryKey: equipmentDetailKeys.getEquipment(userId, id),
          exact: true,
        });
      }
    },
    [queryClient, userId, id],
  );
}

/** Người khác vừa gắn liên hệ: phải đọc lại để khối liên hệ hiện ra, vì `version` không đổi. */
const UPDATE_RELOAD_CODES = ['EQUIPMENT_HAS_CONTACTS'] as const;

export function useEquipmentCreate(): EquipmentCreateHandle {
  const { write, ...base } = useEquipmentWrite(EQUIPMENT_CREATE_LOCK_ID, 'equipment.manage');

  const create = useCallback<EquipmentCreateHandle['create']>(
    ({ input, expectedScope }) => write(expectedScope, () => createEquipment(http, input)),
    [write],
  );

  return { ...base, create };
}

export function useEquipmentUpdate(id: number): EquipmentUpdateHandle {
  const { write, ...base } = useEquipmentWrite(equipmentLockId(id), 'equipment.manage');
  const reloadDetail = useDetailReload(id);

  const update = useCallback<EquipmentUpdateHandle['update']>(
    async ({ input, expectedScope }) => {
      const result = await write(expectedScope, () => updateEquipment(http, id, input));
      if (result.status === 'error') {
        reloadDetail(result.error, UPDATE_RELOAD_CODES);
      }
      return result;
    },
    [write, reloadDetail, id],
  );

  return { ...base, update };
}

export function useEquipmentContactsUpdate(id: number): EquipmentContactsUpdateHandle {
  const { write, ...base } = useEquipmentWrite(equipmentLockId(id), 'contact.manage');
  const reloadDetail = useDetailReload(id);

  const update = useCallback<EquipmentContactsUpdateHandle['update']>(
    async ({ base: opened, input, expectedScope }) => {
      const result = await write(expectedScope, async () => ({
        ...opened,
        contacts: await updateEquipmentContacts(http, id, input),
      }));
      if (result.status === 'error') {
        reloadDetail(result.error);
      }
      return result;
    },
    [write, reloadDetail, id],
  );

  return { ...base, update };
}

export type BiosReadResult =
  | { status: 'succeeded'; biosPassword: string | null }
  | { status: 'error'; error: unknown }
  | { status: 'stale' };

/**
 * Không dùng `useQuery`, `useMutation`, và lõi ghi chỉ nhận `null`, để mật khẩu không vào cache nào.
 * Vẫn đi qua lõi ghi vì mỗi lần đọc máy chủ ghi một dòng nhật ký.
 */
export function useReadBiosPassword(id: number): {
  scopeGenAtRender: number;
  read: (params: { expectedScope: number }) => Promise<BiosReadResult>;
} {
  const { userId, isReadyNow } = useSessionReady({ permission: 'equipment.view_sensitive' });
  const { deps, scopeGenAtRender } = useScopedWrite();
  const reloadDetail = useDetailReload(id);

  const read = useCallback(
    async ({ expectedScope }: { expectedScope: number }): Promise<BiosReadResult> => {
      let biosPassword: string | null = null;
      const result = await runScopedWrite<null>(deps, {
        ready: isReadyNow(),
        userId,
        expectedScope,
        cancelKeys: EQUIPMENT_CANCEL_KEYS,
        invalidateKeys: EQUIPMENT_INVALIDATION_KEYS,
        refreshSession: 'never',
        request: async () => {
          const response = await getEquipmentBiosPassword(http, id);
          biosPassword = response.bios_password;
          return null;
        },
      });
      if (deps.getScopeGeneration() !== expectedScope) {
        return { status: 'stale' };
      }
      if (result.status === 'error') {
        reloadDetail(result.error);
        return { status: 'error', error: result.error };
      }
      // Không khóa, không đọc lại phiên, nên `busy` và `session_refresh_failed` không xảy ra.
      return result.status === 'succeeded'
        ? { status: 'succeeded', biosPassword }
        : { status: 'stale' };
    },
    [deps, isReadyNow, userId, id, reloadDetail],
  );

  return { scopeGenAtRender, read };
}
