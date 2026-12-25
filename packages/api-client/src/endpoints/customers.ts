import {
  createBranchSchema,
  createContactSchema,
  createCustomerSchema,
  updateBranchSchema,
  updateContactSchema,
  updateCustomerConfigSchema,
  updateCustomerSchema,
  type BranchDto,
  type ContactDto,
  type CreateBranchInput,
  type CreateContactInput,
  type CreateCustomerInput,
  type CustomerConfigDto,
  type CustomerDto,
  type ListContactsQuery,
  type ListCustomersQuery,
  type Page,
  type UpdateBranchInput,
  type UpdateContactInput,
  type UpdateCustomerConfigInput,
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

export function listContacts(
  http: Http,
  customerId: number,
  query?: Partial<ListContactsQuery>,
  signal?: AbortSignal,
): Promise<Page<ContactDto>> {
  const q: Record<string, QueryValue> | undefined = query
    ? { q: query.q, page: query.page, page_size: query.page_size }
    : undefined;
  return http.request<Page<ContactDto>>('GET', `${customerPath(customerId)}/contacts`, {
    ...(q ? { query: q } : {}),
    ...(signal ? { signal } : {}),
  });
}

export function createContact(
  http: Http,
  customerId: number,
  input: CreateContactInput,
): Promise<ContactDto> {
  const parsed = createContactSchema.parse(input);
  return http.request<ContactDto>('POST', `${customerPath(customerId)}/contacts`, {
    body: {
      name: parsed.name,
      gender: parsed.gender,
      title: parsed.title,
      duty: parsed.duty,
      office_phone: parsed.office_phone,
      mobile_phone: parsed.mobile_phone,
      home_phone: parsed.home_phone,
      email: parsed.email,
    },
  });
}

export function updateContact(
  http: Http,
  customerId: number,
  contactId: number,
  input: UpdateContactInput,
): Promise<ContactDto> {
  const parsed = updateContactSchema.parse(input);
  return http.request<ContactDto>(
    'PUT',
    `${customerPath(customerId)}/contacts/${encodeURIComponent(String(contactId))}`,
    {
      body: {
        name: parsed.name,
        gender: parsed.gender,
        title: parsed.title,
        duty: parsed.duty,
        office_phone: parsed.office_phone,
        mobile_phone: parsed.mobile_phone,
        home_phone: parsed.home_phone,
        email: parsed.email,
        base_version: parsed.base_version,
      },
    },
  );
}

export function getCustomerConfig(
  http: Http,
  customerId: number,
  signal?: AbortSignal,
): Promise<CustomerConfigDto> {
  return http.request<CustomerConfigDto>(
    'GET',
    `${customerPath(customerId)}/config`,
    signal ? { signal } : undefined,
  );
}

export function updateCustomerConfig(
  http: Http,
  customerId: number,
  input: UpdateCustomerConfigInput,
): Promise<CustomerConfigDto> {
  const parsed = updateCustomerConfigSchema.parse(input);
  return http.request<CustomerConfigDto>('PUT', `${customerPath(customerId)}/config`, {
    body: {
      bank_notify_config: parsed.bank_notify_config,
      d10_review_rules: parsed.d10_review_rules,
      // null là lần lưu đầu, phải còn khóa này trong thân.
      base_version: parsed.base_version,
    },
  });
}
