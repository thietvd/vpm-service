import type {
  CatalogItemDto,
  SystemSettingsPatch,
  SystemSettingsResponse,
  UpsertCatalogInput,
} from '@vpm/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  createHttp,
  getSettings,
  listCatalog,
  updateSettings,
  upsertCatalog,
} from '../src/index.js';

function expectSafe(condition: boolean, fixedMessage: string): void {
  if (condition !== true) {
    throw new Error(fixedMessage);
  }
}

function expectExactKeys(
  actual: readonly string[],
  expected: readonly string[],
  fixedMessage: string,
): void {
  const actualSet = new Set(actual);
  const expectedSet = new Set(expected);
  const missing = [...expectedSet].filter((k) => !actualSet.has(k)).length;
  const extra = [...actualSet].filter((k) => !expectedSet.has(k)).length;
  const repeated = actual.length - actualSet.size;
  expectSafe(missing + extra + repeated === 0, fixedMessage);
}

function expectSettingsDtoEqual(
  actual: SystemSettingsResponse,
  expected: SystemSettingsResponse,
  fixedMessage: string,
): void {
  const expectedKeys = Object.keys(expected) as Array<keyof SystemSettingsResponse>;
  expectExactKeys(Object.keys(actual), expectedKeys, fixedMessage);
  for (const key of expectedKeys) {
    expectSafe(
      actual[key].value === expected[key].value && actual[key].default === expected[key].default,
      fixedMessage,
    );
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function inputToUrl(input: string | URL | Request): string {
  if (typeof input === 'string') {
    return input;
  }
  return input instanceof URL ? input.href : input.url;
}

function getHeader(headers: HeadersInit | undefined, name: string): string | null {
  return new Headers(headers).get(name);
}

const SAMPLE_RESPONSE: SystemSettingsResponse = {
  timezone: { value: '+07:00', default: '+07:00' },
  bam_don_threshold_seconds: { value: 90, default: 60 },
  offline_max_delay_hours: { value: 12, default: 24 },
  eml_retention_months: { value: 36, default: 24 },
  'auth.max_failed_logins': { value: 7, default: 5 },
  'auth.lockout_minutes': { value: 20, default: 15 },
  'auth.session_idle_minutes': { value: 45, default: 30 },
  'auth.session_absolute_hours': { value: 24, default: 12 },
  'email.queue_wait_minutes': { value: 20, default: 15 },
  'email.queue_max_waiting': { value: 5, default: 10 },
};

describe('settings endpoints (@vpm/api-client — AD-04)', () => {
  it('getSettings calls GET /settings without body, with credentials include and optional AbortSignal', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetchMock = vi.fn<typeof fetch>((input, init) => {
      calls.push({ url: inputToUrl(input), init });
      return Promise.resolve(jsonResponse(SAMPLE_RESPONSE, 200));
    });

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    const controller = new AbortController();

    const result = await getSettings(http, controller.signal);

    expectSettingsDtoEqual(result, SAMPLE_RESPONSE, 'GET /settings response must match fixture');
    expectSafe(calls.length === 1, 'Expected exactly one GET /settings request');

    const firstCall = calls[0]!;
    const parsed = new URL(firstCall.url);
    expect(parsed.pathname).toBe('/api/v1/settings');
    expect(firstCall.init?.method).toBe('GET');
    expect(firstCall.init?.credentials).toBe('include');
    expect(firstCall.init?.signal).toBe(controller.signal);
    expectSafe(firstCall.init?.body === undefined, 'GET /settings must not send a request body');
  });

  it('updateSettings calls PUT /settings with exact flat patch body, CSRF header, credentials include and optional AbortSignal', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetchMock = vi.fn<typeof fetch>((input, init) => {
      calls.push({ url: inputToUrl(input), init });
      return Promise.resolve(jsonResponse(SAMPLE_RESPONSE, 200));
    });

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    const csrfValue = 'csrf-settings-update';
    http.setCsrfToken(csrfValue);

    const controller = new AbortController();
    const patch: SystemSettingsPatch = {
      'auth.lockout_minutes': 20,
    };

    const result = await updateSettings(http, patch, controller.signal);

    expectSettingsDtoEqual(result, SAMPLE_RESPONSE, 'PUT /settings response must match fixture');
    expectSafe(calls.length === 1, 'Expected exactly one PUT /settings request');

    const firstCall = calls[0]!;
    const parsed = new URL(firstCall.url);
    expect(parsed.pathname).toBe('/api/v1/settings');
    expect(firstCall.init?.method).toBe('PUT');
    expect(firstCall.init?.credentials).toBe('include');
    expect(firstCall.init?.signal).toBe(controller.signal);
    expectSafe(
      getHeader(firstCall.init?.headers, 'X-CSRF-Token') === csrfValue,
      'PUT /settings must include the active X-CSRF-Token header',
    );

    const rawBody = firstCall.init?.body;
    expectSafe(typeof rawBody === 'string', 'PUT /settings body must be serialized JSON string');
    const sentBody = JSON.parse(rawBody as string) as Record<string, unknown>;
    expectExactKeys(
      Object.keys(sentBody),
      ['auth.lockout_minutes'],
      'PUT /settings body must contain only auth.lockout_minutes',
    );
    expectSafe(
      sentBody['auth.lockout_minutes'] === 20,
      'PUT /settings body must carry exact auth.lockout_minutes value',
    );
  });

  it('updateSettings forwards patch verbatim over HTTP without client-side schema parsing', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetchMock = vi.fn<typeof fetch>((input, init) => {
      calls.push({ url: inputToUrl(input), init });
      return Promise.resolve(jsonResponse({ code: 'VALIDATION_FAILED', message: 'invalid' }, 400));
    });

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    http.setCsrfToken('csrf-settings-raw');

    let caughtStatus: number | null = null;
    let caughtCode: string | null = null;
    try {
      await updateSettings(http, { 'auth.lockout_minutes': 0 });
    } catch (err) {
      if (err && typeof err === 'object') {
        caughtStatus = 'status' in err && typeof err.status === 'number' ? err.status : null;
        caughtCode = 'code' in err && typeof err.code === 'string' ? err.code : null;
      }
    }

    expectSafe(
      calls.length === 1,
      'updateSettings must still send PUT /settings without pre-parse',
    );
    const sentBody = JSON.parse(calls[0]!.init!.body as string) as Record<string, unknown>;
    expectExactKeys(
      Object.keys(sentBody),
      ['auth.lockout_minutes'],
      'PUT /settings must forward exact patch key without adding extra keys',
    );
    expectSafe(
      sentBody['auth.lockout_minutes'] === 0,
      'PUT /settings must forward unparsed patch value to server',
    );
    expectSafe(
      caughtStatus === 400 && caughtCode === 'VALIDATION_FAILED',
      'updateSettings must surface server HTTP validation error via ApiRequestError',
    );
  });

  it('updateSettings preserves a single top-level key without adding extra keys', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetchMock = vi.fn<typeof fetch>((input, init) => {
      calls.push({ url: inputToUrl(input), init });
      return Promise.resolve(jsonResponse(SAMPLE_RESPONSE, 200));
    });

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    http.setCsrfToken('csrf-settings-top-level');

    await updateSettings(http, { bam_don_threshold_seconds: 120 });

    const sentBody = JSON.parse(calls[0]!.init!.body as string) as Record<string, unknown>;
    expectExactKeys(
      Object.keys(sentBody),
      ['bam_don_threshold_seconds'],
      'PUT /settings body must contain only bam_don_threshold_seconds',
    );
    expectSafe(
      sentBody['bam_don_threshold_seconds'] === 120,
      'PUT /settings body must carry exact bam_don_threshold_seconds value',
    );
  });
});

const SAMPLE_CATALOG_ITEMS: CatalogItemDto[] = [
  {
    id: 11,
    group: 'EQUIPMENT_TYPE',
    code: 'T200',
    parent_code: 'L1',
    label_vi: 'Máy A',
    label_en: 'Model A',
    sort: 0,
    active: true,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  },
];

function expectCatalogItemsEqual(
  actual: readonly CatalogItemDto[],
  expected: readonly CatalogItemDto[],
  fixedMessage: string,
): void {
  expectSafe(actual.length === expected.length, fixedMessage);
  for (let i = 0; i < expected.length; i += 1) {
    const a = actual[i]!;
    const e = expected[i]!;
    expectSafe(
      a.id === e.id &&
        a.group === e.group &&
        a.code === e.code &&
        a.parent_code === e.parent_code &&
        a.label_vi === e.label_vi &&
        a.label_en === e.label_en &&
        a.sort === e.sort &&
        a.active === e.active,
      fixedMessage,
    );
  }
}

describe('catalog endpoints (@vpm/api-client — AD-03)', () => {
  it('09-3: upsertCatalog calls PUT /catalog/:group with exact 6-key items, CSRF header, credentials include and AbortSignal', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetchMock = vi.fn<typeof fetch>((input, init) => {
      calls.push({ url: inputToUrl(input), init });
      return Promise.resolve(jsonResponse(SAMPLE_CATALOG_ITEMS, 200));
    });

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    const csrfValue = 'csrf-catalog-upsert';
    http.setCsrfToken(csrfValue);
    const controller = new AbortController();

    const payload: UpsertCatalogInput = {
      items: [
        {
          code: 'T200',
          parent_code: 'L1',
          label_vi: 'Máy A',
          label_en: 'Model A',
          sort: 0,
          active: true,
        },
      ],
    };

    const result = await upsertCatalog(http, 'EQUIPMENT_TYPE', payload, controller.signal);

    expectCatalogItemsEqual(
      result,
      SAMPLE_CATALOG_ITEMS,
      'PUT /catalog/:group response must match fixture',
    );
    expectSafe(calls.length === 1, 'Expected exactly one PUT /catalog request');

    const firstCall = calls[0]!;
    const parsed = new URL(firstCall.url);
    expect(parsed.pathname).toBe('/api/v1/catalog/EQUIPMENT_TYPE');
    expect(firstCall.init?.method).toBe('PUT');
    expect(firstCall.init?.credentials).toBe('include');
    expect(firstCall.init?.signal).toBe(controller.signal);
    expectSafe(
      getHeader(firstCall.init?.headers, 'X-CSRF-Token') === csrfValue,
      'PUT /catalog/:group must include the active X-CSRF-Token header',
    );

    const rawBody = firstCall.init?.body;
    expectSafe(typeof rawBody === 'string', 'PUT /catalog body must be JSON string');
    const sentBody = JSON.parse(rawBody as string) as {
      items?: Array<Record<string, unknown>>;
    };
    expectExactKeys(Object.keys(sentBody), ['items'], 'PUT /catalog body must only contain items');
    expectSafe(
      Array.isArray(sentBody.items) && sentBody.items.length === 1,
      'PUT /catalog items must contain exactly one entry',
    );
    const sentItem = sentBody.items![0]!;
    expectExactKeys(
      Object.keys(sentItem),
      ['code', 'parent_code', 'label_vi', 'label_en', 'sort', 'active'],
      'Catalog item payload must contain exact six keys',
    );
    expectSafe(
      sentItem['code'] === 'T200' &&
        sentItem['parent_code'] === 'L1' &&
        sentItem['label_vi'] === 'Máy A' &&
        sentItem['label_en'] === 'Model A' &&
        sentItem['sort'] === 0 &&
        sentItem['active'] === true,
      'Catalog item payload fields must match submitted input',
    );
  });

  it('09-4: listCatalog passes include_inactive=true and upsertCatalog preserves parent_code null and active false', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetchMock = vi.fn<typeof fetch>((input, init) => {
      calls.push({ url: inputToUrl(input), init });
      return Promise.resolve(jsonResponse(SAMPLE_CATALOG_ITEMS, 200));
    });

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    http.setCsrfToken('csrf-catalog-deactivate');

    await listCatalog(http, 'EQUIPMENT_TYPE', { include_inactive: true });
    await listCatalog(http, 'EQUIPMENT_TYPE');
    await upsertCatalog(http, 'EQUIPMENT_TYPE', {
      items: [
        {
          code: 'T200',
          parent_code: null,
          label_vi: 'Máy A',
          label_en: 'Model A',
          sort: 5,
          active: false,
        },
      ],
    });

    expectSafe(calls.length === 3, 'Expected two GET calls and one PUT call');
    const getAdminUrl = new URL(calls[0]!.url);
    expect(getAdminUrl.pathname).toBe('/api/v1/catalog/EQUIPMENT_TYPE');
    expectSafe(
      getAdminUrl.searchParams.get('include_inactive') === 'true',
      'Admin GET /catalog must send include_inactive=true',
    );
    const getDefaultUrl = new URL(calls[1]!.url);
    expectSafe(
      !getDefaultUrl.searchParams.has('include_inactive'),
      'Default GET /catalog must omit include_inactive',
    );

    const sentBody = JSON.parse(calls[2]!.init!.body as string) as {
      items: Array<Record<string, unknown>>;
    };
    const item = sentBody.items[0]!;
    expectSafe(
      item['parent_code'] === null && item['active'] === false,
      'PUT /catalog must preserve parent_code: null and active: false',
    );
  });

  it('upsertCatalog URL-encodes the group path segment with encodeURIComponent', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetchMock = vi.fn<typeof fetch>((input, init) => {
      calls.push({ url: inputToUrl(input), init });
      return Promise.resolve(jsonResponse([], 200));
    });

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    http.setCsrfToken('csrf-catalog-encode');

    await upsertCatalog(http, 'GROUP/WITH SPACE', { items: [] });

    expectSafe(calls.length === 1, 'Expected one PUT call for encoded group');
    const parsed = new URL(calls[0]!.url);
    expect(parsed.pathname).toBe('/api/v1/catalog/GROUP%2FWITH%20SPACE');
  });

  it('09-8: upsertCatalog forwards all 500 valid items intact and forwards invalid payloads verbatim without pre-parse', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetchMock = vi.fn<typeof fetch>((input, init) => {
      calls.push({ url: inputToUrl(input), init });
      if (calls.length === 1) {
        return Promise.resolve(jsonResponse([], 200));
      }
      return Promise.resolve(jsonResponse({ code: 'VALIDATION_FAILED', message: 'invalid' }, 400));
    });

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    http.setCsrfToken('csrf-catalog-500');

    const fiveHundred: UpsertCatalogInput = {
      items: Array.from({ length: 500 }, (_, i) => ({
        code: `C_${i + 1}`,
        parent_code: null,
        label_vi: `Nhãn ${i + 1}`,
        label_en: `Label ${i + 1}`,
        sort: i,
        active: true,
      })),
    };
    await upsertCatalog(http, 'OS', fiveHundred);

    const body500 = JSON.parse(calls[0]!.init!.body as string) as {
      items: Array<Record<string, unknown>>;
    };
    expectSafe(
      Array.isArray(body500.items) && body500.items.length === 500,
      'PUT /catalog must forward all 500 items without truncation',
    );
    for (let i = 0; i < 500; i += 1) {
      const actual = body500.items[i]!;
      const expected = fiveHundred.items[i]!;
      expectExactKeys(
        Object.keys(actual),
        ['code', 'parent_code', 'label_vi', 'label_en', 'sort', 'active'],
        'Each of the 500 catalog items must carry exact six keys',
      );
      expectSafe(
        actual['code'] === expected.code &&
          actual['parent_code'] === expected.parent_code &&
          actual['label_vi'] === expected.label_vi &&
          actual['label_en'] === expected.label_en &&
          actual['sort'] === expected.sort &&
          actual['active'] === expected.active,
        'Every item among all 500 catalog items must match input in exact order',
      );
    }

    const invalid501: UpsertCatalogInput = {
      items: Array.from({ length: 501 }, (_, i) => ({
        code: `X_${i + 1}`,
        parent_code: null,
        label_vi: `N ${i + 1}`,
        label_en: `L ${i + 1}`,
        sort: i,
        active: true,
      })),
    };
    let caughtStatus: number | null = null;
    let caughtCode: string | null = null;
    try {
      await upsertCatalog(http, 'OS', invalid501);
    } catch (err) {
      if (err && typeof err === 'object') {
        caughtStatus = 'status' in err && typeof err.status === 'number' ? err.status : null;
        caughtCode = 'code' in err && typeof err.code === 'string' ? err.code : null;
      }
    }

    expectSafe(
      calls.length === 2,
      'upsertCatalog must still send 501-item payload without pre-parse',
    );
    const body501 = JSON.parse(calls[1]!.init!.body as string) as { items: unknown[] };
    expectSafe(body501.items.length === 501, 'PUT /catalog must forward all 501 items verbatim');
    expectSafe(
      caughtStatus === 400 && caughtCode === 'VALIDATION_FAILED',
      'upsertCatalog must surface server 400 VALIDATION_FAILED',
    );
  });
});
