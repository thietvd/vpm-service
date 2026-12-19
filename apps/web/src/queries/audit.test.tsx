import { MantineProvider } from '@mantine/core';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import type { AuditLogDto, ListAuditQuery, MeDto, Page } from '@vpm/shared';
import { http as mswHttp, HttpResponse } from 'msw';
import { useState } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { http } from '../api/http';
import i18n from '../i18n';
import { server } from '../mock/node';
import { SessionProvider } from '../session/SessionProvider';
import { useSession } from '../session/useSession';
import { vpmTheme } from '../theme/theme';
import { useListAudit } from './audit';
import { queryClient } from './query-client';

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});

afterEach(async () => {
  server.resetHandlers();
  queryClient.clear();
  queryClient.getMutationCache().clear();
  http.setCsrfToken(null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await i18n.changeLanguage('vi');
});

afterAll(() => {
  server.close();
});

function makeMe(overrides: Partial<MeDto> = {}): MeDto {
  return {
    id: 42,
    username: 'auditor.test',
    full_name: 'Audit Tester',
    email: 'audit@example.com',
    phone: null,
    locale: 'vi',
    must_change_password: false,
    roles: ['COORD'],
    permissions: ['audit.view'],
    stations: { all: false, ids: [1] },
    team_id: null,
    csrf_token: 'csrf-audit-1',
    ...overrides,
  };
}

function makeAuditPage(ids: number[], total = ids.length): Page<AuditLogDto> {
  return {
    total,
    items: ids.map((id) => ({
      id,
      entity: 'customer',
      entity_id: String(id),
      field: 'name',
      old_value: `Old ${id}`,
      new_value: `New ${id}`,
      user_id: 7,
      at: '2026-12-19T09:00:00+07:00',
      source: 'WEB',
    })),
  };
}

function renderWithProviders(ui: React.ReactNode) {
  return render(
    <MantineProvider theme={vpmTheme}>
      <QueryClientProvider client={queryClient}>
        <SessionProvider>{ui}</SessionProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
}

describe('useListAudit (K7)', () => {
  it('uses queryKey ["audit","listAudit",userId,query ?? null] and reuses cache on remount', async () => {
    let auditRequests = 0;
    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
      mswHttp.get('*/api/v1/audit', () => {
        auditRequests += 1;
        return HttpResponse.json(makeAuditPage([10, 9], 2));
      }),
    );

    function Harness() {
      const [mounted, setMounted] = useState(true);
      return (
        <div>
          <button type="button" onClick={() => setMounted((v) => !v)}>
            toggle
          </button>
          {mounted ? <AuditProbe /> : <span data-testid="unmounted">off</span>}
        </div>
      );
    }

    function AuditProbe() {
      const q = useListAudit();
      return (
        <div data-testid="audit-ids">
          {q.data ? q.data.items.map((item) => item.id).join(',') : 'loading'}
        </div>
      );
    }

    renderWithProviders(<Harness />);

    await waitFor(() => {
      expect(screen.getByTestId('audit-ids').textContent).toBe('10,9');
    });
    expect(auditRequests).toBe(1);
    expect(queryClient.getQueryData(['audit', 'listAudit', 42, null])).toEqual(
      makeAuditPage([10, 9], 2),
    );

    // Unmount and remount: cached data is immediately available
    act(() => {
      screen.getByRole('button', { name: 'toggle' }).click();
    });
    expect(screen.getByTestId('unmounted')).toBeTruthy();

    act(() => {
      screen.getByRole('button', { name: 'toggle' }).click();
    });
    expect(screen.getByTestId('audit-ids').textContent).toBe('10,9');
  });

  it('does not fetch when lacking audit.view or when must_change_password is true', async () => {
    let auditRequests = 0;
    server.use(
      mswHttp.get('*/api/v1/me', () =>
        HttpResponse.json(makeMe({ permissions: ['customer.view'] })),
      ),
      mswHttp.get('*/api/v1/audit', () => {
        auditRequests += 1;
        return HttpResponse.json(makeAuditPage([1]));
      }),
    );

    function Probe() {
      const { status } = useSession();
      const q = useListAudit({ page: 1, page_size: 50 });
      return (
        <div data-testid="probe">
          {status}:{q.fetchStatus}
        </div>
      );
    }

    const first = renderWithProviders(<Probe />);
    await waitFor(() => {
      expect(screen.getByTestId('probe').textContent).toBe('authenticated:idle');
    });
    expect(auditRequests).toBe(0);
    first.unmount();

    queryClient.clear();
    server.use(
      mswHttp.get('*/api/v1/me', () =>
        HttpResponse.json(makeMe({ permissions: ['audit.view'], must_change_password: true })),
      ),
    );

    renderWithProviders(<Probe />);
    await waitFor(() => {
      expect(screen.getByTestId('probe').textContent).toBe('authenticated:idle');
    });
    expect(auditRequests).toBe(0);
  });

  it('ignores late listAudit response after filter change and after scopeSeq change (K7)', async () => {
    const slowFirst = Promise.withResolvers<Response>();
    const firstStarted = Promise.withResolvers<void>();
    const slowScope = Promise.withResolvers<Response>();
    const scopeStarted = Promise.withResolvers<void>();
    let meCalls = 0;
    let stationCalls = 0;
    let firstAborted = false;
    let scopeAborted = false;

    server.use(
      mswHttp.get('*/api/v1/me', () => {
        meCalls += 1;
        if (meCalls === 1) {
          return HttpResponse.json(makeMe({ id: 42, stations: { all: false, ids: [1] } }));
        }
        return HttpResponse.json(makeMe({ id: 42, stations: { all: false, ids: [2] } }));
      }),
      mswHttp.get('*/api/v1/audit', ({ request }) => {
        const url = new URL(request.url);
        const entity = url.searchParams.get('entity');
        if (entity === 'customer') {
          firstStarted.resolve();
          request.signal.addEventListener('abort', () => {
            firstAborted = true;
          });
          return slowFirst.promise;
        }
        if (entity === 'equipment') {
          return HttpResponse.json(makeAuditPage([200]));
        }
        stationCalls += 1;
        if (stationCalls === 1) {
          scopeStarted.resolve();
          request.signal.addEventListener('abort', () => {
            scopeAborted = true;
          });
          return slowScope.promise;
        }
        return HttpResponse.json(makeAuditPage([777]));
      }),
    );

    function FilterAndScopeProbe() {
      const { refreshSession, scopeSeq } = useSession();
      const [query, setQuery] = useState<Partial<ListAuditQuery>>({ entity: 'customer' });
      const audit = useListAudit(query);
      return (
        <div>
          <span data-testid="scope-seq">{scopeSeq}</span>
          <span data-testid="result">
            {audit.data ? audit.data.items.map((i) => i.id).join(',') : 'empty'}
          </span>
          <button type="button" onClick={() => setQuery({ entity: 'equipment' })}>
            switch-filter
          </button>
          <button type="button" onClick={() => setQuery({ entity: 'station' })}>
            load-station
          </button>
          <button
            type="button"
            onClick={() => {
              void refreshSession();
            }}
          >
            refresh-scope
          </button>
        </div>
      );
    }

    renderWithProviders(<FilterAndScopeProbe />);

    // Wait until the first slow audit request is genuinely in-flight
    await firstStarted.promise;

    // Switch filter before first slow response arrives
    act(() => {
      screen.getByRole('button', { name: 'switch-filter' }).click();
    });

    await waitFor(() => {
      expect(screen.getByTestId('result').textContent).toBe('200');
    });

    // Resolve slow first response late: must NOT overwrite current '200'
    slowFirst.resolve(HttpResponse.json(makeAuditPage([100])));
    await act(async () => {
      await Promise.resolve();
    });
    expect(firstAborted).toBe(true);
    expect(screen.getByTestId('result').textContent).toBe('200');

    // Now start a slow query in scope 0, wait until it is in-flight, then trigger scopeSeq change
    act(() => {
      screen.getByRole('button', { name: 'load-station' }).click();
    });
    await scopeStarted.promise;

    act(() => {
      screen.getByRole('button', { name: 'refresh-scope' }).click();
    });

    await waitFor(() => {
      expect(screen.getByTestId('scope-seq').textContent).toBe('1');
    });
    expect(scopeAborted).toBe(true);

    // Resolve old scope's late response: must NOT overwrite scope 1's [777] in cache or UI
    slowScope.resolve(HttpResponse.json(makeAuditPage([999])));
    await act(async () => {
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(screen.getByTestId('result').textContent).toBe('777');
    });
    expect(queryClient.getQueryData(['audit', 'listAudit', 42, { entity: 'station' }])).toEqual(
      makeAuditPage([777]),
    );
  });
});
