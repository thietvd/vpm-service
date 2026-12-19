// Chỉ dùng với Vitest. Chỉ truyền câu cố định vào fixedMessage để tránh lộ dữ liệu.
// Dùng tên tham số chung (actual, expected) để bộ quét không bắt nhầm.
import { expect } from 'vitest';

export function expectSafeEqual(actual: unknown, expected: unknown, fixedMessage: string): void {
  try {
    expect(actual).toEqual(expected);
  } catch {
    throw new Error(fixedMessage);
  }
}

export function expectSafeThrow(
  fn: () => unknown,
  expected: RegExp | string,
  fixedMessage: string,
): void {
  try {
    expect(fn).toThrow(expected);
  } catch {
    throw new Error(fixedMessage);
  }
}

export async function expectSafeRejects(
  promise: Promise<unknown>,
  shape: object,
  fixedMessage: string,
): Promise<void> {
  try {
    await expect(promise).rejects.toMatchObject(shape);
  } catch {
    throw new Error(fixedMessage);
  }
}
