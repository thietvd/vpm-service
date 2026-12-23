import type {
  CreateBranchInput,
  CreateCustomerInput,
  UpdateBranchInput,
  UpdateCustomerInput,
} from '@vpm/shared';
import { describe, it, vi } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../apps/web/e2e/helpers-core.js';
import {
  createBranch,
  createCustomer,
  createHttp,
  updateBranch,
  updateCustomer,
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

describe('customer and branch write endpoints (@vpm/api-client — CU-01, CU-02)', () => {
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
