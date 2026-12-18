import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { stations, systemSettings, userSessions } from '../../src/modules/m1-platform/schema.js';
import {
  assignRolesToUser,
  createAndLoginUser,
  insertTestStation,
  type LoggedInTestUser,
} from '../helpers/rbac.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { extractSessionCookie, insertTestUser } from '../helpers/test-user.js';
import {
  awaitSensitiveRequest,
  getAuditRowsAfter,
  getMaxAuditId,
} from '../helpers/writer-verification.js';

interface SessionCreds {
  cookie: string;
  csrfToken: string;
  sessionId: string;
}

async function loginWithClient(
  testApp: TestApp,
  userId: number,
  username: string,
  password: string,
  clientType?: 'WEB' | 'APP',
): Promise<SessionCreds> {
  const server = testApp.app.getHttpServer();
  const req = request(server).post('/api/v1/auth/login');
  if (clientType !== undefined) {
    req.set('X-VPM-Client', clientType === 'APP' ? 'app' : 'web');
  }
  const res = await awaitSensitiveRequest(
    `Login ${username} (${clientType ?? 'default'})`,
    req.send({ username, password }),
  );
  if (res.status !== 200) {
    throw new Error(`Login failed for ${username}: HTTP ${res.status}`);
  }
  const { cookiePair } = extractSessionCookie(res.headers['set-cookie']);
  const csrfToken = (res.body as { user: { csrf_token: string } }).user.csrf_token;

  const rows = await testApp.db
    .select({ id: userSessions.id, created_at: userSessions.created_at })
    .from(userSessions)
    .where(eq(userSessions.user_id, userId));
  rows.sort((a, b) => a.created_at.getTime() - b.created_at.getTime());
  const latest = rows[rows.length - 1];
  if (!latest) {
    throw new Error(`No session row found for ${username}`);
  }
  return { cookie: cookiePair, csrfToken, sessionId: latest.id };
}

describe(
  'M1 APP Session Admin Boundary & Idle Session Revocation (#113)',
  { timeout: 20_000 },
  () => {
    let testApp: TestApp;
    let rootStation: { id: number; name: string; parent_id: number | null };
    let childStation: { id: number; name: string; parent_id: number | null };

    let adminWeb: SessionCreds;
    let adminApp: SessionCreds;
    let coordApp: LoggedInTestUser;

    beforeAll(async () => {
      testApp = await createTestApp();
      const server = testApp.app.getHttpServer();

      rootStation = await insertTestStation(testApp.db, {
        name: 'HN Boundary Root',
        type: 'OPT',
        province: 'Hà Nội',
        city: 'Hà Nội',
      });
      childStation = await insertTestStation(testApp.db, {
        name: 'HN Boundary Child',
        type: 'BRANCH',
        parent_id: rootStation.id,
        province: 'Hà Nội',
        city: 'Hà Nội',
      });

      const admin = await insertTestUser(testApp.db, {
        username: 'app.admin.boundary',
        full_name: 'App Admin Boundary',
        all_stations: true,
      });
      await assignRolesToUser(testApp.db, admin.id, ['ADMIN']);

      adminWeb = await loginWithClient(testApp, admin.id, admin.username, admin.password, 'WEB');
      adminApp = await loginWithClient(testApp, admin.id, admin.username, admin.password, 'APP');

      coordApp = await createAndLoginUser(testApp.db, server, {
        username: 'app.coord.boundary',
        full_name: 'App Coord Boundary',
        roleCodes: ['COORD'],
        stationIds: [rootStation.id],
        clientType: 'APP',
      });
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    afterAll(async () => {
      await testApp.close();
    });

    it('rejects POST /stations and PUT /stations/:id from an ADMIN APP session with 403 WEB_SESSION_REQUIRED, leaves data unchanged, and writes no audit log', async () => {
      const server = testApp.app.getHttpServer();
      const maxAuditBefore = await getMaxAuditId(testApp.db);

      const createRes = await awaitSensitiveRequest(
        'APP POST /stations',
        request(server)
          .post('/api/v1/stations')
          .set('Cookie', adminApp.cookie)
          .set('X-CSRF-Token', adminApp.csrfToken)
          .set('X-VPM-Client', 'web')
          .send({
            name: 'APP Blocked Station',
            type: 'BRANCH',
            parent_id: rootStation.id,
            province: 'Hà Nội',
            city: 'Hà Nội',
            active: true,
          }),
      );
      expect(createRes.status).toBe(403);
      expect(createRes.body).toMatchObject({ code: 'WEB_SESSION_REQUIRED' });

      const createdRows = await testApp.db
        .select({ id: stations.id })
        .from(stations)
        .where(eq(stations.name, 'APP Blocked Station'));
      expect(createdRows).toHaveLength(0);

      const updateRes = await awaitSensitiveRequest(
        'APP PUT /stations/:id',
        request(server)
          .put(`/api/v1/stations/${childStation.id}`)
          .set('Cookie', adminApp.cookie)
          .set('X-CSRF-Token', adminApp.csrfToken)
          .set('X-VPM-Client', 'web')
          .send({
            parent_id: null,
            name: 'Tampered From App',
            type: 'OPT',
            province: 'Đà Nẵng',
            city: 'Đà Nẵng',
            active: false,
          }),
      );
      expect(updateRes.status).toBe(403);
      expect(updateRes.body).toMatchObject({ code: 'WEB_SESSION_REQUIRED' });

      const listAfter = await request(server)
        .get('/api/v1/stations')
        .set('Cookie', adminWeb.cookie);
      expect(listAfter.status).toBe(200);
      const unchangedChild = (
        listAfter.body as Array<{
          id: number;
          parent_id: number | null;
          name: string;
          type: string;
          active: boolean;
        }>
      ).find((s) => s.id === childStation.id);
      expect(unchangedChild).toMatchObject({
        id: childStation.id,
        parent_id: rootStation.id,
        name: 'HN Boundary Child',
        type: 'BRANCH',
        active: true,
      });

      expect(await getAuditRowsAfter(testApp.db, maxAuditBefore)).toHaveLength(0);
    });

    it('allows POST /stations and PUT /stations/:id from an ADMIN WEB session, keeps GET /stations 200 from APP, and returns 403 FORBIDDEN for non-station.manage from APP', async () => {
      const server = testApp.app.getHttpServer();

      const getFromApp = await request(server)
        .get('/api/v1/stations')
        .set('Cookie', adminApp.cookie);
      expect(getFromApp.status).toBe(200);
      expect((getFromApp.body as Array<{ id: number }>).some((s) => s.id === rootStation.id)).toBe(
        true,
      );

      const noPermPost = await awaitSensitiveRequest(
        'Unauth APP POST /stations',
        request(server)
          .post('/api/v1/stations')
          .set('Cookie', coordApp.cookie)
          .set('X-CSRF-Token', coordApp.csrfToken)
          .send({
            name: 'Coord Blocked Station',
            type: 'BRANCH',
            parent_id: rootStation.id,
          }),
      );
      expect(noPermPost.status).toBe(403);
      expect(noPermPost.body).toMatchObject({ code: 'FORBIDDEN' });

      const noPermPut = await awaitSensitiveRequest(
        'Unauth APP PUT /stations/:id',
        request(server)
          .put(`/api/v1/stations/${childStation.id}`)
          .set('Cookie', coordApp.cookie)
          .set('X-CSRF-Token', coordApp.csrfToken)
          .send({
            parent_id: rootStation.id,
            name: 'Coord Tampered',
            type: 'BRANCH',
            active: true,
          }),
      );
      expect(noPermPut.status).toBe(403);
      expect(noPermPut.body).toMatchObject({ code: 'FORBIDDEN' });

      const createFromWeb = await request(server)
        .post('/api/v1/stations')
        .set('Cookie', adminWeb.cookie)
        .set('X-CSRF-Token', adminWeb.csrfToken)
        .set('X-VPM-Client', 'app')
        .send({
          name: 'WEB Created Station',
          type: 'BRANCH',
          parent_id: rootStation.id,
          province: 'Hà Nội',
          city: 'Hà Nội',
          active: true,
        });
      expect(createFromWeb.status).toBe(201);
      const createdId = (createFromWeb.body as { id: number }).id;

      const updateFromWeb = await request(server)
        .put(`/api/v1/stations/${createdId}`)
        .set('Cookie', adminWeb.cookie)
        .set('X-CSRF-Token', adminWeb.csrfToken)
        .set('X-VPM-Client', 'app')
        .send({
          parent_id: rootStation.id,
          name: 'WEB Updated Station',
          type: 'BRANCH',
          province: 'Hà Nội',
          city: 'Hà Nội',
          active: true,
        });
      expect(updateFromWeb.status).toBe(200);
      expect(updateFromWeb.body).toMatchObject({
        id: createdId,
        name: 'WEB Updated Station',
      });
    });

    it('rejects PUT /settings from an ADMIN APP session with 403 WEB_SESSION_REQUIRED, keeps values unchanged, keeps GET /settings 200 on APP, and allows PUT /settings from WEB', async () => {
      const server = testApp.app.getHttpServer();

      const getFromApp = await request(server)
        .get('/api/v1/settings')
        .set('Cookie', adminApp.cookie);
      expect(getFromApp.status).toBe(200);

      const noPermPut = await awaitSensitiveRequest(
        'Unauth APP PUT /settings',
        request(server)
          .put('/api/v1/settings')
          .set('Cookie', coordApp.cookie)
          .set('X-CSRF-Token', coordApp.csrfToken)
          .send({ 'auth.session_idle_minutes': 480 }),
      );
      expect(noPermPut.status).toBe(403);
      expect(noPermPut.body).toMatchObject({ code: 'FORBIDDEN' });

      const maxAuditBefore = await getMaxAuditId(testApp.db);

      const appPut = await awaitSensitiveRequest(
        'APP PUT /settings',
        request(server)
          .put('/api/v1/settings')
          .set('Cookie', adminApp.cookie)
          .set('X-CSRF-Token', adminApp.csrfToken)
          .set('X-VPM-Client', 'web')
          .send({ 'auth.session_idle_minutes': 480 }),
      );
      expect(appPut.status).toBe(403);
      expect(appPut.body).toMatchObject({ code: 'WEB_SESSION_REQUIRED' });

      const getAfterAppPut = await request(server)
        .get('/api/v1/settings')
        .set('Cookie', adminWeb.cookie);
      expect(getAfterAppPut.status).toBe(200);
      expect(getAfterAppPut.body).toMatchObject({
        'auth.session_idle_minutes': { value: 30, default: 30 },
      });
      expect(await getAuditRowsAfter(testApp.db, maxAuditBefore)).toHaveLength(0);

      const webPut = await request(server)
        .put('/api/v1/settings')
        .set('Cookie', adminWeb.cookie)
        .set('X-CSRF-Token', adminWeb.csrfToken)
        .set('X-VPM-Client', 'app')
        .send({ bam_don_threshold_seconds: 90 });
      expect(webPut.status).toBe(200);
      expect(webPut.body).toMatchObject({
        bam_don_threshold_seconds: { value: 90, default: 60 },
      });
    });

    it('revokes idle-expired sessions in the same tx when auth.session_idle_minutes changes (existing row and default row), without revoking active sessions or on unrelated settings updates', async () => {
      const server = testApp.app.getHttpServer();

      // Ensure auth.session_idle_minutes is explicitly saved as 30 first
      const initIdleRes = await request(server)
        .put('/api/v1/settings')
        .set('Cookie', adminWeb.cookie)
        .set('X-CSRF-Token', adminWeb.csrfToken)
        .send({ 'auth.session_idle_minutes': 30 });
      expect(initIdleRes.status).toBe(200);

      const userA = await insertTestUser(testApp.db, {
        username: 'idle.revoke.user.a',
        full_name: 'Idle User A',
      });
      await assignRolesToUser(testApp.db, userA.id, ['ENG']);
      const sessionA = await loginWithClient(
        testApp,
        userA.id,
        userA.username,
        userA.password,
        'WEB',
      );

      const userB = await insertTestUser(testApp.db, {
        username: 'idle.revoke.user.b',
        full_name: 'Idle User B',
      });
      await assignRolesToUser(testApp.db, userB.id, ['ENG']);
      const sessionB = await loginWithClient(
        testApp,
        userB.id,
        userB.username,
        userB.password,
        'WEB',
      );

      const userC = await insertTestUser(testApp.db, {
        username: 'idle.revoke.user.c',
        full_name: 'Idle User C',
      });
      await assignRolesToUser(testApp.db, userC.id, ['ENG']);
      const sessionC = await loginWithClient(
        testApp,
        userC.id,
        userC.username,
        userC.password,
        'WEB',
      );

      const nowMs = Date.now();
      const expiredLastSeen = new Date(nowMs - 45 * 60 * 1000);
      const activeLastSeen = new Date(nowMs - 10 * 60 * 1000);
      const alreadyRevokedAt = new Date(nowMs - 60 * 60 * 1000);

      await testApp.db
        .update(userSessions)
        .set({ last_seen_at: expiredLastSeen })
        .where(eq(userSessions.id, sessionA.sessionId));
      await testApp.db
        .update(userSessions)
        .set({ last_seen_at: activeLastSeen })
        .where(eq(userSessions.id, sessionB.sessionId));
      await testApp.db
        .update(userSessions)
        .set({
          last_seen_at: new Date(nowMs - 90 * 60 * 1000),
          revoked_at: alreadyRevokedAt,
        })
        .where(eq(userSessions.id, sessionC.sessionId));

      // Changing an unrelated setting must NOT revoke any session
      const otherSettingRes = await request(server)
        .put('/api/v1/settings')
        .set('Cookie', adminWeb.cookie)
        .set('X-CSRF-Token', adminWeb.csrfToken)
        .send({ offline_max_delay_hours: 36 });
      expect(otherSettingRes.status).toBe(200);

      const [aAfterOther] = await testApp.db
        .select({ revoked_at: userSessions.revoked_at })
        .from(userSessions)
        .where(eq(userSessions.id, sessionA.sessionId));
      expect(aAfterOther?.revoked_at).toBeNull();

      // Saving the same auth.session_idle_minutes value (30 -> 30) must NOT revoke any session
      const sameIdleRes = await request(server)
        .put('/api/v1/settings')
        .set('Cookie', adminWeb.cookie)
        .set('X-CSRF-Token', adminWeb.csrfToken)
        .send({ 'auth.session_idle_minutes': 30 });
      expect(sameIdleRes.status).toBe(200);

      const [aAfterSame] = await testApp.db
        .select({ revoked_at: userSessions.revoked_at })
        .from(userSessions)
        .where(eq(userSessions.id, sessionA.sessionId));
      expect(aAfterSame?.revoked_at).toBeNull();

      // Widening auth.session_idle_minutes from 30 -> 480 must revoke session A, keep B and adminWeb active
      const widenRes = await request(server)
        .put('/api/v1/settings')
        .set('Cookie', adminWeb.cookie)
        .set('X-CSRF-Token', adminWeb.csrfToken)
        .send({ 'auth.session_idle_minutes': 480 });
      expect(widenRes.status).toBe(200);
      expect(widenRes.body).toMatchObject({
        'auth.session_idle_minutes': { value: 480, default: 30 },
      });

      const meA = await awaitSensitiveRequest(
        'Session A GET /me after idle widen',
        request(server).get('/api/v1/me').set('Cookie', sessionA.cookie),
      );
      expect(meA.status).toBe(401);

      const meB = await awaitSensitiveRequest(
        'Session B GET /me after idle widen',
        request(server).get('/api/v1/me').set('Cookie', sessionB.cookie),
      );
      expect(meB.status).toBe(200);

      const meAdmin = await awaitSensitiveRequest(
        'Admin WEB GET /me after idle widen',
        request(server).get('/api/v1/me').set('Cookie', adminWeb.cookie),
      );
      expect(meAdmin.status).toBe(200);

      const [aAfterWiden] = await testApp.db
        .select({ revoked_at: userSessions.revoked_at })
        .from(userSessions)
        .where(eq(userSessions.id, sessionA.sessionId));
      const [bAfterWiden] = await testApp.db
        .select({ revoked_at: userSessions.revoked_at })
        .from(userSessions)
        .where(eq(userSessions.id, sessionB.sessionId));
      const [cAfterWiden] = await testApp.db
        .select({ revoked_at: userSessions.revoked_at })
        .from(userSessions)
        .where(eq(userSessions.id, sessionC.sessionId));

      expect(aAfterWiden?.revoked_at).not.toBeNull();
      expect(bAfterWiden?.revoked_at).toBeNull();
      expect(cAfterWiden?.revoked_at?.getTime()).toBe(alreadyRevokedAt.getTime());

      // Also verify when no DB row exists yet (falls back to default 30 -> 120)
      await testApp.db
        .delete(systemSettings)
        .where(eq(systemSettings.key, 'auth.session_idle_minutes'));

      const userD = await insertTestUser(testApp.db, {
        username: 'idle.revoke.user.d',
        full_name: 'Idle User D',
      });
      await assignRolesToUser(testApp.db, userD.id, ['ENG']);
      const sessionD = await loginWithClient(
        testApp,
        userD.id,
        userD.username,
        userD.password,
        'WEB',
      );

      const userE = await insertTestUser(testApp.db, {
        username: 'idle.revoke.user.e',
        full_name: 'Idle User E',
      });
      await assignRolesToUser(testApp.db, userE.id, ['ENG']);
      const sessionE = await loginWithClient(
        testApp,
        userE.id,
        userE.username,
        userE.password,
        'WEB',
      );

      const nowMs2 = Date.now();
      await testApp.db
        .update(userSessions)
        .set({ last_seen_at: new Date(nowMs2 - 45 * 60 * 1000) })
        .where(eq(userSessions.id, sessionD.sessionId));
      await testApp.db
        .update(userSessions)
        .set({ last_seen_at: new Date(nowMs2 - 10 * 60 * 1000) })
        .where(eq(userSessions.id, sessionE.sessionId));

      const widenFromDefaultRes = await request(server)
        .put('/api/v1/settings')
        .set('Cookie', adminWeb.cookie)
        .set('X-CSRF-Token', adminWeb.csrfToken)
        .send({ 'auth.session_idle_minutes': 120 });
      expect(widenFromDefaultRes.status).toBe(200);

      const meD = await awaitSensitiveRequest(
        'Session D GET /me after default idle widen',
        request(server).get('/api/v1/me').set('Cookie', sessionD.cookie),
      );
      expect(meD.status).toBe(401);

      const meE = await awaitSensitiveRequest(
        'Session E GET /me after default idle widen',
        request(server).get('/api/v1/me').set('Cookie', sessionE.cookie),
      );
      expect(meE.status).toBe(200);

      const [dAfterWiden] = await testApp.db
        .select({ revoked_at: userSessions.revoked_at })
        .from(userSessions)
        .where(eq(userSessions.id, sessionD.sessionId));
      const [eAfterWiden] = await testApp.db
        .select({ revoked_at: userSessions.revoked_at })
        .from(userSessions)
        .where(eq(userSessions.id, sessionE.sessionId));
      expect(dAfterWiden?.revoked_at).not.toBeNull();
      expect(eAfterWiden?.revoked_at).toBeNull();
    });
  },
);
