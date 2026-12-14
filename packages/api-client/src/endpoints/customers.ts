import type { Page } from '@vpm/shared';
import type { Http, QueryValue } from '../http.js';
import type { BranchItem, CustomerItem, ListCustomersQuery } from '../tam/customer.js';

export function listCustomers(
  http: Http,
  query?: ListCustomersQuery,
  signal?: AbortSignal,
): Promise<Page<CustomerItem>> {
  const q: Record<string, QueryValue> | undefined = query
    ? {
        q: query.q,
        active: query.active,
        page: query.page,
        page_size: query.page_size,
      }
    : undefined;
  return http.request<Page<CustomerItem>>('GET', '/customers', {
    ...(q ? { query: q } : {}),
    ...(signal ? { signal } : {}),
  });
}

export function listBranches(
  http: Http,
  customerId: number,
  signal?: AbortSignal,
): Promise<BranchItem[]> {
  return http.request<BranchItem[]>(
    'GET',
    `/customers/${customerId}/branches`,
    signal ? { signal } : undefined,
  );
}
