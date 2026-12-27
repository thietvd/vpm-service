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

const NO_MARKS: MailMarks = { hidden: null, outdated: null };
const mailMarks = new Map<string, MailMarks>();
/** Máy vừa bị thu hồi quyền xem, theo số thứ tự của lần biết gần nhất. Chỉ có id trong khóa. */
const revokedEquipment = new Map<string, number>();
const listeners = new Set<() => void>();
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

/** Chỉ giữ mã HTTP và mã lỗi, đủ để dịch câu báo. Lời và chi tiết của lỗi có thể chứa dữ liệu. */
export function markMailHidden(
  userId: number | null,
  scope: number,
  id: number,
  error: ApiRequestError | null,
): void {
  lastSeq += 1;
  patchMarks(keyOf(userId, scope, id), {
    hidden: {
      seq: lastSeq,
      error: error === null ? null : new ApiRequestError(error.status, error.code, error.code),
    },
  });
}

export function markMailOutdated(userId: number | null, scope: number, id: number): void {
  lastSeq += 1;
  patchMarks(keyOf(userId, scope, id), { outdated: lastSeq });
}

/** Số để nhớ "tới lúc này": dấu đặt về sau luôn lớn hơn. */
export const currentMarkSeq = () => lastSeq;

export function markEquipmentRevoked(
  userId: number | null,
  scope: number,
  equipmentId: number,
): void {
  lastSeq += 1;
  revokedEquipment.set(keyOf(userId, scope, equipmentId), lastSeq);
  notify();
}

/** Máy có bị thu hồi sau mốc `sinceSeq` không. */
export function useIsEquipmentRevoked(
  userId: number | null,
  scope: number,
  equipmentId: number | null,
  sinceSeq: number,
): boolean {
  return useSyncExternalStore(
    subscribe,
    () =>
      equipmentId !== null &&
      (revokedEquipment.get(keyOf(userId, scope, equipmentId)) ?? 0) > sinceSeq,
  );
}

export function clearMailMarks(): void {
  if (mailMarks.size > 0 || revokedEquipment.size > 0) {
    mailMarks.clear();
    revokedEquipment.clear();
    notify();
  }
}

export interface MailMarksHandle {
  /** Chỉ có khi dấu đến sau lúc màn được dựng: mở lại từ đầu thì được đọc lại như thường. */
  hidden: { error: ApiRequestError | null } | null;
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
    dismissHidden: () => setSeenSeq((seq) => hidden?.seq ?? seq),
    isOutdated: outdated !== null,
    clearOutdated,
  };
}
