import { MantineProvider } from '@mantine/core';
import { QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import { login } from '@vpm/api-client';
import type { MeDto } from '@vpm/shared';
import { http as mswHttp, HttpResponse } from 'msw';
import { StrictMode, useEffect, useState } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { IconUsers } from '@tabler/icons-react';
import { http } from '../api/http';
import i18n from '../i18n';
import { DEMO_PASSWORD } from '../mock/db/accounts';
import { server } from '../mock/node';
import { queryClient } from '../queries/query-client';
import { buildAppRoutes } from '../router';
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
    expect(capturedWriteCsrf).toBeNull();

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
    await screen.findByRole('heading', { level: 1 });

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
        expect(request).toHaveBeenCalledWith('GET', '/me', { authProbe: true });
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
    const { router, unsubscribe } = renderWithRealRouter('/');
    await waitFor(() => {
      expect(screen.getByTestId('header-user-name').textContent).toContain('Quản trị viên');
    });

    // Visibilitychange triggers /me that hangs until AFTER user logs out
    let releaseLateMe!: () => void;
    const lateMeGate = new Promise<void>((resolve) => {
      releaseLateMe = resolve;
    });
    server.use(
      mswHttp.get('*/api/v1/me', async () => {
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

    dateNowSpy.mockReturnValue(2_065_000);
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    // User clicks logout before the visibilitychange /me resolves
    const logoutBtn = screen.getByRole('button', { name: 'Đăng xuất' });
    act(() => {
      logoutBtn.click();
    });

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/dang-nhap');
    });

    // Now the late 200 /me arrives — it MUST NOT log the user back in!
    releaseLateMe();
    await new Promise((r) => setTimeout(r, 30));
    expect(router.state.location.pathname).toBe('/dang-nhap');

    dateNowSpy.mockRestore();
    unsubscribe();
  });

  it('ignores stale boot /me 200 arriving after BroadcastChannel logout from another tab', async () => {
    let releaseBootMe!: () => void;
    const bootMeGate = new Promise<void>((resolve) => {
      releaseBootMe = resolve;
    });
    let callCount = 0;
    server.use(
      mswHttp.get('*/api/v1/me', async () => {
        callCount += 1;
        if (callCount === 1) {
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

    const { router, unsubscribe } = renderWithRealRouter('/');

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
    releaseBootMe();
    await new Promise((r) => setTimeout(r, 30));
    expect(router.state.location.pathname).toBe('/dang-nhap');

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
      useEffect(() => {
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
    expect(ktvUser.csrf_token).not.toBe(oldToken);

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
      useEffect(() => {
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

describe('SessionProvider Task 5: scopeSeq, refreshSession, onForbidden, and locale sync', () => {
  afterEach(async () => {
    await i18n.changeLanguage('vi');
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
      useEffect(() => {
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
    const cancelSpy = vi.spyOn(queryClient, 'cancelQueries').mockImplementation((...args) => {
      callOrder.push('cancel');
      return origCancel(...args);
    });
    const clearSpy = vi.spyOn(queryClient, 'clear').mockImplementation(() => {
      callOrder.push('clear');
      origClear();
    });

    const scopeChanges: Array<{ label: string; via: 'refresh' | 'replace'; next: MeDto }> = [
      {
        label: 'permissions change via refreshSession',
        via: 'refresh',
        next: makeBaseMe({ permissions: ['customer.view'] }),
      },
      {
        label: 'stations.all change via refreshSession',
        via: 'refresh',
        next: makeBaseMe({ permissions: ['customer.view'], stations: { all: true, ids: [1, 2] } }),
      },
      {
        label: 'stations.ids change via replaceSession',
        via: 'replace',
        next: makeBaseMe({ permissions: ['customer.view'], stations: { all: true, ids: [1, 3] } }),
      },
      {
        label: 'must_change_password change via refreshSession',
        via: 'refresh',
        next: makeBaseMe({
          permissions: ['customer.view'],
          stations: { all: true, ids: [1, 3] },
          must_change_password: true,
        }),
      },
      {
        label: 'csrf_token change (same id) via replaceSession',
        via: 'replace',
        next: makeBaseMe({
          permissions: ['customer.view'],
          stations: { all: true, ids: [1, 3] },
          must_change_password: true,
          csrf_token: 'csrf-scope-2',
        }),
      },
    ];

    let expectedSeq = 0;
    for (const step of scopeChanges) {
      // Seed org cache and open a dialog inside the protected tree
      queryClient.setQueryData(['org', 'listUsers', 10], [{ id: 99 }]);
      act(() => {
        screen.getByRole('button', { name: 'Open dialog' }).click();
      });
      expect(screen.getByRole('dialog')).toBeTruthy();

      callOrder.length = 0;
      currentMe = step.next;

      if (step.via === 'refresh') {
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
      expect(callOrder[0], step.label).toBe('cancel');
      expect(callOrder[1], step.label).toBe('clear');
      expect(queryClient.getQueryData(['org', 'listUsers', 10]), step.label).toBeUndefined();
      expect(screen.queryByRole('dialog'), step.label).toBeNull();
    }

    expect(abortedSignals.length).toBeGreaterThan(0);

    // Reordering same permissions/stations or changing only locale/full_name MUST preserve scopeSeq, cache, and dialog
    queryClient.setQueryData(['org', 'listUsers', 10], [{ id: 123 }]);
    act(() => {
      screen.getByRole('button', { name: 'Open dialog' }).click();
    });
    expect(screen.getByRole('dialog')).toBeTruthy();

    currentMe = makeBaseMe({
      permissions: ['customer.view'],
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
    );

    const dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(5_000_000);
    let sessionRef: ReturnType<typeof useSession> | null = null;
    function Probe() {
      const session = useSession();
      useEffect(() => {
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
    dateNowSpy.mockReturnValue(5_065_000);
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await oldProbeStarted.promise;

    // Call refreshSession() while old probe is still in flight -> must NOT reuse old probe
    let refreshed: MeDto | null = null;
    await act(async () => {
      refreshed = await sessionRef!.refreshSession();
    });
    expect(refreshed).not.toBeNull();
    expect(refreshed!.permissions).toEqual(['customer.view', 'user.manage']);
    await waitFor(() =>
      expect(screen.getByTestId('perms').textContent).toBe('customer.view,user.manage'),
    );

    // Release old stale probe -> must NOT overwrite fresh permissions!
    oldProbeGate.resolve();
    await new Promise((r) => setTimeout(r, 20));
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
    await new Promise((r) => setTimeout(r, 20));
    expect(meCalls).toBe(1);

    // Two concurrent 403 FORBIDDEN requests trigger only ONE coalesced GET /me
    const [resA, resB] = await Promise.allSettled([
      http.request('GET', '/forbidden-a'),
      http.request('GET', '/forbidden-b'),
    ]);
    expect(resA.status).toBe('rejected');
    expect(resB.status).toBe('rejected');
    await meStarted.promise;
    meGate.resolve();
    await new Promise((r) => setTimeout(r, 30));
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
});
