import { onlineManager, QueryClient, QueryObserver, type QueryKey } from '@tanstack/react-query';
import { ApiRequestError } from '@vpm/api-client';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { settle } from '../../test/helpers/customers';
import { createDeferred } from '../../test/helpers/deferred';
import { createTestQueryClient } from '../../test/helpers/query';
import {
  allowReads,
  commitWatcher,
  denyReads,
  readDenial,
  settleRefusal,
  subscribeRefusals,
  watchDenial,
} from './read-denials';

const KEY = ['denials', 'a'];
const HASH = '["denials","a"]';
const OTHER_KEY = ['denials', 'b'];
const OTHER_HASH = '["denials","b"]';
const denied = (status = 403) =>
  new ApiRequestError(status, status === 404 ? 'NOT_FOUND' : 'FORBIDDEN', 'x');
const microtask = () => Promise.resolve();

afterEach(() => onlineManager.setOnline(true));

interface Place {
  calls: number;
  seen: object | null;
  leave: () => void;
  commit: (change?: object | null) => void;
  listener: (change: object) => void;
}

/** Một nơi xem, đếm số lần được báo. `commit` là lần dựng đã nhận tin mới nhất vừa xong. */
function watch(client: QueryClient, queryKey = KEY, isReader = true) {
  const place: Place = {
    calls: 0,
    seen: null,
    leave: () => undefined,
    commit: (change = place.seen) =>
      commitWatcher(client, JSON.stringify(queryKey), place.listener, change),
    listener: (change: object) => {
      place.calls += 1;
      place.seen = change;
    },
  };
  place.leave = watchDenial(client, queryKey, place.listener, isReader);
  return place;
}

describe('subscribeRefusals', () => {
  /** Nghe mọi lần từ chối: khóa và mã lỗi. */
  function listen(client: QueryClient) {
    const heard: unknown[] = [];
    const stop = subscribeRefusals(client, ({ queryKey }, { status }) => {
      heard.push([queryKey[1], status]);
    });
    return { heard, stop };
  }
  const build = (client: QueryClient, queryKey = KEY) =>
    client.getQueryCache().build<unknown, Error, unknown, QueryKey>(client, { queryKey });
  /** Một GET của `useQuery` thường, bị trả `error`. */
  const failPlain = async (client: QueryClient, error: Error, queryKey = KEY) => {
    const query = build(client, queryKey);
    await query
      .fetch({ ...query.options, queryFn: () => Promise.reject(error) })
      .catch(() => undefined);
  };

  it('báo ngay cho mọi nơi nghe của đúng client, kể cả nơi rời đi giữa chừng; thôi nghe thì thôi báo', () => {
    const client = createTestQueryClient();
    const otherClient = createTestQueryClient();
    const first = listen(client);
    const leaver = subscribeRefusals(client, () => {
      leaver();
      first.stop();
    });
    const last = listen(client);
    const other = listen(otherClient);
    settleRefusal(client, build(client), denied(403));
    expect([first.heard, last.heard]).toEqual([[['a', 403]], [['a', 403]]]);
    settleRefusal(client, build(client, OTHER_KEY), denied(404));
    expect([first.heard, last.heard, other.heard]).toEqual([
      [['a', 403]],
      [
        ['a', 403],
        ['b', 404],
      ],
      [],
    ]);
  });

  it('nơi nghe trước gỡ nơi nghe sau trong lúc nhận tin: nơi sau vẫn nhận đúng một lần', async () => {
    const client = createTestQueryClient();
    const later: { stop: () => void; heard: unknown[] } = { stop: () => undefined, heard: [] };
    const first = vi.fn(() => later.stop());
    subscribeRefusals(client, first);
    Object.assign(later, listen(client));
    await failPlain(client, denied(403));
    expect([first.mock.calls.length, later.heard]).toEqual([1, [['a', 403]]]);
    await failPlain(client, denied(404));
    expect([first.mock.calls.length, later.heard]).toEqual([2, [['a', 403]]]);
  });

  it('nơi nghe tự gỡ rồi đăng ký lại trong lúc nhận tin: nhận đúng một lần', async () => {
    const client = createTestQueryClient();
    const heard: number[] = [];
    let stop = () => undefined as void;
    const listener = (_query: unknown, { status }: ApiRequestError) => {
      heard.push(status);
      if (heard.length > 5) throw new Error('nhận tin lặp mãi');
      stop();
      stop = subscribeRefusals(client, listener);
    };
    stop = subscribeRefusals(client, listener);
    await failPlain(client, denied(403));
    expect(heard).toEqual([403]);
    await failPlain(client, denied(404));
    expect(heard).toEqual([403, 404]);
  });

  it.each([
    ['không nơi nào nghe', 0],
    ['ba nơi nghe', 3],
  ])(
    'khóa đọc bằng `useQuery` thường, có nơi khai `watchDenial`, %s: mỗi lỗi chặn khóa một lần, bỏ bản cũ',
    async (_label, count) => {
      const client = createTestQueryClient();
      const announced = vi.fn();
      onTestFinished(watchDenial(client, KEY, announced));
      const places = Array.from({ length: count }, () => listen(client));
      client.setQueryData(KEY, 'bản cũ');
      await failPlain(client, denied(403));
      expect([readDenial(client, HASH)?.status, client.getQueryData(KEY)]).toEqual([
        403,
        undefined,
      ]);
      expect(announced).toHaveBeenCalledTimes(1);
      expect(places.map(({ heard }) => heard)).toEqual(places.map(() => [['a', 403]]));
    },
  );

  it('khóa đọc bằng `useQuery` thường: nghe 403 và 404 của TanStack, bỏ lỗi khác', async () => {
    const client = createTestQueryClient();
    const { heard, stop } = listen(client);
    await failPlain(client, denied(403));
    await failPlain(client, denied(404), OTHER_KEY);
    await failPlain(client, new ApiRequestError(500, 'INTERNAL', 'x'));
    await failPlain(client, new Error('mất mạng'));
    expect(heard).toEqual([
      ['a', 403],
      ['b', 404],
    ]);
    stop();
    await failPlain(client, denied(403));
    expect(heard.length).toBe(2);
  });

  it.each([
    ['truy vấn khác đã giữ khóa: bỏ', true, []],
    ['khóa trống: vẫn báo', false, [['a', 403]]],
  ])('TanStack báo lỗi của truy vấn đã rời cache, %s', (_, isReplaced, expected) => {
    const client = createTestQueryClient();
    const old = build(client);
    client.getQueryCache().remove(old);
    if (isReplaced) build(client);
    const { heard } = listen(client);
    client
      .getQueryCache()
      .notify({ type: 'updated', query: old, action: { type: 'error', error: denied(403) } });
    expect(heard).toEqual(expected);
  });

  describe('mỗi lần từ chối chỉ xử lý một lần, nhận theo cặp truy vấn và lỗi', () => {
    type Built = ReturnType<typeof build>;
    /** TanStack báo lỗi `error` của `query`. */
    const emit = (client: QueryClient, query: Built, error: ApiRequestError) =>
      client.getQueryCache().notify({ type: 'updated', query, action: { type: 'error', error } });

    function open() {
      const client = createTestQueryClient();
      const place = watch(client);
      const { heard } = listen(client);
      const cleaned: number[] = [];
      const onRefused = ({ status }: ApiRequestError) => cleaned.push(status);
      /** Số lần chặn khóa, các lần dọn kèm, các lần báo nơi nghe. */
      const counts = () => [place.calls, cleaned, heard];
      return { client, place, onRefused, cleaned, counts };
    }

    it('phát lại đúng sự kiện lỗi, hoặc gọi lại với đúng lỗi đó: không làm gì thêm', () => {
      const { client, onRefused, counts } = open();
      const query = build(client);
      const error = denied(403);
      settleRefusal(client, query, error, onRefused);
      expect(counts()).toEqual([1, [403], [['a', 403]]]);
      emit(client, query, error);
      emit(client, query, error);
      settleRefusal(client, query, error, onRefused);
      expect(counts()).toEqual([1, [403], [['a', 403]]]);
    });

    it('lỗi cũ phát lại sau khi cùng truy vấn đã có lỗi mới: vẫn không làm gì thêm, giữ lỗi mới', () => {
      const { client, onRefused, counts } = open();
      const query = build(client);
      const [first, second] = [denied(403), denied(404)];
      settleRefusal(client, query, first, onRefused);
      settleRefusal(client, query, second, onRefused);
      emit(client, query, first);
      expect(counts()).toEqual([
        2,
        [403, 404],
        [
          ['a', 403],
          ['a', 404],
        ],
      ]);
      expect(readDenial(client, HASH) === second).toBe(true);
    });

    it('cùng truy vấn, cùng mã lỗi nhưng là lỗi khác: xử lý đủ lần hai', () => {
      const { client, onRefused, counts } = open();
      const query = build(client);
      settleRefusal(client, query, denied(403), onRefused);
      settleRefusal(client, query, denied(403), onRefused);
      expect(counts()).toEqual([
        2,
        [403, 403],
        [
          ['a', 403],
          ['a', 403],
        ],
      ]);
    });

    it('cùng một đối tượng lỗi nhưng truy vấn khác: xử lý đủ lần hai', () => {
      const { client, onRefused, counts } = open();
      const error = denied(403);
      const old = build(client);
      settleRefusal(client, old, error, onRefused);
      const next = build(client);
      expect(next === old).toBe(false);
      settleRefusal(client, next, error, onRefused);
      expect(counts()).toEqual([
        2,
        [403, 403],
        [
          ['a', 403],
          ['a', 403],
        ],
      ]);
    });

    it.each(['dọn kèm', 'nơi nghe'])('%s phát lại chính lỗi đang xử lý: không lặp', (where) => {
      const { client, onRefused, cleaned, counts } = open();
      const query = build(client);
      const error = denied(403);
      let replays = 0;
      const replay = () => {
        replays += 1;
        if (replays > 5) throw new Error('xử lý lặp mãi');
        settleRefusal(client, query, error, () => cleaned.push(0));
      };
      if (where === 'nơi nghe') onTestFinished(subscribeRefusals(client, replay));
      settleRefusal(client, query, error, (refusal) => {
        onRefused(refusal);
        if (where === 'dọn kèm') replay();
      });
      expect([replays, counts()]).toEqual([1, [1, [403], [['a', 403]]]]);
    });

    it('lần đầu bỏ qua vì chưa nơi nào khai `watchDenial`: có nơi khai rồi phát lại thì vẫn xử lý', () => {
      const client = createTestQueryClient();
      const { heard } = listen(client);
      const query = build(client);
      const observer = new QueryObserver(client, { queryKey: KEY, enabled: false });
      onTestFinished(observer.subscribe(() => undefined));
      const error = denied(403);
      emit(client, query, error);
      expect([heard, client.getQueryCache().find({ queryKey: KEY }) === query]).toEqual([[], true]);
      const place = watch(client);
      emit(client, query, error);
      expect([place.calls, heard, readDenial(client, HASH) === error]).toEqual([
        1,
        [['a', 403]],
        true,
      ]);
    });

    it.each([403, 404])(
      'không nơi nào khai `watchDenial` và không observer nào (%s): xử lý rồi phát lại đúng cặp truy vấn và lỗi thì dọn kèm và nơi nghe mỗi thứ đúng một lần',
      (status) => {
        const client = createTestQueryClient();
        const { heard } = listen(client);
        const cleaned: number[] = [];
        const onRefused = ({ status: code }: ApiRequestError) => cleaned.push(code);
        const query = build(client);
        expect(query.getObserversCount()).toBe(0);
        const error = denied(status);
        settleRefusal(client, query, error, onRefused);
        expect([
          cleaned,
          heard,
          readDenial(client, HASH),
          client.getQueryCache().find({ queryKey: KEY }),
        ]).toEqual([[status], [['a', status]], null, undefined]);
        emit(client, query, error);
        emit(client, query, error);
        settleRefusal(client, query, error, onRefused);
        expect([
          cleaned,
          heard,
          readDenial(client, HASH),
          client.getQueryCache().find({ queryKey: KEY }),
        ]).toEqual([[status], [['a', status]], null, undefined]);
      },
    );
  });
});

describe('read-denials', () => {
  it('có bản ghi của đúng khóa, đúng client; báo mọi nơi đang xem; thử lại thì báo, mọi nơi dựng xong mới mở', async () => {
    const client = createTestQueryClient();
    const otherClient = createTestQueryClient();
    const first = watch(client);
    const second = watch(client);
    const otherKey = watch(client, OTHER_KEY);
    const other = watch(otherClient);
    const error = denied();
    denyReads(client, KEY, error);
    expect(readDenial(client, HASH) === error).toBe(true);
    expect([readDenial(client, OTHER_HASH), readDenial(otherClient, HASH)]).toEqual([null, null]);
    expect([first, second, otherKey, other].map(({ calls }) => calls)).toEqual([1, 1, 0, 0]);

    const isBlocked = () => readDenial(client, HASH) === error;
    allowReads(client, HASH);
    // Bấm thêm lần nữa khi đang chờ thì không báo lại.
    allowReads(client, HASH);
    await settle();
    expect([first, second, otherKey, other].map(({ calls }) => calls)).toEqual([2, 2, 0, 0]);
    expect(isBlocked()).toBe(true);
    first.commit();
    await settle();
    expect(isBlocked()).toBe(true);
    second.commit();
    // Chờ hết loạt effect rồi mới mở.
    expect(isBlocked()).toBe(true);
    await settle();
    expect(readDenial(client, HASH)).toBeNull();
    expect([first, second, otherKey, other].map(({ calls }) => calls)).toEqual([3, 3, 0, 0]);
  });

  it('nơi đăng ký sau dựng xong trước: vẫn phải chờ nơi đăng ký đầu', async () => {
    const client = createTestQueryClient();
    const [first, second] = [watch(client), watch(client)];
    denyReads(client, KEY, denied());
    allowReads(client, HASH);
    second.commit();
    await settle();
    expect(readDenial(client, HASH)?.status).toBe(403);
    first.commit();
    await settle();
    expect(readDenial(client, HASH)).toBeNull();
  });

  it('đang chờ mở mà nơi cuối cùng chưa dựng xong rời đi: khóa mở, nơi còn lại được báo', async () => {
    const client = createTestQueryClient();
    const [first, second] = [watch(client), watch(client)];
    denyReads(client, KEY, denied());
    allowReads(client, HASH);
    first.commit();
    await settle();
    expect([readDenial(client, HASH)?.status, first.calls]).toEqual([403, 2]);
    second.leave();
    await settle();
    expect([readDenial(client, HASH), first.calls]).toEqual([null, 3]);
  });

  it('nơi đến khi đang chờ mở cũng được báo và cũng phải dựng xong thì mới mở', async () => {
    const client = createTestQueryClient();
    const first = watch(client);
    denyReads(client, KEY, denied());
    allowReads(client, HASH);
    const late = watch(client);
    expect(late.seen !== null && late.seen === first.seen).toBe(true);
    first.commit();
    await settle();
    expect(readDenial(client, HASH)?.status).toBe(403);
    late.commit();
    await settle();
    expect(readDenial(client, HASH)).toBeNull();
  });

  it('nơi chỉ giữ bản ghi thì không phải chờ; chỉ còn nơi đó thì mở ngay', async () => {
    const client = createTestQueryClient();
    const reader = watch(client);
    watch(client, KEY, false);
    denyReads(client, KEY, denied());
    allowReads(client, HASH);
    await settle();
    expect(readDenial(client, HASH)?.status).toBe(403);
    reader.commit();
    await settle();
    expect(readDenial(client, HASH)).toBeNull();
    denyReads(client, KEY, denied());
    allowReads(client, HASH);
    reader.leave();
    await settle();
    expect(readDenial(client, HASH)).toBeNull();
  });

  it('dựng xong với tin của lần thử lại trước thì không mở cho lần sau', async () => {
    const client = createTestQueryClient();
    const place = watch(client);
    denyReads(client, KEY, denied());
    allowReads(client, HASH);
    place.commit();
    denyReads(client, KEY, denied(404));
    allowReads(client, HASH);
    await settle();
    expect(readDenial(client, HASH)?.status).toBe(404);
    place.commit();
    await settle();
    expect(readDenial(client, HASH)).toBeNull();
  });

  it('bị từ chối thêm lần nữa thì giữ lỗi mới nhất', () => {
    const client = createTestQueryClient();
    const place = watch(client);
    denyReads(client, KEY, denied(403));
    denyReads(client, KEY, denied(404));
    expect(readDenial(client, HASH)?.status).toBe(404);
    expect(place.calls).toBe(2);
  });

  it('không nơi nào xem thì không ghi, để không sót bản ghi', () => {
    const client = createTestQueryClient();
    denyReads(client, KEY, denied());
    expect(readDenial(client, HASH)).toBeNull();
    const place = watch(client);
    expect([readDenial(client, HASH), place.calls]).toEqual([null, 0]);
  });

  it('khóa không bị từ chối mà thử lại thì không báo, không hủy lượt đọc đang chạy', async () => {
    const client = createTestQueryClient();
    const place = watch(client);
    const reading = client.fetchQuery({
      queryKey: KEY,
      queryFn: () => microtask().then(() => 'bản mới'),
    });
    allowReads(client, HASH);
    expect(await reading).toBe('bản mới');
    expect(place.calls).toBe(0);
  });

  it('còn một nơi xem là còn bản ghi; nơi cuối cùng rời đi thì hết', async () => {
    const client = createTestQueryClient();
    const first = watch(client);
    const second = watch(client);
    denyReads(client, KEY, denied());
    first.leave();
    await microtask();
    expect(readDenial(client, HASH)?.status).toBe(403);
    second.leave();
    await microtask();
    expect(readDenial(client, HASH)).toBeNull();
  });

  it('mọi nơi rời rồi đăng ký lại trong cùng nhịp (effect chạy lại): bản ghi còn nguyên', async () => {
    const client = createTestQueryClient();
    const first = watch(client);
    const second = watch(client);
    denyReads(client, KEY, denied());
    first.leave();
    second.leave();
    const leaveFirst = watchDenial(client, KEY, first.listener);
    expect(readDenial(client, HASH)?.status).toBe(403);
    const leaveSecond = watchDenial(client, KEY, second.listener);
    await microtask();
    expect(readDenial(client, HASH)?.status).toBe(403);

    leaveFirst();
    leaveSecond();
    await microtask();
    expect(readDenial(client, HASH)).toBeNull();
  });

  it('nơi khác đăng ký đúng lúc nơi cũ vừa rời: bắt đầu lại, lượt dọn của nơi cũ không đụng tới nơi mới', async () => {
    const client = createTestQueryClient();
    const old = watch(client);
    denyReads(client, KEY, denied());
    old.leave();
    const next = watch(client);
    expect(readDenial(client, HASH)).toBeNull();
    denyReads(client, KEY, denied(404));
    await microtask();
    expect(readDenial(client, HASH)?.status).toBe(404);
    expect(next.calls).toBe(1);
  });

  it('nơi đã rời từ nhịp trước quay lại sau khi nơi cuối cùng rời: cũng bắt đầu lại', async () => {
    const client = createTestQueryClient();
    const first = watch(client);
    const second = watch(client);
    denyReads(client, KEY, denied());
    first.leave();
    await microtask();
    second.leave();
    watchDenial(client, KEY, first.listener);
    expect(readDenial(client, HASH)).toBeNull();
  });

  it('nơi vừa rời đăng ký khóa khác: bỏ bản ghi ngay, quay lại trong cùng nhịp cũng không thấy lỗi cũ', () => {
    const client = createTestQueryClient();
    const place = watch(client);
    denyReads(client, KEY, denied());
    place.leave();
    expect(readDenial(client, HASH)?.status).toBe(403);
    const leaveOther = watchDenial(client, OTHER_KEY, place.listener);
    expect(readDenial(client, HASH)).toBeNull();
    leaveOther();
    watchDenial(client, KEY, place.listener);
    expect(readDenial(client, HASH)).toBeNull();
  });

  it('hai nơi vừa rời, một nơi sang khóa khác: nơi kia đăng ký lại vẫn còn bản ghi; cả hai sang khóa khác thì hết', () => {
    const client = createTestQueryClient();
    const [first, second] = [watch(client), watch(client)];
    denyReads(client, KEY, denied());
    first.leave();
    second.leave();
    watchDenial(client, OTHER_KEY, first.listener);
    expect(readDenial(client, HASH)?.status).toBe(403);
    const leaveSecond = watchDenial(client, KEY, second.listener);
    expect(readDenial(client, HASH)?.status).toBe(403);
    leaveSecond();
    watchDenial(client, OTHER_KEY, second.listener);
    expect(readDenial(client, HASH)).toBeNull();
  });

  it('một nơi sang khóa khác, nơi kia vẫn xem: bản ghi còn nguyên', () => {
    const client = createTestQueryClient();
    const first = watch(client);
    watch(client);
    denyReads(client, KEY, denied());
    first.leave();
    watchDenial(client, OTHER_KEY, first.listener);
    expect(readDenial(client, HASH)?.status).toBe(403);
  });

  describe('lượt đọc còn lại khi bản ghi hết', () => {
    const endings = [
      { label: 'nơi cuối cùng rời đi', end: 'leave' },
      { label: 'bấm thử lại', end: 'allow' },
    ] as const;

    function open() {
      const client = createTestQueryClient();
      const place = watch(client);
      let gets = 0;
      const options = {
        queryKey: KEY,
        queryFn: () => {
          gets += 1;
          return `bản ${gets}`;
        },
      };
      const finish = async (end: 'leave' | 'allow') => {
        const before = gets;
        if (end === 'leave') {
          place.leave();
        } else {
          const old = place.seen;
          allowReads(client, HASH);
          // Chưa dựng xong, hoặc lần dựng chưa nhận tin thử lại, thì còn chặn.
          place.commit(old);
          place.commit(null);
          await settle();
          expect([gets, readDenial(client, HASH) === null]).toEqual([before, false]);
          place.commit();
          await settle();
          expect([gets, readDenial(client, HASH)]).toEqual([before, null]);
          place.commit();
        }
        await settle();
      };
      return { client, place, options, finish, gets: () => gets };
    }

    it.each(endings)(
      '$label, không ai đang đọc: lượt treo bị hủy, có mạng lại thì 0 GET',
      async ({ end }) => {
        const { client, options, finish, gets } = open();
        onlineManager.setOnline(false);
        client.fetchQuery(options).catch(() => undefined);
        expect(client.getQueryState(KEY)?.fetchStatus).toBe('paused');
        denyReads(client, KEY, denied());
        await finish(end);
        expect(client.getQueryState(KEY)?.fetchStatus).toBe('idle');
        onlineManager.setOnline(true);
        await settle();
        expect(gets()).toBe(0);
      },
    );

    it.each(endings)(
      '$label, có nơi khác đang bật và bị chặn: nơi đó đọc lại đúng một lần',
      async ({ end }) => {
        const { client, options, finish, gets } = open();
        denyReads(client, KEY, denied());
        let sent = 0;
        const observer = new QueryObserver(client, {
          ...options,
          queryFn: () => {
            if (readDenial(client, HASH) !== null) {
              void client.cancelQueries({ queryKey: KEY, exact: true });
              throw new Error('blocked');
            }
            sent += 1;
            return options.queryFn();
          },
        });
        const stop = observer.subscribe(() => undefined);
        await settle();
        expect(observer.getCurrentResult()).toMatchObject({
          status: 'pending',
          fetchStatus: 'idle',
        });
        expect(sent).toBe(0);
        await finish(end);
        expect(observer.getCurrentResult().data).toBe('bản 1');
        expect([sent, gets()]).toEqual([1, 1]);
        stop();
      },
    );

    it.each(endings)('$label, nơi khác đang bật đã có bản mới: 0 GET thêm', async ({ end }) => {
      const { client, options, finish, gets } = open();
      const observer = new QueryObserver(client, options);
      const stop = observer.subscribe(() => undefined);
      await settle();
      expect(gets()).toBe(1);
      denyReads(client, KEY, denied());
      await finish(end);
      expect(gets()).toBe(1);
      expect(observer.getCurrentResult().data).toBe('bản 1');
      stop();
    });

    /** Nơi đọc không qua chốt nào, đang bật mà trống và không có lượt đọc: đúng trạng thái sau khi bị chặn. */
    async function openIdle() {
      const context = open();
      const { client, options } = context;
      denyReads(client, KEY, denied());
      const observer = new QueryObserver(client, options);
      const stop = observer.subscribe(() => undefined);
      await client.cancelQueries({ queryKey: KEY, exact: true });
      expect(client.getQueryState(KEY)).toMatchObject({ data: undefined, fetchStatus: 'idle' });
      const start = context.gets();
      const refetch = vi.spyOn(observer, 'refetch');
      return { ...context, observer, stop, refetch, sent: () => context.gets() - start };
    }

    it('nơi đang bật chuyển sang khóa khác trong cùng nhịp nơi xem rời đi: 0 GET cho khóa cũ', async () => {
      const { client, place, observer, options, sent, stop } = await openIdle();
      place.leave();
      watchDenial(client, OTHER_KEY, place.listener);
      expect([readDenial(client, HASH), sent()]).toEqual([null, 0]);
      observer.setOptions({ ...options, queryKey: OTHER_KEY, enabled: false });
      await settle();
      expect(sent()).toBe(0);
      stop();
    });

    it.each(endings)('$label, truy vấn từng lỗi mà không nơi nào đọc: 0 GET', async ({ end }) => {
      const { client, options, finish, gets } = open();
      await client
        .fetchQuery({ ...options, queryFn: () => Promise.reject(new Error('mất mạng')) })
        .catch(() => undefined);
      expect(client.getQueryState(KEY)?.status).toBe('error');
      void client.getQueryCache().find({ queryKey: KEY })!.setOptions(options);
      denyReads(client, KEY, denied());
      await finish(end);
      expect(gets()).toBe(0);
    });

    it('khóa bị từ chối lại trước cuối nhịp: không đọc lại', async () => {
      const { client, place, sent, stop } = await openIdle();
      place.leave();
      watch(client);
      denyReads(client, KEY, denied(404));
      await settle();
      expect([readDenial(client, HASH)?.status, sent()]).toEqual([404, 0]);
      stop();
    });

    it('bấm thử lại rồi bị từ chối lại trước khi dựng xong: còn chặn, không đọc lại', async () => {
      const { client, place, sent, stop } = await openIdle();
      allowReads(client, HASH);
      const retried = place.seen;
      denyReads(client, KEY, denied(404));
      place.commit(retried);
      place.commit();
      await settle();
      expect([readDenial(client, HASH)?.status, sent()]).toEqual([404, 0]);
      stop();
    });

    it('khóa vừa mở thì bị từ chối lại trước khi dựng xong: không đọc lại', async () => {
      const { client, place, sent, stop } = await openIdle();
      allowReads(client, HASH);
      place.commit();
      await settle();
      const opened = place.seen;
      denyReads(client, KEY, denied(404));
      place.commit(opened);
      await settle();
      expect([readDenial(client, HASH)?.status, sent()]).toEqual([404, 0]);
      stop();
    });

    it('dựng xong sau thử lại, chưa kịp mở thì nơi xem đổi người và bị từ chối lại: không mở, không đọc', async () => {
      const { client, place, sent, stop } = await openIdle();
      allowReads(client, HASH);
      place.commit();
      place.leave();
      watch(client);
      denyReads(client, KEY, denied(404));
      await settle();
      expect([readDenial(client, HASH)?.status, sent()]).toEqual([404, 0]);
      stop();
    });

    it('bấm thử lại rồi nơi xem rời đi trước khi dựng xong: nơi đang bật đọc lại đúng một lần', async () => {
      const { client, place, sent, stop } = await openIdle();
      allowReads(client, HASH);
      place.leave();
      expect(sent()).toBe(0);
      await settle();
      expect(sent()).toBe(1);
      stop();
    });

    it('dựng thêm lần nữa sau khi đã đọc lại: không đọc thêm', async () => {
      const { client, place, sent, refetch, stop } = await openIdle();
      allowReads(client, HASH);
      place.commit();
      await settle();
      place.commit();
      place.commit();
      // Chờ hết loạt effect rồi mới đọc.
      expect(refetch.mock.calls.length).toBe(0);
      await settle();
      place.commit();
      await settle();
      expect([refetch.mock.calls.length, sent()]).toEqual([1, 1]);
      stop();
    });

    it('khóa vừa mở, nơi xem rời đi trước khi dựng xong: nơi đang bật đọc lại đúng một lần', async () => {
      const { client, place, sent, stop } = await openIdle();
      allowReads(client, HASH);
      place.commit();
      await settle();
      expect([readDenial(client, HASH), sent()]).toEqual([null, 0]);
      place.leave();
      await settle();
      expect(sent()).toBe(1);
      stop();
    });

    it('khóa vừa mở, nơi khác đến rồi nơi cũ rời đi: nơi mới dựng xong thì nơi đang bật đọc lại đúng một lần', async () => {
      const { client, place, sent, stop } = await openIdle();
      allowReads(client, HASH);
      place.commit();
      await settle();
      const late = watch(client);
      place.leave();
      await settle();
      expect(sent()).toBe(0);
      late.commit();
      await settle();
      expect(sent()).toBe(1);
      stop();
    });

    it.each([
      ['có mạng', false],
      ['mất mạng rồi có lại', true],
    ])(
      '%s, khóa vừa mở, nơi đọc rời đi mà còn nơi giữ bản ghi: nơi đang bật đọc lại đúng một lần',
      async (_, isOffline) => {
        const { client, place, observer, sent, gets, stop } = await openIdle();
        // Có nối thì tin có mạng lại mới tới các truy vấn.
        client.mount();
        watch(client, KEY, false);
        if (isOffline) {
          onlineManager.setOnline(false);
          void observer.refetch();
          expect(client.getQueryState(KEY)?.fetchStatus).toBe('paused');
        }
        allowReads(client, HASH);
        place.commit();
        await settle();
        expect([readDenial(client, HASH), sent()]).toEqual([null, 0]);
        place.leave();
        await settle();
        // Mất mạng thì phải có lượt đọc treo của lần xét này, không trông vào việc TanStack tự đọc khi có mạng.
        expect(client.getQueryState(KEY)?.fetchStatus).toBe(isOffline ? 'paused' : 'idle');
        expect(sent()).toBe(isOffline ? 0 : 1);
        onlineManager.setOnline(true);
        await settle();
        expect(sent()).toBe(1);
        expect(observer.getCurrentResult().data).toBe(`bản ${gets()}`);
        stop();
        client.unmount();
      },
    );

    it('khóa vừa mở, nơi đọc rời đi, lần đọc lại bị 500 rồi nơi giữ bản ghi cũng rời: không đọc thêm', async () => {
      const { client, place, observer, options, stop } = await openIdle();
      const keeper = watch(client, KEY, false);
      const queryFn = vi.fn(() => Promise.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'x')));
      observer.setOptions({ ...options, retry: false, queryFn });
      allowReads(client, HASH);
      place.commit();
      await settle();
      place.leave();
      await settle();
      expect(queryFn.mock.calls.length).toBe(1);
      keeper.leave();
      await settle();
      expect([queryFn.mock.calls.length, client.getQueryState(KEY)?.status]).toEqual([1, 'error']);
      stop();
    });

    it('lượt đọc treo từ trước khi mở, nơi đó đã tắt: có mạng lại trước hay sau lần dựng nhận tin mở đều 0 GET', async () => {
      const { client, place, observer, options, sent, stop } = await openIdle();
      client.mount();
      onlineManager.setOnline(false);
      void observer.refetch();
      observer.setOptions({ ...options, enabled: false });
      expect(client.getQueryState(KEY)?.fetchStatus).toBe('paused');
      allowReads(client, HASH);
      place.commit();
      await settle();
      expect([readDenial(client, HASH), sent()]).toEqual([null, 0]);
      onlineManager.setOnline(true);
      await settle();
      expect(sent()).toBe(0);
      place.commit();
      await settle();
      expect(sent()).toBe(0);
      observer.setOptions(options);
      await settle();
      expect(sent()).toBe(1);
      stop();
      client.unmount();
    });

    it('hai nơi đọc cùng dựng xong: nơi đang bật không qua `useDeniedQuery` đọc lại đúng một lần', async () => {
      const { client, place, sent, stop } = await openIdle();
      const second = watch(client);
      allowReads(client, HASH);
      place.commit();
      second.commit();
      await settle();
      expect([readDenial(client, HASH), sent()]).toEqual([null, 0]);
      place.commit();
      second.commit();
      await settle();
      expect(sent()).toBe(1);
      stop();
    });

    it('khóa không bị từ chối, nơi đọc cuối rời đi mà còn nơi giữ bản ghi: không đọc lại lượt đã lỗi', async () => {
      const { client, place, options } = open();
      watch(client, KEY, false);
      let failed = 0;
      const observer = new QueryObserver(client, {
        ...options,
        retry: false,
        queryFn: () => {
          failed += 1;
          return Promise.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'x'));
        },
      });
      const stop = observer.subscribe(() => undefined);
      await settle();
      expect([failed, client.getQueryState(KEY)?.status]).toEqual([1, 'error']);
      place.leave();
      await settle();
      expect(failed).toBe(1);
      stop();
    });

    it('hai lần thử lại liên tiếp: lần sau dựng xong mới đọc, đúng một lần', async () => {
      const { client, place, observer, sent, gets, stop } = await openIdle();
      allowReads(client, HASH);
      place.commit();
      await settle();
      denyReads(client, KEY, denied(404));
      allowReads(client, HASH);
      expect(sent()).toBe(0);
      place.commit();
      await settle();
      expect([readDenial(client, HASH), sent()]).toEqual([null, 0]);
      place.commit();
      await settle();
      expect(sent()).toBe(1);
      expect(observer.getCurrentResult().data).toBe(`bản ${gets()}`);
      stop();
    });

    it('chỉ còn nơi giữ bản ghi mà bấm thử lại: mở ngay, nơi đang bật đọc lại đúng một lần', async () => {
      const { client, place, sent, stop } = await openIdle();
      watch(client, KEY, false);
      place.leave();
      await settle();
      expect([readDenial(client, HASH)?.status, sent()]).toEqual([403, 0]);
      allowReads(client, HASH);
      await settle();
      expect([readDenial(client, HASH), sent()]).toEqual([null, 1]);
      stop();
    });

    it('lần đọc lại sau thử lại bị lỗi 500, màn dựng thêm lần nữa: không tự đọc tiếp', async () => {
      const { client, place, observer, options, stop } = await openIdle();
      let failed = 0;
      observer.setOptions({
        ...options,
        retry: false,
        queryFn: () => {
          failed += 1;
          return Promise.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'x'));
        },
      });
      allowReads(client, HASH);
      place.commit();
      await settle();
      place.commit();
      await settle();
      expect([failed, client.getQueryState(KEY)?.fetchStatus]).toEqual([1, 'idle']);
      place.commit();
      await settle();
      expect(failed).toBe(1);
      stop();
    });

    it.each(endings)('$label, nơi đang bật đã tự đọc rồi: không gọi đọc thêm', async ({ end }) => {
      const { client, place, observer, sent, refetch, stop } = await openIdle();
      if (end === 'leave') place.leave();
      else {
        allowReads(client, HASH);
        place.commit();
        await settle();
      }
      void observer.refetch();
      expect(client.getQueryState(KEY)?.fetchStatus).toBe('fetching');
      if (end === 'allow') place.commit();
      await settle();
      expect([refetch.mock.calls.length, sent()]).toEqual([1, 1]);
      stop();
    });

    it.each(endings)('$label, một nơi tắt và hai nơi bật: một GET chung', async ({ end }) => {
      const { client, options, finish, gets } = open();
      denyReads(client, KEY, denied());
      const offRead = vi.fn(() => 'bản của nơi tắt');
      const off = new QueryObserver(client, { ...options, enabled: false, queryFn: offRead });
      const [first, second] = [
        new QueryObserver(client, options),
        new QueryObserver(client, options),
      ];
      const stops = [off, first, second].map((place) => place.subscribe(() => undefined));
      await client.cancelQueries({ queryKey: KEY, exact: true });
      const before = gets();
      const asked = [off, first, second].map((place) => vi.spyOn(place, 'refetch'));
      await finish(end);
      expect([gets() - before, offRead.mock.calls.length]).toEqual([1, 0]);
      expect(asked.map(({ mock }) => mock.calls.length)).toEqual([0, 1, 0]);
      expect(second.getCurrentResult().data).toBe(`bản ${gets()}`);
      stops.forEach((stop) => stop());
    });

    it.each([
      ['chưa dựng xong', false, false],
      ['đã dựng xong, khóa chưa kịp mở', true, false],
      ['khóa đã mở, dựng xong lần nữa', true, true],
    ])(
      'bấm thử lại, nơi cũ %s thì rời, nơi mới đến và đọc trong cùng nhịp: lượt đó không bị hủy, đúng một GET',
      async (_, isCommitted, isOpened) => {
        const { client, place, observer, options, stop } = await openIdle();
        allowReads(client, HASH);
        if (isCommitted) place.commit();
        if (isOpened) {
          await settle();
          expect(readDenial(client, HASH)).toBeNull();
          place.commit();
        }
        place.leave();
        watch(client);
        const reply = createDeferred<string>();
        const queryFn = vi.fn(({ signal }: { signal: AbortSignal }) => {
          signal.addEventListener('abort', () => reply.resolve('đã hủy'));
          return reply.promise;
        });
        observer.setOptions({ ...options, queryFn });
        void observer.refetch();
        await settle();
        expect(queryFn.mock.calls.length).toBe(1);
        expect(queryFn.mock.calls[0]![0].signal.aborted).toBe(false);
        reply.resolve('bản đầu tiên');
        await settle();
        expect(observer.getCurrentResult().data).toBe('bản đầu tiên');
        expect(queryFn.mock.calls.length).toBe(1);
        stop();
      },
    );

    it('nơi cuối cùng rời đi khi khóa không bị từ chối: lượt đọc đang chạy không bị hủy', async () => {
      const { client, finish } = open();
      const reply = createDeferred<string>();
      const reading = client.fetchQuery({ queryKey: KEY, queryFn: () => reply.promise });
      reading.catch(() => undefined);
      await finish('leave');
      expect(client.getQueryState(KEY)?.fetchStatus).toBe('fetching');
      reply.resolve('bản mới');
      expect(await reading).toBe('bản mới');
    });
  });
});
