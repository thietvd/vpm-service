import { useQueryClient, type QueryKey, type UseQueryResult } from '@tanstack/react-query';
import { useEffect, useInsertionEffect, useLayoutEffect, useRef, useState } from 'react';
import { isStaleVersionError } from '../../api/stale-version';
import type { CustomerWriteBase } from '../../queries/customers';
import type { ScopedWriteResult } from '../../queries/scoped-write';

/** `base` là bản đang hiện lúc bấm Sửa. Hộp chốt một lần, GET nền không thay. */
export type RecordModalTarget<T> =
  | { kind: 'create'; openSeq: number; scope: number }
  | { kind: 'edit'; base: T; openSeq: number; scope: number };

/** Lượt mở và bản ghi mà hộp đang gửi, để bỏ callback của lượt trước. */
export interface RecordSubmitOrigin {
  openSeq: number;
  targetId: number | null;
}

export interface UseReloadAckOptions {
  /** Đúng khóa của nguồn đang hiện. */
  queryKey: QueryKey;
  /** Chính hook đọc đang dựng. */
  query: Pick<
    UseQueryResult<unknown, Error>,
    'status' | 'fetchStatus' | 'dataUpdatedAt' | 'isSuccess'
  >;
  /** Nguồn trả 403 hoặc 404. */
  isDenied: boolean;
  write: CustomerWriteBase;
}

/**
 * Sau khi ghi, khóa của khối chỉ mở khi nguồn đang hiện đã tải lại xong và mới hơn lần ghi. Chạy cả
 * khi quay lại màn.
 */
export function useReloadAck({ queryKey, query, isDenied, write }: UseReloadAckOptions) {
  const queryClient = useQueryClient();
  const { syncState, acknowledgeReload, scopeGenAtRender } = write;
  const { status, fetchStatus, dataUpdatedAt } = query;
  const isFreshAfterWrite =
    syncState.phase === 'awaiting_reload' &&
    !isDenied &&
    status === 'success' &&
    fetchStatus !== 'fetching' &&
    queryClient.getQueryState(queryKey)?.isInvalidated === false &&
    dataUpdatedAt > syncState.writeCompletedAt;

  useEffect(() => {
    if (isFreshAfterWrite) {
      acknowledgeReload(scopeGenAtRender);
    }
  }, [isFreshAfterWrite, acknowledgeReload, scopeGenAtRender]);

  return {
    isFreshAfterWrite,
    /** Đã ghi nhưng nguồn không tự tải lại được nữa: phải cho người dùng tải lại bằng tay. */
    needsReload:
      syncState.phase === 'awaiting_reload' && !isFreshAfterWrite && fetchStatus !== 'fetching',
  };
}

export interface UseRecordModalOptions extends UseReloadAckOptions {
  /** Lỗi nào nghĩa là bản gốc của hộp đã cũ. Mặc định chỉ có `STALE_VERSION`. */
  isConflict?: (error: unknown) => boolean;
}

/**
 * Hộp tạo, sửa của một khối, khóa ghi và thông báo sau ghi. Mỗi khối có nguồn đọc và khóa ghi
 * riêng, nên khối này chờ tải lại không ảnh hưởng khối khác.
 */
export function useRecordModal<T extends { id: number }>({
  queryKey,
  query,
  isDenied,
  write,
  isConflict = isStaleVersionError,
}: UseRecordModalOptions) {
  const queryClient = useQueryClient();
  const { syncState, scopeGenAtRender, deps } = write;
  const { needsReload } = useReloadAck({ queryKey, query, isDenied, write });

  const [modal, setModal] = useState<RecordModalTarget<T> | null>(null);
  const [saved, setSaved] = useState<{ record: T; scope: number } | null>(null);
  const [submitError, setSubmitError] = useState<unknown>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [conflictSeq, setConflictSeq] = useState<number | null>(null);

  const mountedRef = useRef(true);
  const openSeqRef = useRef(0);
  const submittingRef = useRef(false);
  const activeModalRef = useRef<RecordModalTarget<T> | null>(null);
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  useInsertionEffect(() => {
    activeModalRef.current = modal;
  }, [modal]);

  // Đổi phạm vi, hoặc nguồn bị từ chối, thì bỏ hộp cùng nháp và lỗi của nó.
  if (modal !== null && (modal.scope !== scopeGenAtRender || isDenied)) {
    setModal(null);
    setSubmitError(null);
  }
  // Xóa hẳn chứ không chỉ ẩn, vì bấm thử lại là hết trạng thái bị từ chối dù chưa đọc lại được.
  if (saved !== null && (saved.scope !== scopeGenAtRender || isDenied)) {
    setSaved(null);
  }

  const isLocked = syncState.phase !== 'idle' || isSaving || isDenied || !query.isSuccess;

  const open = (next: { kind: 'create' } | { kind: 'edit'; base: T }) => {
    if (isLocked) {
      return;
    }
    openSeqRef.current += 1;
    setSubmitError(null);
    setConflictSeq(null);
    setModal({ ...next, openSeq: openSeqRef.current, scope: scopeGenAtRender });
  };

  // Hộp của lượt trước có thể còn giữ callback, nên chỉ nhận lời gọi của lượt đang mở.
  const isActiveOpen = (openSeq: number) => activeModalRef.current?.openSeq === openSeq;

  const close = (openSeq: number) => {
    if (submittingRef.current || !isActiveOpen(openSeq)) {
      return;
    }
    setModal(null);
    setSubmitError(null);
  };

  const latestLoaded = (openSeq: number) => {
    if (!isActiveOpen(openSeq)) {
      return;
    }
    setConflictSeq(null);
    setSubmitError(null);
  };

  const submit = async (
    { openSeq, targetId }: RecordSubmitOrigin,
    send: (expectedScope: number) => Promise<ScopedWriteResult<T>>,
  ): Promise<void> => {
    const expectedScope = scopeGenAtRender;
    const isCurrent = () => {
      const active = activeModalRef.current;
      return (
        mountedRef.current &&
        deps.getScopeGeneration() === expectedScope &&
        active !== null &&
        active.openSeq === openSeq &&
        (active.kind === 'edit' ? active.base.id : null) === targetId
      );
    };
    if (submittingRef.current || !isCurrent()) {
      return;
    }
    // Bị từ chối thì cache mất ngay, còn hộp chỉ đóng ở lần dựng sau.
    if (queryClient.getQueryData(queryKey) === undefined) {
      return;
    }

    submittingRef.current = true;
    setIsSaving(true);
    setSubmitError(null);
    try {
      const result = await send(expectedScope);
      if (!isCurrent()) {
        return;
      }
      if (result.status === 'succeeded') {
        setSaved({ record: result.data, scope: expectedScope });
        setModal(null);
      } else if (result.status === 'error') {
        if (targetId !== null && isConflict(result.error)) {
          // Đánh dấu cũ trước, để hộp không lấy nhầm bản đang có trong cache.
          void queryClient.invalidateQueries({ queryKey, exact: true });
          setConflictSeq(openSeq);
        } else {
          setSubmitError(result.error);
        }
      }
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) {
        setIsSaving(false);
      }
    }
  };

  return {
    modal,
    /** Bản ghi vừa lưu, để nêu tên trong thông báo. */
    saved: saved?.record ?? null,
    dismissSaved: () => setSaved(null),
    submitError,
    hasConflict: modal !== null && conflictSeq === modal.openSeq,
    isSaving,
    isLocked,
    needsReload,
    open,
    close,
    latestLoaded,
    submit,
  };
}
