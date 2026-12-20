import { MantineProvider } from '@mantine/core';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { SYSTEM_SETTINGS, type MeDto, type SystemSettingsResponse } from '@vpm/shared';
import { http as mswHttp, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterAll, afterEach, beforeAll, describe, it, vi } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import { createDeferred } from '../../../test/helpers/deferred';
import { http } from '../../api/http';
import i18n from '../../i18n';
import { server } from '../../mock/node';
import { queryClient } from '../../queries/query-client';
import { settingsKeys, useGetSettings } from '../../queries/settings';
import { buildAppRoutes } from '../../router';
import { SessionProvider } from '../../session/SessionProvider';
import { useSession } from '../../session/useSession';
import { vpmTheme } from '../../theme/theme';
import type { NumericSettingKey } from './settings-form';

const NUMERIC_KEYS = Object.keys(SYSTEM_SETTINGS).filter(
  (key): key is NumericSettingKey => key !== 'timezone',
);

const ALL_SETTING_KEYS = ['timezone', ...NUMERIC_KEYS] as const;

const EXPECTED_UNITS_VI: Record<NumericSettingKey, string> = {
  bam_don_threshold_seconds: 'giây',
  offline_max_delay_hours: 'giờ',
  eml_retention_months: 'tháng',
  'auth.max_failed_logins': 'lần',
  'auth.lockout_minutes': 'phút',
  'auth.session_idle_minutes': 'phút',
  'auth.session_absolute_hours': 'giờ',
};

const LOADED_SETTINGS: SystemSettingsResponse = {
  timezone: { value: '+07:00', default: '+07:00' },
  bam_don_threshold_seconds: { value: 90, default: 60 },
  offline_max_delay_hours: { value: 12, default: 24 },
  eml_retention_months: { value: 36, default: 24 },
  'auth.max_failed_logins': { value: 7, default: 5 },
  'auth.lockout_minutes': { value: 20, default: 15 },
  'auth.session_idle_minutes': { value: 45, default: 30 },
  'auth.session_absolute_hours': { value: 24, default: 12 },
};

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

function mockDesktop(isDesktop = true) {
  vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
    matches: isDesktop,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => false),
  }));
}

function makeMe(overrides: Partial<MeDto> = {}): MeDto {
  return {
    id: 70,
    username: 'admin.settings',
    full_name: 'Quản trị cấu hình',
    email: 'admin.settings@example.com',
    phone: null,
    locale: 'vi',
    must_change_password: false,
    roles: ['ADMIN'],
    permissions: ['settings.manage'],
    stations: { all: true, ids: [] },
    team_id: null,
    csrf_token: 'csrf-ad04-1',
    ...overrides,
  };
}

function renderSettingsApp(initialEntry = '/cau-hinh') {
  const router = createMemoryRouter(buildAppRoutes(), { initialEntries: [initialEntry] });
  return render(
    <MantineProvider theme={vpmTheme}>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </MantineProvider>,
  );
}

function getSettingRow(key: string): HTMLElement {
  const row = document.querySelector(`[data-setting-key="${key}"]`);
  expectSafe(row instanceof HTMLElement, 'setting row must be rendered');
  return row as HTMLElement;
}

function getSettingInput(key: NumericSettingKey): HTMLInputElement {
  const input = getSettingRow(key).querySelector('input');
  expectSafe(input instanceof HTMLInputElement, 'numeric setting input must be rendered');
  return input as HTMLInputElement;
}

function getSettingDescriptionText(input: HTMLElement): string | null {
  const describedBy = input.getAttribute('aria-describedby');
  if (!describedBy) {
    return null;
  }
  const el = describedBy
    .split(/\s+/)
    .map((id) => document.getElementById(id))
    .find((node) => node?.className.includes('description') || node?.id.endsWith('-description'));
  return el?.textContent ?? null;
}

function getSettingUnitText(key: NumericSettingKey): string | null {
  const row = getSettingRow(key);
  const unitEl = row.querySelector('[data-setting-unit]');
  return unitEl?.textContent ?? null;
}

function getLinkedErrorText(input: HTMLElement): string | null {
  const describedBy = input.getAttribute('aria-describedby');
  if (!describedBy) {
    return null;
  }
  const errorEl = describedBy
    .split(/\s+/)
    .map((id) => document.getElementById(id))
    .find((el) => el?.className.includes('error') || el?.id.endsWith('-error'));
  return errorEl?.textContent ?? null;
}

function hookWrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <SessionProvider>{children}</SessionProvider>
    </QueryClientProvider>
  );
}

describe('useGetSettings (AD-04 — D5)', () => {
  it('09-10 [D5]: does not fetch GET /settings when session lacks settings.manage', async () => {
    let getCount = 0;

    server.use(
      mswHttp.get('*/api/v1/me', () => {
        return HttpResponse.json(makeMe({ permissions: ['audit.view'] }));
      }),
      mswHttp.get('*/api/v1/settings', () => {
        getCount += 1;
        return HttpResponse.json(LOADED_SETTINGS);
      }),
    );

    const { result } = renderHook(
      () => ({
        session: useSession(),
        query: useGetSettings(),
      }),
      { wrapper: hookWrapper },
    );

    await waitFor(() => {
      expectSafe(
        result.current.session.status === 'authenticated' && result.current.session.me !== null,
        'renderHook session must reach authenticated state before asserting hook behavior',
      );
    });

    expectSafe(
      !result.current.session.can('settings.manage'),
      'session must lack settings.manage permission',
    );
    expectSafe(
      result.current.query.fetchStatus === 'idle',
      'hook must stay idle without permission',
    );
    expectSafe(getCount === 0, 'hook must not call GET /settings without settings.manage');
  });

  it('09-10 [D5]: does not fetch GET /settings when must_change_password is true', async () => {
    let getCount = 0;

    server.use(
      mswHttp.get('*/api/v1/me', () => {
        return HttpResponse.json(makeMe({ must_change_password: true }));
      }),
      mswHttp.get('*/api/v1/settings', () => {
        getCount += 1;
        return HttpResponse.json(LOADED_SETTINGS);
      }),
    );

    const { result } = renderHook(
      () => ({
        session: useSession(),
        query: useGetSettings(),
      }),
      { wrapper: hookWrapper },
    );

    await waitFor(() => {
      expectSafe(
        result.current.session.status === 'authenticated' &&
          result.current.session.me?.must_change_password === true,
        'renderHook session must reach authenticated must_change_password state before asserting',
      );
    });

    expectSafe(
      result.current.query.fetchStatus === 'idle',
      'hook must stay idle when must_change_password is true',
    );
    expectSafe(
      getCount === 0,
      'hook must not call GET /settings when must_change_password is true',
    );
  });
});

describe('SettingsPage (AD-04)', () => {
  it('09-10 [D9]: renders all 8 keys with loaded value, exact default line, unit element, read-only timezone, and 0 PUT on open', async () => {
    mockDesktop(true);
    let getCount = 0;
    let putCount = 0;

    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
      mswHttp.get('*/api/v1/settings', () => {
        getCount += 1;
        return HttpResponse.json(LOADED_SETTINGS);
      }),
      mswHttp.put('*/api/v1/settings', () => {
        putCount += 1;
        return HttpResponse.json(LOADED_SETTINGS);
      }),
    );

    renderSettingsApp();

    await waitFor(() => {
      expectSafe(
        document.querySelectorAll('[data-setting-key]').length === 8,
        'all 8 setting rows must render',
      );
    });

    const renderedKeys = Array.from(document.querySelectorAll('[data-setting-key]')).map(
      (el) => el.getAttribute('data-setting-key') ?? '',
    );
    expectExactIdSet(renderedKeys, [...ALL_SETTING_KEYS], 'rendered setting keys', {
      ordered: true,
    });

    for (const key of NUMERIC_KEYS) {
      const input = getSettingInput(key);
      expectSafe(
        input.value === String(LOADED_SETTINGS[key].value),
        'input must show loaded value instead of default',
      );
      expectSafe(
        input.value !== String(LOADED_SETTINGS[key].default),
        'fixture must distinguish value from default for every numeric key',
      );
      const expectedUnit = EXPECTED_UNITS_VI[key];
      const expectedDefaultLine = i18n.t('settings:defaultValue', {
        value: LOADED_SETTINGS[key].default,
        unit: expectedUnit,
      });
      expectSafe(
        getSettingDescriptionText(input) === expectedDefaultLine,
        'default line must exactly match formatted default and unit',
      );
      expectSafe(
        getSettingUnitText(key) === expectedUnit,
        'unit element beside input must match setting unit',
      );
    }

    const timezoneRow = getSettingRow('timezone');
    const timezoneInput = timezoneRow.querySelector('input');
    expectSafe(
      timezoneRow.querySelector('input:not([readonly]):not([disabled])') === null,
      'timezone must be read-only without editable input',
    );
    expectSafe(
      timezoneInput instanceof HTMLInputElement && timezoneInput.value === '+07:00',
      'timezone row must display current timezone value',
    );

    const saveBtn = screen.getByRole('button', { name: i18n.t('settings:save') });
    expectSafe((saveBtn as HTMLButtonElement).disabled, 'save button must be disabled when clean');
    expectSafe(getCount === 1, 'opening screen must issue one GET /settings');
    expectSafe(putCount === 0, 'opening screen must issue zero PUT /settings');
  });

  it('09-10 [D5]: route denies access with NoAccessPage and does not fetch GET /settings without settings.manage', async () => {
    mockDesktop(true);
    let getCount = 0;

    server.use(
      mswHttp.get('*/api/v1/me', () => {
        return HttpResponse.json(makeMe({ permissions: ['audit.view'] }));
      }),
      mswHttp.get('*/api/v1/settings', () => {
        getCount += 1;
        return HttpResponse.json(LOADED_SETTINGS);
      }),
    );

    renderSettingsApp();

    await waitFor(() => {
      expectSafe(
        screen.queryByRole('heading', { name: i18n.t('common:noAccess.title') }) !== null,
        'NoAccessPage heading must render when settings.manage is missing',
      );
    });
    expectSafe(
      screen.queryByText(i18n.t('common:noAccess.description')) !== null,
      'NoAccessPage description must render when settings.manage is missing',
    );
    expectSafe(
      screen.queryByRole('heading', { name: i18n.t('settings:title') }) === null,
      'settings heading must not render without permission',
    );
    expectSafe(getCount === 0, 'must not call GET /settings without settings.manage');
  });

  it('D1: ignores stale cache on remount, waits for post-mount GET, and renders fresh value with clean save button', async () => {
    mockDesktop(true);
    const cacheKey = settingsKeys.getSettings(70);
    queryClient.setQueryData(cacheKey, LOADED_SETTINGS);
    const freshGetDeferred = createDeferred<Response>();

    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
      mswHttp.get('*/api/v1/settings', () => freshGetDeferred.promise),
    );

    renderSettingsApp();

    await waitFor(() => {
      expectSafe(
        document.querySelector('[data-testid="loading-skeleton-row"]') !== null,
        'remount must show LoadingState instead of stale cached values',
      );
    });
    expectSafe(
      document.querySelectorAll('[data-setting-key]').length === 0,
      'stale cached inputs must not render before post-mount GET completes',
    );

    const freshSettings: SystemSettingsResponse = {
      ...LOADED_SETTINGS,
      bam_don_threshold_seconds: { value: 120, default: 60 },
    };
    act(() => {
      freshGetDeferred.resolve(HttpResponse.json(freshSettings));
    });

    await waitFor(() => {
      expectSafe(
        document.querySelectorAll('[data-setting-key]').length === 8,
        'settings form must render once post-mount GET completes',
      );
    });

    expectSafe(
      getSettingInput('bam_don_threshold_seconds').value === '120',
      'input must display fresh post-mount GET value instead of stale cache 90',
    );
    const saveBtn = screen.getByRole('button', { name: i18n.t('settings:save') });
    expectSafe(
      (saveBtn as HTMLButtonElement).disabled,
      'save button must be disabled after fresh post-mount GET initializes draft',
    );
  });

  it('D1: shows ErrorState with retry when post-mount GET fails even if cache already holds data', async () => {
    mockDesktop(true);
    const cacheKey = settingsKeys.getSettings(70);
    queryClient.setQueryData(cacheKey, LOADED_SETTINGS);

    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
      mswHttp.get('*/api/v1/settings', () =>
        HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'boom' }, { status: 500 }),
      ),
    );

    renderSettingsApp();

    await waitFor(() => {
      expectSafe(
        screen.queryByRole('alert') !== null,
        'ErrorState must appear when post-mount GET fails despite cached data',
      );
    });
    expectSafe(
      document.querySelectorAll('[data-setting-key]').length === 0,
      'stale cached form must not render when post-mount GET fails',
    );
  });

  it('09-11 & D2: sends single flat key for bam_don_threshold_seconds and auth.lockout_minutes separately, locks save for 090 / padded 090 / reverted value', async () => {
    mockDesktop(true);
    const putBodies: Array<Record<string, unknown>> = [];

    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
      mswHttp.get('*/api/v1/settings', () => HttpResponse.json(LOADED_SETTINGS)),
      mswHttp.put('*/api/v1/settings', async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        putBodies.push(body);
        const next: SystemSettingsResponse = structuredClone(LOADED_SETTINGS);
        for (const [k, v] of Object.entries(body)) {
          if (k in next && k !== 'timezone') {
            next[k as NumericSettingKey] = {
              value: v as number,
              default: next[k as NumericSettingKey].default,
            };
          }
        }
        return HttpResponse.json(next);
      }),
    );

    renderSettingsApp();

    await waitFor(() => {
      expectSafe(
        document.querySelectorAll('[data-setting-key]').length === 8,
        'settings form must load',
      );
    });

    const bamDonInput = getSettingInput('bam_don_threshold_seconds');
    const saveBtn = screen.getByRole('button', { name: i18n.t('settings:save') });

    fireEvent.change(bamDonInput, { target: { value: '090' } });
    expectSafe(
      (saveBtn as HTMLButtonElement).disabled,
      'save button must stay disabled for numerically equal 090',
    );
    fireEvent.change(bamDonInput, { target: { value: ' 090 ' } });
    expectSafe(
      (saveBtn as HTMLButtonElement).disabled,
      'save button must stay disabled for padded 090',
    );

    fireEvent.change(bamDonInput, { target: { value: ' 120 ' } });
    expectSafe(!(saveBtn as HTMLButtonElement).disabled, 'save button must enable after edit');
    fireEvent.change(bamDonInput, { target: { value: '90' } });
    expectSafe(
      (saveBtn as HTMLButtonElement).disabled,
      'save button must disable when reverted to loaded value',
    );

    fireEvent.change(bamDonInput, { target: { value: ' 120 ' } });
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expectSafe(putBodies.length === 1, 'first save must send exactly one PUT');
    });
    expectExactIdSet(
      Object.keys(putBodies[0]!),
      ['bam_don_threshold_seconds'],
      'first PUT body keys must be bam_don_threshold_seconds only',
    );
    expectSafe(
      putBodies[0]!['bam_don_threshold_seconds'] === 120,
      'first PUT body must send trimmed numeric 120',
    );
    await waitFor(() => {
      expectSafe(
        screen.queryByText(i18n.t('settings:saved')) !== null,
        'saved confirmation must appear after PUT succeeds',
      );
    });

    const lockoutInput = getSettingInput('auth.lockout_minutes');
    fireEvent.change(lockoutInput, { target: { value: '25' } });
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expectSafe(putBodies.length === 2, 'second save must send one PUT');
    });
    expectExactIdSet(
      Object.keys(putBodies[1]!),
      ['auth.lockout_minutes'],
      'second PUT body keys must be flat auth.lockout_minutes only',
    );
    expectSafe(
      putBodies[1]!['auth.lockout_minutes'] === 25,
      'second PUT body must carry numeric 25',
    );
    expectSafe(
      !Object.prototype.hasOwnProperty.call(putBodies[1], 'auth'),
      'PUT body must not nest auth object',
    );
  });

  it('09-11 [D6]: blocks repeated form submit during pending PUT, rebuilds draft from PUT response, ignores applied background GET, and keeps draft on 429 LOCK_TIMEOUT', async () => {
    mockDesktop(true);
    let getCount = 0;
    let putCount = 0;
    const putDeferred = createDeferred<Response>();
    const bgGetDeferred = createDeferred<Response>();

    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
      mswHttp.get('*/api/v1/settings', () => {
        getCount += 1;
        if (getCount === 1) {
          return HttpResponse.json(LOADED_SETTINGS);
        }
        return bgGetDeferred.promise;
      }),
      mswHttp.put('*/api/v1/settings', () => {
        putCount += 1;
        if (putCount === 1) {
          return putDeferred.promise;
        }
        return HttpResponse.json(
          { code: 'RATE_LIMITED', message: 'locked', details: { reason: 'LOCK_TIMEOUT' } },
          { status: 429 },
        );
      }),
    );

    renderSettingsApp();

    await waitFor(() => {
      expectSafe(
        document.querySelectorAll('[data-setting-key]').length === 8,
        'settings form must load',
      );
    });

    const input = getSettingInput('auth.lockout_minutes');
    const saveBtn = screen.getByRole('button', { name: i18n.t('settings:save') });
    const form = input.closest('form');
    expectSafe(form instanceof HTMLFormElement, 'settings inputs must sit inside a form');

    fireEvent.change(input, { target: { value: '25' } });
    fireEvent.submit(form!);
    fireEvent.submit(form!);

    await waitFor(() => {
      expectSafe(putCount === 1, 'repeated submit while pending must initiate only one PUT');
    });

    // PUT returns a DIFFERENT value (28) than typed draft (25) to prove rebuild from PUT response
    const updatedFromPut: SystemSettingsResponse = {
      ...LOADED_SETTINGS,
      'auth.lockout_minutes': { value: 28, default: 15 },
    };
    act(() => {
      putDeferred.resolve(HttpResponse.json(updatedFromPut));
    });

    await waitFor(() => {
      expectSafe(
        screen.queryByText(i18n.t('settings:saved')) !== null,
        'saved banner must show after PUT resolves',
      );
    });
    expectSafe(putCount === 1, 'total PUT count after first save finishes must remain exactly 1');
    expectSafe(
      input.value === '28',
      'draft must rebuild from PUT response value 28 rather than keeping typed 25',
    );

    // Wait for invalidated background GET to start, capture dataUpdatedAt, edit draft to 30, then resolve background GET with 99
    const cacheKey = settingsKeys.getSettings(70);
    const updatedAtBeforeBg = queryClient.getQueryState(cacheKey)?.dataUpdatedAt ?? 0;
    fireEvent.change(input, { target: { value: '30' } });

    act(() => {
      bgGetDeferred.resolve(
        HttpResponse.json({
          ...LOADED_SETTINGS,
          'auth.lockout_minutes': { value: 99, default: 15 },
        }),
      );
    });

    await waitFor(() => {
      const currentUpdatedAt = queryClient.getQueryState(cacheKey)?.dataUpdatedAt ?? 0;
      expectSafe(
        currentUpdatedAt > updatedAtBeforeBg,
        'background GET must finish applying to query cache before asserting draft',
      );
    });
    expectSafe(
      input.value === '30',
      'background GET applied to cache must not overwrite user draft 30',
    );

    // Second PUT fails with 429 LOCK_TIMEOUT -> exact translated error, draft preserved, button re-enabled, total PUT = 2
    fireEvent.click(saveBtn);
    await waitFor(() => {
      const alert = screen.queryByRole('alert');
      expectSafe(
        alert !== null && (alert.textContent ?? '').includes(i18n.t('errors:LOCK_TIMEOUT')),
        'error alert must show translated LOCK_TIMEOUT message',
      );
    });
    expectSafe(input.value === '30', 'draft must remain intact on PUT failure');
    expectSafe(
      !(saveBtn as HTMLButtonElement).disabled,
      'save button must re-enable after PUT failure',
    );
    expectSafe(putCount === 2, 'failed PUT must not automatically retry');
  });

  it('09-12 [D8]: blocks save when one field is invalid alongside a valid edit, reporting exact range error only on invalid field', async () => {
    mockDesktop(true);
    let putCount = 0;

    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
      mswHttp.get('*/api/v1/settings', () => HttpResponse.json(LOADED_SETTINGS)),
      mswHttp.put('*/api/v1/settings', () => {
        putCount += 1;
        return HttpResponse.json(LOADED_SETTINGS);
      }),
    );

    renderSettingsApp();

    await waitFor(() => {
      expectSafe(
        document.querySelectorAll('[data-setting-key]').length === 8,
        'settings form must load',
      );
    });

    const bamDonInput = getSettingInput('bam_don_threshold_seconds');
    const maxFailedInput = getSettingInput('auth.max_failed_logins');
    const saveBtn = screen.getByRole('button', { name: i18n.t('settings:save') });

    const maxFailedSchema = SYSTEM_SETTINGS['auth.max_failed_logins'].schema;
    const min = maxFailedSchema.minValue;
    const max = maxFailedSchema.maxValue;
    expectSafe(min !== null && max !== null, 'schema must define numeric min/max bounds');

    // One valid edit + one invalid out-of-range field derived from schema
    fireEvent.change(bamDonInput, { target: { value: '120' } });
    fireEvent.change(maxFailedInput, { target: { value: String(min! - 1) } });
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expectSafe(
        getLinkedErrorText(maxFailedInput) ===
          i18n.t('settings:validation.range', { min: min!, max: max! }),
        'out-of-range max_failed_logins must show exact schema min/max range error',
      );
    });
    const erroredKeys = NUMERIC_KEYS.filter(
      (key) => getLinkedErrorText(getSettingInput(key)) !== null,
    );
    expectExactIdSet(
      erroredKeys,
      ['auth.max_failed_logins'],
      'error set must contain only the single invalid key',
    );
    expectSafe(putCount === 0, 'invalid draft mixed with valid edit must send zero PUT requests');
  });

  it('switches labels, default line, and units between vi and en', async () => {
    mockDesktop(true);

    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
      mswHttp.get('*/api/v1/settings', () => HttpResponse.json(LOADED_SETTINGS)),
    );

    renderSettingsApp();

    await waitFor(() => {
      expectSafe(
        document.querySelectorAll('[data-setting-key]').length === 8,
        'settings form must load',
      );
    });

    await act(async () => {
      await i18n.changeLanguage('en');
    });

    expectSafe(
      screen.queryByRole('heading', { name: 'System settings' }) !== null,
      'english heading must render after language switch',
    );
    expectSafe(
      getSettingDescriptionText(getSettingInput('bam_don_threshold_seconds')) ===
        'Default: 60 seconds',
      'english default value and unit must render exactly after language switch',
    );
    expectSafe(
      getSettingUnitText('bam_don_threshold_seconds') === 'seconds',
      'english unit beside input must render after language switch',
    );
  });
});
