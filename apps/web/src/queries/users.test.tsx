import type { CreateUserInput, RoleDto, UpdateUserInput, UserDto } from '@vpm/shared';
import type { QueryClient } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { createDeferred } from '../../test/helpers/deferred';
import { expectK7Invalidated, expectK7Untouched, seedK7Cache } from '../../test/helpers/k7';
import { createTestQueryClient } from '../../test/helpers/query';
import '../../test/helpers/safe-dom';
import { createFakeSession, makeMe } from '../../test/helpers/session';
import { http } from '../api/http';
import { useGetCustomer } from './customers';
import { rolesKeys, useListRoles } from './roles';
import * as scopedWrites from './scoped-write';
import { clearScopedWriteState } from './scoped-write';
import { useGetUser, usersKeys, useUserMutations } from './users';

// Kỳ vọng viết thẳng, không nhập hằng của sản phẩm.
const EXPECTED_LOCK_ID = 'users';
const EXPECTED_CANCEL_KEYS = [
  ['org', 'listUsers'],
  ['org', 'getUser'],
  ['org', 'listCandidates'],
  ['teams'],
];
const EXPECTED_INVALIDATION_KEYS = [
  ['org', 'listUsers'],
  ['org', 'getUser'],
  ['org', 'listCandidates'],
  ['teams'],
  ['roles'],
  ['audit'],
];

const ME_ID = 5;
const TEMP_VALUE = 'tam-hook-8a';

function makeUser(overrides: Partial<UserDto> = {}): UserDto {
  return {
    id: 7,
    username: 'ktv.mau',
    full_name: 'KTV Mẫu',
    email: null,
    phone: null,
    locale: 'vi',
    must_change_password: true,
    locked: false,
    all_stations: false,
    team_id: null,
    customer_id: null,
    last_login_at: null,
    roles: ['ENG'],
    station_ids: [10],
    branch_ids: [],
    version: 1,
    created_at: '2026-12-20T08:00:00Z',
    updated_at: '2026-12-20T08:00:00Z',
    ...overrides,
  };
}

const CREATE_INPUT: CreateUserInput = {
  username: 'ktv.mau',
  full_name: 'KTV Mẫu',
  email: null,
  phone: null,
  customer_id: null,
  locale: 'vi',
  role_codes: ['ENG'],
  station_ids: [10],
  all_stations: false,
};

const UPDATE_INPUT: UpdateUserInput = {
  full_name: 'KTV Mẫu',
  email: null,
  phone: null,
  customer_id: null,
  locale: 'vi',
  role_codes: ['ENG'],
  station_ids: [10],
  all_stations: false,
  locked: false,
  base_version: 1,
};

function sameKeys(
  actual: readonly (readonly unknown[])[],
  expected: readonly (readonly unknown[])[],
): boolean {
  return JSON.stringify(actual) === JSON.stringify(expected);
}

function setup(permissions: string[] = ['user.manage'], scopeGeneration = 4) {
  const refreshSession = vi.fn(() => Promise.resolve(makeMe({ id: ME_ID })));
  const session = createFakeSession({
    me: makeMe({ id: ME_ID, permissions: permissions }),
    scopeGeneration,
    refreshSession,
  });
  const queryClient = createTestQueryClient();
  const hook = renderHook(() => useUserMutations(), {
    wrapper: session.createWrapper(queryClient),
  });
  return { session, queryClient, hook, refreshSession };
}

function cacheContains(queryClient: QueryClient, value: string): boolean {
  const queries = queryClient
    .getQueryCache()
    .getAll()
    .map((query) => [query.queryKey, query.state]);
  const mutations = queryClient
    .getMutationCache()
    .getAll()
    .map((mutation) => [mutation.options.mutationKey, mutation.state]);
  return JSON.stringify([queries, mutations]).includes(value);
}

describe('queries/users, queries/roles, useGetCustomer (AD-01)', () => {
  beforeEach(() => {
    clearScopedWriteState();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearScopedWriteState();
  });

  it('08-W1.1: hook đọc mới chỉ gọi khi đủ quyền, có id, và ghi đúng khóa', async () => {
    const role: RoleDto = {
      id: 1,
      code: 'ENG',
      name_vi: 'KTV',
      name_en: 'Engineer',
      permissions: [],
      version: 1,
      created_at: '2026-12-20T08:00:00Z',
      updated_at: '2026-12-20T08:00:00Z',
    };
    const requestSpy = vi
      .spyOn(http, 'request')
      .mockImplementation((_method, path) =>
        Promise.resolve((path === '/roles' ? [role] : { id: 7 }) as never),
      );
    const useAll = (id: number | null) => {
      useListRoles();
      useGetUser(id);
      useGetCustomer(id);
    };

    const denied = createFakeSession({ me: makeMe({ id: ME_ID, permissions: ['audit.view'] }) });
    const deniedHook = renderHook(() => useAll(7), {
      wrapper: denied.createWrapper(createTestQueryClient()),
    });
    expect(requestSpy).toHaveBeenCalledTimes(0);
    deniedHook.unmount();

    const allowed = createFakeSession({
      me: makeMe({ id: ME_ID, permissions: ['role.manage', 'user.manage', 'customer.view'] }),
    });
    const queryClient = createTestQueryClient();
    const hook = renderHook<void, { id: number | null }>(({ id }) => useAll(id), {
      wrapper: allowed.createWrapper(queryClient),
      initialProps: { id: null },
    });
    await waitFor(() => expect(requestSpy).toHaveBeenCalledTimes(1));
    expect(requestSpy.mock.calls[0]?.[1]).toBe('/roles');
    hook.rerender({ id: 7 });
    await waitFor(() => {
      expectSafe(
        queryClient.getQueryState(['roles', 'listRoles', ME_ID])?.status === 'success' &&
          queryClient.getQueryState(['org', 'getUser', ME_ID, 7])?.status === 'success' &&
          queryClient.getQueryState(['customers', 'getCustomer', ME_ID, 7])?.status === 'success',
        'Ba nguồn phải ghi đúng khóa cache',
      );
    });
    expect(
      requestSpy.mock.calls
        .map((call) => call[1])
        .sort()
        .join(' '),
    ).toBe('/customers/7 /roles /users/7');
    expectSafe(
      sameKeys(
        [rolesKeys.listRoles(ME_ID), usersKeys.getUser(ME_ID, 7)],
        [
          ['roles', 'listRoles', 5],
          ['org', 'getUser', 5, 7],
        ],
      ),
      'Hàm dựng khóa phải đúng',
    );
  });

  it('08-W1.2: create, update, resetPassword truyền đúng khóa, quyền, thế hệ và chính sách đọc phiên', async () => {
    const coreSpy = vi.spyOn(scopedWrites, 'runScopedWrite');
    vi.spyOn(http, 'request').mockImplementation((method, path) =>
      Promise.resolve(
        (method === 'PUT'
          ? makeUser()
          : path.endsWith('/reset-password')
            ? { temp_password: TEMP_VALUE }
            : { user: makeUser(), temp_password: TEMP_VALUE }) as never,
      ),
    );

    for (const kind of ['create', 'update', 'reset'] as const) {
      for (const permitted of [true, false]) {
        clearScopedWriteState();
        coreSpy.mockClear();
        const { hook } = setup(permitted ? ['user.manage'] : ['role.manage']);
        const handle = hook.result.current;
        await act(async () => {
          if (kind === 'create') {
            await handle.create({
              input: CREATE_INPUT,
              expectedScope: 4,
              onTempPassword: () => {},
            });
          } else if (kind === 'update') {
            await handle.update({ id: 7, input: UPDATE_INPUT, expectedScope: 4 });
          } else {
            await handle.resetPassword({ id: 7, expectedScope: 4, onTempPassword: () => {} });
          }
        });
        expect(coreSpy).toHaveBeenCalledTimes(1);
        const opts = coreSpy.mock.calls[0]![1];
        expect(opts.ready).toBe(permitted);
        expect(opts.userId).toBe(ME_ID);
        expect(opts.expectedScope).toBe(4);
        expect(opts.lockId).toBe(EXPECTED_LOCK_ID);
        expectSafe(sameKeys(opts.cancelKeys, EXPECTED_CANCEL_KEYS), 'Khóa hủy phải đúng');
        expectSafe(
          sameKeys(opts.invalidateKeys, EXPECTED_INVALIDATION_KEYS),
          'Khóa làm mới phải đúng',
        );
        if (kind === 'update') {
          expectSafe(
            typeof opts.refreshSession === 'function' && !opts.refreshSession(undefined),
            'Sửa người khác không đọc lại phiên',
          );
        } else {
          expect(opts.refreshSession).toBe('never');
        }
        hook.unmount();
      }
    }
  });

  it('08-W1.3: ghi thành công làm mới đủ khóa K7 liên quan, không đụng khóa khác', async () => {
    vi.spyOn(http, 'request').mockResolvedValue(makeUser());
    const { hook, queryClient, refreshSession } = setup();
    const [stations, candidates, users, user, teams, equipment, sla, audit] = seedK7Cache(
      queryClient,
      ME_ID,
    );
    await act(async () => {
      const result = await hook.result.current.update({
        id: 7,
        input: UPDATE_INPUT,
        expectedScope: 4,
      });
      expect(result.status).toBe('succeeded');
    });
    expectK7Invalidated(
      queryClient,
      [candidates!, users!, user!, teams!, audit!],
      'Khóa liên quan người dùng phải được làm mới',
    );
    expectK7Untouched(
      queryClient,
      [stations!, equipment!, sla!],
      'Khóa không liên quan phải giữ nguyên',
    );
    expect(refreshSession).toHaveBeenCalledTimes(0);
  });

  it('08-W1.4: sửa chính mình đọc lại phiên đúng một lần, lỗi /me thì chỉ thử lại phiên', async () => {
    const requestSpy = vi.spyOn(http, 'request').mockResolvedValue(makeUser({ id: ME_ID }));
    const { hook, refreshSession } = setup();
    refreshSession.mockRejectedValueOnce(new Error('me'));
    await act(async () => {
      const result = await hook.result.current.update({
        id: ME_ID,
        input: UPDATE_INPUT,
        expectedScope: 4,
      });
      expect(result.status).toBe('session_refresh_failed');
    });
    expect(refreshSession).toHaveBeenCalledTimes(1);
    expect(hook.result.current.syncState.phase).toBe('session_refresh_failed');
    await act(async () => {
      const retried = await hook.result.current.retrySessionRefresh(4);
      expect(retried.status).toBe('succeeded');
    });
    expect(refreshSession).toHaveBeenCalledTimes(2);
    expect(requestSpy).toHaveBeenCalledTimes(1);
    expect(hook.result.current.syncState.phase).toBe('awaiting_reload');
    act(() => hook.result.current.acknowledgeReload(4));
    expect(hook.result.current.syncState.phase).toBe('idle');
  });

  it('08-W1.5: đổi thế hệ sau khi lõi trả thành công thì hook trả stale, không kèm dữ liệu', async () => {
    const { hook, session } = setup();
    const coreSpy = vi.spyOn(scopedWrites, 'runScopedWrite');
    const handle = hook.result.current;
    const runs = [
      () => handle.create({ input: CREATE_INPUT, expectedScope: 4, onTempPassword: () => {} }),
      () => handle.update({ id: 7, input: UPDATE_INPUT, expectedScope: 4 }),
      () => handle.resetPassword({ id: 7, expectedScope: 4, onTempPassword: () => {} }),
    ];
    for (const run of runs) {
      session.setScopeGeneration(4);
      coreSpy.mockImplementationOnce(() => {
        session.setScopeGeneration(5);
        return Promise.resolve({
          status: 'succeeded',
          data: {} as never,
          writeCompletedAt: 1,
        });
      });
      const result = await run();
      expectSafe(result.status === 'stale' && !('data' in result), 'Phải trả stale trơn');
    }
  });

  it('08-15.1: mật khẩu tạm chỉ đi qua callback, không có trong kết quả hook, cache hay trạng thái ghi', async () => {
    vi.spyOn(http, 'request').mockImplementation((_method, path) =>
      Promise.resolve(
        (path.endsWith('/reset-password')
          ? { temp_password: TEMP_VALUE }
          : { user: makeUser(), temp_password: TEMP_VALUE }) as never,
      ),
    );
    for (const kind of ['create', 'reset'] as const) {
      clearScopedWriteState();
      const { hook, queryClient } = setup();
      seedK7Cache(queryClient, ME_ID);
      const box: { value: string | null } = { value: null };
      const onTempPassword = (value: string) => {
        box.value = value;
      };
      let serialized = '';
      await act(async () => {
        const result =
          kind === 'create'
            ? await hook.result.current.create({
                input: CREATE_INPUT,
                expectedScope: 4,
                onTempPassword,
              })
            : await hook.result.current.resetPassword({
                id: 7,
                expectedScope: 4,
                onTempPassword,
              });
        expect(result.status).toBe('succeeded');
        serialized = JSON.stringify(result);
      });
      expectSafe(box.value === TEMP_VALUE, 'Callback phải nhận mật khẩu tạm');
      expectSafe(!serialized.includes(TEMP_VALUE), 'Kết quả hook không được chứa mật khẩu tạm');
      expectSafe(!cacheContains(queryClient, TEMP_VALUE), 'Cache không được chứa mật khẩu tạm');
      expectSafe(
        !JSON.stringify(hook.result.current.syncState).includes(TEMP_VALUE),
        'Trạng thái ghi không được chứa mật khẩu tạm',
      );
      hook.unmount();
    }
  });

  it.each(['create', 'reset'] as const)(
    '08-15.2: đổi thế hệ khi phản hồi %s đang chờ thì không giao mật khẩu tạm',
    async (kind) => {
      const pending = createDeferred<unknown>();
      vi.spyOn(http, 'request').mockImplementation(() => pending.promise);
      const { hook, session } = setup();
      const onTempPassword = vi.fn();
      const run =
        kind === 'create'
          ? hook.result.current.create({ input: CREATE_INPUT, expectedScope: 4, onTempPassword })
          : hook.result.current.resetPassword({ id: 7, expectedScope: 4, onTempPassword });
      session.bumpScopeGeneration();
      pending.resolve({ user: makeUser(), temp_password: TEMP_VALUE });
      const result = await act(async () => run);
      expect(result.status).toBe('stale');
      expectSafe(onTempPassword.mock.calls.length === 0, 'Không được giao mật khẩu của phạm vi cũ');
    },
  );

  it.each(['create', 'update', 'reset'] as const)(
    '08-W1.6: %s truyền đúng thế hệ nhận vào, không lấy thế hệ lúc dựng, thế hệ cũ thì 0 HTTP',
    async (kind) => {
      const coreSpy = vi.spyOn(scopedWrites, 'runScopedWrite');
      const requestSpy = vi.spyOn(http, 'request').mockResolvedValue(makeUser());
      const { hook } = setup();
      const handle = hook.result.current;
      const result = await act(async () => {
        if (kind === 'create') {
          return handle.create({ input: CREATE_INPUT, expectedScope: 3, onTempPassword: () => {} });
        }
        if (kind === 'update') {
          return handle.update({ id: 7, input: UPDATE_INPUT, expectedScope: 3 });
        }
        return handle.resetPassword({ id: 7, expectedScope: 3, onTempPassword: () => {} });
      });
      expect(coreSpy.mock.calls[0]?.[1].expectedScope).toBe(3);
      expect(result.status).toBe('stale');
      expect(requestSpy).toHaveBeenCalledTimes(0);
    },
  );

  it('08-W1.7: thử lại phiên truyền đúng thế hệ, đổi thế hệ sau khi lõi xong thì trả stale', async () => {
    const { hook, session } = setup();
    const coreSpy = vi.spyOn(scopedWrites, 'retryScopedSessionRefresh');
    coreSpy.mockImplementationOnce(() => {
      session.setScopeGeneration(5);
      return Promise.resolve({ status: 'succeeded' });
    });
    const result = await hook.result.current.retrySessionRefresh(4);
    expect(coreSpy.mock.calls[0]?.[1].expectedScope).toBe(4);
    expect(result.status).toBe('stale');
    await hook.result.current.retrySessionRefresh(3);
    expect(coreSpy.mock.calls[1]?.[1].expectedScope).toBe(3);
  });
});
