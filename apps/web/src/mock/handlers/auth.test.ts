import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DEMO_PASSWORD } from '../db/accounts';
import { mockDb } from '../db/store';
import { server } from '../node';

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});

afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});

afterAll(() => {
  server.close();
});

describe('MSW auth and CSRF handlers', () => {
  it('rejects POST /auth/login with foreign Origin as 403 CSRF_INVALID even without session', async () => {
    const res = await fetch('http://localhost/api/v1/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.example.com',
      },
      body: JSON.stringify({ username: 'admin', password: DEMO_PASSWORD }),
    });
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toMatchObject({ code: 'CSRF_INVALID' });
  });

  it('rejects write request with active session and foreign Origin as 403 CSRF_INVALID', async () => {
    const loginRes = await fetch('http://localhost/api/v1/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://localhost',
      },
      body: JSON.stringify({ username: 'admin', password: DEMO_PASSWORD }),
    });
    expect(loginRes.status).toBe(200);
    const { user } = (await loginRes.json()) as { user: { csrf_token: string } };

    const res = await fetch('http://localhost/api/v1/auth/logout', {
      method: 'POST',
      headers: {
        Origin: 'https://evil.example.com',
        'X-CSRF-Token': user.csrf_token,
      },
    });
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toMatchObject({ code: 'CSRF_INVALID' });
  });

  it('rejects write request with active session, valid Origin, missing CSRF token as 403 CSRF_INVALID', async () => {
    const loginRes = await fetch('http://localhost/api/v1/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://localhost',
      },
      body: JSON.stringify({ username: 'dieuphoi.mb', password: DEMO_PASSWORD }),
    });
    expect(loginRes.status).toBe(200);

    const res = await fetch('http://localhost/api/v1/auth/logout', {
      method: 'POST',
      headers: {
        Origin: 'http://localhost',
      },
    });
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toMatchObject({ code: 'CSRF_INVALID' });
  });

  it('rejects protected requests without session as 401 UNAUTHENTICATED', async () => {
    const meRes = await fetch('http://localhost/api/v1/me');
    expect(meRes.status).toBe(401);
    await expect(meRes.json()).resolves.toMatchObject({ code: 'UNAUTHENTICATED' });

    const logoutRes = await fetch('http://localhost/api/v1/auth/logout', {
      method: 'POST',
      headers: { Origin: 'http://localhost' },
    });
    expect(logoutRes.status).toBe(401);
    await expect(logoutRes.json()).resolves.toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('handles login, me, switch-role validation, and logout lifecycle', async () => {
    const badRes = await fetch('http://localhost/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'wrong-password' }),
    });
    expect(badRes.status).toBe(401);
    await expect(badRes.json()).resolves.toMatchObject({ code: 'INVALID_CREDENTIALS' });

    const loginRes = await fetch('http://localhost/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: DEMO_PASSWORD }),
    });
    expect(loginRes.status).toBe(200);
    const { user } = (await loginRes.json()) as {
      user: { username: string; csrf_token: string };
    };
    expect(user.username).toBe('admin');

    const badSwitch = await fetch('http://localhost/api/v1/__mock/switch-role', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': user.csrf_token,
      },
      body: JSON.stringify({ username: 'unknown.user' }),
    });
    expect(badSwitch.status).toBe(400);
    await expect(badSwitch.json()).resolves.toMatchObject({ code: 'VALIDATION_FAILED' });

    const meRes = await fetch('http://localhost/api/v1/me');
    expect(meRes.status).toBe(200);
    await expect(meRes.json()).resolves.toMatchObject({ username: 'admin' });

    const logoutRes = await fetch('http://localhost/api/v1/auth/logout', {
      method: 'POST',
      headers: { 'X-CSRF-Token': user.csrf_token },
    });
    expect(logoutRes.status).toBe(204);
  });

  it('returns 507 MOCK_STORAGE_FULL when localStorage throws QuotaExceededError during login or switch-role', async () => {
    const quotaSpy = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    });

    const loginRes = await fetch('http://localhost/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: DEMO_PASSWORD }),
    });
    expect(loginRes.status).toBe(507);
    await expect(loginRes.json()).resolves.toMatchObject({ code: 'MOCK_STORAGE_FULL' });

    quotaSpy.mockRestore();

    // Now log in cleanly, then trigger quota error during switch-role
    const okLogin = await fetch('http://localhost/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: DEMO_PASSWORD }),
    });
    const { user } = (await okLogin.json()) as { user: { csrf_token: string } };

    const quotaSpy2 = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    });
    const switchRes = await fetch('http://localhost/api/v1/__mock/switch-role', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': user.csrf_token,
      },
      body: JSON.stringify({ username: 'ktv.mb1' }),
    });
    expect(switchRes.status).toBe(507);
    await expect(switchRes.json()).resolves.toMatchObject({ code: 'MOCK_STORAGE_FULL' });

    quotaSpy2.mockRestore();
  });

  it('does not resurrect session if logout finishes while switch-role is awaiting request body', async () => {
    const loginRes = await fetch('http://localhost/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: DEMO_PASSWORD }),
    });
    const { user } = (await loginRes.json()) as { user: { csrf_token: string } };

    let releaseBody!: () => void;
    let markBodyReadStarted!: () => void;
    const bodyReadStarted = new Promise<void>((resolve) => {
      markBodyReadStarted = resolve;
    });
    const bodyStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        markBodyReadStarted();
        return new Promise<void>((resolve) => {
          releaseBody = () => {
            controller.enqueue(new TextEncoder().encode(JSON.stringify({ username: 'ktv.mb1' })));
            controller.close();
            resolve();
          };
        });
      },
    });

    const switchPromise = fetch('http://localhost/api/v1/__mock/switch-role', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': user.csrf_token,
      },
      body: bodyStream,
      duplex: 'half',
    } as RequestInit);

    // Wait deterministically until handler has actually started reading request body
    await bodyReadStarted;
    const logoutRes = await fetch('http://localhost/api/v1/auth/logout', {
      method: 'POST',
      headers: { 'X-CSRF-Token': user.csrf_token },
    });
    expect(logoutRes.status).toBe(204);

    // Now release the pending switch-role request body
    releaseBody();
    const switchRes = await switchPromise;
    expect(switchRes.status).toBe(401);
    await expect(switchRes.json()).resolves.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(mockDb.load().session).toBeNull();
  });
});
