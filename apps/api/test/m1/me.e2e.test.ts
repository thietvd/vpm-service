import { and, asc, eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditLog, userPreferences } from '../../src/modules/m1-platform/schema.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { extractSessionCookie, insertTestUser } from '../helpers/test-user.js';

describe('M1 Personal Profile and Screen Preferences (/me) (e2e)', () => {
  let testApp: TestApp;

  beforeAll(async () => {
    testApp = await createTestApp();
  });

  afterAll(async () => {
    await testApp.close();
  });

  it('saves and retrieves screen preferences per user and screen_code, and validates constraints', async () => {
    const user1 = await insertTestUser(testApp.db, {
      username: 'pref.user1',
      password: 'PrefUser1Password#1',
    });
    const user2 = await insertTestUser(testApp.db, {
      username: 'pref.user2',
      password: 'PrefUser2Password#1',
    });

    const login1 = await request(testApp.app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ username: user1.username, password: user1.password });
    expect(login1.status).toBe(200);
    const cookie1 = extractSessionCookie(login1.headers['set-cookie']);
    const csrf1 = (login1.body as { user: { csrf_token: string } }).user.csrf_token;

    const login2 = await request(testApp.app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ username: user2.username, password: user2.password });
    expect(login2.status).toBe(200);
    const cookie2 = extractSessionCookie(login2.headers['set-cookie']);

    // Before saving -> null columns_json and filters_json
    const emptyPref = await request(testApp.app.getHttpServer())
      .get('/api/v1/me/preferences?screen_code=EQ-01')
      .set('Cookie', cookie1.cookiePair);
    expect(emptyPref.status).toBe(200);
    expect(emptyPref.body).toEqual({
      screen_code: 'EQ-01',
      columns_json: null,
      filters_json: null,
    });

    // Save EQ-01 preference -> 200 and GET returns saved values
    const putPref1 = await request(testApp.app.getHttpServer())
      .put('/api/v1/me/preferences')
      .set('Cookie', cookie1.cookiePair)
      .set('X-CSRF-Token', csrf1)
      .send({
        screen_code: 'EQ-01',
        columns_json: ['serial_no', 'terminal_no', 'station_id'],
        filters_json: { equipment_status: 'IN_USE', page_size: 100 },
      });
    expect(putPref1.status).toBe(200);
    expect(putPref1.body).toEqual({
      screen_code: 'EQ-01',
      columns_json: ['serial_no', 'terminal_no', 'station_id'],
      filters_json: { equipment_status: 'IN_USE', page_size: 100 },
    });

    const getPref1 = await request(testApp.app.getHttpServer())
      .get('/api/v1/me/preferences?screen_code=EQ-01')
      .set('Cookie', cookie1.cookiePair);
    expect(getPref1.status).toBe(200);
    expect(getPref1.body).toEqual({
      screen_code: 'EQ-01',
      columns_json: ['serial_no', 'terminal_no', 'station_id'],
      filters_json: { equipment_status: 'IN_USE', page_size: 100 },
    });

    // Updating same screen_code upserts cleanly without affecting other users
    const putPref1Updated = await request(testApp.app.getHttpServer())
      .put('/api/v1/me/preferences')
      .set('Cookie', cookie1.cookiePair)
      .set('X-CSRF-Token', csrf1)
      .send({
        screen_code: 'EQ-01',
        columns_json: ['serial_no'],
        filters_json: {},
      });
    expect(putPref1Updated.status).toBe(200);
    expect(putPref1Updated.body).toEqual({
      screen_code: 'EQ-01',
      columns_json: ['serial_no'],
      filters_json: {},
    });

    const user2Pref = await request(testApp.app.getHttpServer())
      .get('/api/v1/me/preferences?screen_code=EQ-01')
      .set('Cookie', cookie2.cookiePair);
    expect(user2Pref.status).toBe(200);
    expect(user2Pref.body).toEqual({
      screen_code: 'EQ-01',
      columns_json: null,
      filters_json: null,
    });

    // Preference create (4 fields) + update (2 changed fields) wrote 6 audit_log entries in order
    const prefAudits = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity, 'user_preference'))
      .orderBy(asc(auditLog.id));
    expect(prefAudits).toHaveLength(6);
    expect(prefAudits.map((row) => ({ field: row.field, user_id: row.user_id }))).toEqual([
      { field: 'user_id', user_id: user1.id },
      { field: 'screen_code', user_id: user1.id },
      { field: 'columns_json', user_id: user1.id },
      { field: 'filters_json', user_id: user1.id },
      { field: 'columns_json', user_id: user1.id },
      { field: 'filters_json', user_id: user1.id },
    ]);

    // Invalid screen_code 'eq01' -> 400 VALIDATION_FAILED
    const badScreenPut = await request(testApp.app.getHttpServer())
      .put('/api/v1/me/preferences')
      .set('Cookie', cookie1.cookiePair)
      .set('X-CSRF-Token', csrf1)
      .send({
        screen_code: 'eq01',
        columns_json: ['serial_no'],
        filters_json: {},
      });
    expect(badScreenPut.status).toBe(400);
    expect(badScreenPut.body).toMatchObject({ code: 'VALIDATION_FAILED' });

    const badScreenGet = await request(testApp.app.getHttpServer())
      .get('/api/v1/me/preferences?screen_code=eq01')
      .set('Cookie', cookie1.cookiePair);
    expect(badScreenGet.status).toBe(400);
    expect(badScreenGet.body).toMatchObject({ code: 'VALIDATION_FAILED' });

    // > 100 columns -> 400 VALIDATION_FAILED
    const tooManyCols = await request(testApp.app.getHttpServer())
      .put('/api/v1/me/preferences')
      .set('Cookie', cookie1.cookiePair)
      .set('X-CSRF-Token', csrf1)
      .send({
        screen_code: 'EQ-01',
        columns_json: Array.from({ length: 101 }, (_, i) => `c_${i}`),
        filters_json: {},
      });
    expect(tooManyCols.status).toBe(400);
    expect(tooManyCols.body).toMatchObject({ code: 'VALIDATION_FAILED' });

    // > 10 KB filters_json -> 400 VALIDATION_FAILED
    const hugeFilter = await request(testApp.app.getHttpServer())
      .put('/api/v1/me/preferences')
      .set('Cookie', cookie1.cookiePair)
      .set('X-CSRF-Token', csrf1)
      .send({
        screen_code: 'EQ-01',
        columns_json: ['serial_no'],
        filters_json: { text: 'x'.repeat(10 * 1024 + 10) },
      });
    expect(hugeFilter.status).toBe(400);
    expect(hugeFilter.body).toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('updates personal profile via PUT /me and records exact field changes (e.g. locale="en") in audit_log', async () => {
    const user = await insertTestUser(testApp.db, {
      username: 'profile.user',
      password: 'ProfileUserPassword#1',
      full_name: 'Nguyễn Văn Hồ Sơ',
      email: 'hoso@example.com',
      phone: '0900000222',
      locale: 'vi',
    });

    const loginRes = await request(testApp.app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ username: user.username, password: user.password });
    expect(loginRes.status).toBe(200);
    const cookie = extractSessionCookie(loginRes.headers['set-cookie']);
    const csrf = (loginRes.body as { user: { csrf_token: string } }).user.csrf_token;

    // Change only locale from 'vi' to 'en'
    const putRes = await request(testApp.app.getHttpServer())
      .put('/api/v1/me')
      .set('Cookie', cookie.cookiePair)
      .set('X-CSRF-Token', csrf)
      .send({
        full_name: 'Nguyễn Văn Hồ Sơ',
        email: 'hoso@example.com',
        phone: '0900000222',
        locale: 'en',
      });
    expect(putRes.status).toBe(200);
    expect(putRes.body).toEqual({
      id: user.id,
      username: 'profile.user',
      full_name: 'Nguyễn Văn Hồ Sơ',
      email: 'hoso@example.com',
      phone: '0900000222',
      locale: 'en',
      must_change_password: false,
      roles: [],
      permissions: [],
      stations: { all: false, ids: [] },
      team_id: null,
      csrf_token: csrf,
    });

    const userAudits = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity_id, String(user.id)))
      .orderBy(asc(auditLog.id));
    const profileAudits = userAudits.filter((a) => a.entity === 'user');
    expect(profileAudits).toHaveLength(1);
    expect(profileAudits[0]).toMatchObject({
      entity: 'user',
      entity_id: String(user.id),
      field: 'locale',
      old_value: 'vi',
      new_value: 'en',
      user_id: user.id,
      source: 'WEB',
    });

    // Omitting email on PUT /me -> 400 VALIDATION_FAILED and DB remains unchanged
    const missingEmailRes = await request(testApp.app.getHttpServer())
      .put('/api/v1/me')
      .set('Cookie', cookie.cookiePair)
      .set('X-CSRF-Token', csrf)
      .send({
        full_name: 'Should Not Overwrite',
        phone: '0900000222',
        locale: 'vi',
      });
    expect(missingEmailRes.status).toBe(400);
    expect(missingEmailRes.body).toMatchObject({ code: 'VALIDATION_FAILED' });

    const meAfterInvalid = await request(testApp.app.getHttpServer())
      .get('/api/v1/me')
      .set('Cookie', cookie.cookiePair);
    expect(meAfterInvalid.status).toBe(200);
    expect(meAfterInvalid.body).toMatchObject({
      full_name: 'Nguyễn Văn Hồ Sơ',
      email: 'hoso@example.com',
      phone: '0900000222',
      locale: 'en',
    });
  });

  it('handles concurrent first-time PUT /me/preferences without 500 or duplicate rows', async () => {
    const user = await insertTestUser(testApp.db, {
      username: 'pref.concurrent',
      password: 'PrefConcurrentPass#1',
    });

    const loginRes = await request(testApp.app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ username: user.username, password: user.password });
    expect(loginRes.status).toBe(200);
    const cookie = extractSessionCookie(loginRes.headers['set-cookie']);
    const csrf = (loginRes.body as { user: { csrf_token: string } }).user.csrf_token;

    const [res1, res2] = await Promise.all([
      request(testApp.app.getHttpServer())
        .put('/api/v1/me/preferences')
        .set('Cookie', cookie.cookiePair)
        .set('X-CSRF-Token', csrf)
        .send({
          screen_code: 'EQ-02',
          columns_json: ['serial_no', 'station_id'],
          filters_json: { status: 'ACTIVE' },
        }),
      request(testApp.app.getHttpServer())
        .put('/api/v1/me/preferences')
        .set('Cookie', cookie.cookiePair)
        .set('X-CSRF-Token', csrf)
        .send({
          screen_code: 'EQ-02',
          columns_json: ['serial_no', 'terminal_no'],
          filters_json: { status: 'BROKEN' },
        }),
    ]);

    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);

    const rows = await testApp.db
      .select()
      .from(userPreferences)
      .where(and(eq(userPreferences.user_id, user.id), eq(userPreferences.screen_code, 'EQ-02')));
    expect(rows).toHaveLength(1);
  });
});
