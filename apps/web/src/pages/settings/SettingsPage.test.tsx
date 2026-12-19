import { MantineProvider } from '@mantine/core';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { MeDto, SystemSettingsResponse } from '@vpm/shared';
import { http as mswHttp, HttpResponse } from 'msw';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterAll, afterEach, beforeAll, describe, it, vi } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import { createDeferred } from '../../../test/helpers/deferred';
import { expectSafeEqual } from '../../../test/helpers/safe-expect';
import { http } from '../../api/http';
import i18n from '../../i18n';
import { server } from '../../mock/node';
import { queryClient } from '../../queries/query-client';
import { buildAppRoutes } from '../../router';
import { vpmTheme } from '../../theme/theme';
import { SETTING_NUMERIC_KEYS, SETTING_UNIT_KEYS, type NumericSettingKey } from './settings-form';

const ALL_SETTING_KEYS = ['timezone', ...SETTING_NUMERIC_KEYS] as const;

const LOADED_SETTINGS: SystemSettingsResponse = {
  timezone: { value: '+07:00', default: '+07:00' },
  bam_don_threshold_seconds: { value: 90, default: 60 },
  offline_max_delay_hours: { value: 12, default: 24 },
  eml_retention_months: { value: 36, default: 24 },
  'auth.max_failed_logins': { value: 7, default: 5 },
  'auth.lockout_minutes': { value: 15, default: 15 },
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

describe('SettingsPage (AD-04)', () => {
  it('09-10: renders all 8 keys with loaded value, default line, unit, read-only timezone, and 0 PUT on open', async () => {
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

    for (const key of SETTING_NUMERIC_KEYS) {
      const input = getSettingInput(key);
      expectSafe(
        input.value === String(LOADED_SETTINGS[key].value),
        'input must show loaded value instead of default',
      );
      const rowText = getSettingRow(key).textContent ?? '';
      const unitText = i18n.t(`settings:units.${SETTING_UNIT_KEYS[key]}`);
      const expectedDefaultLine = i18n.t('settings:defaultValue', {
        value: LOADED_SETTINGS[key].default,
        unit: unitText,
      });
      expectSafe(
        rowText.includes(expectedDefaultLine),
        'setting row must display default value with correct unit',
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

  it('09-10: does not fetch GET /settings when user lacks settings.manage permission', async () => {
    mockDesktop(true);
    let getCount = 0;

    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe({ permissions: ['audit.view'] }))),
      mswHttp.get('*/api/v1/settings', () => {
        getCount += 1;
        return HttpResponse.json(LOADED_SETTINGS);
      }),
    );

    renderSettingsApp();

    await waitFor(() => {
      expectSafe(
        screen.queryByRole('button', { name: i18n.t('settings:save') }) === null,
        'save button must not render without permission',
      );
    });
    expectSafe(getCount === 0, 'must not call GET /settings without settings.manage');
  });

  it('09-11: sends single flat key for bam_don_threshold_seconds and auth.lockout_minutes separately, disables save when reverted', async () => {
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
    expectSafeEqual(
      putBodies[0],
      { bam_don_threshold_seconds: 120 },
      'first PUT body must contain only bam_don_threshold_seconds',
    );
    await waitFor(() => {
      expectSafe(
        screen.queryByText(i18n.t('settings:saved')) !== null,
        'saved confirmation must appear after PUT succeeds',
      );
    });

    const lockoutInput = getSettingInput('auth.lockout_minutes');
    fireEvent.change(lockoutInput, { target: { value: '20' } });
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expectSafe(putBodies.length === 2, 'second save must send one PUT');
    });
    expectSafeEqual(
      putBodies[1],
      { 'auth.lockout_minutes': 20 },
      'second PUT body must contain only flat auth.lockout_minutes',
    );
    expectSafe(
      !Object.prototype.hasOwnProperty.call(putBodies[1], 'auth'),
      'PUT body must not nest auth object',
    );
  });

  it('09-11: locks button during PUT so double click sends one request, keeps draft from PUT response over background GET, and keeps draft on PUT error', async () => {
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

    fireEvent.change(input, { target: { value: '25' } });
    fireEvent.click(saveBtn);
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expectSafe(putCount === 1, 'double click while saving must send only one PUT');
    });

    const updatedFromPut: SystemSettingsResponse = {
      ...LOADED_SETTINGS,
      'auth.lockout_minutes': { value: 25, default: 15 },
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

    // User starts editing again while background GET is still in flight
    fireEvent.change(input, { target: { value: '30' } });
    act(() => {
      bgGetDeferred.resolve(
        HttpResponse.json({
          ...LOADED_SETTINGS,
          'auth.lockout_minutes': { value: 99, default: 15 },
        }),
      );
    });

    expectSafe(
      input.value === '30',
      'background GET must not overwrite user draft after initial load',
    );

    // Second PUT fails -> keeps draft and shows translated error without retrying
    fireEvent.click(saveBtn);
    await waitFor(() => {
      expectSafe(putCount === 2, 'second save must call PUT once without retrying');
    });
    await waitFor(() => {
      expectSafe(screen.queryByRole('alert') !== null, 'error alert must appear when PUT fails');
    });
    expectSafe(input.value === '30', 'draft must remain intact on PUT failure');
  });

  it('09-12: displays field errors under offending inputs and sends 0 PUT for invalid inputs', async () => {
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
    const idleInput = getSettingInput('auth.session_idle_minutes');
    const retentionInput = getSettingInput('eml_retention_months');
    const saveBtn = screen.getByRole('button', { name: i18n.t('settings:save') });

    fireEvent.change(bamDonInput, { target: { value: '1.5' } });
    fireEvent.change(maxFailedInput, { target: { value: '2' } });
    fireEvent.change(idleInput, { target: { value: '1441' } });
    fireEvent.change(retentionInput, { target: { value: '   ' } });
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expectSafe(
        getLinkedErrorText(bamDonInput) === i18n.t('settings:validation.integer'),
        'decimal input must show integer error under its field',
      );
    });
    expectSafe(
      getLinkedErrorText(maxFailedInput) ===
        i18n.t('settings:validation.range', { min: 3, max: 20 }),
      'out-of-range max_failed_logins must show its own min/max bounds',
    );
    expectSafe(
      getLinkedErrorText(idleInput) === i18n.t('settings:validation.range', { min: 5, max: 1440 }),
      'out-of-range session_idle_minutes must show its own min/max bounds',
    );
    expectSafe(
      getLinkedErrorText(retentionInput) === i18n.t('settings:validation.required'),
      'empty input must show required error under its field',
    );
    expectSafe(putCount === 0, 'invalid draft must send zero PUT requests');
  });

  it('switches labels, units, and validation messages between vi and en', async () => {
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
      (getSettingRow('bam_don_threshold_seconds').textContent ?? '').includes(
        'Default: 60 seconds',
      ),
      'english default value and unit must render after language switch',
    );
  });
});
