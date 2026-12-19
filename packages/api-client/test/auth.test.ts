import type { MeDto, UpdateMeInput } from '@vpm/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  ApiRequestError,
  changePassword,
  createHttp,
  getMe,
  login,
  logout,
  updateMe,
} from '../src/index.js';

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

function sampleMe(overrides: Partial<MeDto> = {}): MeDto {
  return {
    id: 1,
    username: 'admin',
    full_name: 'Admin User',
    email: 'admin@example.com',
    phone: '0900000001',
    locale: 'vi',
    must_change_password: false,
    roles: ['ADMIN'],
    permissions: ['user.manage'],
    stations: { all: true, ids: [] },
    team_id: null,
    csrf_token: 'sample-csrf-1',
    ...overrides,
  };
}

describe('auth and me endpoints', () => {
  it('login posts to /auth/login without CSRF and skips onUnauthorized on 401', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetchMock = vi.fn<typeof fetch>((input, init) => {
      calls.push({ url: inputToUrl(input), init });
      return Promise.resolve(
        jsonResponse({ code: 'INVALID_CREDENTIALS', message: 'Invalid' }, 401),
      );
    });

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    http.setCsrfToken('existing-csrf');
    const onUnauth = vi.fn();
    http.onUnauthorized(onUnauth);

    await expect(
      login(http, { username: 'admin', password: 'sample-wrong-password' }),
    ).rejects.toMatchObject({
      status: 401,
      code: 'INVALID_CREDENTIALS',
    });

    expect(onUnauth).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('http://localhost/api/v1/auth/login');
    expect(calls[0]?.init?.method).toBe('POST');
    const headers = new Headers(calls[0]?.init?.headers);
    expect(headers.get('X-CSRF-Token')).toBeNull();
  });

  it('changePassword posts to /auth/password with CSRF token and resolves undefined on 204', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetchMock = vi.fn<typeof fetch>((input, init) => {
      calls.push({ url: inputToUrl(input), init });
      return Promise.resolve(new Response(null, { status: 204 }));
    });

    const csrfToken = 'csrf-for-password-change';
    const currentPwd = 'sample-old-pwd-1';
    const nextPwd = 'sample-new-pwd-2';

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    http.setCsrfToken(csrfToken);

    const res = await changePassword(http, {
      current_password: currentPwd,
      new_password: nextPwd,
    });

    expect(res).toBeUndefined();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('http://localhost/api/v1/auth/password');
    expect(calls[0]?.init?.method).toBe('POST');
    expect(calls[0]?.init?.credentials).toBe('include');

    const headers = new Headers(calls[0]?.init?.headers);
    const csrfMatched = headers.get('X-CSRF-Token') === csrfToken;
    expect(csrfMatched).toBe(true);

    const rawBody = typeof calls[0]?.init?.body === 'string' ? calls[0].init.body : '{}';
    const parsedBody = JSON.parse(rawBody) as Record<string, unknown>;
    expect(Object.keys(parsedBody).sort()).toEqual(['current_password', 'new_password']);
    const bodyMatched =
      parsedBody['current_password'] === currentPwd && parsedBody['new_password'] === nextPwd;
    expect(bodyMatched).toBe(true);
  });

  it('changePassword surfaces 422 CURRENT_PASSWORD_INVALID, PASSWORD_POLICY, and PASSWORD_REUSED', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ code: 'CURRENT_PASSWORD_INVALID', message: 'Wrong current' }, 422),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          { code: 'PASSWORD_POLICY', message: 'Weak', details: { reason: 'TOO_SHORT' } },
          422,
        ),
      )
      .mockResolvedValueOnce(jsonResponse({ code: 'PASSWORD_REUSED', message: 'Reused' }, 422));

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    http.setCsrfToken('csrf-token');

    await expect(
      changePassword(http, { current_password: 'p1', new_password: 'p2' }),
    ).rejects.toMatchObject({ status: 422, code: 'CURRENT_PASSWORD_INVALID' });

    await expect(
      changePassword(http, { current_password: 'p1', new_password: 'p2' }),
    ).rejects.toMatchObject({
      status: 422,
      code: 'PASSWORD_POLICY',
      details: { reason: 'TOO_SHORT' },
    });

    await expect(
      changePassword(http, { current_password: 'p1', new_password: 'p2' }),
    ).rejects.toMatchObject({ status: 422, code: 'PASSWORD_REUSED' });
  });

  it('updateMe puts only UpdateMeInput fields to /me with CSRF token and returns MeDto', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const updatedMe = sampleMe({
      full_name: 'Updated Name',
      email: 'updated@example.com',
      phone: null,
      locale: 'en',
    });
    const fetchMock = vi.fn<typeof fetch>((input, init) => {
      calls.push({ url: inputToUrl(input), init });
      return Promise.resolve(jsonResponse(updatedMe, 200));
    });

    const csrfToken = 'csrf-for-update-me';
    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    http.setCsrfToken(csrfToken);

    const payload: UpdateMeInput = {
      full_name: 'Updated Name',
      email: 'updated@example.com',
      phone: null,
      locale: 'en',
    };
    const result = await updateMe(http, payload);

    expect(result.full_name).toBe('Updated Name');
    expect(result.locale).toBe('en');
    expect(result.phone).toBeNull();

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('http://localhost/api/v1/me');
    expect(calls[0]?.init?.method).toBe('PUT');
    expect(calls[0]?.init?.credentials).toBe('include');

    const headers = new Headers(calls[0]?.init?.headers);
    const csrfMatched = headers.get('X-CSRF-Token') === csrfToken;
    expect(csrfMatched).toBe(true);

    const rawSentBody = typeof calls[0]?.init?.body === 'string' ? calls[0].init.body : '{}';
    const sentBody = JSON.parse(rawSentBody) as Record<string, unknown>;
    expect(Object.keys(sentBody).sort()).toEqual(['email', 'full_name', 'locale', 'phone']);
    expect(sentBody).toEqual(payload);
  });

  it('updateMe triggers onForbidden on 403 PASSWORD_CHANGE_REQUIRED and still rejects', async () => {
    const fetchMock = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        jsonResponse({ code: 'PASSWORD_CHANGE_REQUIRED', message: 'Must change' }, 403),
      ),
    );
    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    http.setCsrfToken('csrf-token');

    const forbiddenCodes: string[] = [];
    http.onForbidden((err) => {
      forbiddenCodes.push(err.code);
    });

    let caught: unknown;
    try {
      await updateMe(http, {
        full_name: 'Name',
        email: null,
        phone: null,
        locale: 'vi',
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiRequestError);
    expect((caught as ApiRequestError).status).toBe(403);
    expect((caught as ApiRequestError).code).toBe('PASSWORD_CHANGE_REQUIRED');
    expect(forbiddenCodes).toEqual(['PASSWORD_CHANGE_REQUIRED']);
  });

  it('getMe and logout call /me and /auth/logout with expected options', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(sampleMe(), 200))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });

    const me = await getMe(http, { authProbe: true });
    expect(me.username).toBe('admin');

    http.setCsrfToken(me.csrf_token);
    await expect(logout(http)).resolves.toBeUndefined();
  });
});
