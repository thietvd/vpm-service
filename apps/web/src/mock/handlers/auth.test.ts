import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DEMO_PASSWORD } from '../db/accounts';
import { DEMO_EQUIPMENT } from '../db/seed';
import { MOCK_DB_KEY, mockDb } from '../db/store';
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

  it('returns 413 MOCK_STORAGE_FULL when localStorage throws QuotaExceededError during login or switch-role', async () => {
    const quotaSpy = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    });

    const loginRes = await fetch('http://localhost/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: DEMO_PASSWORD }),
    });
    expect(loginRes.status).toBe(413);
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
    expect(switchRes.status).toBe(413);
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

    const switchUrl = 'http://localhost/api/v1/__mock/switch-role';
    const load = vi.spyOn(mockDb, 'load');
    const bodyReadStarted = Promise.withResolvers<string>();
    const releaseBody = Promise.withResolvers<void>();
    // A stream can pull eagerly. Pause at parseJsonBody's request.json() instead.
    vi.spyOn(Request.prototype, 'json').mockImplementationOnce(async function (this: Request) {
      bodyReadStarted.resolve(this.url);
      await releaseBody.promise;
      return JSON.parse(await this.text()) as unknown;
    });

    const switchPromise = fetch(switchUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': user.csrf_token,
      },
      body: JSON.stringify({ username: 'ktv.mb1' }),
    });

    try {
      expect(await bodyReadStarted.promise).toBe(switchUrl);
      expect(load).toHaveBeenCalledTimes(1);
      const logoutRes = await fetch('http://localhost/api/v1/auth/logout', {
        method: 'POST',
        headers: { 'X-CSRF-Token': user.csrf_token },
      });
      expect(logoutRes.status).toBe(204);
      expect(mockDb.load().session).toBeNull();
    } finally {
      releaseBody.resolve();
    }

    const switchRes = await switchPromise;
    expect(switchRes.status).toBe(401);
    await expect(switchRes.json()).resolves.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(mockDb.load().session).toBeNull();
  });

  it('redacts manually entered ticket contact fields on logout while preserving tickets, seeded contacts, and simulated email contacts', async () => {
    const loginRes = await fetch('http://localhost/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'dieuphoi.mb', password: DEMO_PASSWORD }),
    });
    expect(loginRes.status).toBe(200);
    const { user } = (await loginRes.json()) as { user: { csrf_token: string } };

    const seededRes = await fetch('http://localhost/api/v1/tickets/1');
    expect(seededRes.status).toBe(200);
    const seededBefore = (await seededRes.json()) as {
      contact_name: string | null;
      contact_phone: string | null;
    };

    const simRes = await fetch('http://localhost/api/v1/__mock/emails/simulate', {
      method: 'POST',
      headers: { 'X-CSRF-Token': user.csrf_token },
    });
    expect(simRes.status).toBe(200);
    const simulated = (await simRes.json()) as { ticket_id: number };
    const simDetailBefore = (await (
      await fetch(`http://localhost/api/v1/tickets/${simulated.ticket_id}`)
    ).json()) as { contact_name: string | null; contact_phone: string | null };

    const typedNameWithPhone = 'Liên hệ gõ tay có số mẫu';
    const typedPhone = '09xx xxx 888';
    const typedNameNoPhone = 'Liên hệ gõ tay không số mẫu';

    const createWithPhoneRes = await fetch('http://localhost/api/v1/tickets', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': user.csrf_token,
        'Idempotency-Key': 'manual-contact-1',
      },
      body: JSON.stringify({
        equipment_id: DEMO_EQUIPMENT.A_VTM,
        ticket_type: 1,
        source: 'MANUAL',
        tower: 'LEFT',
        contact_name: typedNameWithPhone,
        contact_phone: typedPhone,
        fault_description: 'Mô tả sự cố thử nghiệm liên hệ 1',
      }),
    });
    expect(createWithPhoneRes.status).toBe(201);
    const manualTicket1 = (await createWithPhoneRes.json()) as { id: number };

    const createNoPhoneRes = await fetch('http://localhost/api/v1/tickets', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': user.csrf_token,
        'Idempotency-Key': 'manual-contact-2',
      },
      body: JSON.stringify({
        equipment_id: DEMO_EQUIPMENT.A_VTM,
        ticket_type: 1,
        source: 'PHONE',
        tower: 'RIGHT',
        contact_name: typedNameNoPhone,
        contact_phone: null,
        fault_description: 'Mô tả sự cố thử nghiệm liên hệ 2',
      }),
    });
    expect(createNoPhoneRes.status).toBe(201);
    const manualTicket2 = (await createNoPhoneRes.json()) as { id: number };

    const rawBefore = localStorage.getItem(MOCK_DB_KEY) ?? '';
    expect(rawBefore).toContain(typedNameWithPhone);
    expect(rawBefore).toContain(typedPhone);
    expect(rawBefore).toContain(typedNameNoPhone);

    const logoutRes = await fetch('http://localhost/api/v1/auth/logout', {
      method: 'POST',
      headers: { 'X-CSRF-Token': user.csrf_token },
    });
    expect(logoutRes.status).toBe(204);

    // Raw localStorage must no longer contain any manually typed contact strings
    const rawAfter = localStorage.getItem(MOCK_DB_KEY) ?? '';
    expect(rawAfter).not.toContain(typedNameWithPhone);
    expect(rawAfter).not.toContain(typedPhone);
    expect(rawAfter).not.toContain(typedNameNoPhone);

    // Log back in and verify tickets are kept with synthetic contact placeholders,
    // while seeded and simulated-email contacts remain untouched.
    const reloginRes = await fetch('http://localhost/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'dieuphoi.mb', password: DEMO_PASSWORD }),
    });
    expect(reloginRes.status).toBe(200);

    const t1After = (await (
      await fetch(`http://localhost/api/v1/tickets/${manualTicket1.id}`)
    ).json()) as {
      contact_name: string | null;
      contact_phone: string | null;
      fault_description: string;
    };
    expect(t1After.fault_description).toBe('Mô tả sự cố thử nghiệm liên hệ 1');
    expect(t1After.contact_name).toBe('Liên hệ mẫu');
    expect(t1After.contact_phone).toMatch(/^09xx xxx \d{3}$/);
    expect(t1After.contact_phone).not.toBe(typedPhone);

    const t2After = (await (
      await fetch(`http://localhost/api/v1/tickets/${manualTicket2.id}`)
    ).json()) as {
      contact_name: string | null;
      contact_phone: string | null;
      fault_description: string;
    };
    expect(t2After.fault_description).toBe('Mô tả sự cố thử nghiệm liên hệ 2');
    expect(t2After.contact_name).toBe('Liên hệ mẫu');
    expect(t2After.contact_phone).toBeNull();

    const seededAfter = (await (await fetch('http://localhost/api/v1/tickets/1')).json()) as {
      contact_name: string | null;
      contact_phone: string | null;
    };
    expect(seededAfter.contact_name).toBe(seededBefore.contact_name);
    expect(seededAfter.contact_phone).toBe(seededBefore.contact_phone);

    const simDetailAfter = (await (
      await fetch(`http://localhost/api/v1/tickets/${simulated.ticket_id}`)
    ).json()) as { contact_name: string | null; contact_phone: string | null };
    expect(simDetailAfter.contact_name).toBe(simDetailBefore.contact_name);
    expect(simDetailAfter.contact_phone).toBe(simDetailBefore.contact_phone);
  });
});
