import type { MeDto, UpdateMeInput } from '@vpm/shared';
import { describe, expect, it, vi } from 'vitest';
import { expectSafeRejects } from '../../../apps/web/test/helpers/safe-expect.js';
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
    const calls: Array<{ url: string; method: string | undefined; hasCsrf: boolean }> = [];
    const fetchMock = vi.fn<typeof fetch>((input, init) => {
      const headers = new Headers(init?.headers);
      calls.push({
        url: inputToUrl(input),
        method: init?.method,
        hasCsrf: headers.get('X-CSRF-Token') !== null,
      });
      return Promise.resolve(
        jsonResponse({ code: 'INVALID_CREDENTIALS', message: 'Invalid' }, 401),
      );
    });

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    http.setCsrfToken('existing-csrf');
    const onUnauth = vi.fn();
    http.onUnauthorized(onUnauth);

    await expectSafeRejects(
      login(http, { username: 'admin', password: 'sample-wrong-password' }),
      {
        status: 401,
        code: 'INVALID_CREDENTIALS',
      },
      'POST /auth/login sai mật khẩu phải ném lỗi 401 INVALID_CREDENTIALS',
    );

    expect(onUnauth).not.toHaveBeenCalled();
    expect(calls.length).toBe(1);
    expect(calls[0]?.url).toBe('http://localhost/api/v1/auth/login');
    expect(calls[0]?.method).toBe('POST');
    expect(calls[0]?.hasCsrf).toBe(false);
  });

  it('logout sends CSRF token and skips onUnauthorized when receiving 401 (A-2)', async () => {
    const csrfToken = 'csrf-logout-401';
    let seenUrl = '';
    let seenMethod: string | undefined;
    let csrfMatched = false;

    const fetchMock = vi.fn<typeof fetch>((input, init) => {
      seenUrl = inputToUrl(input);
      seenMethod = init?.method;
      const headers = new Headers(init?.headers);
      csrfMatched = headers.get('X-CSRF-Token') === csrfToken;
      return Promise.resolve(
        jsonResponse({ code: 'UNAUTHENTICATED', message: 'Already expired' }, 401),
      );
    });

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    http.setCsrfToken(csrfToken);
    const onUnauth = vi.fn();
    http.onUnauthorized(onUnauth);

    await expect(logout(http)).rejects.toMatchObject({ status: 401, code: 'UNAUTHENTICATED' });
    expect(onUnauth).not.toHaveBeenCalled();
    expect(seenUrl).toBe('http://localhost/api/v1/auth/logout');
    expect(seenMethod).toBe('POST');
    expect(csrfMatched).toBe(true);
  });

  it('changePassword posts to /auth/password with CSRF token and resolves undefined on 204', async () => {
    let callCount = 0;
    let seenUrl = '';
    let seenMethod: string | undefined;
    let seenCredentials: RequestCredentials | undefined;
    let csrfMatched = false;
    let bodyKeys: string[] = [];
    let bodyMatched = false;

    const csrfToken = 'csrf-for-password-change';
    const currentPwd = 'sample-old-pwd-1';
    const nextPwd = 'sample-new-pwd-2';

    const fetchMock = vi.fn<typeof fetch>((input, init) => {
      callCount += 1;
      seenUrl = inputToUrl(input);
      seenMethod = init?.method;
      seenCredentials = init?.credentials;
      const headers = new Headers(init?.headers);
      csrfMatched = headers.get('X-CSRF-Token') === csrfToken;
      const rawBody = typeof init?.body === 'string' ? init.body : '{}';
      const parsedBody = JSON.parse(rawBody) as Record<string, unknown>;
      bodyKeys = Object.keys(parsedBody).sort();
      bodyMatched =
        parsedBody['current_password'] === currentPwd && parsedBody['new_password'] === nextPwd;
      return Promise.resolve(new Response(null, { status: 204 }));
    });

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    http.setCsrfToken(csrfToken);

    const res = await changePassword(http, {
      current_password: currentPwd,
      new_password: nextPwd,
    });

    expect(res).toBeUndefined();
    expect(callCount).toBe(1);
    expect(seenUrl).toBe('http://localhost/api/v1/auth/password');
    expect(seenMethod).toBe('POST');
    expect(seenCredentials).toBe('include');
    expect(csrfMatched).toBe(true);
    expect(bodyKeys).toEqual(['current_password', 'new_password']);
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

    await expectSafeRejects(
      changePassword(http, { current_password: 'p1', new_password: 'p2' }),
      { status: 422, code: 'CURRENT_PASSWORD_INVALID' },
      'Đổi mật khẩu sai mật khẩu hiện tại phải ném lỗi 422 CURRENT_PASSWORD_INVALID',
    );

    await expectSafeRejects(
      changePassword(http, { current_password: 'p1', new_password: 'p2' }),
      {
        status: 422,
        code: 'PASSWORD_POLICY',
        details: { reason: 'TOO_SHORT' },
      },
      'Đổi mật khẩu vi phạm chính sách phải ném lỗi 422 PASSWORD_POLICY TOO_SHORT',
    );

    await expectSafeRejects(
      changePassword(http, { current_password: 'p1', new_password: 'p2' }),
      { status: 422, code: 'PASSWORD_REUSED' },
      'Đổi mật khẩu trùng cũ phải ném lỗi 422 PASSWORD_REUSED',
    );
  });

  it('updateMe puts only UpdateMeInput fields to /me with CSRF token and returns MeDto', async () => {
    let callCount = 0;
    let seenUrl = '';
    let seenMethod: string | undefined;
    let seenCredentials: RequestCredentials | undefined;
    let csrfMatched = false;
    let sentKeys: string[] = [];
    let sentFullName: unknown;
    let sentEmail: unknown;
    let sentPhone: unknown;
    let sentLocale: unknown;

    const updatedMe = sampleMe({
      full_name: 'Updated Name',
      email: 'updated@example.com',
      phone: null,
      locale: 'en',
    });
    const csrfToken = 'csrf-for-update-me';

    const fetchMock = vi.fn<typeof fetch>((input, init) => {
      callCount += 1;
      seenUrl = inputToUrl(input);
      seenMethod = init?.method;
      seenCredentials = init?.credentials;
      const headers = new Headers(init?.headers);
      csrfMatched = headers.get('X-CSRF-Token') === csrfToken;
      const rawSentBody = typeof init?.body === 'string' ? init.body : '{}';
      const sentBody = JSON.parse(rawSentBody) as Record<string, unknown>;
      sentKeys = Object.keys(sentBody).sort();
      sentFullName = sentBody['full_name'];
      sentEmail = sentBody['email'];
      sentPhone = sentBody['phone'];
      sentLocale = sentBody['locale'];
      return Promise.resolve(jsonResponse(updatedMe, 200));
    });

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

    expect(callCount).toBe(1);
    expect(seenUrl).toBe('http://localhost/api/v1/me');
    expect(seenMethod).toBe('PUT');
    expect(seenCredentials).toBe('include');
    expect(csrfMatched).toBe(true);
    expect(sentKeys).toEqual(['email', 'full_name', 'locale', 'phone']);
    expect(sentFullName).toBe('Updated Name');
    expect(sentEmail).toBe('updated@example.com');
    expect(sentPhone).toBeNull();
    expect(sentLocale).toBe('en');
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
