import type { QueryClient, UseQueryResult } from '@tanstack/react-query';
import {
  ApiRequestError,
  getEmailMessage,
  getEmailSource,
  ignoreEmail,
  listEmailMessages,
  listEmailQueue,
  reprocessEmail,
  updateEmailManual,
} from '@vpm/api-client';
import type {
  EmailActionResultDto,
  EmailDetailDto,
  EmailListItemDto,
  EmailSourceDto,
  IgnoreEmailInput,
  ListEmailMessagesQuery,
  ListEmailQueueQuery,
  Page,
  UpdateEmailManualInput,
} from '@vpm/shared';
import { useCallback } from 'react';
import { http } from '../api/http';
import { isStaleVersionError } from '../api/stale-version';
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

export const mailboxKeys = {
  list: (userId: number | null, query?: Partial<ListEmailMessagesQuery>) =>
    ['mailbox', 'list', userId, query ?? null] as const,
  detail: (userId: number | null, id: number | null) => ['mailbox', 'detail', userId, id] as const,
  source: (userId: number | null, id: number | null) => ['mailbox', 'source', userId, id] as const,
  queue: (userId: number | null, query?: Partial<ListEmailQueueQuery>) =>
    ['mailbox', 'queue', userId, query ?? null] as const,
};

export function useListEmailMessages(
  query?: Partial<ListEmailMessagesQuery>,
  enabled = true,
): UseQueryResult<Page<EmailListItemDto>, Error> {
  const { ready, userId, isReadyNow } = useSessionReady({ permission: 'email.handle' });
  return useScopedQuery<Page<EmailListItemDto>>({
    queryKey: mailboxKeys.list(userId, query),
    ready,
    isReadyNow,
    queryFn: (signal) => listEmailMessages(http, query, signal),
    enabled,
  });
}

export function useEmailMessage(
  id: number | null,
  enabled = true,
): UseQueryResult<EmailDetailDto, Error> {
  const { ready, userId, isReadyNow } = useSessionReady({ permission: 'email.handle' });
  return useScopedQuery<EmailDetailDto>({
    queryKey: mailboxKeys.detail(userId, id),
    ready,
    isReadyNow,
    queryFn: (signal) => {
      if (id === null) {
        throw new Error('Invalid email id');
      }
      return getEmailMessage(http, id, signal);
    },
    enabled: enabled && id !== null,
  });
}

/** The original mail is personal data: it leaves the cache as soon as nothing shows it. */
export function useEmailSource(
  id: number | null,
  enabled = true,
): UseQueryResult<EmailSourceDto, Error> {
  const { ready, userId, isReadyNow } = useSessionReady({ permission: 'email.handle' });
  return useScopedQuery<EmailSourceDto>({
    queryKey: mailboxKeys.source(userId, id),
    ready,
    isReadyNow,
    queryFn: (signal) => {
      if (id === null) {
        throw new Error('Invalid email id');
      }
      return getEmailSource(http, id, signal);
    },
    enabled: enabled && id !== null,
    gcTime: 0,
  });
}

/** Removes one mail from the cache. Cancels first, so a late answer cannot put it back. */
export async function dropEmail(
  queryClient: QueryClient,
  userId: number | null,
  id: number,
): Promise<void> {
  const keys = [mailboxKeys.detail(userId, id), mailboxKeys.source(userId, id)];
  await Promise.all(keys.map((queryKey) => queryClient.cancelQueries({ queryKey, exact: true })));
  for (const queryKey of keys) {
    queryClient.removeQueries({ queryKey, exact: true });
  }
}

export function useListEmailQueue(
  query?: Partial<ListEmailQueueQuery>,
  enabled = true,
): UseQueryResult<Page<EmailListItemDto>, Error> {
  const { ready, userId, isReadyNow } = useSessionReady({ permission: 'email.handle' });
  return useScopedQuery<Page<EmailListItemDto>>({
    queryKey: mailboxKeys.queue(userId, query),
    ready,
    isReadyNow,
    queryFn: (signal) => listEmailQueue(http, query, signal),
    enabled,
  });
}

/** Ba lệnh ghi của một thư dùng chung khóa này. */
export const emailLockId = (id: number) => `mailbox-email:${id}` as const;

export const MAILBOX_CANCEL_KEYS = [['mailbox']] as const;

export const MAILBOX_INVALIDATION_KEYS = [['mailbox'], ['audit']] as const;

/** Máy chủ trả 403 hoặc 404: người dùng không còn được thấy bản ghi này. */
export const isDeniedError = (error: unknown): boolean =>
  error instanceof ApiRequestError && (error.status === 403 || error.status === 404);

/** Lệnh bị từ chối vì thư hoặc mẫu của thư đã khác bản đang hiện. */
export const isOutdatedMailError = (error: unknown): boolean =>
  isStaleVersionError(error) ||
  (error instanceof ApiRequestError &&
    (error.code === 'EMAIL_STATE_NOT_ALLOWED' || error.code === 'EMAIL_TEMPLATE_OFF'));

export interface EmailActionsHandle extends CustomerWriteBase {
  updateManual: (params: {
    input: UpdateEmailManualInput;
    expectedScope: number;
  }) => Promise<ScopedWriteResult<EmailActionResultDto>>;
  ignore: (params: {
    input: IgnoreEmailInput;
    expectedScope: number;
  }) => Promise<ScopedWriteResult<EmailActionResultDto>>;
  reprocess: (params: {
    expectedScope: number;
  }) => Promise<ScopedWriteResult<EmailActionResultDto>>;
}

export interface UseEmailActionsOptions {
  /** Người dùng không còn được thấy thư `id`. Màn tắt GET của thư đó, đồng bộ, không ném lỗi. */
  onHidden: (id: number) => void;
}

/**
 * Thư rời phạm vi thì phải tắt GET và xóa cache ngay trong `request`: xong `request` là lõi ghi đổi
 * pha khóa và làm mới `mailbox`, lúc đó màn còn bật truy vấn thì sẽ đọc lại thư vừa mất và nhận 404.
 */
export function useEmailActions(
  id: number,
  { onHidden }: UseEmailActionsOptions,
): EmailActionsHandle {
  const lockId = emailLockId(id);
  const { userId, isReadyNow } = useSessionReady({ permission: 'email.handle' });
  const { deps, scopeGenAtRender } = useScopedWrite();
  const syncState = useScopedWriteState(userId, scopeGenAtRender, lockId);

  const write = useCallback(
    async (
      expectedScope: number,
      send: () => Promise<EmailActionResultDto>,
    ): Promise<ScopedWriteResult<EmailActionResultDto>> => {
      const { queryClient, getScopeGeneration } = deps;
      const isScopeCurrent = () => getScopeGeneration() === expectedScope;
      const result = await runScopedWrite<EmailActionResultDto>(deps, {
        ready: isReadyNow(),
        userId,
        expectedScope,
        lockId,
        cancelKeys: MAILBOX_CANCEL_KEYS,
        invalidateKeys: MAILBOX_INVALIDATION_KEYS,
        refreshSession: 'never',
        request: async (ctx) => {
          let data: EmailActionResultDto;
          try {
            data = await send();
          } catch (error) {
            if (isDeniedError(error) && isScopeCurrent()) {
              onHidden(id);
              await dropEmail(queryClient, userId, id);
              // Lõi ghi không làm mới gì khi lệnh lỗi, nên danh sách còn thư này phải tự tải lại.
              if (isScopeCurrent()) {
                void queryClient.invalidateQueries({ queryKey: ['mailbox'] });
              }
            } else if (isOutdatedMailError(error) && isScopeCurrent()) {
              // Làm cũ ở đây để dấu còn trong cache cả khi người dùng đã rời trang.
              void queryClient.invalidateQueries({
                queryKey: mailboxKeys.detail(userId, id),
                exact: true,
              });
            }
            throw error;
          }
          if (data.email === null) {
            ctx.assertScope();
            onHidden(id);
            await dropEmail(queryClient, userId, id);
          }
          return data;
        },
      });
      return isScopeCurrent() ? result : { status: 'stale' };
    },
    [deps, isReadyNow, userId, lockId, id, onHidden],
  );

  const acknowledgeReload = useCallback(
    (expectedScope: number) => acknowledgeScopedReload(userId, expectedScope, lockId),
    [userId, lockId],
  );
  const updateManual = useCallback<EmailActionsHandle['updateManual']>(
    ({ input, expectedScope }) => write(expectedScope, () => updateEmailManual(http, id, input)),
    [write, id],
  );
  const ignore = useCallback<EmailActionsHandle['ignore']>(
    ({ input, expectedScope }) => write(expectedScope, () => ignoreEmail(http, id, input)),
    [write, id],
  );
  const reprocess = useCallback<EmailActionsHandle['reprocess']>(
    ({ expectedScope }) => write(expectedScope, () => reprocessEmail(http, id)),
    [write, id],
  );

  return { deps, scopeGenAtRender, syncState, acknowledgeReload, updateManual, ignore, reprocess };
}
