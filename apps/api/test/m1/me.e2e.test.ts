import { and, asc, eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';
import { auditLog, userPreferences } from '../../src/modules/m1-platform/schema.js';
import { raceFirstSaves } from '../helpers/first-save.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { extractSessionCookie, insertTestUser } from '../helpers/test-user.js';
import { expectSafeMatch } from '../helpers/auth-assertions.js';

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
    expectSafeEqual(
      emptyPref.body,
      {
        screen_code: 'EQ-01',
        columns_json: null,
        filters_json: null,
      },
      'emptyPref body must equal the expected value (body withheld)',
    );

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
    expectSafeEqual(
      putPref1.body,
      {
        screen_code: 'EQ-01',
        columns_json: ['serial_no', 'terminal_no', 'station_id'],
        filters_json: { equipment_status: 'IN_USE', page_size: 100 },
      },
      'putPref1 body must equal the expected value (body withheld)',
    );

    const getPref1 = await request(testApp.app.getHttpServer())
      .get('/api/v1/me/preferences?screen_code=EQ-01')
      .set('Cookie', cookie1.cookiePair);
    expect(getPref1.status).toBe(200);
    expectSafeEqual(
      getPref1.body,
      {
        screen_code: 'EQ-01',
        columns_json: ['serial_no', 'terminal_no', 'station_id'],
        filters_json: { equipment_status: 'IN_USE', page_size: 100 },
      },
      'getPref1 body must equal the expected value (body withheld)',
    );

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
    expectSafeEqual(
      putPref1Updated.body,
      {
        screen_code: 'EQ-01',
        columns_json: ['serial_no'],
        filters_json: {},
      },
      'putPref1Updated body must equal the expected value (body withheld)',
    );

    const user2Pref = await request(testApp.app.getHttpServer())
      .get('/api/v1/me/preferences?screen_code=EQ-01')
      .set('Cookie', cookie2.cookiePair);
    expect(user2Pref.status).toBe(200);
    expectSafeEqual(
      user2Pref.body,
      {
        screen_code: 'EQ-01',
        columns_json: null,
        filters_json: null,
      },
      'user2Pref body must equal the expected value (body withheld)',
    );

    // Preference create (4 fields) + update (2 changed fields) wrote 6 audit_log entries in order
    const prefAudits = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity, 'user_preference'))
      .orderBy(asc(auditLog.id));
    expect(prefAudits.length).toBe(6);
    expectSafeEqual(
      prefAudits.map((row) => ({ field: row.field, user_id: row.user_id })),
      [
        { field: 'user_id', user_id: user1.id },
        { field: 'screen_code', user_id: user1.id },
        { field: 'columns_json', user_id: user1.id },
        { field: 'filters_json', user_id: user1.id },
        { field: 'columns_json', user_id: user1.id },
        { field: 'filters_json', user_id: user1.id },
      ],
      'prefAudits.map row must match the expected value (value withheld)',
    );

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
    expectSafeMatch(
      badScreenPut.body,
      { code: 'VALIDATION_FAILED' },
      'badScreenPut body must match the expected value (body withheld)',
    );

    const badScreenGet = await request(testApp.app.getHttpServer())
      .get('/api/v1/me/preferences?screen_code=eq01')
      .set('Cookie', cookie1.cookiePair);
    expect(badScreenGet.status).toBe(400);
    expectSafeMatch(
      badScreenGet.body,
      { code: 'VALIDATION_FAILED' },
      'badScreenGet body must match the expected value (body withheld)',
    );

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
    expectSafeMatch(
      tooManyCols.body,
      { code: 'VALIDATION_FAILED' },
      'tooManyCols body must match the expected value (body withheld)',
    );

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
    expectSafeMatch(
      hugeFilter.body,
      { code: 'VALIDATION_FAILED' },
      'hugeFilter body must match the expected value (body withheld)',
    );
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
    expectSafeEqual(
      putRes.body,
      {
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
      },
      'PUT /me response must match updated profile',
    );

    const userAudits = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity_id, String(user.id)))
      .orderBy(asc(auditLog.id));
    const profileAudits = userAudits.filter((a) => a.entity === 'user');
    expect(profileAudits.length).toBe(1);
    expectSafeEqual(
      profileAudits[0] && {
        entity: profileAudits[0].entity,
        entity_id: profileAudits[0].entity_id,
        field: profileAudits[0].field,
        old_value: profileAudits[0].old_value,
        new_value: profileAudits[0].new_value,
        user_id: profileAudits[0].user_id,
        source: profileAudits[0].source,
      },
      {
        entity: 'user',
        entity_id: String(user.id),
        field: 'locale',
        old_value: 'vi',
        new_value: 'en',
        user_id: user.id,
        source: 'WEB',
      },
      'PUT /me must audit locale change',
    );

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
    expectSafeMatch(
      missingEmailRes.body,
      { code: 'VALIDATION_FAILED' },
      'missingEmailRes body must match the expected value (body withheld)',
    );

    const meAfterInvalid = await request(testApp.app.getHttpServer())
      .get('/api/v1/me')
      .set('Cookie', cookie.cookiePair);
    expect(meAfterInvalid.status).toBe(200);
    const meAfterBody = meAfterInvalid.body as Record<string, unknown> | null;
    expectSafeEqual(
      meAfterBody && {
        full_name: meAfterBody['full_name'],
        email: meAfterBody['email'],
        phone: meAfterBody['phone'],
        locale: meAfterBody['locale'],
      },
      {
        full_name: 'Nguyễn Văn Hồ Sơ',
        email: 'hoso@example.com',
        phone: '0900000222',
        locale: 'en',
      },
      'GET /me must remain unchanged after invalid PUT /me',
    );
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

    const [res1, res2] = await raceFirstSaves(
      'EQ-02',
      () =>
        request(testApp.app.getHttpServer())
          .put('/api/v1/me/preferences')
          .set('Cookie', cookie.cookiePair)
          .set('X-CSRF-Token', csrf)
          .send({
            screen_code: 'EQ-02',
            columns_json: ['serial_no', 'station_id'],
            filters_json: { status: 'ACTIVE' },
          }),
      () =>
        request(testApp.app.getHttpServer())
          .put('/api/v1/me/preferences')
          .set('Cookie', cookie.cookiePair)
          .set('X-CSRF-Token', csrf)
          .send({
            screen_code: 'EQ-02',
            columns_json: ['serial_no', 'terminal_no'],
            filters_json: { status: 'BROKEN' },
          }),
    );

    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);

    const rows = await testApp.db
      .select()
      .from(userPreferences)
      .where(and(eq(userPreferences.user_id, user.id), eq(userPreferences.screen_code, 'EQ-02')));
    expect(rows.length).toBe(1);
    const prefRow = rows[0];
    expect(prefRow).toBeDefined();

    // Verify audit chain: 1st tx creates (old_value=null), 2nd tx updates (old_value=1st new_value), no duplicate creates
    const prefAudits = await testApp.db
      .select()
      .from(auditLog)
      .where(
        and(eq(auditLog.entity, 'user_preference'), eq(auditLog.entity_id, String(prefRow!.id))),
      )
      .orderBy(asc(auditLog.id));
    expect(prefAudits.length).toBe(6);

    const userIdAudits = prefAudits.filter((a) => a.field === 'user_id');
    const screenCodeAudits = prefAudits.filter((a) => a.field === 'screen_code');
    expect(userIdAudits.length).toBe(1);
    expectSafe(
      Object.is(userIdAudits[0]?.old_value, null),
      'userIdAudits[0].old_value must match the expected value (value withheld)',
    );
    expect(screenCodeAudits.length).toBe(1);
    expectSafe(
      Object.is(screenCodeAudits[0]?.old_value, null),
      'screenCodeAudits[0].old_value must match the expected value (value withheld)',
    );

    const colAudits = prefAudits.filter((a) => a.field === 'columns_json');
    expect(colAudits.length).toBe(2);
    expectSafe(colAudits[0]?.old_value === null, 'first columns_json audit old_value must be null');
    expectSafe(
      colAudits[1]?.old_value === colAudits[0]?.new_value,
      'second columns_json audit old_value must chain from first new_value',
    );
    expectSafe(
      colAudits[1]?.new_value !== colAudits[0]?.new_value,
      'second columns_json audit new_value must differ from first',
    );
    expectSafeEqual(
      new Set([colAudits[0]?.new_value, colAudits[1]?.new_value]),
      new Set([
        JSON.stringify(['serial_no', 'station_id']),
        JSON.stringify(['serial_no', 'terminal_no']),
      ]),
      'columns_json audit new_values must cover both concurrent saves',
    );
    expectSafe(
      JSON.stringify(prefRow!.columns_json) === colAudits[1]?.new_value,
      'stored columns_json must match second audit new_value',
    );

    const filterAudits = prefAudits.filter((a) => a.field === 'filters_json');
    expect(filterAudits.length).toBe(2);
    expectSafe(
      filterAudits[0]?.old_value === null,
      'first filters_json audit old_value must be null',
    );
    expectSafe(
      filterAudits[1]?.old_value === filterAudits[0]?.new_value,
      'second filters_json audit old_value must chain from first new_value',
    );
    expectSafe(
      filterAudits[1]?.new_value !== filterAudits[0]?.new_value,
      'second filters_json audit new_value must differ from first',
    );
    expectSafeEqual(
      new Set([filterAudits[0]?.new_value, filterAudits[1]?.new_value]),
      new Set([JSON.stringify({ status: 'ACTIVE' }), JSON.stringify({ status: 'BROKEN' })]),
      'filters_json audit new_values must cover both concurrent saves',
    );
    expectSafe(
      JSON.stringify(prefRow!.filters_json) === filterAudits[1]?.new_value,
      'stored filters_json must match second audit new_value',
    );
  });

  it('does not burn identity sequence values on repeated updates to an existing preference', async () => {
    const user = await insertTestUser(testApp.db, {
      username: 'pref.seq.check',
      password: 'PrefSeqCheckPass#1',
    });

    const loginRes = await request(testApp.app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ username: user.username, password: user.password });
    expect(loginRes.status).toBe(200);
    const cookie = extractSessionCookie(loginRes.headers['set-cookie']);
    const csrf = (loginRes.body as { user: { csrf_token: string } }).user.csrf_token;

    const create1 = await request(testApp.app.getHttpServer())
      .put('/api/v1/me/preferences')
      .set('Cookie', cookie.cookiePair)
      .set('X-CSRF-Token', csrf)
      .send({ screen_code: 'EQ-10', columns_json: ['c0'], filters_json: { step: 0 } });
    expect(create1.status).toBe(200);

    for (let i = 1; i <= 5; i += 1) {
      const upd = await request(testApp.app.getHttpServer())
        .put('/api/v1/me/preferences')
        .set('Cookie', cookie.cookiePair)
        .set('X-CSRF-Token', csrf)
        .send({ screen_code: 'EQ-10', columns_json: [`c${i}`], filters_json: { step: i } });
      expect(upd.status).toBe(200);
    }

    const create2 = await request(testApp.app.getHttpServer())
      .put('/api/v1/me/preferences')
      .set('Cookie', cookie.cookiePair)
      .set('X-CSRF-Token', csrf)
      .send({ screen_code: 'EQ-11', columns_json: ['other'], filters_json: {} });
    expect(create2.status).toBe(200);

    const [row1] = await testApp.db
      .select()
      .from(userPreferences)
      .where(and(eq(userPreferences.user_id, user.id), eq(userPreferences.screen_code, 'EQ-10')));
    const [row2] = await testApp.db
      .select()
      .from(userPreferences)
      .where(and(eq(userPreferences.user_id, user.id), eq(userPreferences.screen_code, 'EQ-11')));
    expect(row1).toBeDefined();
    expect(row2).toBeDefined();
    expect(row2!.id).toBe(row1!.id + 1);
  });
});
