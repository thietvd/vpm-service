// Dùng cho màn có dữ liệu cá nhân hoặc mật khẩu. Testing Library mặc định nối DOM và tên phần tử
// vào thông báo lỗi. Chỉ cần nhập tệp này là mọi lỗi tìm phần tử chỉ còn một câu cố định.
import { configure, waitFor } from '@testing-library/react';

const FIXED_ELEMENT_ERROR = 'Không tìm thấy phần tử cần kiểm';

configure({ getElementError: () => new Error(FIXED_ELEMENT_ERROR) });

/** Chờ điều kiện đúng. Hết hạn thì chỉ báo fixedMessage, không kèm lỗi gốc hay DOM. */
export async function waitForSafe(
  check: () => boolean,
  fixedMessage: string,
  options?: { timeout?: number },
): Promise<void> {
  try {
    await waitFor(() => {
      if (!check()) throw new Error(fixedMessage);
    }, options);
  } catch {
    throw new Error(fixedMessage);
  }
}
