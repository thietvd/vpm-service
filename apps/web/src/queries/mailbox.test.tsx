import { act, renderHook } from '@testing-library/react';
import { ApiRequestError } from '@vpm/api-client';
import type { EmailActionResultDto, Permission } from '@vpm/shared';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { createDeferred } from '../../test/helpers/deferred';
import { apiError, makeEmail, ME_ID, settle } from '../../test/helpers/mailbox';
import { createTestQueryClient } from '../../test/helpers/query';
import { waitForSafe } from '../../test/helpers/safe-dom';
import { expectSafeEqual } from '../../test/helpers/safe-expect';
import { createFakeSession, makeMe } from '../../test/helpers/session';
import { http } from '../api/http';
import { clearMailMarks, useMailMarks } from './mail-marks';
import {
  currentQueueEpoch,
  forbidMails,
  mailboxKeys,
  nextQueueView,
  purgeMails,
  refreshMails,
  startQueueEpoch,
  useEmailActions,
  useEmailHealth,
  useEmailMessage,
  useEmailQueueAlert,
  useEmailSource,
  useListEmailMessages,
  useListEmailQueue,
  type EmailActionsHandle,
} from './mailbox';
import { watchDenial } from './read-denials';
import * as scopedWrites from './scoped-write';
import { clearScopedWriteState } from './scoped-write';

describe('purgeMails, refreshMails', () => {
  afterEach(() => vi.restoreAllMocks());

  const SHOWN = { handled: false, page: 1, page_size: 50 } as const;
  const EPOCH = 1;
  const OWN_A = [mailboxKeys.detail(ME_ID, 301), mailboxKeys.source(ME_ID, 301)];
  const OWN_B = [mailboxKeys.detail(ME_ID, 302), mailboxKeys.source(ME_ID, 302)];
  /** Không thuộc diện bị bỏ: người dùng khác và số liệu của màn Giám sát thư. */
  const UNTOUCHED = [
    mailboxKeys.list(6, { page: 1 }),
    mailboxKeys.queue(6, { page: 1 }, EPOCH),
    mailboxKeys.detail(6, 301),
    mailboxKeys.source(6, 301),
    mailboxKeys.health(ME_ID),
  ];
  const sorted = (keys: (readonly unknown[])[]) => keys.map((key) => JSON.stringify(key)).sort();
  const wrapperOf = (
    queryClient: ReturnType<typeof createTestQueryClient>,
    permissions: Permission[] = ['email.handle'],
  ) => createFakeSession({ me: makeMe({ id: ME_ID, permissions }) }).createWrapper(queryClient);

  /** Màn đang theo dõi một danh sách và thư B (302) kèm thư gốc. Các khóa khác chỉ nằm trong cache. */
  function open() {
    const requestSpy = vi.spyOn(http, 'request').mockResolvedValue({});
    const queryClient = createTestQueryClient();
    queryClient.setQueryDefaults(['mailbox'], { staleTime: Infinity });
    for (const key of [
      ...UNTOUCHED,
      ...OWN_A,
      ...OWN_B,
      mailboxKeys.list(ME_ID, { page: 1, page_size: 50 }),
      mailboxKeys.queue(ME_ID, { handled: true, page: 1, page_size: 50 }, EPOCH),
      mailboxKeys.queue(ME_ID, SHOWN, EPOCH),
    ]) {
      queryClient.setQueryData(key, 'có sẵn');
    }
    const hook = renderHook(
      () => {
        const queue = useListEmailQueue(SHOWN, EPOCH).data;
        const detail = useEmailMessage(302).data;
        // Như trang chi tiết: mất chi tiết thì khung thư gốc cũng gỡ.
        const source = useEmailSource(302, detail !== undefined).data;
        const health = useEmailHealth(false).data;
        return [queue, detail, source, health];
      },
      { wrapper: wrapperOf(queryClient) },
    );
    const keys = () =>
      sorted(
        queryClient
          .getQueryCache()
          .getAll()
          .filter(({ state }) => state.data !== undefined)
          .map(({ queryKey }) => queryKey),
      );
    return { requestSpy, queryClient, hook, keys };
  }

  it('bỏ ngay mọi thư của đúng người dùng, chừa người khác và số liệu giám sát, không tự GET', async () => {
    const { requestSpy, queryClient, hook, keys } = open();
    act(() => {
      purgeMails(queryClient, ME_ID);
      // Chưa nhả nhịp nào mà cache đã sạch, nên không có lúc nào phiên đổi ở giữa được.
      expect(keys()).toEqual(sorted(UNTOUCHED));
      // Thư gốc mất hẳn khóa dù còn người theo dõi, nên lần làm mới không GET nó.
      expect(queryClient.getQueryCache().find({ queryKey: OWN_B[1]! }) === undefined).toBe(true);
    });
    await waitForSafe(() => hook.result.current[1] === undefined, 'Màn phải mất bản cũ');
    expect(hook.result.current.map((data) => data !== undefined)).toEqual([
      false,
      false,
      false,
      true,
    ]);
    expect(requestSpy.mock.calls.length).toBe(0);
  });

  it.each([
    [301, OWN_A],
    [302, OWN_B],
  ])('keepId %i thì chỉ chừa chi tiết và thư gốc của thư đó', (keepId, kept) => {
    const { requestSpy, queryClient, keys } = open();
    act(() => {
      purgeMails(queryClient, ME_ID, { keepId });
      expect(keys()).toEqual(sorted([...UNTOUCHED, ...kept]));
    });
    expect(requestSpy.mock.calls.length).toBe(0);
  });

  it('T03-24: purgeMails với keepId trùng số mã lượt vẫn dọn cả hai khóa queue và queueAlert', () => {
    const queryClient = createTestQueryClient();
    const keepId = 301;
    const detailKey = mailboxKeys.detail(ME_ID, keepId);
    const sourceKey = mailboxKeys.source(ME_ID, keepId);
    const queueKey = mailboxKeys.queue(ME_ID, SHOWN, keepId);
    const alertKey = mailboxKeys.queueAlert(ME_ID, keepId);
    const otherQueueKey = mailboxKeys.queue(6, SHOWN, keepId);
    const otherAlertKey = mailboxKeys.queueAlert(6, keepId);

    for (const key of [detailKey, sourceKey, queueKey, alertKey, otherQueueKey, otherAlertKey]) {
      queryClient.setQueryData(key, 'có sẵn');
    }

    purgeMails(queryClient, ME_ID, { keepId });

    expect(queryClient.getQueryData(queueKey)).toBeUndefined();
    expect(queryClient.getQueryData(alertKey)).toBeUndefined();
    expect(queryClient.getQueryCache().find({ queryKey: queueKey })).toBeUndefined();
    expect(queryClient.getQueryCache().find({ queryKey: alertKey })).toBeUndefined();
    expect(queryClient.getQueryData(detailKey)).toBe('có sẵn');
    expect(queryClient.getQueryData(sourceKey)).toBe('có sẵn');
    expect(queryClient.getQueryData(otherQueueKey)).toBe('có sẵn');
    expect(queryClient.getQueryData(otherAlertKey)).toBe('có sẵn');
  });

  it('GET đã bị bỏ mà về muộn thì không ghi lại được (danh sách, không ai theo dõi)', async () => {
    const queryClient = createTestQueryClient();
    const requestSpy = vi.spyOn(http, 'request').mockResolvedValue({});
    const key = mailboxKeys.queue(ME_ID, SHOWN, EPOCH);
    const late = createDeferred<object>();
    queryClient.setQueryData(key, { version: 1 });
    const fetching = queryClient
      .fetchQuery({ queryKey: key, queryFn: () => late.promise })
      .catch(() => undefined);
    expect(queryClient.getQueryState(key)?.fetchStatus).toBe('fetching');
    act(() => purgeMails(queryClient, ME_ID));
    await act(async () => {
      late.resolve({ version: 2 });
      await fetching;
    });
    await settle();
    expect(queryClient.getQueryData(key) === undefined).toBe(true);
    expect(requestSpy.mock.calls.length).toBe(0);
  });

  it.each([
    { label: 'danh sách', kind: 'queue', key: mailboxKeys.queue(ME_ID, SHOWN, EPOCH) },
    { label: 'chi tiết', kind: 'detail', key: mailboxKeys.detail(ME_ID, 301) },
    { label: 'thư gốc', kind: 'source', key: mailboxKeys.source(ME_ID, 301) },
  ] as const)(
    'GET đã bị bỏ mà về muộn thì không ghi lại được, và chính màn đang theo dõi $label nhận bản của lần làm mới',
    async ({ kind, key }) => {
      const queryClient = createTestQueryClient();
      // GET không nghe tín hiệu hủy, nên phản hồi vẫn về.
      const [late, next] = [createDeferred<object>(), createDeferred<object>()];
      const requestSpy = vi
        .spyOn(http, 'request')
        .mockReturnValueOnce(late.promise)
        .mockReturnValue(next.promise);
      queryClient.setQueryData(key, { version: 1 });
      const hook = renderHook(
        ({ isSourceShown }) =>
          ({
            queue: useListEmailQueue(SHOWN, EPOCH, kind === 'queue'),
            detail: useEmailMessage(301, kind === 'detail'),
            source: useEmailSource(301, kind === 'source' && isSourceShown),
          })[kind],
        { wrapper: wrapperOf(queryClient), initialProps: { isSourceShown: true } },
      );
      const read = () => {
        const { data, isPending, fetchStatus } = hook.result.current;
        const { version } = (data ?? {}) as { version?: number };
        return { version, isPending, fetchStatus };
      };
      const EMPTY = { version: undefined, isPending: true, fetchStatus: 'idle' };
      expect(read()).toEqual({ version: 1, isPending: false, fetchStatus: 'fetching' });

      act(() => purgeMails(queryClient, ME_ID));
      // Như trang chi tiết: mất chi tiết thì khung thư gốc gỡ, có chi tiết mới thì dựng lại. Hai màn kia
      // không dựng lại, nên phải tự nhận được bản mới.
      const isSource = kind === 'source';
      if (isSource) hook.rerender({ isSourceShown: false });
      await act(async () => {
        late.resolve({ version: 2 });
        await late.promise;
      });
      await settle();
      expect(read()).toEqual(EMPTY);
      expect(queryClient.getQueryData(key) === undefined).toBe(true);
      expect(requestSpy.mock.calls.length).toBe(1);

      act(() => refreshMails(queryClient));
      // Khung thư gốc đang gỡ thì lần làm mới không được GET nó.
      expect(requestSpy.mock.calls.length).toBe(isSource ? 1 : 2);
      if (isSource) hook.rerender({ isSourceShown: true });
      expect(queryClient.getQueryState(key)?.fetchStatus).toBe('fetching');
      next.resolve({ version: 3 });
      await waitForSafe(() => read().version === 3, 'Màn đang theo dõi phải nhận bản mới');
      expect(read()).toEqual({ version: 3, isPending: false, fetchStatus: 'idle' });
      expect(requestSpy.mock.calls.length).toBe(2);
    },
  );

  it('refreshMails chỉ GET các khóa thư đang có màn theo dõi, không GET số liệu giám sát', async () => {
    const requestSpy = vi.spyOn(http, 'request').mockResolvedValue({ items: [], total: 0 });
    const queryClient = createTestQueryClient();
    renderHook(
      () => [
        useListEmailMessages(),
        useListEmailQueue(undefined, EPOCH),
        useEmailMessage(302),
        useEmailSource(302),
        useEmailHealth(),
      ],
      { wrapper: wrapperOf(queryClient, ['email.handle', 'email_template.manage']) },
    );
    await settle();
    queryClient.setQueryData(mailboxKeys.detail(ME_ID, 301), 'không ai xem');
    expect(requestSpy.mock.calls.length).toBe(5);
    act(() => refreshMails(queryClient));
    await settle();
    expect(
      requestSpy.mock.calls
        .slice(5)
        .map(([, path]) => path)
        .sort(),
    ).toEqual(['/emails', '/emails/302', '/emails/302/source', '/emails/queue']);
  });
});

const MANUAL_INPUT = {
  base_version: 3,
  equipment_id: 9,
  reference_no: null,
  fault_start_time: null,
  fault_description: null,
  tower: null,
  contact_name: null,
  contact_phone: null,
} as const;
const IGNORE_INPUT = { base_version: 3, note: 'Thư thử' };

interface Command {
  name: string;
  request: [method: string, path: string, body: unknown];
  run: (handle: EmailActionsHandle, expectedScope: number) => Promise<{ status: string }>;
}
const COMMANDS: Command[] = [
  {
    name: 'sửa gợi ý',
    request: ['PUT', '/emails/301/manual', MANUAL_INPUT],
    run: (handle, expectedScope) => handle.updateManual({ input: MANUAL_INPUT, expectedScope }),
  },
  {
    name: 'bỏ qua',
    request: ['POST', '/emails/301/ignore', IGNORE_INPUT],
    run: (handle, expectedScope) => handle.ignore({ input: IGNORE_INPUT, expectedScope }),
  },
  {
    name: 'chạy lại',
    request: ['POST', '/emails/301/reprocess', undefined],
    run: (handle, expectedScope) => handle.reprocess({ expectedScope }),
  },
];

const DETAIL_KEY = mailboxKeys.detail(ME_ID, 301);
const SOURCE_KEY = mailboxKeys.source(ME_ID, 301);
const QUEUE_KEY = mailboxKeys.queue(ME_ID, { handled: false, page: 1, page_size: 50 }, 1);
/** Gồm cả số đếm hàng đợi theo phạm vi người dùng; chỉ `health` đứng ngoài. */
const SCOPED_MAIL_KEYS = [
  ['mailbox', 'list'],
  ['mailbox', 'queue'],
  ['mailbox', 'queueAlert'],
  ['mailbox', 'detail'],
  ['mailbox', 'source'],
];

let lastScope = 0;

/** Mỗi ca một thế hệ riêng, vì kho dấu sống suốt tệp. */
function setup(permissions: Permission[] = ['email.handle']) {
  const scope = (lastScope += 10);
  const refreshSession = vi.fn(() => Promise.resolve(null));
  const session = createFakeSession({
    me: makeMe({ id: ME_ID, roles: ['QL_MAU'], permissions }),
    scopeGeneration: scope,
    refreshSession,
  });
  const queryClient = createTestQueryClient();
  for (const key of [DETAIL_KEY, SOURCE_KEY, QUEUE_KEY]) queryClient.setQueryData(key, 'có sẵn');
  const wrapper = session.createWrapper(queryClient);
  const hook = renderHook(() => [useEmailActions(301), useEmailActions(302)] as const, { wrapper });
  /** Dấu của một thư, như một lượt mở trang dựng từ bây giờ. */
  const watchMarks = (id = 301, atScope = scope) => {
    const marks = renderHook(() => useMailMarks(ME_ID, atScope, id), { wrapper });
    return () => marks.result.current;
  };
  const marks = {
    own: watchMarks(),
    other: watchMarks(302),
    nextScope: watchMarks(301, scope + 1),
    otherUser: (() => {
      const hidden = renderHook(() => useMailMarks(ME_ID + 1, scope, 301), { wrapper });
      return () => hidden.result.current;
    })(),
  };
  return {
    scope,
    session,
    queryClient,
    wrapper,
    watchMarks,
    marks: marks.own,
    /** Các lượt đã mở sẵn từ trước khi gửi lệnh, không được nhận dấu của thư 301. */
    expectOthersUnmarked: () => {
      for (const read of [marks.other, marks.nextScope, marks.otherUser]) expectNoMarks(read());
    },
    refreshSession,
    handle: () => hook.result.current[0],
    other: () => hook.result.current[1],
    isInCache: (key: readonly unknown[]) => queryClient.getQueryData(key) !== undefined,
    isInvalidated: (key: readonly unknown[]) => queryClient.getQueryState(key)?.isInvalidated,
  };
}

const expectNoMarks = ({ hidden, isOutdated }: ReturnType<typeof useMailMarks>) =>
  expect([hidden === null, isOutdated]).toEqual([true, false]);
const reply = (result: EmailActionResultDto) => vi.spyOn(http, 'request').mockResolvedValue(result);

describe('useEmailActions (EM-02)', () => {
  beforeEach(() => clearScopedWriteState());
  afterEach(() => {
    vi.restoreAllMocks();
    clearScopedWriteState();
  });

  it.each(COMMANDS)(
    'T06-02: lệnh $name đúng endpoint, thân, khóa, khóa hủy, khóa làm mới, không đọc lại phiên',
    async ({ request, run }) => {
      const requestSpy = reply({ email: makeEmail() });
      const writeSpy = vi.spyOn(scopedWrites, 'runScopedWrite');
      const { scope, handle, other, marks, refreshSession, isInCache } = setup();
      const result = await act(() => run(handle(), scope));
      expect(result.status).toBe('succeeded');
      expectSafeEqual(
        requestSpy.mock.calls.map(([method, path, opts]) => [method, path, opts?.body]),
        [request],
        'Phải gửi đúng một yêu cầu, đúng địa chỉ và thân',
      );
      const options = writeSpy.mock.calls[0]![1];
      expect({
        lockId: options.lockId,
        cancelKeys: options.cancelKeys,
        invalidateKeys: options.invalidateKeys,
        refreshSession: options.refreshSession,
        expectedScope: options.expectedScope,
        userId: options.userId,
      }).toEqual({
        lockId: 'mailbox-write',
        cancelKeys: SCOPED_MAIL_KEYS,
        invalidateKeys: [...SCOPED_MAIL_KEYS, ['audit']],
        refreshSession: 'never',
        expectedScope: scope,
        userId: ME_ID,
      });
      expectNoMarks(marks());
      expect(refreshSession).not.toHaveBeenCalled();
      expectSafe(
        ![DETAIL_KEY, SOURCE_KEY, QUEUE_KEY].some(isInCache),
        'Cache không được còn thư, cũng không được nhận bản của kết quả ghi',
      );
      expect([handle().syncState.phase, other().syncState.phase]).toEqual(['idle', 'idle']);
    },
  );

  it.each(COMMANDS)('thiếu email.handle thì lệnh $name trả stale, 0 HTTP', async ({ run }) => {
    const requestSpy = reply({ email: null });
    const { scope, handle } = setup(['customer.view']);
    expect((await act(() => run(handle(), scope))).status).toBe('stale');
    expectSafe(requestSpy.mock.calls.length === 0, 'Thiếu quyền thì không được gửi');
  });

  it.each(COMMANDS)(
    'T06-15: lệnh $name trả email null thì có dấu ẩn và cache đã sạch trước khi lõi đổi pha khóa',
    async ({ run }) => {
      reply({ email: null });
      const { scope, handle, marks, expectOthersUnmarked, watchMarks, isInCache, wrapper } =
        setup();
      const seen: unknown[] = [];
      renderHook(
        () => {
          const { hidden } = useMailMarks(ME_ID, scope, 301);
          if (hidden !== null) seen.push([handle().syncState.phase, isInCache(DETAIL_KEY)]);
        },
        { wrapper },
      );
      expect((await act(() => run(handle(), scope))).status).toBe('succeeded');
      expect(seen[0]).toEqual(['writing', false]);
      expect(marks().hidden?.error === null).toBe(true);
      expectOthersUnmarked();
      // Lượt mở sau dấu thì được đọc lại như thường.
      expectNoMarks(watchMarks()());
      expectSafe(
        ![DETAIL_KEY, SOURCE_KEY, QUEUE_KEY].some(isInCache),
        'Chi tiết, thư gốc và danh sách phải ra khỏi cache',
      );
    },
  );

  it.each(COMMANDS.flatMap((command) => [403, 404].map((status) => ({ ...command, status }))))(
    'T06-16: lệnh $name nhận $status thì đánh dấu ẩn kèm lỗi, xóa cache và danh sách',
    async ({ run, status }) => {
      const error = new ApiRequestError(status, 'NOT_FOUND', 'CANARY_MESSAGE', { note: 'CANARY' });
      vi.spyOn(http, 'request').mockRejectedValue(error);
      const { scope, handle, marks, expectOthersUnmarked, watchMarks, isInCache } = setup();
      expect((await act(() => run(handle(), scope))).status).toBe('error');
      const kept = marks().hidden?.error;
      expect([kept?.status, kept?.code]).toEqual([status, 'NOT_FOUND']);
      expectSafe(
        kept?.details === undefined && kept?.message.includes('CANARY') === false,
        'Dấu không được giữ lời và chi tiết của lỗi',
      );
      expectOthersUnmarked();
      expectSafe(
        ![DETAIL_KEY, SOURCE_KEY, QUEUE_KEY].some(isInCache),
        'Chi tiết, thư gốc và danh sách phải ra khỏi cache',
      );
      expect(handle().syncState.phase).toBe('idle');

      // Lượt mở sau dấu thì được đọc lại. Lượt đang mở phải bấm thử lại.
      expect(watchMarks()().hidden === null).toBe(true);
      act(() => marks().dismissHidden());
      expect(marks().hidden === null).toBe(true);
    },
  );

  it.each([
    [409, 'STALE_VERSION', true, true],
    [422, 'EMAIL_STATE_NOT_ALLOWED', true, true],
    [422, 'EMAIL_TEMPLATE_OFF', true, true],
    [422, 'EMAIL_EQUIPMENT_INVALID', false, false],
    [429, 'RATE_LIMITED', false, false],
    [503, 'EMAIL_PROCESS_FAILED', true, false],
  ])(
    'T06-07: lệnh ghi lỗi %i %s thì cache còn, danh sách giữ nguyên, làm cũ chi tiết: %s, dấu bản cũ: %s',
    async (status, code, isStale, isOutdated) => {
      vi.spyOn(http, 'request').mockRejectedValue(apiError(status, code));
      const { scope, handle, marks, expectOthersUnmarked, watchMarks, isInCache, isInvalidated } =
        setup();
      expect((await act(() => handle().reprocess({ expectedScope: scope }))).status).toBe('error');
      expect(marks().hidden === null).toBe(true);
      expectSafe(isInCache(DETAIL_KEY) && isInCache(SOURCE_KEY), 'Cache phải còn');
      expect([isInvalidated(DETAIL_KEY), isInvalidated(QUEUE_KEY)]).toEqual([isStale, false]);
      expect([marks().isOutdated, watchMarks()().isOutdated]).toEqual([isOutdated, isOutdated]);
      expectOthersUnmarked();
      act(() => marks().clearOutdated());
      expect(watchMarks()().isOutdated).toBe(false);
    },
  );

  it('dấu bản cũ đến sau thì lần gỡ của dấu trước không gỡ được', async () => {
    vi.spyOn(http, 'request').mockRejectedValue(apiError(422, 'EMAIL_STATE_NOT_ALLOWED'));
    const { scope, handle, marks } = setup();
    await act(() => handle().reprocess({ expectedScope: scope }));
    const { clearOutdated } = marks();
    await act(() => handle().reprocess({ expectedScope: scope }));
    act(clearOutdated);
    expect(marks().isOutdated).toBe(true);
  });

  it('dọn kho dấu thì mọi lượt đang mở hết dấu, kể cả khi phiên mới chưa có dấu nào', async () => {
    vi.spyOn(http, 'request').mockRejectedValue(apiError(422, 'EMAIL_STATE_NOT_ALLOWED'));
    const { scope, handle, marks, watchMarks } = setup();
    await act(() => handle().reprocess({ expectedScope: scope }));
    expect([marks().isOutdated, watchMarks()().isOutdated]).toEqual([true, true]);
    act(() => clearMailMarks());
    expect([marks().isOutdated, watchMarks()().isOutdated]).toEqual([false, false]);
    // Dọn xong, dấu mới vẫn tới được lượt đang mở.
    vi.spyOn(http, 'request').mockResolvedValue({ email: null });
    await act(() => handle().reprocess({ expectedScope: scope }));
    expect(marks().hidden !== null).toBe(true);
  });

  it.each([
    [422, 'EMAIL_STATE_NOT_ALLOWED'],
    [503, 'EMAIL_PROCESS_FAILED'],
  ])('%i về, phiên đổi khi đang chờ hủy GET thì không đụng tới cache mới', async (status, code) => {
    vi.spyOn(http, 'request').mockRejectedValue(apiError(status, code));
    const { scope, handle, session, queryClient, marks, isInvalidated } = setup();
    const cancelling = createDeferred<void>();
    vi.spyOn(queryClient, 'cancelQueries').mockReturnValueOnce(cancelling.promise);
    const pending = handle().reprocess({ expectedScope: scope });
    await act(() => Promise.resolve());
    session.bumpScopeGeneration();
    cancelling.resolve();
    expect((await act(() => pending)).status).toBe('stale');
    expect(isInvalidated(DETAIL_KEY)).toBe(false);
    expectNoMarks(marks());
  });

  it.each([
    [422, 'EMAIL_STATE_NOT_ALLOWED'],
    [503, 'EMAIL_PROCESS_FAILED'],
  ])(
    '%i về khi GET đầu tiên của lượt mở mới còn chạy thì bỏ GET đó, đọc lại',
    async (status, code) => {
      const held = [createDeferred<object>(), createDeferred<object>()];
      let gets = 0;
      vi.spyOn(http, 'request').mockImplementation((method: string) =>
        method === 'GET' ? held[gets++]!.promise : Promise.reject(apiError(status, code)),
      );
      const { scope, handle, queryClient, wrapper } = setup();
      queryClient.removeQueries({ queryKey: DETAIL_KEY });
      const detail = renderHook(() => useEmailMessage(301), { wrapper });
      expect(gets).toBe(1);
      await act(() => handle().reprocess({ expectedScope: scope }));
      await act(async () => {
        held[0]!.resolve({ version: 1 });
        await held[0]!.promise;
      });
      expect([gets, detail.result.current.data?.version]).toEqual([2, undefined]);
      held[1]!.resolve({ version: 2 });
      await waitForSafe(() => detail.result.current.data?.version === 2, 'Phải theo lần đọc sau');
    },
  );

  it.each<[string, () => EmailActionResultDto | Promise<EmailActionResultDto>]>([
    ['thành công, thư còn thấy', () => ({ email: makeEmail() })],
    ['thành công, thư rời phạm vi', () => ({ email: null })],
    ['409', () => Promise.reject(apiError(409, 'STALE_VERSION'))],
    ['404', () => Promise.reject(apiError(404, 'NOT_FOUND'))],
    ['503', () => Promise.reject(apiError(503, 'EMAIL_PROCESS_FAILED'))],
  ])(
    'T06-03: đổi thế hệ khi lệnh đang chờ rồi %s thì stale trơn, không đánh dấu, không đụng cache',
    async (_name, settleWith) => {
      const held = createDeferred<void>();
      vi.spyOn(http, 'request').mockReturnValue(held.promise.then(settleWith));
      const { scope, handle, session, marks, expectOthersUnmarked, isInCache, isInvalidated } =
        setup();
      const pending = handle().reprocess({ expectedScope: scope });
      session.bumpScopeGeneration();
      held.resolve();
      const result = await act(() => pending);
      expectSafeEqual(result, { status: 'stale' }, 'Kết quả phải là stale, không kèm dữ liệu');
      expectNoMarks(marks());
      expectOthersUnmarked();
      expectSafe(isInCache(DETAIL_KEY) && isInCache(SOURCE_KEY), 'Cache của phiên mới phải còn');
      expect([isInvalidated(DETAIL_KEY), isInvalidated(QUEUE_KEY)]).toEqual([false, false]);
    },
  );

  it.each(COMMANDS)(
    'T06-03: đổi thế hệ sau khi lõi trả thành công thì lệnh $name trả stale trơn',
    async ({ run }) => {
      const { scope, handle, session } = setup();
      vi.spyOn(scopedWrites, 'runScopedWrite').mockImplementationOnce(() => {
        session.setScopeGeneration(scope + 1);
        return Promise.resolve({ status: 'succeeded', data: {} as never, writeCompletedAt: 1 });
      });
      expectSafeEqual(
        await run(handle(), scope),
        { status: 'stale' },
        'Kết quả phải là stale, không kèm dữ liệu',
      );
    },
  );

  it.each(COMMANDS)(
    'T06-04: $name đang chờ thì cả ba lệnh của thư đó và của thư khác đều bị khóa',
    async ({ run }) => {
      const held = createDeferred<EmailActionResultDto>();
      const requestSpy = vi.spyOn(http, 'request').mockReturnValue(held.promise);
      const { scope, handle, other } = setup();
      const first = run(handle(), scope);
      const seconds = await act(() =>
        Promise.all(
          [handle(), other()].flatMap((target) =>
            COMMANDS.map((command) => command.run(target, scope)),
          ),
        ),
      );
      expect(seconds.map(({ status }) => status)).toEqual(Array(6).fill('busy'));
      expect(requestSpy.mock.calls.length).toBe(1);
      expect([handle().syncState.phase, other().syncState.phase]).toEqual(['writing', 'writing']);
      held.resolve({ email: makeEmail() });
      expect((await act(() => first)).status).toBe('succeeded');
      expect([handle().syncState.phase, other().syncState.phase]).toEqual(['idle', 'idle']);
    },
  );

  it.each([
    ['trước khi hủy GET chi tiết', 1],
    ['sau khi hủy GET chi tiết', 4],
  ])(
    'thư khác được mở giữa lúc dọn và lúc làm mới (%s) thì vẫn đọc được, không treo',
    async (_label, heldCall) => {
      const cancelling = createDeferred<void>();
      const answers: ReturnType<typeof createDeferred<object>>[] = [];
      vi.spyOn(http, 'request').mockImplementation((method: string) => {
        if (method !== 'GET') return Promise.resolve({ email: makeEmail() });
        answers.push(createDeferred<object>());
        return answers.at(-1)!.promise;
      });
      const { scope, handle, queryClient, wrapper } = setup();
      const cancel = queryClient.cancelQueries.bind(queryClient);
      let cancelled = 0;
      vi.spyOn(queryClient, 'cancelQueries').mockImplementation((...args) => {
        cancelled += 1;
        return cancelled === heldCall ? cancelling.promise : cancel(...args);
      });
      const pending = handle().reprocess({ expectedScope: scope });
      await settle();
      expect(cancelled).toBe(heldCall);
      const detail = renderHook(() => useEmailMessage(302), { wrapper });
      expect(answers.length).toBe(1);
      cancelling.resolve();
      expect((await act(() => pending)).status).toBe('succeeded');
      await settle();
      answers.at(-1)!.resolve({ version: 7 });
      await waitForSafe(() => detail.result.current.data?.version === 7, 'Phải đọc được thư');
    },
  );
});

describe('useListEmailQueue (EM-02)', () => {
  afterEach(() => vi.restoreAllMocks());

  const query = { handled: true, reason: 'NHIEU_THIET_BI', page: 2, page_size: 50 } as const;
  const read = (permissions: Permission[]) => {
    const epoch = currentQueueEpoch();
    const requestSpy = vi.spyOn(http, 'request').mockResolvedValue({ items: [], total: 0 });
    const queryClient = createTestQueryClient();
    const session = createFakeSession({ me: makeMe({ id: ME_ID, permissions }) });
    const hook = renderHook(() => useListEmailQueue(query, epoch), {
      wrapper: session.createWrapper(queryClient),
    });
    return { requestSpy, queryClient, hook, epoch };
  };

  it('có quyền thì gửi đúng địa chỉ, tham số và lưu đúng khóa kèm { epoch }', async () => {
    const { requestSpy, queryClient, hook, epoch } = read(['email.handle']);
    await waitForSafe(() => hook.result.current.isSuccess, 'Phải tải xong');
    expectSafeEqual(
      requestSpy.mock.calls.map(([method, path, opts]) => [method, path, opts?.query]),
      [['GET', '/emails/queue', { ...query, q: undefined }]],
      'GET phải đúng địa chỉ và tham số',
    );
    expect(
      queryClient.getQueryData(['mailbox', 'queue', ME_ID, query, { epoch }]) !== undefined,
    ).toBe(true);
  });

  it.each([
    ['danh sách nhận 403 ở lượt hiện tại: dọn, mở lượt mới', 'queue', 403, false, true],
    ['danh sách nhận 403 của lượt đã qua: không dọn', 'queue', 403, true, false],
    ['danh sách nhận 404: không dọn', 'queue', 404, false, false],
    ['cảnh báo nhận 403 ở lượt hiện tại: dọn, mở lượt mới', 'alert', 403, false, true],
    ['cảnh báo nhận 403 của lượt đã qua: không dọn', 'alert', 403, true, false],
    ['cảnh báo nhận 404: không dọn', 'alert', 404, false, false],
  ] as const)('dọn kèm: %s', async (_label, kind, status, isPast, isCleaned) => {
    const epoch = startQueueEpoch();
    const view = nextQueueView();
    const held = createDeferred<never>();
    vi.spyOn(http, 'request').mockReturnValue(held.promise);
    const queryClient = createTestQueryClient();
    const session = createFakeSession({ me: makeMe({ id: ME_ID, permissions: ['email.handle'] }) });
    const key =
      kind === 'queue'
        ? mailboxKeys.queue(ME_ID, query, epoch)
        : mailboxKeys.queueAlert(ME_ID, view);
    onTestFinished(watchDenial(queryClient, key, () => undefined));
    renderHook(
      () => {
        useListEmailQueue(query, epoch, kind === 'queue');
        useEmailQueueAlert(view, epoch, kind === 'alert');
      },
      { wrapper: session.createWrapper(queryClient) },
    );
    const detailKey = mailboxKeys.detail(ME_ID, 999);
    queryClient.setQueryData(detailKey, { id: 999 });
    if (isPast) startQueueEpoch();
    const before = currentQueueEpoch();
    // Mã lượt và mã lần xem chung một bộ đếm: lượt mới mang đúng số kế tiếp nghĩa là chỉ mở một lượt.
    const seq = nextQueueView();
    held.reject(new ApiRequestError(status, status === 404 ? 'NOT_FOUND' : 'FORBIDDEN', 'x'));
    await settle();
    expect([
      currentQueueEpoch(),
      queryClient.getQueryCache().find({ queryKey: detailKey }) === undefined,
    ]).toEqual([isCleaned ? seq + 1 : before, isCleaned]);
  });

  it('T03-23e (mức hook, danh sách): forbidMails rồi observer.setOptions với options cũ -> 0 GET thêm, không có dữ liệu; dựng lại với mã mới thì gửi được', async () => {
    const epoch = startQueueEpoch();
    const held = createDeferred<{ items: unknown[]; total: number }>();
    const fresh = { items: [], total: 0 };
    const requestSpy = vi
      .spyOn(http, 'request')
      .mockReturnValueOnce(held.promise)
      .mockResolvedValue(fresh);
    const queryClient = createTestQueryClient();
    const session = createFakeSession({ me: makeMe({ id: ME_ID, permissions: ['email.handle'] }) });
    const hook = renderHook(({ currentEpoch }) => useListEmailQueue(query, currentEpoch), {
      wrapper: session.createWrapper(queryClient),
      initialProps: { currentEpoch: epoch },
    });
    expect(requestSpy).toHaveBeenCalledTimes(1);

    const oldKey = mailboxKeys.queue(ME_ID, query, epoch);
    const oldQuery = queryClient.getQueryCache().find({ queryKey: oldKey })!;
    const observer = oldQuery.observers[0]!;
    const staleOptions = { ...observer.options };
    expect(staleOptions.enabled).toBe(true);

    const order: string[] = [];
    const nextEpoch = forbidMails(queryClient, ME_ID);
    order.push('forbidMails:done');
    observer.setOptions(staleOptions);
    order.push('stale:setOptions');
    await settle();

    expect(order).toEqual(['forbidMails:done', 'stale:setOptions']);
    expect(requestSpy).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryCache().find({ queryKey: oldKey })?.state.data).toBeUndefined();

    // Lần dựng mới cập nhật committedReadiness sang nextEpoch -> cho gửi GET.
    hook.rerender({ currentEpoch: nextEpoch });
    await waitForSafe(() => hook.result.current.isSuccess, 'Mã lượt mới phải tải xong');
    expect(requestSpy).toHaveBeenCalledTimes(2);
    expect(queryClient.getQueryData(mailboxKeys.queue(ME_ID, query, nextEpoch))).toEqual(fresh);
  });

  it('T03-23f (mức hook, danh sách): dựng lại với mã mới rồi options cũ mới chạy -> 0 GET cho khóa cũ, không có dữ liệu', async () => {
    const epoch = startQueueEpoch();
    const requestSpy = vi.spyOn(http, 'request').mockResolvedValue({ items: [], total: 0 });
    const queryClient = createTestQueryClient();
    const session = createFakeSession({ me: makeMe({ id: ME_ID, permissions: ['email.handle'] }) });
    const hook = renderHook(
      ({ currentEpoch, enabled }) => useListEmailQueue(query, currentEpoch, enabled),
      {
        wrapper: session.createWrapper(queryClient),
        initialProps: { currentEpoch: epoch, enabled: true },
      },
    );
    await waitForSafe(() => hook.result.current.isSuccess, 'Mã lượt cũ phải tải xong');
    const oldKey = mailboxKeys.queue(ME_ID, query, epoch);
    const observer = queryClient.getQueryCache().find({ queryKey: oldKey })!.observers[0]!;
    const staleOptions = { ...observer.options };
    expect(staleOptions.enabled).toBe(true);

    const nextEpoch = forbidMails(queryClient, ME_ID);
    hook.rerender({ currentEpoch: nextEpoch, enabled: false });
    await settle();
    expect(requestSpy).toHaveBeenCalledTimes(1);

    act(() => observer.setOptions(staleOptions));
    await settle();
    expect(requestSpy).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryCache().find({ queryKey: oldKey })?.state.data).toBeUndefined();

    hook.rerender({ currentEpoch: nextEpoch, enabled: true });
    await waitForSafe(() => hook.result.current.isSuccess, 'Mã lượt mới phải tải xong');
    expect(requestSpy).toHaveBeenCalledTimes(2);
    expect(queryClient.getQueryData(mailboxKeys.queue(ME_ID, query, nextEpoch)) !== undefined).toBe(
      true,
    );
  });

  it('T03-23a (mức hook, danh sách): startQueueEpoch giữa lúc GET đang chạy -> phản hồi 200 muộn bị hủy, không ghi cache', async () => {
    const epoch = startQueueEpoch();
    const held = createDeferred<{ items: unknown[]; total: number }>();
    const requestSpy = vi.spyOn(http, 'request').mockReturnValueOnce(held.promise);
    const queryClient = createTestQueryClient();
    const session = createFakeSession({ me: makeMe({ id: ME_ID, permissions: ['email.handle'] }) });
    const hook = renderHook(() => useListEmailQueue(query, epoch), {
      wrapper: session.createWrapper(queryClient),
    });
    expect(requestSpy).toHaveBeenCalledTimes(1);

    // Chỉ thu hồi mã lượt (không remove cache) để tách riêng lớp kiểm mã lượt sau khi nhận 200.
    startQueueEpoch();
    await act(async () => {
      held.resolve({ items: [{ id: 1 }], total: 1 });
      await held.promise;
    });
    await settle();

    expect(queryClient.getQueryData(mailboxKeys.queue(ME_ID, query, epoch))).toBeUndefined();
    expect(hook.result.current.data).toBeUndefined();
  });

  it('thiếu email.handle thì 0 GET', async () => {
    const { requestSpy } = read(['customer.view']);
    await act(() => Promise.resolve());
    expect(requestSpy.mock.calls.length).toBe(0);
  });
});

describe('useEmailHealth', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  /** Chạy hook trong ba phút rồi trả về các yêu cầu đã gửi và các khóa trong cache. */
  async function runForThreeMinutes(useQueryUnderTest: () => unknown) {
    const request = vi.spyOn(http, 'request').mockResolvedValue({ total: 0, items: [] });
    const queryClient = createTestQueryClient();
    const session = createFakeSession({
      me: makeMe({ id: 5, permissions: ['email.handle', 'email_template.manage'] }),
    });
    renderHook(useQueryUnderTest, { wrapper: session.createWrapper(queryClient) });
    await act(() => vi.advanceTimersByTimeAsync(3 * 60_000));
    return {
      sent: request.mock.calls.map(([method, path]) => `${method} ${path}`),
      keys: queryClient
        .getQueryCache()
        .getAll()
        .map(({ queryKey }) => queryKey),
    };
  }

  it('T08-08: đọc lại mỗi 60 giây, dưới khóa riêng của người dùng', async () => {
    const { sent, keys } = await runForThreeMinutes(() => useEmailHealth());
    expect(sent).toEqual(Array.from({ length: 4 }, () => 'GET /emails/health'));
    expect(keys).toEqual([['mailbox', 'health', 5]]);
  });

  it('T03-15, Lỗi 1: useEmailQueueAlert đọc lại mỗi 60 giây dưới khóa có { view }, rời màn là mất (gcTime: 0) và bị purgeMails xóa như khóa thư', async () => {
    const view = 42;
    const epoch = currentQueueEpoch();
    const { sent, keys } = await runForThreeMinutes(() => useEmailQueueAlert(view, epoch));
    expect(sent).toEqual(Array.from({ length: 4 }, () => 'GET /emails/queue/alert'));
    expect(keys).toEqual([['mailbox', 'queueAlert', 5, { view }]]);

    // Rời màn (unmount) thì gcTime: 0 xóa luôn khóa khỏi cache.
    const unmountClient = createTestQueryClient();
    const session = createFakeSession({
      me: makeMe({ id: 5, permissions: ['email.handle'] }),
    });
    vi.spyOn(http, 'request').mockResolvedValue({
      waiting: 2,
      over_count: false,
      longest_wait_ms: 60_000,
      over_wait: false,
      max_waiting: 10,
      wait_minutes: 15,
    });
    const hook = renderHook(() => useEmailQueueAlert(view, epoch), {
      wrapper: session.createWrapper(unmountClient),
    });
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(unmountClient.getQueryData(mailboxKeys.queueAlert(5, view))).toBeDefined();
    hook.unmount();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(
      unmountClient.getQueryCache().find({ queryKey: mailboxKeys.queueAlert(5, view) }),
    ).toBeUndefined();

    const queryClient = createTestQueryClient();
    const alertKey = mailboxKeys.queueAlert(5, view);
    const otherAlertKey = mailboxKeys.queueAlert(99, view);
    const alertData = {
      waiting: 2,
      over_count: false,
      longest_wait_ms: 60_000,
      over_wait: false,
      max_waiting: 10,
      wait_minutes: 15,
    };
    queryClient.setQueryData(alertKey, alertData);
    queryClient.setQueryData(otherAlertKey, alertData);
    purgeMails(queryClient, 5, { keepId: view });
    expect(queryClient.getQueryData(alertKey)).toBeUndefined();
    expect(queryClient.getQueryData(otherAlertKey)).toEqual(alertData);
  });

  it('nextQueueView, startQueueEpoch và forbidMails tăng mã lượt, tắt observer và gỡ sạch khóa queue/queueAlert', async () => {
    const v1 = nextQueueView();
    const v2 = nextQueueView();
    expect(v2).toBe(v1 + 1);
    const e2 = startQueueEpoch();
    expect(e2).toBe(v2 + 1);
    expect(currentQueueEpoch()).toBe(e2);

    const request = vi.spyOn(http, 'request').mockResolvedValue({
      waiting: 3,
      over_count: false,
      longest_wait_ms: 60_000,
      over_wait: false,
      max_waiting: 10,
      wait_minutes: 15,
    });
    const queryClient = createTestQueryClient();
    const session = createFakeSession({ me: makeMe({ id: 5, permissions: ['email.handle'] }) });
    const view = nextQueueView();
    const queueKey = mailboxKeys.queue(5, { handled: false, page: 1, page_size: 50 }, e2);
    const otherUserQueueKey = mailboxKeys.queue(99, { handled: false, page: 1, page_size: 50 }, e2);
    const healthKey = mailboxKeys.health(5);
    queryClient.setQueryData(queueKey, { items: [], total: 0 });
    queryClient.setQueryData(otherUserQueueKey, { items: [], total: 0 });
    queryClient.setQueryData(healthKey, { generated_at: '2026-12-20T05:00:00Z' });

    const hook = renderHook(({ enabled }) => useEmailQueueAlert(view, e2, enabled), {
      wrapper: session.createWrapper(queryClient),
      initialProps: { enabled: true },
    });
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(request).toHaveBeenCalledTimes(1);

    expect(
      queryClient.getQueryCache().find({ queryKey: mailboxKeys.queueAlert(5, view) }),
    ).toBeDefined();

    const nextEpoch = forbidMails(queryClient, 5);
    expect(nextEpoch).toBe(view + 1);
    expect(currentQueueEpoch()).toBe(nextEpoch);
    expect(queryClient.getQueryCache().findAll({ queryKey: ['mailbox', 'queue', 5] })).toEqual([]);
    expect(queryClient.getQueryCache().findAll({ queryKey: ['mailbox', 'queueAlert', 5] })).toEqual(
      [],
    );
    expect(queryClient.getQueryData(otherUserQueueKey)).toEqual({ items: [], total: 0 });
    expect(queryClient.getQueryData(healthKey)).toEqual({ generated_at: '2026-12-20T05:00:00Z' });

    // Trước cả khi React chạy passive effect (rerender): hẹn giờ 60 giây đã tắt, 0 GET thêm, không dựng lại khóa.
    vi.advanceTimersByTime(60_000);
    expect(request).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryCache().findAll({ queryKey: ['mailbox', 'queueAlert', 5] })).toEqual(
      [],
    );

    // Màn tắt truy vấn trong cùng nhịp (như setForbidden ở EmailQueuePage): hẹn giờ 60 giây không phát GET.
    hook.rerender({ enabled: false });
    await act(() => vi.advanceTimersByTimeAsync(2 * 60_000));
    expect(request).toHaveBeenCalledTimes(1);
    expect(
      queryClient
        .getQueryCache()
        .findAll({ queryKey: ['mailbox', 'queueAlert', 5] })
        .every((q) => q.state.data === undefined),
    ).toBe(true);
  });

  it('T03-23e (mức hook, cảnh báo): forbidMails rồi observer.setOptions với options cũ -> 0 GET thêm, không có dữ liệu; dựng lại với mã mới thì gửi được và hẹn giờ 60s chạy lại', async () => {
    const epoch = startQueueEpoch();
    const view1 = nextQueueView();
    const view2 = nextQueueView();
    const held = createDeferred<object>();
    const freshAlert = {
      waiting: 4,
      over_count: false,
      longest_wait_ms: 1_200_000,
      over_wait: true,
      max_waiting: 10,
      wait_minutes: 15,
    };
    const request = vi
      .spyOn(http, 'request')
      .mockReturnValueOnce(held.promise)
      .mockResolvedValue(freshAlert);
    const queryClient = createTestQueryClient();
    const session = createFakeSession({ me: makeMe({ id: 5, permissions: ['email.handle'] }) });

    const hook = renderHook(({ view, currentEpoch }) => useEmailQueueAlert(view, currentEpoch), {
      wrapper: session.createWrapper(queryClient),
      initialProps: { view: view1, currentEpoch: epoch },
    });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(request).toHaveBeenCalledTimes(1);

    const oldKey = mailboxKeys.queueAlert(5, view1);
    const oldQuery = queryClient.getQueryCache().find({ queryKey: oldKey })!;
    const observer = oldQuery.observers[0]!;
    const staleOptions = { ...observer.options };
    expect(staleOptions.enabled).toBe(true);

    const order: string[] = [];
    const nextEpoch = forbidMails(queryClient, 5);
    order.push('forbidMails:done');
    observer.setOptions(staleOptions);
    order.push('stale:setOptions');
    await act(() => vi.advanceTimersByTimeAsync(2 * 60_000));

    expect(order).toEqual(['forbidMails:done', 'stale:setOptions']);
    expect(request).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryCache().find({ queryKey: oldKey })?.state.data).toBeUndefined();

    // Lần dựng mới cập nhật committedReadiness sang nextEpoch -> cho gửi GET và hẹn giờ 60s chạy lại.
    hook.rerender({ view: view2, currentEpoch: nextEpoch });
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(request).toHaveBeenCalledTimes(2);
    expect(queryClient.getQueryData(mailboxKeys.queueAlert(5, view2))).toEqual(freshAlert);

    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('T03-23f (mức hook, cảnh báo): dựng lại với mã mới rồi options cũ mới chạy -> 0 GET cho khóa cũ, không có dữ liệu', async () => {
    const epoch = startQueueEpoch();
    const requestSpy = vi
      .spyOn(http, 'request')
      .mockResolvedValue({ over_wait: false, wait_minutes: 0 });
    const queryClient = createTestQueryClient();
    const session = createFakeSession({ me: makeMe({ id: ME_ID, permissions: ['email.handle'] }) });
    const hook = renderHook(
      ({ currentEpoch, enabled }) => useEmailQueueAlert(currentEpoch, currentEpoch, enabled),
      {
        wrapper: session.createWrapper(queryClient),
        initialProps: { currentEpoch: epoch, enabled: true },
      },
    );
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(hook.result.current.isSuccess).toBe(true);
    const oldKey = mailboxKeys.queueAlert(ME_ID, epoch);
    const observer = queryClient.getQueryCache().find({ queryKey: oldKey })!.observers[0]!;
    const staleOptions = { ...observer.options };
    expect(staleOptions.enabled).toBe(true);

    const nextEpoch = forbidMails(queryClient, ME_ID);
    hook.rerender({ currentEpoch: nextEpoch, enabled: false });
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(requestSpy).toHaveBeenCalledTimes(1);

    act(() => observer.setOptions(staleOptions));
    await act(() => vi.advanceTimersByTimeAsync(2 * 60_000));
    expect(requestSpy).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryCache().find({ queryKey: oldKey })?.state.data).toBeUndefined();

    hook.rerender({ currentEpoch: nextEpoch, enabled: true });
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(hook.result.current.isSuccess).toBe(true);
    expect(requestSpy).toHaveBeenCalledTimes(2);
    expect(queryClient.getQueryData(mailboxKeys.queueAlert(ME_ID, nextEpoch)) !== undefined).toBe(
      true,
    );
  });

  it('T03-23a (mức hook, cảnh báo): startQueueEpoch giữa lúc GET đang chạy -> phản hồi 200 muộn bị hủy, không ghi cache', async () => {
    const epoch = startQueueEpoch();
    const view = nextQueueView();
    const held = createDeferred<object>();
    const request = vi.spyOn(http, 'request').mockReturnValueOnce(held.promise);
    const queryClient = createTestQueryClient();
    const session = createFakeSession({ me: makeMe({ id: 5, permissions: ['email.handle'] }) });
    const hook = renderHook(() => useEmailQueueAlert(view, epoch), {
      wrapper: session.createWrapper(queryClient),
    });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(request).toHaveBeenCalledTimes(1);

    startQueueEpoch();
    await act(async () => {
      held.resolve({
        waiting: 12,
        over_count: true,
        longest_wait_ms: 1_200_000,
        over_wait: true,
        max_waiting: 10,
        wait_minutes: 15,
      });
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(queryClient.getQueryData(mailboxKeys.queueAlert(5, view))).toBeUndefined();
    expect(hook.result.current.data).toBeUndefined();
  });

  it('useEmailQueueAlert: thiếu email.handle thì 0 GET', async () => {
    const request = vi.spyOn(http, 'request').mockResolvedValue({});
    const queryClient = createTestQueryClient();
    const session = createFakeSession({
      me: makeMe({ id: 5, permissions: ['email_template.manage'] }),
    });
    renderHook(() => useEmailQueueAlert(1, currentQueueEpoch()), {
      wrapper: session.createWrapper(queryClient),
    });
    await act(() => vi.advanceTimersByTimeAsync(2 * 60_000));
    expect(request).not.toHaveBeenCalled();
  });

  it('[Hồi quy] truy vấn không khai refetchInterval thì chỉ đọc một lần', async () => {
    const { sent } = await runForThreeMinutes(() => useListEmailMessages());
    expect(sent).toEqual(['GET /emails']);
  });
});
