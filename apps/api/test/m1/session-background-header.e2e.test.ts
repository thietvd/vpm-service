import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { userSessions } from '../../src/modules/m1-platform/schema.js';
import { assignRolesToUser } from '../helpers/rbac.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { insertTestUser } from '../helpers/test-user.js';
import {
  awaitSensitiveRequest,
  loginFresh,
  type FreshLoginSession,
} from '../helpers/writer-verification.js';

const MINUTE_MS = 60 * 1000;

describe(
  'Task 11E (API): X-VPM-Background header skips last_seen_at touch on GET only (T11-16)',
  { timeout: 25_000 },
  () => {
    let testApp: TestApp;
    let userSeq = 0;

    beforeAll(async () => {
      testApp = await createTestApp();
    });

    afterAll(async () => {
      await testApp.close();
    });

    async function createAdminSession(): Promise<{
      userId: number;
      session: FreshLoginSession;
    }> {
      userSeq += 1;
      const user = await insertTestUser(testApp.db, {
        username: `bg.header.admin.${userSeq}`,
        all_stations: true,
      });
      await assignRolesToUser(testApp.db, user.id, ['ADMIN']);
      const session = await loginFresh(
        testApp.db,
        testApp.app.getHttpServer(),
        user.username,
        user.password,
      );
      return { userId: user.id, session };
    }

    async function setLastSeenAt(sessionId: string, at: Date): Promise<void> {
      await testApp.db
        .update(userSessions)
        .set({ last_seen_at: at })
        .where(eq(userSessions.id, sessionId));
    }

    async function getLastSeenAt(sessionId: string): Promise<Date> {
      const [row] = await testApp.db
        .select({ last_seen_at: userSessions.last_seen_at })
        .from(userSessions)
        .where(eq(userSessions.id, sessionId));
      expect(row).toBeDefined();
      return row!.last_seen_at;
    }

    it('T11-16: GET with X-VPM-Background: 1 returns 200 and does NOT update last_seen_at', async () => {
      const { session } = await createAdminSession();
      const past = new Date(Date.now() - 5 * MINUTE_MS);
      await setLastSeenAt(session.sessionId, past);

      const res = await awaitSensitiveRequest(
        'GET /api/v1/me (background=1)',
        request(testApp.app.getHttpServer())
          .get('/api/v1/me')
          .set('Connection', 'close')
          .set('Cookie', session.cookie)
          .set('X-VPM-Background', '1'),
      );

      expect(res.status).toBe(200);
      const after = await getLastSeenAt(session.sessionId);
      expect(after.getTime()).toBe(past.getTime());
    });

    it('T11-16: GET with X-VPM-Background: 1 still rejects idle-expired session with 401', async () => {
      const { session } = await createAdminSession();
      const expired = new Date(Date.now() - 31 * MINUTE_MS);
      await setLastSeenAt(session.sessionId, expired);

      const res = await awaitSensitiveRequest(
        'GET /api/v1/me (background=1, idle expired)',
        request(testApp.app.getHttpServer())
          .get('/api/v1/me')
          .set('Connection', 'close')
          .set('Cookie', session.cookie)
          .set('X-VPM-Background', '1'),
      );

      expect(res.status).toBe(401);
      const body = res.body as { code?: unknown } | null;
      expectSafe(body?.code === 'UNAUTHENTICATED', '401 code must be UNAUTHENTICATED');
      const after = await getLastSeenAt(session.sessionId);
      expect(after.getTime()).toBe(expired.getTime());
    });

    it('T11-16: GET without X-VPM-Background header updates last_seen_at', async () => {
      const { session } = await createAdminSession();
      const past = new Date(Date.now() - 5 * MINUTE_MS);
      await setLastSeenAt(session.sessionId, past);

      const res = await awaitSensitiveRequest(
        'GET /api/v1/me (no header)',
        request(testApp.app.getHttpServer())
          .get('/api/v1/me')
          .set('Connection', 'close')
          .set('Cookie', session.cookie),
      );

      expect(res.status).toBe(200);
      const after = await getLastSeenAt(session.sessionId);
      expect(after.getTime()).toBeGreaterThan(past.getTime());
    });

    it('T11-16: GET with X-VPM-Background: 0 (or non-"1" value) updates last_seen_at', async () => {
      const { session: s0 } = await createAdminSession();
      const past0 = new Date(Date.now() - 5 * MINUTE_MS);
      await setLastSeenAt(s0.sessionId, past0);

      const res0 = await awaitSensitiveRequest(
        'GET /api/v1/me (background=0)',
        request(testApp.app.getHttpServer())
          .get('/api/v1/me')
          .set('Connection', 'close')
          .set('Cookie', s0.cookie)
          .set('X-VPM-Background', '0'),
      );
      expect(res0.status).toBe(200);
      expect((await getLastSeenAt(s0.sessionId)).getTime()).toBeGreaterThan(past0.getTime());

      const { session: sTrue } = await createAdminSession();
      const pastTrue = new Date(Date.now() - 5 * MINUTE_MS);
      await setLastSeenAt(sTrue.sessionId, pastTrue);

      const resTrue = await awaitSensitiveRequest(
        'GET /api/v1/me (background=true)',
        request(testApp.app.getHttpServer())
          .get('/api/v1/me')
          .set('Connection', 'close')
          .set('Cookie', sTrue.cookie)
          .set('X-VPM-Background', 'true'),
      );
      expect(resTrue.status).toBe(200);
      expect((await getLastSeenAt(sTrue.sessionId)).getTime()).toBeGreaterThan(pastTrue.getTime());
    });

    it('T11-16: POST with X-VPM-Background: 1 still updates last_seen_at', async () => {
      const { session } = await createAdminSession();
      const past = new Date(Date.now() - 5 * MINUTE_MS);
      await setLastSeenAt(session.sessionId, past);

      const res = await awaitSensitiveRequest(
        'POST /api/v1/stations (background=1)',
        request(testApp.app.getHttpServer())
          .post('/api/v1/stations')
          .set('Connection', 'close')
          .set('Cookie', session.cookie)
          .set('X-CSRF-Token', session.csrfToken)
          .set('X-VPM-Background', '1')
          .send({ name: 'Background Station 1', type: 'OPT', parent_id: null }),
      );

      expect(res.status).toBe(201);
      const after = await getLastSeenAt(session.sessionId);
      expect(after.getTime()).toBeGreaterThan(past.getTime());
    });

    it('T11-16: PUT with X-VPM-Background: 1 still updates last_seen_at', async () => {
      const { session } = await createAdminSession();
      const past = new Date(Date.now() - 5 * MINUTE_MS);
      await setLastSeenAt(session.sessionId, past);

      const res = await awaitSensitiveRequest(
        'PUT /api/v1/me (background=1)',
        request(testApp.app.getHttpServer())
          .put('/api/v1/me')
          .set('Connection', 'close')
          .set('Cookie', session.cookie)
          .set('X-CSRF-Token', session.csrfToken)
          .set('X-VPM-Background', '1')
          .send({ full_name: 'Updated Background User', email: null, phone: null, locale: 'vi' }),
      );

      expect(res.status).toBe(200);
      const after = await getLastSeenAt(session.sessionId);
      expect(after.getTime()).toBeGreaterThan(past.getTime());
    });
  },
);
