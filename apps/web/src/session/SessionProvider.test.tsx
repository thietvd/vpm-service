import { MantineProvider } from '@mantine/core';
import { QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import { ApiRequestError, login } from '@vpm/api-client';
import type { EmailActionResultDto, MeDto } from '@vpm/shared';
import { http as mswHttp, HttpResponse } from 'msw';
import { StrictMode, useEffect, useState, useLayoutEffect } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { IconUsers } from '@tabler/icons-react';
import { expectSafe } from '../../e2e/helpers-core';
import { createDeferred } from '../../test/helpers/deferred';
import { makeEmail } from '../../test/helpers/mailbox';
import { http } from '../api/http';
import i18n from '../i18n';
import { DEMO_PASSWORD } from '../mock/db/accounts';
import { server } from '../mock/node';
import { markMailOutdated, useMailMarks } from '../queries/mail-marks';
import { mailboxKeys, useEmailActions } from '../queries/mailbox';
import { queryClient } from '../queries/query-client';
import { buildAppRoutes, ensureDemoRoutesLoaded } from '../router';
import type { ManagementRoute } from '../routes/management';
import { vpmTheme } from '../theme/theme';
import { SessionProvider } from './SessionProvider';
import { useSession } from './useSession';

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});

afterEach(() => {
  server.resetHandlers();
  queryClient.clear();
  http.setCsrfToken(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

afterAll(() => {
  server.close();
});

function renderWithRealRouter(
  initialEntry: string,
  opts?: { managementRoutes?: readonly ManagementRoute[] },
) {
  const router = createMemoryRouter(buildAppRoutes(opts), { initialEntries: [initialEntry] });
  const navEntries: Array<{ url: string; key: string }> = [];
  const unsubscribe = router.subscribe((state) => {
    navEntries.push({
      url: state.location.pathname + state.location.search + state.location.hash,
      key: state.location.key,
    });
  });

  const view = render(
    <StrictMode>
      <MantineProvider theme={vpmTheme}>
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </MantineProvider>
    </StrictMode>,
  );

  return { router, navEntries, unsubscribe, ...view };
}

describe('SessionProvider & real ProtectedShell (StrictMode)', () => {
  beforeAll(async () => {
    // Load lazy demo route bundles once; under parallel suite load on Windows,
    // cold dynamic imports can exceed Vitest's default 10s hookTimeout.
    vi.stubEnv('VITE_MOCK_API', '1');
    try {
      await ensureDemoRoutesLoaded();
    } finally {
      vi.unstubAllEnvs();
    }
  }, 60_000);

  beforeEach(() => {
    vi.stubEnv('VITE_MOCK_API', '1');
  });
  it('navigates exactly once (single location key) under StrictMode on 401 and strips old CSRF token on subsequent writes', async () => {
    const loginRes = await fetch('http://localhost/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'dieuphoi.mb', password: DEMO_PASSWORD }),
    });
    expect(loginRes.status).toBe(200);

    const { router, navEntries, unsubscribe } = renderWithRealRouter(
      '/ticket?status=SOLVED#section-top',
    );

    await waitFor(() => {
      expect(screen.getByTestId('header-user-name').textContent).toContain(
        'Điều phối viên Miền Bắc',
      );
    });

    queryClient.setQueryData(['sample-key'], { cached: true });

    let capturedWriteCsrf: string | null = 'UNSET';
    server.use(
      mswHttp.get('*/api/v1/expired-a', () =>
        HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Expired' }, { status: 401 }),
      ),
      mswHttp.get('*/api/v1/expired-b', () =>
        HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Expired' }, { status: 401 }),
      ),
      mswHttp.post('*/api/v1/after-401', ({ request }) => {
        capturedWriteCsrf = request.headers.get('x-csrf-token');
        return HttpResponse.json({ ok: true });
      }),
    );

    navEntries.length = 0;

    await Promise.allSettled([
      http.request('GET', '/expired-a'),
      http.request('GET', '/expired-b'),
    ]);

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/dang-nhap');
      expect(router.state.location.search).toBe('?next=%2Fticket%3Fstatus%3DSOLVED');
      expect(router.state.location.hash).toBe('');
    });

    expect(queryClient.getQueryData(['sample-key'])).toBeUndefined();
    const loginNavs = navEntries.filter((e) => e.url.startsWith('/dang-nhap'));
    const uniqueLoginKeys = new Set(loginNavs.map((e) => e.key));
    expect(loginNavs).toHaveLength(1);
    expect(uniqueLoginKeys.size).toBe(1);

    await http.request('POST', '/after-401', { body: { a: 1 } });
    expectSafe(capturedWriteCsrf === null, 'Sau 401, lệnh ghi không được mang mã CSRF cũ');

    unsubscribe();
  });

  it('does not get stuck in loading when BroadcastChannel arrives and visibilitychange fires (>60s) while /me is pending (both 200 and 401)', async () => {
    await fetch('http://localhost/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: DEMO_PASSWORD }),
    });

    const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const { router, unsubscribe } = renderWithRealRouter('/');
    await waitFor(() => {
      expect(screen.getByTestId('header-user-name').textContent).toContain('Quản trị viên');
    });

    // Case 1: /me returns 200 (different user) while BroadcastChannel + visibilitychange overlap
    let releaseMe200!: () => void;
    const me200Gate = new Promise<void>((resolve) => {
      releaseMe200 = resolve;
    });
    let markMe200Started!: () => void;
    const me200Started = new Promise<void>((resolve) => {
      markMe200Started = resolve;
    });
    let meCalls = 0;
    server.use(
      mswHttp.get('*/api/v1/me', async () => {
        meCalls += 1;
        markMe200Started();
        await me200Gate;
        return HttpResponse.json({
          id: 2,
          username: 'dieuphoi.mb',
          full_name: 'Điều phối viên Miền Bắc',
          email: 'dieuphoi.mb@example.com',
          phone: '09xx xxx 102',
          locale: 'vi',
          must_change_password: false,
          roles: ['COORD'],
          permissions: ['customer.view'],
          stations: { all: false, ids: [1] },
          team_id: null,
          csrf_token: 'csrf-from-other-tab',
        });
      }),
    );

    queryClient.setQueryData(['admin-only-cache'], { secret: true });
    const otherTab = new BroadcastChannel('vpm-session');

    // Advance clock > 60s, receive BroadcastChannel, wait until /me is actually in-flight, then fire visibilitychange
    dateNowSpy.mockReturnValue(1_061_000);
    act(() => {
      otherTab.postMessage({ type: 'switch' });
    });
    await me200Started;
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    releaseMe200();

    await waitFor(() => {
      expect(screen.getByTestId('header-user-name').textContent).toContain(
        'Điều phối viên Miền Bắc',
      );
    });
    expect(meCalls).toBe(1);
    expect(queryClient.getQueryData(['admin-only-cache'])).toBeUndefined();

    // Case 2: BroadcastChannel + visibilitychange overlap and /me returns 401 -> leaves loading and redirects
    let releaseMe401!: () => void;
    const me401Gate = new Promise<void>((resolve) => {
      releaseMe401 = resolve;
    });
    let markMe401Started!: () => void;
    const me401Started = new Promise<void>((resolve) => {
      markMe401Started = resolve;
    });
    server.use(
      mswHttp.get('*/api/v1/me', async () => {
        markMe401Started();
        await me401Gate;
        return HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Expired' }, { status: 401 });
      }),
    );

    dateNowSpy.mockReturnValue(1_130_000);
    act(() => {
      otherTab.postMessage({ type: 'logout' });
    });
    await me401Started;
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    releaseMe401();

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/dang-nhap');
      expect(router.state.location.search).toBe('');
    });

    otherTab.close();
    dateNowSpy.mockRestore();
    unsubscribe();
  });

  it('finishes logout on 401 before the other tab’s /me resolves and ignores its late 200', async () => {
    const { user } = await login(http, { username: 'admin', password: DEMO_PASSWORD });
    const { router, navEntries, unsubscribe } = renderWithRealRouter('/ticket');
    await screen.findByTestId('header-user-name');

    const logoutStarted = Promise.withResolvers<void>();
    const finishLogout = Promise.withResolvers<void>();
    const lateMe = Promise.withResolvers<typeof user>();
    server.use(
      mswHttp.post('*/api/v1/auth/logout', async () => {
        logoutStarted.resolve();
        await finishLogout.promise;
        return HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Expired' }, { status: 401 });
      }),
    );

    const otherTab = new BroadcastChannel('vpm-session');
    try {
      act(() => {
        screen.getByRole('button', { name: 'Đăng xuất' }).click();
      });
      await logoutStarted.promise;
      const request = vi.spyOn(http, 'request').mockReturnValueOnce(lateMe.promise);
      otherTab.postMessage({ type: 'logout' });
      await waitFor(() => {
        expect(request).toHaveBeenCalledWith(
          'GET',
          '/me',
          expect.objectContaining({ authProbe: true }),
        );
      });

      finishLogout.resolve();
      await screen.findByRole('heading', { name: 'Đăng nhập hệ thống' });
      expect(router.state.location).toMatchObject({ pathname: '/dang-nhap', search: '' });

      await act(async () => {
        lateMe.resolve(user);
        await lateMe.promise;
      });
      expect(navEntries.map((entry) => entry.url)).toEqual(['/dang-nhap']);
      expect(screen.getByRole('heading', { name: 'Đăng nhập hệ thống' })).toBeTruthy();
    } finally {
      finishLogout.resolve();
      lateMe.resolve(user);
      otherTab.close();
      unsubscribe();
    }
  });

  it('keeps content masked on retry after a role switch and shows a second /me network error', async () => {
    await login(http, { username: 'admin', password: DEMO_PASSWORD });
    const { router, navEntries, unsubscribe } = renderWithRealRouter('/ticket');
    await screen.findByTestId('header-user-name');

    const retryStarted = Promise.withResolvers<void>();
    const finishRetry = Promise.withResolvers<void>();
    let attempts = 0;
    server.use(
      mswHttp.get('*/api/v1/me', async () => {
        attempts += 1;
        if (attempts === 2) {
          retryStarted.resolve();
          await finishRetry.promise;
        }
        return HttpResponse.error();
      }),
    );

    const otherTab = new BroadcastChannel('vpm-session');
    try {
      otherTab.postMessage({ type: 'switch' });
      const retry = await screen.findByRole('button', { name: 'Thử lại' }, { timeout: 5000 });
      act(() => {
        retry.click();
      });
      await retryStarted.promise;
      expect(screen.queryByTestId('header-user-name')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Thử lại' })).toBeNull();
      expect(router.state.location.pathname).toBe('/ticket');

      finishRetry.resolve();
      await screen.findByText('Không thể kết nối máy chủ');
      expect(screen.getByRole('button', { name: 'Thử lại' })).toBeTruthy();
      expect(attempts).toBe(2);
      expect(navEntries).toHaveLength(0);
    } finally {
      finishRetry.resolve();
      otherTab.close();
      unsubscribe();
    }
  });

  it('ignores stale out-of-order /me 200 from visibilitychange arriving after logout, and clears cache when /me switches user', async () => {
    await fetch('http://localhost/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: DEMO_PASSWORD }),
    });

    const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(2_000_000);
    const { router, navEntries, unsubscribe } = renderWithRealRouter('/');
    await waitFor(() => {
      expect(screen.getByTestId('header-user-name').textContent).toContain('Quản trị viên');
    });

    // Visibilitychange triggers /me that hangs until AFTER user logs out
    let releaseLateMe!: () => void;
    const lateMeGate = new Promise<void>((resolve) => {
      releaseLateMe = resolve;
    });
    const lateMeStarted = createDeferred<void>();
    server.use(
      mswHttp.get('*/api/v1/me', async () => {
        lateMeStarted.resolve();
        await lateMeGate;
        return HttpResponse.json({
          id: 1,
          username: 'admin',
          full_name: 'Quản trị viên',
          email: 'admin@example.com',
          phone: '09xx xxx 101',
          locale: 'vi',
          must_change_password: false,
          roles: ['ADMIN'],
          permissions: [],
          stations: { all: true, ids: [] },
          team_id: null,
          csrf_token: 'stale-csrf',
        });
      }),
    );

    const requestSpy = vi.spyOn(http, 'request');
    dateNowSpy.mockReturnValue(2_065_000);
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await lateMeStarted.promise;
    const lateMeIndex = requestSpy.mock.calls.findIndex(
      ([method, path]) => method === 'GET' && path === '/me',
    );
    const lateMePromise = requestSpy.mock.results[lateMeIndex]?.value as Promise<unknown>;

    // User clicks logout before the visibilitychange /me resolves
    const logoutBtn = screen.getByRole('button', { name: 'Đăng xuất' });
    act(() => {
      logoutBtn.click();
    });

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/dang-nhap');
    });

    // Now the late 200 /me arrives — it MUST NOT log the user back in!
    await act(async () => {
      releaseLateMe();
      await lateMePromise.catch(() => undefined);
    });
    expect(router.state.location.pathname).toBe('/dang-nhap');
    expect(navEntries.map((entry) => entry.url)).toEqual(['/dang-nhap']);

    dateNowSpy.mockRestore();
    unsubscribe();
  });

  it('ignores stale boot /me 200 arriving after BroadcastChannel logout from another tab', async () => {
    let releaseBootMe!: () => void;
    const bootMeGate = new Promise<void>((resolve) => {
      releaseBootMe = resolve;
    });
    const bootMeStarted = createDeferred<void>();
    let callCount = 0;
    server.use(
      mswHttp.get('*/api/v1/me', async () => {
        callCount += 1;
        if (callCount === 1) {
          bootMeStarted.resolve();
          await bootMeGate;
          return HttpResponse.json({
            id: 1,
            username: 'admin',
            full_name: 'Quản trị viên',
            email: 'admin@example.com',
            phone: '09xx xxx 101',
            locale: 'vi',
            must_change_password: false,
            roles: ['ADMIN'],
            permissions: [],
            stations: { all: true, ids: [] },
            team_id: null,
            csrf_token: 'boot-stale-csrf',
          });
        }
        return HttpResponse.json(
          { code: 'UNAUTHENTICATED', message: 'Logged out' },
          { status: 401 },
        );
      }),
    );

    const requestSpy = vi.spyOn(http, 'request');
    const { router, navEntries, unsubscribe } = renderWithRealRouter('/');
    await bootMeStarted.promise;
    const bootMeIndex = requestSpy.mock.calls.findIndex(
      ([method, path]) => method === 'GET' && path === '/me',
    );
    const bootMePromise = requestSpy.mock.results[bootMeIndex]?.value as Promise<unknown>;

    // Before boot /me resolves, another tab broadcasts logout -> second /me returns 401 immediately
    const otherTab = new BroadcastChannel('vpm-session');
    act(() => {
      otherTab.postMessage({ type: 'logout' });
    });

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/dang-nhap');
      expect(router.state.location.search).toBe('');
    });

    // Now boot /me finally resolves 200 out-of-order — MUST NOT overwrite anonymous state!
    await act(async () => {
      releaseBootMe();
      await bootMePromise.catch(() => undefined);
    });
    expect(router.state.location.pathname).toBe('/dang-nhap');
    expect(navEntries.map((entry) => entry.url)).toEqual(['/dang-nhap']);

    otherTab.close();
    unsubscribe();
  });

  it('clears queryCache when visibilitychange /me returns a different user', async () => {
    await fetch('http://localhost/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: DEMO_PASSWORD }),
    });

    const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(3_000_000);
    const { unsubscribe } = renderWithRealRouter('/');
    await waitFor(() => {
      expect(screen.getByTestId('header-user-name').textContent).toContain('Quản trị viên');
    });

    queryClient.setQueryData(['user-scoped-data'], { forAdmin: true });

    server.use(
      mswHttp.get('*/api/v1/me', () =>
        HttpResponse.json({
          id: 2,
          username: 'dieuphoi.mb',
          full_name: 'Điều phối viên Miền Bắc',
          email: 'dieuphoi.mb@example.com',
          phone: '09xx xxx 102',
          locale: 'vi',
          must_change_password: false,
          roles: ['COORD'],
          permissions: ['customer.view'],
          stations: { all: false, ids: [1] },
          team_id: null,
          csrf_token: 'new-user-csrf',
        }),
      ),
    );

    dateNowSpy.mockReturnValue(3_065_000);
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await waitFor(() => {
      expect(screen.getByTestId('header-user-name').textContent).toContain(
        'Điều phối viên Miền Bắc',
      );
    });
    expect(queryClient.getQueryData(['user-scoped-data'])).toBeUndefined();

    dateNowSpy.mockRestore();
    unsubscribe();
  });

  it('ignores a delayed 401 from a previous session after user signs in again', async () => {
    let sessionRef: ReturnType<typeof useSession> | null = null;
    function Probe() {
      const session = useSession();
      useLayoutEffect(() => {
        sessionRef = session;
      }, [session]);
      return <div data-testid="user">{session.me?.username ?? 'none'}</div>;
    }

    let releaseOld401!: () => void;
    const old401Gate = new Promise<void>((resolve) => {
      releaseOld401 = resolve;
    });

    server.use(
      mswHttp.get('*/api/v1/slow-old-session', async () => {
        await old401Gate;
        return HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Old' }, { status: 401 });
      }),
    );

    const router = createMemoryRouter(
      [
        {
          path: '/',
          element: (
            <StrictMode>
              <MantineProvider theme={vpmTheme}>
                <QueryClientProvider client={queryClient}>
                  <SessionProvider>
                    <Probe />
                  </SessionProvider>
                </QueryClientProvider>
              </MantineProvider>
            </StrictMode>
          ),
        },
      ],
      { initialEntries: ['/'] },
    );
    render(<RouterProvider router={router} />);

    await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('none'));

    await act(async () => {
      await sessionRef!.signIn({ username: 'admin', password: DEMO_PASSWORD });
    });
    await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('admin'));

    const slowReq = http.request('GET', '/slow-old-session');

    await act(async () => {
      await sessionRef!.signIn({ username: 'dieuphoi.mb', password: DEMO_PASSWORD });
    });
    await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('dieuphoi.mb'));

    releaseOld401();
    await expect(slowReq).rejects.toThrow();

    expect(screen.getByTestId('user').textContent).toBe('dieuphoi.mb');
  });

  it('rejects old CSRF token after role switch and accepts new token', async () => {
    const loginRes = await fetch('http://localhost/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: DEMO_PASSWORD }),
    });
    const { user: adminUser } = (await loginRes.json()) as {
      user: { csrf_token: string };
    };
    const oldToken = adminUser.csrf_token;

    const switchRes = await fetch('http://localhost/api/v1/__mock/switch-role', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': oldToken,
      },
      body: JSON.stringify({ username: 'ktv.mb1' }),
    });
    expect(switchRes.status).toBe(200);
    const { user: ktvUser } = (await switchRes.json()) as {
      user: { username: string; csrf_token: string };
    };
    expect(ktvUser.username).toBe('ktv.mb1');
    expectSafe(ktvUser.csrf_token !== oldToken, 'Đổi vai trò phải cấp mã CSRF mới');

    const oldTokenAttempt = await fetch('http://localhost/api/v1/__mock/reset', {
      method: 'POST',
      headers: { 'X-CSRF-Token': oldToken },
    });
    expect(oldTokenAttempt.status).toBe(403);
    await expect(oldTokenAttempt.json()).resolves.toMatchObject({ code: 'CSRF_INVALID' });

    const newTokenAttempt = await fetch('http://localhost/api/v1/__mock/reset', {
      method: 'POST',
      headers: { 'X-CSRF-Token': ktvUser.csrf_token },
    });
    expect(newTokenAttempt.status).toBe(200);
  });

  it('remains unauthenticated on reload after signOut and emits clean BroadcastChannel events without tokens or user data', async () => {
    const receivedEvents: unknown[] = [];
    const observer = new BroadcastChannel('vpm-session');
    observer.addEventListener('message', (e) => {
      receivedEvents.push(e.data);
    });

    let sessionRef: ReturnType<typeof useSession> | null = null;
    function Probe() {
      const session = useSession();
      useLayoutEffect(() => {
        sessionRef = session;
      }, [session]);
      return <div data-testid="status">{session.status}</div>;
    }

    const createProbeRouter = () =>
      createMemoryRouter(
        [
          {
            path: '/',
            element: (
              <StrictMode>
                <MantineProvider theme={vpmTheme}>
                  <QueryClientProvider client={queryClient}>
                    <SessionProvider>
                      <Probe />
                    </SessionProvider>
                  </QueryClientProvider>
                </MantineProvider>
              </StrictMode>
            ),
          },
        ],
        { initialEntries: ['/'] },
      );

    const first = render(<RouterProvider router={createProbeRouter()} />);
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('anonymous'));

    await act(async () => {
      await sessionRef!.signIn({ username: 'admin', password: DEMO_PASSWORD });
    });
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('authenticated'));

    act(() => {
      sessionRef!.replaceSession({
        ...sessionRef!.me!,
      });
    });

    await act(async () => {
      await sessionRef!.signOut();
    });
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('anonymous'));
    first.unmount();

    // Reload: mount a fresh SessionProvider and confirm still unauthenticated
    render(<RouterProvider router={createProbeRouter()} />);
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('anonymous'));

    await waitFor(() => expect(receivedEvents).toHaveLength(3));
    expect(receivedEvents).toEqual([{ type: 'login' }, { type: 'switch' }, { type: 'logout' }]);

    observer.close();
  });

  it('redirects to /dang-nhap without next when logout returns 401', async () => {
    await fetch('http://localhost/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'dieuphoi.mb', password: DEMO_PASSWORD }),
    });

    const { router, unsubscribe } = renderWithRealRouter('/ticket?status=SOLVED');
    await waitFor(() => {
      expect(screen.getByTestId('header-user-name').textContent).toContain(
        'Điều phối viên Miền Bắc',
      );
    });

    server.use(
      mswHttp.post('*/api/v1/auth/logout', () =>
        HttpResponse.json(
          { code: 'UNAUTHENTICATED', message: 'Already logged out' },
          { status: 401 },
        ),
      ),
    );

    const logoutBtn = screen.getByRole('button', { name: 'Đăng xuất' });
    act(() => {
      logoutBtn.click();
    });

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/dang-nhap');
      expect(router.state.location.search).toBe('');
    });

    unsubscribe();
  });

  it('shows translated error with close label and keeps session when logout fails with network error', async () => {
    await fetch('http://localhost/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'dieuphoi.mb', password: DEMO_PASSWORD }),
    });

    const { router, unsubscribe } = renderWithRealRouter('/tai-khoan');
    await waitFor(() => {
      expect(screen.getByTestId('header-user-name').textContent).toContain(
        'Điều phối viên Miền Bắc',
      );
    });

    server.use(mswHttp.post('*/api/v1/auth/logout', () => HttpResponse.error()));

    const logoutButtons = screen.getAllByRole('button', { name: 'Đăng xuất' });
    act(() => {
      logoutButtons[0]!.click();
    });

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Đóng' })).toBeTruthy();
    });

    expect(router.state.location.pathname).toBe('/tai-khoan');
    expect(screen.getByTestId('header-user-name').textContent).toContain('Điều phối viên Miền Bắc');

    unsubscribe();
  });

  it('redirects already-authenticated user opening /dang-nhap?next=/ticket to role landing instead of next', async () => {
    await fetch('http://localhost/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'dieuphoi.mb', password: DEMO_PASSWORD }),
    });

    const { router, unsubscribe } = renderWithRealRouter('/dang-nhap?next=%2Fticket');
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/');
      expect(router.state.location.search).toBe('');
    });

    unsubscribe();
  });

  it('sets document.title according to actual rendered screen for NoAccessPage and NotFoundPage', async () => {
    await fetch('http://localhost/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'ktv.mb1', password: DEMO_PASSWORD }),
    });

    const noAccessView = renderWithRealRouter('/nguoi-dung');
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Không có quyền' })).toBeTruthy();
      expect(document.title).toBe('Không có quyền – VPM Service');
    });
    noAccessView.unsubscribe();
    noAccessView.unmount();

    const notFoundView = renderWithRealRouter('/ticket/abc');
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Không tìm thấy trang' })).toBeTruthy();
      expect(document.title).toBe('Không tìm thấy trang – VPM Service');
    });
    notFoundView.unsubscribe();
  });

  it.each([
    ['ktv.mb1', '/viec-cua-toi'],
    ['nganhang.a', '/ky-xac-nhan'],
  ])(
    'redirects %s from / to its own landing page instead of NoAccessPage',
    async (username, landing) => {
      await login(http, { username, password: DEMO_PASSWORD });

      const view = renderWithRealRouter('/');
      await waitFor(() => {
        expect(view.router.state.location.pathname).toBe(landing);
      });
      expect(screen.queryByRole('heading', { name: 'Không có quyền' })).toBeNull();
      view.unsubscribe();
    },
  );

  it('does not trigger onUnauthorized during initial /me auth probe 401', async () => {
    const unauthSpy = vi.fn();
    const unsubscribe = http.onUnauthorized(unauthSpy);

    const view = renderWithRealRouter('/');
    await waitFor(() => {
      expect(view.router.state.location.pathname).toBe('/dang-nhap');
    });
    expect(unauthSpy).not.toHaveBeenCalled();

    view.unsubscribe();
    unsubscribe();
  });
});

function makeBaseMe(overrides: Partial<MeDto> = {}): MeDto {
  return {
    id: 10,
    username: 'scope.tester',
    full_name: 'Scope Tester',
    email: 'scope@example.com',
    phone: null,
    locale: 'vi',
    must_change_password: false,
    roles: ['COORD'],
    permissions: ['customer.view', 'equipment.view'],
    stations: { all: false, ids: [1, 2] },
    team_id: null,
    csrf_token: 'csrf-scope-1',
    ...overrides,
  };
}

async function renderSession() {
  server.use(mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeBaseMe())));
  const { result } = renderHook(useSession, {
    wrapper: ({ children }) => (
      <MantineProvider theme={vpmTheme}>
        <SessionProvider>{children}</SessionProvider>
      </MantineProvider>
    ),
  });
  await waitFor(() => expect(result.current.status).toBe('authenticated'));
  return result;
}

const profile = { full_name: 'B', email: null, phone: null, locale: 'en' } as const;
const passwordChange = { current_password: DEMO_PASSWORD, new_password: DEMO_PASSWORD + '1' };

describe('SessionProvider Task 5: scopeSeq, refreshSession, onForbidden, and locale sync', () => {
  afterEach(async () => {
    await i18n.changeLanguage('vi');
  });

  it.each([false, true])(
    'L3-1 preserves the PUT profile when the older password GET returns (narrow scope = %s)',
    async (narrow) => {
      const session = await renderSession();
      const old = Promise.withResolvers<MeDto>();
      const fresh = Promise.withResolvers<MeDto>();
      const permissions: MeDto['permissions'] = narrow
        ? ['customer.view']
        : makeBaseMe().permissions;
      const request = vi
        .spyOn(http, 'request')
        .mockResolvedValueOnce(undefined)
        .mockReturnValueOnce(old.promise)
        .mockResolvedValueOnce(makeBaseMe(profile))
        .mockReturnValueOnce(fresh.promise);

      const password = session.current.changeUserPassword(passwordChange);
      await waitFor(() => expect(request.mock.calls.length).toBe(2));
      let save!: Promise<MeDto | null>;
      await act(async () => {
        save = session.current.updateProfile(profile);
        await request.mock.results[2]!.value;
      });
      expectSafe(session.current.me?.full_name === 'B', 'Phiên phải mang họ tên vừa lưu');
      expect(i18n.language).toBe('en');
      expect(request.mock.calls.length).toBe(3);

      await act(async () => {
        old.resolve(makeBaseMe({ full_name: 'A', permissions }));
        await old.promise;
      });
      expectSafe(session.current.me?.full_name === 'B', 'Phiên phải mang họ tên vừa lưu');
      expectSafe(session.current.me?.email === null, 'Phiên phải mang email vừa lưu');
      expect(i18n.language).toBe('en');
      expect(session.current.can('equipment.view')).toBe(!narrow);
      expect(session.current.scopeSeq).toBe(narrow ? 1 : 0);
      expect(request.mock.calls.length).toBe(4);
      await act(async () => {
        fresh.resolve(makeBaseMe({ ...profile, permissions }));
        await save;
        const result = await password;
        expect(result.status === 'succeeded' && result.me.full_name === 'B').toBe(true);
      });
    },
  );

  it('shares one trailing GET with all waiters even when the transport ignores cancellation', async () => {
    const session = await renderSession();
    const old = Promise.withResolvers<MeDto>();
    const fresh = Promise.withResolvers<MeDto>();
    const request = vi
      .spyOn(http, 'request')
      .mockReturnValueOnce(old.promise)
      .mockReturnValueOnce(fresh.promise);
    const first = session.current.refreshSession();
    await waitFor(() => expect(request.mock.calls.length).toBe(1));
    const second = session.current.refreshSession();
    const third = session.current.refreshSession();
    expect(request.mock.calls.length).toBe(1);
    await act(async () => {
      old.resolve(makeBaseMe({ full_name: 'Stale' }));
      await old.promise;
    });
    expect(request.mock.calls.length).toBe(2);
    expectSafe(
      session.current.me?.full_name === 'Scope Tester',
      'Kết quả GET cũ không được ghi vào phiên',
    );
    await act(async () => {
      fresh.resolve(makeBaseMe({ full_name: 'Fresh' }));
      const results = await Promise.all([first, second, third]);
      expectSafe(
        results.length === 3 && results.every((dto) => dto?.full_name === 'Fresh'),
        'Cả ba lệnh đang chờ phải nhận hồ sơ từ GET cuối',
      );
    });
    expect(request.mock.calls.length).toBe(2);
  });

  it('does not return a different identity discovered by GET to callers of the old epoch', async () => {
    const session = await renderSession();
    vi.spyOn(http, 'request').mockResolvedValueOnce(makeBaseMe({ csrf_token: 'csrf-next' }));
    await act(async () => {
      const dto = await session.current.refreshSession();
      expect(dto === null).toBe(true);
    });
    expect(session.current.scopeSeq).toBe(1);
    expect(session.current.isRevalidating).toBe(false);
  });

  it('drops the mail marks when the scope changes and when it unmounts', async () => {
    const session = await renderSession();
    const isMarked = () => {
      const marks = renderHook(() => useMailMarks(1, 0, 301));
      const { isOutdated } = marks.result.current;
      marks.unmount();
      return isOutdated;
    };
    markMailOutdated(1, 0, 301);
    expect(isMarked()).toBe(true);
    server.use(
      mswHttp.get('*/api/v1/me', () =>
        HttpResponse.json(makeBaseMe({ permissions: ['customer.view'] })),
      ),
    );
    await act(() => session.current.refreshSession());
    expect(session.current.scopeSeq).toBe(1);
    expect(isMarked()).toBe(false);

    markMailOutdated(1, 0, 301);
    cleanup();
    expect(isMarked()).toBe(false);
  });

  describe('#250: a mail command still waits when the provider unmounts', () => {
    const refuse = (status: number, code: string) => (): EmailActionResultDto => {
      throw new ApiRequestError(status, code, 'Refused');
    };

    it.each<[string, () => EmailActionResultDto]>([
      ['404', refuse(404, 'NOT_FOUND')],
      ['422', refuse(422, 'EMAIL_STATE_NOT_ALLOWED')],
      ['503', refuse(503, 'EMAIL_PROCESS_FAILED')],
      ['a mail', () => ({ email: makeEmail() })],
      ['no mail', () => ({ email: null })],
    ])('%s comes later: no mark and no change of the cache', async (_name, answer) => {
      const me = makeBaseMe({ permissions: ['email.handle'] });
      server.use(mswHttp.get('*/api/v1/me', () => HttpResponse.json(me)));
      const { result } = renderHook(
        () => ({ session: useSession(), actions: useEmailActions(301) }),
        {
          wrapper: ({ children }) => (
            <MantineProvider theme={vpmTheme}>
              <QueryClientProvider client={queryClient}>
                <SessionProvider>{children}</SessionProvider>
              </QueryClientProvider>
            </MantineProvider>
          ),
        },
      );
      await waitFor(() => expect(result.current.session.status).toBe('authenticated'));
      const expectedScope = result.current.session.getScopeGeneration();

      const pending = createDeferred<void>();
      const request = vi.spyOn(http, 'request').mockImplementationOnce(async () => {
        await pending.promise;
        return answer();
      });
      const command = result.current.actions.reprocess({ expectedScope });
      await waitFor(() => expect(request.mock.calls.length).toBe(1));

      cleanup();
      const cacheKey = mailboxKeys.detail(me.id, 301);
      queryClient.setQueryData(cacheKey, 'copy');
      const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
      const cancel = vi.spyOn(queryClient, 'cancelQueries');
      // Mounted before the answer: a mark that hides a mail only counts for a screen that is open.
      const marks = renderHook(() => useMailMarks(me.id, expectedScope, 301));

      await act(async () => {
        pending.resolve();
        expect((await command).status).toBe('stale');
      });
      const { hidden, isOutdated } = marks.result.current;
      expect([hidden === null, isOutdated]).toEqual([true, false]);
      expect(queryClient.getQueryData(cacheKey) === 'copy').toBe(true);
      expect([invalidate.mock.calls.length, cancel.mock.calls.length]).toEqual([0, 0]);
    });
  });

  it('L3-2 discards the business 401 and failed logout of A after another tab signs in B', async () => {
    const session = await renderSession();
    const pending = Promise.withResolvers<void>();
    const otherTab = new BroadcastChannel('vpm-session');
    server.use(
      mswHttp.get('*/api/v1/customers', () =>
        HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Expired' }, { status: 401 }),
      ),
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeBaseMe({ id: 20 }))),
    );
    try {
      vi.spyOn(http, 'request').mockReturnValueOnce(pending.promise);
      let logout!: Promise<void>;
      act(() => {
        logout = session.current.signOut();
      });
      await expect(http.request('GET', '/customers')).rejects.toMatchObject({ status: 401 });
      otherTab.postMessage({ type: 'login' });
      await waitFor(() => expect(session.current.me?.id).toBe(20));
      await act(async () => {
        pending.reject(new TypeError('Offline'));
        await logout;
      });
      expect(session.current.status).toBe('authenticated');
      expect(session.current.me?.id).toBe(20);
      expect(session.current.isLoggingOut).toBe(false);
      expect(session.current.endReason).toBeNull();
      expect(session.current.logoutErrorCode).toBeNull();
    } finally {
      otherTab.close();
    }
  });

  it.each(['PUT', 'POST'])(
    'L3-3 reconciles %s completed during a failed logout',
    async (method) => {
      const session = await renderSession();
      const write = Promise.withResolvers<MeDto | void>();
      const pending = Promise.withResolvers<void>();
      const saved = makeBaseMe(method === 'PUT' ? profile : {});
      const request = vi
        .spyOn(http, 'request')
        .mockReturnValueOnce(write.promise)
        .mockReturnValueOnce(pending.promise)
        .mockResolvedValueOnce(saved);
      const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
      const post = vi.spyOn(BroadcastChannel.prototype, 'postMessage');
      const saving =
        method === 'PUT'
          ? session.current.updateProfile(profile)
          : session.current.changeUserPassword(passwordChange);
      let logout!: Promise<void>;
      act(() => {
        logout = session.current.signOut();
      });
      await act(async () => {
        write.resolve(method === 'PUT' ? saved : undefined);
        await write.promise;
      });
      await act(async () => {
        pending.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'Failed'));
        await logout;
        await saving;
      });
      expect(session.current.status).toBe('authenticated');
      expect(session.current.isLoggingOut).toBe(false);
      expect(invalidate.mock.calls.map(([options]) => options?.queryKey)).toEqual([
        ['org', 'listUsers'],
        ['org', 'getUser'],
        ['org', 'listCandidates'],
        ['teams'],
        ['audit'],
      ]);
      expect(post.mock.calls.length).toBe(1);
      expect((post.mock.calls[0]?.[0] as { type?: string })?.type === 'refresh').toBe(true);
      expect(request.mock.calls.map(([verb, path]) => [verb, path])).toEqual([
        [method, method === 'PUT' ? '/me' : '/auth/password'],
        ['POST', '/auth/logout'],
        ['GET', '/me'],
      ]);
      expectSafe(
        session.current.me?.full_name === saved.full_name,
        'Phiên phải mang họ tên vừa lưu',
      );
    },
  );

  it('L3-4 settles password change of A as stale before its GET returns, never with B', async () => {
    const session = await renderSession();
    const old = Promise.withResolvers<MeDto>();
    const otherTab = new BroadcastChannel('vpm-session');
    const request = vi
      .spyOn(http, 'request')
      .mockResolvedValueOnce(undefined)
      .mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce(makeBaseMe({ id: 20 }));
    try {
      let status = 'pending';
      const password = session.current.changeUserPassword(passwordChange).then((result) => {
        status = result.status;
      });
      await waitFor(() => expect(request.mock.calls.length).toBe(2));
      otherTab.postMessage({ type: 'login' });
      await waitFor(() => expect(session.current.me?.id).toBe(20));
      expect(status).toBe('stale');
      await act(async () => {
        old.resolve(makeBaseMe());
        await password;
      });
      expect(status).toBe('stale');
      expect(session.current.me?.id).toBe(20);
    } finally {
      old.resolve(makeBaseMe());
      otherTab.close();
    }
  });

  it('cancels slow queries before clearing cache, increments scopeSeq, and remounts dialog when permissions, stations.all, stations.ids, must_change_password, or csrf_token change via refreshSession and replaceSession', async () => {
    let currentMe = makeBaseMe();
    server.use(mswHttp.get('*/api/v1/me', () => HttpResponse.json(currentMe)));

    let sessionRef: ReturnType<typeof useSession> | null = null;
    const abortedSignals: boolean[] = [];

    function DialogAndQueryChild() {
      const [dialogOpen, setDialogOpen] = useState(false);
      const { data } = useQuery({
        queryKey: ['org', 'listStations', 10],
        queryFn: ({ signal }) =>
          new Promise<string>((resolve, reject) => {
            signal.addEventListener('abort', () => {
              abortedSignals.push(true);
              reject(new DOMException('Aborted', 'AbortError'));
            });
            // Keep slow query pending until aborted
            void resolve;
          }),
      });
      return (
        <div>
          <button type="button" onClick={() => setDialogOpen(true)}>
            Open dialog
          </button>
          {dialogOpen && <div role="dialog">Temp dialog</div>}
          <span data-testid="org-data">{data ?? 'none'}</span>
        </div>
      );
    }

    function Harness() {
      const session = useSession();
      useLayoutEffect(() => {
        sessionRef = session;
      }, [session]);
      if (session.status !== 'authenticated' || session.isRevalidating) {
        return <div data-testid="masked">loading</div>;
      }
      return (
        <div key={session.scopeSeq} data-testid="scope-root">
          <span data-testid="scope-seq">{session.scopeSeq}</span>
          <DialogAndQueryChild />
        </div>
      );
    }

    render(
      <StrictMode>
        <MantineProvider theme={vpmTheme}>
          <QueryClientProvider client={queryClient}>
            <SessionProvider>
              <Harness />
            </SessionProvider>
          </QueryClientProvider>
        </MantineProvider>
      </StrictMode>,
    );

    await waitFor(() => expect(screen.getByTestId('scope-seq').textContent).toBe('0'));

    const callOrder: string[] = [];
    const origCancel = queryClient.cancelQueries.bind(queryClient);
    const origClear = queryClient.clear.bind(queryClient);
    let activeCancelGate: PromiseWithResolvers<void> | null = null;
    const cancelSpy = vi.spyOn(queryClient, 'cancelQueries').mockImplementation(async (...args) => {
      callOrder.push('cancel-start');
      await origCancel(...args);
      if (activeCancelGate) {
        await activeCancelGate.promise;
      }
      callOrder.push('cancel-end');
    });
    const clearSpy = vi.spyOn(queryClient, 'clear').mockImplementation(() => {
      callOrder.push('clear');
      origClear();
    });

    const scopeChanges: Array<{ label: string; via: 'refresh' | 'replace'; next: MeDto }> = [
      {
        label: 'permissions change via refreshSession',
        via: 'refresh',
        next: makeBaseMe({ permissions: ['customer.view', 'user.manage'] }),
      },
      {
        label: 'stations.all change via refreshSession',
        via: 'refresh',
        next: makeBaseMe({
          permissions: ['customer.view', 'user.manage'],
          stations: { all: true, ids: [1, 2] },
        }),
      },
      {
        label: 'stations.ids change via replaceSession',
        via: 'replace',
        next: makeBaseMe({
          permissions: ['customer.view', 'user.manage'],
          stations: { all: true, ids: [1, 3] },
        }),
      },
      {
        label: 'must_change_password change via refreshSession',
        via: 'refresh',
        next: makeBaseMe({
          permissions: ['customer.view', 'user.manage'],
          stations: { all: true, ids: [1, 3] },
          must_change_password: true,
        }),
      },
      {
        label: 'csrf_token change (same id) via replaceSession',
        via: 'replace',
        next: makeBaseMe({
          permissions: ['customer.view', 'user.manage'],
          stations: { all: true, ids: [1, 3] },
          must_change_password: true,
          csrf_token: 'csrf-scope-2',
        }),
      },
    ];

    let expectedSeq = 0;
    for (const [idx, step] of scopeChanges.entries()) {
      // Seed org cache and open a dialog inside the protected tree
      queryClient.setQueryData(['org', 'listUsers', 10], [{ id: 99 }]);
      act(() => {
        screen.getByRole('button', { name: 'Open dialog' }).click();
      });
      expect(screen.getByRole('dialog')).toBeTruthy();

      callOrder.length = 0;
      currentMe = step.next;

      // On first step, hold cancelQueries with a deferred promise to prove clear() WAITS for cancelQueries() to finish (A-9)
      if (idx === 0) {
        activeCancelGate = Promise.withResolvers<void>();
        let refreshPromise: Promise<MeDto | null> = Promise.resolve(null);
        act(() => {
          refreshPromise = sessionRef!.refreshSession();
        });
        await waitFor(() => {
          expect(callOrder).toEqual(['cancel-start']);
        });
        // While cancelQueries is pending: screen masked, clear NOT called yet, cache NOT cleared yet
        expect(screen.getByTestId('masked')).toBeTruthy();
        expect(callOrder.includes('clear')).toBe(false);
        expect(queryClient.getQueryData(['org', 'listUsers', 10])).toEqual([{ id: 99 }]);

        activeCancelGate.resolve();
        activeCancelGate = null;
        await act(async () => {
          const applied = await refreshPromise;
          expect(applied?.id).toBe(10);
        });
      } else if (step.via === 'refresh') {
        await act(async () => {
          const applied = await sessionRef!.refreshSession();
          expect(applied?.id).toBe(10);
        });
      } else {
        act(() => {
          sessionRef!.replaceSession(step.next);
        });
      }

      expectedSeq += 1;
      await waitFor(() => {
        expect(screen.getByTestId('scope-seq').textContent).toBe(String(expectedSeq));
      });
      expect(callOrder.slice(0, 3), step.label).toEqual(['cancel-start', 'cancel-end', 'clear']);
      expect(queryClient.getQueryData(['org', 'listUsers', 10]), step.label).toBeUndefined();
      expect(screen.queryByRole('dialog'), step.label).toBeNull();
    }

    expect(abortedSignals.length).toBeGreaterThan(0);

    // Reordering 2 permissions AND 2 stations, plus changing locale/full_name MUST preserve scopeSeq, cache, and dialog (A-9)
    queryClient.setQueryData(['org', 'listUsers', 10], [{ id: 123 }]);
    act(() => {
      screen.getByRole('button', { name: 'Open dialog' }).click();
    });
    expect(screen.getByRole('dialog')).toBeTruthy();

    currentMe = makeBaseMe({
      permissions: ['user.manage', 'customer.view'],
      stations: { all: true, ids: [3, 1] },
      must_change_password: true,
      csrf_token: 'csrf-scope-2',
      locale: 'en',
      full_name: 'Renamed Scope Tester',
    });
    await act(async () => {
      const applied = await sessionRef!.refreshSession();
      expect(applied?.locale).toBe('en');
    });

    expect(screen.getByTestId('scope-seq').textContent).toBe(String(expectedSeq));
    expect(queryClient.getQueryData(['org', 'listUsers', 10])).toEqual([{ id: 123 }]);
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(i18n.language).toBe('en');

    cancelSpy.mockRestore();
    clearSpy.mockRestore();
  });

  it('refreshSession starts a fresh GET /me after write instead of reusing an older in-flight probe, and rejects on server/network error', async () => {
    const initialMe = makeBaseMe({ permissions: ['customer.view'] });
    const oldProbeGate = Promise.withResolvers<void>();
    const oldProbeStarted = Promise.withResolvers<void>();
    let meCalls = 0;

    server.use(
      mswHttp.get('*/api/v1/me', async () => {
        meCalls += 1;
        if (meCalls === 1) {
          return HttpResponse.json(initialMe);
        }
        if (meCalls === 2) {
          // Slow background visibilitychange probe returning stale permissions
          oldProbeStarted.resolve();
          await oldProbeGate.promise;
          return HttpResponse.json(initialMe);
        }
        if (meCalls === 3) {
          // Fresh GET /me started by refreshSession after a write
          return HttpResponse.json(makeBaseMe({ permissions: ['customer.view', 'user.manage'] }));
        }
        return HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'Boom' }, { status: 500 });
      }),
      mswHttp.get('*/api/v1/__sentinel', () => HttpResponse.json({ ok: true })),
    );

    const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(5_000_000);
    let sessionRef: ReturnType<typeof useSession> | null = null;
    function Probe() {
      const session = useSession();
      useLayoutEffect(() => {
        sessionRef = session;
      }, [session]);
      return <div data-testid="perms">{session.me?.permissions.join(',') ?? 'none'}</div>;
    }

    render(
      <MantineProvider theme={vpmTheme}>
        <QueryClientProvider client={queryClient}>
          <SessionProvider>
            <Probe />
          </SessionProvider>
        </QueryClientProvider>
      </MantineProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('perms').textContent).toBe('customer.view'));

    // Trigger a slow background probe via visibilitychange
    const requestSpy = vi.spyOn(http, 'request');
    dateNowSpy.mockReturnValue(5_065_000);
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await oldProbeStarted.promise;
    const oldProbeIndex = requestSpy.mock.calls.findIndex(
      ([method, path]) => method === 'GET' && path === '/me',
    );
    const oldProbePromise = requestSpy.mock.results[oldProbeIndex]?.value as Promise<unknown>;

    // Call refreshSession() while old probe is still in flight -> must NOT reuse old probe
    let refreshed: MeDto | null = null;
    await act(async () => {
      refreshed = await sessionRef!.refreshSession();
    });
    expect(refreshed !== null).toBe(true);
    expect(refreshed!.permissions).toEqual(['customer.view', 'user.manage']);
    await waitFor(() =>
      expect(screen.getByTestId('perms').textContent).toBe('customer.view,user.manage'),
    );

    // Release old stale probe -> must NOT overwrite fresh permissions!
    await act(async () => {
      oldProbeGate.resolve();
      await oldProbePromise.catch(() => undefined);
      await http.request('GET', '/__sentinel');
    });
    expect(screen.getByTestId('perms').textContent).toBe('customer.view,user.manage');

    // Server 500 on refreshSession rejects for the calling screen without wiping authenticated state
    await expect(
      act(async () => {
        await sessionRef!.refreshSession();
      }),
    ).rejects.toMatchObject({ status: 500, code: 'INTERNAL_ERROR' });
    expect(screen.getByTestId('perms').textContent).toBe('customer.view,user.manage');

    dateNowSpy.mockRestore();
  });

  it('coalesces concurrent 403 FORBIDDEN refreshes, ignores 403 CSRF_INVALID and stale 403, and does not loop GET /me when still forbidden', async () => {
    let meCalls = 0;
    const meGate = Promise.withResolvers<void>();
    const meStarted = Promise.withResolvers<void>();

    server.use(
      mswHttp.get('*/api/v1/me', async () => {
        meCalls += 1;
        if (meCalls === 1) {
          return HttpResponse.json(makeBaseMe({ permissions: ['customer.view'] }));
        }
        meStarted.resolve();
        await meGate.promise;
        return HttpResponse.json(makeBaseMe({ permissions: ['customer.view'] }));
      }),
      mswHttp.get('*/api/v1/forbidden-a', () =>
        HttpResponse.json({ code: 'FORBIDDEN', message: 'No' }, { status: 403 }),
      ),
      mswHttp.get('*/api/v1/forbidden-b', () =>
        HttpResponse.json({ code: 'FORBIDDEN', message: 'No' }, { status: 403 }),
      ),
      mswHttp.post('*/api/v1/csrf-fail', () =>
        HttpResponse.json({ code: 'CSRF_INVALID', message: 'Bad csrf' }, { status: 403 }),
      ),
      mswHttp.get('*/api/v1/__sentinel', () => HttpResponse.json({ ok: true })),
    );

    function Probe() {
      const session = useSession();
      return <div data-testid="user">{session.me?.username ?? 'none'}</div>;
    }

    render(
      <MantineProvider theme={vpmTheme}>
        <QueryClientProvider client={queryClient}>
          <SessionProvider>
            <Probe />
          </SessionProvider>
        </QueryClientProvider>
      </MantineProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('scope.tester'));
    expect(meCalls).toBe(1);

    // 403 CSRF_INVALID must NOT trigger GET /me
    await expect(http.request('POST', '/csrf-fail', { body: {} })).rejects.toMatchObject({
      status: 403,
      code: 'CSRF_INVALID',
    });
    await act(async () => {
      await http.request('GET', '/__sentinel');
    });
    expect(meCalls).toBe(1);

    // Two concurrent 403 FORBIDDEN requests trigger only ONE coalesced GET /me
    const requestSpy = vi.spyOn(http, 'request');
    const [resA, resB] = await Promise.allSettled([
      http.request('GET', '/forbidden-a'),
      http.request('GET', '/forbidden-b'),
    ]);
    expect(resA.status).toBe('rejected');
    expect(resB.status).toBe('rejected');
    await meStarted.promise;
    const meIndex = requestSpy.mock.calls.findIndex(
      ([method, path]) => method === 'GET' && path === '/me',
    );
    const mePromise = requestSpy.mock.results[meIndex]?.value as Promise<unknown>;
    await act(async () => {
      meGate.resolve();
      await mePromise;
      await http.request('GET', '/__sentinel');
    });
    expect(meCalls).toBe(2);
  });

  it('enforces must_change_password before layout and business routes, and renders AppLayout (never KtvLayout) in real mode', async () => {
    let businessMounted = false;
    function FakeUsersPage() {
      useEffect(() => {
        businessMounted = true;
      }, []);
      return <div data-testid="fake-users">Users</div>;
    }
    function FakeCustomerDetail() {
      useEffect(() => {
        businessMounted = true;
      }, []);
      return <div data-testid="fake-customer-detail">Customer Detail</div>;
    }

    const sampleRoutes: readonly ManagementRoute[] = [
      {
        path: '/nguoi-dung',
        component: FakeUsersPage,
        titleKey: 'nav:users',
        access: { anyOfPermissions: ['user.manage', 'role.manage'] },
        nav: { order: 40, labelKey: 'nav:users', icon: IconUsers },
      },
      {
        path: '/khach-hang/:id',
        component: FakeCustomerDetail,
        titleKey: 'nav:customerDetail',
        access: { permission: 'customer.view' },
      },
    ];

    // 1. must_change_password=true blocks /nguoi-dung before mounting component or NavMenu
    server.use(
      mswHttp.get('*/api/v1/me', () =>
        HttpResponse.json(
          makeBaseMe({
            roles: ['ADMIN'],
            permissions: ['user.manage', 'customer.view'],
            must_change_password: true,
          }),
        ),
      ),
    );

    const forcedView = renderWithRealRouter('/nguoi-dung', { managementRoutes: sampleRoutes });
    await waitFor(() => {
      expect(forcedView.router.state.location.pathname).toBe('/tai-khoan');
    });
    expect(businessMounted).toBe(false);
    expect(screen.queryByRole('link', { name: 'Người dùng' })).toBeNull();
    forcedView.unsubscribe();
    forcedView.unmount();

    // 2. Real mode ENG uses AppLayout on /tai-khoan (never KtvLayout), invalid :id -> NotFoundPage without mounting component, unauthorized route -> NoAccessPage
    server.use(
      mswHttp.get('*/api/v1/me', () =>
        HttpResponse.json(
          makeBaseMe({
            roles: ['ENG'],
            permissions: ['customer.view'],
            must_change_password: false,
          }),
        ),
      ),
    );

    const engView = renderWithRealRouter('/tai-khoan', { managementRoutes: sampleRoutes });
    await waitFor(() => {
      expect(screen.getByTestId('header-user-name').textContent).toContain('Scope Tester');
    });
    expect(screen.queryByTestId('ktv-bottom-nav')).toBeNull();
    engView.unsubscribe();
    engView.unmount();

    const badIdView = renderWithRealRouter('/khach-hang/2147483648', {
      managementRoutes: sampleRoutes,
    });
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Không tìm thấy trang' })).toBeTruthy();
    });
    expect(businessMounted).toBe(false);
    badIdView.unsubscribe();
    badIdView.unmount();

    const noAccessView = renderWithRealRouter('/nguoi-dung', {
      managementRoutes: sampleRoutes,
    });
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Không có quyền' })).toBeTruthy();
    });
    expect(businessMounted).toBe(false);
    noAccessView.unsubscribe();
    noAccessView.unmount();

    // 3. Custom role with role.manage enters /nguoi-dung via anyOfPermissions
    server.use(
      mswHttp.get('*/api/v1/me', () =>
        HttpResponse.json(
          makeBaseMe({
            roles: ['CUSTOM_ROLE_ADMIN'],
            permissions: ['role.manage'],
            must_change_password: false,
          }),
        ),
      ),
    );
    const customView = renderWithRealRouter('/nguoi-dung', { managementRoutes: sampleRoutes });
    await waitFor(() => {
      expect(screen.getByTestId('fake-users')).toBeTruthy();
    });
    expect(businessMounted).toBe(true);
    customView.unsubscribe();
  });

  it('keeps logout without ?next= when POST /auth/logout returns 401 with delayed JSON body (A-2)', async () => {
    const bodyGate = Promise.withResolvers<void>();
    const headersSent = Promise.withResolvers<void>();

    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeBaseMe())),
      mswHttp.post('*/api/v1/auth/logout', () => {
        const encoder = new TextEncoder();
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(' '));
            headersSent.resolve();
            void bodyGate.promise.then(() => {
              controller.enqueue(
                encoder.encode(JSON.stringify({ code: 'UNAUTHENTICATED', message: 'Expired' })),
              );
              controller.close();
            });
          },
        });
        return new HttpResponse(stream, {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
      mswHttp.get('*/api/v1/__sentinel', () => HttpResponse.json({ ok: true })),
    );

    const { router, navEntries, unsubscribe } = renderWithRealRouter('/tai-khoan');
    await waitFor(() => {
      expect(screen.getByTestId('header-user-name').textContent).toContain('Scope Tester');
    });

    navEntries.length = 0;
    act(() => {
      screen.getAllByRole('button', { name: 'Đăng xuất' })[0]!.click();
    });
    await headersSent.promise;
    // Wait until a sentinel request through the same http completes while body is still pending — MUST NOT prematurely redirect with ?next=
    await act(async () => {
      await http.request('GET', '/__sentinel');
    });
    expect(navEntries.length).toBe(0);

    bodyGate.resolve();
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/dang-nhap');
    });
    expect(router.state.location.search).toBe('');
    expect(navEntries.map((e) => e.url)).toEqual(['/dang-nhap']);
    unsubscribe();
  });

  it('masks immediately on 403 PASSWORD_CHANGE_REQUIRED, starts a fresh GET /me superseding older probe, and stays locked when GET /me fails (A-3)', async () => {
    const oldProbeGate = Promise.withResolvers<void>();
    const oldProbeStarted = Promise.withResolvers<void>();
    let meCalls = 0;
    let failFreshMe = true;

    server.use(
      mswHttp.get('*/api/v1/me', async () => {
        meCalls += 1;
        if (meCalls === 1) {
          return HttpResponse.json(makeBaseMe({ must_change_password: false }));
        }
        if (meCalls === 2) {
          // Slow background visibilitychange probe returning stale must_change_password=false
          oldProbeStarted.resolve();
          await oldProbeGate.promise;
          return HttpResponse.json(makeBaseMe({ must_change_password: false }));
        }
        if (failFreshMe) {
          failFreshMe = false;
          return HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'Boom' }, { status: 500 });
        }
        return HttpResponse.json(makeBaseMe({ must_change_password: true }));
      }),
      mswHttp.post('*/api/v1/write-pcr', () =>
        HttpResponse.json(
          { code: 'PASSWORD_CHANGE_REQUIRED', message: 'Change password' },
          { status: 403 },
        ),
      ),
      mswHttp.get('*/api/v1/__sentinel', () => HttpResponse.json({ ok: true })),
    );

    const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(6_000_000);
    const { router, unsubscribe } = renderWithRealRouter('/tai-khoan');
    await waitFor(() => {
      expect(screen.getByTestId('header-user-name').textContent).toContain('Scope Tester');
    });

    // Start slow background probe first
    const requestSpy = vi.spyOn(http, 'request');
    dateNowSpy.mockReturnValue(6_065_000);
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await oldProbeStarted.promise;
    const oldProbeIndex = requestSpy.mock.calls.findIndex(
      ([method, path]) => method === 'GET' && path === '/me',
    );
    const oldProbePromise = requestSpy.mock.results[oldProbeIndex]?.value as Promise<unknown>;

    // Trigger 403 PASSWORD_CHANGE_REQUIRED while old probe is in flight
    await expect(http.request('POST', '/write-pcr', { body: {} })).rejects.toMatchObject({
      status: 403,
      code: 'PASSWORD_CHANGE_REQUIRED',
    });

    // Fresh GET /me failed with 500 -> screen MUST stay locked on retry screen, NOT reopen menu
    const retryBtn = await screen.findByRole('button', { name: 'Thử lại' });
    expect(screen.queryByTestId('header-user-name')).toBeNull();
    expect(meCalls).toBe(3);

    // Release stale old probe (returns must_change_password=false) -> MUST NOT unlock screen!
    await act(async () => {
      oldProbeGate.resolve();
      await oldProbePromise.catch(() => undefined);
      await http.request('GET', '/__sentinel');
    });
    expect(screen.queryByTestId('header-user-name')).toBeNull();
    expect(screen.getByRole('button', { name: 'Thử lại' })).toBeTruthy();

    // Retry succeeds with must_change_password=true -> enters ForcedPasswordShell
    act(() => {
      retryBtn.click();
    });
    await screen.findByRole('heading', { name: 'Đổi mật khẩu bắt buộc' });
    expect(router.state.location.pathname).toBe('/tai-khoan');
    expect(screen.queryByRole('link', { name: 'Tài khoản' })).toBeNull();

    dateNowSpy.mockRestore();
    unsubscribe();
  });

  it('preserves scopeSeq, cache, and open dialogs on another tab when receiving a profile refresh broadcast (A-4)', async () => {
    let meDto = makeBaseMe({ full_name: 'Original Name', locale: 'vi' });
    server.use(mswHttp.get('*/api/v1/me', () => HttpResponse.json(meDto)));

    function DialogChild() {
      const [open, setOpen] = useState(false);
      return (
        <div>
          <button type="button" onClick={() => setOpen(true)}>
            Open dialog
          </button>
          {open && <div role="dialog">Stay open</div>}
        </div>
      );
    }

    function Harness() {
      const session = useSession();
      if (session.status !== 'authenticated' || session.isRevalidating) {
        return <div data-testid="masked">loading</div>;
      }
      return (
        <div key={session.scopeSeq}>
          <span data-testid="scope-seq">{session.scopeSeq}</span>
          <span data-testid="full-name">{session.me?.full_name}</span>
          <DialogChild />
        </div>
      );
    }

    render(
      <MantineProvider theme={vpmTheme}>
        <QueryClientProvider client={queryClient}>
          <SessionProvider>
            <Harness />
          </SessionProvider>
        </QueryClientProvider>
      </MantineProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('full-name').textContent).toBe('Original Name'));
    queryClient.setQueryData(['org', 'listStations', 10], [{ id: 1 }]);
    act(() => {
      screen.getByRole('button', { name: 'Open dialog' }).click();
    });
    expect(screen.getByRole('dialog')).toBeTruthy();

    // Another tab updates profile (name + locale only) and broadcasts { type: 'refresh' }
    meDto = makeBaseMe({ full_name: 'Updated Name', locale: 'en' });
    const otherTab = new BroadcastChannel('vpm-session');
    try {
      act(() => {
        otherTab.postMessage({ type: 'refresh' });
      });
      await waitFor(() => expect(screen.getByTestId('full-name').textContent).toBe('Updated Name'));
      expect(screen.getByTestId('scope-seq').textContent).toBe('0');
      expect(queryClient.getQueryData(['org', 'listStations', 10])).toEqual([{ id: 1 }]);
      expect(screen.getByRole('dialog')).toBeTruthy();
      expect(i18n.language).toBe('en');
    } finally {
      otherTab.close();
    }
  });

  it('omits ?next= in real mode when unauthenticated user opens unknown/demo/bad-id routes, and keeps valid registered pathname (A-7)', async () => {
    const sampleRoutes: readonly ManagementRoute[] = [
      {
        path: '/nguoi-dung',
        component: () => <div>Users</div>,
        titleKey: 'nav:users',
        access: { anyOfPermissions: ['user.manage', 'role.manage'] },
      },
      {
        path: '/khach-hang/:id',
        component: () => <div>Customer</div>,
        titleKey: 'nav:customerDetail',
        access: { permission: 'customer.view' },
      },
    ];

    server.use(
      mswHttp.get('*/api/v1/me', () =>
        HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Anon' }, { status: 401 }),
      ),
    );

    for (const invalidPath of ['/ticket/1', '/khach-hang/0', '/khong-ton-tai']) {
      const view = renderWithRealRouter(invalidPath, { managementRoutes: sampleRoutes });
      await waitFor(() => {
        expect(view.router.state.location.pathname).toBe('/dang-nhap');
      });
      expect(view.router.state.location.search, invalidPath).toBe('');
      view.unsubscribe();
      view.unmount();
    }

    const validView = renderWithRealRouter('/nguoi-dung?secret=123', {
      managementRoutes: sampleRoutes,
    });
    await waitFor(() => {
      expect(validView.router.state.location.pathname).toBe('/dang-nhap');
    });
    expect(validView.router.state.location.search).toBe('?next=%2Fnguoi-dung');
    validView.unsubscribe();
  });

  it('returns null on 401 and shares the latest refreshSession result, and never replays a 403 write (A-9)', async () => {
    let meCalls = 0;
    let writeCalls = 0;
    const staleGate = Promise.withResolvers<void>();
    const staleStarted = Promise.withResolvers<void>();

    server.use(
      mswHttp.get('*/api/v1/me', async () => {
        meCalls += 1;
        if (meCalls === 1) {
          return HttpResponse.json(makeBaseMe());
        }
        if (meCalls === 2) {
          // For 403 write check: same permissions
          return HttpResponse.json(makeBaseMe());
        }
        if (meCalls === 3) {
          // Will be superseded by a subsequent refreshSession call
          staleStarted.resolve();
          await staleGate.promise;
          return HttpResponse.json(makeBaseMe({ full_name: 'Stale' }));
        }
        if (meCalls === 4) {
          return HttpResponse.json(makeBaseMe({ full_name: 'Fresh' }));
        }
        // 5th call returns 401
        return HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Expired' }, { status: 401 });
      }),
      mswHttp.post('*/api/v1/forbidden-write', () => {
        writeCalls += 1;
        return HttpResponse.json({ code: 'FORBIDDEN', message: 'Denied' }, { status: 403 });
      }),
      mswHttp.get('*/api/v1/__sentinel', () => HttpResponse.json({ ok: true })),
    );

    let sessionRef: ReturnType<typeof useSession> | null = null;
    function Probe() {
      const session = useSession();
      useLayoutEffect(() => {
        sessionRef = session;
      }, [session]);
      return <div data-testid="status">{session.status}</div>;
    }

    render(
      <MantineProvider theme={vpmTheme}>
        <QueryClientProvider client={queryClient}>
          <SessionProvider>
            <Probe />
          </SessionProvider>
        </QueryClientProvider>
      </MantineProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('authenticated'));

    // 1. 403 write triggers exactly 1 POST (never replayed) and 1 GET /me
    const requestSpy = vi.spyOn(http, 'request');
    await expect(
      http.request('POST', '/forbidden-write', { body: { x: 1 } }),
    ).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });
    await waitFor(() => expect(meCalls).toBe(2));
    const secondMeIndex = requestSpy.mock.calls.findIndex(
      ([method, path]) => method === 'GET' && path === '/me',
    );
    const secondMePromise = requestSpy.mock.results[secondMeIndex]?.value as Promise<unknown>;
    await act(async () => {
      await secondMePromise;
      await http.request('GET', '/__sentinel');
    });
    expect(writeCalls).toBe(1);
    expect(meCalls).toBe(2);

    // 2. Both callers receive the final DTO, even when the older transport ignores abort
    let stalePromise: Promise<MeDto | null> = Promise.resolve(null);
    act(() => {
      stalePromise = sessionRef!.refreshSession();
    });
    await staleStarted.promise;

    const freshBox: { value: MeDto | null } = { value: null };
    await act(async () => {
      const fresh = sessionRef!.refreshSession();
      staleGate.resolve();
      freshBox.value = await fresh;
    });
    expectSafe(freshBox.value?.full_name === 'Fresh', 'Lệnh mới phải nhận hồ sơ từ GET cuối');

    const staleResult = await stalePromise;
    expectSafe(staleResult?.full_name === 'Fresh', 'Lệnh cũ phải nhận hồ sơ từ GET cuối');

    // 3. refreshSession on 401 returns null and transitions to anonymous
    let expiredResult: MeDto | null = makeBaseMe();
    await act(async () => {
      expiredResult = await sessionRef!.refreshSession();
    });
    expect(expiredResult === null).toBe(true);
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('anonymous'));
  });

  it('keeps screen locked on retry when 403 PASSWORD_CHANGE_REQUIRED is superseded by a refresh broadcast whose GET /me fails with 500 (L2-3)', async () => {
    let meCalls = 0;
    const pcrGetGate = Promise.withResolvers<void>();
    const pcrGetStarted = Promise.withResolvers<void>();
    const refreshGetDone = Promise.withResolvers<void>();

    server.use(
      mswHttp.get('*/api/v1/me', async () => {
        meCalls += 1;
        if (meCalls === 1) {
          return HttpResponse.json(makeBaseMe({ must_change_password: false }));
        }
        if (meCalls === 2) {
          // PCR revalidation GET (masked)
          pcrGetStarted.resolve();
          await pcrGetGate.promise;
          return HttpResponse.json(makeBaseMe({ must_change_password: true }));
        }
        if (meCalls === 3) {
          // Superseding GET triggered by another tab's refresh broadcast -> fails with 500
          refreshGetDone.resolve();
          return HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'Boom' }, { status: 500 });
        }
        // Retry GET succeeds with must_change_password=false -> unlocks
        return HttpResponse.json(makeBaseMe({ must_change_password: false }));
      }),
      mswHttp.get('*/api/v1/customers', () =>
        HttpResponse.json(
          { code: 'PASSWORD_CHANGE_REQUIRED', message: 'Must change password' },
          { status: 403 },
        ),
      ),
    );

    const { unsubscribe } = renderWithRealRouter('/tai-khoan');
    await screen.findByTestId('header-user-name');

    // 1. Business call receives 403 PASSWORD_CHANGE_REQUIRED -> masks screen immediately
    await expect(http.request('GET', '/customers')).rejects.toMatchObject({
      status: 403,
      code: 'PASSWORD_CHANGE_REQUIRED',
    });
    await pcrGetStarted.promise;
    await waitFor(() => {
      expect(screen.queryByTestId('header-user-name')).toBeNull();
    });

    // 2. Another tab broadcasts { type: 'refresh' } while PCR GET is in-flight, and the replacement GET returns 500
    const otherTab = new BroadcastChannel('vpm-session');
    try {
      act(() => {
        otherTab.postMessage({ type: 'refresh' });
      });
      await refreshGetDone.promise;
      pcrGetGate.resolve();

      // Screen MUST remain locked on Retry and NEVER reopen old business content
      const retryBtn = await screen.findByRole('button', { name: 'Thử lại' });
      expect(screen.queryByTestId('header-user-name')).toBeNull();

      // 3. Clicking Retry runs a fresh GET /me; once verified must_change_password=false, screen unlocks
      act(() => {
        retryBtn.click();
      });
      await screen.findByTestId('header-user-name');
    } finally {
      otherTab.close();
      unsubscribe();
    }
  });

  it('transitions to expired session instead of reopening when a business 401 arrives during a logout that fails with 500 (L2-4)', async () => {
    const logoutGate = Promise.withResolvers<void>();
    const logoutStarted = Promise.withResolvers<void>();

    server.use(
      mswHttp.get('*/api/v1/me', () =>
        HttpResponse.json(makeBaseMe({ must_change_password: false })),
      ),
      mswHttp.post('*/api/v1/auth/logout', async () => {
        logoutStarted.resolve();
        await logoutGate.promise;
        return HttpResponse.json(
          { code: 'INTERNAL_ERROR', message: 'Server down' },
          { status: 500 },
        );
      }),
      mswHttp.get('*/api/v1/customers', () =>
        HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Expired' }, { status: 401 }),
      ),
    );

    const { router, unsubscribe } = renderWithRealRouter('/tai-khoan');
    await screen.findByTestId('header-user-name');

    // 1. Start sign-out (pauses on POST /auth/logout)
    act(() => {
      screen.getAllByRole('button', { name: 'Đăng xuất' })[0]!.click();
    });
    await logoutStarted.promise;

    // 2. Concurrent business request receives 401 while logout is pending
    await expect(http.request('GET', '/customers')).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHENTICATED',
    });

    // 3. Logout fails with 500 -> MUST NOT reopen the expired session; must transition to /dang-nhap
    logoutGate.resolve();
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/dang-nhap');
    });
    expect(screen.queryByTestId('header-user-name')).toBeNull();
    unsubscribe();
  });
});

describe('T11-14: role change triggers scope clear without affecting reorder', () => {
  it('clears cache and increments scopeSeq when adding/removing built-in or custom roles, and preserves both on reorder only', async () => {
    let currentMe = makeBaseMe({ roles: ['COORD'] });
    server.use(mswHttp.get('*/api/v1/me', () => HttpResponse.json(currentMe)));

    const { result } = renderHook(useSession, {
      wrapper: ({ children }) => (
        <MantineProvider theme={vpmTheme}>
          <QueryClientProvider client={queryClient}>
            <SessionProvider>{children}</SessionProvider>
          </QueryClientProvider>
        </MantineProvider>
      ),
    });

    await waitFor(() => expect(result.current.status).toBe('authenticated'));
    expect(result.current.scopeSeq).toBe(0);

    const steps: Array<{
      label: string;
      roles: string[];
      expectCleared: boolean;
      expectedSeq: number;
    }> = [
      {
        label: 'add built-in role',
        roles: ['COORD', 'ENG'],
        expectCleared: true,
        expectedSeq: 1,
      },
      {
        label: 'remove built-in role',
        roles: ['COORD'],
        expectCleared: true,
        expectedSeq: 2,
      },
      {
        label: 'replace built-in role with another built-in role (same length)',
        roles: ['ENG'],
        expectCleared: true,
        expectedSeq: 3,
      },
      {
        label: 'replace built-in role with custom role (same length)',
        roles: ['CUSTOM_OPS'],
        expectCleared: true,
        expectedSeq: 4,
      },
      {
        label: 'replace custom role with another custom role (same length)',
        roles: ['CUSTOM_AUDIT'],
        expectCleared: true,
        expectedSeq: 5,
      },
      {
        label: 'replace custom role with built-in role (same length)',
        roles: ['COORD'],
        expectCleared: true,
        expectedSeq: 6,
      },
      {
        label: 'add custom role',
        roles: ['COORD', 'CUSTOM_OPS'],
        expectCleared: true,
        expectedSeq: 7,
      },
      {
        label: 'reorder roles only',
        roles: ['CUSTOM_OPS', 'COORD'],
        expectCleared: false,
        expectedSeq: 7,
      },
      {
        label: 'remove custom role',
        roles: ['COORD'],
        expectCleared: true,
        expectedSeq: 8,
      },
    ];

    for (const step of steps) {
      queryClient.setQueryData(['role-scope-cache'], { marker: step.label });
      currentMe = makeBaseMe({ roles: step.roles });
      await act(async () => {
        await result.current.refreshSession();
      });

      const cached = queryClient.getQueryData<{ marker: string }>(['role-scope-cache']);
      expect(result.current.scopeSeq, step.label).toBe(step.expectedSeq);
      expectSafe(
        JSON.stringify(result.current.me?.roles ?? []) === JSON.stringify(step.roles),
        'Roles must match expected list after refreshSession',
      );
      if (step.expectCleared) {
        expect(cached, step.label).toBeUndefined();
      } else {
        expect(cached, step.label).toEqual({ marker: step.label });
      }
    }
  });
});
