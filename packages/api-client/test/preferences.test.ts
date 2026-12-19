import {
  MAX_FILTERS_JSON_BYTES,
  MAX_PREFERENCE_COLUMNS,
  type UpsertPreferenceInput,
  type UserPreferenceDto,
} from '@vpm/shared';
import { describe, expect, it, vi } from 'vitest';
import { createHttp, getPreference, upsertPreference } from '../src/index.js';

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

describe('user preference endpoints (@vpm/api-client)', () => {
  it('getPreference calls GET /me/preferences?screen_code=... with AbortSignal and supports null defaults', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const payload: UserPreferenceDto = {
      screen_code: 'AD-05',
      columns_json: null,
      filters_json: null,
    };

    const fetchMock = vi.fn<typeof fetch>((input, init) => {
      calls.push({ url: inputToUrl(input), init });
      return Promise.resolve(jsonResponse(payload));
    });

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    const controller = new AbortController();

    const res = await getPreference(http, { screen_code: 'AD-05' }, controller.signal);

    expect(res).toEqual(payload);
    expect(calls).toHaveLength(1);
    const parsed = new URL(calls[0]!.url);
    expect(parsed.pathname).toBe('/api/v1/me/preferences');
    expect(parsed.searchParams.get('screen_code')).toBe('AD-05');
    expect(calls[0]?.init?.method).toBe('GET');
    expect(calls[0]?.init?.credentials).toBe('include');
    expect(calls[0]?.init?.signal).toBe(controller.signal);
  });

  it('getPreference rejects invalid screen_code before issuing fetch', async () => {
    const fetchMock = vi.fn<typeof fetch>(() => Promise.resolve(jsonResponse({})));
    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });

    await expect(getPreference(http, { screen_code: 'AD-05-tab' })).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('upsertPreference sends PUT /me/preferences with CSRF and always includes screen_code, columns_json, filters_json (preserving false)', async () => {
    let seenUrl = '';
    let seenMethod: string | undefined;
    let seenCredentials: RequestCredentials | undefined;
    let seenCsrfMatched = false;
    let sentBody: Record<string, unknown> | null = null;

    const csrfToken = 'csrf-pref-1';
    const returnedDto: UserPreferenceDto = {
      screen_code: 'CU-01',
      columns_json: ['name', 'active'],
      filters_json: { active: false },
    };

    const fetchMock = vi.fn<typeof fetch>((input, init) => {
      seenUrl = inputToUrl(input);
      seenMethod = init?.method;
      seenCredentials = init?.credentials;
      const headers = new Headers(init?.headers);
      seenCsrfMatched = headers.get('X-CSRF-Token') === csrfToken;
      sentBody = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<
        string,
        unknown
      >;
      return Promise.resolve(jsonResponse(returnedDto));
    });

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    http.setCsrfToken(csrfToken);

    const payload: UpsertPreferenceInput = {
      screen_code: 'CU-01',
      columns_json: ['name', 'active'],
      filters_json: { active: false },
    };

    const res = await upsertPreference(http, payload);

    expect(res).toEqual(returnedDto);
    expect(seenUrl).toBe('http://localhost/api/v1/me/preferences');
    expect(seenMethod).toBe('PUT');
    expect(seenCredentials).toBe('include');
    expect(seenCsrfMatched).toBe(true);
    expect(sentBody).not.toBeNull();
    expect(Object.keys(sentBody!).sort()).toEqual(['columns_json', 'filters_json', 'screen_code']);
    expect(sentBody).toEqual({
      screen_code: 'CU-01',
      columns_json: ['name', 'active'],
      filters_json: { active: false },
    });
  });

  it('upsertPreference validates with upsertPreferenceSchema before fetch: blocks >100 columns, >100-char column name, >10KB filters_json, invalid screen_code', async () => {
    const fetchMock = vi.fn<typeof fetch>(() => Promise.resolve(jsonResponse({})));
    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    http.setCsrfToken('csrf-pref-2');

    const tooManyColumns = Array.from({ length: MAX_PREFERENCE_COLUMNS + 1 }, (_, i) => `col_${i}`);
    await expect(
      upsertPreference(http, {
        screen_code: 'AD-05',
        columns_json: tooManyColumns,
        filters_json: {},
      }),
    ).rejects.toThrow();

    await expect(
      upsertPreference(http, {
        screen_code: 'AD-05',
        columns_json: ['a'.repeat(101)],
        filters_json: {},
      }),
    ).rejects.toThrow();

    await expect(
      upsertPreference(http, {
        screen_code: 'AD-05',
        columns_json: ['at'],
        filters_json: { entity: 'x'.repeat(MAX_FILTERS_JSON_BYTES + 10) },
      }),
    ).rejects.toThrow();

    await expect(
      upsertPreference(http, {
        screen_code: 'ad-05',
        columns_json: ['at'],
        filters_json: {},
      }),
    ).rejects.toThrow();

    expect(fetchMock).not.toHaveBeenCalled();
  });
});
