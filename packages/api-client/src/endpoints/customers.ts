import {
  createBranchSchema,
  createCustomerSchema,
  updateBranchSchema,
  updateCustomerSchema,
  type BranchDto,
  type CreateBranchInput,
  type CreateCustomerInput,
  type CustomerDto,
  type ListCustomersQuery,
  type Page,
  type UpdateBranchInput,
  type UpdateCustomerInput,
} from '@vpm/shared';
import type { Http, QueryValue } from '../http.js';

function customerPath(id: number): string {
  return `/customers/${encodeURIComponent(String(id))}`;
}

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
  return http.request<CustomerDto>('GET', customerPath(id), signal ? { signal } : undefined);
}

export function createCustomer(http: Http, input: CreateCustomerInput): Promise<CustomerDto> {
  const parsed = createCustomerSchema.parse(input);
  return http.request<CustomerDto>('POST', '/customers', {
    body: {
      name: parsed.name,
      alias: parsed.alias,
      register_address: parsed.register_address,
      email: parsed.email,
      level: parsed.level,
      active: parsed.active,
    },
  });
}

export function updateCustomer(
  http: Http,
  id: number,
  input: UpdateCustomerInput,
): Promise<CustomerDto> {
  const parsed = updateCustomerSchema.parse(input);
  return http.request<CustomerDto>('PUT', customerPath(id), {
    body: {
      name: parsed.name,
      alias: parsed.alias,
      register_address: parsed.register_address,
      email: parsed.email,
      level: parsed.level,
      active: parsed.active,
      base_version: parsed.base_version,
    },
  });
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

export function createBranch(
  http: Http,
  customerId: number,
  input: CreateBranchInput,
): Promise<BranchDto> {
  const parsed = createBranchSchema.parse(input);
  return http.request<BranchDto>('POST', `${customerPath(customerId)}/branches`, {
    body: {
      name: parsed.name,
      address: parsed.address,
      type: parsed.type,
      cit_company: parsed.cit_company,
      latitude: parsed.latitude,
      longitude: parsed.longitude,
    },
  });
}

export function updateBranch(
  http: Http,
  customerId: number,
  branchId: number,
  input: UpdateBranchInput,
): Promise<BranchDto> {
  const parsed = updateBranchSchema.parse(input);
  return http.request<BranchDto>(
    'PUT',
    `${customerPath(customerId)}/branches/${encodeURIComponent(String(branchId))}`,
    {
      body: {
        name: parsed.name,
        address: parsed.address,
        type: parsed.type,
        cit_company: parsed.cit_company,
        latitude: parsed.latitude,
        longitude: parsed.longitude,
        base_version: parsed.base_version,
      },
    },
  );
}
