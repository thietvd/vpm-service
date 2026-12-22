import type { BranchDto, CustomerDto, ListCustomersQuery, Page } from '@vpm/shared';
import type { Http, QueryValue } from '../http.js';

export function listCustomers(
  http: Http,
  query?: Partial<ListCustomersQuery>,
  signal?: AbortSignal,
): Promise<Page<CustomerDto>> {
  const q: Record<string, QueryValue> | undefined = query
    ? {
        q: query.q,
        active: query.active,
        page: query.page,
        page_size: query.page_size,
      }
    : undefined;
  return http.request<Page<CustomerDto>>('GET', '/customers', {
    ...(q ? { query: q } : {}),
    ...(signal ? { signal } : {}),
  });
}

export function getCustomer(http: Http, id: number, signal?: AbortSignal): Promise<CustomerDto> {
  return http.request<CustomerDto>(
    'GET',
    `/customers/${encodeURIComponent(String(id))}`,
    signal ? { signal } : undefined,
  );
}

export function listBranches(
  http: Http,
  customerId: number,
  signal?: AbortSignal,
): Promise<BranchDto[]> {
  return http.request<BranchDto[]>(
    'GET',
    `/customers/${customerId}/branches`,
    signal ? { signal } : undefined,
  );
}
