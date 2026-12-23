import type { CreateRoleInput, UpdateRoleInput } from '@vpm/shared';
import { describe, expect, it, vi } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../apps/web/e2e/helpers-core.js';
import { createHttp, createRole, updateRole } from '../src/index.js';

const CSRF_VALUE = 'csrf-roles-test';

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

describe('role write endpoints (@vpm/api-client — AD-01)', () => {
  it('08-C2.1: createRole gửi POST /roles có CSRF, đủ bốn khóa, không có base_version', async () => {
    const { http, captured } = setup({ id: 7 }, 201);
    const input: CreateRoleInput = {
      code: 'QL_KHO',
      name_vi: '  Quản lý kho  ',
      name_en: 'Warehouse manager',
      permissions: ['equipment.view', 'customer.view'],
    };
    const result = await createRole(http, input);
    const call = onlyCall(captured);
    expect(call.url.pathname).toBe('/api/v1/roles');
    expect(call.init?.method).toBe('POST');
    expectSafe(hasCsrf(call), 'POST /roles phải có CSRF');
    const body = readBody(call);
    expectExactIdSet(
      Object.keys(body),
      ['code', 'name_vi', 'name_en', 'permissions'],
      'Khóa thân POST /roles',
    );
    expectSafe(
      body['code'] === 'QL_KHO' &&
        body['name_vi'] === 'Quản lý kho' &&
        body['name_en'] === 'Warehouse manager' &&
        JSON.stringify(body['permissions']) === '["equipment.view","customer.view"]',
      'Giá trị thân POST /roles phải đúng',
    );
    expectSafe(result.id === 7, 'createRole phải trả RoleDto');
  });

  it('08-C2.2: updateRole gửi PUT /roles/:id có CSRF, giữ permissions rỗng, có base_version, không có code', async () => {
    const { http, captured } = setup({ id: 9 });
    const input: UpdateRoleInput = {
      name_vi: 'Người ký',
      name_en: 'Signer',
      permissions: [],
      base_version: 7,
    };
    const result = await updateRole(http, 9, input);
    const call = onlyCall(captured);
    expect(call.url.pathname).toBe('/api/v1/roles/9');
    expect(call.init?.method).toBe('PUT');
    expectSafe(hasCsrf(call), 'PUT /roles/:id phải có CSRF');
    const body = readBody(call);
    expectExactIdSet(
      Object.keys(body),
      ['name_vi', 'name_en', 'permissions', 'base_version'],
      'Khóa thân PUT /roles/:id',
    );
    expectSafe(
      body['name_vi'] === 'Người ký' &&
        body['name_en'] === 'Signer' &&
        JSON.stringify(body['permissions']) === '[]' &&
        body['base_version'] === 7,
      'Giá trị thân PUT /roles/:id phải đúng',
    );
    expectSafe(result.id === 9, 'updateRole phải trả RoleDto');
  });

  it('08-C2.3: thân sai schema bị chặn trước HTTP', async () => {
    const { http, captured } = setup({});
    const attempts = [
      () => createRole(http, { code: 'ql_kho', name_vi: 'A', name_en: 'A', permissions: [] }),
      () => updateRole(http, 9, { name_vi: ' ', name_en: 'A', permissions: [], base_version: 1 }),
      () => updateRole(http, 9, { name_vi: 'A', name_en: 'A', permissions: [], base_version: 0 }),
    ];
    for (const attempt of attempts) {
      let rejected = false;
      try {
        await attempt();
      } catch {
        rejected = true;
      }
      expectSafe(rejected && captured.length === 0, 'Sai schema thì không được gửi yêu cầu');
    }
  });
});
