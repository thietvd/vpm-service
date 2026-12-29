import { SYSTEM_SETTINGS } from '@vpm/shared';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditLog, users } from '../../src/modules/m1-platform/schema.js';
import { expectUnifiedInvalidCredentials } from '../helpers/auth-assertions.js';
import { createAndLoginUser, type LoggedInTestUser } from '../helpers/rbac.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { insertTestUser } from '../helpers/test-user.js';
import { awaitSensitiveRequest } from '../helpers/writer-verification.js';

describe('M1 System Settings API (e2e)', { timeout: 15_000 }, () => {
  let testApp: TestApp;
  let adminUser: LoggedInTestUser;
  let coordUser: LoggedInTestUser;
  let engUser: LoggedInTestUser;

  beforeAll(async () => {
    testApp = await createTestApp();
    const server = testApp.app.getHttpServer();

    adminUser = await createAndLoginUser(testApp.db, server, {
      username: 'settings.admin',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
    coordUser = await createAndLoginUser(testApp.db, server, {
      username: 'settings.coord',
      roleCodes: ['COORD'],
    });
    engUser = await createAndLoginUser(testApp.db, server, {
      username: 'settings.eng',
      roleCodes: ['ENG'],
    });
  });

  afterAll(async () => {
    await testApp.close();
  });

  it('returns all 10 system setting keys with value and default for ADMIN, and rejects non-settings.manage with 403', async () => {
    const server = testApp.app.getHttpServer();

    for (const user of [coordUser, engUser]) {
      const getDenied = await request(server).get('/api/v1/settings').set('Cookie', user.cookie);
      expect(getDenied.status).toBe(403);
      expect(getDenied.body).toMatchObject({ code: 'FORBIDDEN' });

      const putDenied = await request(server)
        .put('/api/v1/settings')
        .set('Cookie', user.cookie)
        .set('X-CSRF-Token', user.csrfToken)
        .send({ 'auth.max_failed_logins': 4 });
      expect(putDenied.status).toBe(403);
      expect(putDenied.body).toMatchObject({ code: 'FORBIDDEN' });
    }

    const res = await request(server).get('/api/v1/settings').set('Cookie', adminUser.cookie);
    expect(res.status).toBe(200);

    const body = res.body as Record<string, { value: unknown; default: unknown }>;
    const expectedKeys = Object.keys(SYSTEM_SETTINGS);
    expect(Object.keys(body).sort()).toEqual([...expectedKeys].sort());
    expect(expectedKeys).toHaveLength(10);

    for (const key of expectedKeys as Array<keyof typeof SYSTEM_SETTINGS>) {
      expect(body[key]).toEqual({
        value: SYSTEM_SETTINGS[key].default,
        default: SYSTEM_SETTINGS[key].default,
      });
    }
  });

  it('rejects out-of-range and unknown keys with 400 VALIDATION_FAILED without writing audit_log', async () => {
    const server = testApp.app.getHttpServer();

    const auditsBefore = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity, 'system_setting'));

    const invalidVal = await request(server)
      .put('/api/v1/settings')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ 'auth.lockout_minutes': 0 });
    expect(invalidVal.status).toBe(400);
    expect(invalidVal.body).toMatchObject({ code: 'VALIDATION_FAILED' });

    const unknownKey = await request(server)
      .put('/api/v1/settings')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ unknown_setting_key: 123 });
    expect(unknownKey.status).toBe(400);
    expect(unknownKey.body).toMatchObject({ code: 'VALIDATION_FAILED' });

    const auditsAfter = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity, 'system_setting'));
    expect(auditsAfter).toHaveLength(auditsBefore.length);
  });

  it('updates auth.max_failed_logins to 3 with audit_log and immediately enforces lockout after 3 wrong logins', async () => {
    const server = testApp.app.getHttpServer();

    const putRes = await request(server)
      .put('/api/v1/settings')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ 'auth.max_failed_logins': 3 });
    expect(putRes.status).toBe(200);
    expect(putRes.body).toMatchObject({
      'auth.max_failed_logins': { value: 3, default: 5 },
    });

    const audits = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity, 'system_setting'));
    expect(
      audits.some((r) => r.entity_id === 'auth.max_failed_logins' && r.new_value === '3'),
    ).toBe(true);

    const victim = await insertTestUser(testApp.db, {
      username: 'settings.lockout.victim',
    });

    for (let i = 1; i <= 2; i += 1) {
      const failRes = await request(server)
        .post('/api/v1/auth/login')
        .send({ username: victim.username, password: 'WrongPassword123!' });
      expectUnifiedInvalidCredentials(failRes);
    }

    const thirdFail = await awaitSensitiveRequest(
      'Settings lockout 3rd wrong login',
      request(server)
        .post('/api/v1/auth/login')
        .send({ username: victim.username, password: 'WrongPassword123!' }),
    );
    expectUnifiedInvalidCredentials(thirdFail);

    const [victimRow] = await testApp.db
      .select({
        failed_login_count: users.failed_login_count,
        locked_until: users.locked_until,
      })
      .from(users)
      .where(eq(users.id, victim.id));
    expect(victimRow).toBeDefined();
    expect(victimRow!.failed_login_count).toBe(0);
    expect(victimRow!.locked_until).toBeInstanceOf(Date);

    const rightWhileLocked = await awaitSensitiveRequest(
      'Settings lockout right password while locked',
      request(server)
        .post('/api/v1/auth/login')
        .send({ username: victim.username, password: victim.password }),
    );
    expectUnifiedInvalidCredentials(rightWhileLocked);
  });

  it('T03-12: persists email.queue_wait_minutes and email.queue_max_waiting independently via PUT and GET without changing other keys', async () => {
    const server = testApp.app.getHttpServer();

    const beforeRes = await request(server).get('/api/v1/settings').set('Cookie', adminUser.cookie);
    expect(beforeRes.status).toBe(200);
    const before = beforeRes.body as Record<string, { value: unknown; default: unknown }>;

    const putWait = await request(server)
      .put('/api/v1/settings')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ 'email.queue_wait_minutes': 25 });
    expect(putWait.status).toBe(200);

    const afterWaitRes = await request(server)
      .get('/api/v1/settings')
      .set('Cookie', adminUser.cookie);
    expect(afterWaitRes.status).toBe(200);
    expect(afterWaitRes.body).toEqual({
      ...before,
      'email.queue_wait_minutes': { value: 25, default: 15 },
    });

    const putMax = await request(server)
      .put('/api/v1/settings')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ 'email.queue_max_waiting': 6 });
    expect(putMax.status).toBe(200);

    const afterMaxRes = await request(server)
      .get('/api/v1/settings')
      .set('Cookie', adminUser.cookie);
    expect(afterMaxRes.status).toBe(200);
    expect(afterMaxRes.body).toEqual({
      ...before,
      'email.queue_wait_minutes': { value: 25, default: 15 },
      'email.queue_max_waiting': { value: 6, default: 10 },
    });
  });
});
