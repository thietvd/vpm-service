import type { APIResponse } from '@playwright/test';
import type {
  AuditLogDto,
  CatalogItemDto,
  MeDto,
  Page,
  RoleDto,
  SlaLevelDto,
  SystemSettingsResponse,
} from '@vpm/shared';
import {
  expectNoHorizontalScroll,
  expectNoOverflowInPageAndDialogs,
  expectTouchTarget,
} from '../helpers';
import { expect, test, WEB_ORIGIN } from './fixture';

const ISOLATION_MARKER = 'ISOLATION_MARKER_CA_1';

async function readErrorCode(res: { json(): Promise<unknown> }): Promise<string | undefined> {
  const body = (await res.json()) as { code?: unknown };
  return typeof body.code === 'string' ? body.code : undefined;
}

function sanitizeRequestError(label: string, err: unknown): Error {
  const firstLine =
    err instanceof Error ? (err.message.split(/\r?\n/, 1)[0] ?? 'request error') : 'request error';
  return new Error(`${label} failed: ${firstLine}`);
}

async function safeRequest(fn: () => Promise<APIResponse>, label: string): Promise<APIResponse> {
  try {
    return await fn();
  } catch (err) {
    throw sanitizeRequestError(label, err);
  }
}

test.describe('Real API E2E infrastructure smoke suite', () => {
  test('proxies /api/v1/health, rejects unauth /me, logs in in browser context across reload, and enforces Origin/CSRF', async ({
    page,
    adminCredentials,
    apiCall,
  }) => {
    await page.goto('/dang-nhap');

    // 1. Proxy forwards GET /api/v1/health to NestJS + PGlite.
    const healthRes = await page.request.get('/api/v1/health');
    expect(healthRes.status()).toBe(200);
    expect(healthRes.headers()['content-type'] ?? '').toContain('application/json');
    const healthBody = (await healthRes.json()) as { status: string; db: string };
    expect(healthBody).toEqual({ status: 'ok', db: 'ok' });

    // 2. Unauthenticated GET /api/v1/me returns 401.
    const unauthMeRes = await page.request.get('/api/v1/me');
    expect(unauthMeRes.status()).toBe(401);
    expect(await readErrorCode(unauthMeRes)).toBe('UNAUTHENTICATED');

    // 3. Log in over HTTP in the same browser context and change temporary password.
    const loginRes = await safeRequest(
      () =>
        page.context().request.fetch(`${WEB_ORIGIN}/api/v1/auth/login`, {
          method: 'POST',
          headers: { Origin: WEB_ORIGIN },
          data: adminCredentials,
          failOnStatusCode: false,
        }),
      'POST /api/v1/auth/login',
    );
    expect(loginRes.status()).toBe(200);
    const loginBody = (await loginRes.json()) as { user: MeDto };
    expect(loginBody.user.username).toBe(adminCredentials.username);
    expect(loginBody.user.must_change_password).toBe(true);

    const changePwdRes = await safeRequest(
      () =>
        page.context().request.fetch(`${WEB_ORIGIN}/api/v1/auth/password`, {
          method: 'POST',
          headers: {
            Origin: WEB_ORIGIN,
            'X-CSRF-Token': loginBody.user.csrf_token,
          },
          data: {
            current_password: adminCredentials.password,
            new_password: 'VpmSmokeNewPassword!2026',
          },
          failOnStatusCode: false,
        }),
      'POST /api/v1/auth/password',
    );
    expect(changePwdRes.status()).toBe(204);

    // 4. Reload browser page and verify browser cookie jar reads the authenticated user.
    await page.reload();
    const browserMe = await page.evaluate(async () => {
      const res = await fetch('/api/v1/me', { credentials: 'include' });
      const body = res.ok ? ((await res.json()) as MeDto) : null;
      return {
        status: res.status,
        username: body?.username ?? null,
        mustChange: body?.must_change_password ?? null,
        csrfLen: body?.csrf_token?.length ?? 0,
      };
    });
    expect(browserMe.status).toBe(200);
    expect(browserMe.username).toBe(adminCredentials.username);
    expect(browserMe.mustChange).toBe(false);
    expect(browserMe.csrfLen).toBeGreaterThan(0);

    // Fetch fresh MeDto to construct RealSession for apiCall CSRF/Origin checks.
    const meRes = await page.context().request.get(`${WEB_ORIGIN}/api/v1/me`);
    expect(meRes.status()).toBe(200);
    const me = (await meRes.json()) as MeDto;
    const session = { context: page.context(), me };

    // 5. Wrong Origin, missing CSRF, and wrong CSRF all fail with 403 CSRF_INVALID.
    const badOriginRes = await apiCall(session, 'PUT', '/settings', {
      data: { bam_don_threshold_seconds: 95 },
      origin: 'http://evil.invalid',
    });
    expect(badOriginRes.status()).toBe(403);
    expect(await readErrorCode(badOriginRes)).toBe('CSRF_INVALID');

    const missingCsrfRes = await apiCall(session, 'PUT', '/settings', {
      data: { bam_don_threshold_seconds: 95 },
      csrf: null,
    });
    expect(missingCsrfRes.status()).toBe(403);
    expect(await readErrorCode(missingCsrfRes)).toBe('CSRF_INVALID');

    const wrongCsrfRes = await apiCall(session, 'PUT', '/settings', {
      data: { bam_don_threshold_seconds: 95 },
      csrf: 'invalid-csrf-token-value',
    });
    expect(wrongCsrfRes.status()).toBe(403);
    expect(await readErrorCode(wrongCsrfRes)).toBe('CSRF_INVALID');

    // 6. Valid write succeeds and read-back reflects the persisted change.
    const validWriteRes = await apiCall(session, 'PUT', '/settings', {
      data: { bam_don_threshold_seconds: 95 },
    });
    expect(validWriteRes.status()).toBe(200);

    const readBackRes = await apiCall(session, 'GET', '/settings');
    expect(readBackRes.status()).toBe(200);
    const settings = (await readBackRes.json()) as SystemSettingsResponse;
    expect(settings.bam_don_threshold_seconds.value).toBe(95);

    // 7. apiCall rejects non-internal paths and conflicting data/multipart options.
    await expect(apiCall(session, 'GET', 'http://evil.invalid/health')).rejects.toThrow();
    await expect(apiCall(session, 'GET', '//evil.invalid/health')).rejects.toThrow();
    await expect(apiCall(session, 'GET', '/../health')).rejects.toThrow();
    await expect(
      apiCall(session, 'POST', '/settings', { data: {}, multipart: {} }),
    ).rejects.toThrow();
  });

  test('normal build has no MSW service worker controller, demo account buttons, or /__mock requests', async ({
    page,
  }) => {
    const mockRequests: string[] = [];
    page.on('request', (req) => {
      const url = req.url();
      if (url.includes('/__mock') || url.includes('mockServiceWorker')) {
        mockRequests.push(url);
      }
    });

    await page.goto('/dang-nhap');
    await expect(page.getByRole('button', { name: 'Đăng nhập' })).toBeVisible();

    const swState = await page.evaluate(async () => {
      if (!('serviceWorker' in navigator)) {
        return { hasController: false, registrationCount: 0 };
      }
      const regs = await navigator.serviceWorker.getRegistrations();
      return {
        hasController: navigator.serviceWorker.controller !== null,
        registrationCount: regs.length,
      };
    });

    expect(swState.hasController).toBe(false);
    expect(swState.registrationCount).toBe(0);
    await expect(page.locator('[data-demo-account]')).toHaveCount(0);
    expect(mockRequests).toEqual([]);
  });

  test.describe('isolation across consecutive tests on the same preview and API process', () => {
    let priorSessionCookie: string | null = null;
    let firstTestOrigin: string | null = null;

    test.afterAll(() => {
      priorSessionCookie = null;
      firstTestOrigin = null;
    });

    test('test A mutates seeded catalog and settings and writes recognizable audit entries', async ({
      page,
      adminSession,
      apiCall,
    }) => {
      await page.goto('/dang-nhap');
      firstTestOrigin = new URL(page.url()).origin;
      expect(firstTestOrigin).toBe(WEB_ORIGIN);

      const cookies = await adminSession.context.cookies(`${WEB_ORIGIN}/api/v1/me`);
      const sessionCookie = cookies.find((c) => c.name === 'vpm_session');
      expect(sessionCookie).toBeDefined();
      priorSessionCookie = sessionCookie?.value ?? null;

      // Mutate seeded catalog EQUIPMENT_STATUS (from migration 0006).
      const catalogRes = await apiCall(adminSession, 'GET', '/catalog/EQUIPMENT_STATUS');
      expect(catalogRes.status()).toBe(200);
      const items = (await catalogRes.json()) as CatalogItemDto[];
      const inUse = items.find((item) => item.code === 'IN_USE');
      expect(inUse?.label_vi).toBe('Đang sử dụng');

      const mutatedItems = items.map((item) => ({
        code: item.code,
        parent_code: item.parent_code,
        label_vi: item.code === 'IN_USE' ? ISOLATION_MARKER : item.label_vi,
        label_en: item.label_en,
        sort: item.sort,
        active: item.active,
      }));
      const putCatalogRes = await apiCall(adminSession, 'PUT', '/catalog/EQUIPMENT_STATUS', {
        data: { items: mutatedItems },
      });
      expect(putCatalogRes.status()).toBe(200);

      // Mutate system setting to also produce a recognizable audit entry.
      const putSettingsRes = await apiCall(adminSession, 'PUT', '/settings', {
        data: { bam_don_threshold_seconds: 123 },
      });
      expect(putSettingsRes.status()).toBe(200);

      // Verify recognizable audit entries exist in test A.
      const auditRes = await apiCall(adminSession, 'GET', '/audit?page=1&page_size=200');
      expect(auditRes.status()).toBe(200);
      const auditPage = (await auditRes.json()) as Page<AuditLogDto>;
      expect(
        auditPage.items.some(
          (row) => row.entity === 'catalog' && row.new_value === ISOLATION_MARKER,
        ),
      ).toBe(true);
      expect(
        auditPage.items.some(
          (row) =>
            row.entity === 'system_setting' &&
            row.entity_id === 'bam_don_threshold_seconds' &&
            row.field === 'value' &&
            row.new_value === '123',
        ),
      ).toBe(true);
    });

    test('test B has clean DB with all default seeds, no test A audit markers, and rejects test A session cookie', async ({
      browser,
      page,
      adminSession,
      apiCall,
    }) => {
      await page.goto('/dang-nhap');
      const currentOrigin = new URL(page.url()).origin;
      expect(currentOrigin).toBe(WEB_ORIGIN);
      if (firstTestOrigin !== null) {
        expect(currentOrigin).toBe(firstTestOrigin);
      }

      // Old cookie from test A must be rejected with 401.
      if (priorSessionCookie !== null) {
        const probeCtx = await browser.newContext();
        try {
          const oldCookieRes = await safeRequest(
            () =>
              probeCtx.request.fetch(`${WEB_ORIGIN}/api/v1/me`, {
                method: 'GET',
                headers: { Cookie: `vpm_session=${priorSessionCookie}` },
                failOnStatusCode: false,
              }),
            'GET /api/v1/me (prior session cookie)',
          );
          expect(oldCookieRes.status()).toBe(401);
        } finally {
          await probeCtx.close();
        }
      }

      // Verify seeded roles (0004), catalog (0006 & 0011), SLA levels (0009), and default settings.
      const rolesRes = await apiCall(adminSession, 'GET', '/roles');
      expect(rolesRes.status()).toBe(200);
      const roles = (await rolesRes.json()) as RoleDto[];
      expect(roles.map((r) => r.code)).toEqual(
        expect.arrayContaining(['ADMIN', 'COORD', 'TEAM_LEAD', 'ENG', 'CUSTOMER_SIGNER']),
      );

      const statusCatalogRes = await apiCall(adminSession, 'GET', '/catalog/EQUIPMENT_STATUS');
      expect(statusCatalogRes.status()).toBe(200);
      const statusItems = (await statusCatalogRes.json()) as CatalogItemDto[];
      const inUse = statusItems.find((item) => item.code === 'IN_USE');
      expect(inUse?.label_vi).toBe('Đang sử dụng');

      const lineCatalogRes = await apiCall(adminSession, 'GET', '/catalog/EQUIPMENT_LINE');
      expect(lineCatalogRes.status()).toBe(200);
      const lineItems = (await lineCatalogRes.json()) as CatalogItemDto[];
      expect(lineItems.map((i) => i.code)).toEqual(
        expect.arrayContaining(['VTM', 'CDM', 'CRS', 'ATM', 'EKYC']),
      );

      const slaRes = await apiCall(adminSession, 'GET', '/sla/levels');
      expect(slaRes.status()).toBe(200);
      const slaLevels = (await slaRes.json()) as SlaLevelDto[];
      expect(slaLevels.map((l) => l.name)).toEqual(
        expect.arrayContaining([
          'Service Level A',
          'Service Level B',
          'Service Level C',
          'Service Level D',
        ]),
      );

      const settingsRes = await apiCall(adminSession, 'GET', '/settings');
      expect(settingsRes.status()).toBe(200);
      const settings = (await settingsRes.json()) as SystemSettingsResponse;
      expect(settings.bam_don_threshold_seconds.value).toBe(60);

      // Verify audit_log has no test A markers and only baseline ADMIN creation & login/password rows.
      const auditRes = await apiCall(adminSession, 'GET', '/audit?page=1&page_size=200');
      expect(auditRes.status()).toBe(200);
      const auditPage = (await auditRes.json()) as Page<AuditLogDto>;
      expect(auditPage.items.some((row) => row.new_value === ISOLATION_MARKER)).toBe(false);
      expect(auditPage.items.some((row) => row.entity === 'catalog')).toBe(false);
      expect(auditPage.items.some((row) => row.entity === 'system_setting')).toBe(false);

      const adminCreateRows = auditPage.items.filter(
        (row) => row.source === 'SYSTEM' && row.entity === 'user',
      );
      const authActionRows = auditPage.items.filter((row) => row.source === 'WEB');
      expect(adminCreateRows.length).toBeGreaterThan(0);
      expect(authActionRows.length).toBeGreaterThan(0);
      expect(adminCreateRows.length + authActionRows.length).toBe(auditPage.total);
    });
  });

  test('standalone test starts with fresh seeds and distinguishes ADMIN creation vs login audit logs', async ({
    adminSession,
    apiCall,
  }) => {
    const auditRes = await apiCall(adminSession, 'GET', '/audit?page=1&page_size=200');
    expect(auditRes.status()).toBe(200);
    const auditPage = (await auditRes.json()) as Page<AuditLogDto>;

    const createAdminLogs = auditPage.items.filter(
      (row) => row.source === 'SYSTEM' && row.entity === 'user' && row.user_id === null,
    );
    const webSessionLogs = auditPage.items.filter(
      (row) =>
        row.source === 'WEB' &&
        row.user_id === adminSession.me.id &&
        (row.entity === 'auth' || row.entity === 'user'),
    );

    expect(createAdminLogs.length).toBeGreaterThan(0);
    expect(webSessionLogs.length).toBeGreaterThan(0);
    expect(createAdminLogs.length + webSessionLogs.length).toBe(auditPage.total);
  });

  test('setLoginRateLimit enables 429 on the same proxy port without restarting servers', async ({
    page,
    adminCredentials,
    setLoginRateLimit,
  }) => {
    await page.goto('/dang-nhap');
    const originBefore = new URL(page.url()).origin;
    expect(originBefore).toBe(WEB_ORIGIN);

    await setLoginRateLimit(2);

    // Proxy port remains unchanged and healthy.
    const healthRes = await page.request.get(`${WEB_ORIGIN}/api/v1/health`);
    expect(healthRes.status()).toBe(200);
    expect(await healthRes.json()).toEqual({ status: 'ok', db: 'ok' });

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const res = await page.context().request.fetch(`${WEB_ORIGIN}/api/v1/auth/login`, {
        method: 'POST',
        headers: { Origin: WEB_ORIGIN },
        data: { username: adminCredentials.username, password: 'wrong-password-for-429-test' },
        failOnStatusCode: false,
      });
      expect(res.status()).toBe(401);
      expect(await readErrorCode(res)).toBe('INVALID_CREDENTIALS');
    }

    const rateLimitedRes = await page.context().request.fetch(`${WEB_ORIGIN}/api/v1/auth/login`, {
      method: 'POST',
      headers: { Origin: WEB_ORIGIN },
      data: { username: adminCredentials.username, password: 'wrong-password-for-429-test' },
      failOnStatusCode: false,
    });
    expect(rateLimitedRes.status()).toBe(429);
    expect(await readErrorCode(rateLimitedRes)).toBe('RATE_LIMITED');
  });

  test('login rate limit resets back to 0 on the next test on the same proxy port', async ({
    page,
    adminCredentials,
  }) => {
    await page.goto('/dang-nhap');
    expect(new URL(page.url()).origin).toBe(WEB_ORIGIN);

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const res = await page.context().request.fetch(`${WEB_ORIGIN}/api/v1/auth/login`, {
        method: 'POST',
        headers: { Origin: WEB_ORIGIN },
        data: { username: adminCredentials.username, password: 'wrong-password-after-reset' },
        failOnStatusCode: false,
      });
      expect(res.status()).toBe(401);
      expect(await readErrorCode(res)).toBe('INVALID_CREDENTIALS');
    }
  });

  test('expectNoOverflowInPageAndDialogs catches dialog horizontal overflow while root does not overflow, and checks touch targets with 0.01px rounding', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });

    // Dialog overflows horizontally while documentElement does NOT overflow.
    await page.setContent(`<!doctype html>
      <html lang="vi">
        <head>
          <meta charset="utf-8" />
          <style>
            * { box-sizing: border-box; }
            html, body { margin: 0; padding: 0; width: 100%; overflow-x: hidden; }
            .dialog {
              position: fixed;
              inset: 24px 16px auto 16px;
              width: 358px;
              background: #fff;
              border: 1px solid #ccc;
              overflow-x: auto;
            }
            .dialog-body {
              padding: 16px;
            }
            .too-wide {
              width: 520px;
              height: 40px;
            }
          </style>
        </head>
        <body>
          <main style="width: 100%; padding: 16px;">Root fits viewport</main>
          <div role="dialog" aria-modal="true" class="dialog">
            <div class="dialog-body">
              <div class="too-wide">Overflowing dialog content</div>
            </div>
          </div>
        </body>
      </html>`);

    // Old helper only checks documentElement, so it passes even though the dialog overflows.
    await expectNoHorizontalScroll(page);

    // New helper MUST fail when the open dialog overflows horizontally.
    let overflowCaught = false;
    try {
      await expectNoOverflowInPageAndDialogs(page);
    } catch {
      overflowCaught = true;
    }
    expect(overflowCaught, 'expectNoOverflowInPageAndDialogs must fail on overflowing dialog').toBe(
      true,
    );

    // Render a properly fitting dialog with touch targets after opening.
    await page.setContent(`<!doctype html>
      <html lang="vi">
        <head>
          <meta charset="utf-8" />
          <style>
            * { box-sizing: border-box; }
            html, body { margin: 0; padding: 0; width: 100%; }
            .dialog {
              position: fixed;
              inset: 24px 16px auto 16px;
              width: 358px;
              background: #fff;
              border: 1px solid #ccc;
              overflow-x: auto;
            }
            .dialog-body {
              padding: 16px;
              display: flex;
              flex-direction: column;
              gap: 12px;
            }
            .ok-btn { width: 48px; height: 48px; }
            .subpixel-btn { width: 48px; height: 48px; transform: scale(0.9999); }
            .small-btn { width: 40px; height: 40px; }
          </style>
        </head>
        <body>
          <main style="width: 100%; padding: 16px;">Root fits viewport</main>
          <div role="dialog" aria-modal="true" class="dialog">
            <div class="dialog-body">
              <button type="button" data-testid="ok-btn" class="ok-btn">OK</button>
              <button type="button" data-testid="subpixel-btn" class="subpixel-btn">SP</button>
              <button type="button" data-testid="small-btn" class="small-btn">SM</button>
            </div>
          </div>
        </body>
      </html>`);

    await expectNoOverflowInPageAndDialogs(page);
    await expectTouchTarget(page.getByTestId('ok-btn'));
    await expectTouchTarget(page.getByTestId('subpixel-btn'));

    let smallCaught = false;
    try {
      await expectTouchTarget(page.getByTestId('small-btn'));
    } catch {
      smallCaught = true;
    }
    expect(smallCaught, 'expectTouchTarget must reject a 40x40px control').toBe(true);
  });
});
