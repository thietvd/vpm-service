import type { UseQueryResult } from '@tanstack/react-query';
import type {
  BranchDto,
  ContactDto,
  CreateBranchInput,
  CreateContactInput,
  CreateCustomerInput,
  CustomerConfigDto,
  CustomerDto,
  Permission,
  UpdateBranchInput,
  UpdateContactInput,
  UpdateCustomerConfigInput,
  UpdateCustomerInput,
} from '@vpm/shared';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { createDeferred } from '../../test/helpers/deferred';
import { expectK7Invalidated, expectK7Untouched, seedK7Cache } from '../../test/helpers/k7';
import { createTestQueryClient } from '../../test/helpers/query';
import { waitForSafe } from '../../test/helpers/safe-dom';
import { createFakeSession, makeMe } from '../../test/helpers/session';
import { http } from '../api/http';
import {
  customersKeys,
  useBranchMutations,
  useContactMutations,
  useCustomerConfigMutation,
  useCustomerMutations,
  useGetCustomerConfig,
  useListContacts,
} from './customers';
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

const CONTACT: ContactDto = {
  ...TIMES,
  id: 50,
  customer_id: 20,
  name: 'Liên Hệ Mẫu',
  gender: 'MALE',
  title: null,
  duty: null,
  office_phone: null,
  mobile_phone: '0900000401',
  home_phone: null,
  email: null,
  version: 1,
};
const CONTACT_INPUT: CreateContactInput = {
  name: 'Liên Hệ Mẫu',
  gender: 'MALE',
  title: null,
  duty: null,
  office_phone: null,
  mobile_phone: '0900000401',
  home_phone: null,
  email: null,
};
const CONTACT_UPDATE: UpdateContactInput = { ...CONTACT_INPUT, base_version: 1 };
const CONFIG_INPUT: UpdateCustomerConfigInput = {
  bank_notify_config: {
    to: [],
    cc: [],
    events: {
      NEW: false,
      ASSIGN: false,
      PAUSE: false,
      ARRIVED: false,
      SOLVING: false,
      SOLVED: false,
      APPROVAL: false,
    },
  },
  d10_review_rules: [],
  base_version: null,
};
const CONFIG: CustomerConfigDto = {
  bank_notify_config: CONFIG_INPUT.bank_notify_config,
  d10_review_rules: [],
  is_default: false,
  version: 1,
};

function useAllMutations() {
  return {
    customers: useCustomerMutations(),
    branches: useBranchMutations(20),
    contacts: useContactMutations(20),
    config: useCustomerConfigMutation(20),
  };
}
type Handles = ReturnType<typeof useAllMutations>;

interface Command {
  name: string;
  lockId: string;
  permission: Permission;
  method: string;
  path: string;
  run: (handles: Handles, expectedScope: number) => Promise<{ status: string }>;
}

/** Bảy lệnh ghi, kèm khóa, quyền và yêu cầu HTTP phải thấy. */
const COMMANDS: Command[] = [
  {
    name: 'tạo khách hàng',
    lockId: 'customers',
    permission: 'customer.manage',
    method: 'POST',
    path: '/customers',
    run: (handles, expectedScope) =>
      handles.customers.create({ input: CUSTOMER_INPUT, expectedScope }),
  },
  {
    name: 'sửa khách hàng',
    lockId: 'customers',
    permission: 'customer.manage',
    method: 'PUT',
    path: '/customers/20',
    run: (handles, expectedScope) =>
      handles.customers.update({ id: 20, input: CUSTOMER_UPDATE, expectedScope }),
  },
  {
    name: 'tạo chi nhánh',
    lockId: 'customer-branches:20',
    permission: 'customer.manage',
    method: 'POST',
    path: '/customers/20/branches',
    run: (handles, expectedScope) =>
      handles.branches.create({ input: BRANCH_INPUT, expectedScope }),
  },
  {
    name: 'sửa chi nhánh',
    lockId: 'customer-branches:20',
    permission: 'customer.manage',
    method: 'PUT',
    path: '/customers/20/branches/30',
    run: (handles, expectedScope) =>
      handles.branches.update({ branchId: 30, input: BRANCH_UPDATE, expectedScope }),
  },
  {
    name: 'tạo liên hệ',
    lockId: 'customer-contacts:20',
    permission: 'contact.manage',
    method: 'POST',
    path: '/customers/20/contacts',
    run: (handles, expectedScope) =>
      handles.contacts.create({ input: CONTACT_INPUT, expectedScope }),
  },
  {
    name: 'sửa liên hệ',
    lockId: 'customer-contacts:20',
    permission: 'contact.manage',
    method: 'PUT',
    path: '/customers/20/contacts/50',
    run: (handles, expectedScope) =>
      handles.contacts.update({ contactId: 50, input: CONTACT_UPDATE, expectedScope }),
  },
  {
    name: 'lưu cấu hình',
    lockId: 'customer-config:20',
    permission: 'customer.manage',
    method: 'PUT',
    path: '/customers/20/config',
    run: (handles, expectedScope) => handles.config.update({ input: CONFIG_INPUT, expectedScope }),
  },
];

function sameKeys(
  actual: readonly (readonly unknown[])[],
  expected: readonly (readonly unknown[])[],
): boolean {
  return JSON.stringify(actual) === JSON.stringify(expected);
}

function setup(permissions: Permission[] = ['customer.view', 'customer.manage', 'contact.manage']) {
  const me = makeMe({ id: ME_ID, roles: ['QL_MAU'], permissions });
  const refreshSession = vi.fn(() => Promise.resolve(me));
  const session = createFakeSession({ me, scopeGeneration: 4, refreshSession });
  const queryClient = createTestQueryClient();
  const hook = renderHook(useAllMutations, { wrapper: session.createWrapper(queryClient) });
  return { session, queryClient, hook, refreshSession };
}

function mockHttp() {
  return vi
    .spyOn(http, 'request')
    .mockImplementation((_method: string, path: string) =>
      Promise.resolve(
        path.includes('/branches')
          ? BRANCH
          : path.includes('/contacts')
            ? CONTACT
            : path.endsWith('/config')
              ? CONFIG
              : CUSTOMER,
      ),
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
    '10-W1.2: có mọi quyền khách hàng trừ $permission thì lệnh $name trả stale, 0 HTTP',
    async ({ run, permission }) => {
      const requestSpy = mockHttp();
      const all: Permission[] = ['customer.view', 'customer.manage', 'contact.manage'];
      const { hook } = setup(all.filter((item) => item !== permission));
      const result = await act(() => run(hook.result.current, 4));
      expect(result.status).toBe('stale');
      expectSafe(requestSpy.mock.calls.length === 0, 'Thiếu quyền ghi thì không được gửi');
    },
  );

  describe.each([
    ['chỉ có contact.manage', ['contact.manage'] as Permission[]],
    ['là COORD', ['customer.view', 'contact.manage'] as Permission[]],
  ] as const)('người %s', (_label, permissions) => {
    it.each(COMMANDS.filter((command) => command.permission === 'contact.manage'))(
      '10-W1.7: lệnh $name ghi được',
      async ({ run }) => {
        const requestSpy = mockHttp();
        const { hook } = setup(permissions);
        const result = await act(() => run(hook.result.current, 4));
        expect(result.status).toBe('succeeded');
        expectSafe(requestSpy.mock.calls.length === 1, 'Phải gửi đúng một lệnh');
      },
    );
  });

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
        ['customers', 'listContacts', ME_ID, 20, { page: 1, page_size: 50 }],
        ['customers', 'getConfig', ME_ID, 20],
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

  it('10-W1.8: liên hệ và cấu hình có khóa riêng, chờ tải lại không khóa nhau, xác nhận đúng khóa của mình', async () => {
    mockHttp();
    const { hook } = setup();
    const phases = () => {
      const { customers, branches, contacts, config } = hook.result.current;
      return [customers, branches, contacts, config].map((handle) => handle.syncState.phase);
    };
    await act(async () => {
      await hook.result.current.contacts.create({ input: CONTACT_INPUT, expectedScope: 4 });
    });
    expect(phases()).toEqual(['idle', 'idle', 'awaiting_reload', 'idle']);
    await act(async () => {
      await hook.result.current.config.update({ input: CONFIG_INPUT, expectedScope: 4 });
    });
    expect(phases()).toEqual(['idle', 'idle', 'awaiting_reload', 'awaiting_reload']);
    act(() => hook.result.current.config.acknowledgeReload(4));
    expect(phases()).toEqual(['idle', 'idle', 'awaiting_reload', 'idle']);
    act(() => hook.result.current.contacts.acknowledgeReload(4));
    expect(phases()).toEqual(['idle', 'idle', 'idle', 'idle']);
  });

  it('10-6.1: hai khách hàng cùng trang và từ khóa ra hai khóa cache, mỗi khóa một GET đúng địa chỉ', async () => {
    const query = { page: 2, page_size: 50, q: 'Mẫu' };
    const requestSpy = vi
      .spyOn(http, 'request')
      .mockImplementation((_method: string, path: string) =>
        Promise.resolve({
          items: [{ ...CONTACT, id: path === '/customers/20/contacts' ? 50 : 60 }],
          total: 1,
        }),
      );
    const session = createFakeSession({
      me: makeMe({ id: ME_ID, roles: ['QL_MAU'], permissions: ['customer.view'] }),
    });
    const queryClient = createTestQueryClient();
    const hook = renderHook(
      () => [useListContacts(20, query), useListContacts(21, query)] as const,
      { wrapper: session.createWrapper(queryClient) },
    );
    await waitForSafe(
      () => hook.result.current.every((item) => item.isSuccess),
      'Cả hai danh sách phải tải xong',
    );
    expect(hook.result.current.map((item) => item.data?.items[0]?.id)).toEqual([50, 60]);
    expectSafe(
      requestSpy.mock.calls
        .map((call) => call[1])
        .sort()
        .join() === '/customers/20/contacts,/customers/21/contacts',
      'Mỗi khách hàng đúng một GET của mình',
    );
    expectSafe(
      sameKeys(
        [
          customersKeys.listContacts(ME_ID, 20, query),
          customersKeys.listContacts(ME_ID, 21),
          customersKeys.getConfig(ME_ID, 20),
        ],
        [
          ['customers', 'listContacts', ME_ID, 20, query],
          ['customers', 'listContacts', ME_ID, 21, null],
          ['customers', 'getConfig', ME_ID, 20],
        ],
      ),
      'Khóa đọc phải theo người, khách hàng và truy vấn',
    );
  });

  /** Hai hook đọc của 10B, kèm quyền phải có. */
  const READS = [
    {
      name: 'danh sách liên hệ',
      needed: 'customer.view',
      useRead: (): UseQueryResult<unknown, Error> =>
        useListContacts(20, { page: 1, page_size: 50 }),
      key: ['customers', 'listContacts', ME_ID, 20, { page: 1, page_size: 50 }],
      data: { items: [CONTACT], total: 1 },
    },
    {
      name: 'cấu hình',
      needed: 'customer.manage',
      useRead: (): UseQueryResult<unknown, Error> => useGetCustomerConfig(20),
      key: ['customers', 'getConfig', ME_ID, 20],
      data: CONFIG,
    },
  ] as const;

  it.each(READS)('10-W1.9: thiếu $needed thì 0 GET $name', async ({ needed, useRead }) => {
    const requestSpy = mockHttp();
    const all: Permission[] = ['customer.view', 'customer.manage', 'contact.manage'];
    const session = createFakeSession({
      me: makeMe({
        id: ME_ID,
        roles: ['QL_MAU'],
        permissions: all.filter((item) => item !== needed),
      }),
    });
    renderHook(useRead, { wrapper: session.createWrapper(createTestQueryClient()) });
    await act(() => Promise.resolve());
    expectSafe(requestSpy.mock.calls.length === 0, 'Thiếu quyền thì không được đọc');
  });

  it.each(READS)(
    '10-11.S7a [Hồi quy]: đổi thế hệ khi GET $name đang chờ thì bỏ kết quả, cache không có dữ liệu',
    async ({ useRead, key, data }) => {
      const held = createDeferred<unknown>();
      vi.spyOn(http, 'request').mockReturnValue(held.promise);
      const session = createFakeSession({
        me: makeMe({
          id: ME_ID,
          roles: ['QL_MAU'],
          permissions: ['customer.view', 'customer.manage'],
        }),
      });
      const queryClient = createTestQueryClient();
      const hook = renderHook(useRead, { wrapper: session.createWrapper(queryClient) });
      await waitForSafe(() => hook.result.current.fetchStatus === 'fetching', 'GET phải đang chờ');
      session.bumpScopeGeneration();
      await act(async () => {
        held.resolve(data);
        await Promise.resolve();
      });
      await waitForSafe(() => hook.result.current.fetchStatus === 'idle', 'GET cũ phải kết thúc');
      expectSafe(
        hook.result.current.data === undefined && queryClient.getQueryData(key) === undefined,
        'Dữ liệu của phiên trước không được vào cache',
      );
    },
  );
});
