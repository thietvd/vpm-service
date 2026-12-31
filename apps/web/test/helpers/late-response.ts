import { act } from '@testing-library/react';
import type { Http } from '@vpm/api-client';
import type { MockInstance } from 'vitest';

export type HttpRequestSpy = MockInstance<Http['request']>;

export function lateCall(spy: HttpRequestSpy, method: string, path: string): Promise<unknown> {
  const index = spy.mock.calls.findIndex(
    ([calledMethod, calledPath]) => calledMethod === method && calledPath === path,
  );
  if (index < 0) {
    throw new Error('Không tìm thấy lời gọi HTTP khớp phương thức và đường dẫn');
  }
  const result = spy.mock.results[index];
  if (!result || result.type !== 'return') {
    throw new Error('Lời gọi HTTP khớp không trả về lời hứa');
  }
  return result.value;
}

export async function settleLate(
  release: () => void,
  late: Promise<unknown> | null,
  sentinel: () => Promise<unknown>,
): Promise<void> {
  await act(async () => {
    release();
    if (late !== null) {
      await late.catch(() => undefined);
    }
    await sentinel();
  });
}
