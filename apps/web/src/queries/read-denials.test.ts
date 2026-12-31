import { onlineManager, QueryClient, QueryObserver } from '@tanstack/react-query';
import { ApiRequestError } from '@vpm/api-client';
import { afterEach, describe, expect, it } from 'vitest';
import { settle } from '../../test/helpers/customers';
import { createDeferred } from '../../test/helpers/deferred';
import { createTestQueryClient } from '../../test/helpers/query';
import { allowReads, denyReads, readDenial, watchDenial } from './read-denials';

const KEY = ['denials', 'a'];
const HASH = '["denials","a"]';
const OTHER_KEY = ['denials', 'b'];
const OTHER_HASH = '["denials","b"]';
const denied = (status = 403) => new ApiRequestError(status, 'FORBIDDEN', 'x');
const microtask = () => Promise.resolve();

afterEach(() => onlineManager.setOnline(true));

/** Một nơi xem, đếm số lần được báo. */
function watch(client: QueryClient, queryKey = KEY) {
  const place = { calls: 0, leave: () => undefined as void, listener: () => undefined as void };
  place.listener = () => {
    place.calls += 1;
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
        if (end === 'leave') place.leave();
        else allowReads(client, HASH);
        await settle();
      };
      return { client, options, finish, gets: () => gets };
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
