import { useQuery } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeferred } from '../../../test/helpers/deferred';
import { apiError } from '../../../test/helpers/customers';
import { createTestQueryClient, hookWrapper } from '../../../test/helpers/query';
import { useDeniedQuery } from './useDeniedQuery';

const KEY = ['denied', 'a'];
const REFRESH_MS = 60_000;

describe('useDeniedQuery', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    [403, 'FORBIDDEN'],
    [404, 'NOT_FOUND'],
  ])(
    'GET nền nhận %i: observer trống ngay khi React chưa áp tùy chọn mới, hẹn giờ đã tắt, 0 GET thêm; thử lại thì GET đúng một lần',
    async (status, code) => {
      const gets: ReturnType<typeof createDeferred<string>>[] = [];
      const client = createTestQueryClient();
      const { result } = renderHook(
        () => {
          const denied = useDeniedQuery(KEY);
          const query = useQuery({
            queryKey: KEY,
            queryFn: () => {
              const next = createDeferred<string>();
              gets.push(next);
              return next.promise;
            },
            enabled: denied.deniedError === null,
            refetchInterval: REFRESH_MS,
          });
          return { denied, data: query.data };
        },
        { wrapper: hookWrapper(client) },
      );
      const flush = () => act(() => vi.advanceTimersByTimeAsync(1));
      gets[0]!.resolve('bản đầu');
      await flush();
      expect(result.current.data).toBe('bản đầu');
      const old = client.getQueryCache().find({ queryKey: KEY, exact: true })!;
      expect(old.observers.length).toBe(1);
      const observer = old.observers[0]!;
      const { options } = observer;

      act(() => void client.refetchQueries({ queryKey: KEY }));
      expect(gets.length).toBe(2);
      let atDenial: unknown;
      await act(async () => {
        gets[1]!.reject(apiError(status, code));
        for (let tick = 0; tick < 50 && old.state.status !== 'error'; tick += 1) {
          await Promise.resolve();
        }
        vi.advanceTimersByTime(REFRESH_MS);
        atDenial = {
          isOptionsKept: observer.options === options && options.enabled === true,
          shown: observer.getCurrentResult().data as unknown,
          hasKey: client.getQueryCache().find({ queryKey: KEY, exact: true }) !== undefined,
          gets: gets.length,
        };
      });
      expect(atDenial).toEqual({ isOptionsKept: true, shown: undefined, hasKey: false, gets: 2 });
      await flush();
      expect(result.current.denied.deniedError?.status).toBe(status);
      expect(result.current.data).toBeUndefined();
      await act(() => vi.advanceTimersByTimeAsync(2 * REFRESH_MS));
      expect(gets.length).toBe(2);

      act(() => result.current.denied.retry());
      await flush();
      expect(gets.length).toBe(3);
      expect(result.current.denied.deniedError).toBeNull();
      gets[2]!.resolve('bản mới');
      await flush();
      expect(result.current.data).toBe('bản mới');
      expect(gets.length).toBe(3);
    },
  );
});
