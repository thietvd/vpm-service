import { act, renderHook } from '@testing-library/react';
import type { EmailActionResultDto, Permission } from '@vpm/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { createDeferred } from '../../test/helpers/deferred';
import { apiError, makeEmail, ME_ID } from '../../test/helpers/mailbox';
import { createTestQueryClient } from '../../test/helpers/query';
import { waitForSafe } from '../../test/helpers/safe-dom';
import { expectSafeEqual } from '../../test/helpers/safe-expect';
import { createFakeSession, makeMe } from '../../test/helpers/session';
import { http } from '../api/http';
import {
  dropEmail,
  mailboxKeys,
  useEmailActions,
  useEmailMessage,
  useListEmailQueue,
  useMailMarks,
  type EmailActionsHandle,
} from './mailbox';
import * as scopedWrites from './scoped-write';
import { clearScopedWriteState } from './scoped-write';

describe('dropEmail', () => {
  afterEach(() => vi.restoreAllMocks());

  it('T05-04b: xóa chi tiết, thư gốc và mọi danh sách của người dùng, phản hồi muộn không vào lại cache', async () => {
    const queryClient = createTestQueryClient();
    const late = createDeferred<string>();
    queryClient.setQueryData(mailboxKeys.detail(5, 1), 'chi tiết');
    queryClient.setQueryData(mailboxKeys.source(5, 1), 'bản cũ');
    queryClient.setQueryData(mailboxKeys.detail(5, 2), 'thư khác');
    queryClient.setQueryData(mailboxKeys.source(5, 2), 'thư khác');
    const lists = [
      mailboxKeys.list(5, { page: 1, page_size: 50 }),
      mailboxKeys.list(5, { state: 'LOI', page: 2, page_size: 50 }),
      mailboxKeys.queue(5, { handled: true, page: 1, page_size: 50 }),
      mailboxKeys.queue(5, { handled: false, page: 1, page_size: 1 }),
    ];
    for (const key of lists) queryClient.setQueryData(key, 'danh sách');
    queryClient.setQueryData(mailboxKeys.queue(6, { page: 1 }), 'người khác');
    // GET không nghe tín hiệu hủy, nên phản hồi vẫn về sau khi đã xóa.
    const fetching = queryClient
      .fetchQuery({ queryKey: mailboxKeys.source(5, 1), queryFn: () => late.promise })
      .catch(() => undefined);

    await dropEmail(queryClient, 5, 1);
    late.resolve('phản hồi muộn');
    await fetching;

    const has = (queryKey: readonly unknown[]) =>
      queryClient.getQueryCache().find({ queryKey }) !== undefined;
    expectSafe(!has(mailboxKeys.detail(5, 1)), 'Chi tiết phải ra khỏi cache');
    expectSafe(!has(mailboxKeys.source(5, 1)), 'Thư gốc phải ra khỏi cache');
    expectSafe(
      has(mailboxKeys.detail(5, 2)) && has(mailboxKeys.source(5, 2)),
      'Thư khác phải còn nguyên',
    );
    expect(lists.filter(has).length).toBe(0);
    expectSafe(has(mailboxKeys.queue(6, { page: 1 })), 'Khóa của người khác phải còn');
  });

  it('danh sách đang hiện thì mất dữ liệu ngay và tự tải lại, phản hồi cũ không vào lại', async () => {
    const held = [createDeferred<object>(), createDeferred<object>()];
    const requestSpy = vi
      .spyOn(http, 'request')
      .mockImplementation(() => held[requestSpy.mock.calls.length - 1]!.promise);
    const queryClient = createTestQueryClient();
    const query = { handled: false, page: 1, page_size: 50 };
    queryClient.setQueryData(mailboxKeys.queue(ME_ID, query), { items: [], total: 9 });
    const session = createFakeSession({ me: makeMe({ id: ME_ID, permissions: ['email.handle'] }) });
    const hook = renderHook(() => useListEmailQueue(query), {
      wrapper: session.createWrapper(queryClient),
    });
    expect(hook.result.current.data?.total).toBe(9);
    await act(() => dropEmail(queryClient, ME_ID, 1));
    await waitForSafe(() => hook.result.current.data === undefined, 'Bản cũ phải mất ngay');
    expect([hook.result.current.data?.total, hook.result.current.isPending]).toEqual([
      undefined,
      true,
    ]);
    await act(async () => {
      held[0]!.resolve({ items: [], total: 9 });
      await held[0]!.promise;
    });
    expect(hook.result.current.data?.total).toBe(undefined);
    held[1]!.resolve({ items: [], total: 8 });
    await waitForSafe(() => hook.result.current.data?.total === 8, 'Phải theo lần tải lại');
    expect(requestSpy.mock.calls.length).toBe(2);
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
  return {
    scope,
    session,
    queryClient,
    wrapper,
    watchMarks,
    marks: watchMarks(),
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
        lockId: 'mailbox-email:301',
        cancelKeys: [['mailbox']],
        invalidateKeys: [['mailbox'], ['audit']],
        refreshSession: 'never',
        expectedScope: scope,
        userId: ME_ID,
      });
      expectNoMarks(marks());
      expect(refreshSession).not.toHaveBeenCalled();
      expectSafe(isInCache(DETAIL_KEY) && isInCache(SOURCE_KEY), 'Thư còn thấy thì cache phải còn');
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
    'T06-15: lệnh $name trả email null thì đánh dấu ẩn rồi xóa cache, trước khi lõi đổi pha khóa',
    async ({ run }) => {
      reply({ email: null });
      const { scope, handle, marks, watchMarks, isInCache, wrapper } = setup();
      const seen: unknown[] = [];
      renderHook(
        () => {
          const { hidden } = useMailMarks(ME_ID, scope, 301);
          if (hidden !== null) seen.push([handle().syncState.phase, isInCache(DETAIL_KEY)]);
        },
        { wrapper },
      );
      expect((await act(() => run(handle(), scope))).status).toBe('succeeded');
      expect(seen[0]).toEqual(['writing', true]);
      expect(marks().hidden?.error === null).toBe(true);
      expectNoMarks(watchMarks(302)());
      expectNoMarks(watchMarks(301, scope + 1)());
      expectSafe(
        ![DETAIL_KEY, SOURCE_KEY, QUEUE_KEY].some(isInCache),
        'Chi tiết, thư gốc và danh sách phải ra khỏi cache',
      );
    },
  );

  it.each(COMMANDS.flatMap((command) => [403, 404].map((status) => ({ ...command, status }))))(
    'T06-16: lệnh $name nhận $status thì đánh dấu ẩn kèm lỗi, xóa cache và danh sách',
    async ({ run, status }) => {
      const error = apiError(status, 'NOT_FOUND');
      vi.spyOn(http, 'request').mockRejectedValue(error);
      const { scope, handle, marks, watchMarks, isInCache } = setup();
      expect((await act(() => run(handle(), scope))).status).toBe('error');
      expect(marks().hidden?.error === error).toBe(true);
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
      const { scope, handle, marks, watchMarks, isInCache, isInvalidated } = setup();
      expect((await act(() => handle().reprocess({ expectedScope: scope }))).status).toBe('error');
      expect(marks().hidden === null).toBe(true);
      expectSafe(isInCache(DETAIL_KEY) && isInCache(SOURCE_KEY), 'Cache phải còn');
      expect([isInvalidated(DETAIL_KEY), isInvalidated(QUEUE_KEY)]).toEqual([isStale, false]);
      expect([marks().isOutdated, watchMarks()().isOutdated]).toEqual([isOutdated, isOutdated]);
      expect([watchMarks(302)().isOutdated, watchMarks(301, scope + 1)().isOutdated]).toEqual([
        false,
        false,
      ]);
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

  it('422 về khi GET đầu tiên của lượt mở mới còn chạy thì bỏ GET đó, đọc lại', async () => {
    const held = [createDeferred<object>(), createDeferred<object>()];
    let gets = 0;
    vi.spyOn(http, 'request').mockImplementation((method: string) =>
      method === 'GET'
        ? held[gets++]!.promise
        : Promise.reject(apiError(422, 'EMAIL_STATE_NOT_ALLOWED')),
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
  });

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
      const { scope, handle, session, marks, watchMarks, isInCache, isInvalidated } = setup();
      const pending = handle().reprocess({ expectedScope: scope });
      session.bumpScopeGeneration();
      held.resolve();
      const result = await act(() => pending);
      expectSafeEqual(result, { status: 'stale' }, 'Kết quả phải là stale, không kèm dữ liệu');
      expectNoMarks(marks());
      expectNoMarks(watchMarks(301, scope + 1)());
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
