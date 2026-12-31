import { ApiRequestError } from '@vpm/api-client';
import { useCallback, useState, useSyncExternalStore } from 'react';

/**
 * Kết quả ghi mà mọi lượt mở của một thư phải biết, kể cả khi lượt đã gửi lệnh không còn. Phiên đổi
 * thì `SessionProvider` dọn kho này, nên tệp này không được nhập gì từ phần phiên.
 */
interface MailMarks {
  /** Không còn được thấy thư. `error` là `null` khi lệnh thành công nhưng thư rời phạm vi. */
  hidden: { seq: number; error: ApiRequestError | null } | null;
  /** Số thứ tự của lần cuối máy chủ báo bản đang hiện là cũ. */
  outdated: number | null;
}

export interface RevocationMarks {
  mails: number;
  denied: number;
}

export interface MailHiddenEvent {
  userId: number | null;
  scope: number;
  emailId: number;
  seq: number;
}

const NO_MARKS: MailMarks = { hidden: null, outdated: null };
const NO_REVOCATIONS: RevocationMarks = { mails: 0, denied: 0 };
const mailMarks = new Map<string, MailMarks>();
const revocations = new Map<number | null, RevocationMarks>();
const listeners = new Set<() => void>();
const mailHiddenListeners = new Set<(event: MailHiddenEvent) => void>();
/** Không đếm lại từ đầu khi dọn kho, vì lượt đang mở so dấu theo số này. */
let lastSeq = 0;

const keyOf = (userId: number | null, scope: number, id: number) => `${userId}:${scope}:${id}`;

function notify(): void {
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Khóa không còn dấu nào thì bỏ hẳn. */
function patchMarks(key: string, patch: Partial<MailMarks>): void {
  const next = { ...(mailMarks.get(key) ?? NO_MARKS), ...patch };
  if (next.hidden === null && next.outdated === null) {
    mailMarks.delete(key);
  } else {
    mailMarks.set(key, next);
  }
  notify();
}

/** Số thứ tự hiện tại; màn, thẻ, hộp chụp lại lúc được dựng. */
export function currentMarkSeq(): number {
  return lastSeq;
}

/** Thư bị báo mất sau số `since`. */
export function isMailHiddenSince(
  userId: number | null,
  scope: number,
  id: number,
  since: number,
): boolean {
  const hidden = mailMarks.get(keyOf(userId, scope, id))?.hidden ?? null;
  return hidden !== null && hidden.seq > since;
}

/** Nghe sự kiện mất thư ngay khi `markMailHidden` đặt dấu xong (phát đồng bộ, đúng một lần). */
export function subscribeMailHidden(listener: (event: MailHiddenEvent) => void): () => void {
  mailHiddenListeners.add(listener);
  return () => {
    mailHiddenListeners.delete(listener);
  };
}

/** Chỉ giữ mã HTTP và mã lỗi, đủ để dịch câu báo. Lời và chi tiết của lỗi có thể chứa dữ liệu. */
export function markMailHidden(
  userId: number | null,
  scope: number,
  id: number,
  error: ApiRequestError | null,
): void {
  lastSeq += 1;
  const seq = lastSeq;
  patchMarks(keyOf(userId, scope, id), {
    hidden: {
      seq,
      error: error === null ? null : new ApiRequestError(error.status, error.code, error.code),
    },
  });
  const event: MailHiddenEvent = { userId, scope, emailId: id, seq };
  for (const listener of Array.from(mailHiddenListeners)) {
    listener(event);
  }
}

export function markMailOutdated(userId: number | null, scope: number, id: number): void {
  lastSeq += 1;
  patchMarks(keyOf(userId, scope, id), { outdated: lastSeq });
}

/** Người dùng vừa mất quyền xem thư (403): đóng mọi hộp/thư gốc/thông báo và bỏ kết quả lệnh đang gửi. */
export function markMailsRevoked(userId: number | null): void {
  lastSeq += 1;
  revocations.set(userId, { mails: lastSeq, denied: lastSeq });
  notify();
}

/** Phạm vi xem thư vừa thay đổi (404 ở luồng khác): đóng hộp/thư gốc và tải lại, vẫn xử lý lệnh đã gửi. */
export function markMailsReloaded(userId: number | null): void {
  lastSeq += 1;
  const prev = revocations.get(userId) ?? NO_REVOCATIONS;
  revocations.set(userId, { mails: lastSeq, denied: prev.denied });
  notify();
}

/** Số thứ tự của lần cuối; 0 khi chưa có. Đọc đồng bộ cho các guard không theo dõi render. */
export function getRevocations(userId: number | null): RevocationMarks {
  return revocations.get(userId) ?? NO_REVOCATIONS;
}

/** Số thứ tự của lần cuối; 0 khi chưa có. Dùng chung `lastSeq`, đọc bằng `useSyncExternalStore`; ảnh chụp phải giữ nguyên tham chiếu khi số không đổi. */
export function useRevocations(userId: number | null): RevocationMarks {
  return useSyncExternalStore(subscribe, () => getRevocations(userId));
}

export function clearMailMarks(): void {
  if (mailMarks.size > 0 || revocations.size > 0) {
    mailMarks.clear();
    revocations.clear();
    notify();
  }
}

export interface MailMarksHandle {
  /** Chỉ có khi dấu đến sau lúc màn được dựng: mở lại từ đầu thì được đọc lại như thường. */
  hidden: { error: ApiRequestError | null } | null;
  /** Mốc của lần mở hoặc lần thử lại hiện tại, để hỏi `isMailHiddenSince` ngay trước khi gửi GET. */
  openSeq: number;
  /** Người dùng bấm thử lại. */
  dismissHidden: () => void;
  isOutdated: boolean;
  /** Gọi khi đã có bản GET mới hơn dấu. Dấu đến sau lần dựng này thì còn nguyên. */
  clearOutdated: () => void;
}

export function useMailMarks(userId: number | null, scope: number, id: number): MailMarksHandle {
  const key = keyOf(userId, scope, id);
  const { hidden, outdated } = useSyncExternalStore(
    subscribe,
    () => mailMarks.get(key) ?? NO_MARKS,
  );
  const [seenSeq, setSeenSeq] = useState(() => lastSeq);
  const clearOutdated = useCallback(() => {
    if (outdated !== null && mailMarks.get(key)?.outdated === outdated) {
      patchMarks(key, { outdated: null });
    }
  }, [outdated, key]);
  return {
    hidden: hidden !== null && hidden.seq > seenSeq ? hidden : null,
    openSeq: seenSeq,
    dismissHidden: () => setSeenSeq((seq) => hidden?.seq ?? seq),
    isOutdated: outdated !== null,
    clearOutdated,
  };
}
