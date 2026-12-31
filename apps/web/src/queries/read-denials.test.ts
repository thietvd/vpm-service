import { onlineManager, QueryClient, QueryObserver } from '@tanstack/react-query';
import { ApiRequestError } from '@vpm/api-client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { settle } from '../../test/helpers/customers';
import { createDeferred } from '../../test/helpers/deferred';
import { createTestQueryClient } from '../../test/helpers/query';
import { allowReads, denyReads, readDenial, resumeReads, watchDenial } from './read-denials';

const KEY = ['denials', 'a'];
const HASH = '["denials","a"]';
const OTHER_KEY = ['denials', 'b'];
const OTHER_HASH = '["denials","b"]';
const denied = (status = 403) =>
  new ApiRequestError(status, status === 404 ? 'NOT_FOUND' : 'FORBIDDEN', 'x');
const microtask = () => Promise.resolve();

afterEach(() => onlineManager.setOnline(true));

/** Một nơi xem, đếm số lần được báo. */
function watch(client: QueryClient, queryKey = KEY) {
  const place = {
    calls: 0,
    seen: null as object | null,
    leave: () => undefined as void,
    listener: (change: object) => {
      place.calls += 1;
      place.seen = change;
    },
  };
  place.leave = watchDenial(client, queryKey, place.listener);
  return place;
}

describe('read-denials', () => {
  it('có bản ghi của đúng khóa, đúng client; báo mọi nơi đang xem; thử lại thì hết và báo lại', () => {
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

    allowReads(client, HASH);
    expect(readDenial(client, HASH)).toBeNull();
    expect([first, second, otherKey, other].map(({ calls }) => calls)).toEqual([2, 2, 0, 0]);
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
          // Chưa dựng xong, hoặc lần dựng chưa nhận tin thử lại, thì chưa đọc.
          resumeReads(client, HASH, old);
          resumeReads(client, HASH, null);
          await settle();
          expect(gets).toBe(before);
          resumeReads(client, HASH, place.seen);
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

    it('bấm thử lại rồi bị từ chối lại trước khi dựng xong: không đọc lại', async () => {
      const { client, place, sent, stop } = await openIdle();
      allowReads(client, HASH);
      const retried = place.seen;
      denyReads(client, KEY, denied(404));
      resumeReads(client, HASH, retried);
      resumeReads(client, HASH, place.seen);
      await settle();
      expect([readDenial(client, HASH)?.status, sent()]).toEqual([404, 0]);
      stop();
    });

    it('dựng xong sau thử lại, chưa kịp đọc thì bị từ chối lại: không đọc lại', async () => {
      const { client, place, sent, stop } = await openIdle();
      allowReads(client, HASH);
      resumeReads(client, HASH, place.seen);
      denyReads(client, KEY, denied(404));
      await settle();
      expect([readDenial(client, HASH)?.status, sent()]).toEqual([404, 0]);
      stop();
    });

    it('dựng xong sau thử lại, chưa kịp đọc thì nơi xem đổi người và bị từ chối lại: không đọc lại', async () => {
      const { client, place, sent, stop } = await openIdle();
      allowReads(client, HASH);
      resumeReads(client, HASH, place.seen);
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
      resumeReads(client, HASH, place.seen);
      resumeReads(client, HASH, place.seen);
      // Chờ hết loạt effect rồi mới đọc.
      expect(refetch.mock.calls.length).toBe(0);
      await settle();
      resumeReads(client, HASH, place.seen);
      await settle();
      expect([refetch.mock.calls.length, sent()]).toEqual([1, 1]);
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
      resumeReads(client, HASH, place.seen);
      await settle();
      expect([failed, client.getQueryState(KEY)?.fetchStatus]).toEqual([1, 'idle']);
      resumeReads(client, HASH, place.seen);
      await settle();
      expect(failed).toBe(1);
      stop();
    });

    it.each(endings)('$label, nơi đang bật đã tự đọc rồi: không gọi đọc thêm', async ({ end }) => {
      const { client, place, observer, sent, refetch, stop } = await openIdle();
      if (end === 'leave') place.leave();
      else allowReads(client, HASH);
      void observer.refetch();
      expect(client.getQueryState(KEY)?.fetchStatus).toBe('fetching');
      if (end === 'allow') resumeReads(client, HASH, place.seen);
      await settle();
      expect([refetch.mock.calls.length, sent()]).toEqual([1, 1]);
      stop();
    });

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
