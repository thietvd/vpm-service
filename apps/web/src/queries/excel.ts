import {
  ApiRequestError,
  importContacts,
  importEquipment,
  importModules,
  type ImportKind,
} from '@vpm/api-client';
import type { ExcelImportMode, ImportResult } from '@vpm/shared';
import { useCallback } from 'react';
import { http } from '../api/http';
import { useSessionReady } from '../session/useSessionReady';
import {
  acknowledgeScopedReload,
  runScopedWrite,
  useScopedWrite,
  useScopedWriteState,
  type ScopedSyncState,
  type ScopedWriteResult,
} from './scoped-write';

export const IMPORT_LOCK_ID = 'equipment-import' as const;

export const IMPORT_CANCEL_KEYS = [['equipment'], ['customers'], ['audit']] as const;

export const IMPORT_INVALIDATION_KEYS = [['equipment'], ['customers'], ['audit']] as const;

export interface ImportRequest {
  kind: ImportKind;
  /** Bản chép trong bộ nhớ, không phải `File` gốc trên đĩa. */
  file: Blob;
  fileName: string;
  mode: ExcelImportMode;
  /** Chỉ có nghĩa khi `kind` là `equipment`. */
  createMissingBranches: boolean;
}

export type DryRunResult =
  | { status: 'succeeded'; data: ImportResult }
  | { status: 'error'; error: unknown }
  | { status: 'stale' };

export interface EquipmentImportHandle {
  scopeGenAtRender: number;
  syncState: ScopedSyncState;
  /** Không ghi gì, nên không khóa, không làm mới cache. */
  dryRun: (params: {
    request: ImportRequest;
    expectedScope: number;
    signal: AbortSignal;
  }) => Promise<DryRunResult>;
  /** Không nhận `signal`: hủy ở trình duyệt không làm máy chủ dừng ghi. */
  commit: (params: {
    request: ImportRequest;
    expectedScope: number;
  }) => Promise<ScopedWriteResult<ImportResult>>;
  acknowledge: (expectedScope: number) => void;
}

/** Chỉ mã 4xx mới chắc chắn là chưa ghi. Mất mạng, 5xx, thân 200 đọc không được đều là không rõ. */
export function isUnknownImportOutcome(error: unknown): boolean {
  return !(error instanceof ApiRequestError && error.status >= 400 && error.status <= 499);
}

function sendImport(
  request: ImportRequest,
  dryRun: boolean,
  signal?: AbortSignal,
): Promise<ImportResult> {
  const { kind, file, fileName, mode, createMissingBranches } = request;
  const input = { file, fileName, mode, dryRun };
  switch (kind) {
    case 'equipment':
      return importEquipment(http, { ...input, createMissingBranches }, signal);
    case 'modules':
      return importModules(http, input, signal);
    case 'contacts':
      return importContacts(http, input, signal);
  }
}

type CommitOutcome = { ok: true; data: ImportResult } | { ok: false; error: unknown };

export function useEquipmentImport(): EquipmentImportHandle {
  const { userId, isReadyNow } = useSessionReady({ permission: 'equipment.manage' });
  const { deps, scopeGenAtRender } = useScopedWrite();
  const syncState = useScopedWriteState(userId, scopeGenAtRender, IMPORT_LOCK_ID);

  const dryRun = useCallback<EquipmentImportHandle['dryRun']>(
    async ({ request, expectedScope, signal }) => {
      const isCurrent = () =>
        !signal.aborted && isReadyNow() && deps.getScopeGeneration() === expectedScope;
      if (!isCurrent()) {
        return { status: 'stale' };
      }
      try {
        const data = await sendImport(request, true, signal);
        return isCurrent() ? { status: 'succeeded', data } : { status: 'stale' };
      } catch (error) {
        return isCurrent() ? { status: 'error', error } : { status: 'stale' };
      }
    },
    [deps, isReadyNow],
  );

  const commit = useCallback<EquipmentImportHandle['commit']>(
    async ({ request, expectedScope }) => {
      const result = await runScopedWrite<CommitOutcome>(deps, {
        ready: isReadyNow(),
        userId,
        expectedScope,
        lockId: IMPORT_LOCK_ID,
        cancelKeys: IMPORT_CANCEL_KEYS,
        invalidateKeys: IMPORT_INVALIDATION_KEYS,
        refreshSession: 'never',
        // Lõi mở khóa và không làm mới cache với mọi lỗi ném ra. Lỗi không rõ kết quả phải trả về
        // như đã ghi, để người đã rời màn vẫn thấy cảnh báo khi mở lại.
        request: async () => {
          try {
            return { ok: true, data: await sendImport(request, false) };
          } catch (error) {
            if (isUnknownImportOutcome(error)) {
              return { ok: false, error };
            }
            throw error;
          }
        },
      });
      if (deps.getScopeGeneration() !== expectedScope) {
        return { status: 'stale' };
      }
      // Không đọc lại phiên, nên `session_refresh_failed` không xảy ra.
      if (result.status === 'session_refresh_failed') {
        return { status: 'stale' };
      }
      if (result.status !== 'succeeded') {
        return result;
      }
      return result.data.ok
        ? { ...result, data: result.data.data }
        : { status: 'error', error: result.data.error };
    },
    [deps, isReadyNow, userId],
  );

  const acknowledge = useCallback(
    (expectedScope: number) => {
      acknowledgeScopedReload(userId, expectedScope, IMPORT_LOCK_ID);
    },
    [userId],
  );

  return { scopeGenAtRender, syncState, dryRun, commit, acknowledge };
}
