import { act, renderHook } from '@testing-library/react';
import { ApiRequestError } from '@vpm/api-client';
import type { EmailActionResultDto, EmailDetailDto, Permission } from '@vpm/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { createDeferred } from '../../test/helpers/deferred';
import {
  apiError,
  makeEmail,
  makeManual,
  makeParsed,
  ME_ID,
  settle,
} from '../../test/helpers/mailbox';
import { createTestQueryClient } from '../../test/helpers/query';
import { waitForSafe } from '../../test/helpers/safe-dom';
import { expectSafeEqual } from '../../test/helpers/safe-expect';
import { createFakeSession, makeMe } from '../../test/helpers/session';
import { http } from '../api/http';
import {
  clearMailMarks,
  currentMarkSeq,
  markEquipmentRevoked,
  useIsEquipmentRevoked,
  useMailMarks,
} from './mail-marks';
import {
  mailboxKeys,
  purgeMailbox,
  useEmailActions,
  useEmailHealth,
  useEmailMessage,
  useEmailSource,
  useListEmailMessages,
  useListEmailQueue,
  type EmailActionsHandle,
} from './mailbox';
import * as scopedWrites from './scoped-write';
import { clearScopedWriteState } from './scoped-write';

describe('purgeMailbox', () => {
  afterEach(() => vi.restoreAllMocks());

  const LISTS = [
    mailboxKeys.list(ME_ID, { page: 1, page_size: 50 }),
    mailboxKeys.list(ME_ID, { state: 'LOI', page: 2, page_size: 50 }),
    mailboxKeys.queue(ME_ID, { handled: true, page: 1, page_size: 50 }),
    mailboxKeys.queue(ME_ID, { handled: false, page: 1, page_size: 1 }),
  ];
  const SHOWN = { handled: false, page: 1, page_size: 50 } as const;
  const OTHER_INCIDENT = {
    reference_no: 'INC0000000002',
    parsed: makeParsed({ reference_no: 'INC0000000002' }),
  };

  /** Màn đang theo dõi một danh sách và thư B (302). Thư A (301) và các khóa khác chỉ nằm trong cache. */
  function open(b: Partial<EmailDetailDto> = {}, a: Partial<EmailDetailDto> | null = {}) {
    const requestSpy = vi.spyOn(http, 'request').mockResolvedValue({});
    const queryClient = createTestQueryClient();
    queryClient.setQueryDefaults(['mailbox'], { staleTime: Infinity });
    const put = (key: readonly unknown[], data: unknown) => queryClient.setQueryData(key, data);
    if (a !== null) put(mailboxKeys.detail(ME_ID, 301), makeEmail(a));
    put(mailboxKeys.source(ME_ID, 301), 'thư gốc A');
    put(mailboxKeys.detail(ME_ID, 302), makeEmail({ id: 302, ...b }));
    put(mailboxKeys.source(ME_ID, 302), 'thư gốc B');
    put(mailboxKeys.detail(ME_ID, 303), makeEmail({ id: 303, ...OTHER_INCIDENT }));
    for (const key of [...LISTS, mailboxKeys.queue(ME_ID, SHOWN)]) put(key, 'danh sách');
    put(mailboxKeys.queue(6, { page: 1 }), 'người khác');
    put(mailboxKeys.detail(6, 301), 'người khác');
    const session = createFakeSession({ me: makeMe({ id: ME_ID, permissions: ['email.handle'] }) });
    const hook = renderHook(
      ({ a: isAOpen }: { a: boolean }) => [
        useListEmailQueue(SHOWN).data,
        useEmailMessage(302).data,
        useEmailSource(302).data,
        useEmailMessage(301, isAOpen).data,
      ],
      { wrapper: session.createWrapper(queryClient), initialProps: { a: true } },
    );
    const keys = () =>
      queryClient
        .getQueryCache()
        .getAll()
        .filter(({ state }) => state.data !== undefined)
        .map(({ queryKey }) => JSON.stringify(queryKey))
        .sort();
    return { requestSpy, queryClient, hook, keys };
  }
  const OTHER_USER = [mailboxKeys.queue(6, { page: 1 }), mailboxKeys.detail(6, 301)];
  const B_KEYS = [mailboxKeys.detail(ME_ID, 302), mailboxKeys.source(ME_ID, 302)];
  const sorted = (keys: (readonly unknown[])[]) => keys.map((key) => JSON.stringify(key)).sort();

  it('thư bị ẩn: xóa ngay thư đó, mọi danh sách và thư không ai xem, không tự GET', async () => {
    const { requestSpy, queryClient, hook, keys } = open(OTHER_INCIDENT);
    act(() => {
      purgeMailbox(
        queryClient,
        ME_ID,
        301,
        true,
        queryClient.getQueryData(mailboxKeys.detail(ME_ID, 301)),
      );
      // Chưa nhả nhịp nào mà cache đã sạch, nên không có lúc nào phiên đổi ở giữa được.
      expect(keys()).toEqual(sorted([...OTHER_USER, ...B_KEYS]));
    });
    hook.rerender({ a: false });
    await waitForSafe(() => hook.result.current[0] === undefined, 'Danh sách cũ phải mất');
    expect(hook.result.current.map((data) => data !== undefined)).toEqual([
      false,
      true,
      true,
      false,
    ]);
    expect(requestSpy.mock.calls.length).toBe(0);
  });

  it.each([
    ['khác sự cố thì giữ', OTHER_INCIDENT, B_KEYS],
    ['cùng sự cố thì bỏ', {}, []],
  ])('thư còn thấy: danh sách và thư không ai xem bị xóa, thư đang mở %s', (_label, b, kept) => {
    const { requestSpy, queryClient, keys } = open(b);
    act(() => {
      purgeMailbox(queryClient, ME_ID, 301, false, makeEmail());
      expect(keys()).toEqual(sorted([...OTHER_USER, ...kept]));
    });
    expect(requestSpy.mock.calls.length).toBe(0);
  });

  const CODE = 'INC0000000001';
  const NO_CODE = { reference_no: null, parsed: makeParsed({ reference_no: null }) };
  it.each<[string, Partial<EmailDetailDto>, Partial<EmailDetailDto> | null, boolean]>([
    ['cùng khách hàng, cùng mã', {}, {}, false],
    ['khác mã', OTHER_INCIDENT, {}, true],
    ['cùng mã, khác khách hàng', { customer: { id: 21, name: 'Khác' } }, {}, true],
    ['cùng mã, B chưa rõ khách hàng', { customer: null }, {}, false],
    ['B không có mã', NO_CODE, {}, false],
    ['A không có mã', {}, NO_CODE, false],
    ['không còn bản của A', OTHER_INCIDENT, null, false],
    [
      'B được sửa tay về mã của A',
      { ...OTHER_INCIDENT, manual: makeManual({ reference_no: CODE }) },
      {},
      false,
    ],
    [
      'A được sửa tay về mã của B',
      OTHER_INCIDENT,
      { manual: makeManual({ reference_no: 'INC0000000002' }) },
      false,
    ],
    ['mã của B chỉ có ở bản máy đọc', { ...OTHER_INCIDENT, parsed: makeParsed() }, {}, false],
  ])('A bị ẩn, B đang mở, %s', (_label, b, a, isKept) => {
    const { queryClient, keys } = open(b, a);
    act(() => {
      purgeMailbox(
        queryClient,
        ME_ID,
        301,
        true,
        queryClient.getQueryData(mailboxKeys.detail(ME_ID, 301)),
      );
      expect(keys()).toEqual(sorted([...OTHER_USER, ...(isKept ? B_KEYS : [])]));
    });
  });

  it.each([
    ['không ai theo dõi', false],
    ['đang có màn theo dõi', true],
  ])('GET đã bị bỏ mà về muộn thì không ghi lại được (%s)', async (_label, isObserved) => {
    const queryClient = createTestQueryClient();
    // GET không nghe tín hiệu hủy, nên phản hồi vẫn về.
    const late = createDeferred<object>();
    const requestSpy = vi.spyOn(http, 'request').mockReturnValue(late.promise);
    const key = mailboxKeys.queue(ME_ID, SHOWN);
    queryClient.setQueryData(key, { items: [], total: 9 });
    const session = createFakeSession({ me: makeMe({ id: ME_ID, permissions: ['email.handle'] }) });
    const hook = isObserved
      ? renderHook(() => useListEmailQueue(SHOWN), { wrapper: session.createWrapper(queryClient) })
      : null;
    const fetching = isObserved
      ? Promise.resolve()
      : queryClient
          .fetchQuery({ queryKey: key, queryFn: () => late.promise })
          .catch(() => undefined);
    expect(queryClient.getQueryState(key)?.fetchStatus).toBe('fetching');
    act(() => purgeMailbox(queryClient, ME_ID, 1, true, undefined));
    await act(async () => {
      late.resolve({ items: [], total: 9 });
      await fetching;
    });
    await settle();
    expect(queryClient.getQueryData(key) === undefined).toBe(true);
    expect(requestSpy.mock.calls.length).toBe(isObserved ? 1 : 0);
    if (hook !== null) {
      expect([hook.result.current.isPending, hook.result.current.fetchStatus]).toEqual([
        true,
        'idle',
      ]);
      requestSpy.mockResolvedValue({ items: [], total: 8 });
      act(() => void queryClient.invalidateQueries({ queryKey: ['mailbox'] }));
      await waitForSafe(() => hook.result.current.data?.total === 8, 'Phải theo lần làm mới');
      expect(requestSpy.mock.calls.length).toBe(2);
    }
  });
});

it('thư còn thấy: GET chi tiết gửi trước lệnh ghi mà về muộn thì không đè bản vừa ghi', async () => {
  const queryClient = createTestQueryClient();
  const late = createDeferred<EmailDetailDto>();
  vi.spyOn(http, 'request').mockReturnValue(late.promise);
  const key = mailboxKeys.detail(ME_ID, 301);
  const session = createFakeSession({ me: makeMe({ id: ME_ID, permissions: ['email.handle'] }) });
  const hook = renderHook(() => useEmailMessage(301), {
    wrapper: session.createWrapper(queryClient),
  });
  act(() => {
    purgeMailbox(
      queryClient,
      ME_ID,
      301,
      false,
      queryClient.getQueryData(mailboxKeys.detail(ME_ID, 301)),
    );
    queryClient.setQueryData(key, makeEmail({ version: 4 }));
  });
  late.resolve(makeEmail({ version: 3 }));
  await settle();
  expect(hook.result.current.data?.version).toBe(4);
  vi.restoreAllMocks();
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
const QUEUE_KEY = mailboxKeys.queue(ME_ID, { handled: false, page: 1, page_size: 50 });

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
      const { scope, handle, other, marks, refreshSession, queryClient, isInCache, isInvalidated } =
        setup();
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
        lockId: 'mailbox-email:301',
        cancelKeys: [['mailbox']],
        invalidateKeys: [['mailbox'], ['audit']],
        refreshSession: 'never',
        expectedScope: scope,
        userId: ME_ID,
      });
      expectNoMarks(marks());
      expect(refreshSession).not.toHaveBeenCalled();
      expectSafe(
        !isInCache(SOURCE_KEY) && !isInCache(QUEUE_KEY),
        'Danh sách và thư gốc không ai xem phải ra khỏi cache',
      );
      expectSafeEqual(
        queryClient.getQueryData(DETAIL_KEY),
        makeEmail(),
        'Chi tiết phải là bản máy chủ vừa trả',
      );
      // Bản đó không phải GET mới, nên khóa vẫn chờ.
      expect(isInvalidated(DETAIL_KEY)).toBe(true);
      expect([handle().syncState.phase, other().syncState.phase]).toEqual([
        'awaiting_reload',
        'idle',
      ]);
      act(() => handle().acknowledgeReload(scope));
      expect(handle().syncState.phase).toBe('idle');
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

  it('dấu máy bị thu hồi chỉ tới đúng người, đúng thế hệ, đúng máy, đúng mốc, và mất khi dọn kho', () => {
    const since = currentMarkSeq();
    const watch = (userId: number, scope: number, equipmentId: number | null, seq = since) => {
      const hook = renderHook(() => useIsEquipmentRevoked(userId, scope, equipmentId, seq));
      return () => hook.result.current;
    };
    const own = watch(ME_ID, 1, 101);
    const others = [
      watch(ME_ID + 1, 1, 101),
      watch(ME_ID, 2, 101),
      watch(ME_ID, 1, 102),
      watch(ME_ID, 1, null),
      // Chọn sau khi có dấu, nên là máy vừa được máy chủ trả lại.
      watch(ME_ID, 1, 101, since + 1),
    ];
    act(() => markEquipmentRevoked(ME_ID, 1, 101));
    expect([own(), ...others.map((read) => read())]).toEqual([true, ...others.map(() => false)]);
    act(() => clearMailMarks());
    expect(own()).toBe(false);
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
    'T06-04: $name đang chờ thì cả ba lệnh của thư đó bị khóa, thư khác thì không',
    async ({ run }) => {
      const held = createDeferred<EmailActionResultDto>();
      const requestSpy = vi.spyOn(http, 'request').mockReturnValue(held.promise);
      const { scope, handle, other } = setup();
      const first = run(handle(), scope);
      const seconds = await act(() =>
        Promise.all(COMMANDS.map((command) => command.run(handle(), scope))),
      );
      expect(seconds.map(({ status }) => status)).toEqual(['busy', 'busy', 'busy']);
      expect(requestSpy.mock.calls.length).toBe(1);
      expect(other().syncState.phase).toBe('idle');
      held.resolve({ email: makeEmail() });
      expect((await act(() => first)).status).toBe('succeeded');
    },
  );
});

describe('useListEmailQueue (EM-02)', () => {
  afterEach(() => vi.restoreAllMocks());

  const query = { handled: true, reason: 'NHIEU_THIET_BI', page: 2, page_size: 50 } as const;
  const read = (permissions: Permission[]) => {
    const requestSpy = vi.spyOn(http, 'request').mockResolvedValue({ items: [], total: 0 });
    const queryClient = createTestQueryClient();
    const session = createFakeSession({ me: makeMe({ id: ME_ID, permissions }) });
    const hook = renderHook(() => useListEmailQueue(query), {
      wrapper: session.createWrapper(queryClient),
    });
    return { requestSpy, queryClient, hook };
  };

  it('có quyền thì gửi đúng địa chỉ, tham số và lưu đúng khóa', async () => {
    const { requestSpy, queryClient, hook } = read(['email.handle']);
    await waitForSafe(() => hook.result.current.isSuccess, 'Phải tải xong');
    expectSafeEqual(
      requestSpy.mock.calls.map(([method, path, opts]) => [method, path, opts?.query]),
      [['GET', '/emails/queue', { ...query, q: undefined }]],
      'GET phải đúng địa chỉ và tham số',
    );
    expect(queryClient.getQueryData(['mailbox', 'queue', ME_ID, query]) !== undefined).toBe(true);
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

  it('[Hồi quy] truy vấn không khai refetchInterval thì chỉ đọc một lần', async () => {
    const { sent } = await runForThreeMinutes(() => useListEmailMessages());
    expect(sent).toEqual(['GET /emails']);
  });
});
