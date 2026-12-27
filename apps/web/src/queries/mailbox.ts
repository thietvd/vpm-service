import type { QueryClient, UseQueryResult } from '@tanstack/react-query';
import {
  ApiRequestError,
  getEmailHealth,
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
  EmailHealthDto,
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
import { equipmentKeys } from './equipment';
import { markEquipmentRevoked, markMailHidden, markMailOutdated } from './mail-marks';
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
  health: (userId: number | null) => ['mailbox', 'health', userId] as const,
};

const HEALTH_REFRESH_MS = 60_000;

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

/** Counts for the monitoring screen, read again every minute while the tab is open. */
export function useEmailHealth(enabled = true): UseQueryResult<EmailHealthDto, Error> {
  const { ready, userId, isReadyNow } = useSessionReady({ permission: 'email_template.manage' });
  return useScopedQuery<EmailHealthDto>({
    queryKey: mailboxKeys.health(userId),
    ready,
    isReadyNow,
    queryFn: (signal) => getEmailHealth(http, signal),
    enabled,
    refetchInterval: HEALTH_REFRESH_MS,
  });
}

/** Mã sự cố của thư, gồm cả bản sửa tay và bản máy đọc. */
const incidentsOf = (email: EmailDetailDto) =>
  [email.reference_no, email.manual?.reference_no, email.parsed?.reference_no].filter(Boolean);

/**
 * Thư khác cùng sự cố lấy máy, và do đó phạm vi, từ thư giao đầu. Chưa biết đủ về một trong hai thư
 * thì coi như cùng sự cố.
 */
function mayShareIncident(a: EmailDetailDto | undefined, b: EmailDetailDto | undefined): boolean {
  if (a === undefined || b === undefined) {
    return true;
  }
  if (a.customer !== null && b.customer !== null && a.customer.id !== b.customer.id) {
    return false;
  }
  const [ofA, ofB] = [incidentsOf(a), incidentsOf(b)];
  return ofA.length === 0 || ofB.length === 0 || ofA.some((code) => ofB.includes(code));
}

/**
 * Bỏ mọi bản trong cache hộp thư của người dùng có thể đã sai sau khi biết kết quả mới của thư `id`.
 * Chạy hết trong một nhịp, nên phiên không đổi được ở giữa. Bỏ một khóa cũng hủy GET đang chạy của
 * nó, nên phản hồi về muộn không ghi lại được. Khóa đang có màn theo dõi thì chỉ trống đi, không tự
 * GET: nơi gọi phải làm mới `mailbox` sau đó.
 *
 * Thư cùng sự cố bị bỏ cả khi thư `id` còn thấy: máy chủ tính lại cả chuỗi, nên thư kia có thể vừa
 * khớp máy riêng ở trạm khác. `own` là bản của thư `id` để so sự cố, vì cache có thể không còn bản đó.
 */
export function purgeMailbox(
  queryClient: QueryClient,
  userId: number | null,
  id: number,
  isHidden: boolean,
  own: EmailDetailDto | undefined,
): void {
  const cache = queryClient.getQueryCache();
  const copyOf = (mailId: unknown) =>
    queryClient.getQueryData<EmailDetailDto>(mailboxKeys.detail(userId, mailId as number));
  for (const query of cache.findAll({ queryKey: ['mailbox'] })) {
    const [, kind, owner, target] = query.queryKey;
    if (owner !== userId) {
      continue;
    }
    const isList = kind === 'list' || kind === 'queue';
    const isOwn = !isList && target === id;
    const isRelated = !isList && !isOwn && mayShareIncident(own, copyOf(target));
    if (
      query.getObserversCount() === 0 ||
      (isOwn && isHidden) ||
      // Khung thư gốc mất theo chi tiết và tự đọc lại sau. Còn khóa thì lần làm mới sẽ GET thừa.
      (isRelated && kind === 'source')
    ) {
      cache.remove(query);
    } else if (isList || isRelated || (isOwn && kind === 'detail')) {
      query.reset();
    }
  }
}

/** Xóa mọi kết quả tìm máy của người dùng khỏi cache, khi có máy họ không còn được thấy. */
export function dropEquipmentSearches(queryClient: QueryClient, userId: number | null): void {
  // Bỏ phần tham số tìm thì khóa còn lại là tiền tố chung.
  const queryKey = equipmentKeys.listEquipment(userId).slice(0, 3);
  queryClient.removeQueries({ queryKey, type: 'inactive' });
  // Hộp còn mở thì phải tìm lại, vì xóa khóa đang dùng sẽ để nguyên kết quả cũ trên màn.
  void queryClient.resetQueries({ queryKey, type: 'active' });
}

/** Xóa các danh sách không có màn nào theo dõi. Mở lại thì màn đọc lại từ máy chủ. */
export function dropMailLists(queryClient: QueryClient, userId: number | null): void {
  for (const key of [mailboxKeys.list(userId), mailboxKeys.queue(userId)]) {
    queryClient.removeQueries({ queryKey: key.slice(0, 3), type: 'inactive' });
  }
}

/**
 * Máy chủ vừa che máy hoặc liên hệ mà bản cũ còn thấy, vì người dùng không còn thấy trạm của máy. Các
 * thay đổi khác là chuyện nghiệp vụ, nháp vẫn dùng được.
 */
export const hidesMore = (before: EmailDetailDto, after: EmailDetailDto): boolean =>
  hidesEquipment(before, after) || (Boolean(before.parsed?.enrich) && !after.parsed?.enrich);

const hidesEquipment = (before: EmailDetailDto, after: EmailDetailDto): boolean =>
  !before.manual?.equipment_hidden && after.manual?.equipment_hidden === true;

/** Báo cho hộp sửa của thư khác đang chọn đúng máy vừa bị che. */
export function markHiddenEquipment(
  userId: number | null,
  scope: number,
  before: EmailDetailDto,
  after: EmailDetailDto,
): void {
  const equipment = before.manual?.equipment;
  if (equipment && hidesEquipment(before, after)) {
    markEquipmentRevoked(userId, scope, equipment.id);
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
export const isDeniedError = (error: unknown): error is ApiRequestError =>
  error instanceof ApiRequestError && (error.status === 403 || error.status === 404);

/** Lệnh bị từ chối vì thư hoặc mẫu của thư đã khác bản đang hiện. */
export const isOutdatedMailError = (error: unknown): boolean =>
  isStaleVersionError(error) ||
  (error instanceof ApiRequestError &&
    (error.code === 'EMAIL_STATE_NOT_ALLOWED' || error.code === 'EMAIL_TEMPLATE_OFF'));

/**
 * Bản để hiện sau khi ghi xong. Cache đã khác lúc gửi nghĩa là có GET trả lời trong lúc chờ, có thể
 * mới hơn kết quả ghi, nên kết quả ghi không được thay bản đó hay dựng lại thư đã bị từ chối. GET
 * không đổi gì thì TanStack Query giữ nguyên tham chiếu. `undefined` là để trống chờ GET mới.
 */
function copyToShow(
  before: EmailDetailDto | undefined,
  cached: EmailDetailDto | undefined,
  written: EmailDetailDto,
): EmailDetailDto | undefined {
  if (cached === undefined) {
    return undefined;
  }
  if (cached === before) {
    return written;
  }
  // Không biết bản nào mới hơn, mà một trong hai đã che máy, thì không hiện bản còn thấy máy.
  return hidesMore(cached, written) ? undefined : cached;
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
 * Cache được dọn ngay trong `request`, cả khi đang đăng xuất: đăng xuất có thể hỏng, rồi màn cũ được
 * dựng lại từ cache. Đánh dấu ẩn phải đi trước, vì xong `request` là lõi ghi làm mới `mailbox`, lúc
 * đó màn còn bật truy vấn thì sẽ đọc lại thư vừa mất và nhận 404.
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
      const readCopy = () => queryClient.getQueryData<EmailDetailDto>(detail.queryKey);
      /** Bản lúc gửi. Tới khi có kết quả, cache có thể đã mất hoặc đã nhận bản khác. */
      let before: EmailDetailDto | undefined;
      const hide = (error: ApiRequestError | null) => {
        markMailHidden(userId, expectedScope, id, error);
        purgeMailbox(queryClient, userId, id, true, before);
      };
      const handleError = async (error: unknown) => {
        if (isDeniedError(error)) {
          hide(error);
          // Lệnh hỏng thì lõi ghi không làm mới gì.
          void queryClient.invalidateQueries({ queryKey: ['mailbox'] });
          return;
        }
        const isOutdated = isOutdatedMailError(error);
        if (isOutdated || (error instanceof ApiRequestError && error.status === 503)) {
          // GET đang chạy có thể đã đọc thư trước khi thư đổi, nên không được tính là bản mới.
          await queryClient.cancelQueries(detail);
          if (isScopeCurrent()) {
            // Lần chạy hỏng vẫn có thể đổi lỗi gần nhất, nhưng không đánh dấu, để nút còn bấm được.
            if (isOutdated) {
              markMailOutdated(userId, expectedScope, id);
            }
            void queryClient.invalidateQueries(detail);
          }
        }
      };
      const applyResult = (email: EmailDetailDto | null) => {
        if (email === null) {
          hide(null);
          return;
        }
        if (before === undefined || hidesMore(before, email)) {
          dropEquipmentSearches(queryClient, userId);
        }
        if (before !== undefined) {
          markHiddenEquipment(userId, expectedScope, before, email);
        }
        const cached = readCopy();
        purgeMailbox(queryClient, userId, id, false, before);
        // Bản này chỉ để hiện: lõi ghi vẫn giữ khóa tới khi có GET mới hơn lúc ghi xong.
        queryClient.setQueryData(detail.queryKey, copyToShow(before, cached, email));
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
          before = readCopy();
          try {
            data = await send();
          } catch (error) {
            if (isScopeCurrent()) {
              await handleError(error);
            }
            throw error;
          }
          if (isScopeCurrent()) {
            applyResult(data.email);
          }
          ctx.assertScope();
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
