import type { UseQueryResult } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { Permission } from '@vpm/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { canonicalJson } from '../../test/helpers/customers';
import { createDeferred } from '../../test/helpers/deferred';
import { makeTemplate, ME_ID, UNCHANGED_INPUT } from '../../test/helpers/email-templates';
import { expectK7Invalidated, expectK7Untouched, seedK7Cache } from '../../test/helpers/k7';
import { createTestQueryClient } from '../../test/helpers/query';
import { waitForSafe } from '../../test/helpers/safe-dom';
import { createFakeSession, makeMe } from '../../test/helpers/session';
import { http } from '../api/http';
import {
  useEmailTemplate,
  useEmailTemplateMutations,
  useListEmailTemplates,
  type EmailTemplateMutationsHandle,
} from './email-templates';
import * as scopedWrites from './scoped-write';
import { clearScopedWriteState } from './scoped-write';

interface Command {
  name: string;
  method: string;
  path: string;
  body: object;
  run: (handle: EmailTemplateMutationsHandle, expectedScope: number) => Promise<{ status: string }>;
}

const MODE_INPUT = { base_version: 3, mode: 'OFF' } as const;
const RANGE = { from: '2026-12-01', to: '2026-12-27' };

const COMMANDS: Command[] = [
  {
    name: 'lưu mẫu',
    method: 'PUT',
    path: '/emails/templates/7',
    body: UNCHANGED_INPUT,
    run: (handle, expectedScope) => handle.update({ input: UNCHANGED_INPUT, expectedScope }),
  },
  {
    name: 'đổi chế độ',
    method: 'PUT',
    path: '/emails/templates/7/mode',
    body: MODE_INPUT,
    run: (handle, expectedScope) => handle.setMode({ input: MODE_INPUT, expectedScope }),
  },
  {
    name: 'chạy lại thư',
    method: 'POST',
    path: '/emails/templates/7/reprocess',
    body: RANGE,
    run: (handle, expectedScope) => handle.reprocess({ input: RANGE, expectedScope }),
  },
];

/** Hai hook đọc, kèm khóa cache phải dùng. */
const READS = [
  {
    name: 'danh sách mẫu',
    path: '/emails/templates',
    key: ['emailTemplates', 'list', ME_ID],
    useRead: (): UseQueryResult<unknown, Error> => useListEmailTemplates(),
  },
  {
    name: 'chi tiết mẫu',
    path: '/emails/templates/7',
    key: ['emailTemplates', 'detail', ME_ID, 7],
    useRead: (): UseQueryResult<unknown, Error> => useEmailTemplate(7),
  },
] as const;

function createEnv(permissions: Permission[] = ['email_template.manage']) {
  const session = createFakeSession({
    me: makeMe({ id: ME_ID, roles: ['QL_MAU'], permissions }),
    scopeGeneration: 4,
  });
  const queryClient = createTestQueryClient();
  return { session, queryClient, wrapper: session.createWrapper(queryClient) };
}

function setup(permissions?: Permission[]) {
  const env = createEnv(permissions);
  const hook = renderHook(() => [useEmailTemplateMutations(7), useEmailTemplateMutations(8)], {
    wrapper: env.wrapper,
  });
  return { ...env, handle: () => hook.result.current[0]!, other: () => hook.result.current[1]! };
}

const mockHttp = () => vi.spyOn(http, 'request').mockResolvedValue(makeTemplate());

describe('queries/email-templates (EM-04)', () => {
  beforeEach(() => clearScopedWriteState());
  afterEach(() => {
    vi.restoreAllMocks();
    clearScopedWriteState();
  });

  it.each(READS)('T07-01: thiếu email_template.manage thì 0 GET $name', async ({ useRead }) => {
    const requestSpy = mockHttp();
    renderHook(useRead, { wrapper: createEnv(['email.handle', 'customer.view']).wrapper });
    await act(() => Promise.resolve());
    expectSafe(requestSpy.mock.calls.length === 0, 'Thiếu quyền thì không được đọc');
  });

  it.each(READS)(
    'T07-01: chỉ có email_template.manage thì đọc được $name, đúng địa chỉ và khóa',
    async ({ useRead, path, key }) => {
      const requestSpy = mockHttp();
      const { wrapper, queryClient } = createEnv();
      const hook = renderHook(useRead, { wrapper });
      await waitForSafe(() => hook.result.current.isSuccess, 'Phải tải xong');
      expect(requestSpy.mock.calls.map(([method, url]) => [method, url])).toEqual([['GET', path]]);
      expectSafe(queryClient.getQueryData(key) !== undefined, 'Phải lưu đúng khóa');
    },
  );

  it.each(READS)(
    'T07-07 [Hồi quy]: đổi thế hệ khi GET $name đang chờ thì bỏ kết quả',
    async ({ useRead, key }) => {
      const held = createDeferred<unknown>();
      vi.spyOn(http, 'request').mockReturnValue(held.promise);
      const { session, wrapper, queryClient } = createEnv();
      const hook = renderHook(useRead, { wrapper });
      await waitForSafe(() => hook.result.current.fetchStatus === 'fetching', 'GET phải đang chờ');
      session.bumpScopeGeneration();
      await act(async () => {
        held.resolve(makeTemplate());
        await Promise.resolve();
      });
      await waitForSafe(() => hook.result.current.fetchStatus === 'idle', 'GET cũ phải kết thúc');
      expectSafe(queryClient.getQueryData(key) === undefined, 'Cache không được có dữ liệu cũ');
    },
  );

  it.each(COMMANDS)(
    'T07-02: lệnh $name gửi đúng một yêu cầu, đúng địa chỉ và thân',
    async ({ method, path, body, run }) => {
      const requestSpy = mockHttp();
      const { handle } = setup();
      const result = await act(() => run(handle(), 4));
      expect(result.status).toBe('succeeded');
      expect(requestSpy.mock.calls.map((call) => call.slice(0, 2))).toEqual([[method, path]]);
      expectSafe(
        canonicalJson(requestSpy.mock.calls[0]![2]?.body) === canonicalJson(body),
        'Thân gửi phải đúng',
      );
    },
  );

  it.each(COMMANDS)('T07-01: thiếu quyền thì lệnh $name trả stale, 0 HTTP', async ({ run }) => {
    const requestSpy = mockHttp();
    const { handle } = setup(['email.handle']);
    expect((await act(() => run(handle(), 4))).status).toBe('stale');
    expectSafe(requestSpy.mock.calls.length === 0, 'Thiếu quyền thì không được gửi');
  });

  it.each(COMMANDS)(
    'T07-07: đổi thế hệ sau khi lõi trả thành công thì lệnh $name trả stale, không kèm dữ liệu',
    async ({ run }) => {
      const { handle, session } = setup();
      vi.spyOn(scopedWrites, 'runScopedWrite').mockImplementationOnce(() => {
        session.setScopeGeneration(5);
        return Promise.resolve({ status: 'succeeded', data: {} as never, writeCompletedAt: 1 });
      });
      const result = await run(handle(), 4);
      expectSafe(result.status === 'stale' && !('data' in result), 'Phải trả stale trơn');
    },
  );

  it.each(COMMANDS)(
    'T07-08: lệnh $name xong thì làm mới mẫu, hộp thư, nhật ký và không đụng khóa khác',
    async ({ run }) => {
      mockHttp();
      const { handle, queryClient } = setup();
      const seeded = seedK7Cache(queryClient, ME_ID);
      const audit = seeded.at(-1)!;
      const related = [
        ['emailTemplates', 'list', ME_ID],
        ['emailTemplates', 'detail', ME_ID, 7],
        ['mailbox', 'list', ME_ID, { page: 1, page_size: 50 }],
        ['mailbox', 'detail', ME_ID, 301],
      ];
      for (const key of related) queryClient.setQueryData(key, { seeded: true });
      expect((await act(() => run(handle(), 4))).status).toBe('succeeded');
      expectK7Invalidated(queryClient, [...related, audit], 'Khóa liên quan phải được làm mới');
      expectK7Untouched(queryClient, seeded.slice(0, -1), 'Khóa không liên quan phải giữ nguyên');
    },
  );

  it.each(COMMANDS)(
    'ba lệnh chung một khóa theo mẫu: $name đang chờ tải lại thì cả ba bị khóa, mẫu khác thì không',
    async ({ run }) => {
      const requestSpy = mockHttp();
      const { handle, other } = setup();
      await act(() => run(handle(), 4));
      expect(handle().syncState.phase).toBe('awaiting_reload');
      for (const command of COMMANDS) {
        expect((await act(() => command.run(handle(), 4))).status).toBe('busy');
      }
      expectSafe(requestSpy.mock.calls.length === 1, 'Đang khóa thì không được gửi thêm');
      expect(other().syncState.phase).toBe('idle');
      act(() => handle().acknowledgeReload(4));
      expect(handle().syncState.phase).toBe('idle');
    },
  );
});
