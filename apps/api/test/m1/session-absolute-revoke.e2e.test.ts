import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { extractRows } from '../../src/db/pg-utils.js';
import { CallerVerificationService } from '../../src/modules/m1-platform/core/caller-verification.service.js';
import { systemSettings, userSessions } from '../../src/modules/m1-platform/schema.js';
import { raceBlockerThenWaiterOnAdvisoryLock } from '../helpers/advisory-race.js';
import { assignRolesToUser, createAndLoginUser, type LoggedInTestUser } from '../helpers/rbac.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { insertTestUser } from '../helpers/test-user.js';
import {
  awaitSensitiveRequest,
  captureTxSql,
  HAS_POSTGRES,
  loginFresh,
  type FreshLoginSession,
} from '../helpers/writer-verification.js';

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const EXPECTED_SETTINGS_WRITE_LOCK = [1003, 0] as const;

describe(
  'Task 11B: auth.session_absolute_hours revocation & settings lock (e2e)',
  { timeout: 25_000 },
  () => {
    let testApp: TestApp;
    let admin: LoggedInTestUser;
    let admin2: LoggedInTestUser;
    let userCounter = 0;

    beforeAll(async () => {
      testApp = await createTestApp();
      const server = testApp.app.getHttpServer();

      admin = await createAndLoginUser(testApp.db, server, {
        username: 'abs.revoke.admin1',
        all_stations: true,
        roleCodes: ['ADMIN'],
      });
      admin2 = await createAndLoginUser(testApp.db, server, {
        username: 'abs.revoke.admin2',
        all_stations: true,
        roleCodes: ['ADMIN'],
      });
    });

    afterAll(async () => {
      await testApp.close();
    });

    beforeEach(async () => {
      await testApp.db.delete(systemSettings);
    });

    afterEach(() => {
      vi.restoreAllMocks();
      vi.useRealTimers();
    });

    async function createWebSession(roleCodes: string[] = ['ENG']): Promise<{
      userId: number;
      session: FreshLoginSession;
    }> {
      userCounter += 1;
      const user = await insertTestUser(testApp.db, {
        username: `abs.revoke.user.${userCounter}`,
        all_stations: roleCodes.includes('ADMIN'),
      });
      await assignRolesToUser(testApp.db, user.id, roleCodes);
      const session = await loginFresh(
        testApp.db,
        testApp.app.getHttpServer(),
        user.username,
        user.password,
      );
      return { userId: user.id, session };
    }

    async function putSettings(
      caller: { cookie: string; csrfToken: string },
      body: Record<string, unknown>,
    ) {
      return awaitSensitiveRequest(
        'PUT /api/v1/settings',
        request(testApp.app.getHttpServer())
          .put('/api/v1/settings')
          .set('Connection', 'close')
          .set('Cookie', caller.cookie)
          .set('X-CSRF-Token', caller.csrfToken)
          .send(body),
      );
    }

    async function getMe(cookie: string) {
      return awaitSensitiveRequest(
        'GET /api/v1/me',
        request(testApp.app.getHttpServer())
          .get('/api/v1/me')
          .set('Connection', 'close')
          .set('Cookie', cookie),
      );
    }

    async function getRevokedAt(sessionId: string): Promise<Date | null> {
      const [row] = await testApp.db
        .select({ revoked_at: userSessions.revoked_at })
        .from(userSessions)
        .where(eq(userSessions.id, sessionId));
      expect(row).toBeDefined();
      return row!.revoked_at;
    }

    it('T11-04: 5h-old session stays 401 across 12 -> 4 -> 12 while 3h-old session stays 200', async () => {
      // Seed existing row at 12 so we exercise the update branch.
      expect((await putSettings(admin, { 'auth.session_absolute_hours': 12 })).status).toBe(200);

      const { session: s5h } = await createWebSession();
      const { session: s3h } = await createWebSession();

      const nowMs = Date.now();
      await testApp.db
        .update(userSessions)
        .set({ created_at: new Date(nowMs - 5 * HOUR_MS) })
        .where(eq(userSessions.id, s5h.sessionId));
      await testApp.db
        .update(userSessions)
        .set({ created_at: new Date(nowMs - 3 * HOUR_MS) })
        .where(eq(userSessions.id, s3h.sessionId));

      // Tighten 12 -> 4
      expect((await putSettings(admin, { 'auth.session_absolute_hours': 4 })).status).toBe(200);

      const s5hAfterTighten = await getMe(s5h.cookie);
      expect(s5hAfterTighten.status).toBe(401);
      expect(s5hAfterTighten.body).toMatchObject({ code: 'UNAUTHENTICATED' });
      expect(await getRevokedAt(s5h.sessionId)).toBeInstanceOf(Date);

      const s3hAfterTighten = await getMe(s3h.cookie);
      expect(s3hAfterTighten.status).toBe(200);
      expect(await getRevokedAt(s3h.sessionId)).toBeNull();

      // Widen back 4 -> 12: 5h-old session must NOT come back to life
      expect((await putSettings(admin, { 'auth.session_absolute_hours': 12 })).status).toBe(200);

      const s5hAfterWiden = await getMe(s5h.cookie);
      expect(s5hAfterWiden.status).toBe(401);
      expect(s5hAfterWiden.body).toMatchObject({ code: 'UNAUTHENTICATED' });

      const s3hAfterWiden = await getMe(s3h.cookie);
      expect(s3hAfterWiden.status).toBe(200);
      expect(await getRevokedAt(s3h.sessionId)).toBeNull();
    });

    it('T11-05: widening uses oldHours + 2m grace; tightening uses newHours without grace', async () => {
      const nowMs = Date.now();

      // Part 1: session created under 12, DB directly backdated to 5h ago and setting row set to 4 (session not yet revoked).
      // Plus 3h59m (inside 2m grace on widen -> revoked) and 3h50m (outside grace -> kept).
      const { session: s5h } = await createWebSession();
      const { session: s3h59mWiden } = await createWebSession();
      const { session: s3h50mWiden } = await createWebSession();

      await testApp.db
        .update(userSessions)
        .set({ created_at: new Date(nowMs - 5 * HOUR_MS) })
        .where(eq(userSessions.id, s5h.sessionId));
      await testApp.db
        .update(userSessions)
        .set({ created_at: new Date(nowMs - (3 * HOUR_MS + 59 * MINUTE_MS)) })
        .where(eq(userSessions.id, s3h59mWiden.sessionId));
      await testApp.db
        .update(userSessions)
        .set({ created_at: new Date(nowMs - (3 * HOUR_MS + 50 * MINUTE_MS)) })
        .where(eq(userSessions.id, s3h50mWiden.sessionId));

      const nowDate = new Date(nowMs);
      await testApp.db.insert(systemSettings).values({
        key: 'auth.session_absolute_hours',
        value: 4,
        created_at: nowDate,
        created_by: admin.id,
        updated_at: nowDate,
        updated_by: admin.id,
      });

      // Widen 4 -> 12
      expect((await putSettings(admin, { 'auth.session_absolute_hours': 12 })).status).toBe(200);

      const res5h = await getMe(s5h.cookie);
      expect(res5h.status).toBe(401);
      expect(res5h.body).toMatchObject({ code: 'UNAUTHENTICATED' });
      expect(await getRevokedAt(s5h.sessionId)).toBeInstanceOf(Date);

      expect(await getRevokedAt(s3h59mWiden.sessionId)).toBeInstanceOf(Date);
      expect((await getMe(s3h59mWiden.cookie)).status).toBe(401);

      expect(await getRevokedAt(s3h50mWiden.sessionId)).toBeNull();
      expect((await getMe(s3h50mWiden.cookie)).status).toBe(200);

      // Part 2: session 3h59m old, tighten 12 -> 4 -> must stay active (no grace on tighten).
      const { session: s3h59mTighten } = await createWebSession();
      await testApp.db
        .update(userSessions)
        .set({ created_at: new Date(Date.now() - (3 * HOUR_MS + 59 * MINUTE_MS)) })
        .where(eq(userSessions.id, s3h59mTighten.sessionId));

      expect((await putSettings(admin, { 'auth.session_absolute_hours': 4 })).status).toBe(200);

      expect(await getRevokedAt(s3h59mTighten.sessionId)).toBeNull();
      expect((await getMe(s3h59mTighten.cookie)).status).toBe(200);
    });

    it('T11-06: missing setting row tightens from default 12 -> 4 immediately, and saving unchanged default 12 does not revoke', async () => {
      // Subcase A: no row in system_setting, save exact default 12 with a 13h-old session in DB -> revoked_at stays null
      const { session: s13h } = await createWebSession();
      await testApp.db
        .update(userSessions)
        .set({ created_at: new Date(Date.now() - 13 * HOUR_MS) })
        .where(eq(userSessions.id, s13h.sessionId));

      expect((await putSettings(admin, { 'auth.session_absolute_hours': 12 })).status).toBe(200);
      expect(await getRevokedAt(s13h.sessionId)).toBeNull();

      // Clear system_setting row again for Subcase B: no row, 5h-old session, tighten 12 -> 4 -> revoked immediately
      await testApp.db.delete(systemSettings);
      const { session: s5h } = await createWebSession();
      await testApp.db
        .update(userSessions)
        .set({ created_at: new Date(Date.now() - 5 * HOUR_MS) })
        .where(eq(userSessions.id, s5h.sessionId));

      expect((await putSettings(admin, { 'auth.session_absolute_hours': 4 })).status).toBe(200);
      // Revoked immediately after tighten
      expect(await getRevokedAt(s5h.sessionId)).toBeInstanceOf(Date);
      expect((await getMe(s5h.cookie)).status).toBe(401);

      // Widen 4 -> 12: still 401
      expect((await putSettings(admin, { 'auth.session_absolute_hours': 12 })).status).toBe(200);
      expect((await getMe(s5h.cookie)).status).toBe(401);
    });

    it('T11-07: saving admin whose session is 5h old gets 200 on 12 -> 4, own session revoked immediately, next request 401; changing both settings runs both revocations', async () => {
      // Subcase 1: saving admin's own 5h-old session is revoked immediately on 12 -> 4
      const { session: selfAdmin } = await createWebSession(['ADMIN']);
      await testApp.db
        .update(userSessions)
        .set({ created_at: new Date(Date.now() - 5 * HOUR_MS) })
        .where(eq(userSessions.id, selfAdmin.sessionId));

      const saveRes = await putSettings(selfAdmin, { 'auth.session_absolute_hours': 4 });
      expect(saveRes.status).toBe(200);
      expect(saveRes.body).toMatchObject({
        'auth.session_absolute_hours': { value: 4, default: 12 },
      });

      // Own session revoked_at must be non-null immediately after PUT /settings
      expect(await getRevokedAt(selfAdmin.sessionId)).toBeInstanceOf(Date);

      // Next request from that same session returns 401 UNAUTHENTICATED
      const nextRes = await getMe(selfAdmin.cookie);
      expect(nextRes.status).toBe(401);
      expect(nextRes.body).toMatchObject({ code: 'UNAUTHENTICATED' });

      // Subcase 2: change both auth.session_idle_minutes and auth.session_absolute_hours in one request
      await testApp.db.delete(systemSettings);
      const { session: dualAdmin } = await createWebSession(['ADMIN']);
      const { session: idleExpired } = await createWebSession();
      const { session: absExpired } = await createWebSession();
      const { session: freshUser } = await createWebSession();

      const nowMs = Date.now();
      // idleExpired: 1h old, 45m idle (expired under default 30m idle, not under 4h absolute)
      await testApp.db
        .update(userSessions)
        .set({
          created_at: new Date(nowMs - 1 * HOUR_MS),
          last_seen_at: new Date(nowMs - 45 * MINUTE_MS),
        })
        .where(eq(userSessions.id, idleExpired.sessionId));
      // absExpired: 5h old, fresh last_seen_at (expired under new 4h absolute, not under 30m idle)
      await testApp.db
        .update(userSessions)
        .set({
          created_at: new Date(nowMs - 5 * HOUR_MS),
          last_seen_at: new Date(nowMs - 1 * MINUTE_MS),
        })
        .where(eq(userSessions.id, absExpired.sessionId));
      // freshUser: 1h old, 1m idle (valid under both)
      await testApp.db
        .update(userSessions)
        .set({
          created_at: new Date(nowMs - 1 * HOUR_MS),
          last_seen_at: new Date(nowMs - 1 * MINUTE_MS),
        })
        .where(eq(userSessions.id, freshUser.sessionId));

      // Also test keepSessionId behavior when saving admin is inside idle grace (29m idle under 30m)
      // and valid under new 4h absolute (1h old): kept by idle, not revoked by absolute!
      await testApp.db
        .update(userSessions)
        .set({
          created_at: new Date(nowMs - 1 * HOUR_MS),
          last_seen_at: new Date(nowMs - 29 * MINUTE_MS),
        })
        .where(eq(userSessions.id, dualAdmin.sessionId));
      // Bypass AuthGuard last_seen_at refresh so dualAdmin's last_seen_at stays at 29m ago inside setManyInTx
      const callerVerification = testApp.app.get(CallerVerificationService);
      const origVerify = callerVerification.verifyWriterInTx.bind(callerVerification);
      vi.spyOn(callerVerification, 'verifyWriterInTx').mockImplementationOnce(
        async (tx, caller, perm) => {
          await tx
            .update(userSessions)
            .set({ last_seen_at: new Date(nowMs - 29 * MINUTE_MS) })
            .where(eq(userSessions.id, dualAdmin.sessionId));
          return origVerify(tx, caller, perm);
        },
      );

      const dualRes = await putSettings(dualAdmin, {
        'auth.session_idle_minutes': 60,
        'auth.session_absolute_hours': 4,
      });
      expect(dualRes.status).toBe(200);

      expect(await getRevokedAt(idleExpired.sessionId)).toBeInstanceOf(Date);
      expect(await getRevokedAt(absExpired.sessionId)).toBeInstanceOf(Date);
      expect(await getRevokedAt(freshUser.sessionId)).toBeNull();
      expect(await getRevokedAt(dualAdmin.sessionId)).toBeNull();
    });

    it('T11-07 (SQL lock order): SettingsWriteService.update sets lock_timeout and acquires M1_SETTINGS_WRITE before verifyWriterInTx', async () => {
      const trace = await captureTxSql(testApp.db, async () => {
        const res = await putSettings(admin, { 'auth.session_absolute_hours': 8 });
        expect(res.status).toBe(200);
      });

      const lockTimeoutIdx = trace.queries.findIndex((q) => /set_config\('lock_timeout'/i.test(q));
      const settingsLockIdx = trace.queries.findIndex((q) => /pg_advisory_xact_lock\(/i.test(q));
      const userShareIdx = trace.queries.findIndex(
        (q) => /from\s+"user"(?:\s|$)/i.test(q) && /for\s+share\b/i.test(q),
      );
      const sessionUpdateIdx = trace.queries.findIndex(
        (q) => /from\s+"user_session"(?:\s|$)/i.test(q) && /for\s+update\b/i.test(q),
      );

      expect(lockTimeoutIdx).toBeGreaterThanOrEqual(0);
      expect(settingsLockIdx).toBeGreaterThan(lockTimeoutIdx);
      expect(userShareIdx).toBeGreaterThan(settingsLockIdx);
      expect(sessionUpdateIdx).toBeGreaterThan(userShareIdx);
      expect(trace.advisoryKeys[0]).toEqual([1003, 0]);
    });

    describe.runIf(HAS_POSTGRES)('T11-07 PostgreSQL concurrent admins saving settings', () => {
      it('serializes two concurrent admins on M1_SETTINGS_WRITE without 500 when one admin session exceeds the new absolute limit', async () => {
        const { session: blockerAdmin } = await createWebSession(['ADMIN']);
        const { session: waiterAdmin } = await createWebSession(['ADMIN']);

        const nowMs = Date.now();
        // Both sessions are 5h old (valid under 12h, expired under 4h)
        await testApp.db
          .update(userSessions)
          .set({ created_at: new Date(nowMs - 5 * HOUR_MS) })
          .where(eq(userSessions.id, blockerAdmin.sessionId));
        await testApp.db
          .update(userSessions)
          .set({ created_at: new Date(nowMs - 5 * HOUR_MS) })
          .where(eq(userSessions.id, waiterAdmin.sessionId));

        const { blockerResult, waiterResult } = await raceBlockerThenWaiterOnAdvisoryLock(
          {
            db: testApp.db,
            lockKey: EXPECTED_SETTINGS_WRITE_LOCK,
          },
          () => putSettings(blockerAdmin, { 'auth.session_absolute_hours': 4 }),
          () => putSettings(waiterAdmin, { 'auth.session_absolute_hours': 3 }),
        );

        expect(blockerResult.status).toBe(200);
        expect(waiterResult.status).toBe(401);
        expect(waiterResult.body).toMatchObject({ code: 'UNAUTHENTICATED' });
        expect(await getRevokedAt(blockerAdmin.sessionId)).toBeInstanceOf(Date);
        expect(await getRevokedAt(waiterAdmin.sessionId)).toBeInstanceOf(Date);
      });

      it('bounds waiting on M1_SETTINGS_WRITE with ADMIN_LOCK_TIMEOUT_MS and returns 429 LOCK_TIMEOUT', async () => {
        const timeoutApp = await createTestApp({ env: { ADMIN_LOCK_TIMEOUT_MS: '200' } });
        try {
          const timeoutAdmin = await createAndLoginUser(
            timeoutApp.db,
            timeoutApp.app.getHttpServer(),
            {
              username: 'abs.timeout.admin',
              all_stations: true,
              roleCodes: ['ADMIN'],
            },
          );

          const lockHeld = Promise.withResolvers<void>();
          const releaseLock = Promise.withResolvers<void>();
          const holder = timeoutApp.db.transaction(async (tx) => {
            await tx.execute(
              sql`SELECT pg_advisory_xact_lock(${EXPECTED_SETTINGS_WRITE_LOCK[0]}, ${EXPECTED_SETTINGS_WRITE_LOCK[1]})`,
            );
            const pidRes = await tx.execute(sql`SELECT pg_backend_pid() AS pid`);
            expect(extractRows<{ pid: number }>(pidRes)[0]?.pid).toBeDefined();
            lockHeld.resolve();
            await releaseLock.promise;
          });

          await lockHeld.promise;
          try {
            const res = await awaitSensitiveRequest(
              'PUT /settings lock timeout',
              request(timeoutApp.app.getHttpServer())
                .put('/api/v1/settings')
                .set('Cookie', timeoutAdmin.cookie)
                .set('X-CSRF-Token', timeoutAdmin.csrfToken)
                .send({ 'auth.session_absolute_hours': 6 }),
            );
            expect(res.status).toBe(429);
            expect(res.body).toMatchObject({
              code: 'RATE_LIMITED',
              details: { reason: 'LOCK_TIMEOUT' },
            });
          } finally {
            releaseLock.resolve();
            await holder;
          }
        } finally {
          await timeoutApp.close();
        }
      });
    });

    // Reference admin2 so unused-var lint stays clean if PG tests are skipped
    it('allows a second admin to save settings cleanly after another admin', async () => {
      const res1 = await putSettings(admin, { 'auth.session_absolute_hours': 10 });
      expect(res1.status).toBe(200);
      const res2 = await putSettings(admin2, { 'auth.session_absolute_hours': 12 });
      expect(res2.status).toBe(200);
    });
  },
);
