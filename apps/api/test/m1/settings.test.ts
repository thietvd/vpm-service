import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';
import { ApiError } from '../../src/common/errors.js';
import { AuditService } from '../../src/modules/m1-platform/core/audit.service.js';
import { SettingsService } from '../../src/modules/m1-platform/core/settings.service.js';
import { auditLog, systemSettings } from '../../src/modules/m1-platform/schema.js';
import { raceFirstSaves } from '../helpers/first-save.js';
import { createTestDb, type TestDb } from '../helpers/test-db.js';

describe('SettingsService', () => {
  let testDb: TestDb;
  let settingsService: SettingsService;

  beforeAll(async () => {
    testDb = await createTestDb();
    settingsService = new SettingsService(testDb.db, new AuditService());
  });

  afterAll(async () => {
    await testDb.close();
  });

  it('returns default values when settings have not been saved yet', async () => {
    expect(await settingsService.get('auth.max_failed_logins')).toBe(5);
    expect(await settingsService.get('auth.lockout_minutes')).toBe(15);
    expect(await settingsService.get('auth.session_idle_minutes')).toBe(30);
    expect(await settingsService.get('auth.session_absolute_hours')).toBe(12);
    expectSafe(
      Object.is(await settingsService.get('timezone'), '+07:00'),
      'await settingsService.get must match the expected value (value withheld)',
    );
  });

  it('rejects out-of-range or unknown keys in setMany without writing to DB or audit_log', async () => {
    await expect(
      settingsService.setMany({ userId: 1, source: 'WEB' }, { 'auth.max_failed_logins': 2 }),
    ).rejects.toBeInstanceOf(ApiError);

    await expect(
      settingsService.setMany({ userId: 1, source: 'WEB' }, {
        unknown_setting: 10,
      } as unknown as Record<string, unknown>),
    ).rejects.toBeInstanceOf(ApiError);

    const saved = await testDb.db.select().from(systemSettings);
    const audits = await testDb.db.select().from(auditLog);
    expectSafeEqual(saved, [], 'rejected settings write must leave no setting row');
    expectSafeEqual(audits, [], 'rejected settings write must leave no audit row');
  });

  it('persists valid settings, reads updated values, and records audit_log changes in the same transaction', async () => {
    await settingsService.setMany(
      { userId: 42, source: 'WEB' },
      { 'auth.max_failed_logins': 7, 'auth.lockout_minutes': 20 },
    );

    expect(await settingsService.get('auth.max_failed_logins')).toBe(7);
    expect(await settingsService.get('auth.lockout_minutes')).toBe(20);

    // Updating one setting and passing the same value for the other only audits the changed key
    await settingsService.setMany(
      { userId: 42, source: 'APP' },
      { 'auth.max_failed_logins': 9, 'auth.lockout_minutes': 20 },
    );

    expect(await settingsService.get('auth.max_failed_logins')).toBe(9);

    const audits = await testDb.db.select().from(auditLog).orderBy(asc(auditLog.id));
    expect(audits.length).toBe(3);
    expectSafeEqual(
      audits[0] && {
        entity: audits[0].entity,
        entity_id: audits[0].entity_id,
        field: audits[0].field,
        old_value: audits[0].old_value,
        new_value: audits[0].new_value,
        user_id: audits[0].user_id,
        source: audits[0].source,
      },
      {
        entity: 'system_setting',
        entity_id: 'auth.max_failed_logins',
        field: 'value',
        old_value: null,
        new_value: '7',
        user_id: 42,
        source: 'WEB',
      },
      'first setting audit row must match max_failed_logins create',
    );
    expectSafeEqual(
      audits[1] && {
        entity: audits[1].entity,
        entity_id: audits[1].entity_id,
        field: audits[1].field,
        old_value: audits[1].old_value,
        new_value: audits[1].new_value,
        user_id: audits[1].user_id,
        source: audits[1].source,
      },
      {
        entity: 'system_setting',
        entity_id: 'auth.lockout_minutes',
        field: 'value',
        old_value: null,
        new_value: '20',
        user_id: 42,
        source: 'WEB',
      },
      'second setting audit row must match lockout_minutes create',
    );
    expectSafeEqual(
      audits[2] && {
        entity: audits[2].entity,
        entity_id: audits[2].entity_id,
        field: audits[2].field,
        old_value: audits[2].old_value,
        new_value: audits[2].new_value,
        user_id: audits[2].user_id,
        source: audits[2].source,
      },
      {
        entity: 'system_setting',
        entity_id: 'auth.max_failed_logins',
        field: 'value',
        old_value: '7',
        new_value: '9',
        user_id: 42,
        source: 'APP',
      },
      'third setting audit row must match max_failed_logins update',
    );
  });

  it('handles concurrent first-time setMany calls for unsaved keys without unique violations', async () => {
    await raceFirstSaves(
      'auth.session_idle_minutes',
      () =>
        settingsService.setMany(
          { userId: 10, source: 'WEB' },
          { 'auth.session_idle_minutes': 25, 'auth.session_absolute_hours': 8 },
        ),
      () =>
        settingsService.setMany(
          { userId: 11, source: 'APP' },
          { 'auth.session_idle_minutes': 45, 'auth.session_absolute_hours': 16 },
        ),
    );

    const rows = await testDb.db.select().from(systemSettings);
    const idleRows = rows.filter((r) => r.key === 'auth.session_idle_minutes');
    const absRows = rows.filter((r) => r.key === 'auth.session_absolute_hours');
    expect(idleRows.length).toBe(1);
    expect(absRows.length).toBe(1);
    const finalIdle = await settingsService.get('auth.session_idle_minutes');
    const finalAbs = await settingsService.get('auth.session_absolute_hours');
    expectSafe(
      [25, 45].includes(finalIdle),
      '[25 45] must match the expected value (value withheld)',
    );
    expectSafe([8, 16].includes(finalAbs), '[8 16] must match the expected value (value withheld)');

    // Verify audit chain: 1st call creates (old_value=null), 2nd call updates (old_value=1st new_value), no duplicates
    const idleAudits = await testDb.db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.entity, 'system_setting'),
          eq(auditLog.entity_id, 'auth.session_idle_minutes'),
        ),
      )
      .orderBy(asc(auditLog.id));
    expect(idleAudits.length).toBe(2);
    expectSafe(idleAudits[0]?.old_value === null, 'first idle audit old_value must be null');
    expectSafe(
      idleAudits[1]?.old_value === idleAudits[0]?.new_value,
      'second idle audit old_value must chain from first new_value',
    );
    expectSafe(
      idleAudits[1]?.new_value !== idleAudits[0]?.new_value,
      'second idle audit new_value must differ from first',
    );
    expectSafeEqual(
      new Set([idleAudits[0]?.new_value, idleAudits[1]?.new_value]),
      new Set(['25', '45']),
      'idle audit new_values must cover both concurrent saves',
    );
    expectSafe(
      String(finalIdle) === idleAudits[1]?.new_value,
      'final idle setting must match second audit new_value',
    );

    const absAudits = await testDb.db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.entity, 'system_setting'),
          eq(auditLog.entity_id, 'auth.session_absolute_hours'),
        ),
      )
      .orderBy(asc(auditLog.id));
    expect(absAudits.length).toBe(2);
    expectSafe(absAudits[0]?.old_value === null, 'first absolute audit old_value must be null');
    expectSafe(
      absAudits[1]?.old_value === absAudits[0]?.new_value,
      'second absolute audit old_value must chain from first new_value',
    );
    expectSafe(
      absAudits[1]?.new_value !== absAudits[0]?.new_value,
      'second absolute audit new_value must differ from first',
    );
    expectSafeEqual(
      new Set([absAudits[0]?.new_value, absAudits[1]?.new_value]),
      new Set(['8', '16']),
      'absolute audit new_values must cover both concurrent saves',
    );
    expectSafe(
      String(finalAbs) === absAudits[1]?.new_value,
      'final absolute setting must match second audit new_value',
    );
  });
});
