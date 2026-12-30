import type { QueryClient } from '@tanstack/react-query';

/** Mỗi khóa đang bị chặn đọc, kèm dấu của từng nơi đang giữ. */
const heldReads = new WeakMap<QueryClient, Map<string, Set<symbol>>>();

/**
 * Chặn mọi GET của một khóa đọc qua `useScopedQuery`, có hiệu lực ngay. Dùng khi máy chủ vừa từ chối mà
 * React chưa kịp tắt truy vấn: tùy chọn cũ được áp lại hay một lượt làm mới đều không gửi gì ra mạng.
 * Mỗi lần gọi là một dấu riêng. Hàm trả về bỏ đúng dấu đó, khóa chỉ đọc lại được khi không còn dấu nào.
 */
export function holdReads(queryClient: QueryClient, queryHash: string): () => void {
  const held = heldReads.get(queryClient) ?? new Map<string, Set<symbol>>();
  heldReads.set(queryClient, held);
  const marks = held.get(queryHash) ?? new Set<symbol>();
  held.set(queryHash, marks);
  const mark = Symbol('held-read');
  marks.add(mark);
  return () => {
    marks.delete(mark);
    if (marks.size === 0 && held.get(queryHash) === marks) {
      held.delete(queryHash);
    }
  };
}

export function isReadHeld(queryClient: QueryClient, queryHash: string): boolean {
  return heldReads.get(queryClient)?.has(queryHash) ?? false;
}
