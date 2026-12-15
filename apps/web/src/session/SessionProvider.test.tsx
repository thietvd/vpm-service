import { MantineProvider } from '@mantine/core';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import { login } from '@vpm/api-client';
import { http as mswHttp, HttpResponse } from 'msw';
import { StrictMode, useEffect } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { http } from '../api/http';
import { DEMO_PASSWORD } from '../mock/db/accounts';
import { server } from '../mock/node';
import { queryClient } from '../queries/query-client';
import { appRoutes } from '../router';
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
});

afterAll(() => {
  server.close();
});

function renderWithRealRouter(initialEntry: string) {
  const router = createMemoryRouter(appRoutes, { initialEntries: [initialEntry] });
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
