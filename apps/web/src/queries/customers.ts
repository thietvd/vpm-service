import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import {
  createBranch,
  createContact,
  createCustomer,
  getCustomer,
  getCustomerConfig,
  listBranches,
  listContacts,
  listCustomers,
  updateBranch,
  updateContact,
  updateCustomer,
  updateCustomerConfig,
} from '@vpm/api-client';
import type {
  BranchDto,
  ContactDto,
  CreateBranchInput,
  CreateContactInput,
  CreateCustomerInput,
  CustomerConfigDto,
  CustomerDto,
  ListContactsQuery,
  ListCustomersQuery,
  Page,
  Permission,
  UpdateBranchInput,
  UpdateContactInput,
  UpdateCustomerConfigInput,
  UpdateCustomerInput,
} from '@vpm/shared';
import { useCallback } from 'react';
import { http } from '../api/http';
import { useSession } from '../session/useSession';
import { useSessionReady } from '../session/useSessionReady';
import { useScopedQuery } from './scoped-query';
import {
  acknowledgeScopedReload,
  runScopedWrite,
  useScopedWrite,
  useScopedWriteState,
  type ScopedSyncState,
  type ScopedWriteDeps,
  type ScopedWriteResult,
} from './scoped-write';

const PG_INT_MAX = 2_147_483_647;

/**
 * Lõi ghi trả `busy` cho mọi lệnh cùng khóa đến khi nguồn được xác nhận tải lại. Mỗi nguồn đọc
 * có khóa riêng, để khối này chờ tải lại không chặn khối khác.
 */
export const CUSTOMER_LOCK_ID = 'customers' as const;

export function branchesLockId(customerId: number): string {
  return `customer-branches:${customerId}`;
}

export function contactsLockId(customerId: number): string {
  return `customer-contacts:${customerId}`;
}

export function customerConfigLockId(customerId: number): string {
  return `customer-config:${customerId}`;
}

export const CUSTOMER_CANCEL_KEYS = [['customers']] as const;

export const CUSTOMER_INVALIDATION_KEYS = [['customers'], ['equipment'], ['audit']] as const;

export const customersKeys = {
  listCustomers: (userId: number | null, query?: Partial<ListCustomersQuery>) =>
    ['customers', 'listCustomers', userId, query ?? null] as const,
  getCustomer: (userId: number | null, id: number | null) =>
    ['customers', 'getCustomer', userId, id] as const,
  listBranches: (userId: number | null, customerId: number | null) =>
    ['customers', 'listBranches', userId, customerId] as const,
  listContacts: (
    userId: number | null,
    customerId: number | null,
    query?: Partial<ListContactsQuery>,
  ) => ['customers', 'listContacts', userId, customerId, query ?? null] as const,
  getConfig: (userId: number | null, customerId: number | null) =>
    ['customers', 'getConfig', userId, customerId] as const,
};

export function useListCustomers(
  query?: Partial<ListCustomersQuery>,
  enabled = true,
): UseQueryResult<Page<CustomerDto>, Error> {
  const { me } = useSession();
  const userId = me?.id ?? null;
  return useQuery<Page<CustomerDto>, Error>({
    queryKey: customersKeys.listCustomers(userId, query),
    queryFn: ({ signal }) => listCustomers(http, query, signal),
    enabled: enabled && userId !== null,
  });
}

export function useGetCustomer(
  id: number | null,
  enabled = true,
): UseQueryResult<CustomerDto, Error> {
  const { ready, userId, isReadyNow } = useSessionReady({ permission: 'customer.view' });
  return useScopedQuery<CustomerDto>({
    queryKey: customersKeys.getCustomer(userId, id),
    ready,
    isReadyNow,
    queryFn: (signal) => {
      if (id === null) {
        throw new Error('INVALID_CUSTOMER_ID');
      }
      return getCustomer(http, id, signal);
    },
    enabled: enabled && id !== null,
  });
}

export function useListBranches(
  customerId: number | null | undefined,
  enabled = true,
): UseQueryResult<BranchDto[], Error> {
  const { me } = useSession();
  const userId = me?.id ?? null;
  const validCustomerId =
    typeof customerId === 'number' &&
    Number.isInteger(customerId) &&
    customerId >= 1 &&
    customerId <= PG_INT_MAX
      ? customerId
      : null;

  return useQuery<BranchDto[], Error>({
    queryKey: customersKeys.listBranches(userId, customerId ?? null),
    queryFn: ({ signal }) => {
      if (validCustomerId === null) {
        throw new Error('INVALID_CUSTOMER_ID');
      }
      return listBranches(http, validCustomerId, signal);
    },
    enabled: enabled && userId !== null && validCustomerId !== null,
  });
}

export function useListContacts(
  customerId: number | null,
  query?: Partial<ListContactsQuery>,
  enabled = true,
): UseQueryResult<Page<ContactDto>, Error> {
  const { ready, userId, isReadyNow } = useSessionReady({ permission: 'customer.view' });
  return useScopedQuery<Page<ContactDto>>({
    queryKey: customersKeys.listContacts(userId, customerId, query),
    ready,
    isReadyNow,
    queryFn: (signal) => {
      if (customerId === null) {
        throw new Error('INVALID_CUSTOMER_ID');
      }
      return listContacts(http, customerId, query, signal);
    },
    enabled: enabled && customerId !== null,
  });
}

/** Máy chủ đòi `customer.manage` cho cả đọc lẫn ghi cấu hình. */
export function useGetCustomerConfig(
  customerId: number | null,
  enabled = true,
): UseQueryResult<CustomerConfigDto, Error> {
  const { ready, userId, isReadyNow } = useSessionReady({ permission: 'customer.manage' });
  return useScopedQuery<CustomerConfigDto>({
    queryKey: customersKeys.getConfig(userId, customerId),
    ready,
    isReadyNow,
    queryFn: (signal) => {
      if (customerId === null) {
        throw new Error('INVALID_CUSTOMER_ID');
      }
      return getCustomerConfig(http, customerId, signal);
    },
    enabled: enabled && customerId !== null,
  });
}

export interface CustomerWriteBase {
  deps: ScopedWriteDeps;
  scopeGenAtRender: number;
  syncState: ScopedSyncState;
  acknowledgeReload: (expectedScope: number) => void;
}

export interface CustomerMutationsHandle extends CustomerWriteBase {
  create: (params: {
    input: CreateCustomerInput;
    expectedScope: number;
  }) => Promise<ScopedWriteResult<CustomerDto>>;
  update: (params: {
    id: number;
    input: UpdateCustomerInput;
    expectedScope: number;
  }) => Promise<ScopedWriteResult<CustomerDto>>;
}

export interface BranchMutationsHandle extends CustomerWriteBase {
  create: (params: {
    input: CreateBranchInput;
    expectedScope: number;
  }) => Promise<ScopedWriteResult<BranchDto>>;
  update: (params: {
    branchId: number;
    input: UpdateBranchInput;
    expectedScope: number;
  }) => Promise<ScopedWriteResult<BranchDto>>;
}

export interface ContactMutationsHandle extends CustomerWriteBase {
  create: (params: {
    input: CreateContactInput;
    expectedScope: number;
  }) => Promise<ScopedWriteResult<ContactDto>>;
  update: (params: {
    contactId: number;
    input: UpdateContactInput;
    expectedScope: number;
  }) => Promise<ScopedWriteResult<ContactDto>>;
}

export interface CustomerConfigMutationHandle extends CustomerWriteBase {
  update: (params: {
    input: UpdateCustomerConfigInput;
    expectedScope: number;
  }) => Promise<ScopedWriteResult<CustomerConfigDto>>;
}

/** Phần chung của mọi hook ghi trong nhóm khách hàng: chỉ khác khóa ghi và quyền. */
function useCustomerWrite(
  lockId: string,
  permission: Permission,
): CustomerWriteBase & {
  write: <T>(expectedScope: number, request: () => Promise<T>) => Promise<ScopedWriteResult<T>>;
} {
  const { userId, isReadyNow } = useSessionReady({ permission });
  const { deps, scopeGenAtRender } = useScopedWrite();
  const syncState = useScopedWriteState(userId, scopeGenAtRender, lockId);

  const write = useCallback(
    async <T>(expectedScope: number, request: () => Promise<T>): Promise<ScopedWriteResult<T>> => {
      const result = await runScopedWrite<T>(deps, {
        ready: isReadyNow(),
        userId,
        expectedScope,
        lockId,
        cancelKeys: CUSTOMER_CANCEL_KEYS,
        invalidateKeys: CUSTOMER_INVALIDATION_KEYS,
        refreshSession: 'never',
        request,
      });
      if (deps.getScopeGeneration() !== expectedScope) {
        return { status: 'stale' };
      }
      return result;
    },
    [deps, isReadyNow, userId, lockId],
  );

  const acknowledgeReload = useCallback(
    (expectedScope: number) => {
      acknowledgeScopedReload(userId, expectedScope, lockId);
    },
    [userId, lockId],
  );

  return { deps, scopeGenAtRender, syncState, acknowledgeReload, write };
}

export function useCustomerMutations(): CustomerMutationsHandle {
  const { write, ...base } = useCustomerWrite(CUSTOMER_LOCK_ID, 'customer.manage');

  const create = useCallback<CustomerMutationsHandle['create']>(
    ({ input, expectedScope }) => write(expectedScope, () => createCustomer(http, input)),
    [write],
  );
  const update = useCallback<CustomerMutationsHandle['update']>(
    ({ id, input, expectedScope }) => write(expectedScope, () => updateCustomer(http, id, input)),
    [write],
  );

  return { ...base, create, update };
}

export function useBranchMutations(customerId: number): BranchMutationsHandle {
  const { write, ...base } = useCustomerWrite(branchesLockId(customerId), 'customer.manage');

  const create = useCallback<BranchMutationsHandle['create']>(
    ({ input, expectedScope }) => write(expectedScope, () => createBranch(http, customerId, input)),
    [write, customerId],
  );
  const update = useCallback<BranchMutationsHandle['update']>(
    ({ branchId, input, expectedScope }) =>
      write(expectedScope, () => updateBranch(http, customerId, branchId, input)),
    [write, customerId],
  );

  return { ...base, create, update };
}

export function useContactMutations(customerId: number): ContactMutationsHandle {
  const { write, ...base } = useCustomerWrite(contactsLockId(customerId), 'contact.manage');

  const create = useCallback<ContactMutationsHandle['create']>(
    ({ input, expectedScope }) =>
      write(expectedScope, () => createContact(http, customerId, input)),
    [write, customerId],
  );
  const update = useCallback<ContactMutationsHandle['update']>(
    ({ contactId, input, expectedScope }) =>
      write(expectedScope, () => updateContact(http, customerId, contactId, input)),
    [write, customerId],
  );

  return { ...base, create, update };
}

export function useCustomerConfigMutation(customerId: number): CustomerConfigMutationHandle {
  const { write, ...base } = useCustomerWrite(customerConfigLockId(customerId), 'customer.manage');

  const update = useCallback<CustomerConfigMutationHandle['update']>(
    ({ input, expectedScope }) =>
      write(expectedScope, () => updateCustomerConfig(http, customerId, input)),
    [write, customerId],
  );

  return { ...base, update };
}
