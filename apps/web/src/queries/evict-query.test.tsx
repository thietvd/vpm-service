import { QueryObserver, type Query, type QueryClient } from '@tanstack/react-query';
import { act, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { createDeferred } from '../../test/helpers/deferred';
import { apiError, ME_ID, settle } from '../../test/helpers/mailbox';
import { createTestQueryClient } from '../../test/helpers/query';
import { expectSafeEqual } from '../../test/helpers/safe-expect';
import { createFakeSession, makeMe } from '../../test/helpers/session';
import { http } from '../api/http';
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
import { clearMailMarks, useMailMarks } from './mail-marks';
import {
  currentQueueEpoch,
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
import { clearScopedWriteState } from './scoped-write';

/**
 * Giữ GET ở đúng khe: mạng đã trả xong nên hủy không còn tác dụng, `Query` chưa kịp ghi. `write` là lúc
 * `Query` đó ghi. Không đếm nhịp, nên ca không phụ thuộc số bước bất đồng bộ của thư viện.
 */
function holdWrite(query: Query): { isHeld: () => boolean; write: () => void } {
  let write: (() => void) | undefined;
  const spy = vi.spyOn(query, 'setData').mockImplementation((data, options) => {
    // Chỉ giữ lần ghi của GET này.
    spy.mockRestore();
    write = () => void query.setData(data, options);
    return data;
  });
  return {
    isHeld: () => write !== undefined,
    write: () => {
      expectSafe(write !== undefined, 'GET cũ phải đã xong ở mạng và đang chờ ghi');
      write!();
    },
  };
}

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
const CONTRACT: Record<
  ActionName,
  { isKeyKept: boolean; autoGets: number; version: number | null }
> = {
  'replaceObservedQuery, không bản lọc': { isKeyKept: true, autoGets: 1, version: null },
  'replaceObservedQuery, có bản lọc': { isKeyKept: true, autoGets: 1, version: 10 },
  evictQuery: { isKeyKept: true, autoGets: 1, version: null },
  emptyQuery: { isKeyKept: true, autoGets: 0, version: null },
  discardQuery: { isKeyKept: false, autoGets: 0, version: null },
};

const WATCHERS: { label: string; enabled: boolean[] }[] = [
  { label: 'một observer bật', enabled: [true] },
  { label: 'một observer tắt', enabled: [false] },
  { label: 'hai observer bật', enabled: [true, true] },
  { label: 'một bật một tắt', enabled: [true, false] },
];

/** GET số 1 đang chạy trên khóa đang có các observer này. */
function open(enabled: boolean[], isSeeded: boolean) {
  const client = createTestQueryClient();
  const gets: ReturnType<typeof createDeferred<Row>>[] = [];
  const queryFn = () => {
    const next = createDeferred<Row>();
    gets.push(next);
    return next.promise;
  };
  if (isSeeded) {
    client.setQueryData(KEY, { version: 1 });
  }
  const observers = enabled.map(
    (isEnabled) => new QueryObserver<Row>(client, { queryKey: KEY, queryFn, enabled: isEnabled }),
  );
  const seen = new Set<number>();
  for (const observer of observers) {
    observer.subscribe(({ data }) => {
      if (data !== undefined) seen.add(data.version);
    });
  }
  if (!enabled.includes(true)) {
    client.fetchQuery({ queryKey: KEY, queryFn }).catch(() => undefined);
  }
  const old = client.getQueryCache().find({ queryKey: KEY, exact: true })!;
  return {
    client,
    gets,
    old,
    observers,
    /** Mọi phiên bản mà một observer từng báo ra. */
    seen,
    read: () => {
      const cached = client.getQueryCache().find({ queryKey: KEY, exact: true });
      return {
        hasKey: cached !== undefined,
        isOldQueryCached: cached === old,
        cachedVersion: (cached?.state.data as Row | undefined)?.version ?? null,
        shownVersions: observers.map(
          (observer) => observer.getCurrentResult().data?.version ?? null,
        ),
        isWatchingOld: observers.map((observer) => observer.getCurrentQuery() === old),
        enabled: observers.map((observer) => observer.options.enabled),
        gets: gets.length,
      };
    },
  };
}

describe('E-01: GET bắt đầu trước lượt thu hồi không ghi vào nơi đang có người xem', () => {
  const cases = (Object.keys(ACTIONS) as ActionName[]).flatMap((action) =>
    [...WATCHERS, { label: 'không observer', enabled: [] as boolean[] }]
      // Có bản lọc thì nơi gọi chỉ dùng khi có người xem.
      .filter(({ enabled }) => enabled.length > 0 || CONTRACT[action].version === null)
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
      const { client, gets, old, seen, read } = open(enabled, isSeeded);
      const { isKeyKept, autoGets, version } = CONTRACT[action];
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
      const expected = {
        hasKey: isKeyKept && enabled.length > 0,
        isOldQueryCached: false,
        cachedVersion: version,
        shownVersions: enabled.map(() => version),
        isWatchingOld: enabled.map(() => false),
        enabled,
        gets: 1 + (enabled.includes(true) ? autoGets : 0),
      };
      expect(read()).toEqual(expected);

      if (isSettled) {
        held!.write();
      } else {
        gets[0]!.resolve({ version: 2 });
      }
      await settle();
      // Đối chứng: GET đã xong ở mạng vẫn ghi được, nhưng chỉ vào Query đã gỡ.
      expect((old.state.data as Row | undefined)?.version ?? null).toBe(
        isSettled ? 2 : isSeeded ? 1 : null,
      );
      expect(read()).toEqual(expected);

      for (const get of gets.slice(1)) get.reject(apiError(500, 'INTERNAL_ERROR'));
      await settle();
      expect(read()).toEqual(expected);
      expect([...seen]).toEqual(version === null ? [] : [version]);
    },
  );
});

describe('E-02: emptyQuery, discardQuery không tự GET, trả lại đúng tùy chọn của observer', () => {
  const start = async (action: 'emptyQuery' | 'discardQuery', enabled: boolean[]) => {
    const page = open(enabled, true);
    page.gets[0]!.resolve({ version: 2 });
    await settle();
    expect(page.read().shownVersions).toEqual(enabled.map(() => 2));
    const optionsBefore = page.observers.map((observer) => observer.options);
    ACTIONS[action](page.client, page.old);
    expect(page.observers.map((o, index) => o.options === optionsBefore[index])).toEqual(
      enabled.map(() => true),
    );
    // Màn dựng lại với tùy chọn cũ trước khi nơi gọi làm mới.
    if (action === 'emptyQuery') {
      for (const observer of page.observers) observer.setOptions(observer.options);
    }
    await settle();
    expect(page.gets.length).toBe(1);
    return page;
  };

  it.each(WATCHERS)('emptyQuery, $label: lần làm mới GET đúng một lần', async ({ enabled }) => {
    const { client, gets, read } = await start('emptyQuery', enabled);
    const newGets = enabled.includes(true) ? 1 : 0;
    void client.invalidateQueries({ queryKey: KEY });
    await settle();
    expect(gets.length).toBe(1 + newGets);
    gets[1]?.resolve({ version: 3 });
    await settle();
    const version = newGets === 1 ? 3 : null;
    expect(read()).toEqual({
      hasKey: true,
      isOldQueryCached: false,
      cachedVersion: version,
      shownVersions: enabled.map(() => version),
      isWatchingOld: enabled.map(() => false),
      enabled,
      gets: 1 + newGets,
    });
  });

  it.each(WATCHERS)('discardQuery, $label: lần làm mới không GET', async ({ enabled }) => {
    const { client, read } = await start('discardQuery', enabled);
    void client.invalidateQueries({ queryKey: KEY });
    await settle();
    expect(read()).toEqual({
      hasKey: false,
      isOldQueryCached: false,
      cachedVersion: null,
      shownVersions: enabled.map(() => null),
      isWatchingOld: enabled.map(() => false),
      enabled,
      gets: 1,
    });
  });
});

const ALERT_VIEW = 42;
const LIST_QUERY = { page: 1, page_size: 50 };
const QUEUE_QUERY = { handled: false, page: 1, page_size: 50 };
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

  it('purgeMails rồi refreshMails: GET ngay một lần, sau đó vẫn đọc lại mỗi phút', async () => {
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
    expect(await getsAfter(59_000)).toBe(2);
    expect(await getsAfter(1_000)).toBe(3);
    expect(await getsAfter(60_000)).toBe(4);
    expect(request.mock.calls.map(([method, path]) => `${method} ${path}`)).toEqual([
      'GET /emails/queue/alert',
      'GET /emails/queue/alert',
      'GET /emails/queue/alert',
      'GET /emails/queue/alert',
    ]);
  });
});

const OLD_COPY = 'CANARY_BAN_DAU';
const LATE_COPY = 'CANARY_GET_CU';

/** Mỗi địa chỉ: GET 1 trả bản đầu, GET 2 trả bản của lượt cũ, từ GET 3 lỗi 500. */
function serveMail(write: () => unknown = () => undefined) {
  const gets: string[] = [];
  vi.spyOn(http, 'request').mockImplementation((method: string, path: string) => {
    if (method !== 'GET') {
      return Promise.resolve().then(write);
    }
    gets.push(path);
    const round = gets.filter((item) => item === path).length;
    return round > 2
      ? Promise.reject(apiError(500, 'INTERNAL_ERROR'))
      : Promise.resolve({
          total: 1,
          items: [{ email: { id: 501 } }],
          copy: round === 1 ? OLD_COPY : LATE_COPY,
        });
  });
  return { gets, since: (mark: number) => gets.slice(mark).sort() };
}

/** Đọc lại mọi khóa, giữ từng GET ở khe giữa mạng và lúc ghi. */
async function refetchAndHold(client: QueryClient, keys: (readonly unknown[])[]) {
  const queries = keys.map((queryKey) => {
    const query = client.getQueryCache().find({ queryKey, exact: true });
    expectSafe(query !== undefined, 'Khóa đang xem phải có trong cache');
    return query!;
  });
  const watched = queries.map((query) => {
    expectSafe(query.observers.length === 1, 'Mỗi khóa phải có đúng một observer');
    return query.observers[0]!;
  });
  const held = queries.map(holdWrite);
  await act(async () => {
    for (const query of queries) {
      query.fetch(undefined, { cancelRefetch: true }).catch(() => undefined);
    }
    await Promise.resolve();
  });
  await settle();
  expect(held.map(({ isHeld }) => isHeld())).toEqual(keys.map(() => true));
  return {
    queries,
    watched,
    writeAll: () => {
      for (const { write } of held) write();
    },
  };
}

const hasCopy = (data: unknown): boolean => {
  const text = JSON.stringify(data) ?? '';
  return text.includes(OLD_COPY) || text.includes(LATE_COPY);
};

describe('E-11: danh sách EM-03 đã xong ở mạng, rời màn, rồi thư A mất', () => {
  beforeEach(() => {
    clearMailMarks();
    clearScopedWriteState();
  });

  it.each([
    { label: 'PUT kiểm tay 404', via: 'review', reply: 404 },
    { label: 'PUT kiểm tay 404, danh sách khác người dùng còn nguyên', via: 'drop', reply: 404 },
    { label: 'lệnh ở EM-02 trả 404', via: 'actions', reply: 404 },
    { label: 'lệnh ở EM-02 trả 403', via: 'actions', reply: 403 },
    { label: 'lệnh ở EM-02 xong nhưng thư rời phạm vi', via: 'actions', reply: 200 },
  ] as const)('$label: mất khóa, GET cũ không ghi lại A, 0 GET mới', async ({ via, reply }) => {
    const { gets } = serveMail(() =>
      reply === 200
        ? { email: null }
        : Promise.reject(apiError(reply, reply === 403 ? 'FORBIDDEN' : 'NOT_FOUND')),
    );
    const client = createTestQueryClient();
    const session = sessionOf();
    const wrapper = session.createWrapper(client);
    const view = nextReviewView();
    const listKey = emailReviewKeys.list(ME_ID, view, REVIEW_QUERY);
    const summaryKey = emailReviewKeys.summary(ME_ID, view, SUMMARY_QUERY);
    const otherKeys = [
      emailReviewKeys.list(ME_ID + 1, view, REVIEW_QUERY),
      emailReviewKeys.summary(ME_ID + 1, view, SUMMARY_QUERY),
    ];
    for (const key of otherKeys) client.setQueryData(key, { total: 1, items: [] });
    const writes = renderHook(
      () => ({ review: useEmailReviewWrite(501, view), actions: useEmailActions(501) }),
      { wrapper },
    );
    const screen = renderHook(
      () => [useListEmailReviews(view, REVIEW_QUERY), useEmailReviewSummary(view, SUMMARY_QUERY)],
      { wrapper },
    );
    await settle();
    const { queries, writeAll } = await refetchAndHold(client, [listKey, summaryKey]);
    expect(gets.length).toBe(4);

    screen.unmount();
    const scope = session.getScopeGeneration();
    const cached = () =>
      [listKey, summaryKey].map(
        (queryKey) => client.getQueryCache().find({ queryKey, exact: true }) !== undefined,
      );
    // Đối chứng: chỉ rời màn thì hai khóa vẫn còn, nên lệnh ghi phải tự dọn.
    expect(cached()).toEqual([true, true]);
    await act(async () => {
      if (via === 'review') {
        await writes.result.current.review.save({
          input: { base_version: 0, reading_hash: 'x', correct: {} as never, note: null },
          expectedScope: scope,
        });
      } else if (via === 'actions') {
        await writes.result.current.actions.reprocess({ expectedScope: scope });
      } else {
        dropReviewedMail(client, ME_ID, 501, scope, apiError(404, 'NOT_FOUND'));
      }
    });
    expect(cached()).toEqual([false, false]);
    writeAll();
    expectSafe(
      queries.every((query) => hasCopy(query.state.data)),
      'Đối chứng: GET cũ vẫn ghi, nhưng chỉ vào Query đã gỡ',
    );
    expect(cached()).toEqual([false, false]);
    await settle();
    expect(cached()).toEqual([false, false]);
    expect(otherKeys.map((key) => client.getQueryData(key) !== undefined)).toEqual([true, true]);
    expect(gets.length).toBe(4);
  });

  it('EM-03 còn mở: danh sách chỉ còn bản đã lọc A, tổng hợp trống, mỗi khóa GET lại đúng một lần', async () => {
    const { gets, since } = serveMail();
    const client = createTestQueryClient();
    const session = sessionOf();
    const view = nextReviewView();
    const listKey = emailReviewKeys.list(ME_ID, view, REVIEW_QUERY);
    const summaryKey = emailReviewKeys.summary(ME_ID, view, SUMMARY_QUERY);
    const screen = renderHook(
      () => ({
        list: useListEmailReviews(view, REVIEW_QUERY).data,
        summary: useEmailReviewSummary(view, SUMMARY_QUERY).data,
      }),
      { wrapper: session.createWrapper(client) },
    );
    await settle();
    const { queries, watched, writeAll } = await refetchAndHold(client, [listKey, summaryKey]);
    expect(gets.length).toBe(4);

    /** Số thư và số dòng của danh sách, có bản của GET cũ không, có tổng hợp không. */
    const read = (list: unknown, summary: unknown) => {
      const page = list as { total: number; items: unknown[] } | undefined;
      return {
        total: page?.total,
        rows: page?.items.length,
        hasLateCopy: (JSON.stringify([list, summary]) ?? '').includes(LATE_COPY),
        hasSummary: summary !== undefined,
      };
    };
    const CLEAN = { total: 0, rows: 0, hasLateCopy: false, hasSummary: false };
    const expectClean = () => {
      expect(read(client.getQueryData(listKey), client.getQueryData(summaryKey))).toEqual(CLEAN);
      const [list, summary] = watched.map((observer): unknown => observer.getCurrentResult().data);
      expect(read(list, summary)).toEqual(CLEAN);
    };
    act(() => {
      dropReviewedMail(
        client,
        ME_ID,
        501,
        session.getScopeGeneration(),
        apiError(404, 'NOT_FOUND'),
      );
      writeAll();
      expectClean();
    });
    expectSafe(
      queries.every((query) => hasCopy(query.state.data)),
      'Đối chứng: GET cũ vẫn ghi, nhưng chỉ vào Query đã gỡ',
    );
    await settle();
    expectClean();
    expect(read(screen.result.current.list, screen.result.current.summary)).toEqual(CLEAN);
    expect(since(4)).toEqual(['/emails/reviews', '/emails/reviews/summary']);
  });
});

describe('E-13: mỗi khóa thư và tìm máy, GET cũ xong ở mạng rồi bị thu hồi, GET mới lỗi 500', () => {
  beforeEach(() => {
    clearMailMarks();
    clearScopedWriteState();
  });

  const MAIL_ID = 501;
  const EQUIPMENT_QUERY = { page: 1, page_size: 20 };
  const PATHS = {
    list: '/emails',
    queue: '/emails/queue',
    queueAlert: '/emails/queue/alert',
    detail: '/emails/501',
    source: '/emails/501/source',
    equipment: '/equipment',
    reviews: '/emails/reviews',
    summary: '/emails/reviews/summary',
  };

  /** Mọi nơi xem dữ liệu của một người, in thẳng dữ liệu ra màn. */
  async function openAll(hasReviews: boolean, write?: () => unknown) {
    const server = serveMail(write);
    const client = createTestQueryClient();
    const session = sessionOf();
    const epoch = currentQueueEpoch();
    const view = nextReviewView();
    const handles: { actions?: ReturnType<typeof useEmailActions> } = {};
    function Everything() {
      const { hidden } = useMailMarks(ME_ID, session.getScopeGeneration(), MAIL_ID);
      const detail = useEmailMessage(MAIL_ID, hidden === null);
      const shown = [
        useListEmailMessages(LIST_QUERY).data,
        useListEmailQueue(QUEUE_QUERY, epoch).data,
        useEmailQueueAlert(ALERT_VIEW, epoch).data,
        detail.data,
        // Như trang chi tiết: mất chi tiết thì khung thư gốc cũng gỡ.
        useEmailSource(MAIL_ID, detail.data !== undefined).data,
        useListEquipment(EQUIPMENT_QUERY).data,
        useListEmailReviews(view, REVIEW_QUERY, hasReviews).data,
        useEmailReviewSummary(view, SUMMARY_QUERY, hasReviews).data,
      ];
      handles.actions = useEmailActions(MAIL_ID);
      return <pre>{JSON.stringify(shown)}</pre>;
    }
    const Wrapper = session.createWrapper(client);
    const { container } = render(
      <Wrapper>
        <Everything />
      </Wrapper>,
    );
    await settle();
    await settle();
    const keys = [
      mailboxKeys.list(ME_ID, LIST_QUERY),
      mailboxKeys.queue(ME_ID, QUEUE_QUERY, epoch),
      mailboxKeys.queueAlert(ME_ID, ALERT_VIEW),
      mailboxKeys.detail(ME_ID, MAIL_ID),
      mailboxKeys.source(ME_ID, MAIL_ID),
      equipmentKeys.listEquipment(ME_ID, EQUIPMENT_QUERY),
      ...(hasReviews
        ? [
            emailReviewKeys.list(ME_ID, view, REVIEW_QUERY),
            emailReviewKeys.summary(ME_ID, view, SUMMARY_QUERY),
          ]
        : []),
    ];
    const held = await refetchAndHold(client, keys);
    expect(server.gets.length).toBe(keys.length * 2);
    return {
      ...held,
      client,
      session,
      handles,
      since: () => server.since(keys.length * 2),
      /** Khóa còn dữ liệu ở cache hoặc ở observer có từ trước lượt thu hồi. */
      dirty: () => ({
        cache: keys.filter((key) => hasCopy(client.getQueryData(key))).map((key) => key[1]),
        observers: held.watched
          .map((observer, index) =>
            hasCopy(observer.getCurrentResult().data) ? keys[index]![1] : null,
          )
          .filter((kind) => kind !== null),
      }),
      expectScreenClean: () => expect(hasCopy(container.textContent)).toBe(false),
    };
  }

  interface Trigger {
    label: string;
    hasReviews: boolean;
    reply?: () => unknown;
    /** Lượt thu hồi chạy sau khi máy chủ trả lời, không phải ngay lúc gọi. */
    isAsync?: boolean;
    revoke: (page: Awaited<ReturnType<typeof openAll>>) => unknown;
    /** Đúng các GET được phép gửi sau khi thu hồi. */
    expected: string[];
  }
  const TRIGGERS: Trigger[] = [
    {
      label: 'EM-03 nhận 403',
      hasReviews: true,
      revoke: ({ client }) => denyReviews(client, ME_ID, apiError(403, 'FORBIDDEN')),
      expected: [PATHS.list, PATHS.detail, PATHS.queue, PATHS.queueAlert, PATHS.equipment],
    },
    {
      label: 'EM-02 nhận 403',
      hasReviews: false,
      revoke: ({ client }) => forbidMails(client, ME_ID),
      expected: [PATHS.equipment],
    },
    {
      label: 'lệnh trên chính thư đang mở trả 404',
      hasReviews: false,
      reply: () => Promise.reject(apiError(404, 'NOT_FOUND')),
      isAsync: true,
      revoke: ({ handles, session }) =>
        handles.actions!.reprocess({ expectedScope: session.getScopeGeneration() }),
      expected: [PATHS.list, PATHS.queue, PATHS.queueAlert, PATHS.equipment],
    },
    {
      label: 'PUT kiểm tay chính thư đang mở trả 404',
      hasReviews: false,
      revoke: ({ client, session }) =>
        dropReviewedMail(
          client,
          ME_ID,
          MAIL_ID,
          session.getScopeGeneration(),
          apiError(404, 'NOT_FOUND'),
        ),
      expected: [PATHS.list, PATHS.queue, PATHS.queueAlert, PATHS.equipment],
    },
  ];

  it.each(TRIGGERS)('$label', async ({ hasReviews, reply, isAsync, revoke, expected }) => {
    const page = await openAll(hasReviews, reply);
    const CLEAN = { cache: [], observers: [] };
    let dirtyAtRevoke: unknown;
    // Các GET cũ ghi ngay sau lượt thu hồi. Phải sạch từ trước khi màn dựng lại: lần dựng lại gắn
    // observer sang Query mới nên sẽ che mất chỗ còn bám Query cũ.
    const writeAndRead = () => {
      page.writeAll();
      dirtyAtRevoke = page.dirty();
    };
    await act(async () => {
      if (isAsync === true) {
        // Lệnh dọn xong thì làm mới ngay trong cùng nhịp, nên lần làm mới đầu tiên là mốc sát nhất.
        const invalidate = page.client.invalidateQueries.bind(page.client);
        const spy = vi.spyOn(page.client, 'invalidateQueries').mockImplementation((...args) => {
          spy.mockRestore();
          writeAndRead();
          return invalidate(...args);
        });
        await revoke(page);
      } else {
        void revoke(page);
        writeAndRead();
      }
    });
    expect(dirtyAtRevoke).toEqual(CLEAN);
    expectSafe(
      page.queries.every((query) => hasCopy(query.state.data)),
      'Đối chứng: GET cũ vẫn ghi, nhưng chỉ vào Query đã gỡ',
    );
    // Màn dựng lại ở nhịp báo kế tiếp của thư viện.
    await settle();
    expect(page.dirty()).toEqual(CLEAN);
    page.expectScreenClean();
    expectSafeEqual(page.since(), [...expected].sort(), 'Phải GET đúng các khóa được làm mới');
  });
});
