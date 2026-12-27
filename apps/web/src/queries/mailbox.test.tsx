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
  useListEmailQueue,
  type EmailActionsHandle,
} from './mailbox';
import * as scopedWrites from './scoped-write';
import { clearScopedWriteState } from './scoped-write';

describe('dropEmail', () => {
  it('T05-04b: xóa cả chi tiết và thư gốc của đúng một thư, phản hồi muộn không vào lại cache', async () => {
    const queryClient = createTestQueryClient();
    const late = createDeferred<string>();
    queryClient.setQueryData(mailboxKeys.detail(5, 1), 'chi tiết');
    queryClient.setQueryData(mailboxKeys.source(5, 1), 'bản cũ');
    queryClient.setQueryData(mailboxKeys.detail(5, 2), 'thư khác');
    queryClient.setQueryData(mailboxKeys.source(5, 2), 'thư khác');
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

function setup(permissions: Permission[] = ['email.handle']) {
  const refreshSession = vi.fn(() => Promise.resolve(null));
  const session = createFakeSession({
    me: makeMe({ id: ME_ID, roles: ['QL_MAU'], permissions }),
    scopeGeneration: 4,
    refreshSession,
  });
  const queryClient = createTestQueryClient();
  for (const key of [DETAIL_KEY, SOURCE_KEY, QUEUE_KEY]) queryClient.setQueryData(key, 'có sẵn');
  const onHidden = vi.fn<(id: number) => void>();
  const hook = renderHook(
    () => [useEmailActions(301, { onHidden }), useEmailActions(302, { onHidden })] as const,
    { wrapper: session.createWrapper(queryClient) },
  );
  return {
    session,
    queryClient,
    onHidden,
    refreshSession,
    handle: () => hook.result.current[0],
    other: () => hook.result.current[1],
    isInCache: (key: readonly unknown[]) => queryClient.getQueryData(key) !== undefined,
    isInvalidated: (key: readonly unknown[]) => queryClient.getQueryState(key)?.isInvalidated,
  };
}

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
      const { handle, other, onHidden, refreshSession, isInCache } = setup();
      const result = await act(() => run(handle(), 4));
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
        expectedScope: 4,
        userId: ME_ID,
      });
      expect(onHidden).not.toHaveBeenCalled();
      expect(refreshSession).not.toHaveBeenCalled();
      expectSafe(isInCache(DETAIL_KEY) && isInCache(SOURCE_KEY), 'Thư còn thấy thì cache phải còn');
      expect([handle().syncState.phase, other().syncState.phase]).toEqual([
        'awaiting_reload',
        'idle',
      ]);
      act(() => handle().acknowledgeReload(4));
      expect(handle().syncState.phase).toBe('idle');
    },
  );

  it.each(COMMANDS)('thiếu email.handle thì lệnh $name trả stale, 0 HTTP', async ({ run }) => {
    const requestSpy = reply({ email: null });
    const { handle } = setup(['customer.view']);
    expect((await act(() => run(handle(), 4))).status).toBe('stale');
    expectSafe(requestSpy.mock.calls.length === 0, 'Thiếu quyền thì không được gửi');
  });

  it.each(COMMANDS)(
    'T06-15: lệnh $name trả email null thì báo ẩn và xóa cache trước khi lõi đổi pha khóa',
    async ({ run }) => {
      reply({ email: null });
      const { handle, onHidden, isInCache, isInvalidated } = setup();
      const seen: unknown[] = [];
      onHidden.mockImplementation((id) => {
        seen.push([id, handle().syncState.phase, isInCache(DETAIL_KEY)]);
      });
      expect((await act(() => run(handle(), 4))).status).toBe('succeeded');
      expect(seen).toEqual([[301, 'writing', true]]);
      expectSafe(
        !isInCache(DETAIL_KEY) && !isInCache(SOURCE_KEY),
        'Chi tiết và thư gốc phải ra khỏi cache',
      );
      expect(isInvalidated(QUEUE_KEY)).toBe(true);
    },
  );

  it.each(COMMANDS.flatMap((command) => [403, 404].map((status) => ({ ...command, status }))))(
    'T06-16: lệnh $name nhận $status thì báo ẩn, xóa cache, làm mới danh sách',
    async ({ run, status }) => {
      vi.spyOn(http, 'request').mockRejectedValue(apiError(status, 'NOT_FOUND'));
      const { handle, onHidden, isInCache, isInvalidated } = setup();
      expect((await act(() => run(handle(), 4))).status).toBe('error');
      expect(onHidden.mock.calls).toEqual([[301]]);
      expectSafe(
        !isInCache(DETAIL_KEY) && !isInCache(SOURCE_KEY),
        'Chi tiết và thư gốc phải ra khỏi cache',
      );
      expect(isInvalidated(QUEUE_KEY)).toBe(true);
      expect(handle().syncState.phase).toBe('idle');
    },
  );

  it.each([
    [409, 'STALE_VERSION', true],
    [422, 'EMAIL_STATE_NOT_ALLOWED', true],
    [422, 'EMAIL_TEMPLATE_OFF', true],
    [422, 'EMAIL_EQUIPMENT_INVALID', false],
    [429, 'RATE_LIMITED', false],
    [503, 'EMAIL_PROCESS_FAILED', false],
  ])(
    'T06-07: lệnh ghi lỗi %i %s thì cache còn, danh sách giữ nguyên, làm cũ chi tiết là %s',
    async (status, code, isOutdated) => {
      vi.spyOn(http, 'request').mockRejectedValue(apiError(status, code));
      const { handle, onHidden, isInCache, isInvalidated } = setup();
      expect((await act(() => handle().reprocess({ expectedScope: 4 }))).status).toBe('error');
      expect(onHidden).not.toHaveBeenCalled();
      expectSafe(isInCache(DETAIL_KEY) && isInCache(SOURCE_KEY), 'Cache phải còn');
      expect([isInvalidated(DETAIL_KEY), isInvalidated(QUEUE_KEY)]).toEqual([isOutdated, false]);
    },
  );

  it.each<[string, () => EmailActionResultDto | Promise<EmailActionResultDto>]>([
    ['thành công, thư còn thấy', () => ({ email: makeEmail() })],
    ['thành công, thư rời phạm vi', () => ({ email: null })],
    ['409', () => Promise.reject(apiError(409, 'STALE_VERSION'))],
    ['404', () => Promise.reject(apiError(404, 'NOT_FOUND'))],
  ])(
    'T06-03: đổi thế hệ khi lệnh đang chờ rồi %s thì stale trơn, không báo ẩn, không đụng cache',
    async (_name, settleWith) => {
      const held = createDeferred<void>();
      vi.spyOn(http, 'request').mockReturnValue(held.promise.then(settleWith));
      const { handle, session, onHidden, isInCache, isInvalidated } = setup();
      const pending = handle().reprocess({ expectedScope: 4 });
      session.bumpScopeGeneration();
      held.resolve();
      const result = await act(() => pending);
      expect(Object.keys(result)).toEqual(['status']);
      expect(result.status).toBe('stale');
      expect(onHidden).not.toHaveBeenCalled();
      expectSafe(isInCache(DETAIL_KEY) && isInCache(SOURCE_KEY), 'Cache của phiên mới phải còn');
      expect(isInvalidated(QUEUE_KEY)).toBe(false);
    },
  );

  it.each(COMMANDS)(
    'T06-03: đổi thế hệ sau khi lõi trả thành công thì lệnh $name trả stale trơn',
    async ({ run }) => {
      const { handle, session } = setup();
      vi.spyOn(scopedWrites, 'runScopedWrite').mockImplementationOnce(() => {
        session.setScopeGeneration(5);
        return Promise.resolve({ status: 'succeeded', data: {} as never, writeCompletedAt: 1 });
      });
      expect(Object.keys(await run(handle(), 4))).toEqual(['status']);
    },
  );

  it.each(COMMANDS)(
    'T06-04: $name đang chờ thì cả ba lệnh của thư đó bị khóa, thư khác thì không',
    async ({ run }) => {
      const held = createDeferred<EmailActionResultDto>();
      const requestSpy = vi.spyOn(http, 'request').mockReturnValue(held.promise);
      const { handle, other } = setup();
      const first = run(handle(), 4);
      const seconds = await act(() =>
        Promise.all(COMMANDS.map((command) => command.run(handle(), 4))),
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
