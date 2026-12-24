import { useLayoutEffect, useRef, type RefObject } from 'react';

const isFocusLost = () =>
  document.activeElement === null || document.activeElement === document.body;

/**
 * Trả tiêu điểm khi đóng hộp, cho màn chỉ dựng hộp lúc đang mở. Mantine chỉ tự trả khi `opened` đổi từ
 * true sang false, còn ở đây hộp luôn có `opened` và bị gỡ khỏi cây.
 *
 * Gọi ở màn chứa hộp, `openSeq` là mã lượt mở hoặc null khi không có hộp. Đóng hộp thì về phần tử giữ
 * tiêu điểm lúc mở, phần tử đó không còn hoặc đang khóa thì về `fallbackRef` (cần `tabIndex={-1}`).
 * Rời màn thì hook bị gỡ cùng màn nên không đặt tiêu điểm.
 */
export function useReturnFocus(
  openSeq: number | null,
  fallbackRef: RefObject<HTMLElement | null>,
): void {
  const openerRef = useRef<Element | null>(null);

  // Chạy ngay trong lần dựng: lúc mở thì Mantine chưa chuyển tiêu điểm vào hộp (nó hẹn giờ), lúc đóng
  // thì hộp vừa bị gỡ và nút đã có trạng thái khóa mới.
  useLayoutEffect(() => {
    if (openSeq !== null) {
      // Hộp này đóng và hộp khác mở trong cùng một lượt thì tiêu điểm đang ở body: giữ nút ban đầu.
      if (openerRef.current === null || !isFocusLost()) {
        openerRef.current = document.activeElement;
      }
      return;
    }
    const opener = openerRef.current;
    openerRef.current = null;
    // Tiêu điểm nằm trong hộp thì về body khi hộp bị gỡ. Ở chỗ khác là do người dùng chọn.
    if (opener === null || !isFocusLost() || document.querySelector('[role="dialog"]') !== null) {
      return;
    }
    const canReturn =
      opener instanceof HTMLElement &&
      opener !== document.body &&
      opener.isConnected &&
      !opener.matches(':disabled');
    (canReturn ? opener : fallbackRef.current)?.focus({ preventScroll: true });
  }, [openSeq, fallbackRef]);
}
