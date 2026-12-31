import {
  matchQuery,
  useQueryClient,
  type Query,
  type QueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import {
  ApiRequestError,
  getEmailHealth,
  getEmailMessage,
  getEmailQueueAlert,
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
  EmailQueueAlertDto,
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
import { equipmentKeys } from './equipment';
import { markMailHidden, markMailOutdated } from './mail-marks';
import { discardQuery, emptyQuery, evictQuery } from './evict-query';
import { evictReviews, forgetReviewedMail } from './review-cache';
import { useScopedQuery, type ForbiddenHandler } from './scoped-query';
import {
  acknowledgeScopedReload,
  runScopedWrite,
  useScopedWrite,
  useScopedWriteState,
  type ScopedSyncState,
  type ScopedWriteDeps,
  type ScopedWriteResult,
} from './scoped-write';

let queueViewSeq = 1;
let queueEpoch = 1;

/** Mã lượt mới cho khóa cảnh báo hoặc khóa hàng đợi; chỉ tăng trong phiên trình duyệt. */
export function nextQueueView(): number {
  queueViewSeq += 1;
  return queueViewSeq;
}

/** Mã lượt hiện tại dùng chung cho danh sách hàng đợi (quay lại bình thường vẫn dùng cache). */
export function currentQueueEpoch(): number {
  return queueEpoch;
}

/** Mở mã lượt mới cho hàng đợi, đặt làm hiện tại và trả về mã vừa tạo. */
export function startQueueEpoch(): number {
  queueEpoch = nextQueueView();
  return queueEpoch;
}

export const mailboxKeys = {
  list: (userId: number | null, query?: Partial<ListEmailMessagesQuery>) =>
    ['mailbox', 'list', userId, query ?? null] as const,
  detail: (userId: number | null, id: number | null) => ['mailbox', 'detail', userId, id] as const,
  source: (userId: number | null, id: number | null) => ['mailbox', 'source', userId, id] as const,
  queue: (userId: number | null, query: Partial<ListEmailQueueQuery> | undefined, epoch: number) =>
    ['mailbox', 'queue', userId, query ?? null, { epoch }] as const,
  queueAlert: (userId: number | null, view: number) =>
    ['mailbox', 'queueAlert', userId, { view }] as const,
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

/** `isAllowedNow` is read right before the GET is sent and again when it returns. */
export function useEmailMessage(
  id: number | null,
  enabled = true,
  isAllowedNow: () => boolean = () => true,
): UseQueryResult<EmailDetailDto, Error> {
  const queryClient = useQueryClient();
  const { ready, userId, isReadyNow } = useSessionReady({ permission: 'email.handle' });
  return useScopedQuery<EmailDetailDto>({
    queryKey: mailboxKeys.detail(userId, id),
    ready,
    isReadyNow: () => isReadyNow() && isAllowedNow(),
    queryFn: (signal) => {
      if (id === null) {
        throw new Error('INVALID_EMAIL_ID');
      }
      return getEmailMessage(http, id, signal);
    },
    onRefused: () => dropDeniedMail(queryClient, userId, id),
    enabled: enabled && id !== null,
  });
}

/** The original mail is personal data: it leaves the cache as soon as nothing shows it. */
export function useEmailSource(
  id: number | null,
  enabled = true,
  isAllowedNow: () => boolean = () => true,
  onForbidden?: ForbiddenHandler,
): UseQueryResult<EmailSourceDto, Error> {
  const { ready, userId, isReadyNow } = useSessionReady({ permission: 'email.handle' });
  return useScopedQuery<EmailSourceDto>({
    queryKey: mailboxKeys.source(userId, id),
    ready,
    isReadyNow: () => isReadyNow() && isAllowedNow(),
    queryFn: (signal) => {
      if (id === null) {
        throw new Error('INVALID_EMAIL_ID');
      }
      return getEmailSource(http, id, signal);
    },
    onForbidden,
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

/** Queue backlog alert for EM-02, read again every minute while the tab is open. */
export function useEmailQueueAlert(
  view: number,
  epoch: number,
  enabled = true,
): UseQueryResult<EmailQueueAlertDto, Error> {
  const onRefused = useQueueRefused(epoch);
  const { ready, userId, isReadyNow } = useSessionReady({ permission: 'email.handle' });
  return useScopedQuery<EmailQueueAlertDto>({
    queryKey: mailboxKeys.queueAlert(userId, view),
    ready,
    isReadyNow: () => isReadyNow() && currentQueueEpoch() === epoch,
    queryFn: (signal) => getEmailQueueAlert(http, signal),
    onRefused,
    enabled,
    gcTime: 0,
    refetchInterval: HEALTH_REFRESH_MS,
  });
}

/** Các khóa có dữ liệu thư hoặc số đếm theo phạm vi của người dùng. Chỉ `health` đứng ngoài. */
const MAIL_KEYS = [
  ['mailbox', 'list'],
  ['mailbox', 'queue'],
  ['mailbox', 'queueAlert'],
  ['mailbox', 'detail'],
  ['mailbox', 'source'],
] as const;

const QUEUE_SCOPE_KEYS = [
  ['mailbox', 'queue'],
  ['mailbox', 'queueAlert'],
] as const;

/** Truy vấn hàng đợi hoặc cảnh báo của đúng người dùng này, ở bất kỳ lượt nào. */
export function isUserQueueQuery(query: Query, userId: number | null): boolean {
  return QUEUE_SCOPE_KEYS.some((prefix) => matchQuery({ queryKey: [...prefix, userId] }, query));
}

function findUserQueueQueries(queryClient: QueryClient, userId: number | null): Query[] {
  return queryClient
    .getQueryCache()
    .findAll({ predicate: (query) => isUserQueueQuery(query, userId) });
}

/**
 * Dọn dứt điểm khi hàng đợi nhận 403:
 * (1) Tắt ngay mọi observer của các khóa `queue`/`queueAlert` thuộc người dùng để hủy `refetchInterval`
 *     trước khi React chạy passive effect;
 * (2) Quét lại cache và gỡ hẳn khóa bằng `discardQuery`, gồm cả khóa rỗng mà bước (1) dựng lại nếu có;
 * (3) Gọi `purgeMails`, `dropEquipmentSearches` và `evictReviews`, vì `EM-03` cùng cần `email.handle`;
 * (4) Làm mới các khóa thư còn người xem: 403 có thể tới khi người dùng đã sang chi tiết hay danh sách thư, mà
 *     `purgeMails` vừa làm trống khóa của màn đó. Hàng đợi không còn khóa nào trong cache nên không đọc lại.
 *     Trả về mã lượt mới.
 */
export function forbidMails(queryClient: QueryClient, userId: number | null): number {
  const nextEpoch = startQueueEpoch();

  for (const query of findUserQueueQueries(queryClient, userId)) {
    for (const observer of query.observers.slice()) {
      observer.setOptions({ ...observer.options, enabled: false });
    }
  }

  for (const query of findUserQueueQueries(queryClient, userId)) {
    discardQuery(queryClient, query);
  }

  purgeMails(queryClient, userId);
  dropEquipmentSearches(queryClient, userId);
  evictReviews(queryClient, userId);
  refreshMails(queryClient);
  return nextEpoch;
}

/**
 * Dọn kèm của danh sách hàng đợi và cảnh báo, ở lượt `epoch`. Ba truy vấn của `EM-02` cùng cần `email.handle`, nên
 * lượt đã dọn vì một truy vấn thì 403 của hai truy vấn kia không dọn nữa.
 */
function useQueueRefused(epoch: number): (error: ApiRequestError) => void {
  const queryClient = useQueryClient();
  const { userId } = useSessionReady({ permission: 'email.handle' });
  return ({ status }) => {
    if (status === 403 && currentQueueEpoch() === epoch) {
      forbidMails(queryClient, userId);
    }
  };
}

/**
 * Dọn kèm khi GET chi tiết của thư `id` bị từ chối: mọi bản thư, kết quả tìm máy, `EM-03`, rồi làm mới các khóa còn
 * người xem trừ chính thư này.
 */
function dropDeniedMail(queryClient: QueryClient, userId: number | null, id: number | null): void {
  purgeMails(queryClient, userId);
  dropEquipmentSearches(queryClient, userId);
  evictReviews(queryClient, userId);
  refreshMails(queryClient, { exceptId: id });
}

/**
 * Bỏ mọi thư của người dùng khỏi cache. Chạy hết trong một nhịp, nên phiên không đổi được ở giữa. Bỏ
 * một khóa cũng tách mọi màn khỏi `Query` cũ, nên GET cũ về muộn, kể cả đã xong ở mạng, cũng không ghi
 * lại được. Khóa đang có màn theo dõi thì chỉ trống đi, không tự GET: nơi gọi phải làm mới sau đó.
 *
 * `keepId`: giữ chi tiết và thư gốc của thư này. `goneId`: thư vừa mất, bỏ luôn khóa chi tiết để lần
 * làm mới không GET lại.
 */
export function purgeMails(
  queryClient: QueryClient,
  userId: number | null,
  { keepId, goneId }: { keepId?: number; goneId?: number } = {},
): void {
  const cache = queryClient.getQueryCache();
  for (const query of MAIL_KEYS.flatMap((queryKey) => cache.findAll({ queryKey }))) {
    const [, kind, owner, target] = query.queryKey;
    if (owner !== userId || (keepId !== undefined && target === keepId)) {
      continue;
    }
    // Khung thư gốc mất theo chi tiết và tự đọc lại sau. Còn khóa thì lần làm mới sẽ GET thừa.
    if (kind === 'source' || target === goneId) {
      discardQuery(queryClient, query);
    } else {
      emptyQuery(queryClient, query);
    }
  }
}

/**
 * Làm mới mọi khóa thư đang có màn theo dõi. `exceptId`: thư vừa bị từ chối, màn của nó chưa kịp tắt
 * truy vấn nên phải bỏ qua, nếu không sẽ tự GET lại khi người dùng chưa bấm thử lại.
 */
export function refreshMails(
  queryClient: QueryClient,
  { exceptId }: { exceptId?: number | null } = {},
): void {
  for (const queryKey of MAIL_KEYS) {
    void queryClient.invalidateQueries({
      queryKey,
      predicate: (query) => query.queryKey[3] !== exceptId,
    });
  }
}

/** Xóa mọi kết quả tìm máy của người dùng khỏi cache, khi có máy họ không còn được thấy. */
export function dropEquipmentSearches(queryClient: QueryClient, userId: number | null): void {
  // Bỏ phần tham số tìm thì khóa còn lại là tiền tố chung.
  const queryKey = equipmentKeys.listEquipment(userId).slice(0, 3);
  for (const query of queryClient.getQueryCache().findAll({ queryKey })) {
    evictQuery(queryClient, query);
  }
}

/**
 * Máy chủ vừa che máy hoặc liên hệ mà bản cũ còn thấy, vì người dùng không còn thấy trạm của máy. Các
 * thay đổi khác là chuyện nghiệp vụ, nháp vẫn dùng được.
 */
export const hidesMore = (before: EmailDetailDto, after: EmailDetailDto): boolean =>
  (!before.manual?.equipment_hidden && after.manual?.equipment_hidden === true) ||
  (Boolean(before.parsed?.enrich) && !after.parsed?.enrich);

export function useListEmailQueue(
  query: Partial<ListEmailQueueQuery> | undefined,
  epoch: number,
  enabled = true,
): UseQueryResult<Page<EmailListItemDto>, Error> {
  const onRefused = useQueueRefused(epoch);
  const { ready, userId, isReadyNow } = useSessionReady({ permission: 'email.handle' });
  return useScopedQuery<Page<EmailListItemDto>>({
    queryKey: mailboxKeys.queue(userId, query, epoch),
    ready,
    isReadyNow: () => isReadyNow() && currentQueueEpoch() === epoch,
    queryFn: (signal) => listEmailQueue(http, query, signal),
    onRefused,
    enabled,
  });
}

/**
 * Ba lệnh ghi của mọi thư dùng chung khóa này vì máy chủ tính lại cả chuỗi thư cùng sự cố; lệnh
 * kiểm tay ở EM-03 khóa riêng từng thư nên khi thu hồi quyền hoặc phạm vi sẽ báo trực tiếp qua
 * `mail-marks` để đóng hộp đang mở và tải lại dữ liệu.
 */
export const MAILBOX_LOCK_ID = 'mailbox-write';

export const MAILBOX_CANCEL_KEYS = [...MAIL_KEYS] as const;

export const MAILBOX_INVALIDATION_KEYS = [...MAIL_KEYS, ['audit']] as const;

/** Máy chủ trả 403 hoặc 404: người dùng không còn được thấy bản ghi này. */
export const isDeniedError = (error: unknown): error is ApiRequestError =>
  error instanceof ApiRequestError && (error.status === 403 || error.status === 404);

/** Lệnh bị từ chối vì thư hoặc mẫu của thư đã khác bản đang hiện. */
export const isOutdatedMailError = (error: unknown): boolean =>
  isStaleVersionError(error) ||
  (error instanceof ApiRequestError &&
    (error.code === 'EMAIL_STATE_NOT_ALLOWED' || error.code === 'EMAIL_TEMPLATE_OFF'));

export interface EmailActionsHandle {
  deps: ScopedWriteDeps;
  scopeGenAtRender: number;
  /** Chung cho mọi thư: lệnh của thư nào đang chạy cũng khác `idle`. */
  syncState: ScopedSyncState;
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
 * Có kết quả thì bỏ mọi thư và mọi kết quả tìm máy, rồi đọc lại từ máy chủ. Bản thư trong kết quả ghi
 * không bao giờ vào cache, vì không biết bản đó hay bản GET giữa chừng mới hơn. Dọn ngay trong
 * `request`, cả khi đang đăng xuất: đăng xuất có thể hỏng, rồi màn cũ được dựng lại từ cache.
 */
export function useEmailActions(id: number): EmailActionsHandle {
  const { userId, isReadyNow } = useSessionReady({ permission: 'email.handle' });
  const { deps, scopeGenAtRender } = useScopedWrite();
  const syncState = useScopedWriteState(userId, scopeGenAtRender, MAILBOX_LOCK_ID);

  const write = useCallback(
    async (
      expectedScope: number,
      send: () => Promise<EmailActionResultDto>,
    ): Promise<ScopedWriteResult<EmailActionResultDto>> => {
      const { queryClient, getScopeGeneration } = deps;
      const isScopeCurrent = () => getScopeGeneration() === expectedScope;
      const detail = { queryKey: mailboxKeys.detail(userId, id), exact: true };
      const dropCopies = (goneId?: number) => {
        purgeMails(queryClient, userId, { goneId });
        dropEquipmentSearches(queryClient, userId);
      };
      const hide = (error: ApiRequestError | null) => {
        markMailHidden(userId, expectedScope, id, error);
        if (error?.status === 403) {
          evictReviews(queryClient, userId);
        } else {
          forgetReviewedMail(queryClient, userId, id);
        }
        dropCopies(id);
      };
      const handleError = async (error: unknown) => {
        if (isDeniedError(error)) {
          hide(error);
          // Lệnh hỏng thì lõi ghi không làm mới gì.
          refreshMails(queryClient);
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
      const result = await runScopedWrite<EmailActionResultDto>(deps, {
        ready: isReadyNow(),
        userId,
        expectedScope,
        lockId: MAILBOX_LOCK_ID,
        cancelKeys: MAILBOX_CANCEL_KEYS,
        invalidateKeys: MAILBOX_INVALIDATION_KEYS,
        refreshSession: 'never',
        request: async (ctx) => {
          let data: EmailActionResultDto;
          try {
            data = await send();
          } catch (error) {
            if (isScopeCurrent()) {
              await handleError(error);
            }
            throw error;
          }
          if (isScopeCurrent()) {
            if (data.email === null) {
              hide(null);
            } else {
              dropCopies();
            }
          }
          ctx.assertScope();
          return data;
        },
      });
      if (result.status === 'succeeded') {
        // Cache đã trống nên màn nào có nút cũng đã đọc lại sau lệnh này, không phải chờ thêm GET. Mở
        // ở đây thay vì ở trang, vì người dùng có thể đã rời trang.
        acknowledgeScopedReload(userId, expectedScope, MAILBOX_LOCK_ID);
      }
      return isScopeCurrent() ? result : { status: 'stale' };
    },
    [deps, isReadyNow, userId, id],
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

  return { deps, scopeGenAtRender, syncState, updateManual, ignore, reprocess };
}
