import type { Page as PwPage } from '@playwright/test';
import {
  SYSTEM_SETTINGS,
  type AuditLogDto,
  type CatalogItemDto,
  type Page,
  type SettingKey,
  type SystemSettingsResponse,
} from '@vpm/shared';
import {
  expectAllTouchTargets,
  expectExactIdSet,
  expectInViewport,
  expectNoOverflowInPageAndDialogs,
  expectSafe,
} from '../helpers';
import { expect, test } from './fixture';

type NumericSettingKey = Exclude<SettingKey, 'timezone'>;

const NUMERIC_KEYS = Object.keys(SYSTEM_SETTINGS).filter(
  (key): key is NumericSettingKey => key !== 'timezone',
);

const ALL_KEYS: readonly SettingKey[] = ['timezone', ...NUMERIC_KEYS];

const RENDERED_KEYS: readonly SettingKey[] = [
  'timezone',
  ...NUMERIC_KEYS.filter((key) => !key.startsWith('auth.')),
  ...NUMERIC_KEYS.filter((key) => key.startsWith('auth.')),
];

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

const SEEDED_NON_DEFAULT_PATCH = {
  bam_don_threshold_seconds: 90,
  offline_max_delay_hours: 12,
  eml_retention_months: 36,
  'auth.max_failed_logins': 7,
  'auth.lockout_minutes': 20,
  'auth.session_idle_minutes': 45,
  'auth.session_absolute_hours': 24,
  'email.queue_wait_minutes': 20,
  'email.queue_max_waiting': 5,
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

async function readDescriptionText(page: PwPage, key: SettingKey): Promise<string | null> {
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

const EXPECTED_BOUNDS: Record<
  NumericSettingKey,
  { min: number; max: number; defaultValue: number }
> = {
  bam_don_threshold_seconds: { min: 1, max: 3600, defaultValue: 60 },
  offline_max_delay_hours: { min: 1, max: 168, defaultValue: 24 },
  eml_retention_months: { min: 1, max: 120, defaultValue: 24 },
  'auth.max_failed_logins': { min: 3, max: 20, defaultValue: 5 },
  'auth.lockout_minutes': { min: 1, max: 1440, defaultValue: 15 },
  'auth.session_idle_minutes': { min: 5, max: 1440, defaultValue: 30 },
  'auth.session_absolute_hours': { min: 1, max: 720, defaultValue: 12 },
  'email.queue_wait_minutes': { min: 1, max: 1440, defaultValue: 15 },
  'email.queue_max_waiting': { min: 1, max: 1000, defaultValue: 10 },
};

function getNumericBounds(key: NumericSettingKey): { min: number; max: number } {
  return EXPECTED_BOUNDS[key];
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
  test('09-10: renders all 10 keys matching GET /settings values, SYSTEM_SETTINGS defaults, units, read-only timezone, and 0 PUT on open', async ({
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
    expectExactIdSet(renderedKeys, [...RENDERED_KEYS], 'AD-04 rendered setting keys', {
      ordered: true,
    });

    for (const key of NUMERIC_KEYS) {
      expectSafe(
        loaded[key].value === SEEDED_NON_DEFAULT_PATCH[key],
        'GET /settings value must match seeded non-default value',
      );
      const actualVal = await readInputValue(page, key);
      expectSafe(
        actualVal === String(SEEDED_NON_DEFAULT_PATCH[key]),
        'Rendered setting input value must match seeded value',
      );
      const expectedDefault = EXPECTED_BOUNDS[key].defaultValue;
      expectSafe(
        loaded[key].default === expectedDefault,
        'GET /settings default must match independent spec default',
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
    const actualTzDesc = await readDescriptionText(page, 'timezone');
    expectSafe(
      actualTzDesc === `Mặc định: ${SYSTEM_SETTINGS.timezone.default}`,
      'Timezone description must display default matching SYSTEM_SETTINGS.timezone.default',
    );
    await expect(page.getByTestId('timezone-readonly-note')).toBeVisible();
    const retentionRow = page.locator('[data-setting-key="eml_retention_months"]');
    const retentionNote = retentionRow.getByTestId('eml-retention-note');
    await expect(retentionNote).toBeVisible();
    const inputBox = await retentionRow.locator('input').boundingBox();
    const noteBox = await retentionNote.boundingBox();
    expectSafe(
      inputBox !== null && noteBox !== null && noteBox.y >= inputBox.y + inputBox.height,
      'The retention warning must be below its input',
    );

    expectSafe(putCountOnOpen === 0, 'Opening AD-04 must send zero PUT /settings requests');
    await page.close();
  });

  test('09-11: each single save sends exact flat key, keeps other 9 keys and all defaults intact immediately after PUT, persists across reload, and writes system_setting audit row', async ({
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
      'First PUT must update only bam_don_threshold_seconds and keep other 9 keys and defaults intact',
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
      'Second PUT must update only auth.lockout_minutes and keep other 9 keys and defaults intact',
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

  test('T03-12: saves email.queue_wait_minutes and email.queue_max_waiting independently from UI, verifies GET and reload persistence', async ({
    adminSession,
    apiCall,
  }) => {
    const page = await adminSession.context.newPage();
    const capturedBodies: Array<Record<string, unknown> | null> = [];
    page.on('request', (req) => {
      const url = new URL(req.url());
      if (url.pathname.endsWith('/api/v1/settings') && req.method() === 'PUT') {
        const raw = req.postData();
        capturedBodies.push(raw ? (JSON.parse(raw) as Record<string, unknown>) : null);
      }
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/cau-hinh');
    await expect(page.locator('[data-setting-key="email.queue_wait_minutes"] input')).toBeVisible();

    const beforeWaitRes = await apiCall(adminSession, 'GET', '/settings');
    expect(beforeWaitRes.status(), 'Before queue_wait PUT GET /settings failed').toBe(200);
    const beforeWait = (await beforeWaitRes.json()) as SystemSettingsResponse;
    const nextWait = beforeWait['email.queue_wait_minutes'].value === 25 ? 30 : 25;

    await page
      .locator('[data-setting-key="email.queue_wait_minutes"] input')
      .fill(String(nextWait));
    await page.locator('button[type="submit"]').click();
    await expect(page.getByRole('status')).toBeVisible();

    expectSafe(capturedBodies.length === 1, 'First queue setting save must send one PUT');
    expectExactIdSet(
      Object.keys(capturedBodies[0]!),
      ['email.queue_wait_minutes'],
      'First queue setting PUT must carry only email.queue_wait_minutes',
    );
    expectSafe(
      capturedBodies[0]!['email.queue_wait_minutes'] === nextWait,
      'First queue setting PUT must carry exact new wait_minutes value',
    );

    const afterWaitRes = await apiCall(adminSession, 'GET', '/settings');
    expect(afterWaitRes.status(), 'After queue_wait PUT GET /settings failed').toBe(200);
    const afterWait = (await afterWaitRes.json()) as SystemSettingsResponse;
    assertOnlyOneKeyChanged(
      beforeWait,
      afterWait,
      'email.queue_wait_minutes',
      nextWait,
      'Saving email.queue_wait_minutes must persist only that key',
    );

    const nextMax = afterWait['email.queue_max_waiting'].value === 6 ? 8 : 6;
    await page.locator('[data-setting-key="email.queue_max_waiting"] input').fill(String(nextMax));
    await page.locator('button[type="submit"]').click();
    await expect(page.getByRole('status')).toBeVisible();

    expectSafe(capturedBodies.length === 2, 'Second queue setting save must send one PUT');
    expectExactIdSet(
      Object.keys(capturedBodies[1]!),
      ['email.queue_max_waiting'],
      'Second queue setting PUT must carry only email.queue_max_waiting',
    );
    expectSafe(
      capturedBodies[1]!['email.queue_max_waiting'] === nextMax,
      'Second queue setting PUT must carry exact new max_waiting value',
    );

    const afterMaxRes = await apiCall(adminSession, 'GET', '/settings');
    expect(afterMaxRes.status(), 'After queue_max PUT GET /settings failed').toBe(200);
    const afterMax = (await afterMaxRes.json()) as SystemSettingsResponse;
    assertOnlyOneKeyChanged(
      afterWait,
      afterMax,
      'email.queue_max_waiting',
      nextMax,
      'Saving email.queue_max_waiting must persist only that key',
    );

    await page.reload();
    await waitInputValueEquals(
      page,
      'email.queue_wait_minutes',
      String(nextWait),
      'email.queue_wait_minutes must persist after reload',
    );
    await waitInputValueEquals(
      page,
      'email.queue_max_waiting',
      String(nextMax),
      'email.queue_max_waiting must persist after reload',
    );

    await page.close();
  });

  test('09-12 [Hồi quy]: direct PUT rejects min-1, max+1, min+0.5 for all 9 numeric keys and invalid timezone with 400 VALIDATION_FAILED without mutating settings after each call', async ({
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

function assertCatalogItemsEqual(
  actual: readonly CatalogItemDto[],
  expected: readonly CatalogItemDto[],
  fixedMessage: string,
): void {
  expectExactIdSet(
    actual.map((row) => row.id),
    expected.map((row) => row.id),
    fixedMessage,
    { ordered: true },
  );
  for (let i = 0; i < expected.length; i += 1) {
    const a = actual[i]!;
    const e = expected[i]!;
    expectSafe(
      a.id === e.id &&
        a.group === e.group &&
        a.code === e.code &&
        a.parent_code === e.parent_code &&
        a.label_vi === e.label_vi &&
        a.label_en === e.label_en &&
        a.sort === e.sort &&
        a.active === e.active,
      fixedMessage,
    );
  }
}

async function expectAllInputsFontSizeAtLeast(page: PwPage, minPx: number): Promise<void> {
  const smallest = await page.locator('main').evaluate((root) => {
    let minSize = Number.POSITIVE_INFINITY;
    let found = 0;
    for (const el of root.querySelectorAll('input:not([type="hidden"]):not([type="checkbox"])')) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) {
        continue;
      }
      found += 1;
      const fs = Number.parseFloat(window.getComputedStyle(el).fontSize);
      if (fs < minSize) {
        minSize = fs;
      }
    }
    return { found, minSize };
  });
  expectSafe(smallest.found > 0, 'Must find visible text inputs on mobile viewport');
  expectSafe(
    smallest.minSize >= minPx,
    'Every visible input on mobile must have computed font-size >= 16px',
  );
}

async function selectMantineOption(
  page: PwPage,
  inputLocator: ReturnType<PwPage['locator']>,
  optionText: string,
): Promise<void> {
  await inputLocator.click();
  const listboxId = await inputLocator.getAttribute('aria-controls');
  const scope = listboxId ? page.locator(`#${listboxId}`) : page;
  await scope.getByRole('option', { name: optionText, exact: true }).click();
}

async function selectCatalogGroupE2E(page: PwPage, groupLabel: string): Promise<void> {
  await selectMantineOption(page, page.getByTestId('catalog-group-select'), groupLabel);
}

test.describe('Real API E2E — AD-03 Catalogs & Shared Criteria (09-1..09-9, 09-15)', () => {
  test('09-1: independent permissions for /danh-muc and /cau-hinh, menu visibility, 0 prefetch GET /settings, and direct API RBAC [Hồi quy]', async ({
    adminSession,
    loginWithPermissions,
    apiCall,
  }) => {
    const initialSettingsRes = await apiCall(adminSession, 'GET', '/settings');
    expect(initialSettingsRes.status()).toBe(200);
    const initialSettings = (await initialSettingsRes.json()) as SystemSettingsResponse;

    const initialOsRes = await apiCall(adminSession, 'GET', '/catalog/OS?include_inactive=true');
    expect(initialOsRes.status()).toBe(200);
    const initialOs = (await initialOsRes.json()) as CatalogItemDto[];

    // 1. Only catalog.manage
    const catalogOnly = await loginWithPermissions({ permissions: ['catalog.manage'] });
    const catalogOnlyPage = await catalogOnly.context.newPage();
    let settingsGetCount = 0;
    catalogOnlyPage.on('request', (req) => {
      const url = new URL(req.url());
      if (url.pathname.endsWith('/api/v1/settings') && req.method() === 'GET') {
        settingsGetCount += 1;
      }
    });
    await catalogOnlyPage.setViewportSize({ width: 1440, height: 900 });
    await catalogOnlyPage.goto('/danh-muc');
    await expect(catalogOnlyPage.getByRole('heading', { name: 'Danh mục hệ thống' })).toBeVisible();
    await expect(catalogOnlyPage.locator('nav a[href="/danh-muc"]')).toBeVisible();
    await expect(catalogOnlyPage.locator('nav a[href="/cau-hinh"]')).toHaveCount(0);

    await catalogOnlyPage.goto('/cau-hinh');
    await expect(catalogOnlyPage.getByRole('heading', { name: 'Không có quyền' })).toBeVisible();
    expectSafe(
      settingsGetCount === 0,
      'User lacking settings.manage must issue zero GET /settings requests',
    );
    await catalogOnlyPage.close();

    const getSettingsDenied = await apiCall(catalogOnly, 'GET', '/settings');
    expectSafe(
      getSettingsDenied.status() === 403,
      'GET /settings without settings.manage must return 403',
    );
    const getSettingsDeniedBody = (await getSettingsDenied.json()) as { code?: string };
    expectSafe(
      getSettingsDeniedBody.code === 'FORBIDDEN',
      'GET /settings 403 must carry FORBIDDEN',
    );

    const putSettingsDenied = await apiCall(catalogOnly, 'PUT', '/settings', {
      data: { bam_don_threshold_seconds: 111 },
    });
    expectSafe(
      putSettingsDenied.status() === 403,
      'PUT /settings without settings.manage must return 403',
    );
    const putSettingsDeniedBody = (await putSettingsDenied.json()) as { code?: string };
    expectSafe(
      putSettingsDeniedBody.code === 'FORBIDDEN',
      'PUT /settings 403 must carry FORBIDDEN',
    );

    const afterDeniedSettings = (await (
      await apiCall(adminSession, 'GET', '/settings')
    ).json()) as SystemSettingsResponse;
    assertSettingsEqual(
      afterDeniedSettings,
      initialSettings,
      'Settings must remain unchanged after forbidden PUT',
    );

    // 2. Only settings.manage
    const settingsOnly = await loginWithPermissions({ permissions: ['settings.manage'] });
    const settingsOnlyPage = await settingsOnly.context.newPage();
    await settingsOnlyPage.setViewportSize({ width: 1440, height: 900 });
    await settingsOnlyPage.goto('/cau-hinh');
    await expect(
      settingsOnlyPage.getByRole('heading', { name: 'Cấu hình hệ thống' }),
    ).toBeVisible();
    await expect(settingsOnlyPage.locator('nav a[href="/cau-hinh"]')).toBeVisible();
    await expect(settingsOnlyPage.locator('nav a[href="/danh-muc"]')).toHaveCount(0);

    await settingsOnlyPage.goto('/danh-muc');
    await expect(settingsOnlyPage.getByRole('heading', { name: 'Không có quyền' })).toBeVisible();
    await settingsOnlyPage.close();

    // Q4 exception: authenticated user without catalog.manage can still GET /catalog/:group (200), but PUT is 403
    const getCatalogAllowed = await apiCall(settingsOnly, 'GET', '/catalog/OS');
    expectSafe(
      getCatalogAllowed.status() === 200,
      'GET /catalog/:group must remain 200 for authenticated users without catalog.manage',
    );
    const putCatalogDenied = await apiCall(settingsOnly, 'PUT', '/catalog/OS', {
      data: {
        items: [
          {
            code: 'DENIED_OS',
            parent_code: null,
            label_vi: 'Cấm',
            label_en: 'Denied',
            sort: 99,
            active: true,
          },
        ],
      },
    });
    expectSafe(
      putCatalogDenied.status() === 403,
      'PUT /catalog/:group without catalog.manage must return 403',
    );
    const putCatalogDeniedBody = (await putCatalogDenied.json()) as { code?: string };
    expectSafe(
      putCatalogDeniedBody.code === 'FORBIDDEN',
      'PUT /catalog/:group 403 must carry FORBIDDEN',
    );
    const afterDeniedOs = (await (
      await apiCall(adminSession, 'GET', '/catalog/OS?include_inactive=true')
    ).json()) as CatalogItemDto[];
    assertCatalogItemsEqual(
      afterDeniedOs,
      initialOs,
      'OS catalog IDs and values must remain unchanged after forbidden PUT',
    );

    // 3. Both permissions: verify BOTH /danh-muc and /cau-hinh open
    const bothSession = await loginWithPermissions({
      permissions: ['catalog.manage', 'settings.manage'],
    });
    const bothPage = await bothSession.context.newPage();
    await bothPage.setViewportSize({ width: 1440, height: 900 });
    await bothPage.goto('/danh-muc');
    await expect(bothPage.getByRole('heading', { name: 'Danh mục hệ thống' })).toBeVisible();
    await expect(bothPage.locator('nav a[href="/danh-muc"]')).toBeVisible();
    await expect(bothPage.locator('nav a[href="/cau-hinh"]')).toBeVisible();
    await bothPage.goto('/cau-hinh');
    await expect(bothPage.getByRole('heading', { name: 'Cấu hình hệ thống' })).toBeVisible();
    await bothPage.close();

    // 4. Neither permission: deny BOTH /danh-muc and /cau-hinh with 0 GET /settings
    const neitherSession = await loginWithPermissions({ permissions: ['audit.view'] });
    const neitherPage = await neitherSession.context.newPage();
    let neitherSettingsGetCount = 0;
    neitherPage.on('request', (req) => {
      const url = new URL(req.url());
      if (url.pathname.endsWith('/api/v1/settings') && req.method() === 'GET') {
        neitherSettingsGetCount += 1;
      }
    });
    await neitherPage.setViewportSize({ width: 1440, height: 900 });
    await neitherPage.goto('/danh-muc');
    await expect(neitherPage.getByRole('heading', { name: 'Không có quyền' })).toBeVisible();
    await expect(neitherPage.locator('nav a[href="/danh-muc"]')).toHaveCount(0);
    await expect(neitherPage.locator('nav a[href="/cau-hinh"]')).toHaveCount(0);
    await neitherPage.goto('/cau-hinh');
    await expect(neitherPage.getByRole('heading', { name: 'Không có quyền' })).toBeVisible();
    expectSafe(
      neitherSettingsGetCount === 0,
      'User lacking both permissions must send 0 GET /settings requests',
    );
    await neitherPage.close();
  });

  test('09-2 [Hồi quy]: APP session with both permissions reads both, updates catalog (200), and is blocked on PUT /settings (403 WEB_SESSION_REQUIRED)', async ({
    adminSession,
    loginWithPermissions,
    apiCall,
  }) => {
    const appSession = await loginWithPermissions({
      permissions: ['catalog.manage', 'settings.manage'],
      clientType: 'APP',
    });

    const getCatalogRes = await apiCall(appSession, 'GET', '/catalog/OS?include_inactive=true');
    expectSafe(getCatalogRes.status() === 200, 'APP GET /catalog/OS must return 200');
    const osItems = (await getCatalogRes.json()) as CatalogItemDto[];
    expectSafe(osItems.length > 0, 'Seeded OS catalog must have at least one item');

    const getSettingsRes = await apiCall(appSession, 'GET', '/settings');
    expectSafe(getSettingsRes.status() === 200, 'APP GET /settings must return 200');
    const settingsBefore = (await getSettingsRes.json()) as SystemSettingsResponse;

    const target = osItems[0]!;
    const updatedLabelVi = `${target.label_vi} APP`;
    const putCatalogRes = await apiCall(appSession, 'PUT', '/catalog/OS', {
      data: {
        items: [
          {
            code: target.code,
            parent_code: null,
            label_vi: updatedLabelVi,
            label_en: target.label_en,
            sort: target.sort,
            active: target.active,
          },
        ],
      },
    });
    expectSafe(putCatalogRes.status() === 200, 'APP PUT /catalog/OS must succeed with 200');
    const osAfter = (await (
      await apiCall(adminSession, 'GET', '/catalog/OS?include_inactive=true')
    ).json()) as CatalogItemDto[];
    const updatedRow = osAfter.find((row) => row.id === target.id);
    expectSafe(
      updatedRow !== undefined && updatedRow.label_vi === updatedLabelVi,
      'APP catalog update must persist when read back',
    );

    const putSettingsRes = await apiCall(appSession, 'PUT', '/settings', {
      data: { bam_don_threshold_seconds: 123 },
    });
    expectSafe(putSettingsRes.status() === 403, 'APP PUT /settings must be rejected with 403');
    const putSettingsErr = (await putSettingsRes.json()) as { code?: string };
    expectSafe(
      putSettingsErr.code === 'WEB_SESSION_REQUIRED',
      'APP PUT /settings 403 must carry WEB_SESSION_REQUIRED',
    );

    const settingsAfter = (await (
      await apiCall(adminSession, 'GET', '/settings')
    ).json()) as SystemSettingsResponse;
    assertSettingsEqual(
      settingsAfter,
      settingsBefore,
      'Settings must remain unchanged after APP PUT rejection',
    );
  });

  test('09-3 & 09-4: add model with active line + sort 0, then clear line and deactivate model while keeping other codes intact', async ({
    adminSession,
    apiCall,
  }) => {
    // Seed a known active line and an existing model so test never depends on empty seed
    const lineSeedRes = await apiCall(adminSession, 'PUT', '/catalog/EQUIPMENT_LINE', {
      data: {
        items: [
          {
            code: 'E2E_LINE_A',
            parent_code: null,
            label_vi: 'Dòng E2E A',
            label_en: 'E2E Line A',
            sort: 1,
            active: true,
          },
        ],
      },
    });
    expect(lineSeedRes.status(), 'Seed EQUIPMENT_LINE failed').toBe(200);

    const keepSeedRes = await apiCall(adminSession, 'PUT', '/catalog/EQUIPMENT_TYPE', {
      data: {
        items: [
          {
            code: 'E2E_KEEP_MODEL',
            parent_code: 'E2E_LINE_A',
            label_vi: 'Model Giữ Nguyên',
            label_en: 'Keep Model',
            sort: 5,
            active: true,
          },
        ],
      },
    });
    expect(keepSeedRes.status(), 'Seed keep EQUIPMENT_TYPE failed').toBe(200);

    const beforeTypes = (await (
      await apiCall(adminSession, 'GET', '/catalog/EQUIPMENT_TYPE?include_inactive=true')
    ).json()) as CatalogItemDto[];
    const lines = (await (
      await apiCall(adminSession, 'GET', '/catalog/EQUIPMENT_LINE?include_inactive=true')
    ).json()) as CatalogItemDto[];

    const page = await adminSession.context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/danh-muc');
    await expect(page.getByTestId('catalog-group-select')).toBeVisible();

    await selectCatalogGroupE2E(page, 'Loại máy (Model)');
    await expect(page.locator('[data-catalog-code="E2E_KEEP_MODEL"]')).toBeVisible();

    // 09-3: Add new model with active parent line and non-zero sort=7, save, then edit vi/en labels and sort from 7 -> 0
    await page.getByTestId('catalog-add-row').click();
    const newRow = page.locator('[data-catalog-row="new:1"]');
    await expect(newRow).toBeVisible();

    await newRow.locator('[data-catalog-field="code"] input').fill('E2E_NEW_M0');
    await selectMantineOption(
      page,
      newRow.locator('[data-catalog-field="parent_code"] input[role="combobox"]'),
      'Dòng E2E A (E2E_LINE_A)',
    );
    await newRow.locator('[data-catalog-field="label_vi"] input').fill('Model Mới Nháp');
    await newRow.locator('[data-catalog-field="label_en"] input').fill('Draft New Model');
    await newRow.locator('[data-catalog-field="sort"] input').fill('7');

    await page.getByTestId('catalog-save-button').click();
    await expect(page.getByRole('status')).toBeVisible();

    const createdRow = page.locator('[data-catalog-code="E2E_NEW_M0"]');
    await expect(createdRow).toBeVisible();
    await createdRow.locator('[data-catalog-field="label_vi"] input').fill('Model Mới 0');
    await createdRow.locator('[data-catalog-field="label_en"] input').fill('New Model 0');
    await createdRow.locator('[data-catalog-field="sort"] input').fill('0');
    await page.getByTestId('catalog-save-button').click();
    await expect(page.getByRole('status')).toBeVisible();

    // Reload and verify 09-3 via GET + UI (parent, both labels, sort 0, ordered IDs)
    await page.reload();
    await selectCatalogGroupE2E(page, 'Loại máy (Model)');
    await expect(page.locator('[data-catalog-code="E2E_NEW_M0"]')).toBeVisible();

    const afterAddTypes = (await (
      await apiCall(adminSession, 'GET', '/catalog/EQUIPMENT_TYPE?include_inactive=true')
    ).json()) as CatalogItemDto[];
    const addedItem = afterAddTypes.find((row) => row.code === 'E2E_NEW_M0');
    expectSafe(addedItem !== undefined, 'Added model must exist in GET /catalog/EQUIPMENT_TYPE');
    expectSafe(
      addedItem!.parent_code === 'E2E_LINE_A' &&
        addedItem!.label_vi === 'Model Mới 0' &&
        addedItem!.label_en === 'New Model 0' &&
        addedItem!.sort === 0 &&
        addedItem!.active === true,
      'Added model fields must match saved parent, vi/en labels, sort 0, and active',
    );

    const expectedAfterAddOrder = [...beforeTypes, addedItem!]
      .sort((a, b) => (a.sort !== b.sort ? a.sort - b.sort : a.id - b.id))
      .map((row) => row.id);
    expectExactIdSet(
      afterAddTypes.map((row) => row.id),
      expectedAfterAddOrder,
      'EQUIPMENT_TYPE IDs after adding model with sort 0',
      { ordered: true },
    );

    const uiIdsAfterAdd = await page
      .locator('[data-catalog-row]')
      .evaluateAll((nodes) => nodes.map((el) => Number(el.getAttribute('data-catalog-id'))));
    expectExactIdSet(uiIdsAfterAdd, expectedAfterAddOrder, 'Rendered UI IDs after reload', {
      ordered: true,
    });

    const reloadedAddedRow = page.locator(`[data-catalog-row="id:${addedItem!.id}"]`);
    const uiParentAfterAdd = await reloadedAddedRow
      .locator('[data-catalog-field="parent_code"] input[role="combobox"]')
      .inputValue();
    const uiLabelViAfterAdd = await reloadedAddedRow
      .locator('[data-catalog-field="label_vi"] input')
      .inputValue();
    const uiLabelEnAfterAdd = await reloadedAddedRow
      .locator('[data-catalog-field="label_en"] input')
      .inputValue();
    const uiSortAfterAdd = await reloadedAddedRow
      .locator('[data-catalog-field="sort"] input')
      .inputValue();
    expectSafe(
      uiParentAfterAdd === 'Dòng E2E A (E2E_LINE_A)' &&
        uiLabelViAfterAdd === 'Model Mới 0' &&
        uiLabelEnAfterAdd === 'New Model 0' &&
        uiSortAfterAdd === '0',
      'Reloaded UI must display updated parent, vi/en labels, and sort 0',
    );

    // 09-4: use the full admin GET immediately before deactivation as the baseline.
    const siblings = afterAddTypes.filter((row) => row.id !== addedItem!.id);
    const assertUnchangedModels = async () => {
      const response = await apiCall(
        adminSession,
        'GET',
        '/catalog/EQUIPMENT_TYPE?include_inactive=true',
      );
      expectSafe(response.status() === 200, 'admin catalog GET must succeed');
      const actual = (await response.json()) as CatalogItemDto[];
      assertCatalogItemsEqual(
        actual,
        afterAddTypes.map((row) =>
          row.id === addedItem!.id ? { ...row, parent_code: null, active: false } : row,
        ),
        'admin GET must only clear the target parent and deactivate the target',
      );
      const others = actual.filter((row) => row.id !== addedItem!.id);
      expectSafe(
        others.every(
          (row, index) =>
            row.created_at === siblings[index]?.created_at &&
            row.updated_at === siblings[index]?.updated_at,
        ),
        'saving one model must preserve sibling timestamps',
      );

      // The line options load independently from the models.
      await expect
        .poll(
          async () => {
            const fields = await page.locator('[data-catalog-row]').evaluateAll((nodes) =>
              nodes.map((node) => {
                const input = (name: string) =>
                  node.querySelector<HTMLInputElement>(`[data-catalog-field="${name}"] input`);
                return {
                  id: Number(node.getAttribute('data-catalog-id')),
                  code: node.querySelector('[data-catalog-field="code"]')?.textContent,
                  parent: input('parent_code')?.value,
                  vi: input('label_vi')?.value,
                  en: input('label_en')?.value,
                  sort: input('sort')?.value,
                  active: input('active')?.checked,
                };
              }),
            );
            const otherFields = fields.filter((field) => field.id !== addedItem!.id);
            return (
              otherFields.length === siblings.length &&
              siblings.every((row, index) => {
                const field = otherFields[index];
                const line = lines.find((item) => item.code === row.parent_code);
                const parent =
                  row.parent_code === null
                    ? ''
                    : `${line?.label_vi ?? row.parent_code} (${row.parent_code})${line?.active ? '' : ' — đã ngừng dùng'}`;
                return (
                  field?.id === row.id &&
                  field.code === row.code &&
                  field.parent === parent &&
                  field.vi === row.label_vi &&
                  field.en === row.label_en &&
                  field.sort === String(row.sort) &&
                  field.active === row.active
                );
              })
            );
          },
          { message: 'all sibling model fields must match the pre-save GET on screen' },
        )
        .toBe(true);
    };
    const targetRow = page.locator(`[data-catalog-row="id:${addedItem!.id}"]`);
    await targetRow.locator(`[data-catalog-clear-parent="id:${addedItem!.id}"]`).click();
    await targetRow.locator('[data-catalog-field="active"] input[type="checkbox"]').uncheck();
    await page.getByTestId('catalog-save-button').click();
    await expect(page.getByRole('status')).toBeVisible();

    // Default GET omits the deactivated ID
    const defaultActiveTypes = (await (
      await apiCall(adminSession, 'GET', '/catalog/EQUIPMENT_TYPE')
    ).json()) as CatalogItemDto[];
    const expectedActiveIds = afterAddTypes
      .filter((row) => row.active && row.id !== addedItem!.id)
      .map((row) => row.id);
    expectExactIdSet(
      defaultActiveTypes.map((row) => row.id),
      expectedActiveIds,
      'Default GET /catalog/EQUIPMENT_TYPE must omit deactivated model ID',
    );

    await assertUnchangedModels();

    await page.reload();
    await selectCatalogGroupE2E(page, 'Loại máy (Model)');
    const reloadedRow = page.locator(`[data-catalog-row="id:${addedItem!.id}"]`);
    await expect(reloadedRow).toBeVisible();
    const uiIdsAfterDeactivate = await page
      .locator('[data-catalog-row]')
      .evaluateAll((nodes) => nodes.map((el) => Number(el.getAttribute('data-catalog-id'))));
    expectExactIdSet(
      uiIdsAfterDeactivate,
      expectedAfterAddOrder,
      'Reloaded UI after deactivation must still display all model IDs in order',
      { ordered: true },
    );
    const clearedParentUiVal = await reloadedRow
      .locator('[data-catalog-field="parent_code"] input[role="combobox"]')
      .inputValue();
    expectSafe(clearedParentUiVal === '', 'Reloaded deactivated model must show cleared parent');
    await expect(
      reloadedRow.locator(`[data-catalog-clear-parent="id:${addedItem!.id}"]`),
    ).toHaveCount(0);
    const checkedAfterReload = await reloadedRow
      .locator('[data-catalog-field="active"] input[type="checkbox"]')
      .isChecked();
    expectSafe(!checkedAfterReload, 'Deactivated model checkbox must stay unchecked after reload');

    await assertUnchangedModels();
    await page.close();
  });

  test('09-5: closed group GENDER blocks adding new code while allowing edit; open group OS allows adding new code', async ({
    adminSession,
    apiCall,
  }) => {
    const beforeGender = (await (
      await apiCall(adminSession, 'GET', '/catalog/GENDER?include_inactive=true')
    ).json()) as CatalogItemDto[];
    expectSafe(beforeGender.length > 0, 'GENDER catalog must be seeded');

    const page = await adminSession.context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/danh-muc');
    await selectCatalogGroupE2E(page, 'Giới tính');
    await expect(page.locator(`[data-catalog-row="id:${beforeGender[0]!.id}"]`)).toBeVisible();
    await expect(page.getByTestId('catalog-add-row')).toHaveCount(0);

    // Edit existing GENDER label and save -> verify persistence via GET and reload
    const firstGenderRow = page.locator(`[data-catalog-row="id:${beforeGender[0]!.id}"]`);
    const nextGenderLabel = `${beforeGender[0]!.label_vi} Sửa`;
    await firstGenderRow.locator('[data-catalog-field="label_vi"] input').fill(nextGenderLabel);
    await page.getByTestId('catalog-save-button').click();
    await expect(page.getByRole('status')).toBeVisible();

    const afterEditGender = (await (
      await apiCall(adminSession, 'GET', '/catalog/GENDER?include_inactive=true')
    ).json()) as CatalogItemDto[];
    const editedGenderRow = afterEditGender.find((row) => row.id === beforeGender[0]!.id);
    expectSafe(
      editedGenderRow !== undefined && editedGenderRow.label_vi === nextGenderLabel,
      'Edited GENDER label must persist in GET /catalog/GENDER',
    );
    await page.reload();
    await selectCatalogGroupE2E(page, 'Giới tính');
    const reloadedGenderLabel = await page
      .locator(
        `[data-catalog-row="id:${beforeGender[0]!.id}"] [data-catalog-field="label_vi"] input`,
      )
      .inputValue();
    expectSafe(
      reloadedGenderLabel === nextGenderLabel,
      'Edited GENDER label must persist on screen after reload',
    );

    // Direct API attempt to add code in closed group GENDER -> 422 CATALOG_NOT_EXTENSIBLE [Hồi quy]
    const forceAddRes = await apiCall(adminSession, 'PUT', '/catalog/GENDER', {
      data: {
        items: [
          {
            code: 'OTHER_NEW',
            parent_code: null,
            label_vi: 'Khác',
            label_en: 'Other',
            sort: 99,
            active: true,
          },
        ],
      },
    });
    expectSafe(forceAddRes.status() === 422, 'Adding code to closed group GENDER must return 422');
    const forceAddErr = (await forceAddRes.json()) as { code?: string };
    expectSafe(
      forceAddErr.code === 'CATALOG_NOT_EXTENSIBLE',
      'Adding code to closed group GENDER must return CATALOG_NOT_EXTENSIBLE',
    );
    const afterGender = (await (
      await apiCall(adminSession, 'GET', '/catalog/GENDER?include_inactive=true')
    ).json()) as CatalogItemDto[];
    expectExactIdSet(
      afterGender.map((row) => row.id),
      beforeGender.map((row) => row.id),
      'GENDER IDs must not change after rejected add',
    );

    // Open group OS allows Add
    await selectCatalogGroupE2E(page, 'Hệ điều hành');
    await expect(page.getByTestId('catalog-add-row')).toBeVisible();
    await page.getByTestId('catalog-add-row').click();
    const newOsRow = page.locator('[data-catalog-row="new:1"]');
    await newOsRow.locator('[data-catalog-field="code"] input').fill('E2E_OS_OPEN');
    await newOsRow.locator('[data-catalog-field="label_vi"] input').fill('OS Mở');
    await newOsRow.locator('[data-catalog-field="label_en"] input').fill('Open OS');
    await newOsRow.locator('[data-catalog-field="sort"] input').fill('10');
    await page.getByTestId('catalog-save-button').click();
    await expect(page.getByRole('status')).toBeVisible();

    const afterOs = (await (
      await apiCall(adminSession, 'GET', '/catalog/OS?include_inactive=true')
    ).json()) as CatalogItemDto[];
    expectSafe(
      afterOs.some((row) => row.code === 'E2E_OS_OPEN'),
      'Added code in open group OS must persist',
    );
    await page.close();
  });

  test('09-6, 09-7, 09-8 [Hồi quy]: direct API rejects invalid/inactive parent (422), duplicate codes (409), and boundary violations (400) without partial writes', async ({
    adminSession,
    apiCall,
  }) => {
    // Prepare active + inactive parent lines and a model pointing to active line
    expect(
      (
        await apiCall(adminSession, 'PUT', '/catalog/EQUIPMENT_LINE', {
          data: {
            items: [
              {
                code: 'E2E_ACT_LINE',
                parent_code: null,
                label_vi: 'Dòng Hoạt Động',
                label_en: 'Active Line',
                sort: 1,
                active: true,
              },
              {
                code: 'E2E_OFF_LINE',
                parent_code: null,
                label_vi: 'Dòng Ngừng',
                label_en: 'Inactive Line',
                sort: 2,
                active: false,
              },
            ],
          },
        })
      ).status(),
    ).toBe(200);

    expect(
      (
        await apiCall(adminSession, 'PUT', '/catalog/EQUIPMENT_TYPE', {
          data: {
            items: [
              {
                code: 'E2E_BOUND_MODEL',
                parent_code: 'E2E_ACT_LINE',
                label_vi: 'Model Gốc',
                label_en: 'Base Model',
                sort: 1,
                active: true,
              },
            ],
          },
        })
      ).status(),
    ).toBe(200);

    // 09-6: missing parent and inactive parent -> 422 CATALOG_PARENT_INVALID, parent unchanged
    for (const badParent of ['NO_SUCH_LINE', 'E2E_OFF_LINE']) {
      const res = await apiCall(adminSession, 'PUT', '/catalog/EQUIPMENT_TYPE', {
        data: {
          items: [
            {
              code: 'E2E_BOUND_MODEL',
              parent_code: badParent,
              label_vi: 'Model Đổi',
              label_en: 'Changed Model',
              sort: 1,
              active: true,
            },
          ],
        },
      });
      expectSafe(res.status() === 422, 'Invalid or inactive parent must return 422');
      const err = (await res.json()) as { code?: string };
      expectSafe(
        err.code === 'CATALOG_PARENT_INVALID',
        'Invalid or inactive parent must return CATALOG_PARENT_INVALID',
      );
      const typesAfter = (await (
        await apiCall(adminSession, 'GET', '/catalog/EQUIPMENT_TYPE?include_inactive=true')
      ).json()) as CatalogItemDto[];
      const row = typesAfter.find((i) => i.code === 'E2E_BOUND_MODEL')!;
      expectSafe(
        row.parent_code === 'E2E_ACT_LINE',
        'Original parent_code must be preserved after 422 CATALOG_PARENT_INVALID',
      );
    }

    // 09-7: case-variant of existing code & duplicate pair in one batch -> 409 CONFLICT, no partial write
    expect(
      (
        await apiCall(adminSession, 'PUT', '/catalog/OS', {
          data: {
            items: [
              {
                code: 'E2E_OS_EXIST',
                parent_code: null,
                label_vi: 'OS Sẵn',
                label_en: 'Existing OS',
                sort: 1,
                active: true,
              },
            ],
          },
        })
      ).status(),
    ).toBe(200);
    const osBeforeConflict = (await (
      await apiCall(adminSession, 'GET', '/catalog/OS?include_inactive=true')
    ).json()) as CatalogItemDto[];

    const caseConflictRes = await apiCall(adminSession, 'PUT', '/catalog/OS', {
      data: {
        items: [
          {
            code: 'e2e_os_exist',
            parent_code: null,
            label_vi: 'Trùng Hoa Thường',
            label_en: 'Case Conflict',
            sort: 2,
            active: true,
          },
        ],
      },
    });
    expectSafe(caseConflictRes.status() === 409, 'Case-insensitive duplicate must return 409');
    expectSafe(
      ((await caseConflictRes.json()) as { code?: string }).code === 'CONFLICT',
      'Case-insensitive duplicate 409 must carry CONFLICT',
    );
    const osAfterCaseConflict = (await (
      await apiCall(adminSession, 'GET', '/catalog/OS?include_inactive=true')
    ).json()) as CatalogItemDto[];
    assertCatalogItemsEqual(
      osAfterCaseConflict,
      osBeforeConflict,
      'OS IDs and values must remain unchanged immediately after case-variant 409 conflict',
    );

    const batchDupRes = await apiCall(adminSession, 'PUT', '/catalog/OS', {
      data: {
        items: [
          {
            code: 'E2E_DUP_PAIR',
            parent_code: null,
            label_vi: 'A',
            label_en: 'A',
            sort: 1,
            active: true,
          },
          {
            code: 'e2e_dup_pair',
            parent_code: null,
            label_vi: 'B',
            label_en: 'B',
            sort: 2,
            active: true,
          },
        ],
      },
    });
    expectSafe(batchDupRes.status() === 409, 'In-batch duplicate codes must return 409');
    expectSafe(
      ((await batchDupRes.json()) as { code?: string }).code === 'CONFLICT',
      'In-batch duplicate 409 must carry CONFLICT',
    );

    const osAfterConflict = (await (
      await apiCall(adminSession, 'GET', '/catalog/OS?include_inactive=true')
    ).json()) as CatalogItemDto[];
    assertCatalogItemsEqual(
      osAfterConflict,
      osBeforeConflict,
      'OS IDs and values must remain unchanged immediately after in-batch 409 conflict',
    );

    // 09-8: 501 items, code length 41, label length 201, sort -1 -> 400 VALIDATION_FAILED, no writes
    const invalidPayloads = [
      {
        items: Array.from({ length: 501 }, (_, idx) => ({
          code: `OVER_${idx + 1}`,
          parent_code: null,
          label_vi: `N${idx + 1}`,
          label_en: `L${idx + 1}`,
          sort: idx,
          active: true,
        })),
      },
      {
        items: [
          {
            code: 'A'.repeat(41),
            parent_code: null,
            label_vi: 'A',
            label_en: 'A',
            sort: 0,
            active: true,
          },
        ],
      },
      {
        items: [
          {
            code: 'E2E_LEN201',
            parent_code: null,
            label_vi: 'X'.repeat(201),
            label_en: 'A',
            sort: 0,
            active: true,
          },
        ],
      },
      {
        items: [
          {
            code: 'E2E_NEGSORT',
            parent_code: null,
            label_vi: 'A',
            label_en: 'A',
            sort: -1,
            active: true,
          },
        ],
      },
    ];

    for (const payload of invalidPayloads) {
      const res = await apiCall(adminSession, 'PUT', '/catalog/OS', { data: payload });
      expectSafe(res.status() === 400, 'Boundary violation payload must return 400');
      expectSafe(
        ((await res.json()) as { code?: string }).code === 'VALIDATION_FAILED',
        'Boundary violation 400 must carry VALIDATION_FAILED',
      );
      const osAfterEachBound = (await (
        await apiCall(adminSession, 'GET', '/catalog/OS?include_inactive=true')
      ).json()) as CatalogItemDto[];
      assertCatalogItemsEqual(
        osAfterEachBound,
        osBeforeConflict,
        'OS IDs and values must remain unchanged immediately after each 400 boundary rejection',
      );
    }
  });

  test('09-9 [Sol 8]: saving AD-03 columns on non-default group with draft edits keeps exact empty filters_json and restores column set across reload', async ({
    adminSession,
  }) => {
    const page = await adminSession.context.newPage();
    const prefPutBodies: Array<Record<string, unknown>> = [];
    page.on('request', (req) => {
      const url = new URL(req.url());
      if (url.pathname.endsWith('/api/v1/me/preferences') && req.method() === 'PUT') {
        const raw = req.postData();
        if (raw) {
          prefPutBodies.push(JSON.parse(raw) as Record<string, unknown>);
        }
      }
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/danh-muc');
    await expect(page.locator('[data-catalog-row]').first()).toBeVisible();

    // Switch to non-default group OS and edit an existing row draft before saving columns
    await selectCatalogGroupE2E(page, 'Hệ điều hành');
    await expect(page.locator('[data-catalog-row]').first()).toBeVisible();
    await page
      .locator('[data-catalog-row]')
      .first()
      .locator('[data-catalog-field="label_vi"] input')
      .fill('OS Nháp Chưa Lưu');
    await expect(page.locator('th[data-catalog-col="sort"]')).toBeVisible();

    await page.getByRole('button', { name: 'Cột hiển thị' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('checkbox', { name: 'Thứ tự' }).uncheck();
    await dialog.getByRole('button', { name: 'Lưu tùy chọn' }).click();
    await expect(dialog).toBeHidden();

    expectSafe(
      prefPutBodies.length === 1,
      'Saving AD-03 columns must send one PUT /me/preferences',
    );
    const body = prefPutBodies[0]!;
    expectSafe(
      body['screen_code'] === 'AD-03',
      'AD-03 preference PUT must target screen_code AD-03',
    );
    const hasFiltersProp = Object.prototype.hasOwnProperty.call(body, 'filters_json');
    const rawFilters = body['filters_json'];
    expectSafe(
      hasFiltersProp &&
        typeof rawFilters === 'object' &&
        rawFilters !== null &&
        !Array.isArray(rawFilters) &&
        Object.keys(rawFilters).length === 0,
      'AD-03 preference PUT must explicitly carry empty plain object filters_json: {}',
    );

    await expect(page.locator('th[data-catalog-col="sort"]')).toHaveCount(0);

    await page.reload();
    await expect(page.locator('[data-catalog-row]').first()).toBeVisible();
    const restoredCols = await page
      .locator('th[data-catalog-col]')
      .evaluateAll((nodes) => nodes.map((el) => el.getAttribute('data-catalog-col') ?? ''));
    expectExactIdSet(
      restoredCols,
      ['code', 'label_vi', 'label_en', 'active'],
      'Reloaded AD-03 default group must restore exact saved column set without sort',
      { ordered: true },
    );

    await selectCatalogGroupE2E(page, 'Loại máy (Model)');
    await expect(page.locator('[data-catalog-row]').first()).toBeVisible();
    const restoredModelCols = await page
      .locator('th[data-catalog-col]')
      .evaluateAll((nodes) => nodes.map((el) => el.getAttribute('data-catalog-col') ?? ''));
    expectExactIdSet(
      restoredModelCols,
      ['code', 'parent_code', 'label_vi', 'label_en', 'active'],
      'Reloaded AD-03 EQUIPMENT_TYPE must restore exact saved column set including parent_code without sort',
      { ordered: true },
    );
    await page.close();
  });

  test('09-15 [Bố cục]: AD-03 model edit, open column dialog, untruncated inactive parent notice, and AD-04 last-field error pass all 4 viewports and mobile checks', async ({
    adminSession,
    apiCall,
  }) => {
    expect(
      (
        await apiCall(adminSession, 'PUT', '/catalog/EQUIPMENT_LINE', {
          data: {
            items: [
              {
                code: 'E2E_LAY_LINE',
                parent_code: null,
                label_vi: 'Dòng Bố Cục',
                label_en: 'Layout Line',
                sort: 1,
                active: true,
              },
              {
                code: 'E2E_LAY_OLD_LINE',
                parent_code: null,
                label_vi: 'Dòng Ngừng Bố Cục',
                label_en: 'Inactive Layout Line',
                sort: 2,
                active: true,
              },
            ],
          },
        })
      ).status(),
    ).toBe(200);

    expect(
      (
        await apiCall(adminSession, 'PUT', '/catalog/EQUIPMENT_TYPE', {
          data: {
            items: [
              {
                code: 'E2E_LAY_MODEL',
                parent_code: 'E2E_LAY_LINE',
                label_vi: 'Model Bố Cục',
                label_en: 'Layout Model',
                sort: 1,
                active: true,
              },
              {
                code: 'E2E_LAY_OLD_MODEL',
                parent_code: 'E2E_LAY_OLD_LINE',
                label_vi: 'Model Dòng Ngừng',
                label_en: 'Inactive Parent Model',
                sort: 2,
                active: false,
              },
            ],
          },
        })
      ).status(),
    ).toBe(200);

    expect(
      (
        await apiCall(adminSession, 'PUT', '/catalog/EQUIPMENT_LINE', {
          data: {
            items: [
              {
                code: 'E2E_LAY_OLD_LINE',
                parent_code: null,
                label_vi: 'Dòng Ngừng Bố Cục',
                label_en: 'Inactive Layout Line',
                sort: 2,
                active: false,
              },
            ],
          },
        })
      ).status(),
    ).toBe(200);

    const viewports = [
      { width: 1440, height: 900, mobile: false },
      { width: 1280, height: 800, mobile: false },
      { width: 390, height: 844, mobile: true },
      { width: 360, height: 740, mobile: true },
    ] as const;

    const page = await adminSession.context.newPage();

    for (const vp of viewports) {
      await page.setViewportSize({ width: vp.width, height: vp.height });

      // AD-03: EQUIPMENT_TYPE with active model, inactive-parent model, open Column Preferences dialog, and last-row error
      await page.goto('/danh-muc');
      await selectCatalogGroupE2E(page, 'Loại máy (Model)');
      const lastRow = page.locator('[data-catalog-row]').last();
      await expect(lastRow).toBeVisible();

      // Terra 1: full untruncated inactive parent notice readable at every viewport
      const inactiveNotice = page.locator(
        '[data-catalog-code="E2E_LAY_OLD_MODEL"] [data-catalog-inactive-parent]',
      );
      await inactiveNotice.scrollIntoViewIfNeeded();
      await expect(inactiveNotice).toBeVisible();
      const noticeMetrics = await inactiveNotice.evaluate((el) => ({
        text: (el.textContent ?? '').trim(),
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      }));
      expectSafe(
        noticeMetrics.text === 'Dòng Ngừng Bố Cục (E2E_LAY_OLD_LINE) — đã ngừng dùng' &&
          noticeMetrics.scrollWidth <= noticeMetrics.clientWidth + 1,
        'Inactive parent notice must display full label, code, and inactive note without clipping',
      );

      // Terra 2 + Sol 9: open Column Preferences modal at EVERY viewport and check overflow, viewport, and mobile touch targets
      await page.getByRole('button', { name: 'Cột hiển thị' }).scrollIntoViewIfNeeded();
      await page.getByRole('button', { name: 'Cột hiển thị' }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await expect
        .poll(async () =>
          dialog.evaluate((el) =>
            el.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
          ),
        )
        .toBe(true);
      await expectNoOverflowInPageAndDialogs(page);
      await expectInViewport(page, dialog.getByRole('button', { name: 'Lưu tùy chọn' }));
      await expectInViewport(page, dialog.getByRole('button', { name: 'Đặt lại mặc định' }));
      if (vp.mobile) {
        await expectAllTouchTargets(dialog);
      }
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();

      // Desktop vs mobile layout checks (Sol 9)
      if (!vp.mobile) {
        const tableContainer = page.getByTestId('catalog-table-desktop');
        await expect(tableContainer).toBeVisible();
        const tableOverflow = await tableContainer.evaluate((el) => ({
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
        }));
        expectSafe(
          tableOverflow.scrollWidth <= tableOverflow.clientWidth + 1,
          'Desktop model table must fit without forced horizontal scroll or clipping',
        );
      } else {
        await expect(page.getByTestId('catalog-cards-mobile')).toBeVisible();
        await expect(page.getByTestId('catalog-table-desktop')).toHaveCount(0);
        await expectAllInputsFontSizeAtLeast(page, 16);
      }

      const clearParentBtn = page.locator('[data-catalog-clear-parent]').first();
      await expect(clearParentBtn).toBeVisible();

      const lastSortInput = lastRow.locator('[data-catalog-field="sort"] input');
      await lastSortInput.fill('-1');
      await page.getByTestId('catalog-save-button').click();

      const lastSortError = lastRow.locator('[data-catalog-field="sort"] [class*="error"]');
      await expect(lastSortError).toBeVisible();

      await expectNoOverflowInPageAndDialogs(page);
      await lastSortInput.scrollIntoViewIfNeeded();
      await expectInViewport(page, lastSortInput);
      await lastSortError.scrollIntoViewIfNeeded();
      await expectInViewport(page, lastSortError);
      await page.getByTestId('catalog-save-button').scrollIntoViewIfNeeded();
      await expectInViewport(page, page.getByTestId('catalog-save-button'));

      if (vp.mobile) {
        await expectAllTouchTargets(page.locator('main'));
      }

      // AD-04: trigger error on last field (auth.session_absolute_hours)
      await page.goto('/cau-hinh');
      const lastSettingInput = page.locator(
        '[data-setting-key="auth.session_absolute_hours"] input',
      );
      await expect(lastSettingInput).toBeVisible();
      await lastSettingInput.fill('0');
      await page.locator('button[type="submit"]').click();

      const lastSettingError = page.locator(
        '[data-setting-key="auth.session_absolute_hours"] [class*="error"]',
      );
      await expect(lastSettingError).toBeVisible();

      await expectNoOverflowInPageAndDialogs(page);
      await lastSettingInput.scrollIntoViewIfNeeded();
      await expectInViewport(page, lastSettingInput);
      await lastSettingError.scrollIntoViewIfNeeded();
      await expectInViewport(page, lastSettingError);
      await page.locator('button[type="submit"]').scrollIntoViewIfNeeded();
      await expectInViewport(page, page.locator('button[type="submit"]'));

      if (vp.mobile) {
        await expectAllInputsFontSizeAtLeast(page, 16);
        await expectAllTouchTargets(page.locator('main'));
      }
    }

    await page.close();
  });
});
