import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import type {
  AuditLogDto,
  CatalogItemDto,
  MeDto,
  Page,
  RoleDto,
  SlaLevelDto,
  SystemSettingsResponse,
  WorkCalendarDto,
} from '@vpm/shared';
import {
  expectNoHorizontalScroll,
  expectNoOverflowInPageAndDialogs,
  expectTouchTarget,
} from '../helpers';
import { assertSafeReporters } from '../../playwright.real.config';
import { createPreviewLineMatcher, createServerGuard, expect, test, WEB_ORIGIN } from './fixture';

const ISOLATION_MARKER = 'ISOLATION_MARKER_CA_1';

async function readErrorCode(res: { json(): Promise<unknown> }): Promise<string | undefined> {
  const body = (await res.json()) as { code?: unknown };
  return typeof body.code === 'string' ? body.code : undefined;
}

function assertBaselineAdminAudit(auditPage: Page<AuditLogDto>, adminUserId: number): void {
  const createAdminRows = auditPage.items.filter(
    (row) => row.source === 'SYSTEM' && row.entity === 'user' && row.user_id === null,
  );
  const loginOkRows = auditPage.items.filter(
    (row) =>
      row.source === 'WEB' &&
      row.entity === 'auth' &&
      row.field === 'LOGIN_OK' &&
      row.user_id === adminUserId,
  );
  const passwordChangeRows = auditPage.items.filter(
    (row) =>
      row.source === 'WEB' &&
      row.entity === 'user' &&
      row.user_id === adminUserId &&
      (row.field === 'password_hash' || row.field === 'must_change_password'),
  );

  expect(
    createAdminRows.some((row) => row.field === 'username' && row.new_value === 'admin'),
    'expected SYSTEM audit row for ADMIN creation',
  ).toBe(true);
  expect(loginOkRows.length, 'expected exactly one WEB LOGIN_OK audit row').toBe(1);
  expect(
    passwordChangeRows.some(
      (row) =>
        row.field === 'must_change_password' &&
        row.old_value === 'true' &&
        row.new_value === 'false',
    ),
    'expected WEB audit row for must_change_password transition',
  ).toBe(true);
  expect(
    passwordChangeRows.some(
      (row) => row.field === 'password_hash' && row.old_value === '***' && row.new_value === '***',
    ),
    'expected masked WEB audit row for password_hash change',
  ).toBe(true);
  expect(createAdminRows.length + loginOkRows.length + passwordChangeRows.length).toBe(
    auditPage.total,
  );
}

test.describe('Real API E2E infrastructure smoke suite', () => {
  test('proxies /api/v1/health, rejects unauth /me, logs in in browser context across reload, and enforces Origin/CSRF', async ({
    page,
    withLiveServers,
    adminCredentials,
    sessionFetch,
    apiCall,
  }) => {
    await withLiveServers(() => page.goto('/dang-nhap'));

    // 1. Proxy forwards GET /api/v1/health to NestJS + PGlite.
    const healthRes = await sessionFetch(page.request, 'GET', '/health');
    expect(healthRes.status()).toBe(200);
    expect(healthRes.headers()['content-type'] ?? '').toContain('application/json');
    const healthBody = (await healthRes.json()) as { status: string; db: string };
    expect(healthBody).toEqual({ status: 'ok', db: 'ok' });

    // 2. Unauthenticated GET /api/v1/me returns 401.
    const unauthMeRes = await sessionFetch(page.request, 'GET', '/me');
    expect(unauthMeRes.status()).toBe(401);
    expect(await readErrorCode(unauthMeRes)).toBe('UNAUTHENTICATED');

    // 3. Log in over HTTP in the same browser context and change temporary password.
    const loginRes = await sessionFetch(page.context().request, 'POST', '/auth/login', {
      headers: { Origin: WEB_ORIGIN },
      data: adminCredentials,
    });
    expect(loginRes.status()).toBe(200);
    const loginBody = (await loginRes.json()) as { user: MeDto };
    expect(loginBody.user.username).toBe(adminCredentials.username);
    expect(loginBody.user.must_change_password).toBe(true);

    const nextPassword = `VpmSmoke!${randomBytes(12).toString('hex')}`;
    const changePwdRes = await sessionFetch(page.context().request, 'POST', '/auth/password', {
      headers: {
        Origin: WEB_ORIGIN,
        'X-CSRF-Token': loginBody.user.csrf_token,
      },
      data: {
        current_password: adminCredentials.password,
        new_password: nextPassword,
      },
    });
    expect(changePwdRes.status()).toBe(204);

    // 4. Reload browser page and verify browser cookie jar reads the authenticated user.
    await withLiveServers(() => page.reload());
    const browserMe = await withLiveServers(() =>
      page.evaluate(async () => {
        const res = await fetch('/api/v1/me', { credentials: 'include' });
        const body = res.ok ? ((await res.json()) as MeDto) : null;
        return {
          status: res.status,
          username: body?.username ?? null,
          mustChange: body?.must_change_password ?? null,
          csrfLen: body?.csrf_token?.length ?? 0,
        };
      }),
    );
    expect(browserMe.status).toBe(200);
    expect(browserMe.username).toBe(adminCredentials.username);
    expect(browserMe.mustChange).toBe(false);
    expect(browserMe.csrfLen).toBeGreaterThan(0);

    // Fetch fresh MeDto via boxed safeSessionFetch to construct RealSession for apiCall checks.
    const meRes = await sessionFetch(page.context().request, 'GET', '/me');
    expect(meRes.status()).toBe(200);
    const me = (await meRes.json()) as MeDto;
    const session = { context: page.context(), me };

    // 5. Wrong Origin, missing CSRF, and wrong CSRF all fail with 403 CSRF_INVALID and do not mutate data.
    const badOriginRes = await apiCall(session, 'PUT', '/settings', {
      data: { bam_don_threshold_seconds: 111 },
      origin: 'http://evil.invalid',
    });
    expect(badOriginRes.status()).toBe(403);
    expect(await readErrorCode(badOriginRes)).toBe('CSRF_INVALID');

    const missingCsrfRes = await apiCall(session, 'PUT', '/settings', {
      data: { bam_don_threshold_seconds: 112 },
      csrf: null,
    });
    expect(missingCsrfRes.status()).toBe(403);
    expect(await readErrorCode(missingCsrfRes)).toBe('CSRF_INVALID');

    const wrongCsrfRes = await apiCall(session, 'PUT', '/settings', {
      data: { bam_don_threshold_seconds: 113 },
      csrf: 'invalid-csrf-token-value',
    });
    expect(wrongCsrfRes.status()).toBe(403);
    expect(await readErrorCode(wrongCsrfRes)).toBe('CSRF_INVALID');

    const unchangedRes = await apiCall(session, 'GET', '/settings');
    expect(unchangedRes.status()).toBe(200);
    const unchangedSettings = (await unchangedRes.json()) as SystemSettingsResponse;
    expect(unchangedSettings.bam_don_threshold_seconds.value).toBe(60);

    // 6. Valid write with a distinct value succeeds and read-back reflects the persisted change.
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
    withLiveServers,
  }) => {
    const mockRequests: string[] = [];
    page.on('request', (req) => {
      const url = req.url();
      if (url.includes('/__mock') || url.includes('mockServiceWorker')) {
        mockRequests.push(url);
      }
    });

    await withLiveServers(() => page.goto('/dang-nhap'));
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

  test.describe
    .serial('isolation across consecutive tests on the same preview and API process', () => {
    let priorSessionCookie: string | null = null;
    let firstTestOrigin: string | null = null;
    let testAMarkerVerified = false;

    test.afterAll(() => {
      priorSessionCookie = null;
      firstTestOrigin = null;
      testAMarkerVerified = false;
    });

    test('test A mutates seeded catalog and settings and writes recognizable audit entries', async ({
      page,
      withLiveServers,
      adminSession,
      apiCall,
    }) => {
      await withLiveServers(() => page.goto('/dang-nhap'));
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
      testAMarkerVerified = true;
    });

    test('test B has clean DB with all default seeds, no test A audit markers, and rejects test A session cookie', async ({
      browser,
      sessionFetch,
      page,
      withLiveServers,
      adminSession,
      apiCall,
    }) => {
      await withLiveServers(() => page.goto('/dang-nhap'));
      const currentOrigin = new URL(page.url()).origin;
      expect(currentOrigin).toBe(WEB_ORIGIN);
      expect(firstTestOrigin, 'test A must establish the shared web origin').toBe(WEB_ORIGIN);
      expect(currentOrigin).toBe(firstTestOrigin);
      expect(testAMarkerVerified, 'test A must have written recognizable audit markers').toBe(true);
      expect(priorSessionCookie, 'test A must provide a prior session cookie').not.toBeNull();

      // Old cookie from test A must be rejected with 401.
      const probeCtx = await browser.newContext();
      try {
        const oldCookieRes = await sessionFetch(probeCtx.request, 'GET', '/me', {
          headers: { Cookie: `vpm_session=${priorSessionCookie}` },
        });
        expect(oldCookieRes.status()).toBe(401);
        expect(await readErrorCode(oldCookieRes)).toBe('UNAUTHENTICATED');
      } finally {
        await probeCtx.close();
      }

      // Verify seeded roles (0004).
      const rolesRes = await apiCall(adminSession, 'GET', '/roles');
      expect(rolesRes.status()).toBe(200);
      const roles = (await rolesRes.json()) as RoleDto[];
      expect(roles.map((r) => r.code)).toEqual(
        expect.arrayContaining(['ADMIN', 'COORD', 'TEAM_LEAD', 'ENG', 'CUSTOMER_SIGNER']),
      );

      // Verify all seeded catalog groups from 0006 and 0011.
      const statusCatalogRes = await apiCall(adminSession, 'GET', '/catalog/EQUIPMENT_STATUS');
      expect(statusCatalogRes.status()).toBe(200);
      const statusItems = (await statusCatalogRes.json()) as CatalogItemDto[];
      expect(statusItems.find((item) => item.code === 'IN_USE')?.label_vi).toBe('Đang sử dụng');
      expect(statusItems.map((i) => i.code)).toEqual(
        expect.arrayContaining([
          'IN_USE',
          'TO_BE_INSTALLED',
          'SUSPENDED_SERVICE',
          'SCRAPPED',
          'RETURNED_BACK',
          'DEMO',
          'PILOT',
          'TEST',
        ]),
      );

      const serviceStatusRes = await apiCall(adminSession, 'GET', '/catalog/SERVICE_STATUS');
      expect(serviceStatusRes.status()).toBe(200);
      const serviceStatusItems = (await serviceStatusRes.json()) as CatalogItemDto[];
      expect(serviceStatusItems.map((i) => i.code)).toEqual(
        expect.arrayContaining(['IN_SERVICE', 'OUT_OF_SERVICE']),
      );

      const branchTypeRes = await apiCall(adminSession, 'GET', '/catalog/BRANCH_TYPE');
      expect(branchTypeRes.status()).toBe(200);
      const branchTypeItems = (await branchTypeRes.json()) as CatalogItemDto[];
      expect(branchTypeItems.map((i) => i.code)).toEqual(
        expect.arrayContaining(['ONSITE', 'OFFSITE', 'TEST']),
      );

      const genderRes = await apiCall(adminSession, 'GET', '/catalog/GENDER');
      expect(genderRes.status()).toBe(200);
      const genderItems = (await genderRes.json()) as CatalogItemDto[];
      expect(genderItems.map((i) => i.code)).toEqual(expect.arrayContaining(['MALE', 'FEMALE']));

      const osRes = await apiCall(adminSession, 'GET', '/catalog/OS');
      expect(osRes.status()).toBe(200);
      const osItems = (await osRes.json()) as CatalogItemDto[];
      expect(osItems.map((i) => i.code)).toEqual(
        expect.arrayContaining(['WIN_XP', 'WIN_2000', 'WIN_NT', 'WIN_XPE', 'WIN_7', 'WIN_10']),
      );

      const lineCatalogRes = await apiCall(adminSession, 'GET', '/catalog/EQUIPMENT_LINE');
      expect(lineCatalogRes.status()).toBe(200);
      const lineItems = (await lineCatalogRes.json()) as CatalogItemDto[];
      expect(lineItems.map((i) => i.code)).toEqual(
        expect.arrayContaining(['VTM', 'CDM', 'CRS', 'ATM', 'EKYC']),
      );

      const typeCatalogRes = await apiCall(adminSession, 'GET', '/catalog/EQUIPMENT_TYPE');
      expect(typeCatalogRes.status()).toBe(200);
      const typeItems = (await typeCatalogRes.json()) as CatalogItemDto[];
      expect(typeItems.length).toBeGreaterThanOrEqual(22);
      expect(typeItems.find((i) => i.code === 'CDMP5500')?.parent_code).toBe('CDM');
      expect(typeItems.find((i) => i.code === 'I60XL')?.parent_code).toBe('VTM');
      expect(typeItems.find((i) => i.code === 'S005')?.parent_code).toBe('EKYC');

      // Verify seeded SLA levels and default work calendar (0009).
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

      const calendarsRes = await apiCall(adminSession, 'GET', '/sla/calendars');
      expect(calendarsRes.status()).toBe(200);
      const calendars = (await calendarsRes.json()) as WorkCalendarDto[];
      const defaultCalendar = calendars.find(
        (c) => c.customer_id === null && c.station_id === null,
      );
      expect(defaultCalendar).toBeDefined();
      expect(defaultCalendar?.weekday_start).toBe('08:30');
      expect(defaultCalendar?.weekday_end).toBe('18:00');
      expect(defaultCalendar?.saturday_start).toBe('08:30');
      expect(defaultCalendar?.saturday_end).toBe('12:00');
      expect(defaultCalendar?.sunday_start).toBeNull();
      expect(defaultCalendar?.sunday_end).toBeNull();
      expect(defaultCalendar?.timezone).toBe('+07:00');
      expect(defaultCalendar?.version).toBe(1);

      const settingsRes = await apiCall(adminSession, 'GET', '/settings');
      expect(settingsRes.status()).toBe(200);
      const settings = (await settingsRes.json()) as SystemSettingsResponse;
      expect(settings.bam_don_threshold_seconds.value).toBe(60);

      // Verify audit_log has no test A markers and only baseline ADMIN creation, LOGIN_OK, and password change rows.
      const auditRes = await apiCall(adminSession, 'GET', '/audit?page=1&page_size=200');
      expect(auditRes.status()).toBe(200);
      const auditPage = (await auditRes.json()) as Page<AuditLogDto>;
      expect(auditPage.items.some((row) => row.new_value === ISOLATION_MARKER)).toBe(false);
      expect(auditPage.items.some((row) => row.entity === 'catalog')).toBe(false);
      expect(auditPage.items.some((row) => row.entity === 'system_setting')).toBe(false);

      assertBaselineAdminAudit(auditPage, adminSession.me.id);
    });
  });

  test('standalone test starts with fresh seeds and distinguishes ADMIN creation vs login and password-change audit logs', async ({
    adminSession,
    apiCall,
  }) => {
    const auditRes = await apiCall(adminSession, 'GET', '/audit?page=1&page_size=200');
    expect(auditRes.status()).toBe(200);
    const auditPage = (await auditRes.json()) as Page<AuditLogDto>;

    assertBaselineAdminAudit(auditPage, adminSession.me.id);
  });

  test.describe
    .serial('login rate limit configuration and automatic reset on the same proxy port', () => {
    let rateLimitTriggered = false;

    test.afterAll(() => {
      rateLimitTriggered = false;
    });

    test('setLoginRateLimit enables 429 on the same proxy port without restarting servers', async ({
      page,
      withLiveServers,
      adminCredentials,
      sessionFetch,
      setLoginRateLimit,
    }) => {
      await withLiveServers(() => page.goto('/dang-nhap'));
      const originBefore = new URL(page.url()).origin;
      expect(originBefore).toBe(WEB_ORIGIN);

      await setLoginRateLimit(2);

      // Proxy port remains unchanged and healthy.
      const healthRes = await sessionFetch(page.request, 'GET', '/health');
      expect(healthRes.status()).toBe(200);
      expect(await healthRes.json()).toEqual({ status: 'ok', db: 'ok' });

      const badPassword = `wrong-${randomBytes(8).toString('hex')}`;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const res = await sessionFetch(page.context().request, 'POST', '/auth/login', {
          headers: { Origin: WEB_ORIGIN },
          data: { username: adminCredentials.username, password: badPassword },
        });
        expect(res.status()).toBe(401);
        expect(await readErrorCode(res)).toBe('INVALID_CREDENTIALS');
      }

      const rateLimitedRes = await sessionFetch(page.context().request, 'POST', '/auth/login', {
        headers: { Origin: WEB_ORIGIN },
        data: { username: adminCredentials.username, password: badPassword },
      });
      expect(rateLimitedRes.status()).toBe(429);
      expect(await readErrorCode(rateLimitedRes)).toBe('RATE_LIMITED');
      rateLimitTriggered = true;
    });

    test('login rate limit resets back to 0 on the next test on the same proxy port', async ({
      page,
      withLiveServers,
      adminCredentials,
      sessionFetch,
    }) => {
      expect(rateLimitTriggered, 'prior test must have triggered 429 first').toBe(true);
      await withLiveServers(() => page.goto('/dang-nhap'));
      expect(new URL(page.url()).origin).toBe(WEB_ORIGIN);

      const badPassword = `wrong-${randomBytes(8).toString('hex')}`;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const res = await sessionFetch(page.context().request, 'POST', '/auth/login', {
          headers: { Origin: WEB_ORIGIN },
          data: { username: adminCredentials.username, password: badPassword },
        });
        expect(res.status()).toBe(401);
        expect(await readErrorCode(res)).toBe('INVALID_CREDENTIALS');
      }
    });
  });

  test('blocks the next login and closes all contexts on preview or API exit', async ({
    browser,
  }) => {
    for (const server of ['preview', 'api']) {
      const preview = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null });
      const api = new EventEmitter();
      const guard = createServerGuard(
        { isExited: () => false, onUnexpectedExit: (cb) => api.once('exit', cb) },
        preview,
        browser,
      );
      const first = await browser.newContext();
      const second = await browser.newContext();
      let sent = false;
      const request = {
        fetch: () => {
          sent = true;
          return Promise.reject(new Error('Unexpected login request'));
        },
      };
      const message =
        server === 'preview'
          ? 'Real E2E web preview process exited unexpectedly'
          : 'Real E2E API server process exited unexpectedly';
      try {
        const login = () =>
          guard.sessionFetch(request, 'POST', '/auth/login', {
            headers: { Origin: WEB_ORIGIN },
            data: { username: 'admin', password: randomBytes(12).toString('hex') },
          });
        (server === 'preview' ? preview : api).emit('exit');
        await expect(login()).rejects.toThrow(message);
        expect(sent).toBe(false);
        await guard.waitForContexts();
        expect(browser.contexts().includes(first)).toBe(false);
        expect(browser.contexts().includes(second)).toBe(false);
        expect(guard.assertAlive).toThrow(message);
      } finally {
        guard.dispose();
        await Promise.all([first.close(), second.close()]);
      }
    }
  });

  test('only permits console reporters in config, environment and CLI', () => {
    const message = 'Reporter không được phép dùng cho E2E thật';
    assertSafeReporters([['list'], ['github']], { PLAYWRIGHT_REPORTER: 'line' }, [
      '--reporter=dot,github',
      '--reporter',
      'list',
    ]);
    for (const name of ['html', 'json', 'blob', 'junit', './custom.js']) {
      expect(() => assertSafeReporters([['list'], [name]], {}, [])).toThrow(message);
      expect(() => assertSafeReporters('list', { PLAYWRIGHT_REPORTER: name }, [])).toThrow(message);
      expect(() => assertSafeReporters('list', { PW_TEST_REPORTER: name }, [])).toThrow(message);
      expect(() => assertSafeReporters('list', {}, ['--reporter', name])).toThrow(message);
      expect(() => assertSafeReporters('list', {}, [`--reporter=dot,${name}`])).toThrow(message);
    }
  });

  test('matches the Vite Local line when ANSI codes span chunks', () => {
    const matches = createPreviewLineMatcher();
    expect(matches(`other ➜ Local: ${WEB_ORIGIN}/\n➜ Local: ${WEB_ORIGIN}0/\n`)).toBe(false);
    expect(matches('  ➜  Local:   \x1b[3')).toBe(false);
    expect(matches(`6m${WEB_ORIGIN}/\x1b[0m\r`)).toBe(false);
    expect(matches('\n')).toBe(true);
  });

  test('safeSessionFetch strips Cookie, CSRF token, and Playwright call log from thrown errors', async ({
    sessionFetch,
  }) => {
    const fakeCookie = `vpm_secret_cookie_${randomBytes(6).toString('hex')}`;
    const fakeCsrf = `vpm_secret_csrf_${randomBytes(6).toString('hex')}`;
    const stubRequest = {
      fetch: () =>
        Promise.reject(
          new Error(
            [
              'apiRequestContext.fetch: read ECONNRESET',
              'Call log:',
              '  - → GET http://127.0.0.1:4174/api/v1/me',
              `    - Cookie: vpm_session=${fakeCookie}`,
              `    - X-CSRF-Token: ${fakeCsrf}`,
            ].join('\n'),
          ),
        ),
    };

    let caught: Error | null = null;
    try {
      await sessionFetch(stubRequest, 'GET', '/me');
    } catch (err) {
      caught = err instanceof Error ? err : new Error(String(err));
    }

    expect(caught).not.toBeNull();
    expect(caught?.message).toBe('API GET /api/v1/me failed: ECONNRESET');
    expect(caught?.message).not.toContain('Cookie');
    expect(caught?.message).not.toContain('cookie');
    expect(caught?.message).not.toContain('vpm_session');
    expect(caught?.message).not.toContain(fakeCookie);
    expect(caught?.message).not.toContain(fakeCsrf);
    expect(caught?.message).not.toContain('Call log');
    expect((caught as Error & { cause?: unknown })?.cause).toBeUndefined();
  });

  test('createTestApp drains slow guard after aborted socket before closing DB and enforces bounded shutdown timeout', () => {
    const apiRoot = path.resolve(import.meta.dirname, '../../../api');
    const probeScript = `
      import 'reflect-metadata';
      import http from 'node:http';
      import { Controller, Get, UseGuards } from '@nestjs/common';
      import { Public } from './dist/web-test/src/modules/m1-platform/core/auth.guard.js';
      import { createTestApp } from './dist/web-test/test/helpers/test-app.js';

      const silentLogger = { log() {}, error() {}, warn() {}, debug() {}, verbose() {}, fatal() {} };

      async function runScenario(guardDelayMs, drainTimeoutMs) {
        let guardStartedResolve;
        const guardStarted = new Promise((r) => { guardStartedResolve = r; });
        let guardFinished = false;
        let dbClosed = false;
        let dbClosedDuringGuard = false;
        let dbCloseCount = 0;

        class SlowGuard {
          async canActivate() {
            guardStartedResolve();
            await new Promise((r) => setTimeout(r, guardDelayMs));
            dbClosedDuringGuard = dbClosed;
            guardFinished = true;
            return true;
          }
        }

        class ProbeController {
          ping() { return { ok: true }; }
        }
        Public()(ProbeController);
        Controller('__drain-probe')(ProbeController);
        UseGuards(SlowGuard)(ProbeController);
        Get()(
          ProbeController.prototype,
          'ping',
          Object.getOwnPropertyDescriptor(ProbeController.prototype, 'ping'),
        );

        const fakeDb = {
          db: {},
          close: async () => {
            dbCloseCount += 1;
            dbClosed = true;
          },
        };

        const testApp = await createTestApp({
          controllers: [ProbeController],
          testDb: fakeDb,
          drainInFlightTimeoutMs: drainTimeoutMs,
          logger: silentLogger,
        });

        const addr = testApp.app.getHttpServer().address();
        const req = http.request({
          host: '127.0.0.1',
          port: addr.port,
          path: '/api/v1/__drain-probe',
          method: 'GET',
        });
        req.on('error', () => {});
        req.end();

        await guardStarted;
        req.destroy();
        await new Promise((r) => setTimeout(r, 30));

        let closeError = null;
        try {
          await testApp.close();
        } catch (err) {
          closeError = err instanceof Error ? err.message : String(err);
        }

        return { guardFinished, dbClosedDuringGuard, dbCloseCount, closeError };
      }

      const drained = await runScenario(200, 3000);
      const timedOut = await runScenario(1200, 120);
      console.log(JSON.stringify({ drained, timedOut }));
      process.exit(0);
    `;

    const result = spawnSync(process.execPath, ['--input-type=module', '-e', probeScript], {
      cwd: apiRoot,
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(result.status, 'drain probe subprocess should exit 0').toBe(0);

    const lastLine = result.stdout.trim().split(/\r?\n/).pop() ?? '';
    const parsed = JSON.parse(lastLine) as {
      drained: {
        guardFinished: boolean;
        dbClosedDuringGuard: boolean;
        dbCloseCount: number;
        closeError: string | null;
      };
      timedOut: {
        guardFinished: boolean;
        dbClosedDuringGuard: boolean;
        dbCloseCount: number;
        closeError: string | null;
      };
    };

    expect(parsed.drained).toEqual({
      guardFinished: true,
      dbClosedDuringGuard: false,
      dbCloseCount: 1,
      closeError: null,
    });
    expect(parsed.timedOut.dbCloseCount).toBe(1);
    expect(parsed.timedOut.closeError).toMatch(/TestApp shutdown timed out after 120ms/i);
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

    // New helper MUST fail specifically with a dialog overflow error.
    await expect(expectNoOverflowInPageAndDialogs(page)).rejects.toThrow(
      /dialog.*(?:scrollWidth|exceeds container)/i,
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

    await expect(expectTouchTarget(page.getByTestId('small-btn'))).rejects.toThrow(
      /width 40 < 48/i,
    );
  });
});
