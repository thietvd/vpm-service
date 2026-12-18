import { describe, expect, it, vi } from 'vitest';
import { ApiRequestError, createHttp, getMe, login, logout } from '../src/index.js';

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

describe('createHttp and auth endpoints', () => {
  it('sends X-CSRF-Token on write requests, omits on GET and login', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetchMock = vi.fn<typeof fetch>((input, init) => {
      calls.push({ url: inputToUrl(input), init });
      return Promise.resolve(jsonResponse({ ok: true }));
    });

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    http.setCsrfToken('csrf-secret-token');

    await http.request('POST', '/x', { body: { a: 1 } });
    await http.request('GET', '/x');
    await login(http, { username: 'admin', password: 'demo-password' });

    expect(calls).toHaveLength(3);

    const postHeaders = new Headers(calls[0]?.init?.headers);
    expect(postHeaders.get('X-CSRF-Token')).toBe('csrf-secret-token');
    expect(postHeaders.get('Content-Type')).toBe('application/json');
    expect(calls[0]?.init?.body).toBe(JSON.stringify({ a: 1 }));
    expect(calls[0]?.init?.credentials).toBe('include');

    const getHeaders = new Headers(calls[1]?.init?.headers);
    expect(getHeaders.get('X-CSRF-Token')).toBeNull();
    expect(calls[1]?.init?.credentials).toBe('include');

    const loginHeaders = new Headers(calls[2]?.init?.headers);
    expect(loginHeaders.get('X-CSRF-Token')).toBeNull();
    expect(calls[2]?.url).toBe('http://localhost/api/v1/auth/login');
  });

  it('exempts CSRF only for POST /auth/login regardless of authProbe flag', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetchMock = vi.fn<typeof fetch>((input, init) => {
      calls.push({ url: inputToUrl(input), init });
      return Promise.resolve(jsonResponse({ ok: true }));
    });

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    http.setCsrfToken('csrf-token-123');

    await http.request('POST', '/other', { body: { x: 1 }, authProbe: true });
    await http.request('POST', '/auth/login', { body: { username: 'a', password: 'b' } });

    const otherHeaders = new Headers(calls[0]?.init?.headers);
    expect(otherHeaders.get('X-CSRF-Token')).toBe('csrf-token-123');

    const loginHeaders = new Headers(calls[1]?.init?.headers);
    expect(loginHeaders.get('X-CSRF-Token')).toBeNull();
  });

  it('ignores stale 401 from an older session generation after setCsrfToken changes', async () => {
    let releaseStale!: (res: Response) => void;
    const stalePromise = new Promise<Response>((resolve) => {
      releaseStale = resolve;
    });

    const fetchMock = vi.fn<typeof fetch>(() => stalePromise);
    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    const onUnauth = vi.fn();
    http.onUnauthorized(onUnauth);

    http.setCsrfToken('gen-1-token');
    const pending = http.request('GET', '/slow');

    // User logs out and logs in again with a new session generation
    http.setCsrfToken(null);
    http.setCsrfToken('gen-2-token');

    releaseStale(jsonResponse({ code: 'UNAUTHENTICATED', message: 'Expired' }, 401));
    await expect(pending).rejects.toBeInstanceOf(ApiRequestError);
    expect(onUnauth).not.toHaveBeenCalled();
  });

  it('builds URL and encodes query params skipping undefined and repeating arrays', async () => {
    let seenUrl = '';
    const fetchMock = vi.fn<typeof fetch>((input) => {
      seenUrl = inputToUrl(input);
      return Promise.resolve(jsonResponse({ ok: true }));
    });

    const http = createHttp({ baseUrl: 'http://localhost/api/v1/', fetchImpl: fetchMock });
    await http.request('GET', '/x', {
      query: {
        status: ['NEW', 'SOLVED'],
        q: 'Miền Bắc',
        overtime: true,
        ignored: undefined,
      },
    });

    expect(seenUrl).toBe(
      'http://localhost/api/v1/x?status=NEW&status=SOLVED&q=Mi%E1%BB%81n+B%E1%BA%AFc&overtime=true',
    );
  });

  it('sends Idempotency-Key and does not trigger onUnauthorized on AbortSignal cancel', async () => {
    const controller = new AbortController();
    let seenIdempotencyKey: string | null = null;
    const fetchMock = vi.fn<typeof fetch>((_input, init) => {
      const headers = new Headers(init?.headers);
      seenIdempotencyKey = headers.get('Idempotency-Key');
      if (init?.signal?.aborted) {
        return Promise.reject(new DOMException('Aborted', 'AbortError'));
      }
      return Promise.resolve(jsonResponse({ id: 1 }, 201));
    });

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    const onUnauth = vi.fn();
    http.onUnauthorized(onUnauth);

    await http.request('POST', '/tickets', {
      body: { a: 1 },
      idempotencyKey: 'idem-123',
    });
    expect(seenIdempotencyKey).toBe('idem-123');

    controller.abort();
    await expect(http.request('GET', '/tickets', { signal: controller.signal })).rejects.toThrow();
    expect(onUnauth).not.toHaveBeenCalled();
  });

  it('throws ApiRequestError for 404 JSON body and INTERNAL_ERROR for non-JSON 500', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ code: 'NOT_FOUND', message: 'm' }, 404))
      .mockResolvedValueOnce(new Response('<html>500</html>', { status: 500 }));

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });

    await expect(http.request('GET', '/missing')).rejects.toMatchObject({
      name: 'ApiRequestError',
      status: 404,
      code: 'NOT_FOUND',
      message: 'm',
    });

    let err500: unknown;
    try {
      await http.request('GET', '/boom');
    } catch (e) {
      err500 = e;
    }
    expect(err500).toBeInstanceOf(ApiRequestError);
    expect((err500 as ApiRequestError).status).toBe(500);
    expect((err500 as ApiRequestError).code).toBe('INTERNAL_ERROR');
  });

  it('invokes onUnauthorized once for normal 401 and skips it for authProbe', async () => {
    const fetchMock = vi.fn<typeof fetch>(() =>
      Promise.resolve(jsonResponse({ code: 'UNAUTHENTICATED', message: 'Auth required' }, 401)),
    );

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    const onUnauth = vi.fn();
    const unsubscribe = http.onUnauthorized(onUnauth);

    await expect(getMe(http, { authProbe: true })).rejects.toBeInstanceOf(ApiRequestError);
    expect(onUnauth).not.toHaveBeenCalled();

    await expect(http.request('GET', '/protected')).rejects.toBeInstanceOf(ApiRequestError);
    expect(onUnauth).toHaveBeenCalledTimes(1);

    unsubscribe();
    await expect(http.request('GET', '/protected')).rejects.toBeInstanceOf(ApiRequestError);
    expect(onUnauth).toHaveBeenCalledTimes(1);
  });

  it('returns undefined when logout receives 204', async () => {
    const fetchMock = vi.fn<typeof fetch>(() =>
      Promise.resolve(new Response(null, { status: 204 })),
    );
    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    http.setCsrfToken('token-1');

    const result = await logout(http);
    expect(result).toBeUndefined();
  });

  it('invokes onForbidden only for current-generation 403 FORBIDDEN and PASSWORD_CHANGE_REQUIRED, skips authProbe/CSRF/stale, and still rejects', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ code: 'FORBIDDEN', message: 'Denied' }, 403))
      .mockResolvedValueOnce(
        jsonResponse({ code: 'PASSWORD_CHANGE_REQUIRED', message: 'Change password' }, 403),
      )
      .mockResolvedValueOnce(jsonResponse({ code: 'CSRF_INVALID', message: 'Bad CSRF' }, 403))
      .mockResolvedValueOnce(
        jsonResponse({ code: 'WEB_SESSION_REQUIRED', message: 'Web only' }, 403),
      )
      .mockResolvedValueOnce(new Response('<html>403</html>', { status: 403 }))
      .mockResolvedValueOnce(jsonResponse({ code: 'FORBIDDEN', message: 'Probe denied' }, 403))
      .mockResolvedValueOnce(jsonResponse({ code: 'FORBIDDEN', message: 'After unsub' }, 403));

    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    const receivedCodes: string[] = [];
    const unsubscribe = http.onForbidden((err) => {
      receivedCodes.push(err.code);
    });

    await expect(http.request('GET', '/admin')).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });
    await expect(http.request('PUT', '/me', { body: {} })).rejects.toMatchObject({
      status: 403,
      code: 'PASSWORD_CHANGE_REQUIRED',
    });
    await expect(http.request('POST', '/write', { body: {} })).rejects.toMatchObject({
      status: 403,
      code: 'CSRF_INVALID',
    });
    await expect(http.request('PUT', '/settings', { body: {} })).rejects.toMatchObject({
      status: 403,
      code: 'WEB_SESSION_REQUIRED',
    });
    await expect(http.request('GET', '/html-403')).rejects.toMatchObject({
      status: 403,
      code: 'INTERNAL_ERROR',
    });
    await expect(
      http.request('GET', '/probe-403', { authProbe: true }),
    ).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });

    expect(receivedCodes).toEqual(['FORBIDDEN', 'PASSWORD_CHANGE_REQUIRED']);

    unsubscribe();
    await expect(http.request('GET', '/after-unsub')).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });
    expect(receivedCodes).toEqual(['FORBIDDEN', 'PASSWORD_CHANGE_REQUIRED']);
  });

  it('ignores stale 403 FORBIDDEN from an older session generation after setCsrfToken changes', async () => {
    let releaseStale!: (res: Response) => void;
    const stalePromise = new Promise<Response>((resolve) => {
      releaseStale = resolve;
    });

    const fetchMock = vi.fn<typeof fetch>(() => stalePromise);
    const http = createHttp({ baseUrl: 'http://localhost/api/v1', fetchImpl: fetchMock });
    const onForbid = vi.fn();
    http.onForbidden(onForbid);

    http.setCsrfToken('gen-1-token');
    const pending = http.request('GET', '/slow-forbidden');

    http.setCsrfToken('gen-2-token');

    releaseStale(jsonResponse({ code: 'FORBIDDEN', message: 'Stale forbidden' }, 403));
    await expect(pending).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    expect(onForbid).not.toHaveBeenCalled();
  });
});
