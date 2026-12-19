import { MantineProvider } from '@mantine/core';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import type { CreateStationInput, MeDto, StationDto, UpdateStationInput } from '@vpm/shared';
import { http as mswHttp, HttpResponse } from 'msw';
import { useState } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import { createDeferred } from '../../../test/helpers/deferred';
import { http } from '../../api/http';
import i18n from '../../i18n';
import { server } from '../../mock/node';
import { queryClient } from '../../queries/query-client';
import {
  STATION_INVALIDATION_KEYS,
  useStationMutations,
  type StationSessionRetryResult,
  type StationWriteResult,
} from '../../queries/stations';
import { SessionProvider } from '../../session/SessionProvider';
import { useSession } from '../../session/useSession';
import { vpmTheme } from '../../theme/theme';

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
    id: 1,
    username: 'admin.test',
    full_name: 'Admin Test',
    email: 'admin@example.com',
    phone: null,
    locale: 'vi',
    must_change_password: false,
    roles: ['ADMIN'],
    permissions: ['station.manage'],
    stations: { all: true, ids: [] },
    team_id: null,
    csrf_token: 'csrf-stations-1',
    ...overrides,
  };
}

function makeStation(overrides: Partial<StationDto> = {}): StationDto {
  return {
    id: 10,
    parent_id: null,
    name: 'Trạm Trung Tâm',
    type: 'OPT',
    province: 'Hà Nội',
    city: 'Hà Nội',
    active: true,
    created_at: '2026-12-19T08:00:00+07:00',
    updated_at: '2026-12-19T08:00:00+07:00',
    ...overrides,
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

const SAMPLE_CREATE: CreateStationInput = {
  parent_id: 1,
  name: 'Trạm Con Mới',
  type: 'BRANCH',
  province: 'Đà Nẵng',
  city: null,
  active: true,
};

const SAMPLE_UPDATE: UpdateStationInput = {
  parent_id: 1,
  name: 'Trạm Đã Sửa',
  type: 'OPT',
  province: null,
  city: 'Hải Phòng',
  active: false,
};

describe('useStationMutations (07A-6, 07A-S2, 07A-S3, K7)', () => {
  it('locks duplicate submit so double click only sends one POST, awaits refreshSession BEFORE invalidating all 8 K7 prefixes, and unlocks after completion', async () => {
    const postDeferred = createDeferred<Response>();
    const postStarted = createDeferred<void>();
    const refreshDeferred = createDeferred<Response>();
    const refreshStarted = createDeferred<void>();

    let meCalls = 0;
    let postCalls = 0;

    server.use(
      mswHttp.get('*/api/v1/me', () => {
        meCalls += 1;
        if (meCalls === 1) {
          return HttpResponse.json(makeMe());
        }
        refreshStarted.resolve();
        return refreshDeferred.promise;
      }),
      mswHttp.post('*/api/v1/stations', () => {
        postCalls += 1;
        postStarted.resolve();
        return postDeferred.promise;
      }),
    );

    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    let firstPromise: Promise<StationWriteResult> | null = null;
    let secondPromise: Promise<StationWriteResult> | null = null;

    function Probe() {
      const { status } = useSession();
      const mutations = useStationMutations();
      return (
        <div>
          <span data-testid="status">
            {status}:{mutations.isSaving ? 'saving' : 'idle'}
          </span>
          <button
            type="button"
            onClick={() => {
              firstPromise = mutations.create(SAMPLE_CREATE);
              secondPromise = mutations.create(SAMPLE_CREATE);
            }}
          >
            double-submit
          </button>
        </div>
      );
    }

    renderWithProviders(<Probe />);

    await waitFor(() => {
      expect(screen.getByTestId('status').textContent).toBe('authenticated:idle');
    });

    act(() => {
      screen.getByRole('button', { name: 'double-submit' }).click();
    });

    await postStarted.promise;
    expect(postCalls).toBe(1);
    expect(screen.getByTestId('status').textContent).toBe('authenticated:saving');

    // Second call rejected/ignored immediately with 'busy'
    const secondRes = await secondPromise!;
    expect(secondRes.status).toBe('busy');

    // Resolve POST, but hold GET /me refresh
    postDeferred.resolve(
      HttpResponse.json(makeStation({ id: 55, name: 'Trạm Con Mới' }), { status: 201 }),
    );
    await refreshStarted.promise;

    // Must NOT invalidate queries while refreshSession is still pending!
    expect(invalidateSpy).not.toHaveBeenCalled();

    // Now resolve GET /me refresh (same scope)
    refreshDeferred.resolve(HttpResponse.json(makeMe()));

    const firstRes = await firstPromise!;
    expect(firstRes.status).toBe('succeeded');
    expectSafe(
      firstRes.status === 'succeeded' && firstRes.station.id === 55,
      'create returns created station DTO',
    );

    await waitFor(() => {
      expect(screen.getByTestId('status').textContent).toBe('authenticated:idle');
    });

    // Verify all 8 required K7 prefixes were invalidated
    const invalidatedPrefixes = invalidateSpy.mock.calls.map((call) =>
      JSON.stringify(call[0]?.queryKey),
    );
    for (const key of STATION_INVALIDATION_KEYS) {
      expect(invalidatedPrefixes).toContain(JSON.stringify(key));
    }
    expect(STATION_INVALIDATION_KEYS).toEqual([
      ['org', 'listStations'],
      ['org', 'listCandidates'],
      ['org', 'listUsers'],
      ['org', 'getUser'],
      ['teams'],
      ['equipment'],
      ['sla'],
      ['audit'],
    ]);
  });

  it('07A-S2: still awaits refreshSession and invalidates all 8 K7 prefixes even if the component unmounts while PUT is in flight', async () => {
    const putDeferred = createDeferred<Response>();
    const putStarted = createDeferred<void>();
    const refreshDeferred = createDeferred<Response>();
    const refreshStarted = createDeferred<void>();

    let meCalls = 0;

    server.use(
      mswHttp.get('*/api/v1/me', () => {
        meCalls += 1;
        if (meCalls === 1) {
          return HttpResponse.json(makeMe());
        }
        refreshStarted.resolve();
        return refreshDeferred.promise;
      }),
      mswHttp.put('*/api/v1/stations/10', () => {
        putStarted.resolve();
        return putDeferred.promise;
      }),
    );

    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    let updatePromise: Promise<StationWriteResult> | null = null;

    function Inner() {
      const mutations = useStationMutations();
      return (
        <button
          type="button"
          onClick={() => {
            updatePromise = mutations.update(10, SAMPLE_UPDATE);
          }}
        >
          run-update
        </button>
      );
    }

    function Harness() {
      const { status } = useSession();
      const [mounted, setMounted] = useState(true);
      return (
        <div>
          <span data-testid="status">{status}</span>
          <button type="button" onClick={() => setMounted(false)}>
            unmount-screen
          </button>
          {mounted ? <Inner /> : <span data-testid="gone">gone</span>}
        </div>
      );
    }

    renderWithProviders(<Harness />);
    await waitFor(() => {
      expect(screen.getByTestId('status').textContent).toBe('authenticated');
    });

    act(() => {
      screen.getByRole('button', { name: 'run-update' }).click();
    });
    await putStarted.promise;

    // Leave screen before PUT finishes
    act(() => {
      screen.getByRole('button', { name: 'unmount-screen' }).click();
    });
    expect(screen.getByTestId('gone')).toBeTruthy();

    // Now PUT succeeds and refreshSession completes after screen has already unmounted
    putDeferred.resolve(HttpResponse.json(makeStation({ id: 10, name: 'Trạm Đã Sửa' })));
    await refreshStarted.promise;
    expect(invalidateSpy).not.toHaveBeenCalled();

    refreshDeferred.resolve(HttpResponse.json(makeMe()));

    const result = await updatePromise!;
    expect(result.status).toBe('succeeded');
    const invalidatedPrefixes = invalidateSpy.mock.calls.map((call) =>
      JSON.stringify(call[0]?.queryKey),
    );
    for (const key of STATION_INVALIDATION_KEYS) {
      expect(invalidatedPrefixes).toContain(JSON.stringify(key));
    }
  });

  it('07A-S3 (scope change): skips old-scope invalidation when refreshSession detects station scope change (Task 5 clears cache and rebuilds screen)', async () => {
    const postDeferred = createDeferred<Response>();
    const postStarted = createDeferred<void>();
    const refreshDeferred = createDeferred<Response>();
    const refreshStarted = createDeferred<void>();

    let meCalls = 0;

    server.use(
      mswHttp.get('*/api/v1/me', () => {
        meCalls += 1;
        if (meCalls === 1) {
          return HttpResponse.json(
            makeMe({
              roles: ['CUSTOM_MGR'],
              stations: { all: false, ids: [2] },
            }),
          );
        }
        refreshStarted.resolve();
        return refreshDeferred.promise;
      }),
      mswHttp.post('*/api/v1/stations', () => {
        postStarted.resolve();
        return postDeferred.promise;
      }),
    );

    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    let writePromise: Promise<StationWriteResult> | null = null;

    function Probe() {
      const { status, scopeSeq } = useSession();
      const mutations = useStationMutations();
      return (
        <div>
          <span data-testid="state">
            {status}:{scopeSeq}
          </span>
          <button
            type="button"
            onClick={() => {
              writePromise = mutations.create({ ...SAMPLE_CREATE, parent_id: 2 });
            }}
          >
            create-child
          </button>
        </div>
      );
    }

    renderWithProviders(<Probe />);
    await waitFor(() => {
      expect(screen.getByTestId('state').textContent).toBe('authenticated:0');
    });

    act(() => {
      screen.getByRole('button', { name: 'create-child' }).click();
    });
    await postStarted.promise;

    postDeferred.resolve(HttpResponse.json(makeStation({ id: 3, parent_id: 2 }), { status: 201 }));
    await refreshStarted.promise;

    // Server now reports expanded station scope [2, 3] -> triggers SessionProvider clearScope + scopeSeq++
    refreshDeferred.resolve(
      HttpResponse.json(
        makeMe({
          roles: ['CUSTOM_MGR'],
          stations: { all: false, ids: [2, 3] },
        }),
      ),
    );

    const result = await writePromise!;
    expect(result.status).toBe('stale');

    await waitFor(() => {
      expect(screen.getByTestId('state').textContent).toBe('authenticated:1');
    });
    // Must NOT invalidate in old scope after scopeGeneration changed
    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it('07A-S3 (refresh returns null on 401): does not invalidate queries when session expires during refresh', async () => {
    let meCalls = 0;

    server.use(
      mswHttp.get('*/api/v1/me', () => {
        meCalls += 1;
        if (meCalls === 1) {
          return HttpResponse.json(makeMe());
        }
        return HttpResponse.json({ code: 'UNAUTHENTICATED', message: 'Expired' }, { status: 401 });
      }),
      mswHttp.put('*/api/v1/stations/10', () =>
        HttpResponse.json(makeStation({ id: 10, name: 'Updated' })),
      ),
    );

    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    let writePromise: Promise<StationWriteResult> | null = null;

    function Probe() {
      const { status } = useSession();
      const mutations = useStationMutations();
      return (
        <div>
          <span data-testid="status">{status}</span>
          <button
            type="button"
            onClick={() => {
              writePromise = mutations.update(10, SAMPLE_UPDATE);
            }}
          >
            update
          </button>
        </div>
      );
    }

    renderWithProviders(<Probe />);
    await waitFor(() => {
      expect(screen.getByTestId('status').textContent).toBe('authenticated');
    });

    act(() => {
      screen.getByRole('button', { name: 'update' }).click();
    });

    const result = await writePromise!;
    expect(result.status).toBe('stale');
    await waitFor(() => {
      expect(screen.getByTestId('status').textContent).toBe('anonymous');
    });
    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it('07A-S3 (refresh fails in same scope): reports session_refresh_failed and retrySessionRefresh only calls GET /me without re-sending POST', async () => {
    let meCalls = 0;
    let postCalls = 0;

    server.use(
      mswHttp.get('*/api/v1/me', () => {
        meCalls += 1;
        if (meCalls === 1) {
          return HttpResponse.json(makeMe());
        }
        if (meCalls === 2) {
          return HttpResponse.json(
            { code: 'INTERNAL_ERROR', message: 'Temporary failure' },
            { status: 500 },
          );
        }
        return HttpResponse.json(makeMe());
      }),
      mswHttp.post('*/api/v1/stations', () => {
        postCalls += 1;
        return HttpResponse.json(makeStation({ id: 77, name: 'Đã Lưu' }), { status: 201 });
      }),
    );

    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    let writePromise: Promise<StationWriteResult> | null = null;
    let retryPromise: Promise<StationSessionRetryResult> | null = null;

    function Probe() {
      const { status } = useSession();
      const mutations = useStationMutations();
      return (
        <div>
          <span data-testid="status">{status}</span>
          <button
            type="button"
            onClick={() => {
              writePromise = mutations.create(SAMPLE_CREATE);
            }}
          >
            create
          </button>
          <button
            type="button"
            onClick={() => {
              retryPromise = mutations.retrySessionRefresh();
            }}
          >
            retry-refresh
          </button>
        </div>
      );
    }

    renderWithProviders(<Probe />);
    await waitFor(() => {
      expect(screen.getByTestId('status').textContent).toBe('authenticated');
    });

    act(() => {
      screen.getByRole('button', { name: 'create' }).click();
    });

    const writeRes = await writePromise!;
    expect(writeRes.status).toBe('session_refresh_failed');
    expectSafe(
      writeRes.status === 'session_refresh_failed' && writeRes.station.id === 77,
      'session_refresh_failed preserves saved station DTO',
    );
    expect(invalidateSpy).not.toHaveBeenCalled();
    expect(postCalls).toBe(1);

    // Retry only refreshes session and invalidates queries — NEVER sends another POST!
    act(() => {
      screen.getByRole('button', { name: 'retry-refresh' }).click();
    });
    const retryRes = await retryPromise!;
    expect(retryRes.status).toBe('succeeded');
    expect(postCalls).toBe(1);
    expect(meCalls).toBe(3);
    const invalidatedPrefixes = invalidateSpy.mock.calls.map((call) =>
      JSON.stringify(call[0]?.queryKey),
    );
    for (const key of STATION_INVALIDATION_KEYS) {
      expect(invalidatedPrefixes).toContain(JSON.stringify(key));
    }
  });

  it('common async rule: ignores late PUT error if scope changed while PUT was in flight and unlocks lock for new scope', async () => {
    const putDeferred = createDeferred<Response>();
    const putStarted = createDeferred<void>();
    let meCalls = 0;

    server.use(
      mswHttp.get('*/api/v1/me', () => {
        meCalls += 1;
        if (meCalls === 1) {
          return HttpResponse.json(makeMe({ id: 1, stations: { all: false, ids: [1] } }));
        }
        return HttpResponse.json(makeMe({ id: 1, stations: { all: false, ids: [2] } }));
      }),
      mswHttp.put('*/api/v1/stations/10', () => {
        putStarted.resolve();
        return putDeferred.promise;
      }),
    );

    let writePromise: Promise<StationWriteResult> | null = null;

    function Probe() {
      const { status, scopeSeq, refreshSession } = useSession();
      const mutations = useStationMutations();
      return (
        <div>
          <span data-testid="state">
            {status}:{scopeSeq}:{mutations.isSaving ? 'saving' : 'idle'}
          </span>
          <button
            type="button"
            onClick={() => {
              writePromise = mutations.update(10, SAMPLE_UPDATE);
            }}
          >
            update
          </button>
          <button
            type="button"
            onClick={() => {
              void refreshSession();
            }}
          >
            change-scope
          </button>
        </div>
      );
    }

    renderWithProviders(<Probe />);
    await waitFor(() => {
      expect(screen.getByTestId('state').textContent).toBe('authenticated:0:idle');
    });

    act(() => {
      screen.getByRole('button', { name: 'update' }).click();
    });
    await putStarted.promise;

    // Trigger scope change while PUT is in flight
    act(() => {
      screen.getByRole('button', { name: 'change-scope' }).click();
    });
    await waitFor(() => {
      expect(screen.getByTestId('state').textContent).toBe('authenticated:1:idle');
    });

    // Old PUT now fails with 500 -> must resolve as 'stale' and NOT surface error into scope 1
    putDeferred.resolve(
      HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'Old failure' }, { status: 500 }),
    );
    const result = await writePromise!;
    expect(result.status).toBe('stale');
  });
});
