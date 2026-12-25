import type {
  CreateBranchInput,
  CreateContactInput,
  CreateCustomerInput,
  UpdateBranchInput,
  UpdateContactInput,
  UpdateCustomerConfigInput,
  UpdateCustomerInput,
} from '@vpm/shared';
import { describe, it, vi } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../apps/web/e2e/helpers-core.js';
import {
  createBranch,
  createContact,
  createCustomer,
  createHttp,
  getCustomerConfig,
  listContacts,
  updateBranch,
  updateContact,
  updateCustomer,
  updateCustomerConfig,
} from '../src/index.js';

const CSRF_VALUE = 'csrf-customers-test';

interface CapturedCall {
  url: URL;
  init: RequestInit | undefined;
}

function setup(body: unknown, status = 200) {
  const captured: CapturedCall[] = [];
  const fetchImpl = vi.fn<typeof fetch>((input, init) => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    captured.push({ url: new URL(href), init });
    return Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  });
  const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl });
  http.setCsrfToken(CSRF_VALUE);
  return { http, captured };
}

function onlyCall(captured: readonly CapturedCall[]): CapturedCall {
  expectSafe(captured.length === 1, 'Phải có đúng một yêu cầu');
  return captured[0]!;
}

function readBody(call: CapturedCall): Record<string, unknown> {
  expectSafe(typeof call.init?.body === 'string', 'Thân yêu cầu phải là chuỗi JSON');
  try {
    return JSON.parse(call.init?.body as string) as Record<string, unknown>;
  } catch {
    // Lỗi gốc trích một đoạn thân yêu cầu.
    throw new Error('Thân yêu cầu phải là JSON hợp lệ');
  }
}

function expectTarget(call: CapturedCall, method: string, pathname: string): void {
  expectSafe(
    call.init?.method === method && call.url.pathname === pathname,
    'Phải gửi đúng phương thức và địa chỉ',
  );
}

function hasCsrf(call: CapturedCall): boolean {
  return new Headers(call.init?.headers).get('X-CSRF-Token') === CSRF_VALUE;
}

/** So từng khóa trong bộ nhớ. Thiếu khóa, thừa khóa hay sai giá trị đều hỏng. */
function expectBody(call: CapturedCall, expected: Record<string, unknown>, label: string): void {
  const body = readBody(call);
  expectExactIdSet(Object.keys(body), Object.keys(expected), label);
  expectSafe(
    Object.entries(expected).every(([key, value]) => body[key] === value),
    'Giá trị trong thân yêu cầu phải đúng',
  );
}

const CUSTOMER_INPUT: CreateCustomerInput = {
  name: '  Ngân hàng Mẫu  ',
  alias: null,
  register_address: 'Số 1 Đường Mẫu',
  email: 'ngan.hang@example.com',
  level: 'MEDIUM',
  active: false,
};

const BRANCH_INPUT: CreateBranchInput = {
  name: '  Chi nhánh Mẫu  ',
  address: null,
  type: null,
  cit_company: 'CIT Mẫu',
  latitude: 0,
  longitude: -0.5,
};

const CONTACT_INPUT: CreateContactInput = {
  name: '  Liên Hệ Mẫu  ',
  gender: 'FEMALE',
  title: null,
  duty: 'Việc mẫu',
  office_phone: null,
  mobile_phone: '0900000301',
  home_phone: null,
  email: 'lien.he@example.com',
};

const CONFIG_INPUT: UpdateCustomerConfigInput = {
  bank_notify_config: {
    to: ['nhan.2@example.com', 'nhan.1@example.com'],
    cc: [],
    events: {
      NEW: true,
      ASSIGN: false,
      PAUSE: false,
      ARRIVED: false,
      SOLVING: false,
      SOLVED: false,
      APPROVAL: true,
    },
  },
  d10_review_rules: [
    { match: 'contains', pattern: ' Mẫu ' },
    { match: 'prefix', pattern: 'Đầu' },
  ],
  base_version: 5,
};

describe('customer, branch, contact and config endpoints (@vpm/api-client — CU-01, CU-02)', () => {
  it('10-C1.1: createCustomer gửi POST /customers có CSRF, đủ sáu khóa, giữ active=false, không có base_version', async () => {
    const { http, captured } = setup({ id: 7 }, 201);
    const result = await createCustomer(http, CUSTOMER_INPUT);
    const call = onlyCall(captured);
    expectTarget(call, 'POST', '/api/v1/customers');
    expectSafe(hasCsrf(call), 'POST /customers phải có CSRF');
    expectBody(
      call,
      {
        name: 'Ngân hàng Mẫu',
        alias: null,
        register_address: 'Số 1 Đường Mẫu',
        email: 'ngan.hang@example.com',
        level: 'MEDIUM',
        active: false,
      },
      'Khóa thân POST /customers',
    );
    expectSafe(result.id === 7, 'createCustomer phải trả CustomerDto');
  });

  it('10-C1.2: updateCustomer gửi PUT /customers/:id có CSRF, giữ active=false và base_version', async () => {
    const { http, captured } = setup({ id: 9 });
    const input: UpdateCustomerInput = { ...CUSTOMER_INPUT, level: null, base_version: 7 };
    const result = await updateCustomer(http, 9, input);
    const call = onlyCall(captured);
    expectTarget(call, 'PUT', '/api/v1/customers/9');
    expectSafe(hasCsrf(call), 'PUT /customers/:id phải có CSRF');
    expectBody(
      call,
      {
        name: 'Ngân hàng Mẫu',
        alias: null,
        register_address: 'Số 1 Đường Mẫu',
        email: 'ngan.hang@example.com',
        level: null,
        active: false,
        base_version: 7,
      },
      'Khóa thân PUT /customers/:id',
    );
    expectSafe(result.id === 9, 'updateCustomer phải trả CustomerDto');
  });

  it('10-C1.3: createBranch gửi POST đúng khách hàng, giữ tọa độ 0, không có base_version', async () => {
    const { http, captured } = setup({ id: 11 }, 201);
    const result = await createBranch(http, 9, BRANCH_INPUT);
    const call = onlyCall(captured);
    expectTarget(call, 'POST', '/api/v1/customers/9/branches');
    expectSafe(hasCsrf(call), 'POST chi nhánh phải có CSRF');
    expectBody(
      call,
      {
        name: 'Chi nhánh Mẫu',
        address: null,
        type: null,
        cit_company: 'CIT Mẫu',
        latitude: 0,
        longitude: -0.5,
      },
      'Khóa thân POST chi nhánh',
    );
    expectSafe(result.id === 11, 'createBranch phải trả BranchDto');
  });

  it('10-C1.4: updateBranch gửi PUT đúng khách hàng, đúng chi nhánh, có base_version', async () => {
    const { http, captured } = setup({ id: 12 });
    const input: UpdateBranchInput = { ...BRANCH_INPUT, type: 'OFFSITE', base_version: 3 };
    const result = await updateBranch(http, 9, 12, input);
    const call = onlyCall(captured);
    expectTarget(call, 'PUT', '/api/v1/customers/9/branches/12');
    expectSafe(hasCsrf(call), 'PUT chi nhánh phải có CSRF');
    expectBody(
      call,
      {
        name: 'Chi nhánh Mẫu',
        address: null,
        type: 'OFFSITE',
        cit_company: 'CIT Mẫu',
        latitude: 0,
        longitude: -0.5,
        base_version: 3,
      },
      'Khóa thân PUT chi nhánh',
    );
    expectSafe(result.id === 12, 'updateBranch phải trả BranchDto');
  });

  it('10-C1.6: createContact gửi POST đúng khách hàng có CSRF, đủ tám khóa, không có base_version', async () => {
    const { http, captured } = setup({ id: 13 }, 201);
    const result = await createContact(http, 9, CONTACT_INPUT);
    const call = onlyCall(captured);
    expectTarget(call, 'POST', '/api/v1/customers/9/contacts');
    expectSafe(hasCsrf(call), 'POST liên hệ phải có CSRF');
    expectBody(
      call,
      {
        name: 'Liên Hệ Mẫu',
        gender: 'FEMALE',
        title: null,
        duty: 'Việc mẫu',
        office_phone: null,
        mobile_phone: '0900000301',
        home_phone: null,
        email: 'lien.he@example.com',
      },
      'Khóa thân POST liên hệ',
    );
    expectSafe(result.id === 13, 'createContact phải trả ContactDto');
  });

  it('10-C1.7: updateContact gửi PUT đúng khách hàng, đúng liên hệ, có base_version', async () => {
    const { http, captured } = setup({ id: 14 });
    const input: UpdateContactInput = { ...CONTACT_INPUT, email: null, base_version: 3 };
    const result = await updateContact(http, 9, 14, input);
    const call = onlyCall(captured);
    expectTarget(call, 'PUT', '/api/v1/customers/9/contacts/14');
    expectSafe(hasCsrf(call), 'PUT liên hệ phải có CSRF');
    expectBody(
      call,
      {
        name: 'Liên Hệ Mẫu',
        gender: 'FEMALE',
        title: null,
        duty: 'Việc mẫu',
        office_phone: null,
        mobile_phone: '0900000301',
        home_phone: null,
        email: null,
        base_version: 3,
      },
      'Khóa thân PUT liên hệ',
    );
    expectSafe(result.id === 14, 'updateContact phải trả ContactDto');
  });

  it('10-C1.8: listContacts gửi GET đúng khách hàng, có q, page, page_size và signal', async () => {
    const { http, captured } = setup({ items: [], total: 0 });
    const { signal } = new AbortController();
    await listContacts(http, 9, { q: 'Mẫu', page: 2, page_size: 50 }, signal);
    const call = onlyCall(captured);
    expectTarget(call, 'GET', '/api/v1/customers/9/contacts');
    const params = call.url.searchParams;
    expectExactIdSet([...params.keys()], ['q', 'page', 'page_size'], 'Tham số GET liên hệ');
    expectSafe(
      params.get('q') === 'Mẫu' && params.get('page') === '2' && params.get('page_size') === '50',
      'Tham số GET liên hệ phải đúng',
    );
    expectSafe(call.init?.signal === signal, 'GET liên hệ phải nhận signal');
  });

  it('10-C1.9: getCustomerConfig gửi GET đúng khách hàng và signal', async () => {
    const { http, captured } = setup({ is_default: true, version: null });
    const { signal } = new AbortController();
    const result = await getCustomerConfig(http, 9, signal);
    const call = onlyCall(captured);
    expectTarget(call, 'GET', '/api/v1/customers/9/config');
    expectSafe(call.init?.signal === signal, 'GET cấu hình phải nhận signal');
    expectSafe(result.is_default, 'getCustomerConfig phải trả CustomerConfigDto');
  });

  it.each([
    ['số', 5],
    ['null của lần lưu đầu', null],
  ] as const)(
    '10-C1.10: updateCustomerConfig gửi PUT có CSRF, giữ thứ tự, base_version là %s',
    async (_label, version) => {
      const { http, captured } = setup({ is_default: false, version: 6 });
      const result = await updateCustomerConfig(http, 9, {
        ...CONFIG_INPUT,
        base_version: version,
      });
      const call = onlyCall(captured);
      expectTarget(call, 'PUT', '/api/v1/customers/9/config');
      expectSafe(hasCsrf(call), 'PUT cấu hình phải có CSRF');
      expectSafe(
        JSON.stringify(readBody(call)) ===
          JSON.stringify({
            bank_notify_config: {
              to: ['nhan.2@example.com', 'nhan.1@example.com'],
              cc: [],
              events: {
                NEW: true,
                ASSIGN: false,
                PAUSE: false,
                ARRIVED: false,
                SOLVING: false,
                SOLVED: false,
                APPROVAL: true,
              },
            },
            d10_review_rules: [
              { match: 'contains', pattern: 'Mẫu' },
              { match: 'prefix', pattern: 'Đầu' },
            ],
            base_version: version,
          }),
        'Thân PUT cấu hình phải đúng giá trị và thứ tự',
      );
      expectSafe(result.version === 6, 'updateCustomerConfig phải trả CustomerConfigDto');
    },
  );

  it.each([
    [
      'createCustomer',
      (http: ReturnType<typeof createHttp>) =>
        createCustomer(http, { ...CUSTOMER_INPUT, name: ' ' }),
    ],
    [
      'updateCustomer',
      (http: ReturnType<typeof createHttp>) =>
        updateCustomer(http, 9, { ...CUSTOMER_INPUT, base_version: 0 }),
    ],
    [
      'createBranch',
      (http: ReturnType<typeof createHttp>) =>
        createBranch(http, 9, { ...BRANCH_INPUT, latitude: 91 }),
    ],
    [
      'updateBranch',
      (http: ReturnType<typeof createHttp>) =>
        updateBranch(http, 9, 12, { ...BRANCH_INPUT, base_version: 0 }),
    ],
    [
      'createContact',
      (http: ReturnType<typeof createHttp>) =>
        createContact(http, 9, { ...CONTACT_INPUT, mobile_phone: ' ' }),
    ],
    [
      'updateContact',
      (http: ReturnType<typeof createHttp>) =>
        updateContact(http, 9, 14, { ...CONTACT_INPUT, base_version: 0 }),
    ],
    [
      'updateCustomerConfig',
      (http: ReturnType<typeof createHttp>) =>
        updateCustomerConfig(http, 9, {
          ...CONFIG_INPUT,
          bank_notify_config: { ...CONFIG_INPUT.bank_notify_config, cc: ['sai'] },
        }),
    ],
  ])('10-C1.5: %s sai schema thì bị chặn trước HTTP', async (_name, run) => {
    const { http, captured } = setup({});
    let rejected = false;
    try {
      await run(http);
    } catch {
      rejected = true;
    }
    expectSafe(rejected && captured.length === 0, 'Sai schema thì không được gửi yêu cầu');
  });
});
