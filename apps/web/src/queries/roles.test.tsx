import type { CreateRoleInput, RoleDto, UpdateRoleInput } from '@vpm/shared';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { createDeferred } from '../../test/helpers/deferred';
import { expectK7Invalidated, expectK7Untouched, seedK7Cache } from '../../test/helpers/k7';
import { createTestQueryClient } from '../../test/helpers/query';
import '../../test/helpers/safe-dom';
import { createFakeSession, makeMe } from '../../test/helpers/session';
import { http } from '../api/http';
import { useRoleMutations } from './roles';
import * as scopedWrites from './scoped-write';
import { clearScopedWriteState } from './scoped-write';

// Kỳ vọng viết thẳng, không nhập hằng của sản phẩm.
const EXPECTED_LOCK_ID = 'roles';
const EXPECTED_CANCEL_KEYS = [['roles']];
const EXPECTED_INVALIDATION_KEYS = [
  ['roles'],
  ['org', 'listUsers'],
  ['org', 'getUser'],
  ['org', 'listCandidates'],
  ['teams'],
  ['audit'],
];

const ME_ID = 5;
const ROLE: RoleDto = {
  id: 20,
  code: 'QL_KHO',
  name_vi: 'Quản lý kho',
  name_en: 'Warehouse manager',
  permissions: ['customer.view'],
  version: 1,
  created_at: '2026-12-20T08:00:00Z',
  updated_at: '2026-12-20T08:00:00Z',
};
const CREATE_INPUT: CreateRoleInput = {
  code: 'QL_KHO',
  name_vi: 'Quản lý kho',
  name_en: 'Warehouse manager',
  permissions: ['customer.view'],
};
const UPDATE_INPUT: UpdateRoleInput = {
  name_vi: 'Quản lý kho',
  name_en: 'Warehouse manager',
  permissions: [],
  base_version: 1,
};

function sameKeys(
  actual: readonly (readonly unknown[])[],
  expected: readonly (readonly unknown[])[],
): boolean {
  return JSON.stringify(actual) === JSON.stringify(expected);
}

function setup(permissions: string[] = ['role.manage'], roles: string[] = ['ADMIN', 'QL_PHU']) {
  const me = makeMe({ id: ME_ID, roles, permissions });
  const refreshSession = vi.fn(() => Promise.resolve(me));
  const session = createFakeSession({ me, scopeGeneration: 4, refreshSession });
  const queryClient = createTestQueryClient();
  const hook = renderHook(() => useRoleMutations(), {
    wrapper: session.createWrapper(queryClient),
  });
  return { me, session, queryClient, hook, refreshSession };
}

describe('queries/roles: hook ghi (AD-01)', () => {
  beforeEach(() => {
    clearScopedWriteState();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearScopedWriteState();
  });

  it('08-W2.1: create, update truyền đúng khóa, quyền, thế hệ và chính sách đọc phiên', async () => {
    const coreSpy = vi.spyOn(scopedWrites, 'runScopedWrite');
    vi.spyOn(http, 'request').mockResolvedValue(ROLE);
    for (const kind of ['create', 'update'] as const) {
      for (const permitted of [true, false]) {
        clearScopedWriteState();
        coreSpy.mockClear();
        const { hook } = setup(permitted ? ['role.manage'] : ['user.manage']);
        const handle = hook.result.current;
        await act(async () => {
          if (kind === 'create') {
            await handle.create({ input: CREATE_INPUT, expectedScope: 4 });
          } else {
            await handle.update({ id: 20, code: 'QL_KHO', input: UPDATE_INPUT, expectedScope: 4 });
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
        if (kind === 'create') {
          expect(opts.refreshSession).toBe('never');
        }
        hook.unmount();
      }
    }
  });

  it('08-W2.2: ghi thành công làm mới đủ khóa K7 liên quan, không đụng khóa khác', async () => {
    vi.spyOn(http, 'request').mockResolvedValue(ROLE);
    for (const kind of ['create', 'update'] as const) {
      clearScopedWriteState();
      const { hook, queryClient } = setup();
      const [stations, candidates, users, user, teams, equipment, sla, audit] = seedK7Cache(
        queryClient,
        ME_ID,
      );
      const rolesKey = ['roles', 'listRoles', ME_ID];
      queryClient.setQueryData(rolesKey, { seeded: true });
      await act(async () => {
        const { create, update } = hook.result.current;
        const result = await (kind === 'create'
          ? create({ input: CREATE_INPUT, expectedScope: 4 })
          : update({ id: 20, code: 'QL_KHO', input: UPDATE_INPUT, expectedScope: 4 }));
        expect(result.status).toBe('succeeded');
      });
      expectK7Invalidated(
        queryClient,
        [rolesKey, candidates!, users!, user!, teams!, audit!],
        'Khóa liên quan vai trò phải được làm mới',
      );
      expectK7Untouched(
        queryClient,
        [stations!, equipment!, sla!],
        'Khóa không liên quan phải giữ nguyên',
      );
      hook.unmount();
    }
  });

  it.each([
    ['vai trò mình đang giữ', 'QL_PHU', 1],
    ['vai trò khác', 'QL_KHO', 0],
  ] as const)('08-W2.3: sửa %s (%s) đọc lại phiên đúng %i lần', async (_label, code, times) => {
    vi.spyOn(http, 'request').mockResolvedValue({ ...ROLE, code });
    const { hook, refreshSession } = setup();
    await act(async () => {
      const result = await hook.result.current.update({
        id: 20,
        code,
        input: UPDATE_INPUT,
        expectedScope: 4,
      });
      expect(result.status).toBe('succeeded');
    });
    expect(refreshSession).toHaveBeenCalledTimes(times);
  });

  it('08-W2.4: vai trò đang giữ đọc từ phiên sống lúc phát lệnh, không lấy lúc dựng hay lúc ghi xong', async () => {
    const pending = createDeferred<RoleDto>();
    vi.spyOn(http, 'request').mockImplementation(() => pending.promise);
    const { me, session, hook, refreshSession } = setup(['role.manage'], ['ADMIN']);
    session.setLiveState({ me: { ...me, roles: ['ADMIN', 'QL_KHO'] } });
    const run = hook.result.current.update({
      id: 20,
      code: 'QL_KHO',
      input: UPDATE_INPUT,
      expectedScope: 4,
    });
    session.setLiveState({ me: { ...me, roles: ['ADMIN'] } });
    pending.resolve(ROLE);
    await act(async () => {
      expect((await run).status).toBe('succeeded');
    });
    expect(refreshSession).toHaveBeenCalledTimes(1);
  });

  it('08-W2.5: /me lỗi thì chỉ thử lại đọc phiên, không gửi lại lệnh ghi', async () => {
    const requestSpy = vi.spyOn(http, 'request').mockResolvedValue({ ...ROLE, code: 'QL_PHU' });
    const { hook, refreshSession } = setup();
    refreshSession.mockRejectedValueOnce(new Error('me'));
    await act(async () => {
      const result = await hook.result.current.update({
        id: 20,
        code: 'QL_PHU',
        input: UPDATE_INPUT,
        expectedScope: 4,
      });
      expect(result.status).toBe('session_refresh_failed');
    });
    expect(hook.result.current.syncState.phase).toBe('session_refresh_failed');
    await act(async () => {
      expect((await hook.result.current.retrySessionRefresh(4)).status).toBe('succeeded');
    });
    expect(refreshSession).toHaveBeenCalledTimes(2);
    expect(requestSpy).toHaveBeenCalledTimes(1);
    expect(hook.result.current.syncState.phase).toBe('awaiting_reload');
    act(() => hook.result.current.acknowledgeReload(4));
    expect(hook.result.current.syncState.phase).toBe('idle');
  });

  it.each(['create', 'update'] as const)(
    '08-W2.6: đổi thế hệ sau khi lõi trả thành công thì %s trả stale, không kèm dữ liệu',
    async (kind) => {
      const { hook, session } = setup();
      vi.spyOn(scopedWrites, 'runScopedWrite').mockImplementationOnce(() => {
        session.setScopeGeneration(5);
        return Promise.resolve({ status: 'succeeded', data: {} as never, writeCompletedAt: 1 });
      });
      const { create, update } = hook.result.current;
      const result = await (kind === 'create'
        ? create({ input: CREATE_INPUT, expectedScope: 4 })
        : update({ id: 20, code: 'QL_KHO', input: UPDATE_INPUT, expectedScope: 4 }));
      expectSafe(result.status === 'stale' && !('data' in result), 'Phải trả stale trơn');
    },
  );

  it.each(['create', 'update'] as const)(
    '08-W2.7: %s truyền đúng thế hệ nhận vào, thế hệ cũ thì 0 HTTP',
    async (kind) => {
      const coreSpy = vi.spyOn(scopedWrites, 'runScopedWrite');
      const requestSpy = vi.spyOn(http, 'request').mockResolvedValue(ROLE);
      const { hook } = setup();
      const { create, update } = hook.result.current;
      const result = await act(() =>
        kind === 'create'
          ? create({ input: CREATE_INPUT, expectedScope: 3 })
          : update({ id: 20, code: 'QL_KHO', input: UPDATE_INPUT, expectedScope: 3 }),
      );
      expect(coreSpy.mock.calls[0]?.[1].expectedScope).toBe(3);
      expect(result.status).toBe('stale');
      expect(requestSpy).toHaveBeenCalledTimes(0);
    },
  );

  it('08-W2.8: thử lại phiên truyền đúng khóa, thế hệ. Đổi thế hệ sau khi lõi xong thì trả stale', async () => {
    const { hook, session } = setup();
    const coreSpy = vi.spyOn(scopedWrites, 'retryScopedSessionRefresh');
    coreSpy.mockImplementationOnce(() => {
      session.setScopeGeneration(5);
      return Promise.resolve({ status: 'succeeded' });
    });
    const result = await hook.result.current.retrySessionRefresh(4);
    const opts = coreSpy.mock.calls[0]![1];
    expect(opts.expectedScope).toBe(4);
    expect(opts.lockId).toBe(EXPECTED_LOCK_ID);
    expectSafe(
      sameKeys(opts.cancelKeys, EXPECTED_CANCEL_KEYS) &&
        sameKeys(opts.invalidateKeys, EXPECTED_INVALIDATION_KEYS),
      'Khóa hủy và làm mới phải đúng',
    );
    expect(result.status).toBe('stale');
  });
});
