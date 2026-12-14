import { MantineProvider } from '@mantine/core';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import { http as mswHttp, HttpResponse } from 'msw';
import { useEffect } from 'react';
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
});

afterAll(() => {
  server.close();
});

function renderWithRealRouter(initialEntry: string) {
  const router = createMemoryRouter(appRoutes, { initialEntries: [initialEntry] });
  const navUrls: string[] = [];
  const unsubscribe = router.subscribe((state) => {
    navUrls.push(state.location.pathname + state.location.search + state.location.hash);
  });

  const view = render(
    <MantineProvider theme={vpmTheme}>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </MantineProvider>,
  );

  return { router, navUrls, unsubscribe, ...view };
}

describe('SessionProvider & real ProtectedShell', () => {
  it('navigates exactly once to /dang-nhap?next=<pathname+search> (without hash) on 401 and strips old CSRF token on subsequent writes', async () => {
    // Seed an active authenticated session first
    const loginRes = await fetch('http://localhost/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'dieuphoi.mb', password: DEMO_PASSWORD }),
    });
    expect(loginRes.status).toBe(200);

    const { router, navUrls, unsubscribe } = renderWithRealRouter(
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

    navUrls.length = 0;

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
    const loginRedirects = navUrls.filter((u) => u.startsWith('/dang-nhap'));
    expect(loginRedirects).toHaveLength(1);

    // Subsequent write must NOT carry the old CSRF token
    await http.request('POST', '/after-401', { body: { a: 1 } });
    expect(capturedWriteCsrf).toBeNull();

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
            <MantineProvider theme={vpmTheme}>
              <QueryClientProvider client={queryClient}>
                <SessionProvider>
                  <Probe />
                </SessionProvider>
              </QueryClientProvider>
            </MantineProvider>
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

    // Start request under session #1
    const slowReq = http.request('GET', '/slow-old-session');

    // Re-authenticate as dieuphoi.mb (session #2)
    await act(async () => {
      await sessionRef!.signIn({ username: 'dieuphoi.mb', password: DEMO_PASSWORD });
    });
    await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('dieuphoi.mb'));

    // Now the stale 401 from session #1 arrives
    releaseOld401();
    await expect(slowReq).rejects.toThrow();

    // Session #2 must remain intact
    expect(screen.getByTestId('user').textContent).toBe('dieuphoi.mb');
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
    await act(async () => {
      logoutBtn.click();
    });

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/dang-nhap');
      expect(router.state.location.search).toBe('');
    });

    unsubscribe();
  });

  it('shows translated error and keeps session when logout fails with network/500 error', async () => {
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
    await act(async () => {
      logoutButtons[0]!.click();
    });

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeTruthy();
    });

    expect(router.state.location.pathname).toBe('/tai-khoan');
    expect(screen.getByTestId('header-user-name').textContent).toContain('Điều phối viên Miền Bắc');

    unsubscribe();
  });

  it('clears cache and revalidates session when another tab posts on BroadcastChannel', async () => {
    await fetch('http://localhost/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: DEMO_PASSWORD }),
    });

    const { router, unsubscribe } = renderWithRealRouter('/');
    await waitFor(() => {
      expect(screen.getByTestId('header-user-name').textContent).toContain('Quản trị viên');
    });

    queryClient.setQueryData(['tab-data'], { secret: 123 });

    // Simulate another tab logging out on the server and broadcasting on BroadcastChannel
    const meRes = await fetch('http://localhost/api/v1/me');
    const me = (await meRes.json()) as { csrf_token: string };
    await fetch('http://localhost/api/v1/auth/logout', {
      method: 'POST',
      headers: { 'X-CSRF-Token': me.csrf_token },
    });

    const otherTabChannel = new BroadcastChannel('vpm-session');
    act(() => {
      otherTabChannel.postMessage({ type: 'logout' });
    });

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/dang-nhap');
      expect(router.state.location.search).toBe('');
    });
    expect(queryClient.getQueryData(['tab-data'])).toBeUndefined();

    otherTabChannel.close();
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

  it('revalidates via GET /me on visibilitychange after 60 seconds and redirects if expired', async () => {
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

    // Server session expires while tab was hidden
    server.use(
      mswHttp.get('*/api/v1/me', () =>
        HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Expired' }, { status: 401 }),
      ),
    );

    // Advance clock > 60s and fire visibilitychange -> visible
    dateNowSpy.mockReturnValue(1_061_000);
    Object.defineProperty(document, 'visibilityState', {
      value: 'visible',
      configurable: true,
    });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/dang-nhap');
      expect(router.state.location.search).toBe('?next=%2F');
    });

    dateNowSpy.mockRestore();
    unsubscribe();
  });
});
