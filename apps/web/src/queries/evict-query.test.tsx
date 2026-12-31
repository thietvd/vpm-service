import { QueryObserver, useQuery, type Query, type QueryClient } from '@tanstack/react-query';
import { act, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeferred } from '../../test/helpers/deferred';
import type { Captured, ExpectedRequest } from '../../test/helpers/email-reviews';
import { apiError, ME_ID, settle } from '../../test/helpers/mailbox';
import { createTestQueryClient, hookWrapper } from '../../test/helpers/query';
import {
  beforeFirstRefresh,
  createLabeler,
  expectRequestSet,
  holdLateGets,
  holdWrite,
  readCache,
  type LabelOf,
} from '../../test/helpers/revocation';
import { createFakeSession, makeMe } from '../../test/helpers/session';
import { http } from '../api/http';
import { useDeniedQuery } from '../pages/users/useDeniedQuery';
import {
  denyReviews,
  dropReviewedMail,
  emailReviewKeys,
  nextReviewView,
  useEmailReviewSummary,
  useEmailReviewWrite,
  useListEmailReviews,
} from './email-reviews';
import { equipmentKeys, useListEquipment } from './equipment';
import { discardQuery, emptyQuery, evictQuery, replaceObservedQuery } from './evict-query';
import { clearMailMarks, currentMarkSeq, isMailHiddenSince, useMailMarks } from './mail-marks';
import {
  currentQueueEpoch,
  dropEquipmentSearches,
  forbidMails,
  mailboxKeys,
  purgeMails,
  refreshMails,
  useEmailActions,
  useEmailMessage,
  useEmailQueueAlert,
  useEmailSource,
  useListEmailMessages,
  useListEmailQueue,
} from './mailbox';
import { readDenial } from './read-denials';
import { evictReviews, subscribeReviewsEvicted } from './review-cache';
import { clearScopedWriteState } from './scoped-write';

afterEach(() => {
  vi.restoreAllMocks();
});

interface Row {
  version: number;
}

const KEY = ['evict', 'a'];
const SEED: Row = { version: 10 };

const ACTIONS = {
  'replaceObservedQuery, không bản lọc': replaceObservedQuery,
  'replaceObservedQuery, có bản lọc': (client: QueryClient, query: Query) =>
    replaceObservedQuery(client, query, SEED),
  evictQuery,
  emptyQuery,
  discardQuery,
} as const;
type ActionName = keyof typeof ACTIONS;

/** Bản trong bảng hợp đồng, viết cứng. `autoGets`: số GET tự chạy khi có người xem đang bật. */
const CONTRACT: Record<ActionName, { isKeyKept: boolean; autoGets: number; data?: Row }> = {
  'replaceObservedQuery, không bản lọc': { isKeyKept: true, autoGets: 1 },
  'replaceObservedQuery, có bản lọc': { isKeyKept: true, autoGets: 1, data: { version: 10 } },
  evictQuery: { isKeyKept: true, autoGets: 1 },
  emptyQuery: { isKeyKept: true, autoGets: 0 },
  discardQuery: { isKeyKept: false, autoGets: 0 },
};

const WATCHERS: { label: string; enabled: boolean[] }[] = [
  { label: 'một observer bật', enabled: [true] },
  { label: 'một observer tắt', enabled: [false] },
  { label: 'hai observer bật', enabled: [true, true] },
  { label: 'một bật một tắt', enabled: [true, false] },
];

/**
 * GET số 1 đang chạy trên khóa đang có các observer này. `staleTime: Infinity`: chỉ truy vấn trống hoặc
 * bị đánh dấu cũ mới tự GET, nên bản lọc quên đánh dấu là lộ ngay.
 */
function open(enabled: boolean[], isSeeded: boolean) {
  const client = createTestQueryClient();
  const gets: ReturnType<typeof createDeferred<Row>>[] = [];
  const queryFn = () => {
    const next = createDeferred<Row>();
    gets.push(next);
    return next.promise;
  };
  if (isSeeded) {
    client.setQueryData(KEY, { version: 1 }, { updatedAt: 1_000 });
  }
  const watch = (isEnabled: boolean) =>
    new QueryObserver<Row>(client, {
      queryKey: KEY,
      queryFn,
      enabled: isEnabled,
      staleTime: Infinity,
    });
  const observers = enabled.map(watch);
  const seen = new Set<number>();
  for (const observer of observers) {
    observer.subscribe(({ data }) => {
      if (data !== undefined) seen.add(data.version);
    });
  }
  client.fetchQuery({ queryKey: KEY, queryFn, staleTime: 0 }).catch(() => undefined);
  const old = client.getQueryCache().find({ queryKey: KEY, exact: true })!;
  /** Các lần ghi dữ liệu vào cache, có phải ghi tay không. */
  const writes: { manual: boolean }[] = [];
  const stopRecording = client.getQueryCache().subscribe((event) => {
    if (event.type === 'updated' && event.action.type === 'success') {
      writes.push({ manual: event.action.manual === true });
    }
  });
  return {
    client,
    gets,
    old,
    observers,
    watch,
    /** Mọi phiên bản mà một observer từng báo ra. */
    seen,
    /** Các lần ghi từ lúc mở tới lúc gọi. */
    takeWrites: () => {
      stopRecording();
      return writes;
    },
    read: () => {
      const cached = client.getQueryCache().find({ queryKey: KEY, exact: true });
      return {
        cached:
          cached === undefined
            ? 'mất khóa'
            : {
                data: cached.state.data,
                dataUpdatedAt: cached.state.dataUpdatedAt,
                isInvalidated: cached.state.isInvalidated,
              },
        shown: observers.map((observer) => observer.getCurrentResult().data),
        watching: observers.map((observer) => {
          const query = observer.getCurrentQuery();
          if (query === old) return 'bản cũ';
          return query === cached ? 'bản trong cache' : 'bản đã gỡ';
        }),
        enabled: observers.map((observer) => observer.options.enabled),
        isEnabled: observers.map((observer) => observer.getCurrentResult().isEnabled),
        gets: gets.length,
      };
    },
  };
}

const EMPTY = { data: undefined, dataUpdatedAt: 0, isInvalidated: false };

describe('E-01: GET bắt đầu trước lượt thu hồi không ghi vào nơi đang có người xem', () => {
  const cases = (Object.keys(ACTIONS) as ActionName[]).flatMap((action) =>
    [...WATCHERS, { label: 'không observer', enabled: [] as boolean[] }]
      // Có bản lọc thì nơi gọi chỉ dùng khi có người xem.
      .filter(({ enabled }) => enabled.length > 0 || CONTRACT[action].data === undefined)
      .flatMap((watchers) =>
        (['đã xong ở mạng', 'còn chạy'] as const).flatMap((phase) =>
          [true, false].map((isSeeded) => ({
            action,
            ...watchers,
            phase,
            isSeeded,
            before: isSeeded ? 'có dữ liệu' : 'chưa có dữ liệu',
          })),
        ),
      ),
  );

  it.each(cases)(
    '$action, $label, GET $phase, $before',
    async ({ action, enabled, phase, isSeeded }) => {
      const { client, gets, old, seen, takeWrites, read } = open(enabled, isSeeded);
      const { isKeyKept, autoGets, data } = CONTRACT[action];
      expect(gets.length).toBe(1);
      const isSettled = phase === 'đã xong ở mạng';
      const held = isSettled ? holdWrite(old) : null;
      if (isSettled) {
        gets[0]!.resolve({ version: 2 });
        await settle();
        expect(held!.isHeld()).toBe(true);
      }
      seen.clear();

      ACTIONS[action](client, old);
      expect(takeWrites()).toEqual(data === undefined ? [] : [{ manual: true }]);
      const hasKey = isKeyKept && enabled.length > 0;
      const newGets = enabled.includes(true) ? autoGets : 0;
      const seeded = { data, dataUpdatedAt: isSeeded ? 1_000 : 0, isInvalidated: true };
      const expected = {
        cached: hasKey ? (data === undefined ? EMPTY : seeded) : 'mất khóa',
        shown: enabled.map(() => data),
        watching: enabled.map(() => (isKeyKept ? 'bản trong cache' : 'bản đã gỡ')),
        enabled,
        isEnabled: enabled,
        gets: 1 + newGets,
      };
      expect(read()).toStrictEqual(expected);

      if (isSettled) {
        held!.write();
      } else {
        gets[0]!.resolve({ version: 2 });
      }
      await settle();
      // Đối chứng: GET đã xong ở mạng vẫn ghi được, nhưng chỉ vào Query đã gỡ.
      expect(old.state.data).toStrictEqual(
        isSettled ? { version: 2 } : isSeeded ? { version: 1 } : undefined,
      );
      expect(read()).toStrictEqual(expected);

      for (const get of gets.slice(1)) get.reject(apiError(500, 'INTERNAL_ERROR'));
      await settle();
      // GET mới lỗi thì thư viện đánh dấu cũ, dữ liệu giữ nguyên.
      expect(read()).toStrictEqual(
        newGets === 0 || data !== undefined
          ? expected
          : { ...expected, cached: { ...EMPTY, isInvalidated: true } },
      );
      expect([...seen]).toEqual(data === undefined ? [] : [10]);
    },
  );
});

describe('E-01: truy vấn đã rời cache từ trước', () => {
  it.each(
    (Object.keys(ACTIONS) as ActionName[]).flatMap((action) => [
      { action, moment: 'có từ trước', isDuring: false },
      { action, moment: 'do nơi khác tạo ngay trong sự kiện removed', isDuring: true },
    ]),
  )(
    '$action: khóa đã có truy vấn mới hơn, $moment, thì truy vấn đó còn nguyên, observer cũ chuyển sang nó, 0 GET',
    async ({ action, isDuring }) => {
      const { client, gets, old, observers, watch, read } = open([true], true);
      gets[0]!.resolve({ version: 2 });
      await settle();
      expect(read().shown).toEqual([{ version: 2 }]);
      const cache = client.getQueryCache();
      const created: (Query | undefined)[] = [];
      const stop = cache.subscribe((event) => {
        if (event.type !== 'removed' || event.query !== old) return;
        stop();
        client.setQueryData(KEY, { version: 5 }, { updatedAt: 5_000 });
        created.push(cache.find({ queryKey: KEY, exact: true }));
        const other = watch(true);
        other.subscribe(() => undefined);
        observers.push(other);
      });
      if (!isDuring) cache.remove(old);
      expect(created.length).toBe(isDuring ? 0 : 1);

      ACTIONS[action](client, old);
      await settle();
      expect(created.length).toBe(1);
      expect(cache.find({ queryKey: KEY, exact: true }) === created[0]).toBe(true);
      expect(read()).toStrictEqual({
        cached: { data: { version: 5 }, dataUpdatedAt: 5_000, isInvalidated: false },
        shown: [{ version: 5 }, { version: 5 }],
        watching: ['bản trong cache', 'bản trong cache'],
        enabled: [true, true],
        isEnabled: [true, true],
        gets: 1,
      });
    },
  );

  it.each([
    { action: 'evictQuery', cached: EMPTY, watching: 'bản trong cache', gets: 2 },
    { action: 'emptyQuery', cached: EMPTY, watching: 'bản trong cache', gets: 1 },
    { action: 'discardQuery', cached: 'mất khóa', watching: 'bản đã gỡ', gets: 1 },
  ] as const)(
    '$action: khóa đang vắng thì như khi truy vấn còn trong cache',
    async ({ action, cached, watching, gets: expectedGets }) => {
      const { client, gets, old, read } = open([true], true);
      gets[0]!.resolve({ version: 2 });
      await settle();
      client.getQueryCache().remove(old);
      ACTIONS[action](client, old);
      expect(read()).toStrictEqual({
        cached,
        shown: [undefined],
        watching: [watching],
        enabled: [true],
        isEnabled: [true],
        gets: expectedGets,
      });
    },
  );
});

describe('E-01: nơi khác tạo truy vấn cùng khóa ngay trong sự kiện observerAdded', () => {
  it.each(['emptyQuery', 'discardQuery'] as const)(
    '%s, hai observer: truy vấn đó còn nguyên dữ liệu và cả hai observer, 0 GET',
    async (action) => {
      const { client, gets, old, observers, read } = open([true, true], true);
      gets[0]!.resolve({ version: 2 });
      await settle();
      const cache = client.getQueryCache();
      const replaced: Query[] = [];
      let created: Query | undefined;
      const stop = cache.subscribe((event) => {
        if (event.type !== 'observerAdded') return;
        stop();
        replaced.push(event.query as Query);
        replaceObservedQuery(client, event.query as Query, SEED);
        created = cache.find({ queryKey: KEY, exact: true });
      });
      ACTIONS[action](client, old);
      // Đối chứng: nơi nghe đã thay đúng bản trống vừa tạo.
      expect(replaced.map((query) => [query === old, query === created])).toEqual([[false, false]]);
      await settle();
      expect(created !== undefined && cache.find({ queryKey: KEY, exact: true }) === created).toBe(
        true,
      );
      expect(created!.observers.length).toBe(2);
      expect(created!.observers.every((observer) => observers.includes(observer as never))).toBe(
        true,
      );
      expect(read()).toStrictEqual({
        cached: { data: { version: 10 }, dataUpdatedAt: 0, isInvalidated: true },
        shown: [{ version: 10 }, { version: 10 }],
        watching: ['bản trong cache', 'bản trong cache'],
        enabled: [true, true],
        isEnabled: [true, true],
        gets: 1,
      });
    },
  );

  it('emptyQuery giữ gcTime: 0 của truy vấn gốc: rời màn là mất khóa', async () => {
    const client = createTestQueryClient();
    const observer = new QueryObserver<Row>(client, {
      queryKey: KEY,
      queryFn: () => Promise.resolve({ version: 1 }),
      gcTime: 0,
    });
    const leave = observer.subscribe(() => undefined);
    await settle();
    const find = () => client.getQueryCache().find({ queryKey: KEY, exact: true });
    const old = find()!;
    emptyQuery(client, old);
    const fresh = find();
    expect([fresh !== undefined && fresh !== old, fresh?.state.data]).toEqual([true, undefined]);
    leave();
    await settle();
    expect(find()).toBeUndefined();
  });
});

describe('Observer đã rời màn trước lượt thu hồi, rồi đăng ký lại', () => {
  it.each(['evictQuery', 'emptyQuery', 'discardQuery'] as const)(
    '%s: không thấy bản cũ, không thấy bản của GET muộn, chỉ thấy bản mới',
    async (action) => {
      const client = createTestQueryClient();
      const gets: ReturnType<typeof createDeferred<Row>>[] = [];
      const hook = renderHook(
        () =>
          useQuery<Row>({
            queryKey: KEY,
            queryFn: () => {
              const next = createDeferred<Row>();
              gets.push(next);
              return next.promise;
            },
          }),
        { wrapper: hookWrapper(client) },
      );
      const old = client.getQueryCache().find({ queryKey: KEY, exact: true })!;
      const observer = old.observers[0]!;
      gets[0]!.resolve({ version: 1 });
      await settle();
      const held = holdWrite(old);
      old.fetch(undefined, { cancelRefetch: true }).catch(() => undefined);
      await settle();
      gets[1]!.resolve({ version: 2 });
      await settle();
      expect(held.isHeld()).toBe(true);
      const { options } = observer;
      hook.unmount();
      expect(old.observers.length).toBe(0);

      ACTIONS[action](client, old);
      held.write();
      expect(old.state.data).toEqual({ version: 2 });
      // Đối chứng: observer đã rời màn còn giữ bản cũ, nên lúc đăng ký lại mới là lúc phải kiểm.
      expect(observer.getCurrentResult().data).toEqual({ version: 1 });

      // Đúng thứ tự của `useBaseQuery` khi các effect chạy lại.
      const seen: unknown[] = [];
      const see = () => seen.push(observer.getCurrentResult().data);
      observer.setOptions(options);
      see();
      observer.subscribe(see);
      see();
      observer.updateResult();
      see();
      await settle();
      expect(seen.filter((data) => data !== undefined)).toEqual([]);
      expect(gets.length).toBe(3);
      gets[2]!.resolve({ version: 3 });
      await settle();
      expect(seen.filter((data) => data !== undefined)).toEqual([{ version: 3 }]);
      expect(client.getQueryData(KEY)).toEqual({ version: 3 });
    },
  );
});

describe('E-02: emptyQuery, discardQuery không tự GET, trả lại đúng tùy chọn của observer', () => {
  const start = async (action: 'emptyQuery' | 'discardQuery', enabled: boolean[]) => {
    const page = open(enabled, true);
    page.gets[0]!.resolve({ version: 2 });
    await settle();
    expect(page.read().shown).toEqual(enabled.map(() => ({ version: 2 })));
    const optionsBefore = page.observers.map((observer) => observer.options);
    ACTIONS[action](page.client, page.old);
    expect(page.observers.map((o, index) => o.options === optionsBefore[index])).toEqual(
      enabled.map(() => true),
    );
    await settle();
    expect(page.gets.length).toBe(1);
    return page;
  };

  it.each(WATCHERS)('emptyQuery, $label: lần làm mới GET đúng một lần', async ({ enabled }) => {
    const { client, gets, observers, read } = await start('emptyQuery', enabled);
    // Màn dựng lại với tùy chọn cũ trước khi nơi gọi làm mới.
    for (const observer of observers) observer.setOptions(observer.options);
    await settle();
    expect(gets.length).toBe(1);
    const hasReader = enabled.includes(true);
    void client.invalidateQueries({ queryKey: KEY });
    await settle();
    expect(gets.length).toBe(hasReader ? 2 : 1);
    gets[1]?.resolve({ version: 3 });
    await settle();
    const { cached, ...rest } = read();
    const data = hasReader ? { version: 3 } : undefined;
    expect(typeof cached === 'string' ? cached : [cached.data, cached.isInvalidated]).toEqual([
      data,
      !hasReader,
    ]);
    expect(rest).toStrictEqual({
      shown: enabled.map(() => data),
      watching: enabled.map(() => 'bản trong cache'),
      enabled,
      isEnabled: enabled,
      gets: hasReader ? 2 : 1,
    });
  });

  it.each(WATCHERS)('discardQuery, $label: lần làm mới không GET', async ({ enabled }) => {
    const { client, read } = await start('discardQuery', enabled);
    void client.invalidateQueries({ queryKey: KEY });
    await settle();
    expect(read()).toStrictEqual({
      cached: 'mất khóa',
      shown: enabled.map(() => undefined),
      watching: enabled.map(() => 'bản đã gỡ'),
      enabled,
      isEnabled: enabled,
      gets: 1,
    });
  });
});

const ALERT_VIEW = 42;
const LIST_QUERY = { page: 1, page_size: 50 };
const QUEUE_QUERY = { handled: false, page: 1, page_size: 50 };
const EQUIPMENT_QUERY = { page: 1, page_size: 20 };
const REVIEW_QUERY = { line: 'CRS', status: 'TODO', page: 1, page_size: 10 } as const;
const SUMMARY_QUERY = { line: 'CRS' } as const;

const sessionOf = () =>
  createFakeSession({
    me: makeMe({ id: ME_ID, permissions: ['email.handle', 'equipment.view'] }),
  });

describe('E-03: cảnh báo hàng đợi sau khi dọn', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('purgeMails rồi refreshMails: GET ngay một lần, sau đó vẫn đọc lại đúng mỗi phút', async () => {
    const request = vi.spyOn(http, 'request').mockResolvedValue({ waiting: 1 });
    const client = createTestQueryClient();
    renderHook(() => useEmailQueueAlert(ALERT_VIEW, currentQueueEpoch()), {
      wrapper: sessionOf().createWrapper(client),
    });
    await act(() => vi.advanceTimersByTimeAsync(0));
    const getsAfter = async (ms: number) => {
      await act(() => vi.advanceTimersByTimeAsync(ms));
      return request.mock.calls.length;
    };
    expect(await getsAfter(0)).toBe(1);

    act(() => purgeMails(client, ME_ID));
    expect(await getsAfter(0)).toBe(1);
    act(() => refreshMails(client));
    expect(await getsAfter(0)).toBe(2);
    expect(await getsAfter(59_999)).toBe(2);
    expect(await getsAfter(1)).toBe(3);
    expect(await getsAfter(59_999)).toBe(3);
    expect(await getsAfter(1)).toBe(4);
    expect(request.mock.calls.map(([method, path]) => `${method} ${path}`)).toEqual([
      'GET /emails/queue/alert',
      'GET /emails/queue/alert',
      'GET /emails/queue/alert',
      'GET /emails/queue/alert',
    ]);
  });
});

const get = (path: string, query: Record<string, unknown> = {}): ExpectedRequest => ({
  method: 'GET',
  path,
  query,
  body: {},
});
/** Yêu cầu của từng khóa, viết cứng. */
const GET = {
  list: get('/emails', { page: 1, page_size: 50 }),
  queue: get('/emails/queue', { handled: false, page: 1, page_size: 50 }),
  queueAlert: get('/emails/queue/alert'),
  detail: get('/emails/501'),
  source: get('/emails/501/source'),
  equipment: get('/equipment', { page: 1, page_size: 20 }),
  reviews: get('/emails/reviews', { line: 'CRS', status: 'TODO', page: 1, page_size: 10 }),
  summary: get('/emails/reviews/summary', { line: 'CRS' }),
};
type Kind = keyof typeof GET;
const KINDS = Object.keys(GET) as Kind[];
const REPROCESS: ExpectedRequest = {
  method: 'POST',
  path: '/emails/501/reprocess',
  query: {},
  body: {},
};

/** Bản của từng lượt GET: hai thư A (501), B (502) và tên bản. */
const copyOf = (name: string) => ({
  total: 2,
  items: [{ email: { id: 501 } }, { email: { id: 502 } }],
  copy: name,
});

/** Mỗi địa chỉ: GET 1 trả bản đầu, GET 2 trả bản của lượt cũ, từ GET 3 trả bản mới hoặc lỗi 500. */
function serveMail({ isFailing = true, write }: { isFailing?: boolean; write?: () => unknown }) {
  const requests: Captured[] = [];
  vi.spyOn(http, 'request').mockImplementation((method, path, options) => {
    requests.push({
      method,
      path,
      query: { ...options?.query },
      body: (options?.body ?? {}) as Record<string, unknown>,
    });
    if (method !== 'GET') {
      return Promise.resolve().then(() => write?.());
    }
    const kind = KINDS.find((item) => GET[item].path === path)!;
    const round = requests.filter((item) => item.method === 'GET' && item.path === path).length;
    return round > 2 && isFailing
      ? Promise.reject(apiError(500, 'INTERNAL_ERROR'))
      : Promise.resolve(copyOf(`${kind}#${round}`));
  });
  return requests;
}

/** Khóa của một người dùng, cho mọi loại dữ liệu mà một lượt thu hồi có thể đụng tới. */
const keysOf = (userId: number, epoch: number, view: number) => ({
  list: mailboxKeys.list(userId, LIST_QUERY),
  queue: mailboxKeys.queue(userId, QUEUE_QUERY, epoch),
  queueAlert: mailboxKeys.queueAlert(userId, ALERT_VIEW),
  detail: mailboxKeys.detail(userId, 501),
  source: mailboxKeys.source(userId, 501),
  equipment: equipmentKeys.listEquipment(userId, EQUIPMENT_QUERY),
  reviews: emailReviewKeys.list(userId, view, REVIEW_QUERY),
  summary: emailReviewKeys.summary(userId, view, SUMMARY_QUERY),
});

/** Dữ liệu không lượt thu hồi nào được đụng: mọi khóa của người khác và số liệu giám sát của mình. */
function seedUntouched(client: QueryClient, epoch: number, view: number) {
  const others = keysOf(ME_ID + 1, epoch, view);
  const keys = {
    ...Object.fromEntries(KINDS.map((kind) => [`${kind} người khác`, others[kind]])),
    health: mailboxKeys.health(ME_ID),
  };
  for (const [name, key] of Object.entries(keys)) client.setQueryData(key, copyOf(name));
  return keys;
}
const UNTOUCHED = {
  'list người khác': 'list người khác',
  'queue người khác': 'queue người khác',
  'queueAlert người khác': 'queueAlert người khác',
  'detail người khác': 'detail người khác',
  'source người khác': 'source người khác',
  'equipment người khác': 'equipment người khác',
  'reviews người khác': 'reviews người khác',
  'summary người khác': 'summary người khác',
  health: 'health',
};

/** Mọi bản có thể gặp. Danh sách EM-03 còn mang số thứ tự dấu lúc GET của nó bắt đầu. */
function labelerOf(startSeq: number): LabelOf {
  const names = [
    ...KINDS.filter((kind) => kind !== 'reviews').flatMap((kind) =>
      [1, 2, 3].map((round) => `${kind}#${round}`),
    ),
    ...Object.keys(UNTOUCHED),
    'detail thư B',
    'source thư B',
  ];
  return createLabeler({
    ...Object.fromEntries(names.map((name) => [name, copyOf(name)])),
    'reviews#1': { ...copyOf('reviews#1'), startedSeq: startSeq },
    'reviews#2': { ...copyOf('reviews#2'), startedSeq: startSeq },
    // GET mới bắt đầu ngay sau dấu ẩn thư A.
    'reviews#3': { ...copyOf('reviews#3'), startedSeq: startSeq + 1 },
    'reviews#1 đã bỏ A': {
      total: 1,
      items: [{ email: { id: 502 } }],
      copy: 'reviews#1',
      startedSeq: startSeq,
    },
  });
}

describe('E-11: danh sách EM-03 đã xong ở mạng, rời màn, rồi thư A mất', () => {
  beforeEach(() => {
    clearMailMarks();
    clearScopedWriteState();
  });

  const REVIEW_INPUT = { base_version: 0, reading_hash: 'x', correct: {} as never, note: null };
  const PUT_REVIEW: ExpectedRequest = {
    method: 'PUT',
    path: '/emails/501/review',
    query: {},
    body: REVIEW_INPUT,
  };

  it.each([
    { label: 'PUT kiểm tay 404', via: 'review', reply: 404, sent: [PUT_REVIEW] },
    { label: 'gọi thẳng dropReviewedMail', via: 'drop', reply: 404, sent: [] },
    { label: 'EM-02 nhận 403', via: 'forbid', reply: 403, sent: [] },
    { label: 'lệnh ở EM-02 trả 404', via: 'actions', reply: 404, sent: [REPROCESS] },
    { label: 'lệnh ở EM-02 trả 403', via: 'actions', reply: 403, sent: [REPROCESS] },
    {
      label: 'lệnh ở EM-02 xong nhưng thư rời phạm vi',
      via: 'actions',
      reply: 200,
      sent: [REPROCESS],
    },
  ] as const)(
    '$label: mất khóa, GET cũ không ghi lại A, 0 GET mới',
    async ({ via, reply, sent }) => {
      const requests = serveMail({
        write: () =>
          reply === 200
            ? { email: null }
            : Promise.reject(apiError(reply, reply === 403 ? 'FORBIDDEN' : 'NOT_FOUND')),
      });
      const client = createTestQueryClient();
      const session = sessionOf();
      const wrapper = session.createWrapper(client);
      const view = nextReviewView();
      const untouched = seedUntouched(client, currentQueueEpoch(), view);
      const labelOf = labelerOf(currentMarkSeq());
      const { reviews, summary } = keysOf(ME_ID, currentQueueEpoch(), view);
      const writes = renderHook(
        () => ({ review: useEmailReviewWrite(501, view), actions: useEmailActions(501) }),
        { wrapper },
      );
      const screen = renderHook(
        () => [useListEmailReviews(view, REVIEW_QUERY), useEmailReviewSummary(view, SUMMARY_QUERY)],
        { wrapper },
      );
      await settle();
      const late = await holdLateGets(client, { reviews, summary }, labelOf);
      expectRequestSet(
        requests,
        [GET.reviews, GET.reviews, GET.summary, GET.summary],
        'Đối chứng: mỗi khóa đã GET hai lần',
      );

      screen.unmount();
      // Đối chứng: chỉ rời màn thì hai khóa vẫn còn, nên lệnh ghi phải tự dọn.
      expect(late.cache()).toEqual({ reviews: 'reviews#1', summary: 'summary#1' });
      const scope = session.getScopeGeneration();
      await act(async () => {
        if (via === 'review') {
          await writes.result.current.review.save({ input: REVIEW_INPUT, expectedScope: scope });
        } else if (via === 'actions') {
          await writes.result.current.actions.reprocess({ expectedScope: scope });
        } else if (via === 'forbid') {
          forbidMails(client, ME_ID);
        } else {
          dropReviewedMail(client, ME_ID, 501, scope, apiError(404, 'NOT_FOUND'));
        }
      });
      const GONE = { reviews: 'mất khóa', summary: 'mất khóa' };
      expect(late.cache()).toEqual(GONE);
      late.release();
      expect(late.cache()).toEqual(GONE);
      await settle();
      expect(late.cache()).toEqual(GONE);
      late.expectLateWritten();
      expect(readCache(client, untouched, labelOf)).toEqual(UNTOUCHED);
      expectRequestSet(requests.slice(4), sent, 'Chỉ có lệnh ghi, không GET nào');
    },
  );

  it('EM-03 còn mở: danh sách chỉ còn bản đã lọc A, tổng hợp trống, mỗi khóa GET lại đúng một lần rồi nhận bản mới', async () => {
    const requests = serveMail({ isFailing: false });
    const client = createTestQueryClient();
    const session = sessionOf();
    const view = nextReviewView();
    const labelOf = labelerOf(currentMarkSeq());
    const { reviews, summary } = keysOf(ME_ID, currentQueueEpoch(), view);
    const screen = renderHook(
      () => ({
        reviews: labelOf(useListEmailReviews(view, REVIEW_QUERY).data),
        summary: labelOf(useEmailReviewSummary(view, SUMMARY_QUERY).data),
      }),
      { wrapper: session.createWrapper(client) },
    );
    await settle();
    const late = await holdLateGets(client, { reviews, summary }, labelOf);
    expect(requests.length).toBe(4);

    act(() => {
      dropReviewedMail(
        client,
        ME_ID,
        501,
        session.getScopeGeneration(),
        apiError(404, 'NOT_FOUND'),
      );
      late.release();
      const FILTERED = { reviews: 'reviews#1 đã bỏ A', summary: 'trống' };
      expect(late.cache()).toEqual(FILTERED);
      expect(late.observers()).toEqual(FILTERED);
    });
    await settle();
    late.expectLateWritten();
    const FRESH = { reviews: 'reviews#3', summary: 'summary#3' };
    expect(late.cache()).toEqual(FRESH);
    expect(late.observers()).toEqual(FRESH);
    expect(screen.result.current).toEqual(FRESH);
    expectRequestSet(requests.slice(4), [GET.reviews, GET.summary], 'Mỗi khóa GET lại một lần');
  });
});

describe('GET nền nhận 404, màn chưa kịp tắt truy vấn thì EM-03 mất quyền', () => {
  beforeEach(() => {
    clearMailMarks();
    clearScopedWriteState();
  });

  it.each([
    {
      kind: 'source',
      queryKey: mailboxKeys.source(ME_ID, 501),
      useWatched: (enabled: boolean) => useEmailSource(501, enabled),
    },
    {
      kind: 'equipment',
      queryKey: equipmentKeys.listEquipment(ME_ID, EQUIPMENT_QUERY),
      useWatched: (enabled: boolean) => useListEquipment(EQUIPMENT_QUERY, enabled),
    },
  ] as const)(
    '$kind: observer trống ngay, sau khi GET muộn ghi, và sau khi đăng ký lại',
    async ({ kind, queryKey, useWatched }) => {
      const copies = Object.fromEntries(
        ['#1', '#2', '#4'].map((round) => [`${kind}${round}`, copyOf(`${kind}${round}`)]),
      );
      const labelOf = createLabeler(copies);
      let round = 0;
      vi.spyOn(http, 'request').mockImplementation(() => {
        round += 1;
        return round === 3
          ? Promise.reject(apiError(404, 'NOT_FOUND'))
          : Promise.resolve(copies[`${kind}#${round}`]);
      });
      const client = createTestQueryClient();
      const open = () =>
        renderHook(
          () => {
            const denied = useDeniedQuery(queryKey);
            return useWatched(denied.deniedError === null).data;
          },
          { wrapper: sessionOf().createWrapper(client) },
        );
      const hook = open();
      await settle();
      expect(labelOf(hook.result.current)).toBe(`${kind}#1`);
      const old = client.getQueryCache().find({ queryKey, exact: true })!;
      expect(old.observers.length).toBe(1);
      const observer = old.observers[0]!;
      const { options } = observer;
      const held = holdWrite(old);
      const refetch = () => {
        old.fetch(undefined, { cancelRefetch: true }).catch(() => undefined);
      };
      act(refetch);
      await settle();
      expect(held.isHeld()).toBe(true);

      const read = () => [
        labelOf(client.getQueryData(queryKey)),
        labelOf(observer.getCurrentResult().data),
      ];
      const seen: Record<string, unknown> = {};
      // Chen vào ngay nhịp khóa vừa bị chặn, React chưa dựng lại lần nào.
      const isTold = () => readDenial(client, old.queryHash)?.status === 404;
      await act(async () => {
        refetch();
        for (let tick = 0; tick < 50 && !isTold(); tick += 1) {
          await Promise.resolve();
        }
        seen['tùy chọn cũ còn nguyên'] = observer.options === options && options.enabled === true;
        // Effect của lần dựng trước áp lại tùy chọn cũ, cả trước lẫn sau lượt thu hồi.
        observer.setOptions(options);
        denyReviews(client, ME_ID, apiError(403, 'FORBIDDEN'));
        observer.setOptions(options);
        seen['lúc thu hồi'] = read();
        held.write();
        seen['GET muộn đã ghi'] = [labelOf(old.state.data), ...read()];
      });
      expect(seen).toEqual({
        'tùy chọn cũ còn nguyên': true,
        'lúc thu hồi': ['trống', 'trống'],
        'GET muộn đã ghi': [`${kind}#2`, 'trống', 'trống'],
      });
      await settle();
      expect([...read(), labelOf(hook.result.current)]).toEqual(['trống', 'trống', 'trống']);
      expect(round).toBe(3);

      hook.unmount();
      const shown: string[] = [];
      const see = () => shown.push(labelOf(observer.getCurrentResult().data));
      observer.setOptions(options);
      see();
      observer.subscribe(see);
      see();
      observer.updateResult();
      see();
      await settle();
      // Lần dựng cuối của màn đã tắt truy vấn, nên đăng ký lại bằng tùy chọn cũ không tự gửi GET.
      expect([...new Set(shown)]).toEqual(['trống']);
      expect(read()).toEqual(['trống', 'trống']);
      expect(round).toBe(3);

      // Màn mở lại thì đọc bản mới, mọi nơi đang đăng ký cùng thấy.
      const reopened = open();
      await settle();
      expect(labelOf(reopened.result.current)).toBe(`${kind}#4`);
      expect([...new Set(shown)]).toEqual(['trống', `${kind}#4`]);
      expect(read()).toEqual([`${kind}#4`, `${kind}#4`]);
      expect(round).toBe(4);
    },
  );
});

describe('GET vừa bị từ chối, một lượt thu hồi khác chạy trong cùng nhịp, trước khi màn tắt truy vấn', () => {
  beforeEach(() => {
    clearMailMarks();
    clearScopedWriteState();
  });

  /** Một màn đọc qua `useDeniedQuery`. GET thứ `n` trả lời bằng `replies[n - 1]`. */
  function openScreen(queryKey: readonly unknown[], useWatched: (enabled: boolean) => unknown) {
    const replies: ReturnType<typeof createDeferred<unknown>>[] = [];
    vi.spyOn(http, 'request').mockImplementation(() => {
      const next = createDeferred<unknown>();
      replies.push(next);
      return next.promise;
    });
    const client = createTestQueryClient();
    const hook = renderHook(
      () => {
        const denied = useDeniedQuery(queryKey);
        const data = useWatched(denied.deniedError === null);
        return { status: denied.deniedError?.status, retry: denied.retry, data };
      },
      { wrapper: sessionOf().createWrapper(client) },
    );
    const find = () => client.getQueryCache().find({ queryKey, exact: true })!;
    return { client, hook, replies, find };
  }

  const LIST_KEY = mailboxKeys.list(ME_ID, LIST_QUERY);
  const SEARCH_KEY = equipmentKeys.listEquipment(ME_ID, EQUIPMENT_QUERY);
  const useList = (enabled: boolean) => useListEmailMessages(LIST_QUERY, enabled).data;
  const useSearch = (enabled: boolean) => useListEquipment(EQUIPMENT_QUERY, enabled).data;

  it.each([
    {
      label: 'danh sách EM-01, rồi PUT của EM-03 trả 403',
      queryKey: LIST_KEY,
      useWatched: useList,
      revoke: (client: QueryClient) => denyReviews(client, ME_ID, apiError(403, 'FORBIDDEN')),
    },
    {
      label: 'tìm máy, rồi mọi kết quả tìm máy bị bỏ',
      queryKey: SEARCH_KEY,
      useWatched: useSearch,
      revoke: (client: QueryClient) => dropEquipmentSearches(client, ME_ID),
    },
  ])('$label: 0 GET cho tới khi thử lại', async ({ queryKey, useWatched, revoke }) => {
    const { client, hook, replies, find } = openScreen(queryKey, useWatched);
    replies[0]!.resolve(copyOf('bản đầu'));
    await settle();
    const old = find();
    const observer = old.observers[0]!;
    const { options } = observer;
    act(() => void client.refetchQueries({ queryKey }));
    expect(replies.length).toBe(2);
    const isTold = () => readDenial(client, old.queryHash)?.status === 403;
    await act(async () => {
      replies[1]!.reject(apiError(403, 'FORBIDDEN'));
      for (let tick = 0; tick < 50 && !isTold(); tick += 1) {
        await Promise.resolve();
      }
      // Áp lại tùy chọn cũ làm khóa có lại, nên lượt thu hồi và làm mới kế tiếp đều thấy khóa này.
      expect(options.enabled).toBe(true);
      observer.setOptions(options);
      expect(find() !== undefined && find() !== old).toBe(true);
      revoke(client);
    });
    await settle();
    expect(hook.result.current).toMatchObject({ status: 403, data: undefined });
    expect(replies.length).toBe(2);

    act(() => hook.result.current.retry());
    await settle();
    expect(replies.length).toBe(3);
    replies[2]!.resolve(copyOf('bản mới'));
    await settle();
    expect(hook.result.current).toMatchObject({ status: undefined, data: copyOf('bản mới') });
    expect(replies.length).toBe(3);
  });

  it('GET cũ vừa bị trả 404, chưa ai nhận, thì mọi thư bị bỏ và làm mới: không khóa màn, không hủy GET mới', async () => {
    const { client, hook, replies, find } = openScreen(LIST_KEY, useList);
    const old = find();
    await act(async () => {
      replies[0]!.reject(apiError(404, 'NOT_FOUND'));
      // Đối chứng: đã xong ở mạng, chưa báo lỗi.
      expect([old.state.status, old.state.fetchStatus]).toEqual(['pending', 'fetching']);
      purgeMails(client, ME_ID);
      refreshMails(client);
      await Promise.resolve();
    });
    await settle();
    expect(find() !== undefined && find() !== old).toBe(true);
    expect(replies.length).toBe(2);
    expect(hook.result.current).toMatchObject({ status: undefined, data: undefined });
    replies[1]!.resolve(copyOf('bản mới'));
    await settle();
    expect(hook.result.current).toMatchObject({ status: undefined, data: copyOf('bản mới') });
    expect(replies.length).toBe(2);
  });

  it('mọi thư bị bỏ và làm mới rồi GET cũ mới nhận 404: không khóa màn, không hủy GET mới', async () => {
    const { client, hook, replies } = openScreen(LIST_KEY, useList);
    act(() => {
      purgeMails(client, ME_ID);
      refreshMails(client);
    });
    expect(replies.length).toBe(2);
    replies[0]!.reject(apiError(404, 'NOT_FOUND'));
    await settle();
    expect(hook.result.current).toMatchObject({ status: undefined, data: undefined });
    replies[1]!.resolve(copyOf('bản mới'));
    await settle();
    expect(hook.result.current).toMatchObject({ status: undefined, data: copyOf('bản mới') });
    expect(replies.length).toBe(2);
  });
});

describe('subscribeReviewsEvicted', () => {
  it('báo đúng người, một lần mỗi lượt, trước khi dọn cache; thôi nghe thì thôi báo', () => {
    const client = createTestQueryClient();
    const key = emailReviewKeys.list(ME_ID, 1);
    client.setQueryData(key, copyOf('bản cũ'));
    const isCached = () => client.getQueryData(key) !== undefined;
    const heard: unknown[] = [];
    const stop = subscribeReviewsEvicted((userId) => heard.push([userId, isCached()]));
    evictReviews(client, ME_ID);
    expect([heard, isCached()]).toEqual([[[ME_ID, true]], false]);
    evictReviews(client, null);
    stop();
    evictReviews(client, ME_ID);
    expect(heard).toEqual([
      [ME_ID, true],
      [null, false],
    ]);
  });
});

describe('E-13: mỗi khóa thư và tìm máy, GET cũ xong ở mạng rồi bị thu hồi, GET mới lỗi 500', () => {
  beforeEach(() => {
    clearMailMarks();
    clearScopedWriteState();
  });

  /** Mọi nơi xem dữ liệu của một người, in tên bản đang hiện ra màn. */
  async function openAll(write?: () => unknown) {
    const requests = serveMail({ write });
    const client = createTestQueryClient();
    const session = sessionOf();
    const epoch = currentQueueEpoch();
    const view = nextReviewView();
    const untouched = seedUntouched(client, epoch, view);
    const mailB = {
      detail: mailboxKeys.detail(ME_ID, 502),
      source: mailboxKeys.source(ME_ID, 502),
    };
    client.setQueryData(mailB.detail, copyOf('detail thư B'));
    client.setQueryData(mailB.source, copyOf('source thư B'));
    const labelOf = labelerOf(currentMarkSeq());
    const handles: { actions?: ReturnType<typeof useEmailActions> } = {};
    function Everything() {
      const scope = session.getScopeGeneration();
      const { hidden, openSeq } = useMailMarks(ME_ID, scope, 501);
      const detail = useEmailMessage(
        501,
        hidden === null,
        () => !isMailHiddenSince(ME_ID, scope, 501, openSeq),
      );
      const shown: Record<Kind, unknown> = {
        list: useListEmailMessages(LIST_QUERY).data,
        queue: useListEmailQueue(QUEUE_QUERY, epoch).data,
        queueAlert: useEmailQueueAlert(ALERT_VIEW, epoch).data,
        detail: detail.data,
        // Như trang chi tiết: mất chi tiết thì khung thư gốc cũng gỡ.
        source: useEmailSource(501, detail.data !== undefined).data,
        equipment: useListEquipment(EQUIPMENT_QUERY).data,
        reviews: useListEmailReviews(view, REVIEW_QUERY).data,
        summary: useEmailReviewSummary(view, SUMMARY_QUERY).data,
      };
      handles.actions = useEmailActions(501);
      return (
        <pre>
          {JSON.stringify(
            Object.fromEntries(Object.entries(shown).map(([kind, data]) => [kind, labelOf(data)])),
          )}
        </pre>
      );
    }
    const Wrapper = session.createWrapper(client);
    const { container } = render(
      <Wrapper>
        <Everything />
      </Wrapper>,
    );
    await settle();
    await settle();
    const late = await holdLateGets(client, keysOf(ME_ID, epoch, view), labelOf);
    expectRequestSet(
      requests,
      [...Object.values(GET), ...Object.values(GET)],
      'Đối chứng: mỗi khóa đã GET hai lần',
    );
    const sentBefore = requests.length;
    return {
      ...late,
      client,
      session,
      handles,
      since: () => requests.slice(sentBefore),
      untouched: () => readCache(client, untouched, labelOf),
      mailB: () => readCache(client, mailB, labelOf),
      screen: () => JSON.parse(container.textContent ?? '') as Record<Kind, string>,
    };
  }

  type Page = Awaited<ReturnType<typeof openAll>>;
  interface Trigger {
    label: string;
    /** Máy chủ trả lời lệnh ghi. Có thì lượt thu hồi chạy sau câu trả lời, không phải ngay lúc gọi. */
    reply?: () => unknown;
    revoke: (page: Page) => unknown;
    /**
     * Từng khóa: [cache ngay sau thu hồi, observer ngay sau thu hồi, cả cache lẫn observer lẫn màn khi
     * các GET mới đã lỗi]. Khóa bị gỡ có lại, nhưng trống, khi màn dựng lại.
     */
    table: Record<Kind, [cache: string, observer: string, settled: string]>;
    /** Thư khác đang nằm trong cache, không ai xem. */
    mailB: { detail: string; source: string };
    sent: ExpectedRequest[];
  }
  const KEPT_EMPTY: [string, string, string] = ['trống', 'trống', 'trống'];
  const DISCARDED: [string, string, string] = ['mất khóa', 'trống', 'trống'];
  const BOTH_GONE = { detail: 'mất khóa', source: 'mất khóa' };
  const TRIGGERS: Trigger[] = [
    {
      label: 'purgeMails',
      revoke: ({ client }) => purgeMails(client, ME_ID),
      table: {
        list: KEPT_EMPTY,
        queue: KEPT_EMPTY,
        queueAlert: KEPT_EMPTY,
        detail: KEPT_EMPTY,
        source: DISCARDED,
        // Không phải mất quyền chung nên không thuộc diện dọn, GET muộn ghi vào như thường.
        equipment: ['equipment#2', 'equipment#2', 'equipment#2'],
        reviews: ['reviews#2', 'reviews#2', 'reviews#2'],
        summary: ['summary#2', 'summary#2', 'summary#2'],
      },
      mailB: BOTH_GONE,
      sent: [],
    },
    {
      label: 'forbidMails (EM-02 nhận 403)',
      revoke: ({ client }) => forbidMails(client, ME_ID),
      table: {
        list: KEPT_EMPTY,
        queue: DISCARDED,
        queueAlert: DISCARDED,
        detail: KEPT_EMPTY,
        source: DISCARDED,
        equipment: KEPT_EMPTY,
        reviews: KEPT_EMPTY,
        summary: KEPT_EMPTY,
      },
      mailB: BOTH_GONE,
      sent: [GET.list, GET.detail, GET.equipment, GET.reviews, GET.summary],
    },
    {
      label: 'denyReviews (EM-03 nhận 403)',
      revoke: ({ client }) => denyReviews(client, ME_ID, apiError(403, 'FORBIDDEN')),
      table: {
        list: KEPT_EMPTY,
        queue: KEPT_EMPTY,
        queueAlert: KEPT_EMPTY,
        detail: KEPT_EMPTY,
        source: DISCARDED,
        equipment: KEPT_EMPTY,
        reviews: DISCARDED,
        summary: DISCARDED,
      },
      mailB: BOTH_GONE,
      sent: [GET.list, GET.queue, GET.queueAlert, GET.detail, GET.equipment],
    },
    {
      label: 'dropReviewedMail (PUT kiểm tay chính thư đang mở trả 404)',
      revoke: ({ client, session }) =>
        dropReviewedMail(
          client,
          ME_ID,
          501,
          session.getScopeGeneration(),
          apiError(404, 'NOT_FOUND'),
        ),
      table: {
        list: KEPT_EMPTY,
        queue: KEPT_EMPTY,
        queueAlert: KEPT_EMPTY,
        detail: DISCARDED,
        source: DISCARDED,
        equipment: KEPT_EMPTY,
        reviews: ['reviews#1 đã bỏ A', 'reviews#1 đã bỏ A', 'reviews#1 đã bỏ A'],
        summary: KEPT_EMPTY,
      },
      // Thư gốc của thẻ khác trên EM-03 phải còn.
      mailB: { detail: 'mất khóa', source: 'source thư B' },
      sent: [GET.list, GET.queue, GET.queueAlert, GET.equipment, GET.reviews, GET.summary],
    },
    {
      label: 'hide (lệnh trên chính thư đang mở trả 404)',
      reply: () => Promise.reject(apiError(404, 'NOT_FOUND')),
      revoke: ({ handles, session }) =>
        handles.actions!.reprocess({ expectedScope: session.getScopeGeneration() }),
      table: {
        list: KEPT_EMPTY,
        queue: KEPT_EMPTY,
        queueAlert: KEPT_EMPTY,
        detail: DISCARDED,
        source: DISCARDED,
        equipment: KEPT_EMPTY,
        reviews: ['reviews#1 đã bỏ A', 'reviews#1 đã bỏ A', 'reviews#1 đã bỏ A'],
        summary: KEPT_EMPTY,
      },
      mailB: BOTH_GONE,
      sent: [
        REPROCESS,
        GET.list,
        GET.queue,
        GET.queueAlert,
        GET.equipment,
        GET.reviews,
        GET.summary,
      ],
    },
    {
      label:
        'hide (lệnh trả 403: mất quyền chung nên danh sách EM-03 cũng trống, không giữ bản lọc)',
      reply: () => Promise.reject(apiError(403, 'FORBIDDEN')),
      revoke: ({ handles, session }) =>
        handles.actions!.reprocess({ expectedScope: session.getScopeGeneration() }),
      table: {
        list: KEPT_EMPTY,
        queue: KEPT_EMPTY,
        queueAlert: KEPT_EMPTY,
        detail: DISCARDED,
        source: DISCARDED,
        equipment: KEPT_EMPTY,
        reviews: KEPT_EMPTY,
        summary: KEPT_EMPTY,
      },
      mailB: BOTH_GONE,
      sent: [
        REPROCESS,
        GET.list,
        GET.queue,
        GET.queueAlert,
        GET.equipment,
        GET.reviews,
        GET.summary,
      ],
    },
  ];
  const column = (table: Trigger['table'], index: 0 | 1 | 2) =>
    Object.fromEntries(Object.entries(table).map(([kind, row]) => [kind, row[index]]));

  it.each(TRIGGERS)('$label', async ({ reply, revoke, table, mailB, sent }) => {
    const page = await openAll(reply);
    // Các GET cũ ghi ngay sau lượt thu hồi. Phải đúng bảng từ trước khi màn dựng lại: lần dựng lại gắn
    // observer sang Query mới nên sẽ che mất chỗ còn bám Query cũ.
    let atRevoke: unknown;
    const releaseAndRead = () => {
      page.release();
      atRevoke = { cache: page.cache(), observers: page.observers() };
    };
    await act(async () => {
      if (reply !== undefined) {
        beforeFirstRefresh(page.client, releaseAndRead);
        await revoke(page);
      } else {
        void revoke(page);
        releaseAndRead();
      }
    });
    expect(atRevoke).toEqual({ cache: column(table, 0), observers: column(table, 1) });
    // Màn dựng lại ở nhịp báo kế tiếp của thư viện.
    await settle();
    page.expectLateWritten();
    const settled = column(table, 2);
    expect({ cache: page.cache(), observers: page.observers(), screen: page.screen() }).toEqual({
      cache: settled,
      observers: settled,
      screen: settled,
    });
    expect(page.mailB()).toEqual(mailB);
    expect(page.untouched()).toEqual(UNTOUCHED);
    expectRequestSet(page.since(), sent, 'Phải gửi đúng các yêu cầu này');
  });
});
