import {
  hashKey,
  onlineManager,
  useQuery,
  type Query,
  type QueryClient,
} from '@tanstack/react-query';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import type { ApiRequestError } from '@vpm/api-client';
import { startTransition, useState } from 'react';
import { flushSync } from 'react-dom';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createDeferred } from '../../../test/helpers/deferred';
import { apiError, settle } from '../../../test/helpers/customers';
import { createTestQueryClient, hookWrapper } from '../../../test/helpers/query';
import { createFakeSession, makeMe } from '../../../test/helpers/session';
import { emptyQuery } from '../../queries/evict-query';
import { readDenial, subscribeRefusals } from '../../queries/read-denials';
import { useScopedQuery } from '../../queries/scoped-query';
import { useDeniedQuery, useKeepDenial } from './useDeniedQuery';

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

interface Place {
  queryKey: string[];
  isOn?: boolean;
  isReady?: boolean;
  /** Điều kiện đọc trực tiếp lúc gửi, có thể khác `isReady` của lần dựng. */
  isReadyNow?: boolean;
  /** Tên nơi gửi, để biết GET do nơi nào gửi. */
  by?: string;
  onRefused?: () => void;
}

describe('bị từ chối thì khóa bị chặn đọc tới khi bấm thử lại hoặc nơi xem cuối cùng rời khóa', () => {
  const KEY_B = ['denied', 'b'];
  const denialOf = (client: QueryClient, key = KEY) => readDenial(client, hashKey(key))?.status;

  afterEach(() => onlineManager.setOnline(true));

  function setup() {
    const client = createTestQueryClient();
    const session = createFakeSession({ me: makeMe({ id: 5 }) });
    const wrapper = session.createWrapper(client);
    /** Mọi GET ra mạng, theo thứ tự. */
    const gets: { name: string; by: string; reply: ReturnType<typeof createDeferred<string>> }[] =
      [];
    const optionsOf = (queryKey: string[], by = 'khác') => ({
      queryKey,
      queryFn: () => {
        const reply = createDeferred<string>();
        gets.push({ name: queryKey[1]!, by, reply });
        return reply.promise;
      },
    });
    const useRead = (
      queryKey: string[],
      onDenied?: () => void,
      {
        isOn = true,
        isReady = true,
        isReadyNow = isReady,
        by,
        onRefused,
      }: Omit<Place, 'queryKey'> = {},
    ) => {
      const denied = useDeniedQuery(queryKey, onDenied);
      const query = useScopedQuery<string>({
        ...optionsOf(queryKey, by),
        ready: isReady,
        isReadyNow: () => isReadyNow,
        enabled: isOn && denied.deniedError === null,
        onRefused,
      });
      return { status: denied.deniedError?.status, retry: denied.retry, data: query.data };
    };
    /** Nơi đọc cùng khóa mà không dùng `useDeniedQuery`. */
    const usePlainScoped = (queryKey: string[]) =>
      useScopedQuery<string>({ ...optionsOf(queryKey), ready: true, isReadyNow: () => true });
    const openScreen = (initialKey = KEY, reactStrictMode = false) =>
      renderHook(({ queryKey }) => useRead(queryKey), {
        wrapper,
        reactStrictMode,
        initialProps: { queryKey: initialKey },
      });
    const names = () => gets.map(({ name }) => name);
    /** Khóa và nơi gửi của mọi GET sau GET đầu. */
    const senders = () => gets.slice(1).map(({ name, by }) => `${name} do ${by}`);
    return {
      client,
      session,
      wrapper,
      gets,
      names,
      senders,
      optionsOf,
      useRead,
      usePlainScoped,
      openScreen,
    };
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
    inGap: () => unknown = () => undefined,
    status = 403,
  ) {
    const query = findQuery(client);
    await act(async () => {
      gets.at(-1)!.reply.reject(apiError(status, status === 404 ? 'NOT_FOUND' : 'FORBIDDEN'));
      // Chen vào ngay nhịp khóa vừa bị chặn, React chưa dựng lại lần nào.
      const isTold = () => readDenial(client, query.queryHash)?.status === status;
      for (let tick = 0; tick < 50 && !isTold(); tick += 1) {
        await Promise.resolve();
      }
      expect(isTold()).toBe(true);
      await inGap();
    });
    await settle();
  }

  async function answer(gets: ReturnType<typeof setup>['gets'], data: string) {
    gets.at(-1)!.reply.resolve(data);
    await settle();
  }

  async function setOnline(isOnline: boolean) {
    act(() => onlineManager.setOnline(isOnline));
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
      expect(denialOf(client)).toBe(status);

      act(() => result.current.retry());
      await settle();
      expect(denialOf(client)).toBeUndefined();
      expect(gets.length).toBe(3);
      await answer(gets, 'bản mới');
      expect(result.current).toMatchObject({ status: undefined, data: 'bản mới' });
      expect(gets.length).toBe(3);
    },
  );

  it.each([403, 404])(
    'GET đã bị GET sau thay rồi mới nhận %i: không chặn khóa, bản của GET sau được nhận',
    async (status) => {
      const { client, gets, openScreen } = setup();
      const { result } = openScreen();
      await answer(gets, 'bản đầu');
      act(() => void client.refetchQueries({ queryKey: KEY }));
      act(() => void client.refetchQueries({ queryKey: KEY }));
      expect(gets.length).toBe(3);
      gets[1]!.reply.reject(apiError(status, status === 404 ? 'NOT_FOUND' : 'FORBIDDEN'));
      await settle();
      expect(denialOf(client)).toBeUndefined();
      expect(result.current).toMatchObject({ status: undefined, data: 'bản đầu' });
      await answer(gets, 'bản mới');
      expect(result.current).toMatchObject({ status: undefined, data: 'bản mới' });
      expect(gets.length).toBe(3);
    },
  );

  it.each([403, 404])(
    'phạm vi phiên đổi khi GET đang chạy rồi GET đó nhận %i: không chặn khóa, đọc lại được',
    async (status) => {
      const { client, session, gets, openScreen } = setup();
      const { result, rerender } = openScreen();
      act(() => void session.bumpScopeGeneration());
      gets[0]!.reply.reject(apiError(status, status === 404 ? 'NOT_FOUND' : 'FORBIDDEN'));
      await settle();
      expect(denialOf(client)).toBeUndefined();
      expect(result.current).toMatchObject({ status: undefined, data: undefined });
      rerender({ queryKey: KEY });
      act(() => void client.refetchQueries({ queryKey: KEY }));
      expect(gets.length).toBe(2);
      await answer(gets, 'bản của phạm vi mới');
      expect(result.current).toMatchObject({ status: undefined, data: 'bản của phạm vi mới' });
    },
  );

  describe.each([403, 404])('nhận %i, mất mạng rồi tùy chọn cũ được áp lại', (status) => {
    async function denyThenPause() {
      const context = setup();
      const { client, gets, openScreen } = context;
      const screenOf = openScreen();
      const [watched] = watch(findQuery(client));
      await deny(
        client,
        gets,
        () => {
          onlineManager.setOnline(false);
          watched!.replay();
          // Đối chứng: lượt đọc treo thật, chưa chạy tới chốt chặn.
          expect(client.getQueryState(KEY)?.fetchStatus).toBe('paused');
        },
        status,
      );
      expect(screenOf.result.current.status).toBe(status);
      expect(gets.length).toBe(1);
      return { ...context, ...screenOf };
    }

    it('có mạng lại: 0 GET; thử lại thì đúng một GET', async () => {
      const { gets, result } = await denyThenPause();
      await setOnline(true);
      expect(gets.length).toBe(1);
      expect(result.current).toMatchObject({ status, data: undefined });
      act(() => result.current.retry());
      await settle();
      expect(gets.length).toBe(2);
      await answer(gets, 'bản mới');
      expect(result.current).toMatchObject({ status: undefined, data: 'bản mới' });
      expect(gets.length).toBe(2);
    });

    it('thử lại khi còn mất mạng: có mạng thì đúng một GET', async () => {
      const { gets, result } = await denyThenPause();
      act(() => result.current.retry());
      await settle();
      expect(gets.length).toBe(1);
      await setOnline(true);
      expect(gets.length).toBe(2);
      await answer(gets, 'bản mới');
      expect(result.current).toMatchObject({ status: undefined, data: 'bản mới' });
    });

    it('gỡ màn, rồi có mạng: 0 GET, không còn bản ghi; mở lại thì đúng một GET', async () => {
      const { client, gets, unmount, openScreen } = await denyThenPause();
      unmount();
      await settle();
      expect(denialOf(client)).toBeUndefined();
      await setOnline(true);
      expect(gets.length).toBe(1);
      const reopened = openScreen();
      await settle();
      expect(gets.length).toBe(2);
      await answer(gets, 'bản mới');
      expect(reopened.result.current).toMatchObject({ status: undefined, data: 'bản mới' });
    });
  });

  const CONTEXTS = ['trong sự kiện bấm', 'ngoài sự kiện', 'trong startTransition'] as const;

  /** Màn đổi được khóa. `act` do ca tự bọc, để gọi được cả trong nhịp bị từ chối. */
  function openSwitch({ useRead, wrapper }: ReturnType<typeof setup>) {
    const view: { current: ReturnType<typeof useRead> | null } = { current: null };
    let setKey: (queryKey: string[]) => void = () => undefined;
    let onClick: () => void = () => undefined;
    function Screen() {
      const [queryKey, setQueryKey] = useState(KEY);
      const read = useRead(queryKey);
      return (
        <button
          type="button"
          ref={() => {
            view.current = read;
            setKey = setQueryKey;
          }}
          onClick={() => onClick()}
        />
      );
    }
    render(<Screen />, { wrapper });
    const run = async (how: (typeof CONTEXTS)[number], change: () => void) => {
      if (how === 'trong sự kiện bấm') {
        onClick = change;
        fireEvent.click(screen.getByRole('button'));
      } else if (how === 'trong startTransition') {
        startTransition(change);
      } else {
        // Hết sự kiện bấm: React xếp cập nhật vào làn mặc định.
        await Promise.resolve();
        change();
      }
    };
    return { view, run, go: (key: string[]) => setKey(key) };
  }

  describe.each([403, 404])('nhận %i, thử lại và đổi khóa trong một nhịp', (status) => {
    it.each(CONTEXTS)(
      '%s: một GET cho khóa mới, 0 GET cho khóa cũ, quay lại khóa cũ thì đúng một GET',
      async (how) => {
        const context = setup();
        const { client, gets, names } = context;
        const { view, run, go } = openSwitch(context);
        await deny(client, gets, undefined, status);
        expect(view.current?.status).toBe(status);

        await act(() =>
          run(how, () => {
            view.current!.retry();
            go(KEY_B);
          }),
        );
        await settle();
        expect(names()).toEqual(['a', 'b']);
        expect([denialOf(client), denialOf(client, KEY_B)]).toEqual([undefined, undefined]);
        await answer(gets, 'bản của b');
        expect(view.current).toMatchObject({ status: undefined, data: 'bản của b' });

        act(() => go(KEY));
        await settle();
        expect(names()).toEqual(['a', 'b', 'a']);
        await answer(gets, 'bản của a');
        expect(view.current).toMatchObject({ status: undefined, data: 'bản của a' });
        expect(names()).toEqual(['a', 'b', 'a']);
      },
    );

    it.each(CONTEXTS)(
      '%s, React chưa kịp tắt truy vấn và tùy chọn cũ vừa được áp lại: vẫn 0 GET cho khóa cũ, một GET cho khóa mới',
      async (how) => {
        const context = setup();
        const { client, gets, names } = context;
        const { view, run, go } = openSwitch(context);
        const [watched] = watch(findQuery(client));
        await deny(
          client,
          gets,
          async () => {
            watched!.replay();
            await Promise.resolve();
            // Đối chứng: GET đã bị chặn, nơi xem vẫn đang bật.
            expect(client.getQueryState(KEY)).toMatchObject({
              status: 'pending',
              fetchStatus: 'idle',
            });
            expect(watched!.observer.options.enabled).toBe(true);
            let afterRetry: string[] = [];
            await run(how, () => {
              view.current!.retry();
              afterRetry = names();
              go(KEY_B);
            });
            expect(afterRetry).toEqual(['a']);
          },
          status,
        );
        expect(names()).toEqual(['a', 'b']);
        expect([denialOf(client), denialOf(client, KEY_B)]).toEqual([undefined, undefined]);
        await answer(gets, 'bản của b');
        expect(view.current).toMatchObject({ status: undefined, data: 'bản của b' });
        expect(names()).toEqual(['a', 'b']);

        act(() => go(KEY));
        await settle();
        expect(names()).toEqual(['a', 'b', 'a']);
        await answer(gets, 'bản của a');
        expect(view.current).toMatchObject({ status: undefined, data: 'bản của a' });
        expect(names()).toEqual(['a', 'b', 'a']);
      },
    );

    it.each(CONTEXTS)(
      '%s, React chưa kịp tắt truy vấn và tùy chọn cũ vừa được áp lại, chỉ thử lại: đúng một GET, không kẹt',
      async (how) => {
        const context = setup();
        const { client, gets, names } = context;
        const { view, run } = openSwitch(context);
        const [watched] = watch(findQuery(client));
        await deny(
          client,
          gets,
          async () => {
            watched!.replay();
            await Promise.resolve();
            await run(how, () => view.current!.retry());
          },
          status,
        );
        expect(names()).toEqual(['a', 'a']);
        expect(denialOf(client)).toBeUndefined();
        await answer(gets, 'bản mới');
        expect(view.current).toMatchObject({ status: undefined, data: 'bản mới' });
        expect(names()).toEqual(['a', 'a']);
      },
    );
  });

  it.each([403, 404])(
    'nhận %i, đổi khóa rồi quay lại bằng hai lần dựng liền nhau, không thử lại: hết lỗi cũ, đúng một GET mới',
    async (status) => {
      const context = setup();
      const { client, gets, names } = context;
      const { view, go } = openSwitch(context);
      await deny(client, gets, undefined, status);
      expect(view.current?.status).toBe(status);
      const afterRender: string[][] = [];
      // Không có vi tác vụ nào chạy giữa hai lần dựng.
      act(() => {
        flushSync(() => go(KEY_B));
        afterRender.push(names());
        flushSync(() => go(KEY));
        afterRender.push(names());
      });
      expect(afterRender).toEqual([
        ['a', 'b'],
        ['a', 'b', 'a'],
      ]);
      expect(view.current?.status).toBeUndefined();
      expect(denialOf(client)).toBeUndefined();
      await settle();
      expect(names()).toEqual(['a', 'b', 'a']);
      await answer(gets, 'bản mới');
      expect(view.current).toMatchObject({ status: undefined, data: 'bản mới' });
      expect(names()).toEqual(['a', 'b', 'a']);
    },
  );

  describe.each([403, 404])('nhận %i, hai nơi cùng khóa trên một màn', (status) => {
    /** X dựng trước nên effect của X chạy khi observer của Y còn giữ tùy chọn cũ. */
    function openPair(context: ReturnType<typeof setup>, x: Place, y: Place) {
      let setPlaces: (places: { x: Place; y: Place }) => void = () => undefined;
      const { result } = renderHook(
        () => {
          const [places, set] = useState({ x, y });
          setPlaces = set;
          return {
            x: context.useRead(places.x.queryKey, undefined, { ...places.x, by: 'X' }),
            y: context.useRead(places.y.queryKey, undefined, { ...places.y, by: 'Y' }),
          };
        },
        { wrapper: context.wrapper },
      );
      return { result, move: (places: { x: Place; y: Place }) => setPlaces(places) };
    }

    /** Bị từ chối, mọi nơi đang bật áp lại tùy chọn cũ, rồi Y thử lại và cả màn đổi sang `next`. */
    async function denyThenRetry(
      x: Place,
      y: Place,
      next: { x: Place; y: Place },
      isOffline = false,
    ) {
      const context = setup();
      const pair = openPair(context, x, y);
      const watched = watch(findQuery(context.client)).filter(
        ({ observer }) => observer.options.enabled === true,
      );
      await deny(
        context.client,
        context.gets,
        async () => {
          if (isOffline) onlineManager.setOnline(false);
          watched.forEach(({ replay }) => replay());
          await Promise.resolve();
          // Đối chứng: mất mạng thì có lượt đọc treo thật.
          expect(context.client.getQueryState(KEY)?.fetchStatus).toBe(
            isOffline ? 'paused' : 'idle',
          );
          pair.result.current.y.retry();
          pair.move(next);
          expect(context.names()).toEqual(['a']);
        },
        status,
      );
      return { ...context, ...pair };
    }

    const ON_A = { queryKey: KEY };
    const OFF_A = { queryKey: KEY, isOn: false };

    it('X tắt, Y thử lại rồi sang khóa khác: 0 GET cho khóa cũ; X bật lên thì đúng một GET', async () => {
      const goB = { queryKey: KEY_B };
      const { client, gets, names, result, move } = await denyThenRetry(OFF_A, ON_A, {
        x: OFF_A,
        y: goB,
      });
      expect(names()).toEqual(['a', 'b']);
      expect(denialOf(client)).toBeUndefined();
      await answer(gets, 'bản của b');
      expect(result.current.y).toMatchObject({ status: undefined, data: 'bản của b' });
      act(() => move({ x: ON_A, y: goB }));
      await settle();
      expect(names()).toEqual(['a', 'b', 'a']);
      await answer(gets, 'bản của a');
      expect(result.current.x).toMatchObject({ status: undefined, data: 'bản của a' });
      expect(names()).toEqual(['a', 'b', 'a']);
    });

    it('mất mạng, X tắt, Y thử lại rồi sang khóa khác: có mạng lại thì 0 GET cho khóa cũ', async () => {
      const next = { x: OFF_A, y: { queryKey: KEY_B } };
      const { client, gets, names, result } = await denyThenRetry(OFF_A, ON_A, next, true);
      expect(names()).toEqual(['a']);
      await setOnline(true);
      expect(names()).toEqual(['a', 'b']);
      expect(client.getQueryState(KEY)?.fetchStatus).not.toBe('paused');
      await answer(gets, 'bản của b');
      expect(result.current.y).toMatchObject({ status: undefined, data: 'bản của b' });
      expect(names()).toEqual(['a', 'b']);
    });

    it.each([
      ['mất mạng', true],
      ['có mạng', false],
    ])('%s, cả hai ở lại: một GET chung, cả hai có bản mới', async (_, isOffline) => {
      const next = { x: ON_A, y: ON_A };
      const { gets, names, result } = await denyThenRetry(ON_A, ON_A, next, isOffline);
      expect(names()).toEqual(isOffline ? ['a'] : ['a', 'a']);
      await setOnline(true);
      expect(names()).toEqual(['a', 'a']);
      await answer(gets, 'bản mới');
      expect([result.current.x.data, result.current.y.data]).toEqual(['bản mới', 'bản mới']);
      expect(names()).toEqual(['a', 'a']);
    });

    it.each([
      ['khóa trống, chỉ nơi gửi mất', false, { isReadyNow: false }, {}],
      ['khóa có bản cũ, chỉ nơi gửi mất', true, { isReadyNow: false }, {}],
      ['khóa trống, chỉ nơi gửi không còn sẵn sàng', false, { isReady: false }, {}],
      ['khóa có bản cũ, chỉ nơi gửi không còn sẵn sàng', true, { isReady: false }, {}],
      ['khóa trống, cả hai mất', false, { isReadyNow: false }, { isReadyNow: false }],
      ['khóa có bản cũ, cả hai mất', true, { isReadyNow: false }, { isReadyNow: false }],
      ['khóa trống, cả hai không còn sẵn sàng', false, { isReady: false }, { isReady: false }],
      ['khóa có bản cũ, cả hai không còn sẵn sàng', true, { isReady: false }, { isReady: false }],
    ])(
      '%s điều kiện khi GET đang chạy: vẫn ghi từ chối, cả hai trống, 0 GET tới khi thử lại',
      async (_, isCached, lostX, lostY) => {
        const context = setup();
        const { client, gets, names, senders } = context;
        const { result, move } = openPair(context, ON_A, ON_A);
        if (isCached) {
          await answer(gets, 'bản cũ');
          expect([result.current.x.data, result.current.y.data]).toEqual(['bản cũ', 'bản cũ']);
          act(() => void client.refetchQueries({ queryKey: KEY }));
        }
        const count = isCached ? 2 : 1;
        expect(gets.at(-1)!.by).toBe('X');
        act(() => move({ x: { ...ON_A, ...lostX }, y: { ...ON_A, ...lostY } }));
        await deny(client, gets, undefined, status);
        const shown = { status, data: undefined };
        expect(result.current).toMatchObject({ x: shown, y: shown });
        expect([names().length, denialOf(client)]).toEqual([count, status]);
        // Đủ điều kiện trở lại cũng chưa được đọc.
        act(() => move({ x: { ...ON_A, ...lostX }, y: ON_A }));
        await settle();
        expect(result.current).toMatchObject({ x: shown, y: shown });
        expect([names().length, denialOf(client)]).toEqual([count, status]);
        act(() => result.current.y.retry());
        await settle();
        expect(names().length).toBe(count + 1);
        expect(senders().at(-1)).toBe('a do Y');
        await answer(gets, 'bản mới');
        expect(result.current.y).toMatchObject({ status: undefined, data: 'bản mới' });
        expect(names().length).toBe(count + 1);
      },
    );

    it.each([
      ['làm mới', 'refetch', true],
      ['làm mới', 'refetch', false],
      ['hủy lượt đọc', 'cancel', true],
      ['hủy lượt đọc', 'cancel', false],
    ])(
      '%s (%s) ngay sau khi nhận lỗi, có bản cũ: %s: vẫn dọn đúng một lần, 0 GET tới khi thử lại',
      async (_, action, isCached) => {
        for (let ticks = 0; ticks < 8; ticks += 1) {
          const { client, wrapper, gets, useRead } = setup();
          const onDenied = vi.fn();
          const { result, unmount } = renderHook(() => useRead(KEY, onDenied), { wrapper });
          if (isCached) {
            await answer(gets, 'bản cũ');
            act(() => void client.refetchQueries({ queryKey: KEY }));
          }
          const count = isCached ? 2 : 1;
          const { reply } = gets.at(-1)!;
          let atCut: unknown;
          await act(async () => {
            // Đăng ký sau `useScopedQuery` nên chạy ngay sau khi nó nhận lỗi, `ticks` vi tác vụ nữa thì chen vào.
            const cut = reply.promise.catch(async () => {
              for (let tick = 0; tick < ticks; tick += 1) await Promise.resolve();
              atCut = [denialOf(client), client.getQueryState(KEY)];
              if (action === 'refetch') void client.refetchQueries({ queryKey: KEY });
              else void client.cancelQueries({ queryKey: KEY });
            });
            reply.reject(apiError(status, status === 404 ? 'NOT_FOUND' : 'FORBIDDEN'));
            await cut;
          });
          await settle();
          // Khóa bị chặn và dọn ngay trong nhịp nhận lỗi, không có khe nào trước đó.
          expect([ticks, atCut]).toEqual([ticks, [status, undefined]]);
          expect(result.current).toMatchObject({ status, data: undefined });
          expect(client.getQueryData(KEY)).toBeUndefined();
          expect([ticks, gets.length, onDenied.mock.calls.length]).toEqual([ticks, count, 1]);
          act(() => result.current.retry());
          await settle();
          expect([ticks, gets.length]).toEqual([ticks, count + 1]);
          await answer(gets, 'bản mới');
          expect(result.current).toMatchObject({ status: undefined, data: 'bản mới' });
          expect([gets.length, onDenied.mock.calls.length]).toEqual([count + 1, 1]);
          unmount();
        }
      },
    );

    it.each([true, false])(
      'hủy đúng nhịp máy chủ trả lỗi, trước khi mã nhận được, không lượt nào thay, có bản cũ: %s: vẫn dọn đúng một lần',
      async (isCached) => {
        const { client, wrapper, gets, useRead } = setup();
        const onDenied = vi.fn();
        const { result } = renderHook(() => useRead(KEY, onDenied), { wrapper });
        if (isCached) {
          await answer(gets, 'bản cũ');
          act(() => void client.refetchQueries({ queryKey: KEY }));
        }
        const count = isCached ? 2 : 1;
        await act(async () => {
          gets.at(-1)!.reply.reject(apiError(status, 'FORBIDDEN'));
          expect(denialOf(client)).toBeUndefined();
          await client.cancelQueries({ queryKey: KEY });
        });
        await settle();
        expect(result.current).toMatchObject({ status, data: undefined });
        expect(client.getQueryData(KEY)).toBeUndefined();
        expect([gets.length, onDenied.mock.calls.length]).toEqual([count, 1]);
        act(() => result.current.retry());
        await settle();
        expect(gets.length).toBe(count + 1);
      },
    );

    it('làm mới đúng nhịp máy chủ trả lỗi, trước khi mã nhận được: tin cũ bỏ, theo lượt mới', async () => {
      const { client, wrapper, gets, useRead } = setup();
      const onDenied = vi.fn();
      const { result } = renderHook(() => useRead(KEY, onDenied), { wrapper });
      await answer(gets, 'bản cũ');
      act(() => void client.refetchQueries({ queryKey: KEY }));
      await act(async () => {
        gets.at(-1)!.reply.reject(apiError(status, 'FORBIDDEN'));
        void client.refetchQueries({ queryKey: KEY });
        await Promise.resolve();
      });
      await settle();
      expect([gets.length, onDenied.mock.calls.length, denialOf(client)]).toEqual([
        3,
        0,
        undefined,
      ]);
      await answer(gets, 'bản mới');
      expect(result.current).toMatchObject({ status: undefined, data: 'bản mới' });
    });

    it.each([
      ['nơi đầu', true],
      ['nơi sau', false],
    ])('chỉ %s có `onDenied`, hủy ngay sau khi nhận lỗi: gọi đúng một lần', async (_, isFirst) => {
      const { client, wrapper, gets, useRead } = setup();
      const onDenied = vi.fn();
      const { result } = renderHook(
        () => [
          useRead(KEY, isFirst ? onDenied : undefined),
          useRead(KEY, isFirst ? undefined : onDenied),
        ],
        { wrapper },
      );
      await deny(client, gets, () => client.cancelQueries({ queryKey: KEY }), status);
      expect(result.current.map((place) => place.status)).toEqual([status, status]);
      expect([gets.length, onDenied.mock.calls.length]).toEqual([1, 1]);
    });

    it('thu hồi truy vấn cũ đã rời cache khi truy vấn mới cùng khóa vừa bị từ chối: vẫn khóa, 0 GET', async () => {
      const { client, gets, openScreen } = setup();
      const { result } = openScreen();
      const old = findQuery(client);
      act(() => emptyQuery(client, old));
      act(() => void client.refetchQueries({ queryKey: KEY }));
      await settle();
      const count = gets.length;
      expect(findQuery(client)).not.toBe(old);
      await deny(
        client,
        gets,
        () => {
          emptyQuery(client, old);
          void client.invalidateQueries({ queryKey: KEY });
        },
        status,
      );
      expect(result.current).toMatchObject({ status, data: undefined });
      expect(gets.length).toBe(count);
      act(() => result.current.retry());
      await settle();
      expect(gets.length).toBe(count + 1);
    });

    describe.each([
      ['có mạng', false],
      ['mất mạng rồi có lại', true],
    ])('%s', (_label, isOffline) => {
      it.each([
        ['tắt', { queryKey: KEY, isOn: false }],
        ['không còn sẵn sàng', { queryKey: KEY, isReady: false }],
        ['còn bật nhưng lúc gửi không đủ điều kiện', { queryKey: KEY, isReadyNow: false }],
        ['sang khóa khác chưa sẵn sàng', { queryKey: KEY_B, isReady: false }],
      ])('Y bấm thử lại rồi ở lại, X %s: Y đọc đúng một GET và có bản mới', async (_, nextX) => {
        const next = { x: nextX, y: ON_A };
        const { client, gets, senders, result } = await denyThenRetry(ON_A, ON_A, next, isOffline);
        expect(senders()).toEqual(isOffline ? [] : ['a do Y']);
        await setOnline(true);
        expect(senders()).toEqual(['a do Y']);
        expect(denialOf(client)).toBeUndefined();
        await answer(gets, 'bản mới');
        expect(result.current.y).toMatchObject({ status: undefined, data: 'bản mới' });
        expect(senders()).toEqual(['a do Y']);
      });

      it.each([
        ['còn bật nhưng lúc gửi không đủ điều kiện', { queryKey: KEY, isReadyNow: false }],
        ['sang khóa khác chưa sẵn sàng', { queryKey: KEY_B, isReady: false }],
        ['ở lại nhưng không còn sẵn sàng', { queryKey: KEY, isReady: false }],
        ['ở lại nhưng tắt', { queryKey: KEY, isOn: false }],
      ])('X bật, Y thử lại rồi %s: X nhận bản mới sau đúng một GET', async (_, nextY) => {
        const next = { x: ON_A, y: nextY };
        const { client, gets, names, senders, result } = await denyThenRetry(
          ON_A,
          ON_A,
          next,
          isOffline,
        );
        expect(names()).toEqual(isOffline ? ['a'] : ['a', 'a']);
        await setOnline(true);
        expect(names()).toEqual(['a', 'a']);
        expect(senders()).toEqual(['a do X']);
        expect(denialOf(client)).toBeUndefined();
        await answer(gets, 'bản mới');
        expect(result.current.x).toMatchObject({ status: undefined, data: 'bản mới' });
        expect(names()).toEqual(['a', 'a']);
      });

      it.each([
        ['X bật mà không đủ điều kiện, Y đủ mà tắt', { queryKey: KEY, isReadyNow: false }, OFF_A],
        ['X đủ mà tắt, Y bật mà không đủ điều kiện', OFF_A, { queryKey: KEY, isReadyNow: false }],
      ])('Y thử lại rồi %s: 0 GET', async (_, x, y) => {
        const { client, senders } = await denyThenRetry(ON_A, ON_A, { x, y }, isOffline);
        await setOnline(true);
        expect(senders()).toEqual([]);
        expect(denialOf(client)).toBeUndefined();
        expect(client.getQueryState(KEY)?.fetchStatus).toBe('idle');
      });

      it('Y thử lại rồi cả hai cùng tắt: 0 GET; X bật lên thì X đọc đúng một GET', async () => {
        const next = { x: OFF_A, y: OFF_A };
        const context = await denyThenRetry(ON_A, ON_A, next, isOffline);
        const { gets, senders, result, move } = context;
        await setOnline(true);
        expect(senders()).toEqual([]);
        act(() => move({ x: ON_A, y: OFF_A }));
        await settle();
        expect(senders()).toEqual(['a do X']);
        await answer(gets, 'bản mới');
        expect(result.current.x).toMatchObject({ status: undefined, data: 'bản mới' });
        expect(senders()).toEqual(['a do X']);
      });
    });
  });

  it.each([403, 404])(
    'nhận %i, hai nơi cùng khóa, nơi bấm thử lại bị gỡ trong cùng nhịp: nơi còn lại đọc đúng một GET',
    async (status) => {
      const { client, gets, openScreen } = setup();
      const first = openScreen();
      const second = openScreen();
      const watched = watch(findQuery(client));
      await deny(
        client,
        gets,
        async () => {
          watched.forEach(({ replay }) => replay());
          await Promise.resolve();
          first.result.current.retry();
          first.unmount();
          expect(gets.length).toBe(1);
        },
        status,
      );
      expect(gets.length).toBe(2);
      expect(second.result.current.status).toBeUndefined();
      await answer(gets, 'bản mới');
      expect(second.result.current).toMatchObject({ status: undefined, data: 'bản mới' });
      expect(gets.length).toBe(2);
    },
  );

  it.each([403, 404])(
    'nhận %i, đổi khóa mà không thử lại, rồi quay lại: đúng một GET cho mỗi lần',
    async (status) => {
      const { client, gets, names, openScreen } = setup();
      const { result, rerender } = openScreen();
      await deny(client, gets, undefined, status);
      rerender({ queryKey: KEY_B });
      await settle();
      expect(names()).toEqual(['a', 'b']);
      expect(result.current.status).toBeUndefined();
      expect(denialOf(client)).toBeUndefined();
      await answer(gets, 'bản của b');
      rerender({ queryKey: KEY });
      await settle();
      expect(names()).toEqual(['a', 'b', 'a']);
      await answer(gets, 'bản của a');
      expect(result.current).toMatchObject({ status: undefined, data: 'bản của a' });
    },
  );

  it.each([403, 404])(
    'nhận %i: đổi khóa trong cùng nhịp bị từ chối: khóa mới đọc đúng một lần, khóa cũ không sót bản ghi',
    async (status) => {
      const { client, gets, names, openScreen } = setup();
      const { result, rerender } = openScreen();
      await deny(client, gets, () => rerender({ queryKey: KEY_B }), status);
      expect(names()).toEqual(['a', 'b']);
      await answer(gets, 'bản của b');
      expect(result.current).toMatchObject({ status: undefined, data: 'bản của b' });
      expect(denialOf(client)).toBeUndefined();

      const other = openScreen();
      await settle();
      expect(names()).toEqual(['a', 'b', 'a']);
      await answer(gets, 'bản của a');
      expect(other.result.current.data).toBe('bản của a');
    },
  );

  describe.each([403, 404])('hai nơi cùng khóa nhận %i', (status) => {
    it.each([
      { label: 'không nơi nào có onDenied', has: [false, false], calls: [0, 0] },
      { label: 'cả hai có onDenied', has: [true, true], calls: [1, 1] },
      { label: 'chỉ nơi đầu có onDenied', has: [true, false], calls: [1, 0] },
      { label: 'chỉ nơi sau có onDenied', has: [false, true], calls: [0, 1] },
    ])(
      '$label: cả hai thấy lỗi, 0 GET; một nơi thử lại thì cả hai mở, đúng một GET',
      async ({ has, calls }) => {
        const { client, wrapper, gets, useRead } = setup();
        const onDenied = [vi.fn(), vi.fn()] as const;
        const { result } = renderHook(
          () => [
            useRead(KEY, has[0] ? onDenied[0] : undefined),
            useRead(KEY, has[1] ? onDenied[1] : undefined),
          ],
          { wrapper },
        );
        const watched = watch(findQuery(client));
        expect(watched.length).toBe(2);
        await deny(client, gets, () => watched.forEach(({ replay }) => replay()), status);
        expect(result.current.map((place) => place.status)).toEqual([status, status]);
        expect(onDenied.map(({ mock }) => mock.calls.length)).toEqual(calls);
        expect(gets.length).toBe(1);

        act(() => result.current[1]!.retry());
        await settle();
        expect(result.current.map((place) => place.status)).toEqual([undefined, undefined]);
        expect(gets.length).toBe(2);
        await answer(gets, 'bản mới');
        expect(result.current.map(({ data }) => data)).toEqual(['bản mới', 'bản mới']);
        expect(gets.length).toBe(2);
      },
    );

    it('dọn kèm đã thay luôn truy vấn vừa bị từ chối: chạy một lần, cả hai nơi thấy lỗi và trống, 0 GET', async () => {
      const { client, wrapper, gets, useRead } = setup();
      const onRefused = vi.fn(() => emptyQuery(client, findQuery(client)));
      const { result } = renderHook(
        () => [useRead(KEY, undefined, { onRefused }), useRead(KEY, undefined, { onRefused })],
        { wrapper },
      );
      await answer(gets, 'bản cũ');
      act(() => void client.refetchQueries({ queryKey: KEY }));
      await deny(client, gets, () => void client.invalidateQueries({ queryKey: KEY }), status);
      expect(result.current).toMatchObject([
        { status, data: undefined },
        { status, data: undefined },
      ]);
      expect([onRefused.mock.calls.length, gets.length]).toEqual([1, 2]);
    });
  });

  it.each([403, 404])('nhận %i: bị từ chối hai lần thì onDenied gọi hai lần', async (status) => {
    const { client, wrapper, gets, useRead } = setup();
    const onDenied = vi.fn();
    const { result } = renderHook(() => useRead(KEY, onDenied), { wrapper });
    await deny(client, gets, undefined, status);
    act(() => result.current.retry());
    await settle();
    await deny(client, gets, undefined, status);
    expect(onDenied.mock.calls.length).toBe(2);
  });

  it.each([403, 404])(
    'nhận %i: hai màn cùng khóa, một màn bị gỡ ngay: màn còn lại vẫn bị chặn và vẫn báo lỗi',
    async (status) => {
      const { client, gets, openScreen } = setup();
      const first = openScreen();
      const second = openScreen();
      const watched = watch(findQuery(client));
      expect(watched.length).toBe(2);
      await deny(
        client,
        gets,
        () => {
          first.unmount();
          watched[1]!.replay();
        },
        status,
      );
      expect(second.result.current.status).toBe(status);
      expect(gets.length).toBe(1);
      expect(denialOf(client)).toBe(status);
    },
  );

  it.each([403, 404])(
    'nhận %i: nơi mở sau, khi khóa đang bị từ chối: thấy lỗi ngay, 0 GET',
    async (status) => {
      const { client, gets, openScreen } = setup();
      openScreen();
      await deny(client, gets, undefined, status);
      const later = openScreen();
      expect(later.result.current.status).toBe(status);
      await settle();
      expect(gets.length).toBe(1);
    },
  );

  it.each([403, 404])(
    'nhận %i, màn bị gỡ trước khi React dựng lại: không sót bản ghi, màn mở sau đọc đúng một lần',
    async (status) => {
      const { client, gets, openScreen } = setup();
      const { unmount } = openScreen();
      await deny(client, gets, unmount, status);
      expect(denialOf(client)).toBeUndefined();
      expect(gets.length).toBe(1);
      const reopened = openScreen();
      await settle();
      expect(gets.length).toBe(2);
      await answer(gets, 'bản mới');
      expect(reopened.result.current).toMatchObject({ status: undefined, data: 'bản mới' });
    },
  );

  it.each([403, 404])(
    'nhận %i: màn bị dựng lại từ đầu trong một nhịp (đổi phạm vi phiên): đọc lại đúng một lần, không giữ lỗi cũ',
    async (status) => {
      const { client, gets, wrapper, useRead } = setup();
      const view: { current: ReturnType<typeof useRead> | null } = { current: null };
      function Screen() {
        const read = useRead(KEY);
        return (
          <i
            ref={() => {
              view.current = read;
            }}
          />
        );
      }
      const { rerender } = render(<Screen key="1" />, { wrapper });
      await deny(client, gets, undefined, status);
      expect(view.current?.status).toBe(status);
      rerender(<Screen key="2" />);
      await settle();
      expect(gets.length).toBe(2);
      await answer(gets, 'bản mới');
      expect(view.current).toMatchObject({ status: undefined, data: 'bản mới' });
      expect(gets.length).toBe(2);
    },
  );

  it.each([
    [403, false],
    [403, true],
    [404, false],
    [404, true],
  ])(
    'nhận %i, thử lại rồi bị từ chối lần nữa: lần hai cũng chặn, thử lại nữa vẫn đọc được (StrictMode: %s)',
    async (status, isStrict) => {
      const { client, gets, openScreen } = setup();
      const { result } = openScreen(KEY, isStrict);
      const first = gets.length;
      for (const round of [0, 1]) {
        expect(gets.length).toBe(first + round);
        const [watched] = watch(findQuery(client));
        await deny(client, gets, () => watched!.replay(), status);
        expect(result.current.status).toBe(status);
        expect(gets.length).toBe(first + round);
        expect(denialOf(client)).toBe(status);
        act(() => result.current.retry());
        await settle();
      }
      expect(gets.length).toBe(first + 2);
      await answer(gets, 'bản mới');
      expect(result.current).toMatchObject({ status: undefined, data: 'bản mới' });
    },
  );

  it.each([403, 404])(
    'nhận %i: StrictMode chạy lại effect của nơi mở sau: bản ghi của khóa còn nguyên',
    async (status) => {
      const { client, gets, openScreen } = setup();
      openScreen();
      await deny(client, gets, undefined, status);
      const strict = openScreen(KEY, true);
      await settle();
      expect(strict.result.current.status).toBe(status);
      expect(denialOf(client)).toBe(status);
      expect(gets.length).toBe(1);
    },
  );

  it.each([
    // Màn chưa dựng lại thì khóa trống, dựng lại rồi thì khóa đã có truy vấn mới.
    { status: 403, isRendered: false, when: 'trước khi màn dựng lại' },
    { status: 404, isRendered: false, when: 'trước khi màn dựng lại' },
    { status: 403, isRendered: true, when: 'sau khi màn dựng lại' },
    { status: 404, isRendered: true, when: 'sau khi màn dựng lại' },
  ])(
    'nhận $status, bấm thử lại $when rồi sự kiện lỗi cũ phát lại: GET thử lại vẫn ra mạng; máy chủ từ chối thật lần nữa thì báo đủ lần hai',
    async ({ status, isRendered }) => {
      const { client, wrapper, gets, useRead } = setup();
      const onDenied = vi.fn();
      const refusals: { query: Query; error: ApiRequestError }[] = [];
      onTestFinished(
        subscribeRefusals(client, (query, error) => {
          refusals.push({ query, error });
        }),
      );
      const { result } = renderHook(() => useRead(KEY, onDenied), { wrapper });
      const retryThenReplay = () => {
        const { query, error } = refusals[0]!;
        expect(findQuery(client) !== undefined).toBe(isRendered);
        result.current.retry();
        client.getQueryCache().notify({ type: 'updated', query, action: { type: 'error', error } });
        // Đối chứng: yêu cầu mở còn đang chờ, khóa vẫn bị chặn.
        expect([denialOf(client), gets.length]).toEqual([status, 1]);
      };
      await deny(client, gets, isRendered ? undefined : retryThenReplay, status);
      if (isRendered) {
        act(retryThenReplay);
        await settle();
      }
      const { error } = refusals[0]!;
      expect([denialOf(client), gets.length]).toEqual([undefined, 2]);
      expect([refusals.length, onDenied.mock.calls.length]).toEqual([1, 1]);

      await deny(client, gets, undefined, status);
      expect([refusals.length, onDenied.mock.calls.length]).toEqual([2, 2]);
      expect(refusals[1]!.error === error).toBe(false);
      expect([result.current.status, gets.length]).toEqual([status, 2]);
    },
  );

  it('lỗi của một GET cũ khác báo thêm trong cùng nhịp: giữ lỗi mới nhất, vẫn thử lại được', async () => {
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
    expect(denialOf(client)).toBe(404);
    act(() => result.current.retry());
    await settle();
    expect(gets.length).toBe(2);
  });

  describe('nơi khác đọc cùng khóa mà không dùng useDeniedQuery', () => {
    it.each([403, 404])(
      'nhận %i: bị chặn khi bản ghi còn; nơi kia thử lại thì cả hai có bản mới từ một GET',
      async (status) => {
        const { client, gets, openScreen, wrapper, usePlainScoped } = setup();
        const watcher = openScreen();
        const plain = renderHook(() => usePlainScoped(KEY), { wrapper });
        await deny(client, gets, undefined, status);
        expect(plain.result.current).toMatchObject({ status: 'pending', fetchStatus: 'idle' });
        expect(gets.length).toBe(1);
        act(() => watcher.result.current.retry());
        await settle();
        expect(gets.length).toBe(2);
        await answer(gets, 'bản mới');
        expect([watcher.result.current.data, plain.result.current.data]).toEqual([
          'bản mới',
          'bản mới',
        ]);
        expect(gets.length).toBe(2);
      },
    );

    it.each([403, 404])(
      'nhận %i: nơi cuối cùng dùng useDeniedQuery bị gỡ: nơi còn lại tự đọc đúng một lần',
      async (status) => {
        const { client, gets, openScreen, wrapper, usePlainScoped } = setup();
        const watcher = openScreen();
        const plain = renderHook(() => usePlainScoped(KEY), { wrapper });
        await deny(client, gets, undefined, status);
        watcher.unmount();
        await settle();
        expect(gets.length).toBe(2);
        await answer(gets, 'bản mới');
        expect(plain.result.current.data).toBe('bản mới');
        expect(gets.length).toBe(2);
      },
    );

    it.each([
      [403, 'useScopedQuery'],
      [403, 'useQuery'],
      [404, 'useScopedQuery'],
      [404, 'useQuery'],
    ])(
      'nhận %i, chuyển thẳng sang màn đọc bằng %s: đúng một GET, không bị chặn, không bị hủy',
      async (status, kind) => {
        const { client, gets, wrapper, optionsOf, useRead, usePlainScoped } = setup();
        const view: { data: string | undefined } = { data: undefined };
        const Denied = () => <i data-status={useRead(KEY).status} />;
        const Scoped = () => <Shown data={usePlainScoped(KEY).data} />;
        const Plain = () => <Shown data={useQuery(optionsOf(KEY)).data} />;
        const Shown = ({ data }: { data: string | undefined }) => (
          <i
            ref={() => {
              view.data = data;
            }}
          />
        );
        const { rerender } = render(<Denied />, { wrapper });
        await deny(client, gets, undefined, status);
        rerender(kind === 'useQuery' ? <Plain /> : <Scoped />);
        await settle();
        expect(gets.length).toBe(2);
        await answer(gets, 'bản mới');
        expect(view.data).toBe('bản mới');
        expect(gets.length).toBe(2);
      },
    );
  });

  it.each([403, 404])(
    'hai khóa cùng khai, một khóa nhận %i: chỉ nơi của khóa đó được báo, nơi kia còn nguyên',
    async (status) => {
      const { wrapper, gets, useRead } = setup();
      const onDenied = [vi.fn(), vi.fn()] as const;
      const { result } = renderHook(
        () => [useRead(KEY, onDenied[0]), useRead(['denied', 'khóa khác'], onDenied[1])],
        { wrapper },
      );
      gets[0]!.reply.resolve('bản của khóa này');
      gets[1]!.reply.reject(apiError(status, 'FORBIDDEN'));
      await settle();
      expect(result.current).toMatchObject([
        { status: undefined, data: 'bản của khóa này' },
        { status, data: undefined },
      ]);
      expect(onDenied.map(({ mock }) => mock.calls.length)).toEqual([0, 1]);
      expect(gets.length).toBe(2);
    },
  );

  it.each(['useDeniedQuery', 'useKeepDenial'])(
    '%s chỉ nghe đúng khóa của mình: khóa khác bị từ chối thì không dọn gì',
    async (kind) => {
      const { client, wrapper, gets, useRead, usePlainScoped } = setup();
      const onDenied = vi.fn();
      const otherKey = ['denied', 'khóa khác'];
      const useWatch =
        kind === 'useDeniedQuery' ? () => useRead(KEY, onDenied).data : () => useKeepDenial(KEY);
      const { result } = renderHook(
        () => {
          const data = useWatch();
          const other = usePlainScoped(otherKey);
          return { data, other: other.error };
        },
        { wrapper },
      );
      if (kind === 'useDeniedQuery') {
        gets[0]!.reply.resolve('bản của khóa này');
        await settle();
      }
      gets.at(-1)!.reply.reject(apiError(403, 'FORBIDDEN'));
      await settle();
      expect(client.getQueryState(otherKey)?.status).toBe('error');
      expect(result.current.other).toMatchObject({ status: 403 });
      expect(result.current.data).toBe(kind === 'useDeniedQuery' ? 'bản của khóa này' : undefined);
      expect(onDenied).not.toHaveBeenCalled();
      expect(denialOf(client)).toBeUndefined();
    },
  );

  describe('useKeepDenial', () => {
    function openKept(initial: { isOpen: boolean; isKept: boolean }) {
      const context = setup();
      const { useRead, wrapper } = context;
      const view: { current: ReturnType<typeof useRead> | null } = { current: null };
      function Panel() {
        const read = useRead(KEY);
        return (
          <i
            ref={() => {
              view.current = read;
            }}
          />
        );
      }
      function Keeper() {
        useKeepDenial(KEY);
        return null;
      }
      const Card = ({ isOpen, isKept }: { isOpen: boolean; isKept: boolean }) => (
        <>
          {isKept ? <Keeper /> : null}
          {isOpen ? <Panel /> : null}
        </>
      );
      const { rerender } = render(<Card {...initial} />, { wrapper });
      const set = async (props: { isOpen: boolean; isKept: boolean }) => {
        rerender(<Card {...props} />);
        await settle();
      };
      return { ...context, view, set };
    }

    it.each([403, 404])(
      'nhận %i: khung bị gỡ rồi dựng lại khi còn giữ: vẫn hiện lỗi, 0 GET; thử lại thì đúng một GET',
      async (status) => {
        const { client, gets, view, set } = openKept({ isOpen: true, isKept: true });
        await deny(client, gets, undefined, status);
        await set({ isOpen: false, isKept: true });
        expect(denialOf(client)).toBe(status);
        await set({ isOpen: true, isKept: true });
        expect(view.current?.status).toBe(status);
        expect(gets.length).toBe(1);
        act(() => view.current!.retry());
        await settle();
        expect(gets.length).toBe(2);
      },
    );

    it.each(
      [403, 404].flatMap((status) => [0, 1, 2, 3, 4, 5, 6, 7].map((ticks) => ({ status, ticks }))),
    )(
      'khung bị gỡ $ticks vi tác vụ sau khi máy chủ trả $status: dựng lại vẫn hiện lỗi, 0 GET; thử lại thì đúng một GET',
      async ({ status, ticks }) => {
        const { client, gets, view, set } = openKept({ isOpen: true, isKept: true });
        gets[0]!.reply.reject(apiError(status, 'FORBIDDEN'));
        for (let tick = 0; tick < ticks; tick += 1) await Promise.resolve();
        await set({ isOpen: false, isKept: true });
        expect(denialOf(client)).toBe(status);
        await set({ isOpen: true, isKept: true });
        expect(view.current).toMatchObject({ status, data: undefined });
        expect(gets.length).toBe(1);
        act(() => view.current!.retry());
        await settle();
        expect(gets.length).toBe(2);
        await answer(gets, 'bản mới');
        expect(view.current).toMatchObject({ status: undefined, data: 'bản mới' });
      },
    );

    it.each(
      [403, 404].flatMap((status) => [0, 1, 2, 3, 4, 5, 6, 7].map((ticks) => ({ status, ticks }))),
    )(
      'khung có bản cũ, GET nền nhận $status, khung gỡ sau $ticks vi tác vụ, chỉ còn nơi giữ: cache trống, dựng lại hiện lỗi, 0 GET; thử lại thì đúng một GET, không hiện bản cũ',
      async ({ status, ticks }) => {
        const { client, gets, view, set } = openKept({ isOpen: true, isKept: true });
        await answer(gets, 'bản cũ');
        expect(view.current?.data).toBe('bản cũ');
        act(() => void client.refetchQueries({ queryKey: KEY }));
        expect(gets.length).toBe(2);
        gets[1]!.reply.reject(apiError(status, 'FORBIDDEN'));
        for (let tick = 0; tick < ticks; tick += 1) await Promise.resolve();
        await set({ isOpen: false, isKept: true });
        expect([denialOf(client), client.getQueryData(KEY)]).toEqual([status, undefined]);
        await set({ isOpen: true, isKept: true });
        expect(view.current).toMatchObject({ status, data: undefined });
        expect(gets.length).toBe(2);
        act(() => view.current!.retry());
        await settle();
        expect(view.current).toMatchObject({ status: undefined, data: undefined });
        expect(gets.length).toBe(3);
        await answer(gets, 'bản mới');
        expect(view.current).toMatchObject({ status: undefined, data: 'bản mới' });
        expect(gets.length).toBe(3);
      },
    );

    it.each([403, 404])(
      'nhận %i: thôi giữ khi khung đã gỡ: hết bản ghi, mở lại thì đúng một GET',
      async (status) => {
        const { client, gets, view, set } = openKept({ isOpen: true, isKept: true });
        await deny(client, gets, undefined, status);
        await set({ isOpen: false, isKept: true });
        await set({ isOpen: false, isKept: false });
        expect(denialOf(client)).toBeUndefined();
        await set({ isOpen: true, isKept: true });
        expect(view.current?.status).toBeUndefined();
        expect(gets.length).toBe(2);
      },
    );
  });
});
