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
import { useCallback, useState, useSyncExternalStore } from 'react';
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

/**
 * Removes a mail the user may no longer see, with every list, since any page or count of a list may
 * hold a copy. Cancels first, so a late answer cannot put it back. A list on screen loads again.
 */
export async function dropEmail(
  queryClient: QueryClient,
  userId: number | null,
  id: number,
): Promise<void> {
  const mail = [mailboxKeys.detail(userId, id), mailboxKeys.source(userId, id)];
  // Without the query, these are the prefixes of every list key of the user.
  const lists = [mailboxKeys.list(userId), mailboxKeys.queue(userId)].map((key) => key.slice(0, 3));
  await Promise.all([
    ...mail.map((queryKey) => queryClient.cancelQueries({ queryKey, exact: true })),
    ...lists.map((queryKey) => queryClient.cancelQueries({ queryKey })),
  ]);
  for (const queryKey of mail) {
    queryClient.removeQueries({ queryKey, exact: true });
  }
  for (const queryKey of lists) {
    queryClient.removeQueries({ queryKey, type: 'inactive' });
    // Removing a key in use would leave the old rows on screen.
    void queryClient.resetQueries({ queryKey });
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

/** Kết quả ghi mà mọi lượt mở của một thư phải biết, kể cả khi lượt đã gửi lệnh không còn. */
interface MailMarks {
  /** Không còn được thấy thư. `error` là `null` khi lệnh thành công nhưng thư rời phạm vi. */
  hidden: { seq: number; error: unknown } | null;
  /** Số thứ tự của lần cuối máy chủ báo bản đang hiện là cũ. */
  outdated: number | null;
}

const NO_MARKS: MailMarks = { hidden: null, outdated: null };
const mailMarks = new Map<string, MailMarks>();
const markListeners = new Set<() => void>();
let lastMarkSeq = 0;

const markScopeOf = (userId: number | null, scope: number) => `${userId}:${scope}:`;

function setMailMarks(userId: number | null, scope: number, id: number, patch: Partial<MailMarks>) {
  const prefix = markScopeOf(userId, scope);
  for (const key of mailMarks.keys()) {
    if (!key.startsWith(prefix)) {
      mailMarks.delete(key);
    }
  }
  const key = `${prefix}${id}`;
  mailMarks.set(key, { ...(mailMarks.get(key) ?? NO_MARKS), ...patch });
  for (const listener of markListeners) {
    listener();
  }
}

function subscribeMarks(listener: () => void): () => void {
  markListeners.add(listener);
  return () => {
    markListeners.delete(listener);
  };
}

export interface MailMarksHandle {
  /** Chỉ có khi dấu đến sau lúc màn được dựng: mở lại từ đầu thì được đọc lại như thường. */
  hidden: { error: unknown } | null;
  /** Người dùng bấm thử lại. */
  dismissHidden: () => void;
  isOutdated: boolean;
  /** Gọi khi đã có bản GET mới hơn dấu. Dấu đến sau lần dựng này thì còn nguyên. */
  clearOutdated: () => void;
}

export function useMailMarks(userId: number | null, scope: number, id: number): MailMarksHandle {
  const key = `${markScopeOf(userId, scope)}${id}`;
  const { hidden, outdated } = useSyncExternalStore(
    subscribeMarks,
    () => mailMarks.get(key) ?? NO_MARKS,
  );
  const [seenSeq, setSeenSeq] = useState(() => lastMarkSeq);
  const clearOutdated = useCallback(() => {
    if (outdated !== null && mailMarks.get(key)?.outdated === outdated) {
      setMailMarks(userId, scope, id, { outdated: null });
    }
  }, [outdated, key, userId, scope, id]);
  return {
    hidden: hidden !== null && hidden.seq > seenSeq ? hidden : null,
    dismissHidden: () => setSeenSeq((seq) => hidden?.seq ?? seq),
    isOutdated: outdated !== null,
    clearOutdated,
  };
}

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

/**
 * Thư rời phạm vi thì phải tắt GET và xóa cache ngay trong `request`: xong `request` là lõi ghi đổi
 * pha khóa và làm mới `mailbox`, lúc đó màn còn bật truy vấn thì sẽ đọc lại thư vừa mất và nhận 404.
 */
export function useEmailActions(id: number): EmailActionsHandle {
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
      const detail = { queryKey: mailboxKeys.detail(userId, id), exact: true };
      /** Đánh dấu trước để màn tắt GET, rồi mới xóa. */
      const hide = (error: unknown) => {
        lastMarkSeq += 1;
        setMailMarks(userId, expectedScope, id, { hidden: { seq: lastMarkSeq, error } });
        return dropEmail(queryClient, userId, id);
      };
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
              await hide(error);
            } else if (isOutdatedMailError(error) && isScopeCurrent()) {
              // GET đang chạy có thể đã đọc thư trước khi thư đổi, nên không được tính là bản mới.
              await queryClient.cancelQueries(detail);
              if (isScopeCurrent()) {
                lastMarkSeq += 1;
                setMailMarks(userId, expectedScope, id, { outdated: lastMarkSeq });
                void queryClient.invalidateQueries(detail);
              }
            } else if (
              error instanceof ApiRequestError &&
              error.status === 503 &&
              isScopeCurrent()
            ) {
              // Lần chạy hỏng vẫn có thể đổi lỗi gần nhất. Không đánh dấu, để nút còn bấm được.
              void queryClient.invalidateQueries(detail);
            }
            throw error;
          }
          if (data.email === null) {
            ctx.assertScope();
            await hide(null);
          }
          return data;
        },
      });
      return isScopeCurrent() ? result : { status: 'stale' };
    },
    [deps, isReadyNow, userId, lockId, id],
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
