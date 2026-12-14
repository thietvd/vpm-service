import { useQuery } from '@tanstack/react-query';
import {
  listBranches,
  listCustomers,
  type BranchItem,
  type CustomerItem,
  type ListCustomersQuery,
} from '@vpm/api-client';
import type { Page } from '@vpm/shared';
import { http } from '../api/http';
import { useSession } from '../session/useSession';

export function useListCustomers(query?: ListCustomersQuery, enabled = true) {
  const { me } = useSession();
  const userId = me?.id ?? null;
  return useQuery<Page<CustomerItem>>({
    queryKey: ['customers', 'listCustomers', userId, query ?? null],
    queryFn: ({ signal }) => listCustomers(http, query, signal),
    enabled: enabled && userId !== null,
  });
}

export function useListBranches(customerId: number | null | undefined, enabled = true) {
  const { me } = useSession();
  const userId = me?.id ?? null;
  return useQuery<BranchItem[]>({
    queryKey: ['customers', 'listBranches', userId, customerId ?? null],
    queryFn: ({ signal }) => listBranches(http, customerId as number, signal),
    enabled: enabled && userId !== null && customerId != null && customerId > 0,
  });
}
