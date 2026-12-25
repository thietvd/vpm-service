import type { CreateUserInput, UpdateUserInput } from '@vpm/shared';
import { describe, expect, it, vi } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../apps/web/e2e/helpers-core.js';
import {
  createHttp,
  createUser,
  getCustomer,
  getUser,
  listRoles,
  resetUserPassword,
  updateUser,
} from '../src/index.js';

const CSRF_VALUE = 'csrf-users-test';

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
  return JSON.parse(call.init?.body as string) as Record<string, unknown>;
}

function hasCsrf(call: CapturedCall): boolean {
  return new Headers(call.init?.headers).get('X-CSRF-Token') === CSRF_VALUE;
}

function expectKeys(body: Record<string, unknown>, expected: readonly string[], label: string) {
  expectExactIdSet(Object.keys(body), expected, label);
}

describe('users, roles, customer endpoints (@vpm/api-client — AD-01)', () => {
  it('08-C1.1: getUser, listRoles, getCustomer dùng GET đúng đường dẫn, truyền signal', async () => {
    const controller = new AbortController();
    const cases = [
      {
        path: '/api/v1/users/12',
        reply: { id: 12 },
        run: (http: ReturnType<typeof createHttp>) => getUser(http, 12, controller.signal),
      },
      {
        path: '/api/v1/roles',
        reply: [{ id: 1 }],
        run: (http: ReturnType<typeof createHttp>) => listRoles(http, controller.signal),
      },
      {
        path: '/api/v1/customers/34',
        reply: { id: 34 },
        run: (http: ReturnType<typeof createHttp>) => getCustomer(http, 34, controller.signal),
      },
    ];
    for (const item of cases) {
      const { http, captured } = setup(item.reply);
      const result = await item.run(http);
      const call = onlyCall(captured);
      expect(call.url.pathname).toBe(item.path);
      expect(call.url.search).toBe('');
      expect(call.init?.method).toBe('GET');
      expectSafe(call.init?.signal === controller.signal, 'GET phải truyền đúng signal');
      expectSafe(call.init?.body == null, 'GET không có thân');
      expectSafe(
        JSON.stringify(result) === JSON.stringify(item.reply),
        'GET phải trả nguyên dữ liệu',
      );
    }
  });

  it('08-C1.2: createUser gửi POST /users có CSRF, giữ false và mảng rỗng, không tự thêm khóa liên kết', async () => {
    const reply = { user: { id: 7 }, temp_password: 'tam-client-1' };
    const { http, captured } = setup(reply, 201);
    const input: CreateUserInput = {
      username: 'nguoi.moi',
      full_name: 'Người Mới',
      email: null,
      phone: null,
      locale: 'vi',
      role_codes: ['CUSTOMER_SIGNER'],
      station_ids: [],
      all_stations: false,
      customer_id: 5,
      branch_ids: [],
    };
    const result = await createUser(http, input);
    const call = onlyCall(captured);
    expect(call.url.pathname).toBe('/api/v1/users');
    expect(call.init?.method).toBe('POST');
    expectSafe(hasCsrf(call), 'POST /users phải có CSRF');
    const body = readBody(call);
    expectKeys(
      body,
      [
        'username',
        'full_name',
        'email',
        'phone',
        'locale',
        'role_codes',
        'station_ids',
        'all_stations',
        'customer_id',
        'branch_ids',
      ],
      'Khóa thân POST /users',
    );
    expectSafe(
      body['username'] === 'nguoi.moi' &&
        body['full_name'] === 'Người Mới' &&
        body['email'] === null &&
        body['phone'] === null &&
        body['locale'] === 'vi' &&
        body['all_stations'] === false &&
        body['customer_id'] === 5 &&
        JSON.stringify(body['role_codes']) === '["CUSTOMER_SIGNER"]' &&
        JSON.stringify(body['station_ids']) === '[]' &&
        JSON.stringify(body['branch_ids']) === '[]',
      'Giá trị thân POST /users phải giữ nguyên',
    );
    expectSafe(
      result.user.id === 7 && result.temp_password === reply.temp_password,
      'createUser phải trả đủ phản hồi',
    );
  });

  it('08-C1.3, V-W1: updateUser gửi PUT /users/:id có CSRF, đủ khóa bắt buộc, giữ false và mảng rỗng', async () => {
    const { http, captured } = setup({ id: 9 });
    const input: UpdateUserInput = {
      full_name: 'Tên Sửa',
      email: 'a@example.com',
      phone: null,
      locale: 'en',
      role_codes: [],
      station_ids: [],
      all_stations: true,
      customer_id: null,
      locked: false,
      base_version: 7,
    };
    const result = await updateUser(http, 9, input);
    const call = onlyCall(captured);
    expect(call.url.pathname).toBe('/api/v1/users/9');
    expect(call.init?.method).toBe('PUT');
    expectSafe(hasCsrf(call), 'PUT /users/:id phải có CSRF');
    const body = readBody(call);
    expectKeys(
      body,
      [
        'full_name',
        'email',
        'phone',
        'locale',
        'role_codes',
        'station_ids',
        'all_stations',
        'customer_id',
        'locked',
        'base_version',
      ],
      'Khóa thân PUT /users/:id',
    );
    expectSafe(
      body['locked'] === false &&
        body['all_stations'] === true &&
        body['email'] === 'a@example.com' &&
        body['customer_id'] === null &&
        JSON.stringify(body['role_codes']) === '[]' &&
        JSON.stringify(body['station_ids']) === '[]',
      'PUT phải giữ false, null và mảng rỗng',
    );
    expectSafe(body['base_version'] === 7, 'V-W1: PUT phải gửi đúng base_version đã nhận');
    expectSafe(result.id === 9, 'updateUser phải trả UserDto');
  });

  it('08-C1.4: resetUserPassword gửi POST thân {} tới đúng id, có CSRF', async () => {
    const reply = { temp_password: 'tam-client-2' };
    const { http, captured } = setup(reply);
    const result = await resetUserPassword(http, 15);
    const call = onlyCall(captured);
    expect(call.url.pathname).toBe('/api/v1/users/15/reset-password');
    expect(call.init?.method).toBe('POST');
    expectSafe(hasCsrf(call), 'POST cấp lại phải có CSRF');
    expectSafe(call.init?.body === '{}', 'Thân cấp lại phải là {}');
    expectSafe(
      result.temp_password === reply.temp_password,
      'resetUserPassword phải trả đủ phản hồi',
    );
  });

  it('08-C1.5: thân sai schema bị chặn trước HTTP', async () => {
    const { http, captured } = setup({});
    const invalid = {
      full_name: 'Thiếu trạm',
      email: null,
      phone: null,
      locale: 'vi',
      role_codes: [],
      station_ids: [],
      all_stations: false,
      customer_id: null,
      locked: false,
      base_version: 7,
    } satisfies UpdateUserInput;
    let rejected = false;
    try {
      await updateUser(http, 9, invalid);
    } catch {
      rejected = true;
    }
    expectSafe(rejected && captured.length === 0, 'Sai schema thì không được gửi yêu cầu');
  });
});
