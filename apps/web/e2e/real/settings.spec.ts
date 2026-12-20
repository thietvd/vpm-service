import type { Page as PwPage } from '@playwright/test';
import {
  SYSTEM_SETTINGS,
  type AuditLogDto,
  type Page,
  type SettingKey,
  type SystemSettingsResponse,
} from '@vpm/shared';
import { expectExactIdSet, expectSafe } from '../helpers';
import { expect, test } from './fixture';

type NumericSettingKey = Exclude<SettingKey, 'timezone'>;

const NUMERIC_KEYS = Object.keys(SYSTEM_SETTINGS).filter(
  (key): key is NumericSettingKey => key !== 'timezone',
);

const ALL_KEYS: readonly SettingKey[] = ['timezone', ...NUMERIC_KEYS];

const EXPECTED_UNITS_VI: Record<NumericSettingKey, string> = {
  bam_don_threshold_seconds: 'giây',
  offline_max_delay_hours: 'giờ',
  eml_retention_months: 'tháng',
  'auth.max_failed_logins': 'lần',
  'auth.lockout_minutes': 'phút',
  'auth.session_idle_minutes': 'phút',
  'auth.session_absolute_hours': 'giờ',
};

const SEEDED_NON_DEFAULT_PATCH = {
  bam_don_threshold_seconds: 90,
  offline_max_delay_hours: 12,
  eml_retention_months: 36,
  'auth.max_failed_logins': 7,
  'auth.lockout_minutes': 20,
  'auth.session_idle_minutes': 45,
  'auth.session_absolute_hours': 24,
} as const;

async function readSettingKeysOnPage(page: PwPage): Promise<string[]> {
  return page
    .locator('[data-setting-key]')
    .evaluateAll((nodes) => nodes.map((el) => el.getAttribute('data-setting-key') ?? ''));
}

async function readInputValue(page: PwPage, key: SettingKey): Promise<string> {
  return page.locator(`[data-setting-key="${key}"] input`).inputValue();
}

async function waitInputValueEquals(
  page: PwPage,
  key: SettingKey,
  expected: string,
  fixedMessage: string,
): Promise<void> {
  await expect
    .poll(async () => (await readInputValue(page, key)) === expected, { message: fixedMessage })
    .toBe(true);
}

async function readDescriptionText(page: PwPage, key: NumericSettingKey): Promise<string | null> {
  return page.locator(`[data-setting-key="${key}"] input`).evaluate((el) => {
    const describedBy = el.getAttribute('aria-describedby');
    if (!describedBy) {
      return null;
    }
    const desc = describedBy
      .split(/\s+/)
      .map((id) => document.getElementById(id))
      .find((node) => node?.className.includes('description') || node?.id.endsWith('-description'));
    return desc?.textContent ?? null;
  });
}

async function readUnitText(page: PwPage, key: NumericSettingKey): Promise<string | null> {
  return page.locator(`[data-setting-key="${key}"] [data-setting-unit]`).textContent();
}

function getNumericBounds(key: NumericSettingKey): { min: number; max: number } {
  const schema = SYSTEM_SETTINGS[key].schema;
  const min = schema.minValue;
  const max = schema.maxValue;
  if (min === null || max === null) {
    throw new Error('Missing numeric bounds in SYSTEM_SETTINGS schema');
  }
  return { min, max };
}

function assertSettingsEqual(
  actual: SystemSettingsResponse,
  expected: SystemSettingsResponse,
  fixedMessage: string,
): void {
  for (const key of ALL_KEYS) {
    expectSafe(
      actual[key].value === expected[key].value && actual[key].default === expected[key].default,
      fixedMessage,
    );
  }
}

function assertOnlyOneKeyChanged(
  before: SystemSettingsResponse,
  after: SystemSettingsResponse,
  changedKey: NumericSettingKey,
  expectedNewValue: number,
  fixedMessage: string,
): void {
  expectSafe(after[changedKey].value === expectedNewValue, fixedMessage);
  for (const key of ALL_KEYS) {
    expectSafe(after[key].default === before[key].default, fixedMessage);
    if (key !== changedKey) {
      expectSafe(after[key].value === before[key].value, fixedMessage);
    }
  }
}

function parseAuditNewValue(raw: string | null): unknown {
  if (raw === null) {
    return null;
  }
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

test.describe('Real API E2E — AD-04 System Settings', () => {
  test('09-10: renders all 8 keys matching GET /settings values, SYSTEM_SETTINGS defaults, units, read-only timezone, and 0 PUT on open', async ({
    adminSession,
    apiCall,
  }) => {
    const seedRes = await apiCall(adminSession, 'PUT', '/settings', {
      data: SEEDED_NON_DEFAULT_PATCH,
    });
    expect(seedRes.status(), 'Seed PUT /settings failed').toBe(200);

    const getRes = await apiCall(adminSession, 'GET', '/settings');
    expect(getRes.status(), 'GET /settings failed').toBe(200);
    const loaded = (await getRes.json()) as SystemSettingsResponse;

    const page = await adminSession.context.newPage();
    let putCountOnOpen = 0;
    page.on('request', (req) => {
      const url = new URL(req.url());
      if (url.pathname.endsWith('/api/v1/settings') && req.method() === 'PUT') {
        putCountOnOpen += 1;
      }
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/cau-hinh');
    await expect(page.locator('[data-setting-key]').first()).toBeVisible();

    const renderedKeys = await readSettingKeysOnPage(page);
    expectExactIdSet(renderedKeys, [...ALL_KEYS], 'AD-04 rendered setting keys', { ordered: true });

    for (const key of NUMERIC_KEYS) {
      const actualVal = await readInputValue(page, key);
      expectSafe(
        actualVal === String(loaded[key].value),
        'Rendered setting input value must match GET /settings value',
      );
      const expectedDefault = SYSTEM_SETTINGS[key].default;
      expectSafe(
        loaded[key].default === expectedDefault,
        'GET /settings default must match SYSTEM_SETTINGS default',
      );
      const expectedUnit = EXPECTED_UNITS_VI[key];
      const actualUnit = await readUnitText(page, key);
      expectSafe(actualUnit === expectedUnit, 'Rendered unit must match setting key unit');
      const actualDesc = await readDescriptionText(page, key);
      expectSafe(
        actualDesc === `Mặc định: ${expectedDefault} ${expectedUnit}`,
        'Rendered default line must match SYSTEM_SETTINGS default and unit',
      );
    }

    const timezoneInput = page.locator('[data-setting-key="timezone"] input');
    const isReadOnly = await timezoneInput.evaluate(
      (el) => el instanceof HTMLInputElement && el.readOnly === true,
    );
    expectSafe(isReadOnly, 'Timezone input must be read-only');
    const actualTz = await readInputValue(page, 'timezone');
    expectSafe(
      actualTz === loaded.timezone.value &&
        loaded.timezone.default === SYSTEM_SETTINGS.timezone.default,
      'Timezone value and default must match SYSTEM_SETTINGS',
    );

    expectSafe(putCountOnOpen === 0, 'Opening AD-04 must send zero PUT /settings requests');
    await page.close();
  });

  test('09-11: each single save sends exact flat key, keeps other 7 keys and all defaults intact immediately after PUT, persists across reload, and writes system_setting audit row', async ({
    adminSession,
    apiCall,
  }) => {
    const page = await adminSession.context.newPage();
    let totalPutRequests = 0;
    const capturedBodies: Array<Record<string, unknown> | null> = [];
    page.on('request', (req) => {
      const url = new URL(req.url());
      if (url.pathname.endsWith('/api/v1/settings') && req.method() === 'PUT') {
        totalPutRequests += 1;
        const raw = req.postData();
        capturedBodies.push(raw ? (JSON.parse(raw) as Record<string, unknown>) : null);
      }
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/cau-hinh');
    await expect(
      page.locator('[data-setting-key="bam_don_threshold_seconds"] input'),
    ).toBeVisible();

    // First save: top-level key bam_don_threshold_seconds
    const beforeFirstRes = await apiCall(adminSession, 'GET', '/settings');
    expect(beforeFirstRes.status(), 'Before first PUT GET /settings failed').toBe(200);
    const beforeFirst = (await beforeFirstRes.json()) as SystemSettingsResponse;

    const nextBamDon = beforeFirst.bam_don_threshold_seconds.value === 120 ? 150 : 120;
    await page
      .locator('[data-setting-key="bam_don_threshold_seconds"] input')
      .fill(String(nextBamDon));
    await page.locator('button[type="submit"]').click();
    await expect(page.getByRole('status')).toBeVisible();

    expectSafe(totalPutRequests === 1, 'First save must emit exactly one PUT request');
    expectSafe(capturedBodies[0] !== null, 'First PUT must include JSON body');
    expectExactIdSet(
      Object.keys(capturedBodies[0]!),
      ['bam_don_threshold_seconds'],
      'First PUT body must have exactly one flat key',
    );
    expectSafe(
      capturedBodies[0]!['bam_don_threshold_seconds'] === nextBamDon,
      'First PUT body must carry exact numeric value',
    );

    const afterFirstRes = await apiCall(adminSession, 'GET', '/settings');
    expect(afterFirstRes.status(), 'After first PUT GET /settings failed').toBe(200);
    const afterFirst = (await afterFirstRes.json()) as SystemSettingsResponse;
    assertOnlyOneKeyChanged(
      beforeFirst,
      afterFirst,
      'bam_don_threshold_seconds',
      nextBamDon,
      'First PUT must update only bam_don_threshold_seconds and keep other 7 keys and defaults intact',
    );

    // Second save: dotted key auth.lockout_minutes (dedicated GET /settings immediately before)
    const beforeSecondRes = await apiCall(adminSession, 'GET', '/settings');
    expect(beforeSecondRes.status(), 'Before second PUT GET /settings failed').toBe(200);
    const beforeSecond = (await beforeSecondRes.json()) as SystemSettingsResponse;
    const nextLockout = beforeSecond['auth.lockout_minutes'].value === 25 ? 30 : 25;
    await page.locator('[data-setting-key="auth.lockout_minutes"] input').fill(String(nextLockout));
    await page.locator('button[type="submit"]').click();
    await expect(page.getByRole('status')).toBeVisible();

    expectSafe(totalPutRequests === 2, 'Second save must emit one PUT request');
    expectSafe(capturedBodies[1] !== null, 'Second PUT must include JSON body');
    expectExactIdSet(
      Object.keys(capturedBodies[1]!),
      ['auth.lockout_minutes'],
      'Second PUT body must have exactly one flat dotted key',
    );
    expectSafe(
      capturedBodies[1]!['auth.lockout_minutes'] === nextLockout,
      'Second PUT body must carry exact numeric value',
    );

    const afterSecondRes = await apiCall(adminSession, 'GET', '/settings');
    expect(afterSecondRes.status(), 'After second PUT GET /settings failed').toBe(200);
    const afterSecond = (await afterSecondRes.json()) as SystemSettingsResponse;
    assertOnlyOneKeyChanged(
      beforeSecond,
      afterSecond,
      'auth.lockout_minutes',
      nextLockout,
      'Second PUT must update only auth.lockout_minutes and keep other 7 keys and defaults intact',
    );

    // Reload page and confirm persistence
    await page.reload();
    await waitInputValueEquals(
      page,
      'bam_don_threshold_seconds',
      String(nextBamDon),
      'bam_don_threshold_seconds must persist after reload',
    );
    await waitInputValueEquals(
      page,
      'auth.lockout_minutes',
      String(nextLockout),
      'auth.lockout_minutes must persist after reload',
    );

    // Verify audit rows for system_setting
    const auditRes = await apiCall(
      adminSession,
      'GET',
      '/audit?entity=system_setting&page_size=50',
    );
    expect(auditRes.status(), 'GET /audit?entity=system_setting failed').toBe(200);
    const auditPage = (await auditRes.json()) as Page<AuditLogDto>;

    const bamDonAudit = auditPage.items.find(
      (row) =>
        row.entity === 'system_setting' &&
        row.entity_id === 'bam_don_threshold_seconds' &&
        row.field === 'value' &&
        parseAuditNewValue(row.new_value) === nextBamDon,
    );
    expectSafe(
      bamDonAudit !== undefined,
      'Audit log must contain system_setting row for bam_don_threshold_seconds with new value',
    );

    const lockoutAudit = auditPage.items.find(
      (row) =>
        row.entity === 'system_setting' &&
        row.entity_id === 'auth.lockout_minutes' &&
        row.field === 'value' &&
        parseAuditNewValue(row.new_value) === nextLockout,
    );
    expectSafe(
      lockoutAudit !== undefined,
      'Audit log must contain system_setting row for auth.lockout_minutes with new value',
    );

    await page.close();
  });

  test('09-12 [Hồi quy]: direct PUT rejects min-1, max+1, min+0.5 for all 7 numeric keys and invalid timezone with 400 VALIDATION_FAILED without mutating settings after each call', async ({
    adminSession,
    apiCall,
  }) => {
    const beforeRes = await apiCall(adminSession, 'GET', '/settings');
    expect(beforeRes.status(), 'Before GET /settings failed').toBe(200);
    const before = (await beforeRes.json()) as SystemSettingsResponse;

    const invalidPayloads: Array<Record<string, unknown>> = [{ timezone: '+08:00' }];
    for (const key of NUMERIC_KEYS) {
      const { min, max } = getNumericBounds(key);
      invalidPayloads.push({ [key]: min - 1 }, { [key]: max + 1 }, { [key]: min + 0.5 });
    }

    for (const payload of invalidPayloads) {
      const res = await apiCall(adminSession, 'PUT', '/settings', { data: payload });
      expectSafe(res.status() === 400, 'Invalid PUT /settings payload must return HTTP 400');
      const body = (await res.json()) as { code?: string };
      expectSafe(
        body.code === 'VALIDATION_FAILED',
        'Invalid PUT /settings payload must return VALIDATION_FAILED',
      );
      const afterEachRes = await apiCall(adminSession, 'GET', '/settings');
      expect(afterEachRes.status(), 'Per-call GET /settings failed').toBe(200);
      const afterEach = (await afterEachRes.json()) as SystemSettingsResponse;
      assertSettingsEqual(
        afterEach,
        before,
        'Settings must remain unchanged immediately after each rejected PUT call',
      );
    }
  });
});
