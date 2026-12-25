import type { Permission } from '@vpm/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { saveBlob } from '../api/save-blob';
import { useSession } from '../session/useSession';
import { useSessionReady } from '../session/useSessionReady';

export type BlobDownloadResult =
  | { status: 'saved' }
  | { status: 'error'; error: unknown }
  | { status: 'stale' }
  | { status: 'busy' };

export interface BlobDownloadParams {
  request: (signal: AbortSignal) => Promise<Blob>;
  fileName: string;
}

export interface BlobDownloadHandle {
  isDownloading: boolean;
  download: (params: BlobDownloadParams) => Promise<BlobDownloadResult>;
}

/** Tải tệp về máy. Không qua TanStack Query, để nội dung tệp không nằm lại trong cache hay state. */
export function useBlobDownload(permission: Permission): BlobDownloadHandle {
  const { isReadyNow } = useSessionReady({ permission });
  const { getScopeGeneration } = useSession();
  const [isDownloading, setIsDownloading] = useState(false);
  const controllerRef = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      controllerRef.current?.abort();
      controllerRef.current = null;
    },
    [],
  );

  const download = useCallback(
    async ({ request, fileName }: BlobDownloadParams): Promise<BlobDownloadResult> => {
      if (controllerRef.current !== null) {
        return { status: 'busy' };
      }
      if (!isReadyNow()) {
        return { status: 'stale' };
      }
      const controller = new AbortController();
      controllerRef.current = controller;
      const scope = getScopeGeneration();
      const isStale = () =>
        controller.signal.aborted || getScopeGeneration() !== scope || !isReadyNow();
      setIsDownloading(true);
      try {
        const blob = await request(controller.signal);
        if (isStale()) {
          return { status: 'stale' };
        }
        saveBlob(blob, fileName);
        return { status: 'saved' };
      } catch (error) {
        return isStale() ? { status: 'stale' } : { status: 'error', error };
      } finally {
        // Gỡ màn đã xóa ref, nên lượt cũ không đụng tới state của lượt sau.
        if (controllerRef.current === controller) {
          controllerRef.current = null;
          setIsDownloading(false);
        }
      }
    },
    [getScopeGeneration, isReadyNow],
  );

  return { isDownloading, download };
}
