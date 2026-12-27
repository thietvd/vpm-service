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
  PreferencesNotReadyError,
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

  it('keeps the mail filters state, reason and lifecycle, and rejects a code outside the allowed list', () => {
    const allowed: ListPreferenceOptions['allowedFilters'] = {
      state: ['LOI', 'BO_QUA'],
      reason: ['RE_FW'],
      lifecycle: ['TMS_KHONG_KHOP'],
    };

    expect(
      sanitizePreferenceFilters(
        { state: 'BO_QUA', reason: 'RE_FW', lifecycle: 'TMS_KHONG_KHOP', q: 'mau' },
        allowed,
      ),
    ).toEqual({ state: 'BO_QUA', reason: 'RE_FW', lifecycle: 'TMS_KHONG_KHOP' });
    expect(
      sanitizePreferenceFilters({ state: 'XYZ', reason: 'LOI', lifecycle: true }, allowed),
    ).toEqual({});
  });
});

describe('useListPreferences', () => {
  it('MANDATORY Q5 RED-PROOF: saving { entity: "user", q: "mau" } sends PUT filters_json with strictly { entity: "user" }', async () => {
    const putBodies: Array<Record<string, unknown>> = [];
    let stored: UserPreferenceDto = {
      screen_code: 'AD-05',
      columns_json: null,
      filters_json: null,
    };

    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
      mswHttp.get('*/api/v1/me/preferences', () => HttpResponse.json(stored)),
      mswHttp.put('*/api/v1/me/preferences', async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        putBodies.push(body);
        stored = body as unknown as UserPreferenceDto;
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
    let stored: UserPreferenceDto = {
      screen_code: 'AD-05',
      columns_json: ['at', 'entity'],
      filters_json: { entity: 'auth' },
    };

    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe({ permissions: ['audit.view'] }))),
      mswHttp.get('*/api/v1/me/preferences', () => HttpResponse.json(stored)),
      mswHttp.put('*/api/v1/me/preferences', async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        putBodies.push(body);
        stored = body as unknown as UserPreferenceDto;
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
    stored = {
      screen_code: 'AD-05',
      columns_json: ['at', 'entity'],
      filters_json: { entity: 'auth' },
    };

    server.use(
      mswHttp.get('*/api/v1/me', () =>
        HttpResponse.json(makeMe({ permissions: ['audit.view', 'audit.view_auth'] })),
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

  it('blocks writes, hides saved filters, and reports isPending=true while sourcesReady=false (Review #1)', async () => {
    const putBodies: Array<Record<string, unknown>> = [];
    let stored: UserPreferenceDto = {
      screen_code: 'AD-01',
      columns_json: ['users.username', 'roles.code'],
      filters_json: { role: 'ADMIN', locked: false },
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
    let rolesState: ListPreferenceState | null = null;
    let usersState: ListPreferenceState | null = null;

    function Ad01Harness({ rolesLoaded }: { rolesLoaded: boolean }) {
      const allowedFilters = {
        locked: 'boolean' as const,
        role: rolesLoaded ? (['ADMIN', 'COORD'] as const) : ([] as const),
      };
      usersState = useListPreferences({
        screenCode: 'AD-01',
        tableKey: 'users',
        allowedColumns: ALL_COLS,
        allowedFilters,
        sourcesReady: rolesLoaded,
      });
      rolesState = useListPreferences({
        screenCode: 'AD-01',
        tableKey: 'roles',
        allowedColumns: ALL_COLS,
        allowedFilters,
        sourcesReady: rolesLoaded,
      });
      return (
        <div>
          <span data-testid="users-pending">{String(usersState.isPending)}</span>
          <span data-testid="users-filters">{JSON.stringify(usersState.filters)}</span>
          <span data-testid="roles-pending">{String(rolesState.isPending)}</span>
        </div>
      );
    }

    const view = renderWithSession(<Ad01Harness rolesLoaded={false} />);

    // Wait until GET /me/preferences has actually settled into cache
    await waitFor(() => {
      expect(queryClient.getQueryData(['preferences', 'getPreference', 10, 'AD-01'])).toEqual(
        stored,
      );
    });

    // While sourcesReady=false: isPending is true, saved filters are NOT applied, and save/reset reject with PreferencesNotReadyError without sending PUT
    expect(screen.getByTestId('users-pending').textContent).toBe('true');
    expect(screen.getByTestId('roles-pending').textContent).toBe('true');
    expect(screen.getByTestId('users-filters').textContent).toBe('{}');

    await expect(rolesState!.save(['name'], {})).rejects.toBeInstanceOf(PreferencesNotReadyError);
    await expect(rolesState!.reset()).rejects.toBeInstanceOf(PreferencesNotReadyError);
    expect(putBodies).toHaveLength(0);

    // Once role catalog loads (sourcesReady=true): filters appear and roles.save preserves users' role filter
    view.rerender(
      <MantineProvider theme={vpmTheme}>
        <QueryClientProvider client={queryClient}>
          <SessionProvider>
            <Ad01Harness rolesLoaded={true} />
          </SessionProvider>
        </QueryClientProvider>
      </MantineProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('users-pending').textContent).toBe('false');
      expect(screen.getByTestId('users-filters').textContent).toBe(
        '{"locked":false,"role":"ADMIN"}',
      );
    });

    await act(async () => {
      await rolesState!.save(['name'], {});
    });
    expect(putBodies).toHaveLength(1);
    expect(putBodies[0]).toEqual({
      screen_code: 'AD-01',
      columns_json: ['users.username', 'roles.name'],
      filters_json: { locked: false, role: 'ADMIN' },
    });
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
    await waitFor(() => {
      expect(screen.getByTestId('ready').textContent).toBe('ready');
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
    await waitFor(() => {
      expect(screen.getByTestId('ready').textContent).toBe('ready');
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
    await waitFor(() => {
      expect(screen.getByTestId('ready').textContent).toBe('ready');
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
    await waitFor(() => {
      expect(screen.getByTestId('ready').textContent).toBe('ready');
    });
    await act(async () => {
      await usersState!.reset();
    });
    await waitFor(() => {
      expect(screen.getByTestId('ready').textContent).toBe('ready');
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

  it('rejects with PreferencesNotReadyError while GET is pending/errored or while another save is in flight (Review #2)', async () => {
    const getGate = Promise.withResolvers<Response>();
    const putGate = Promise.withResolvers<Response>();
    let putCount = 0;
    let stored: UserPreferenceDto = {
      screen_code: 'AD-05',
      columns_json: null,
      filters_json: null,
    };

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
          {state.isSaving ? 'saving' : state.isPending ? 'pending' : state.error ? 'error' : 'idle'}
        </div>
      );
    }

    renderWithSession(<Harness />);
    await waitFor(() => {
      expect(captured).not.toBeNull();
      expect(screen.getByTestId('state').textContent).toBe('pending');
    });

    // While GET is pending: save & reset MUST reject with PreferencesNotReadyError, 0 PUTs
    await expect(captured!.save(['at'], { entity: 'user' })).rejects.toBeInstanceOf(
      PreferencesNotReadyError,
    );
    await expect(captured!.reset()).rejects.toBeInstanceOf(PreferencesNotReadyError);
    expect(putCount).toBe(0);

    // Fail GET with 500: error state MUST also reject with PreferencesNotReadyError
    getGate.resolve(
      HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'boom' }, { status: 500 }),
    );
    await waitFor(() => {
      expect(screen.getByTestId('state').textContent).toBe('error');
    });
    await expect(captured!.save(['at'], { entity: 'user' })).rejects.toBeInstanceOf(
      PreferencesNotReadyError,
    );
    await expect(captured!.reset()).rejects.toBeInstanceOf(PreferencesNotReadyError);
    expect(putCount).toBe(0);

    // Retry and succeed GET
    server.use(mswHttp.get('*/api/v1/me/preferences', () => HttpResponse.json(stored)));
    act(() => {
      captured!.retry();
    });
    await waitFor(() => {
      expect(screen.getByTestId('state').textContent).toBe('idle');
    });

    // Double-invoke save concurrently: 1st issues PUT, 2nd rejects with PreferencesNotReadyError without a 2nd PUT
    let firstPromise: Promise<void>;
    let secondError: unknown = null;
    act(() => {
      firstPromise = captured!.save(['at'], { entity: 'user' });
      void captured!.save(['at', 'entity'], { entity: 'user' }).catch((err: unknown) => {
        secondError = err;
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('state').textContent).toBe('saving');
      expect(secondError).toBeInstanceOf(PreferencesNotReadyError);
    });
    expect(putCount).toBe(1);

    stored = {
      screen_code: 'AD-05',
      columns_json: ['at'],
      filters_json: { entity: 'user' },
    };
    putGate.resolve(HttpResponse.json(stored));
    await act(async () => {
      await firstPromise!;
    });
    expect(putCount).toBe(1);
    await waitFor(() => {
      expect(screen.getByTestId('state').textContent).toBe('idle');
    });
  });

  it('rejects stale save and reset callbacks with PreferencesNotReadyError and 0 PUTs when GET starts refetching or sourcesReady flips false (Round 2 #1)', async () => {
    const refetchGate = Promise.withResolvers<Response>();
    const refetchStarted = Promise.withResolvers<void>();
    let getCalls = 0;
    let putCount = 0;

    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
      mswHttp.get('*/api/v1/me/preferences', () => {
        getCalls += 1;
        if (getCalls === 1) {
          return HttpResponse.json({
            screen_code: 'AD-05',
            columns_json: ['at', 'entity'],
            filters_json: {},
          } satisfies UserPreferenceDto);
        }
        refetchStarted.resolve();
        return refetchGate.promise;
      }),
      mswHttp.put('*/api/v1/me/preferences', () => {
        putCount += 1;
        return HttpResponse.json({
          screen_code: 'AD-05',
          columns_json: ['at'],
          filters_json: {},
        } satisfies UserPreferenceDto);
      }),
    );

    let captured: ListPreferenceState | null = null;
    function Harness({ sourcesReady }: { sourcesReady: boolean }) {
      const state = useListPreferences({
        screenCode: 'AD-05',
        allowedColumns: ['at', 'entity'],
        allowedFilters: { entity: ['user'] },
        sourcesReady,
      });
      captured = state;
      return <div data-testid="ready">{state.isPending ? 'pending' : 'ready'}</div>;
    }

    const view = renderWithSession(<Harness sourcesReady={true} />);
    await waitFor(() => {
      expect(screen.getByTestId('ready').textContent).toBe('ready');
    });

    // Capture save & reset callbacks while ready
    const staleSave = captured!.save;
    const staleReset = captured!.reset;

    // 1. Trigger a refetch (live queryClient fetchStatus becomes 'fetching' immediately)
    const refetchPromise = queryClient.refetchQueries({
      queryKey: ['preferences', 'getPreference', 10, 'AD-05'],
    });
    await refetchStarted.promise;

    await expect(staleSave(['at'], { entity: 'user' })).rejects.toBeInstanceOf(
      PreferencesNotReadyError,
    );
    await expect(staleReset()).rejects.toBeInstanceOf(PreferencesNotReadyError);
    expect(putCount).toBe(0);

    // Finish refetch so query is ready again
    refetchGate.resolve(
      HttpResponse.json({
        screen_code: 'AD-05',
        columns_json: ['at', 'entity'],
        filters_json: {},
      } satisfies UserPreferenceDto),
    );
    await act(async () => {
      await refetchPromise;
    });
    await waitFor(() => {
      expect(screen.getByTestId('ready').textContent).toBe('ready');
    });

    // 2. Flip sourcesReady -> false and invoke previously captured save & reset callbacks
    const readySave = captured!.save;
    const readyReset = captured!.reset;
    view.rerender(
      <MantineProvider theme={vpmTheme}>
        <QueryClientProvider client={queryClient}>
          <SessionProvider>
            <Harness sourcesReady={false} />
          </SessionProvider>
        </QueryClientProvider>
      </MantineProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId('ready').textContent).toBe('pending');
    });

    await expect(readySave(['at'], { entity: 'user' })).rejects.toBeInstanceOf(
      PreferencesNotReadyError,
    );
    await expect(readyReset()).rejects.toBeInstanceOf(PreferencesNotReadyError);
    expect(putCount).toBe(0);
  });

  it('locks writes across two tables on the same screen: roles.reset() rejects while users.save() PUT is in flight (Round 2 #6)', async () => {
    const putGate = Promise.withResolvers<Response>();
    const putStarted = Promise.withResolvers<void>();
    let putCount = 0;

    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
      mswHttp.get('*/api/v1/me/preferences', () =>
        HttpResponse.json({
          screen_code: 'AD-01',
          columns_json: null,
          filters_json: null,
        } satisfies UserPreferenceDto),
      ),
      mswHttp.put('*/api/v1/me/preferences', () => {
        putCount += 1;
        putStarted.resolve();
        return putGate.promise;
      }),
    );

    const ALL_COLS = ['users.username', 'users.full_name', 'roles.code', 'roles.name'] as const;
    const SCREEN_FILTERS = { locked: 'boolean', role: ['ADMIN', 'COORD'] } as const;

    let usersState: ListPreferenceState | null = null;
    let rolesState: ListPreferenceState | null = null;

    function TwoTableLockHarness() {
      usersState = useListPreferences({
        screenCode: 'AD-01',
        tableKey: 'users',
        allowedColumns: ALL_COLS,
        allowedFilters: SCREEN_FILTERS,
      });
      rolesState = useListPreferences({
        screenCode: 'AD-01',
        tableKey: 'roles',
        allowedColumns: ALL_COLS,
        allowedFilters: SCREEN_FILTERS,
      });
      return (
        <div>
          <span data-testid="ready">{usersState.isPending ? 'pending' : 'ready'}</span>
          <span data-testid="users-saving">{String(usersState.isSaving)}</span>
          <span data-testid="roles-saving">{String(rolesState.isSaving)}</span>
        </div>
      );
    }

    renderWithSession(<TwoTableLockHarness />);
    await waitFor(() => {
      expect(screen.getByTestId('ready').textContent).toBe('ready');
    });

    const usersSavePromise = usersState!.save(['username'], { role: 'ADMIN' });
    await putStarted.promise;

    await waitFor(() => {
      expect(screen.getByTestId('users-saving').textContent).toBe('true');
      expect(screen.getByTestId('roles-saving').textContent).toBe('true');
    });

    await expect(rolesState!.reset()).rejects.toBeInstanceOf(PreferencesNotReadyError);
    expect(putCount).toBe(1);

    putGate.resolve(
      HttpResponse.json({
        screen_code: 'AD-01',
        columns_json: ['users.username'],
        filters_json: { role: 'ADMIN' },
      } satisfies UserPreferenceDto),
    );
    await act(async () => {
      await usersSavePromise;
    });
    await waitFor(() => {
      expect(screen.getByTestId('users-saving').textContent).toBe('false');
      expect(screen.getByTestId('roles-saving').textContent).toBe('false');
    });
    expect(putCount).toBe(1);
  });

  it('cancels competing slow GET BEFORE setQueryData (verified by call order & abort timing), keeps PUT DTO after late GET resolves, and does not invalidate ["preferences","view"] (Round 2 #2)', async () => {
    const putGate = Promise.withResolvers<Response>();
    const putStarted = Promise.withResolvers<void>();
    const slowGetGate = Promise.withResolvers<Response>();
    const slowGetStarted = Promise.withResolvers<void>();
    let getCalls = 0;
    let slowGetAborted = false;

    const initialDto: UserPreferenceDto = {
      screen_code: 'AD-05',
      columns_json: ['at', 'entity'],
      filters_json: {},
    };
    const savedDto: UserPreferenceDto = {
      screen_code: 'AD-05',
      columns_json: ['at'],
      filters_json: { entity: 'user' },
    };

    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
      mswHttp.get('*/api/v1/me/preferences', ({ request }) => {
        getCalls += 1;
        if (getCalls === 1) {
          return HttpResponse.json(initialDto);
        }
        if (getCalls === 2) {
          slowGetStarted.resolve();
          request.signal.addEventListener('abort', () => {
            slowGetAborted = true;
          });
          return slowGetGate.promise;
        }
        return HttpResponse.json(savedDto);
      }),
      mswHttp.put('*/api/v1/me/preferences', () => {
        putStarted.resolve();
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
      return <div data-testid="ready">{state.isPending ? 'pending' : 'ready'}</div>;
    }

    renderWithSession(<Harness />);
    await waitFor(() => {
      expect(screen.getByTestId('ready').textContent).toBe('ready');
    });

    const prefKey = ['preferences', 'getPreference', 10, 'AD-05'] as const;
    const viewKey = ['preferences', 'view', 10, 0, 'CU-01', 'hist-1'] as const;
    queryClient.setQueryDefaults(['preferences', 'view'], { gcTime: Infinity });
    queryClient.setQueryData(viewKey, { page: 3, q: 'kept' });
    queryClient.setQueryData(['audit', 'listAudit', 10, null], { total: 0, items: [] });

    const callOrder: string[] = [];
    let abortedBeforeSetQueryData = false;

    const origCancel = queryClient.cancelQueries.bind(queryClient);
    const cancelSpy = vi.spyOn(queryClient, 'cancelQueries').mockImplementation(async (...args) => {
      callOrder.push('cancelQueries');
      return origCancel(...args);
    });

    const origSetQueryData = queryClient.setQueryData.bind(queryClient);
    vi.spyOn(queryClient, 'setQueryData').mockImplementation((key, updater, options) => {
      if (JSON.stringify(key) === JSON.stringify(prefKey)) {
        callOrder.push('setQueryData');
        abortedBeforeSetQueryData = slowGetAborted;
      }
      return origSetQueryData(key, updater, options);
    });

    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    // Start PUT, wait until PUT is in-flight, then trigger competing slow GET #2
    const savePromise = captured!.save(['at'], { entity: 'user' });
    await putStarted.promise;

    const refetchPromise = queryClient.refetchQueries({ queryKey: prefKey });
    await slowGetStarted.promise;
    expect(slowGetAborted).toBe(false);

    // Resolve PUT while slow GET #2 is STILL pending -> cancelQueries must run BEFORE setQueryData
    putGate.resolve(HttpResponse.json(savedDto));
    await act(async () => {
      await savePromise;
    });

    expect(cancelSpy).toHaveBeenCalledWith({ queryKey: prefKey });
    expect(callOrder.indexOf('cancelQueries')).toBeGreaterThanOrEqual(0);
    expect(callOrder.indexOf('setQueryData')).toBeGreaterThanOrEqual(0);
    expect(callOrder.indexOf('cancelQueries')).toBeLessThan(callOrder.indexOf('setQueryData'));
    expect(abortedBeforeSetQueryData).toBe(true);
    expect(queryClient.getQueryData(prefKey)).toEqual(savedDto);

    // Now resolve stale slow GET #2 late with old initialDto -> cache MUST remain savedDto
    slowGetGate.resolve(HttpResponse.json(initialDto));
    await act(async () => {
      await refetchPromise.catch(() => undefined);
    });
    expect(queryClient.getQueryData(prefKey)).toEqual(savedDto);

    const invalidatedKeys = invalidateSpy.mock.calls.map((args) => args[0]?.queryKey);
    expect(invalidatedKeys).toContainEqual(['audit']);
    expect(invalidatedKeys).toContainEqual(['preferences', 'getPreference']);
    expect(invalidatedKeys).not.toContainEqual(['preferences']);

    // View branch must remain untouched and NOT invalidated
    expect(queryClient.getQueryState(viewKey)?.isInvalidated).toBe(false);
    expect(queryClient.getQueryData(viewKey)).toEqual({ page: 3, q: 'kept' });
  });

  it('rejects stale save callback captured before scopeSeq change AND ignores late PUT finishing after scope change (Review #4 & #12)', async () => {
    let currentMe = makeMe({ id: 10, stations: { all: false, ids: [1] } });
    let putCount = 0;
    const latePutGate = Promise.withResolvers<Response>();
    const latePutStarted = Promise.withResolvers<void>();

    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(currentMe)),
      mswHttp.get('*/api/v1/me/preferences', () =>
        HttpResponse.json({
          screen_code: 'AD-05',
          columns_json: ['at', 'entity'],
          filters_json: {},
        } satisfies UserPreferenceDto),
      ),
      mswHttp.put('*/api/v1/me/preferences', () => {
        putCount += 1;
        latePutStarted.resolve();
        return latePutGate.promise;
      }),
    );

    let capturedState: ListPreferenceState | null = null;
    let triggerRefresh: (() => Promise<MeDto | null>) | null = null;

    function Harness() {
      const { refreshSession, scopeSeq } = useSession();
      triggerRefresh = refreshSession;
      const state = useListPreferences({
        screenCode: 'AD-05',
        allowedColumns: ['at', 'entity'],
        allowedFilters: { entity: ['user'] },
      });
      capturedState = state;
      return (
        <div>
          <span data-testid="scope">{scopeSeq}</span>
          <span data-testid="ready">{state.isPending ? 'pending' : 'ready'}</span>
        </div>
      );
    }

    renderWithSession(<Harness />);
    await waitFor(() => {
      expect(screen.getByTestId('ready').textContent).toBe('ready');
    });

    // Capture old save callback from scope 0
    const staleSave = capturedState!.save;

    // 1. Start a PUT in scope 0 that finishes AFTER scope shifts to 1
    const inFlightPut = staleSave(['at'], { entity: 'user' });
    await latePutStarted.promise;
    expect(putCount).toBe(1);

    // Shift scope (station 1 -> station 2, same userId)
    currentMe = makeMe({ id: 10, stations: { all: false, ids: [2] } });
    await act(async () => {
      await triggerRefresh!();
    });
    await waitFor(() => {
      expect(screen.getByTestId('scope').textContent).toBe('1');
      expect(screen.getByTestId('ready').textContent).toBe('ready');
    });

    // Late PUT resolves now -> must reject with PreferencesNotReadyError and NOT overwrite scope 1 cache!
    latePutGate.resolve(
      HttpResponse.json({
        screen_code: 'AD-05',
        columns_json: ['at'],
        filters_json: { entity: 'user' },
      } satisfies UserPreferenceDto),
    );
    await expect(inFlightPut).rejects.toBeInstanceOf(PreferencesNotReadyError);
    expect(queryClient.getQueryData(['preferences', 'getPreference', 10, 'AD-05'])).toEqual({
      screen_code: 'AD-05',
      columns_json: ['at', 'entity'],
      filters_json: {},
    });

    // 2. Invoking the stale save callback captured in scope 0 now must reject WITHOUT sending a PUT
    await expect(staleSave(['at'], { entity: 'user' })).rejects.toBeInstanceOf(
      PreferencesNotReadyError,
    );
    expect(putCount).toBe(1);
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
  it('restores view per history entry key on Back, blocks stale remember callback after scopeSeq change, keeps gcTime=Infinity, wipes on clear(), and never touches storage (Review #4 & #12)', async () => {
    let currentMe = makeMe({ id: 77, stations: { all: false, ids: [1] } });
    server.use(mswHttp.get('*/api/v1/me', () => HttpResponse.json(currentMe)));

    interface CustomerView {
      page: number;
      q?: string;
    }

    let capturedRemember: ((v: CustomerView) => void) | null = null;
    let triggerRefresh: (() => Promise<MeDto | null>) | null = null;

    function ListScreen() {
      const { status, scopeSeq, refreshSession } = useSession();
      triggerRefresh = refreshSession;
      const navigate = useNavigate();
      const location = useLocation();
      const { restored, remember } = useListView<CustomerView>('CU-01');
      capturedRemember = remember;
      return (
        <div>
          <span data-testid="auth-status">{`${status}:${scopeSeq}`}</span>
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
        { path: '/khach-hang', element: <ListScreen /> },
        { path: '/khach-hang/:id', element: <DetailScreen /> },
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

    // Deterministically wait for authenticated session (no setTimeout)
    await waitFor(() => {
      expect(screen.getByTestId('auth-status').textContent).toBe('authenticated:0');
    });

    const firstKey = screen.getByTestId('loc-key').textContent;
    const staleRemember = capturedRemember!;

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

    // Change scope (station 1 -> station 2) -> clears cache, increments scopeSeq
    currentMe = makeMe({ id: 77, stations: { all: false, ids: [2] } });
    await act(async () => {
      await triggerRefresh!();
    });
    await waitFor(() => {
      expect(screen.getByTestId('auth-status').textContent).toBe('authenticated:1');
      expect(screen.getByTestId('restored').textContent).toBe('none');
    });

    // Calling staleRemember captured in scope 0 MUST NOT write to cache
    act(() => {
      staleRemember({ page: 99, q: 'stale-write' });
    });
    expect(
      queryClient.getQueryData(['preferences', 'view', 77, 0, 'CU-01', firstKey]),
    ).toBeUndefined();
    expect(
      queryClient.getQueryData(['preferences', 'view', 77, 1, 'CU-01', firstKey]),
    ).toBeUndefined();
  });
});
