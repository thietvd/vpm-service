import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { http as mswHttp, HttpResponse } from 'msw';
import { useEffect } from 'react';
import { createMemoryRouter, RouterProvider, useLocation } from 'react-router';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { http } from '../api/http';
import { DEMO_PASSWORD } from '../mock/db/accounts';
import { server } from '../mock/node';
import { queryClient } from '../queries/query-client';
import { SessionProvider } from './SessionProvider';
import { useSession } from './useSession';

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});

afterEach(() => {
  server.resetHandlers();
  queryClient.clear();
  http.setCsrfToken(null);
});

afterAll(() => {
  server.close();
});

function LocationProbe({ onLocation }: { onLocation: (loc: string) => void }) {
  const loc = useLocation();
  useEffect(() => {
    onLocation(loc.pathname + loc.search);
  }, [loc.pathname, loc.search, onLocation]);
  return <div data-testid="loc">{loc.pathname + loc.search}</div>;
}

describe('SessionProvider', () => {
  it('handles two concurrent 401 responses by clearing session, token, cache, and navigating once with next', async () => {
    const locations: string[] = [];
    let sessionRef: ReturnType<typeof useSession> | null = null;

    function TestRoute() {
      const session = useSession();
      useEffect(() => {
        sessionRef = session;
      }, [session]);
      return (
        <div>
          <LocationProbe onLocation={(l) => locations.push(l)} />
          <div data-testid="status">{session.status}</div>
          <div data-testid="user">{session.me?.username ?? 'none'}</div>
        </div>
      );
    }

    const router = createMemoryRouter(
      [
        {
          element: (
            <QueryClientProvider client={queryClient}>
              <SessionProvider>
                <TestRoute />
              </SessionProvider>
            </QueryClientProvider>
          ),
          children: [
            { path: '/ticket', element: null },
            { path: '/dang-nhap', element: null },
          ],
        },
      ],
      { initialEntries: ['/ticket?status=SOLVED'] },
    );

    render(<RouterProvider router={router} />);

    await waitFor(() => {
      expect(screen.getByTestId('status').textContent).toBe('anonymous');
    });

    await sessionRef!.signIn({ username: 'dieuphoi.mb', password: DEMO_PASSWORD });
    await waitFor(() => {
      expect(screen.getByTestId('status').textContent).toBe('authenticated');
      expect(screen.getByTestId('user').textContent).toBe('dieuphoi.mb');
    });

    queryClient.setQueryData(['sample-key'], { cached: true });
    expect(queryClient.getQueryData(['sample-key'])).toEqual({ cached: true });

    server.use(
      mswHttp.get('*/api/v1/expired-a', () =>
        HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Expired' }, { status: 401 }),
      ),
      mswHttp.get('*/api/v1/expired-b', () =>
        HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Expired' }, { status: 401 }),
      ),
    );

    locations.length = 0;

    const results = await Promise.allSettled([
      http.request('GET', '/expired-a'),
      http.request('GET', '/expired-b'),
    ]);
    expect(results.every((r) => r.status === 'rejected')).toBe(true);

    await waitFor(() => {
      expect(screen.getByTestId('status').textContent).toBe('anonymous');
      expect(screen.getByTestId('loc').textContent).toBe(
        '/dang-nhap?next=%2Fticket%3Fstatus%3DSOLVED',
      );
    });

    expect(queryClient.getQueryData(['sample-key'])).toBeUndefined();
    const loginNavs = locations.filter((l) => l.startsWith('/dang-nhap'));
    expect(loginNavs).toHaveLength(1);
  });

  it('does not trigger onUnauthorized during initial /me auth probe 401', async () => {
    const unauthSpy = vi.fn();
    const unsubscribe = http.onUnauthorized(unauthSpy);

    function Probe() {
      const { status } = useSession();
      return <div data-testid="status">{status}</div>;
    }

    const router = createMemoryRouter(
      [
        {
          path: '/',
          element: (
            <QueryClientProvider client={queryClient}>
              <SessionProvider>
                <Probe />
              </SessionProvider>
            </QueryClientProvider>
          ),
        },
      ],
      { initialEntries: ['/'] },
    );

    render(<RouterProvider router={router} />);

    await waitFor(() => {
      expect(screen.getByTestId('status').textContent).toBe('anonymous');
    });
    expect(unauthSpy).not.toHaveBeenCalled();
    unsubscribe();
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

  it('remains unauthenticated on reload after signOut', async () => {
    let sessionRef: ReturnType<typeof useSession> | null = null;

    function View() {
      const session = useSession();
      useEffect(() => {
        sessionRef = session;
      }, [session]);
      return <div data-testid="status">{session.status}</div>;
    }

    const createAppRouter = () =>
      createMemoryRouter(
        [
          {
            element: (
              <QueryClientProvider client={queryClient}>
                <SessionProvider>
                  <View />
                </SessionProvider>
              </QueryClientProvider>
            ),
            children: [
              { path: '/', element: null },
              { path: '/dang-nhap', element: null },
            ],
          },
        ],
        { initialEntries: ['/'] },
      );

    const first = render(<RouterProvider router={createAppRouter()} />);
    await waitFor(() => {
      expect(screen.getByTestId('status').textContent).toBe('anonymous');
    });

    await sessionRef!.signIn({ username: 'admin', password: DEMO_PASSWORD });
    await waitFor(() => {
      expect(screen.getByTestId('status').textContent).toBe('authenticated');
    });

    await sessionRef!.signOut();
    await waitFor(() => {
      expect(screen.getByTestId('status').textContent).toBe('anonymous');
    });
    first.unmount();

    // Simulate reload by mounting a fresh SessionProvider
    render(<RouterProvider router={createAppRouter()} />);
    await waitFor(() => {
      expect(screen.getByTestId('status').textContent).toBe('anonymous');
    });
  });
});
