import type {
  BranchDto,
  CreateBranchInput,
  CreateCustomerInput,
  CustomerDto,
  Permission,
  UpdateBranchInput,
  UpdateCustomerInput,
} from '@vpm/shared';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { expectK7Invalidated, expectK7Untouched, seedK7Cache } from '../../test/helpers/k7';
import { createTestQueryClient } from '../../test/helpers/query';
import '../../test/helpers/safe-dom';
import { createFakeSession, makeMe } from '../../test/helpers/session';
import { http } from '../api/http';
import { useBranchMutations, useCustomerMutations } from './customers';
import * as scopedWrites from './scoped-write';
import { clearScopedWriteState } from './scoped-write';

// Kỳ vọng viết thẳng, không nhập hằng của sản phẩm.
const EXPECTED_CANCEL_KEYS = [['customers']];
const EXPECTED_INVALIDATION_KEYS = [['customers'], ['equipment'], ['audit']];

const ME_ID = 5;
const TIMES = { created_at: '2026-12-20T08:00:00Z', updated_at: '2026-12-20T08:00:00Z' };
const CUSTOMER: CustomerDto = {
  ...TIMES,
  id: 20,
  name: 'Khách Mẫu',
  alias: null,
  register_address: 'Địa chỉ mẫu',
  email: null,
  level: null,
  active: true,
  version: 1,
};
const BRANCH: BranchDto = {
  ...TIMES,
  id: 30,
  customer_id: 20,
  name: 'Chi nhánh Mẫu',
  address: null,
  type: null,
  cit_company: null,
  latitude: null,
  longitude: null,
  version: 1,
};
const CUSTOMER_INPUT: CreateCustomerInput = {
  name: 'Khách Mẫu',
  alias: null,
  register_address: 'Địa chỉ mẫu',
  email: null,
  level: null,
  active: true,
};
const CUSTOMER_UPDATE: UpdateCustomerInput = { ...CUSTOMER_INPUT, base_version: 1 };
const BRANCH_INPUT: CreateBranchInput = {
  name: 'Chi nhánh Mẫu',
  address: null,
  type: null,
  cit_company: null,
  latitude: null,
  longitude: null,
};
const BRANCH_UPDATE: UpdateBranchInput = { ...BRANCH_INPUT, base_version: 1 };

function useBothMutations() {
  return { customers: useCustomerMutations(), branches: useBranchMutations(20) };
}
type Handles = ReturnType<typeof useBothMutations>;

interface Command {
  name: string;
  lockId: string;
  method: string;
  path: string;
  run: (handles: Handles, expectedScope: number) => Promise<{ status: string }>;
}

/** Bốn lệnh ghi, kèm khóa và yêu cầu HTTP phải thấy. */
const COMMANDS: Command[] = [
  {
    name: 'tạo khách hàng',
    lockId: 'customers',
    method: 'POST',
    path: '/customers',
    run: (handles, expectedScope) =>
      handles.customers.create({ input: CUSTOMER_INPUT, expectedScope }),
  },
  {
    name: 'sửa khách hàng',
    lockId: 'customers',
    method: 'PUT',
    path: '/customers/20',
    run: (handles, expectedScope) =>
      handles.customers.update({ id: 20, input: CUSTOMER_UPDATE, expectedScope }),
  },
  {
    name: 'tạo chi nhánh',
    lockId: 'customer-branches:20',
    method: 'POST',
    path: '/customers/20/branches',
    run: (handles, expectedScope) =>
      handles.branches.create({ input: BRANCH_INPUT, expectedScope }),
  },
  {
    name: 'sửa chi nhánh',
    lockId: 'customer-branches:20',
    method: 'PUT',
    path: '/customers/20/branches/30',
    run: (handles, expectedScope) =>
      handles.branches.update({ branchId: 30, input: BRANCH_UPDATE, expectedScope }),
  },
];

function sameKeys(
  actual: readonly (readonly unknown[])[],
  expected: readonly (readonly unknown[])[],
): boolean {
  return JSON.stringify(actual) === JSON.stringify(expected);
}

function setup(permissions: Permission[] = ['customer.view', 'customer.manage']) {
  const me = makeMe({ id: ME_ID, roles: ['QL_MAU'], permissions });
  const refreshSession = vi.fn(() => Promise.resolve(me));
  const session = createFakeSession({ me, scopeGeneration: 4, refreshSession });
  const queryClient = createTestQueryClient();
  const hook = renderHook(useBothMutations, { wrapper: session.createWrapper(queryClient) });
  return { session, queryClient, hook, refreshSession };
}

function mockHttp() {
  return vi
    .spyOn(http, 'request')
    .mockImplementation((_method: string, path: string) =>
      Promise.resolve(path.includes('/branches') ? BRANCH : CUSTOMER),
    );
}

describe('queries/customers: hook ghi (CU-01, CU-02)', () => {
  beforeEach(() => {
    clearScopedWriteState();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearScopedWriteState();
  });

  it.each(COMMANDS)(
    '10-W1.1: $name truyền đúng khóa ghi, người dùng, thế hệ nhận vào, hai danh sách khóa và không đọc lại phiên',
    async ({ lockId, method, path, run }) => {
      const coreSpy = vi.spyOn(scopedWrites, 'runScopedWrite');
      const requestSpy = mockHttp();
      const { hook, refreshSession } = setup();
      await act(async () => {
        expect((await run(hook.result.current, 4)).status).toBe('succeeded');
      });
      expectSafe(coreSpy.mock.calls.length === 1, 'Phải gọi lõi ghi đúng một lần');
      const opts = coreSpy.mock.calls[0]![1];
      expect(opts.lockId).toBe(lockId);
      expect(opts.userId).toBe(ME_ID);
      expect(opts.expectedScope).toBe(4);
      expect(opts.refreshSession).toBe('never');
      expectSafe(sameKeys(opts.cancelKeys, EXPECTED_CANCEL_KEYS), 'Khóa hủy phải đúng');
      expectSafe(
        sameKeys(opts.invalidateKeys, EXPECTED_INVALIDATION_KEYS),
        'Khóa làm mới phải đúng',
      );
      expectSafe(
        requestSpy.mock.calls.length === 1 &&
          requestSpy.mock.calls[0]![0] === method &&
          requestSpy.mock.calls[0]![1] === path,
        'Phải gửi đúng một yêu cầu, đúng địa chỉ',
      );
      expectSafe(refreshSession.mock.calls.length === 0, 'Không được đọc lại phiên');
    },
  );

  it.each(COMMANDS)(
    '10-W1.2: người chỉ có customer.view và contact.manage thì lệnh $name trả stale, 0 HTTP',
    async ({ run }) => {
      const requestSpy = mockHttp();
      const { hook } = setup(['customer.view', 'contact.manage']);
      const result = await act(() => run(hook.result.current, 4));
      expect(result.status).toBe('stale');
      expectSafe(requestSpy.mock.calls.length === 0, 'Thiếu quyền ghi thì không được gửi');
    },
  );

  it.each(COMMANDS)(
    '10-W1.3: $name xong thì làm mới khách hàng, thiết bị, nhật ký và không đụng khóa khác',
    async ({ run }) => {
      mockHttp();
      const { hook, queryClient } = setup();
      const [stations, candidates, users, user, teams, equipment, sla, audit] = seedK7Cache(
        queryClient,
        ME_ID,
      );
      const customerKeys = [
        ['customers', 'listCustomers', ME_ID, { page: 1, page_size: 50 }],
        ['customers', 'getCustomer', ME_ID, 20],
        ['customers', 'listBranches', ME_ID, 20],
      ];
      for (const key of customerKeys) queryClient.setQueryData(key, { seeded: true });
      await act(async () => {
        expect((await run(hook.result.current, 4)).status).toBe('succeeded');
      });
      expectK7Invalidated(
        queryClient,
        [...customerKeys, equipment!, audit!],
        'Khóa liên quan khách hàng phải được làm mới',
      );
      expectK7Untouched(
        queryClient,
        [stations!, candidates!, users!, user!, teams!, sla!],
        'Khóa không liên quan phải giữ nguyên',
      );
    },
  );

  it.each(COMMANDS)(
    '10-W1.4: đổi thế hệ sau khi lõi trả thành công thì lệnh $name trả stale, không kèm dữ liệu',
    async ({ run }) => {
      const { hook, session } = setup();
      vi.spyOn(scopedWrites, 'runScopedWrite').mockImplementationOnce(() => {
        session.setScopeGeneration(5);
        return Promise.resolve({ status: 'succeeded', data: {} as never, writeCompletedAt: 1 });
      });
      const result = await run(hook.result.current, 4);
      expectSafe(result.status === 'stale' && !('data' in result), 'Phải trả stale trơn');
    },
  );

  it.each(COMMANDS)('10-W1.5: lệnh $name mang thế hệ cũ thì trả stale, 0 HTTP', async ({ run }) => {
    const requestSpy = mockHttp();
    const { hook } = setup();
    const result = await act(() => run(hook.result.current, 3));
    expect(result.status).toBe('stale');
    expectSafe(requestSpy.mock.calls.length === 0, 'Thế hệ cũ thì không được gửi');
  });

  it('10-W1.6: chi nhánh đang chờ tải lại không khóa thông tin khách hàng, xác nhận đúng khóa của mình', async () => {
    mockHttp();
    const { hook } = setup();
    await act(async () => {
      await hook.result.current.branches.create({ input: BRANCH_INPUT, expectedScope: 4 });
    });
    expect(hook.result.current.branches.syncState.phase).toBe('awaiting_reload');
    expect(hook.result.current.customers.syncState.phase).toBe('idle');
    act(() => hook.result.current.customers.acknowledgeReload(4));
    expect(hook.result.current.branches.syncState.phase).toBe('awaiting_reload');
    act(() => hook.result.current.branches.acknowledgeReload(4));
    expect(hook.result.current.branches.syncState.phase).toBe('idle');
  });
});
