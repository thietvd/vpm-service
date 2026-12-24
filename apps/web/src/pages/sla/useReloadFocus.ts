import { useCallback, useLayoutEffect, useRef } from 'react';

const findDialog = (button: HTMLButtonElement) => button.closest<HTMLElement>('[role="dialog"]');

/**
 * Giữ tiêu điểm trong hộp quanh nút "Thử lại". Nút bị khóa hoặc biến mất khi đang giữ tiêu điểm thì
 * trình duyệt đưa tiêu điểm về body, nên chuyển sang khung hộp trước. Tải lỗi và nút mở lại thì trả
 * về nút, trừ khi người dùng đã sang chỗ khác. Trả ref để gắn vào nút.
 *
 * Nút không nằm trong hộp thì truyền `findHolder` để tìm khung thay thế, khung đó phải nhận được tiêu
 * điểm (`tabIndex={-1}`). Hàm này phải ổn định giữa các lần dựng.
 */
export function useReloadFocus(
  isReloading: boolean,
  findHolder: (button: HTMLButtonElement) => HTMLElement | null = findDialog,
): (button: HTMLButtonElement) => () => void {
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  /** Khung đang giữ tiêu điểm thay cho nút. */
  const holderRef = useRef<HTMLElement | null>(null);

  const holdFocus = useCallback(
    (button: HTMLButtonElement) => {
      const holder = findHolder(button);
      if (holder !== null && document.activeElement === button) {
        holder.focus({ preventScroll: true });
        holderRef.current = holder;
      }
    },
    [findHolder],
  );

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
