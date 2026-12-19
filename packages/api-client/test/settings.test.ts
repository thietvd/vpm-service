import type { SystemSettingsPatch, SystemSettingsResponse } from '@vpm/shared';
import { describe, expect, it, vi } from 'vitest';
import { createHttp, getSettings, updateSettings } from '../src/index.js';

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
