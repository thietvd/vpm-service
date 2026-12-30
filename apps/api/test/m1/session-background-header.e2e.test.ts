import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { SessionService } from '../../src/modules/m1-platform/core/session.service.js';
import { systemSettings, userSessions } from '../../src/modules/m1-platform/schema.js';
import { assignRolesToUser } from '../helpers/rbac.js';
import { awaitSensitiveDb } from '../helpers/sensitive-db.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { insertTestUser } from '../helpers/test-user.js';
import {
  awaitSensitiveRequest,
  loginFresh,
  type FreshLoginSession,
} from '../helpers/writer-verification.js';

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const BASE_NOW = new Date('2026-06-15T08:00:00.000Z');
const CHECK_NOW = new Date(BASE_NOW.getTime() + 5 * MINUTE_MS);

describe(
  'Task 11E (API) & S3/S10: X-VPM-Background header skips last_seen_at touch on GET only and validate uses one SQL snapshot (T11-16)',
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

    beforeEach(async () => {
      await testApp.db.delete(systemSettings);
    });

    afterEach(() => {
      vi.restoreAllMocks();
      vi.useRealTimers();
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

    async function setSessionTimes(
      sessionId: string,
      patch: Partial<{ created_at: Date; last_seen_at: Date; expires_at: Date }>,
    ): Promise<void> {
      await testApp.db.update(userSessions).set(patch).where(eq(userSessions.id, sessionId));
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
      vi.useFakeTimers({ toFake: ['Date'], now: BASE_NOW });
      const { session } = await createAdminSession();

      vi.setSystemTime(CHECK_NOW);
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
      expect(after.getTime()).toBe(BASE_NOW.getTime());
    });

    it('T11-16: GET with X-VPM-Background: 1 still rejects idle-expired session with 401', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: BASE_NOW });
      const { session } = await createAdminSession();
      const expiredNow = new Date(BASE_NOW.getTime() + 31 * MINUTE_MS);

      vi.setSystemTime(expiredNow);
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
      expect(after.getTime()).toBe(BASE_NOW.getTime());
    });

    it('T11-16 & S10: GET without X-VPM-Background header updates last_seen_at to exact current clock', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: BASE_NOW });
      const { session } = await createAdminSession();

      vi.setSystemTime(CHECK_NOW);
      const res = await awaitSensitiveRequest(
        'GET /api/v1/me (no header)',
        request(testApp.app.getHttpServer())
          .get('/api/v1/me')
          .set('Connection', 'close')
          .set('Cookie', session.cookie),
      );

      expect(res.status).toBe(200);
      const after = await getLastSeenAt(session.sessionId);
      expect(after.getTime()).toBe(CHECK_NOW.getTime());
    });

    it.each(['0', 'true', '01', '1.0', ' 1x'])(
      'T11-16 & S10: GET with non-exact X-VPM-Background header %j updates last_seen_at to exact current clock',
      async (headerValue) => {
        vi.useFakeTimers({ toFake: ['Date'], now: BASE_NOW });
        const { session } = await createAdminSession();

        vi.setSystemTime(CHECK_NOW);
        const res = await awaitSensitiveRequest(
          `GET /api/v1/me (background=${headerValue})`,
          request(testApp.app.getHttpServer())
            .get('/api/v1/me')
            .set('Connection', 'close')
            .set('Cookie', session.cookie)
            .set('X-VPM-Background', headerValue),
        );

        expect(res.status).toBe(200);
        const after = await getLastSeenAt(session.sessionId);
        expect(after.getTime()).toBe(CHECK_NOW.getTime());
      },
    );

    it('T11-16 & S10: POST with X-VPM-Background: 1 still updates last_seen_at to exact current clock', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: BASE_NOW });
      const { session } = await createAdminSession();

      vi.setSystemTime(CHECK_NOW);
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
      expect(after.getTime()).toBe(CHECK_NOW.getTime());
    });

    it('T11-16 & S10: PUT with X-VPM-Background: 1 still updates last_seen_at to exact current clock', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: BASE_NOW });
      const { session } = await createAdminSession();

      vi.setSystemTime(CHECK_NOW);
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
      expect(after.getTime()).toBe(CHECK_NOW.getTime());
    });

    it('S3: background GET racing a widening PUT /settings right after first validate read still rejects old-expired session with 401 and does not touch last_seen_at', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: BASE_NOW });
      const { userId: adminId, session: writerAdmin } = await createAdminSession();
      const { session: target } = await createAdminSession();

      // Target session was created when default was 12h (expires_at = BASE_NOW + 12h),
      // then setting was tightened to 4h without revoking target yet, and clock is now +5h.
      const raceNow = new Date(BASE_NOW.getTime() + 5 * HOUR_MS);
      const targetLastSeen = new Date(raceNow.getTime() - 5 * MINUTE_MS);
      await setSessionTimes(target.sessionId, {
        created_at: BASE_NOW,
        last_seen_at: targetLastSeen,
        expires_at: new Date(BASE_NOW.getTime() + 12 * HOUR_MS),
      });
      // Keep writerAdmin fresh at raceNow so PUT /settings succeeds
      await setSessionTimes(writerAdmin.sessionId, {
        created_at: new Date(raceNow.getTime() - 1 * HOUR_MS),
        last_seen_at: new Date(raceNow.getTime() - 10 * 1000),
        expires_at: new Date(raceNow.getTime() + 11 * HOUR_MS),
      });
      await testApp.db.insert(systemSettings).values({
        key: 'auth.session_absolute_hours',
        value: 4,
        created_at: BASE_NOW,
        created_by: adminId,
        updated_at: BASE_NOW,
        updated_by: adminId,
      });

      vi.setSystemTime(raceNow);

      // Interleave widening PUT /settings (4 -> 12) right after SessionService.validate's FIRST db.select resolves.
      // With a single SQL snapshot, validate already has old limit=4 from that first query -> 401.
      // If validate were split into separate session + settings queries, it would read new limit=12 and return 200!
      let wideningRan = false;
      let wideningStatus = 0;
      let validateSelects = 0;
      let interceptActive = true;
      const origSelect = testApp.db.select.bind(testApp.db);

      vi.spyOn(testApp.db, 'select').mockImplementation(
        (...args: Parameters<typeof origSelect>) => {
          const builder = origSelect(...args);
          if (!interceptActive) {
            return builder;
          }
          validateSelects += 1;
          const callIndex = validateSelects;
          if (callIndex === 1) {
            const origFrom = builder.from.bind(builder);
            builder.from = ((...fromArgs: Parameters<typeof origFrom>) => {
              const fromRes = origFrom(...fromArgs);
              const origInnerJoin = fromRes.innerJoin.bind(fromRes);
              fromRes.innerJoin = ((...joinArgs: Parameters<typeof origInnerJoin>) => {
                const joinRes = origInnerJoin(...joinArgs);
                const origWhere = joinRes.where.bind(joinRes);
                joinRes.where = (...whereArgs: Parameters<typeof origWhere>) => {
                  const whereRes = origWhere(...whereArgs);
                  const origLimit = whereRes.limit.bind(whereRes);
                  whereRes.limit = ((...limitArgs: Parameters<typeof origLimit>) => {
                    const query = origLimit(...limitArgs);
                    const origThen = query.then.bind(query);
                    query.then = ((onFulfilled, onRejected) =>
                      origThen(async (rows) => {
                        if (!wideningRan) {
                          wideningRan = true;
                          interceptActive = false;
                          try {
                            const widenRes = await awaitSensitiveRequest(
                              'PUT /api/v1/settings (widen 4 -> 12)',
                              request(testApp.app.getHttpServer())
                                .put('/api/v1/settings')
                                .set('Connection', 'close')
                                .set('Cookie', writerAdmin.cookie)
                                .set('X-CSRF-Token', writerAdmin.csrfToken)
                                .send({ 'auth.session_absolute_hours': 12 }),
                            );
                            wideningStatus = widenRes.status;
                          } finally {
                            interceptActive = true;
                          }
                        }
                        return onFulfilled ? onFulfilled(rows) : rows;
                      }, onRejected)) as typeof query.then;
                    return query;
                  }) as typeof origLimit;
                  return whereRes;
                };
                return joinRes;
              }) as typeof origInnerJoin;
              return fromRes;
            }) as typeof origFrom;
          }
          return builder;
        },
      );

      const res = await awaitSensitiveRequest(
        'GET /api/v1/me (background=1 racing widen)',
        request(testApp.app.getHttpServer())
          .get('/api/v1/me')
          .set('Connection', 'close')
          .set('Cookie', target.cookie)
          .set('X-VPM-Background', '1'),
      );
      interceptActive = false;

      expect(wideningRan).toBe(true);
      expect(wideningStatus).toBe(200);
      expect(res.status).toBe(401);
      expect(validateSelects).toBe(1);
      const body = res.body as { code?: unknown } | null;
      expectSafe(body?.code === 'UNAUTHENTICATED', '401 code must be UNAUTHENTICATED');
      const after = await getLastSeenAt(target.sessionId);
      expect(after.getTime()).toBe(targetLastSeen.getTime());
    });

    it('B3 (validate): missing setting rows enforce exact default boundaries (30m idle, 12h absolute) with far expires_at', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: BASE_NOW });
      const { userId, session } = await createAdminSession();
      const sessionService = testApp.app.get(SessionService);
      const token = session.cookie.slice(session.cookie.indexOf('=') + 1);
      const farExpires = new Date(BASE_NOW.getTime() + 48 * HOUR_MS);

      expect(await testApp.db.select({ key: systemSettings.key }).from(systemSettings)).toEqual([]);

      // Idle default = 30 minutes: alive at exact 30m, expired at 30m + 1ms
      await setSessionTimes(session.sessionId, {
        created_at: BASE_NOW,
        last_seen_at: BASE_NOW,
        expires_at: farExpires,
      });
      vi.setSystemTime(new Date(BASE_NOW.getTime() + 30 * MINUTE_MS));
      const atIdleBoundary = await awaitSensitiveDb(
        'validate at the 30m idle boundary',
        sessionService.validate(token, { touch: false }),
      );
      expectSafe(
        atIdleBoundary !== null &&
          atIdleBoundary.sessionId === session.sessionId &&
          atIdleBoundary.userId === userId,
        'validate must accept session at exact 30m default idle boundary',
      );
      vi.setSystemTime(new Date(BASE_NOW.getTime() + 30 * MINUTE_MS + 1));
      const pastIdleBoundary = await awaitSensitiveDb(
        'validate past the 30m idle boundary',
        sessionService.validate(token, { touch: false }),
      );
      expectSafe(
        pastIdleBoundary === null,
        'validate must reject session at 30m + 1ms default idle boundary',
      );

      // Absolute default = 12 hours: alive at exact 12h (with fresh last_seen_at), expired at 12h + 1ms
      await setSessionTimes(session.sessionId, {
        created_at: BASE_NOW,
        last_seen_at: new Date(BASE_NOW.getTime() + 12 * HOUR_MS),
        expires_at: farExpires,
      });
      vi.setSystemTime(new Date(BASE_NOW.getTime() + 12 * HOUR_MS));
      const atAbsBoundary = await awaitSensitiveDb(
        'validate at the 12h absolute boundary',
        sessionService.validate(token, { touch: false }),
      );
      expectSafe(
        atAbsBoundary !== null &&
          atAbsBoundary.sessionId === session.sessionId &&
          atAbsBoundary.userId === userId,
        'validate must accept session at exact 12h default absolute boundary',
      );
      vi.setSystemTime(new Date(BASE_NOW.getTime() + 12 * HOUR_MS + 1));
      const pastAbsBoundary = await awaitSensitiveDb(
        'validate past the 12h absolute boundary',
        sessionService.validate(token, { touch: false }),
      );
      expectSafe(
        pastAbsBoundary === null,
        'validate must reject session at 12h + 1ms default absolute boundary',
      );
    });

    it.each(['auth.session_idle_minutes', 'auth.session_absolute_hours'] as const)(
      'B3 (validate): JSON null in %s fails schema validation instead of falling back to defaults',
      async (settingKey) => {
        const { userId, session } = await createAdminSession();
        const sessionService = testApp.app.get(SessionService);
        const token = session.cookie.slice(session.cookie.indexOf('=') + 1);

        // Seed corrupted JSON null value in jsonb NOT NULL column
        await testApp.db.execute(sql`
          INSERT INTO system_setting (key, value, created_at, created_by, updated_at, updated_by)
          VALUES (${settingKey}, 'null'::jsonb, NOW(), ${userId}, NOW(), ${userId})
        `);

        let caught: unknown;
        try {
          await sessionService.validate(token, { touch: false });
        } catch (err) {
          caught = err;
        }
        expectSafe(
          caught instanceof ZodError,
          'validate must reject JSON null session limit with ZodError',
        );

        const httpRes = await awaitSensitiveRequest(
          'GET /api/v1/me (background=1 with JSON null setting)',
          request(testApp.app.getHttpServer())
            .get('/api/v1/me')
            .set('Connection', 'close')
            .set('Cookie', session.cookie)
            .set('X-VPM-Background', '1'),
        );
        expect(httpRes.status).toBe(400);
        const body = httpRes.body as { code?: unknown } | null;
        expectSafe(
          body?.code === 'VALIDATION_FAILED',
          'corrupted JSON null setting must fail validation and never accept session',
        );
      },
    );
  },
);
