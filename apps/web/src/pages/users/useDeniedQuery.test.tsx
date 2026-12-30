import { hashKey, useQuery, type Query, type QueryClient } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeferred } from '../../../test/helpers/deferred';
import { apiError, settle } from '../../../test/helpers/customers';
import { createTestQueryClient, hookWrapper } from '../../../test/helpers/query';
import { createFakeSession, makeMe } from '../../../test/helpers/session';
import { isReadHeld } from '../../queries/held-reads';
import { useScopedQuery } from '../../queries/scoped-query';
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

describe('từ lúc bị từ chối tới lúc màn dựng xong, khóa bị chặn đọc', () => {
  const KEY_B = ['denied', 'b'];

  function setup() {
    const client = createTestQueryClient();
    const wrapper = createFakeSession({ me: makeMe({ id: 5 }) }).createWrapper(client);
    /** Mọi GET ra mạng, theo thứ tự. */
    const gets: { name: string; reply: ReturnType<typeof createDeferred<string>> }[] = [];
    const useRead = (queryKey: string[]) => {
      const denied = useDeniedQuery(queryKey);
      const query = useScopedQuery<string>({
        queryKey,
        ready: true,
        isReadyNow: () => true,
        queryFn: () => {
          const reply = createDeferred<string>();
          gets.push({ name: queryKey[1]!, reply });
          return reply.promise;
        },
        enabled: denied.deniedError === null,
      });
      return { status: denied.deniedError?.status, retry: denied.retry, data: query.data };
    };
    const openScreen = (initialKey = KEY) =>
      renderHook(({ queryKey }) => useRead(queryKey), {
        wrapper,
        initialProps: { queryKey: initialKey },
      });
    return { client, wrapper, gets, useRead, openScreen };
  }

  const findQuery = (client: QueryClient) =>
    client.getQueryCache().find({ queryKey: KEY, exact: true })!;

  /** Mọi nơi xem đang đăng ký, và cách áp lại tùy chọn của lần dựng trước. */
  const watch = (query: Query) =>
    query.observers.map((observer) => {
      const { options } = observer;
      return {
        observer,
        replay: () => {
          // Đối chứng: đúng khe, React chưa tắt truy vấn.
          expect([observer.options.enabled, options.enabled]).toEqual([true, true]);
          observer.setOptions(options);
        },
      };
    });

  /** GET sau cùng bị từ chối. `inGap` chạy ngay sau đó, trong cùng nhịp, trước khi React dựng lại. */
  async function deny(
    client: QueryClient,
    gets: ReturnType<typeof setup>['gets'],
    inGap: () => void,
    status = 403,
  ) {
    const query = findQuery(client);
    await act(async () => {
      gets.at(-1)!.reply.reject(apiError(status, 'FORBIDDEN'));
      for (let tick = 0; tick < 50 && query.state.status !== 'error'; tick += 1) {
        await Promise.resolve();
      }
      expect(query.state.status).toBe('error');
      inGap();
    });
    await settle();
  }

  async function answer(gets: ReturnType<typeof setup>['gets'], data: string) {
    gets.at(-1)!.reply.resolve(data);
    await settle();
  }

  it.each([403, 404])(
    'nhận %i, áp lại tùy chọn cũ rồi làm mới khi nơi xem còn đăng ký: 0 GET; thử lại thì đúng một GET',
    async (status) => {
      const { client, gets, openScreen } = setup();
      const { result } = openScreen();
      await answer(gets, 'bản đầu');
      expect(result.current.data).toBe('bản đầu');
      act(() => void client.refetchQueries({ queryKey: KEY }));
      expect(gets.length).toBe(2);
      const [watched] = watch(findQuery(client));
      let shown: unknown = 'chưa đọc';
      await deny(
        client,
        gets,
        () => {
          watched!.replay();
          void client.invalidateQueries({ queryKey: KEY });
          shown = watched!.observer.getCurrentResult().data;
        },
        status,
      );
      expect(shown).toBeUndefined();
      expect(result.current).toMatchObject({ status, data: undefined });
      expect(gets.length).toBe(2);
      expect(isReadHeld(client, hashKey(KEY))).toBe(false);

      act(() => result.current.retry());
      await settle();
      expect(gets.length).toBe(3);
      await answer(gets, 'bản mới');
      expect(result.current).toMatchObject({ status: undefined, data: 'bản mới' });
      expect(gets.length).toBe(3);
    },
  );

  it('hai nơi cùng khóa: cả hai nhận lỗi, 0 GET thêm; thử lại cả hai thì đúng một GET', async () => {
    const { client, wrapper, gets, useRead } = setup();
    const { result } = renderHook(() => [useRead(KEY), useRead(KEY)], { wrapper });
    const watched = watch(findQuery(client));
    expect(watched.length).toBe(2);
    await deny(client, gets, () => watched.forEach(({ replay }) => replay()));
    expect(result.current.map(({ status }) => status)).toEqual([403, 403]);
    expect(gets.length).toBe(1);

    act(() => result.current.forEach(({ retry }) => retry()));
    await settle();
    expect(gets.length).toBe(2);
    await answer(gets, 'bản mới');
    expect(result.current.map(({ data }) => data)).toEqual(['bản mới', 'bản mới']);
    expect(gets.length).toBe(2);
  });

  it('hai màn cùng khóa, một màn bị gỡ ngay: màn còn lại vẫn bị chặn tới khi dựng xong', async () => {
    const { client, gets, openScreen } = setup();
    const first = openScreen();
    const second = openScreen();
    const watched = watch(findQuery(client));
    expect(watched.length).toBe(2);
    let isHeldAfterFirst = false;
    await deny(client, gets, () => {
      first.unmount();
      isHeldAfterFirst = isReadHeld(client, hashKey(KEY));
      watched[1]!.replay();
    });
    expect(isHeldAfterFirst).toBe(true);
    expect(second.result.current.status).toBe(403);
    expect(gets.length).toBe(1);
    expect(isReadHeld(client, hashKey(KEY))).toBe(false);
  });

  it('màn bị gỡ trước khi React dựng lại: không sót dấu, màn mở sau đọc được ngay', async () => {
    const { client, gets, openScreen } = setup();
    const { unmount } = openScreen();
    await deny(client, gets, unmount);
    expect(isReadHeld(client, hashKey(KEY))).toBe(false);
    const reopened = openScreen();
    await settle();
    expect(gets.length).toBe(2);
    await answer(gets, 'bản mới');
    expect(reopened.result.current).toMatchObject({ status: undefined, data: 'bản mới' });
  });

  it('đổi khóa trong cùng nhịp: khóa mới đọc đúng một lần, khóa cũ không sót dấu', async () => {
    const { client, gets, openScreen } = setup();
    const { result, rerender } = openScreen();
    await deny(client, gets, () => rerender({ queryKey: KEY_B }));
    expect(gets.map(({ name }) => name)).toEqual(['a', 'b']);
    await answer(gets, 'bản của b');
    expect(result.current).toMatchObject({ status: undefined, data: 'bản của b' });
    expect(isReadHeld(client, hashKey(KEY))).toBe(false);

    const other = openScreen();
    await settle();
    expect(gets.map(({ name }) => name)).toEqual(['a', 'b', 'a']);
    await answer(gets, 'bản của a');
    expect(other.result.current.data).toBe('bản của a');
  });

  it('thử lại rồi bị từ chối lần nữa: lần hai cũng chặn, thử lại nữa vẫn đọc được', async () => {
    const { client, gets, openScreen } = setup();
    const { result } = openScreen();
    for (const round of [1, 2]) {
      expect(gets.length).toBe(round);
      const [watched] = watch(findQuery(client));
      await deny(client, gets, () => watched!.replay());
      expect(result.current.status).toBe(403);
      expect(gets.length).toBe(round);
      expect(isReadHeld(client, hashKey(KEY))).toBe(false);
      act(() => result.current.retry());
      await settle();
    }
    expect(gets.length).toBe(3);
    await answer(gets, 'bản mới');
    expect(result.current).toMatchObject({ status: undefined, data: 'bản mới' });
  });

  it('lỗi của một GET cũ khác báo thêm trong cùng nhịp: không sót dấu', async () => {
    const { client, gets, openScreen } = setup();
    const { result } = openScreen();
    const query = findQuery(client);
    await deny(client, gets, () =>
      client.getQueryCache().notify({
        type: 'updated',
        query,
        action: { type: 'error', error: apiError(404, 'NOT_FOUND') },
      }),
    );
    expect(result.current.status).toBe(404);
    expect(isReadHeld(client, hashKey(KEY))).toBe(false);
  });
});
