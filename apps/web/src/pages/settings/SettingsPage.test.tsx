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
import { expectK7Invalidated, expectK7Untouched, seedK7Cache } from '../../../test/helpers/k7';
import { http } from '../../api/http';
import i18n from '../../i18n';
import { server } from '../../mock/node';
import { auditKeys } from '../../queries/audit';
import { queryClient } from '../../queries/query-client';
import { settingsKeys, useGetSettings, useUpdateSettings } from '../../queries/settings';
import { buildAppRoutes } from '../../router';
import { SessionProvider, type SessionContextValue } from '../../session/SessionProvider';
import { useSession } from '../../session/useSession';
import { vpmTheme } from '../../theme/theme';
import type { NumericSettingKey } from './settings-form';
import { SettingsPage } from './SettingsPage';

const NUMERIC_KEYS = Object.keys(SYSTEM_SETTINGS).filter(
  (key): key is NumericSettingKey => key !== 'timezone',
);

const ALL_SETTING_KEYS = [
  'timezone',
  ...NUMERIC_KEYS.filter((key) => !key.startsWith('auth.')),
  ...NUMERIC_KEYS.filter((key) => key.startsWith('auth.')),
] as const;

const EXPECTED_UNITS_VI: Record<NumericSettingKey, string> = {
  bam_don_threshold_seconds: 'giây',
  offline_max_delay_hours: 'giờ',
  eml_retention_months: 'tháng',
  'auth.max_failed_logins': 'lần',
  'auth.lockout_minutes': 'phút',
  'auth.session_idle_minutes': 'phút',
  'auth.session_absolute_hours': 'giờ',
  'email.queue_wait_minutes': 'phút',
  'email.queue_max_waiting': 'thư',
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
  'email.queue_wait_minutes': { value: 20, default: 15 },
  'email.queue_max_waiting': { value: 5, default: 10 },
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
      <MantineProvider theme={vpmTheme}>
        <SessionProvider>{children}</SessionProvider>
      </MantineProvider>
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
  it('09-10 [D9]: renders all 10 keys with loaded value, exact default line, unit element, read-only timezone, and 0 PUT on open', async () => {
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
        document.querySelectorAll('[data-setting-key]').length === 10,
        'all 10 setting rows must render',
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
    expectSafe(
      timezoneInput instanceof HTMLInputElement &&
        getSettingDescriptionText(timezoneInput) ===
          i18n.t('settings:timezoneDefault', { value: SYSTEM_SETTINGS.timezone.default }),
      'timezone row must display formatted default matching SYSTEM_SETTINGS.timezone.default',
    );
    expectSafe(
      screen.getByTestId('timezone-readonly-note').textContent ===
        i18n.t('settings:timezoneReadOnly'),
      'timezone row must display read-only notice',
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

    let putCount = 0;
    const getStarted = createDeferred<void>();
    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
      mswHttp.get('*/api/v1/settings', () => {
        getStarted.resolve();
        return freshGetDeferred.promise;
      }),
      mswHttp.put('*/api/v1/settings', () => {
        putCount += 1;
        return HttpResponse.json(LOADED_SETTINGS);
      }),
    );

    renderSettingsApp();
    await getStarted.promise;

    await waitFor(() => {
      expectSafe(
        document.querySelector('[data-testid="loading-skeleton-row"]') !== null,
        'remount must show LoadingState instead of stale cached values',
      );
    });
    expectSafe(
      document.querySelector('form, [data-setting-key]') === null &&
        screen.queryByRole('button', { name: i18n.t('settings:save') }) === null &&
        putCount === 0,
      'pending initial settings GET must expose no form or save button and send zero PUTs',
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
        document.querySelectorAll('[data-setting-key]').length === 10,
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
        document.querySelectorAll('[data-setting-key]').length === 10,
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
        document.querySelectorAll('[data-setting-key]').length === 10,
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
        document.querySelectorAll('[data-setting-key]').length === 10,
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
        document.querySelectorAll('[data-setting-key]').length === 10,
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
    const timezoneInput = getSettingRow('timezone').querySelector('input');
    expectSafe(
      timezoneInput instanceof HTMLInputElement &&
        getSettingDescriptionText(timezoneInput) === 'Default: +07:00',
      'english timezone default must render after language switch',
    );
  });

  it('T01-14: warns below the retention time that a shorter time deletes files, in vi and en, and keeps every default line', async () => {
    mockDesktop(true);
    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
      mswHttp.get('*/api/v1/settings', () => HttpResponse.json(LOADED_SETTINGS)),
    );
    renderSettingsApp();
    await waitFor(() => {
      expectSafe(
        document.querySelectorAll('[data-setting-key]').length === 10,
        'settings form must load',
      );
    });

    const expected = {
      vi: {
        warning:
          'Nếu giảm thời hạn lưu, thư gốc quá hạn sẽ bị xóa ở lượt dọn tiếp theo và không thể khôi phục.',
        defaults: [
          'bam_don_threshold_seconds=Mặc định: 60 giây',
          'offline_max_delay_hours=Mặc định: 24 giờ',
          'eml_retention_months=Mặc định: 24 tháng',
          'auth.max_failed_logins=Mặc định: 5 lần',
          'auth.lockout_minutes=Mặc định: 15 phút',
          'auth.session_idle_minutes=Mặc định: 30 phút',
          'auth.session_absolute_hours=Mặc định: 12 giờ',
          'email.queue_wait_minutes=Mặc định: 15 phút',
          'email.queue_max_waiting=Mặc định: 10 thư',
        ],
      },
      en: {
        warning:
          'If you shorten this period, expired original emails will be permanently deleted during the next cleanup.',
        defaults: [
          'bam_don_threshold_seconds=Default: 60 seconds',
          'offline_max_delay_hours=Default: 24 hours',
          'eml_retention_months=Default: 24 months',
          'auth.max_failed_logins=Default: 5 times',
          'auth.lockout_minutes=Default: 15 minutes',
          'auth.session_idle_minutes=Default: 30 minutes',
          'auth.session_absolute_hours=Default: 12 hours',
          'email.queue_wait_minutes=Default: 15 minutes',
          'email.queue_max_waiting=Default: 10 emails',
        ],
      },
    };
    for (const locale of ['vi', 'en'] as const) {
      await act(async () => {
        await i18n.changeLanguage(locale);
      });
      const notes = screen.queryAllByTestId('eml-retention-note');
      expectSafe(
        notes.length === 1 &&
          getSettingRow('eml_retention_months').contains(notes[0]!) &&
          notes[0]!.textContent === expected[locale].warning,
        'the warning must show once, in the row of the retention time',
      );
      const position = getSettingInput('eml_retention_months').compareDocumentPosition(notes[0]!);
      expectSafe(
        (position & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
        'the warning must come after the input',
      );
      expectExactIdSet(
        NUMERIC_KEYS.map(
          (key) => `${key}=${getSettingDescriptionText(getSettingInput(key)) ?? ''}`,
        ),
        expected[locale].defaults,
        'default lines',
        { ordered: true },
      );
    }
  });

  it('T03-12: saves email.queue_wait_minutes and email.queue_max_waiting as flat dotted keys', async () => {
    mockDesktop(true);
    const putBodies: Array<Record<string, unknown>> = [];
    let currentSettings: SystemSettingsResponse = { ...LOADED_SETTINGS };

    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
      mswHttp.get('*/api/v1/settings', () => HttpResponse.json(currentSettings)),
      mswHttp.put('*/api/v1/settings', async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        putBodies.push(body);
        currentSettings = {
          ...currentSettings,
          ...(typeof body['email.queue_wait_minutes'] === 'number'
            ? {
                'email.queue_wait_minutes': {
                  value: body['email.queue_wait_minutes'],
                  default: 15,
                },
              }
            : {}),
          ...(typeof body['email.queue_max_waiting'] === 'number'
            ? {
                'email.queue_max_waiting': {
                  value: body['email.queue_max_waiting'],
                  default: 10,
                },
              }
            : {}),
        };
        return HttpResponse.json(currentSettings);
      }),
    );

    renderSettingsApp();
    await waitFor(() => {
      expectSafe(
        document.querySelectorAll('[data-setting-key]').length === 10,
        'all 10 setting rows must render',
      );
    });

    const saveButton = () =>
      screen.getByRole<HTMLButtonElement>('button', { name: i18n.t('settings:save') });

    fireEvent.change(getSettingInput('email.queue_wait_minutes'), { target: { value: '25' } });
    fireEvent.change(getSettingInput('email.queue_max_waiting'), { target: { value: '8' } });
    fireEvent.click(saveButton());

    await waitFor(() => {
      expectSafe(putBodies.length === 1, 'must send one PUT /settings request');
    });
    expectExactIdSet(
      Object.keys(putBodies[0]!),
      ['email.queue_wait_minutes', 'email.queue_max_waiting'],
      'PUT body keys for queue alert settings',
    );
    expectSafe(
      putBodies[0]!['email.queue_wait_minutes'] === 25 &&
        putBodies[0]!['email.queue_max_waiting'] === 8,
      'PUT body must carry exact saved values for queue alert settings',
    );
    await waitFor(() => {
      expectSafe(
        getSettingInput('email.queue_wait_minutes').value === '25' &&
          getSettingInput('email.queue_max_waiting').value === '8' &&
          saveButton().disabled,
        'saved queue alert values must populate form and reset dirty state',
      );
    });
  });

  it('09-13 [Sol 6]: 429 LOCK_TIMEOUT re-translates between vi and en while keeping all edited fields intact and 0 auto-retries', async () => {
    mockDesktop(true);
    let putCount = 0;

    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
      mswHttp.get('*/api/v1/settings', () => HttpResponse.json(LOADED_SETTINGS)),
      mswHttp.put('*/api/v1/settings', () => {
        putCount += 1;
        return HttpResponse.json(
          { code: 'RATE_LIMITED', message: 'locked', details: { reason: 'LOCK_TIMEOUT' } },
          { status: 429 },
        );
      }),
    );

    renderSettingsApp();

    await waitFor(() => {
      expectSafe(
        document.querySelectorAll('[data-setting-key]').length === 10,
        'settings form must load',
      );
    });

    const bamDonInput = getSettingInput('bam_don_threshold_seconds');
    const lockoutInput = getSettingInput('auth.lockout_minutes');
    const saveBtn = screen.getByRole<HTMLButtonElement>('button', {
      name: i18n.t('settings:save'),
    });

    fireEvent.change(bamDonInput, { target: { value: '125' } });
    fireEvent.change(lockoutInput, { target: { value: '35' } });
    fireEvent.click(saveBtn);

    await waitFor(() => {
      const alert = screen.queryByRole('alert');
      expectSafe(
        alert !== null && (alert.textContent ?? '').includes(i18n.t('errors:LOCK_TIMEOUT')),
        'vietnamese LOCK_TIMEOUT error must appear on 429',
      );
    });

    await act(async () => {
      await i18n.changeLanguage('en');
    });

    const alertEn = screen.queryByRole('alert');
    expectSafe(
      alertEn !== null && (alertEn.textContent ?? '').includes(i18n.t('errors:LOCK_TIMEOUT')),
      'LOCK_TIMEOUT alert must switch to english on language change',
    );
    expectSafe(
      bamDonInput.value === '125' && lockoutInput.value === '35',
      'all edited settings fields must remain intact after 429 and language switch',
    );
    expectSafe(!saveBtn.disabled, 'save button must remain enabled after 429');
    expectSafe(putCount === 1, '429 LOCK_TIMEOUT must send exactly one PUT with zero auto-retries');
  });

  for (const source of ['missing', 'errored']) {
    it(`09-14 [Sol 3]: blocks submit with 0 PUT when live K7 settings query state is ${source}`, async () => {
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
          document.querySelectorAll('[data-setting-key]').length === 10,
          'settings form must load',
        );
      });

      const bamDonInput = getSettingInput('bam_don_threshold_seconds');
      fireEvent.change(bamDonInput, { target: { value: '120' } });

      const requestSpy = vi.spyOn(http, 'request');

      const key = settingsKeys.getSettings(70);
      if (source === 'missing') {
        queryClient.removeQueries({ queryKey: key, exact: true });
      } else {
        server.use(
          mswHttp.get('*/api/v1/settings', () =>
            HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'fail' }, { status: 500 }),
          ),
        );
        await act(async () => {
          await queryClient.refetchQueries({ queryKey: key, exact: true });
        });
        const state = queryClient.getQueryState(key);
        expectSafe(
          state?.status === 'error' && state.data !== undefined,
          'failed settings refetch must retain the previously loaded data',
        );
      }
      const form = bamDonInput.closest('form');
      expectSafe(form instanceof HTMLFormElement, 'settings form must exist');
      fireEvent.submit(form as HTMLFormElement);
      await act(async () => {
        await Promise.resolve();
      });

      const putSpyCalls = requestSpy.mock.calls.filter(
        ([method, path]) => method === 'PUT' && path === '/settings',
      );
      expectSafe(
        putCount === 0 && putSpyCalls.length === 0,
        'submit without ready K7 settings query state must send 0 PUT',
      );
      expectSafe(
        getSettingInput('bam_don_threshold_seconds').value === '120',
        'draft must remain intact when submit is blocked',
      );
    });
  }

  it('09-14 [09-S4]: PUT succeeds after leaving screen in same scope, invalidates settings and audit caches, and re-entry triggers fresh GET', async () => {
    mockDesktop(true);
    let getCount = 0;
    const putDeferred = createDeferred<Response>();

    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
      mswHttp.get('*/api/v1/settings', () => {
        getCount += 1;
        return HttpResponse.json({
          ...LOADED_SETTINGS,
          bam_don_threshold_seconds: { value: getCount === 1 ? 90 : 120, default: 60 },
        });
      }),
      mswHttp.put('*/api/v1/settings', () => putDeferred.promise),
    );

    const view = render(
      <MantineProvider theme={vpmTheme}>
        <QueryClientProvider client={queryClient}>
          <SessionProvider>
            <SettingsPage />
          </SessionProvider>
        </QueryClientProvider>
      </MantineProvider>,
    );

    await waitFor(() => {
      expectSafe(
        document.querySelectorAll('[data-setting-key]').length === 10,
        'settings form must load before editing',
      );
    });

    const seededKeys = seedK7Cache(queryClient, 70);
    const auditKey = auditKeys.listAudit(70, { page: 1, page_size: 50 });
    const unrelatedKeys = seededKeys.filter((key) => key[0] !== 'audit');

    fireEvent.change(getSettingInput('bam_don_threshold_seconds'), { target: { value: '120' } });
    fireEvent.click(screen.getByRole('button', { name: i18n.t('settings:save') }));

    // Leave screen while PUT is still pending in the same session scope
    view.rerender(
      <MantineProvider theme={vpmTheme}>
        <QueryClientProvider client={queryClient}>
          <SessionProvider>
            <div data-testid="other-screen" />
          </SessionProvider>
        </QueryClientProvider>
      </MantineProvider>,
    );

    expectSafe(
      document.querySelector('[data-testid="other-screen"]') !== null,
      'must navigate away while PUT is pending',
    );

    await act(async () => {
      putDeferred.resolve(
        HttpResponse.json({
          ...LOADED_SETTINGS,
          bam_don_threshold_seconds: { value: 120, default: 60 },
        }),
      );
      await Promise.resolve();
    });

    await waitFor(() => {
      expectK7Invalidated(
        queryClient,
        [settingsKeys.getSettings(70), auditKey],
        'settings and audit caches must be invalidated after PUT succeeds off-screen',
      );
    });
    expectK7Untouched(
      queryClient,
      unrelatedKeys,
      'unrelated K7 caches must remain untouched after settings PUT',
    );

    // Re-enter SettingsPage in the same scope -> observes a new GET /settings and fresh value 120
    view.rerender(
      <MantineProvider theme={vpmTheme}>
        <QueryClientProvider client={queryClient}>
          <SessionProvider>
            <SettingsPage />
          </SessionProvider>
        </QueryClientProvider>
      </MantineProvider>,
    );

    await waitFor(() => {
      expectSafe(
        getCount === 2 &&
          document.querySelectorAll('[data-setting-key]').length === 10 &&
          getSettingInput('bam_don_threshold_seconds').value === '120',
        're-entering SettingsPage after off-screen PUT must trigger fresh GET and display 120',
      );
    });
  });

  it('09-14 [09-S4]: distinguishes saved status from reload failure after PUT and retries GET without repeating PUT', async () => {
    mockDesktop(true);
    let getCount = 0;
    let putCount = 0;

    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
      mswHttp.get('*/api/v1/settings', () => {
        getCount += 1;
        if (getCount === 2) {
          return HttpResponse.json(
            { code: 'INTERNAL_ERROR', message: 'reload fail' },
            { status: 500 },
          );
        }
        return HttpResponse.json({
          ...LOADED_SETTINGS,
          bam_don_threshold_seconds: { value: getCount === 1 ? 90 : 120, default: 60 },
        });
      }),
      mswHttp.put('*/api/v1/settings', () => {
        putCount += 1;
        return HttpResponse.json({
          ...LOADED_SETTINGS,
          bam_don_threshold_seconds: { value: 120, default: 60 },
        });
      }),
    );

    renderSettingsApp();

    await waitFor(() => {
      expectSafe(
        document.querySelectorAll('[data-setting-key]').length === 10,
        'settings form must load',
      );
    });

    fireEvent.change(getSettingInput('bam_don_threshold_seconds'), { target: { value: '120' } });
    fireEvent.click(screen.getByRole('button', { name: i18n.t('settings:save') }));

    await waitFor(() => {
      expectSafe(
        screen.queryByRole('status') !== null &&
          document.querySelector('[data-testid="settings-reload-error"]') !== null,
        'both saved status and reload error banner must appear when post-save GET fails',
      );
    });
    expectSafe(putCount === 1, 'failed post-save GET must not repeat PUT');

    const retryBtn = document.querySelector('[data-testid="settings-reload-error"] button');
    expectSafe(
      retryBtn instanceof HTMLButtonElement,
      'reload error banner must include retry button',
    );
    fireEvent.click(retryBtn as HTMLButtonElement);

    await waitFor(() => {
      expectSafe(
        getCount === 3 && document.querySelector('[data-testid="settings-reload-error"]') === null,
        'retry must refetch GET /settings and clear reload error on success',
      );
    });
    expectSafe(putCount === 1, 'retrying GET after save must never resend PUT');
  });

  it('09-14 [Sol 2 pre-HTTP]: queued updateSettings with old expectedScope sends 0 PUT after scope change for same userId', async () => {
    let allowAudit = true;
    let putCount = 0;

    server.use(
      mswHttp.get('*/api/v1/me', () =>
        HttpResponse.json(
          makeMe({
            id: 70,
            permissions: allowAudit ? ['settings.manage', 'audit.view'] : ['settings.manage'],
          }),
        ),
      ),
      mswHttp.put('*/api/v1/settings', () => {
        putCount += 1;
        return HttpResponse.json(LOADED_SETTINGS);
      }),
    );

    let capturedSession: SessionContextValue | null = null;
    const { result } = renderHook(
      () => {
        const session = useSession();
        capturedSession = session;
        const mutation = useUpdateSettings();
        return { session, mutation };
      },
      { wrapper: hookWrapper },
    );

    await waitFor(() => {
      expectSafe(
        result.current.session.status === 'authenticated' &&
          result.current.session.can('settings.manage'),
        'session must authenticate with settings.manage before capturing scope',
      );
    });

    const staleExpectedScope = result.current.session.getScopeGeneration();
    const staleMutateAsync = result.current.mutation.mutateAsync;

    allowAudit = false;
    await act(async () => {
      await capturedSession!.refreshSession();
    });

    const { session } = result.current;
    expectSafe(
      session.me?.id === 70 &&
        session.getScopeGeneration() > staleExpectedScope &&
        session.can('settings.manage') &&
        !session.isRevalidating &&
        !session.isLoggingOut,
      'scope must advance while the same user remains authorized to write',
    );
    const outcome = await staleMutateAsync({
      patch: { bam_don_threshold_seconds: 120 },
      expectedScope: staleExpectedScope,
    });

    expectSafe(putCount === 0, 'stale scope guard must block PUT before HTTP is sent');
    expectSafe(
      outcome.status === 'stale',
      'queued mutation released after scope change must return stale',
    );
  });

  it('09-14 [09-S4 late success]: revoking settings.manage for same userId after PUT arrives discards 200 without touching new scope cache', async () => {
    let allowSettings = true;
    const putArrived = createDeferred<void>();
    const putDeferred = createDeferred<Response>();

    server.use(
      mswHttp.get('*/api/v1/me', () =>
        HttpResponse.json(
          makeMe({
            id: 70,
            permissions: allowSettings ? ['settings.manage', 'audit.view'] : ['audit.view'],
          }),
        ),
      ),
      mswHttp.put('*/api/v1/settings', () => {
        putArrived.resolve();
        return putDeferred.promise;
      }),
    );

    let capturedSession: SessionContextValue | null = null;
    const { result } = renderHook(
      () => {
        const session = useSession();
        capturedSession = session;
        const mutation = useUpdateSettings();
        return { session, mutation };
      },
      { wrapper: hookWrapper },
    );

    await waitFor(() => {
      expectSafe(
        result.current.session.status === 'authenticated' &&
          result.current.session.can('settings.manage'),
        'session must authenticate with settings.manage before PUT starts',
      );
    });

    const scopeBefore = result.current.session.scopeSeq;
    const expectedScope = result.current.session.getScopeGeneration();
    let mutationOutcome: unknown = null;
    const putPromise = result.current.mutation
      .mutateAsync({ patch: { bam_don_threshold_seconds: 120 }, expectedScope })
      .then((res) => {
        mutationOutcome = res;
      });

    // Wait until MSW confirms PUT reached server before revoking permission
    await putArrived.promise;

    allowSettings = false;
    await act(async () => {
      await capturedSession!.refreshSession();
    });

    await waitFor(() => {
      expectSafe(
        result.current.session.scopeSeq > scopeBefore &&
          !result.current.session.can('settings.manage'),
        'revoking settings.manage for same userId must increment scopeSeq',
      );
    });

    const newScopeAuditKey = auditKeys.listAudit(70, { page: 1, page_size: 50 });
    const newScopeSettingsKey = settingsKeys.getSettings(70);
    queryClient.setQueryData(newScopeAuditKey, { seeded: 'new-scope' });
    const freshSettings = {
      ...LOADED_SETTINGS,
      bam_don_threshold_seconds: { value: 135, default: 60 },
    };
    queryClient.setQueryData(newScopeSettingsKey, freshSettings);
    const freshAudit = queryClient.getQueryData(newScopeAuditKey);
    const cancel = vi.spyOn(queryClient, 'cancelQueries');

    await act(async () => {
      putDeferred.resolve(
        HttpResponse.json({
          ...LOADED_SETTINGS,
          bam_don_threshold_seconds: { value: 120, default: 60 },
        }),
      );
      await putPromise;
    });

    expectSafe(
      typeof mutationOutcome === 'object' &&
        mutationOutcome !== null &&
        'status' in mutationOutcome &&
        (mutationOutcome as { status: string }).status === 'stale',
      'stale PUT resolving 200 after scope change must return stale status',
    );
    expectSafe(cancel.mock.calls.length === 0, 'late PUT must not cancel new scope reads');
    expectSafe(
      queryClient.getQueryData(newScopeSettingsKey) === freshSettings &&
        queryClient.getQueryData(newScopeAuditKey) === freshAudit,
      'late settings response must preserve new settings and audit data',
    );
    expectK7Untouched(
      queryClient,
      [newScopeAuditKey, newScopeSettingsKey],
      'stale PUT 200 from revoked scope must not invalidate new scope cache',
    );
  });

  it('09-14 [09-S4 late error]: revoking settings.manage for same userId after PUT arrives discards 500 error without throwing or touching new scope cache', async () => {
    let allowSettings = true;
    const putArrived = createDeferred<void>();
    const putDeferred = createDeferred<Response>();

    server.use(
      mswHttp.get('*/api/v1/me', () =>
        HttpResponse.json(
          makeMe({
            id: 70,
            permissions: allowSettings ? ['settings.manage', 'audit.view'] : ['audit.view'],
          }),
        ),
      ),
      mswHttp.put('*/api/v1/settings', () => {
        putArrived.resolve();
        return putDeferred.promise;
      }),
    );

    let capturedSession: SessionContextValue | null = null;
    const { result } = renderHook(
      () => {
        const session = useSession();
        capturedSession = session;
        const mutation = useUpdateSettings();
        return { session, mutation };
      },
      { wrapper: hookWrapper },
    );

    await waitFor(() => {
      expectSafe(
        result.current.session.status === 'authenticated' &&
          result.current.session.can('settings.manage'),
        'session must authenticate with settings.manage before PUT starts',
      );
    });

    const scopeBefore = result.current.session.scopeSeq;
    const expectedScope = result.current.session.getScopeGeneration();
    let mutationOutcome: unknown = null;
    const putPromise = result.current.mutation
      .mutateAsync({ patch: { bam_don_threshold_seconds: 120 }, expectedScope })
      .then((res) => {
        mutationOutcome = res;
      });
    await putArrived.promise;

    allowSettings = false;
    await act(async () => {
      await capturedSession!.refreshSession();
    });

    await waitFor(() => {
      expectSafe(
        result.current.session.scopeSeq > scopeBefore,
        'revoking settings.manage for same userId must increment scopeSeq',
      );
    });

    const newScopeAuditKey = auditKeys.listAudit(70, { page: 1, page_size: 50 });
    const newScopeSettingsKey = settingsKeys.getSettings(70);
    queryClient.setQueryData(newScopeAuditKey, { seeded: 'new-scope' });
    const freshSettings = {
      ...LOADED_SETTINGS,
      bam_don_threshold_seconds: { value: 135, default: 60 },
    };
    queryClient.setQueryData(newScopeSettingsKey, freshSettings);
    const freshAudit = queryClient.getQueryData(newScopeAuditKey);
    await act(async () => {
      putDeferred.resolve(
        HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'late fail' }, { status: 500 }),
      );
      await putPromise;
    });

    expectSafe(
      typeof mutationOutcome === 'object' &&
        mutationOutcome !== null &&
        'status' in mutationOutcome &&
        (mutationOutcome as { status: string }).status === 'stale',
      'stale PUT rejecting after scope change must return stale without throwing',
    );
    expectSafe(
      queryClient.getQueryData(newScopeSettingsKey) === freshSettings &&
        queryClient.getQueryData(newScopeAuditKey) === freshAudit,
      'late settings response must preserve new settings and audit data',
    );
    expectK7Untouched(
      queryClient,
      [newScopeAuditKey, newScopeSettingsKey],
      'stale PUT 500 from revoked scope must not touch new scope cache',
    );
  });
});
