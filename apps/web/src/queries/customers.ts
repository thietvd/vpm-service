import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { getCustomer, listBranches, listCustomers } from '@vpm/api-client';
import type { BranchDto, CustomerDto, ListCustomersQuery, Page } from '@vpm/shared';
import { http } from '../api/http';
import { useSession } from '../session/useSession';
import { useSessionReady } from '../session/useSessionReady';
import { useScopedQuery } from './scoped-query';

const PG_INT_MAX = 2_147_483_647;

export function useListCustomers(
  query?: Partial<ListCustomersQuery>,
  enabled = true,
): UseQueryResult<Page<CustomerDto>, Error> {
  const { me } = useSession();
  const userId = me?.id ?? null;
  return useQuery<Page<CustomerDto>, Error>({
    queryKey: ['customers', 'listCustomers', userId, query ?? null],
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
    queryKey: ['customers', 'getCustomer', userId, id],
    ready,
    isReadyNow,
    queryFn: (signal) => {
      if (id === null) {
        throw new Error('Invalid customer id');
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
    queryKey: ['customers', 'listBranches', userId, customerId ?? null],
    queryFn: ({ signal }) => {
      if (validCustomerId === null) {
        throw new Error('Invalid customerId');
      }
      return listBranches(http, validCustomerId, signal);
    },
    enabled: enabled && userId !== null && validCustomerId !== null,
  });
}
