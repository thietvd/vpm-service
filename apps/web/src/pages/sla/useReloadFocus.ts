import { useCallback, useLayoutEffect, useRef } from 'react';

/**
 * Giữ tiêu điểm trong hộp quanh nút "Thử lại". Nút bị khóa hoặc biến mất khi đang giữ tiêu điểm thì
 * trình duyệt đưa tiêu điểm về body, nên chuyển sang khung hộp trước. Tải lỗi và nút mở lại thì trả
 * về nút, trừ khi người dùng đã sang chỗ khác. Trả ref để gắn vào nút.
 */
export function useReloadFocus(isReloading: boolean): (button: HTMLButtonElement) => () => void {
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  /** Khung hộp đang giữ tiêu điểm thay cho nút. */
  const holderRef = useRef<HTMLElement | null>(null);

  const holdFocus = useCallback((button: HTMLButtonElement) => {
    const dialog = button.closest<HTMLElement>('[role="dialog"]');
    if (dialog !== null && document.activeElement === button) {
      dialog.focus({ preventScroll: true });
      holderRef.current = dialog;
    }
  }, []);

  const attachButton = useCallback(
    (button: HTMLButtonElement) => {
      buttonRef.current = button;
      // React gọi hàm này trước khi gỡ nút khỏi trang, lúc nút còn giữ tiêu điểm.
      return () => {
        holdFocus(button);
        buttonRef.current = null;
      };
    },
    [holdFocus],
  );

  // Chạy sau mọi lần dựng: nút có thể biến mất rồi hiện lại trong lúc tải (chưa có nháp).
  useLayoutEffect(() => {
    if (isReloading) {
      if (buttonRef.current !== null) {
        holdFocus(buttonRef.current);
      }
      return;
    }
    const holder = holderRef.current;
    holderRef.current = null;
    if (holder !== null && document.activeElement === holder) {
      buttonRef.current?.focus({ preventScroll: true });
    }
  });

  return attachButton;
}
