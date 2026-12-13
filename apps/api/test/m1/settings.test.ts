import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
    expect(await settingsService.get('timezone')).toBe('+07:00');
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
    expect(saved).toHaveLength(0);
    expect(audits).toHaveLength(0);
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
    expect(audits).toHaveLength(3);
    expect(audits[0]).toMatchObject({
      entity: 'system_setting',
      entity_id: 'auth.max_failed_logins',
      field: 'value',
      old_value: null,
      new_value: '7',
      user_id: 42,
      source: 'WEB',
    });
    expect(audits[1]).toMatchObject({
      entity: 'system_setting',
      entity_id: 'auth.lockout_minutes',
      field: 'value',
      old_value: null,
      new_value: '20',
      user_id: 42,
      source: 'WEB',
    });
    expect(audits[2]).toMatchObject({
      entity: 'system_setting',
      entity_id: 'auth.max_failed_logins',
      field: 'value',
      old_value: '7',
      new_value: '9',
      user_id: 42,
      source: 'APP',
    });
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
    expect(idleRows).toHaveLength(1);
    expect(absRows).toHaveLength(1);
    const finalIdle = await settingsService.get('auth.session_idle_minutes');
    const finalAbs = await settingsService.get('auth.session_absolute_hours');
    expect([25, 45]).toContain(finalIdle);
    expect([8, 16]).toContain(finalAbs);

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
    expect(idleAudits).toHaveLength(2);
    expect(idleAudits[0]?.old_value).toBeNull();
    expect(idleAudits[1]?.old_value).toBe(idleAudits[0]?.new_value);
    expect(idleAudits[1]?.new_value).not.toBe(idleAudits[0]?.new_value);
    expect(new Set([idleAudits[0]?.new_value, idleAudits[1]?.new_value])).toEqual(
      new Set(['25', '45']),
    );
    expect(String(finalIdle)).toBe(idleAudits[1]?.new_value);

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
    expect(absAudits).toHaveLength(2);
    expect(absAudits[0]?.old_value).toBeNull();
    expect(absAudits[1]?.old_value).toBe(absAudits[0]?.new_value);
    expect(absAudits[1]?.new_value).not.toBe(absAudits[0]?.new_value);
    expect(new Set([absAudits[0]?.new_value, absAudits[1]?.new_value])).toEqual(
      new Set(['8', '16']),
    );
    expect(String(finalAbs)).toBe(absAudits[1]?.new_value);
  });
});
