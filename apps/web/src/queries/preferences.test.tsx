import { MantineProvider } from '@mantine/core';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import type { MeDto, UserPreferenceDto } from '@vpm/shared';
import { http as mswHttp, HttpResponse } from 'msw';
import { createMemoryRouter, RouterProvider, useLocation, useNavigate } from 'react-router';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { http } from '../api/http';
import i18n from '../i18n';
import { server } from '../mock/node';
import { SessionProvider } from '../session/SessionProvider';
import { useSession } from '../session/useSession';
import { vpmTheme } from '../theme/theme';
import {
  sanitizePreferenceFilters,
  useListPreferences,
  useListView,
  type ListPreferenceOptions,
  type ListPreferenceState,
} from './preferences';
import { queryClient } from './query-client';

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});

afterEach(async () => {
  server.resetHandlers();
  queryClient.clear();
  queryClient.getMutationCache().clear();
  http.setCsrfToken(null);
  sessionStorage.clear();
  localStorage.clear();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await i18n.changeLanguage('vi');
});

afterAll(() => {
  server.close();
});

function makeMe(overrides: Partial<MeDto> = {}): MeDto {
  return {
    id: 10,
    username: 'pref.user',
    full_name: 'Pref User',
    email: null,
    phone: null,
    locale: 'vi',
    must_change_password: false,
    roles: ['ADMIN'],
    permissions: ['audit.view', 'audit.view_auth', 'user.manage', 'role.manage'],
    stations: { all: true, ids: [] },
    team_id: null,
    csrf_token: 'csrf-pref-user',
    ...overrides,
  };
}

function renderWithSession(ui: React.ReactNode) {
  return render(
    <MantineProvider theme={vpmTheme}>
      <QueryClientProvider client={queryClient}>
        <SessionProvider>{ui}</SessionProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
}

describe('Q5 whitelist filter sanitizer', () => {
  it('keeps valid whitelisted enum/boolean values including false and rejects unknown keys, IDs, dates, search, invalid codes, and string booleans', () => {
    const allowed: ListPreferenceOptions['allowedFilters'] = {
      active: 'boolean',
      locked: 'boolean',
      has_sla: 'boolean',
      has_modules: 'boolean',
      entity: ['user', 'customer'],
      role: ['ADMIN', 'COORD'],
      // Even if a caller mistakenly passes non-Q5 keys in allowedFilters, global Q5 whitelist blocks them:
      q: ['mau'],
      entity_id: ['123'],
    };

    const sanitized = sanitizePreferenceFilters(
      {
        active: false,
        locked: 'false',
        has_sla: true,
        has_modules: 0,
        entity: 'user',
        role: 'CUSTOM_TYPED',
        q: 'mau',
        serial_no: 'SN001',
        entity_id: '123',
        user_id: 42,
        station_id: 1,
        from: '2026-12-01',
        to: '2026-12-19',
        unknown_key: 'abc',
      },
      allowed,
    );

    expect(sanitized).toEqual({
      active: false,
      has_sla: true,
      entity: 'user',
    });
  });
});

describe('useListPreferences', () => {
  it('MANDATORY Q5 RED-PROOF: saving { entity: "user", q: "mau" } sends PUT filters_json with strictly { entity: "user" }', async () => {
    const putBodies: Array<Record<string, unknown>> = [];

    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
      mswHttp.get('*/api/v1/me/preferences', ({ request }) => {
        const code = new URL(request.url).searchParams.get('screen_code') ?? 'AD-05';
        return HttpResponse.json({
          screen_code: code,
          columns_json: null,
          filters_json: null,
        } satisfies UserPreferenceDto);
      }),
      mswHttp.put('*/api/v1/me/preferences', async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        putBodies.push(body);
        return HttpResponse.json(body);
      }),
    );

    let capturedState: ListPreferenceState | null = null;
    function Harness() {
      const state = useListPreferences({
        screenCode: 'AD-05',
        allowedColumns: ['at', 'user_id', 'entity'],
        allowedFilters: { entity: ['user', 'customer'] },
      });
      capturedState = state;
      return <div data-testid="ready">{state.isPending ? 'pending' : 'ready'}</div>;
    }

    renderWithSession(<Harness />);
    await waitFor(() => {
      expect(screen.getByTestId('ready').textContent).toBe('ready');
    });

    await act(async () => {
      await capturedState!.save(['at', 'entity'], {
        entity: 'user',
        q: 'mau',
        entity_id: '99',
        user_id: 5,
        from: '2026-12-01',
        to: '2026-12-19',
      });
    });

    expect(putBodies).toHaveLength(1);
    expect(putBodies[0]).toEqual({
      screen_code: 'AD-05',
      columns_json: ['at', 'entity'],
      filters_json: { entity: 'user' },
    });
  });

  it('drops entity="auth" on read and save when audit.view_auth is absent, and allows it when present', async () => {
    const putBodies: Array<Record<string, unknown>> = [];

    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe({ permissions: ['audit.view'] }))),
      mswHttp.get('*/api/v1/me/preferences', () =>
        HttpResponse.json({
          screen_code: 'AD-05',
          columns_json: ['at', 'entity'],
          filters_json: { entity: 'auth' },
        } satisfies UserPreferenceDto),
      ),
      mswHttp.put('*/api/v1/me/preferences', async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        putBodies.push(body);
        return HttpResponse.json(body);
      }),
    );

    let latestState: ListPreferenceState | null = null;
    function Harness({ canViewAuth }: { canViewAuth: boolean }) {
      const state = useListPreferences({
        screenCode: 'AD-05',
        allowedColumns: ['at', 'entity'],
        allowedFilters: { entity: canViewAuth ? ['auth', 'user'] : ['user'] },
      });
      latestState = state;
      return (
        <div data-testid="filters">
          {state.isPending ? 'pending' : JSON.stringify(state.filters)}
        </div>
      );
    }

    const view = renderWithSession(<Harness canViewAuth={false} />);
    await waitFor(() => {
      expect(screen.getByTestId('filters').textContent).toBe('{}');
    });

    await act(async () => {
      await latestState!.save(['at', 'entity'], { entity: 'auth' });
    });
    expect(putBodies[0]?.['filters_json']).toEqual({});

    view.unmount();
    queryClient.clear();
    putBodies.length = 0;

    server.use(
      mswHttp.get('*/api/v1/me', () =>
        HttpResponse.json(makeMe({ permissions: ['audit.view', 'audit.view_auth'] })),
      ),
      mswHttp.get('*/api/v1/me/preferences', () =>
        HttpResponse.json({
          screen_code: 'AD-05',
          columns_json: ['at', 'entity'],
          filters_json: { entity: 'auth' },
        } satisfies UserPreferenceDto),
      ),
    );

    renderWithSession(<Harness canViewAuth={true} />);
    await waitFor(() => {
      expect(screen.getByTestId('filters').textContent).toBe('{"entity":"auth"}');
    });

    await act(async () => {
      await latestState!.save(['at', 'entity'], { entity: 'auth' });
    });
    expect(putBodies[0]?.['filters_json']).toEqual({ entity: 'auth' });
  });

  it('merges two tables on the same screen (users/roles), preserves other table on reset, and drops revoked tab columns without resurrecting them', async () => {
    const putBodies: Array<Record<string, unknown>> = [];
    let stored: UserPreferenceDto = {
      screen_code: 'AD-01',
      columns_json: null,
      filters_json: null,
    };

    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
      mswHttp.get('*/api/v1/me/preferences', () => HttpResponse.json(stored)),
      mswHttp.put('*/api/v1/me/preferences', async ({ request }) => {
        const body = (await request.json()) as UserPreferenceDto;
        putBodies.push(body as unknown as Record<string, unknown>);
        stored = body;
        return HttpResponse.json(stored);
      }),
    );

    const ALL_COLS = ['users.username', 'users.full_name', 'roles.code', 'roles.name'] as const;
    const SCREEN_FILTERS = { locked: 'boolean', role: ['ADMIN', 'COORD'] } as const;

    let usersState: ListPreferenceState | null = null;
    let rolesState: ListPreferenceState | null = null;

    function TwoTables({ allowRolesTab }: { allowRolesTab: boolean }) {
      const allowedColumns = allowRolesTab
        ? ALL_COLS
        : (['users.username', 'users.full_name'] as const);
      usersState = useListPreferences({
        screenCode: 'AD-01',
        tableKey: 'users',
        allowedColumns,
        allowedFilters: SCREEN_FILTERS,
      });
      rolesState = useListPreferences({
        screenCode: 'AD-01',
        tableKey: 'roles',
        allowedColumns,
        allowedFilters: SCREEN_FILTERS,
      });
      return (
        <div>
          <span data-testid="ready">{usersState.isPending ? 'pending' : 'ready'}</span>
          <span data-testid="users-cols">{usersState.columns.join(',')}</span>
          <span data-testid="roles-cols">{rolesState.columns.join(',')}</span>
        </div>
      );
    }

    const view = renderWithSession(<TwoTables allowRolesTab={true} />);
    await waitFor(() => {
      expect(screen.getByTestId('ready').textContent).toBe('ready');
    });

    // Defaults: all permitted columns for each table
    expect(screen.getByTestId('users-cols').textContent).toBe('username,full_name');
    expect(screen.getByTestId('roles-cols').textContent).toBe('code,name');

    // 1. Save users table (columns + filters)
    await act(async () => {
      await usersState!.save(['username'], { locked: false, role: 'ADMIN' });
    });
    expect(putBodies.at(-1)).toEqual({
      screen_code: 'AD-01',
      columns_json: ['users.username'],
      filters_json: { locked: false, role: 'ADMIN' },
    });

    // 2. Save roles table: preserves users.username AND users' filters_json
    await act(async () => {
      await rolesState!.save(['code'], {});
    });
    expect(putBodies.at(-1)).toEqual({
      screen_code: 'AD-01',
      columns_json: ['users.username', 'roles.code'],
      filters_json: { locked: false, role: 'ADMIN' },
    });

    // 3. Reset roles table: removes roles.* so roles resets to all columns, keeps users.username AND users' filters
    await act(async () => {
      await rolesState!.reset();
    });
    expect(putBodies.at(-1)).toEqual({
      screen_code: 'AD-01',
      columns_json: ['users.username'],
      filters_json: { locked: false, role: 'ADMIN' },
    });
    expect(screen.getByTestId('roles-cols').textContent).toBe('code,name');
    expect(screen.getByTestId('users-cols').textContent).toBe('username');

    // 4. Save roles again, then reset users: keeps roles.code, clears filters_json
    await act(async () => {
      await rolesState!.save(['code'], {});
    });
    await act(async () => {
      await usersState!.reset();
    });
    expect(putBodies.at(-1)).toEqual({
      screen_code: 'AD-01',
      columns_json: ['roles.code'],
      filters_json: {},
    });

    // 5. Lose permission for roles tab: saving users drops roles.code and does NOT resurrect it
    view.rerender(
      <MantineProvider theme={vpmTheme}>
        <QueryClientProvider client={queryClient}>
          <SessionProvider>
            <TwoTables allowRolesTab={false} />
          </SessionProvider>
        </QueryClientProvider>
      </MantineProvider>,
    );

    await act(async () => {
      await usersState!.save(['full_name'], { locked: true });
    });
    expect(putBodies.at(-1)).toEqual({
      screen_code: 'AD-01',
      columns_json: ['users.full_name'],
      filters_json: { locked: true },
    });
  });

  it('blocks writes while GET preference is pending or errored, and locks concurrent saves to a single PUT', async () => {
    const getGate = Promise.withResolvers<Response>();
    const putGate = Promise.withResolvers<Response>();
    let putCount = 0;

    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
      mswHttp.get('*/api/v1/me/preferences', () => getGate.promise),
      mswHttp.put('*/api/v1/me/preferences', () => {
        putCount += 1;
        return putGate.promise;
      }),
    );

    let captured: ListPreferenceState | null = null;
    function Harness() {
      const state = useListPreferences({
        screenCode: 'AD-05',
        allowedColumns: ['at', 'entity'],
        allowedFilters: { entity: ['user'] },
      });
      captured = state;
      return (
        <div data-testid="state">
          {state.isPending ? 'pending' : state.error ? 'error' : state.isSaving ? 'saving' : 'idle'}
        </div>
      );
    }

    renderWithSession(<Harness />);
    await waitFor(() => {
      expect(captured).not.toBeNull();
    });

    // While GET is still pending: save & reset must not fire PUT
    await act(async () => {
      await captured!.save(['at'], { entity: 'user' });
      await captured!.reset();
    });
    expect(putCount).toBe(0);

    // Fail GET with 500: error state must also block writes
    getGate.resolve(
      HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'boom' }, { status: 500 }),
    );
    await waitFor(() => {
      expect(screen.getByTestId('state').textContent).toBe('error');
    });
    await act(async () => {
      await captured!.save(['at'], { entity: 'user' });
      await captured!.reset();
    });
    expect(putCount).toBe(0);

    // Retry and succeed GET
    server.use(
      mswHttp.get('*/api/v1/me/preferences', () =>
        HttpResponse.json({
          screen_code: 'AD-05',
          columns_json: null,
          filters_json: null,
        } satisfies UserPreferenceDto),
      ),
    );
    act(() => {
      captured!.retry();
    });
    await waitFor(() => {
      expect(screen.getByTestId('state').textContent).toBe('idle');
    });

    // Double-invoke save concurrently: must only send ONE PUT
    let p1: Promise<void>;
    let p2: Promise<void>;
    act(() => {
      p1 = captured!.save(['at'], { entity: 'user' });
      p2 = captured!.save(['at', 'entity'], { entity: 'user' });
    });

    await waitFor(() => {
      expect(screen.getByTestId('state').textContent).toBe('saving');
    });
    expect(putCount).toBe(1);

    putGate.resolve(
      HttpResponse.json({
        screen_code: 'AD-05',
        columns_json: ['at'],
        filters_json: { entity: 'user' },
      } satisfies UserPreferenceDto),
    );
    await act(async () => {
      await Promise.all([p1!, p2!]);
    });
    expect(putCount).toBe(1);
    expect(screen.getByTestId('state').textContent).toBe('idle');
  });

  it('isolates preferences across two users and two screen codes', async () => {
    let currentUser = makeMe({ id: 1, csrf_token: 'csrf-u1' });
    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(currentUser)),
      mswHttp.get('*/api/v1/me/preferences', ({ request }) => {
        const code = new URL(request.url).searchParams.get('screen_code') ?? 'AD-05';
        return HttpResponse.json({
          screen_code: code,
          columns_json: currentUser.id === 1 ? ['at'] : ['entity'],
          filters_json: code === 'AD-05' ? { entity: 'user' } : { active: false },
        } satisfies UserPreferenceDto);
      }),
    );

    function TwoScreens() {
      const { refreshSession } = useSession();
      const ad05 = useListPreferences({
        screenCode: 'AD-05',
        allowedColumns: ['at', 'entity'],
        allowedFilters: { entity: ['user'] },
      });
      const cu01 = useListPreferences({
        screenCode: 'CU-01',
        allowedColumns: ['at', 'entity'],
        allowedFilters: { active: 'boolean' },
      });
      return (
        <div>
          <span data-testid="ad05">{`${ad05.columns.join(',')}|${JSON.stringify(ad05.filters)}`}</span>
          <span data-testid="cu01">{`${cu01.columns.join(',')}|${JSON.stringify(cu01.filters)}`}</span>
          <button
            type="button"
            onClick={() => {
              currentUser = makeMe({ id: 2, csrf_token: 'csrf-u2' });
              void refreshSession();
            }}
          >
            switch-user
          </button>
        </div>
      );
    }

    renderWithSession(<TwoScreens />);
    await waitFor(() => {
      expect(screen.getByTestId('ad05').textContent).toBe('at|{"entity":"user"}');
      expect(screen.getByTestId('cu01').textContent).toBe('at|{"active":false}');
    });

    act(() => {
      screen.getByRole('button', { name: 'switch-user' }).click();
    });

    await waitFor(() => {
      expect(screen.getByTestId('ad05').textContent).toBe('entity|{"entity":"user"}');
      expect(screen.getByTestId('cu01').textContent).toBe('entity|{"active":false}');
    });
  });
});

describe('useListView (CU-01 / EQ-01 memory restoration)', () => {
  it('restores view per history entry key on Back, keeps gcTime=Infinity, wipes on queryClient.clear(), and never touches storage or URL', async () => {
    server.use(mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe({ id: 77 }))));

    interface CustomerView {
      page: number;
      q?: string;
    }

    function ListScreen() {
      const navigate = useNavigate();
      const location = useLocation();
      const { restored, remember } = useListView<CustomerView>('CU-01');
      return (
        <div>
          <span data-testid="loc-key">{location.key}</span>
          <span data-testid="restored">{restored ? JSON.stringify(restored) : 'none'}</span>
          <button type="button" onClick={() => remember({ page: 2, q: 'secret-search' })}>
            remember-p2
          </button>
          <button type="button" onClick={() => remember({ page: 5, q: 'entry-two' })}>
            remember-p5
          </button>
          <button type="button" onClick={() => void navigate('/khach-hang/1')}>
            go-detail
          </button>
          <button type="button" onClick={() => void navigate('/khach-hang')}>
            push-new-list
          </button>
        </div>
      );
    }

    function DetailScreen() {
      const navigate = useNavigate();
      return (
        <div>
          <span data-testid="detail">detail</span>
          <button type="button" onClick={() => void navigate(-1)}>
            go-back
          </button>
        </div>
      );
    }

    const router = createMemoryRouter(
      [
        {
          path: '/khach-hang',
          element: <ListScreen />,
        },
        {
          path: '/khach-hang/:id',
          element: <DetailScreen />,
        },
      ],
      { initialEntries: ['/khach-hang'] },
    );

    render(
      <MantineProvider theme={vpmTheme}>
        <QueryClientProvider client={queryClient}>
          <SessionProvider>
            <RouterProvider router={router} />
          </SessionProvider>
        </QueryClientProvider>
      </MantineProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('restored').textContent).toBe('none');
    });

    // Wait for SessionProvider boot GET /me
    await waitFor(() => {
      expect(queryClient.getQueryCache().getAll()).toBeDefined();
    });
    // Ensure session authenticated before remember
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    const firstKey = screen.getByTestId('loc-key').textContent;
    act(() => {
      screen.getByRole('button', { name: 'remember-p2' }).click();
    });

    // Verify exact queryKey and gcTime: Infinity
    const cacheEntry = queryClient.getQueryCache().find({
      queryKey: ['preferences', 'view', 77, 0, 'CU-01', firstKey],
      exact: true,
    });
    expect(cacheEntry).toBeDefined();
    expect(cacheEntry?.gcTime).toBe(Infinity);
    expect(sessionStorage.length).toBe(0);
    expect(localStorage.length).toBe(0);

    // Navigate to detail and Back -> restores entry 1 synchronously
    act(() => {
      screen.getByRole('button', { name: 'go-detail' }).click();
    });
    expect(screen.getByTestId('detail')).toBeTruthy();

    act(() => {
      screen.getByRole('button', { name: 'go-back' }).click();
    });
    expect(screen.getByTestId('restored').textContent).toBe('{"page":2,"q":"secret-search"}');

    // Push a second distinct history entry for /khach-hang -> has its own key, starts with none
    act(() => {
      screen.getByRole('button', { name: 'push-new-list' }).click();
    });
    expect(screen.getByTestId('restored').textContent).toBe('none');
    act(() => {
      screen.getByRole('button', { name: 'remember-p5' }).click();
    });
    expect(screen.getByTestId('loc-key').textContent).not.toBe(firstKey);

    // Navigate back to first history entry -> still has page 2
    act(() => {
      void router.navigate(-1);
    });
    await waitFor(() => {
      expect(screen.getByTestId('restored').textContent).toBe('{"page":2,"q":"secret-search"}');
    });

    // Clear cache (K7 scope change / logout) -> restored becomes undefined
    act(() => {
      queryClient.clear();
    });
    // Re-trigger navigation to observe cleared cache
    act(() => {
      void router.navigate(1);
    });
    await waitFor(() => {
      expect(screen.getByTestId('restored').textContent).toBe('none');
    });
  });
});
