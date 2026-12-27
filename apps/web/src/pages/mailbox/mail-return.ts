import { useCallback } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';

export const MAILBOX_PATH = '/hop-thu';
export const QUEUE_PATH = '/hang-doi-thu';
const FROM_QUEUE = 'hang-doi';

type MailListMark = 'fromMailbox' | 'fromQueue';

/** Dấu gắn vào lần mở chi tiết từ danh sách: mục lịch sử ngay trước đó chắc chắn là danh sách. */
export const FROM_MAILBOX_STATE = { fromMailbox: true } satisfies Partial<
  Record<MailListMark, true>
>;
export const FROM_QUEUE_STATE = { fromQueue: true } satisfies Partial<Record<MailListMark, true>>;

export const mailPath = (id: number) => `${MAILBOX_PATH}/${id}`;
export const queuedMailPath = (id: number) => `${mailPath(id)}?tu=${FROM_QUEUE}`;

const hasMark = (state: unknown, mark: MailListMark): boolean =>
  typeof state === 'object' && state !== null && (state as Record<string, unknown>)[mark] === true;

/** Đường về danh sách của trang chi tiết. */
export function useMailReturn(): { isFromQueue: boolean; returnToList: () => void } {
  const navigate = useNavigate();
  const { state } = useLocation() as { state: unknown };
  const [searchParams] = useSearchParams();
  const isFromQueue = searchParams.get('tu') === FROM_QUEUE;
  const canGoBack = hasMark(state, isFromQueue ? 'fromQueue' : 'fromMailbox');

  const returnToList = useCallback(() => {
    if (canGoBack) {
      // Danh sách nhớ thẻ, trang và lọc theo mục lịch sử, nên phải lùi đúng mục đó.
      void navigate(-1);
    } else {
      void navigate(isFromQueue ? QUEUE_PATH : MAILBOX_PATH);
    }
  }, [navigate, canGoBack, isFromQueue]);

  return { isFromQueue, returnToList };
}

interface NoticeOwner {
  userId: number | null;
  scope: number;
}

/**
 * Lời báo cho danh sách sắp hiện. `navigate(-1)` không mang theo được dữ liệu, nên giữ ở đây. Chỉ có
 * trong bộ nhớ và chỉ đọc một lần: tải lại trang hay bấm Back đều không hiện lại.
 */
let leftScopeOwner: NoticeOwner | null = null;

export function announceLeftScope(owner: NoticeOwner): void {
  leftScopeOwner = owner;
}

/** Sai người hoặc sai phiên thì coi như không có. */
export const isLeftScopeAnnounced = ({ userId, scope }: NoticeOwner): boolean =>
  leftScopeOwner !== null && leftScopeOwner.userId === userId && leftScopeOwner.scope === scope;

export function clearLeftScope(): void {
  leftScopeOwner = null;
}
