import { SYSTEM_SETTINGS } from '@vpm/shared';
import { asc, eq, inArray, notInArray, sql } from 'drizzle-orm';
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { createDeferred } from '../../../web/test/helpers/deferred.js';
import { AppLogger } from '../../src/common/mask-pii.js';
import type { Db } from '../../src/db/client.js';
import { extractRows, getPgError, setTransactionTimeout } from '../../src/db/pg-utils.js';
import { LOGIN_TX_TIMEOUT_MS } from '../../src/modules/m1-platform/auth.service.js';
import { AuditService } from '../../src/modules/m1-platform/core/audit.service.js';
import { CallerVerificationService } from '../../src/modules/m1-platform/core/caller-verification.service.js';
import { LOGIN_TIMING } from '../../src/modules/m1-platform/core/login-timing.js';
import {
  hashSessionToken,
  SessionService,
} from '../../src/modules/m1-platform/core/session.service.js';
import { SettingsService } from '../../src/modules/m1-platform/core/settings.service.js';
import { systemSettings, userSessions, users } from '../../src/modules/m1-platform/schema.js';
import { SETTINGS_TX_TIMEOUT_MS } from '../../src/modules/m1-platform/settings-write.service.js';
import { raceBlockerThenWaiterOnAdvisoryLock } from '../helpers/advisory-race.js';
import {
  expectSafeErrorCode,
  isExactErrorBody,
  expectSafeMatch,
} from '../helpers/auth-assertions.js';
import { assignRolesToUser, createAndLoginUser, type LoggedInTestUser } from '../helpers/rbac.js';
import { awaitSensitiveDb } from '../helpers/sensitive-db.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { insertTestUser } from '../helpers/test-user.js';
import {
  awaitSensitiveRequest,
  awaitWithTimeout,
  getAuditRowsAfter,
  getMaxAuditId,
  HAS_POSTGRES,
  loginFresh,
  type FreshLoginSession,
} from '../helpers/writer-verification.js';

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const EXPECTED_SETTINGS_WRITE_LOCK = [1003, 0] as const;
const FIXED_NOW = new Date('2026-06-15T12:00:00.000Z');
const OLD_REVOKED_AT = new Date('2026-06-15T06:00:00.000Z');
/**
 * Exact `pg` client error messages verified in `pg@8.23.1/lib/client.js` (lines 204, 767, 774)
 * when Drizzle runs `ROLLBACK` after PostgreSQL 17 terminates the connection on `25P04`.
 */
const VERIFIED_PG_CONN_CLOSED_MESSAGES = new Set([
  'Connection terminated unexpectedly',
  'Connection terminated',
  'Client has encountered a connection error and is not queryable',
  'Client was closed and is not queryable',
]);

function isVerifiedTxTimeoutOuterError(err: unknown): boolean {
  if (getPgError(err)?.code === '25P04') {
    return true;
  }
  const messages: string[] = [];
  if (err instanceof Error) {
    messages.push(err.message);
    if (err.cause instanceof Error) {
      messages.push(err.cause.message);
    }
  }
  return messages.some((msg) => VERIFIED_PG_CONN_CLOSED_MESSAGES.has(msg));
}

function startLateSessionInsertTx(
  db: Db,
  values: typeof userSessions.$inferInsert,
): {
  inserted: ReturnType<typeof createDeferred<void>>;
  commit: ReturnType<typeof createDeferred<void>>;
  txPromise: Promise<void>;
} {
  const inserted = createDeferred<void>();
  const commit = createDeferred<void>();
  const txPromise = awaitSensitiveDb(
    'late login session insert tx',
    db.transaction(async (tx) => {
      await awaitSensitiveDb('insert late user_session', tx.insert(userSessions).values(values));
      inserted.resolve();
      await commit.promise;
    }),
  ).catch((err: unknown) => {
    inserted.reject(err);
    throw err;
  });
  void txPromise.catch(() => undefined);
  return { inserted, commit, txPromise };
}

async function waitForPgCondition(
  predicate: () => Promise<boolean>,
  timeoutMs: number,
  label: string,
): Promise<void> {
  await vi.waitFor(
    async () => {
      if (!(await predicate())) {
        throw new Error(label);
      }
    },
    { timeout: timeoutMs, interval: 25 },
  );
}

async function hasUserSessionLockWaiter(db: Db): Promise<boolean> {
  const res = await db.execute(sql`
    SELECT COUNT(*)::int AS cnt
    FROM pg_stat_activity
    WHERE datname = current_database()
      AND state = 'active'
      AND wait_event_type = 'Lock'
      AND query ILIKE '%user_session%'
  `);
  return (extractRows<{ cnt: number }>(res)[0]?.cnt ?? 0) >= 1;
}

function spySkipLockedCount(db: Db): { getCount: () => number; restore: () => void } {
  let count = 0;
  const origTransaction = db.transaction.bind(db);
  const txSpy = vi.spyOn(db, 'transaction').mockImplementation((async (
    cb: (tx: Db) => Promise<unknown>,
    cfg?: unknown,
  ) =>
    origTransaction(async (tx) => {
      const session = tx._.session as unknown as {
        logger: { logQuery(query: string, params: unknown[]): void };
      };
      const origLogger = session.logger;
      session.logger = {
        logQuery(query, params) {
          if (
            /from\s+"user_session"(?:\s|$)/i.test(query) &&
            /for\s+update\s+skip\s+locked\b/i.test(query)
          ) {
            count += 1;
          }
          origLogger.logQuery(query, params);
        },
      };
      try {
        return await cb(tx);
      } finally {
        session.logger = origLogger;
      }
    }, cfg as never)) as typeof db.transaction);

  return {
    getCount: () => count,
    restore: () => txSpy.mockRestore(),
  };
}

interface TracedTxQuery {
  query: string;
  setConfigParams?: unknown[];
}

/** Records the SQL of each transaction. Of the parameters it keeps only those of `set_config`. */
function traceTxSetConfig(db: Db): { txTraces: TracedTxQuery[][]; restore: () => void } {
  const txTraces: TracedTxQuery[][] = [];
  const origTransaction = db.transaction.bind(db);
  const txSpy = vi.spyOn(db, 'transaction').mockImplementation((async (
    cb: (tx: Db) => Promise<unknown>,
    cfg?: unknown,
  ) =>
    origTransaction(async (tx) => {
      const queries: TracedTxQuery[] = [];
      txTraces.push(queries);
      const session = tx._.session as unknown as {
        logger: { logQuery(query: string, params: unknown[]): void };
      };
      const origLogger = session.logger;
      session.logger = {
        logQuery(query, params) {
          const entry: TracedTxQuery = { query };
          if (/set_config\(/i.test(query)) {
            entry.setConfigParams = [...params];
          }
          queries.push(entry);
          origLogger.logQuery(query, params);
        },
      };
      try {
        return await cb(tx);
      } finally {
        session.logger = origLogger;
      }
    }, cfg as never)) as typeof db.transaction);
  return { txTraces, restore: () => txSpy.mockRestore() };
}

describe(
  'Task 11B & S1/S2/S8/S11/S12: auth.session_absolute_hours revocation, unqueued session lock & tx timeout (e2e)',
  { timeout: 30_000 },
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

    async function refreshAdminSession(targetAdmin: LoggedInTestUser, at: Date): Promise<void> {
      await testApp.db
        .update(userSessions)
        .set({
          created_at: new Date(at.getTime() - 10 * MINUTE_MS),
          last_seen_at: new Date(at.getTime() - 5 * 1000),
          expires_at: new Date(at.getTime() + 12 * HOUR_MS),
          revoked_at: null,
        })
        .where(eq(userSessions.user_id, targetAdmin.id));
    }

    async function createWebSession(
      roleCodes: string[] = ['ENG'],
      appInstance: TestApp = testApp,
    ): Promise<{
      userId: number;
      username: string;
      password: string;
      session: FreshLoginSession;
    }> {
      userCounter += 1;
      const user = await insertTestUser(appInstance.db, {
        username: `abs.revoke.user.${userCounter}`,
        all_stations: roleCodes.includes('ADMIN'),
      });
      await assignRolesToUser(appInstance.db, user.id, roleCodes);
      const session = await loginFresh(
        appInstance.db,
        appInstance.app.getHttpServer(),
        user.username,
        user.password,
      );
      return { userId: user.id, username: user.username, password: user.password, session };
    }

    async function putSettings(
      caller: { cookie: string; csrfToken: string },
      body: Record<string, unknown>,
      appInstance: TestApp = testApp,
    ) {
      return awaitSensitiveRequest(
        'PUT /api/v1/settings',
        request(appInstance.app.getHttpServer())
          .put('/api/v1/settings')
          .set('Connection', 'close')
          .set('Cookie', caller.cookie)
          .set('X-CSRF-Token', caller.csrfToken)
          .send(body),
      );
    }

    async function getSettings(caller: { cookie: string }, appInstance: TestApp = testApp) {
      return awaitSensitiveRequest(
        'GET /api/v1/settings',
        request(appInstance.app.getHttpServer())
          .get('/api/v1/settings')
          .set('Connection', 'close')
          .set('Cookie', caller.cookie),
      );
    }

    async function getMe(cookie: string, appInstance: TestApp = testApp) {
      return awaitSensitiveRequest(
        'GET /api/v1/me',
        request(appInstance.app.getHttpServer())
          .get('/api/v1/me')
          .set('Connection', 'close')
          .set('Cookie', cookie),
      );
    }

    async function getRevokedAt(
      sessionId: string,
      appInstance: TestApp = testApp,
    ): Promise<Date | null> {
      const [row] = await appInstance.db
        .select({ revoked_at: userSessions.revoked_at })
        .from(userSessions)
        .where(eq(userSessions.id, sessionId));
      expect(row).toBeDefined();
      return row!.revoked_at;
    }

    async function setSession(
      sessionId: string,
      patch: Partial<{
        created_at: Date;
        last_seen_at: Date;
        expires_at: Date;
        revoked_at: Date | null;
      }>,
      appInstance: TestApp = testApp,
    ): Promise<void> {
      await appInstance.db.update(userSessions).set(patch).where(eq(userSessions.id, sessionId));
    }

    it('T11-04 & S8: exact tighten boundaries (cutoff -1ms / 0ms / +1ms), preserves prior revoked_at, and 5h session stays 401 across 12 -> 4 -> 12', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: FIXED_NOW });
      await refreshAdminSession(admin, FIXED_NOW);

      // Seed existing row at 12 so we exercise the update branch.
      expect((await putSettings(admin, { 'auth.session_absolute_hours': 12 })).status).toBe(200);

      const { session: s5h } = await createWebSession();
      const { session: sBefore } = await createWebSession();
      const { session: sExact } = await createWebSession();
      const { session: sAfter } = await createWebSession();
      const { session: s3h } = await createWebSession();
      const { session: sAlreadyRevoked } = await createWebSession();

      const nowMs = FIXED_NOW.getTime();
      const cutoffMs = nowMs - 4 * HOUR_MS;
      const freshLastSeen = new Date(nowMs - 10 * 1000);
      const farExpires = new Date(nowMs + 8 * HOUR_MS);

      await setSession(s5h.sessionId, {
        created_at: new Date(nowMs - 5 * HOUR_MS),
        last_seen_at: freshLastSeen,
        expires_at: farExpires,
      });
      await setSession(sBefore.sessionId, {
        created_at: new Date(cutoffMs - 1),
        last_seen_at: freshLastSeen,
        expires_at: farExpires,
      });
      await setSession(sExact.sessionId, {
        created_at: new Date(cutoffMs),
        last_seen_at: freshLastSeen,
        expires_at: farExpires,
      });
      await setSession(sAfter.sessionId, {
        created_at: new Date(cutoffMs + 1),
        last_seen_at: freshLastSeen,
        expires_at: farExpires,
      });
      await setSession(s3h.sessionId, {
        created_at: new Date(nowMs - 3 * HOUR_MS),
        last_seen_at: freshLastSeen,
        expires_at: farExpires,
      });
      await setSession(sAlreadyRevoked.sessionId, {
        created_at: new Date(nowMs - 5 * HOUR_MS),
        last_seen_at: freshLastSeen,
        expires_at: farExpires,
        revoked_at: OLD_REVOKED_AT,
      });

      // Tighten 12 -> 4 at exact FIXED_NOW
      expect((await putSettings(admin, { 'auth.session_absolute_hours': 4 })).status).toBe(200);

      expect((await getRevokedAt(s5h.sessionId))?.getTime()).toBe(nowMs);
      expect((await getRevokedAt(sBefore.sessionId))?.getTime()).toBe(nowMs);
      expect(await getRevokedAt(sExact.sessionId)).toBeNull();
      expect(await getRevokedAt(sAfter.sessionId)).toBeNull();
      expect(await getRevokedAt(s3h.sessionId)).toBeNull();
      // Already-revoked session MUST keep its original revoked_at (proves isNull filter)
      expect((await getRevokedAt(sAlreadyRevoked.sessionId))?.getTime()).toBe(
        OLD_REVOKED_AT.getTime(),
      );

      const s5hAfterTighten = await getMe(s5h.cookie);
      expect(s5hAfterTighten.status).toBe(401);
      expectSafeErrorCode(s5hAfterTighten.body, 'UNAUTHENTICATED');
      expect((await getMe(sBefore.cookie)).status).toBe(401);
      expect((await getMe(sExact.cookie)).status).toBe(200);
      expect((await getMe(sAfter.cookie)).status).toBe(200);
      expect((await getMe(s3h.cookie)).status).toBe(200);

      // Widen back 4 -> 12 at later clock: revoked sessions keep original revoked_at and stay 401
      const widenNow = new Date(nowMs + 10 * 1000);
      vi.setSystemTime(widenNow);
      expect((await putSettings(admin, { 'auth.session_absolute_hours': 12 })).status).toBe(200);

      expect((await getRevokedAt(s5h.sessionId))?.getTime()).toBe(nowMs);
      expect((await getRevokedAt(sBefore.sessionId))?.getTime()).toBe(nowMs);
      expect((await getRevokedAt(sAlreadyRevoked.sessionId))?.getTime()).toBe(
        OLD_REVOKED_AT.getTime(),
      );
      expect((await getMe(s5h.cookie)).status).toBe(401);
      expect((await getMe(s3h.cookie)).status).toBe(200);
      expect(await getRevokedAt(s3h.sessionId)).toBeNull();
    });

    it('T11-05 & S8: widening uses exact oldHours + 2m grace boundaries; tightening uses exact newHours without grace', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: FIXED_NOW });
      await refreshAdminSession(admin, FIXED_NOW);
      const nowMs = FIXED_NOW.getTime();
      const freshLastSeen = new Date(nowMs - 10 * 1000);
      const farExpires = new Date(nowMs + 8 * HOUR_MS);

      // Part 1: widen 4 -> 12 -> cutoff = now - 4h + 2m = now - 3h58m
      const widenCutoffMs = nowMs - 4 * HOUR_MS + 2 * MINUTE_MS;

      const { session: s5h } = await createWebSession();
      const { session: s3h59mWiden } = await createWebSession();
      const { session: s3h50mWiden } = await createWebSession();
      const { session: s1m30sBefore4h } = await createWebSession();
      const { session: sBefore } = await createWebSession();
      const { session: sExact } = await createWebSession();
      const { session: sAfter } = await createWebSession();
      const { session: sAlreadyRevoked } = await createWebSession();

      await setSession(s5h.sessionId, {
        created_at: new Date(nowMs - 5 * HOUR_MS),
        last_seen_at: freshLastSeen,
        expires_at: farExpires,
      });
      // Task 11 T11-05 required inputs: 3h59m revoked (within 2m grace), 3h50m kept
      await setSession(s3h59mWiden.sessionId, {
        created_at: new Date(nowMs - (3 * HOUR_MS + 59 * MINUTE_MS)),
        last_seen_at: freshLastSeen,
        expires_at: farExpires,
      });
      await setSession(s3h50mWiden.sessionId, {
        created_at: new Date(nowMs - (3 * HOUR_MS + 50 * MINUTE_MS)),
        last_seen_at: freshLastSeen,
        expires_at: farExpires,
      });
      // 3h58m30s old (1m30s before 4h): revoked under 2m grace, would be kept under 1m grace!
      await setSession(s1m30sBefore4h.sessionId, {
        created_at: new Date(nowMs - (3 * HOUR_MS + 58 * MINUTE_MS + 30 * 1000)),
        last_seen_at: freshLastSeen,
        expires_at: farExpires,
      });
      await setSession(sBefore.sessionId, {
        created_at: new Date(widenCutoffMs - 1),
        last_seen_at: freshLastSeen,
        expires_at: farExpires,
      });
      await setSession(sExact.sessionId, {
        created_at: new Date(widenCutoffMs),
        last_seen_at: freshLastSeen,
        expires_at: farExpires,
      });
      await setSession(sAfter.sessionId, {
        created_at: new Date(widenCutoffMs + 1),
        last_seen_at: freshLastSeen,
        expires_at: farExpires,
      });
      await setSession(sAlreadyRevoked.sessionId, {
        created_at: new Date(nowMs - 5 * HOUR_MS),
        last_seen_at: freshLastSeen,
        expires_at: farExpires,
        revoked_at: OLD_REVOKED_AT,
      });

      await testApp.db.insert(systemSettings).values({
        key: 'auth.session_absolute_hours',
        value: 4,
        created_at: FIXED_NOW,
        created_by: admin.id,
        updated_at: FIXED_NOW,
        updated_by: admin.id,
      });

      expect((await putSettings(admin, { 'auth.session_absolute_hours': 12 })).status).toBe(200);

      expect((await getRevokedAt(s5h.sessionId))?.getTime()).toBe(nowMs);
      expect((await getRevokedAt(s3h59mWiden.sessionId))?.getTime()).toBe(nowMs);
      expect(await getRevokedAt(s3h50mWiden.sessionId)).toBeNull();
      expect((await getRevokedAt(s1m30sBefore4h.sessionId))?.getTime()).toBe(nowMs);
      expect((await getRevokedAt(sBefore.sessionId))?.getTime()).toBe(nowMs);
      expect(await getRevokedAt(sExact.sessionId)).toBeNull();
      expect(await getRevokedAt(sAfter.sessionId)).toBeNull();
      expect((await getRevokedAt(sAlreadyRevoked.sessionId))?.getTime()).toBe(
        OLD_REVOKED_AT.getTime(),
      );

      expect((await getMe(s5h.cookie)).status).toBe(401);
      expect((await getMe(s3h59mWiden.cookie)).status).toBe(401);
      expect((await getMe(s3h50mWiden.cookie)).status).toBe(200);
      expect((await getMe(s1m30sBefore4h.cookie)).status).toBe(401);
      expect((await getMe(sBefore.cookie)).status).toBe(401);
      expect((await getMe(sExact.cookie)).status).toBe(200);
      expect((await getMe(sAfter.cookie)).status).toBe(200);

      // Part 2: tighten 12 -> 4 -> cutoff = tightenNow - 4h (NO grace)
      const tightenNow = new Date(nowMs + 5 * 1000);
      const tightenMs = tightenNow.getTime();
      const tightenCutoffMs = tightenMs - 4 * HOUR_MS;
      vi.setSystemTime(tightenNow);

      const { session: s3h59m } = await createWebSession();
      const { session: sTightenBefore } = await createWebSession();
      const { session: sTightenExact } = await createWebSession();
      const { session: sTightenAfter } = await createWebSession();

      await setSession(s3h59m.sessionId, {
        created_at: new Date(tightenMs - (3 * HOUR_MS + 59 * MINUTE_MS)),
        last_seen_at: tightenNow,
        expires_at: farExpires,
      });
      await setSession(sTightenBefore.sessionId, {
        created_at: new Date(tightenCutoffMs - 1),
        last_seen_at: tightenNow,
        expires_at: farExpires,
      });
      await setSession(sTightenExact.sessionId, {
        created_at: new Date(tightenCutoffMs),
        last_seen_at: tightenNow,
        expires_at: farExpires,
      });
      await setSession(sTightenAfter.sessionId, {
        created_at: new Date(tightenCutoffMs + 1),
        last_seen_at: tightenNow,
        expires_at: farExpires,
      });

      expect((await putSettings(admin, { 'auth.session_absolute_hours': 4 })).status).toBe(200);

      expect(await getRevokedAt(s3h59m.sessionId)).toBeNull();
      expect((await getRevokedAt(sTightenBefore.sessionId))?.getTime()).toBe(tightenMs);
      expect(await getRevokedAt(sTightenExact.sessionId)).toBeNull();
      expect(await getRevokedAt(sTightenAfter.sessionId)).toBeNull();

      expect((await getMe(s3h59m.cookie)).status).toBe(200);
      expect((await getMe(sTightenBefore.cookie)).status).toBe(401);
      expect((await getMe(sTightenExact.cookie)).status).toBe(200);
      expect((await getMe(sTightenAfter.cookie)).status).toBe(200);
    });

    it('T11-06 & S8: missing setting row tightens from default 12 -> 4 at exact boundaries keeping 3h session, and unchanged default 12 does not revoke', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: FIXED_NOW });
      await refreshAdminSession(admin, FIXED_NOW);
      const nowMs = FIXED_NOW.getTime();
      const freshLastSeen = new Date(nowMs - 10 * 1000);
      const farExpires = new Date(nowMs + 8 * HOUR_MS);

      // Subcase A: no row in system_setting, save exact default 12 with a 13h-old session -> revoked_at stays null
      const { session: s13h } = await createWebSession();
      await setSession(s13h.sessionId, {
        created_at: new Date(nowMs - 13 * HOUR_MS),
        last_seen_at: freshLastSeen,
        expires_at: farExpires,
      });

      expect((await putSettings(admin, { 'auth.session_absolute_hours': 12 })).status).toBe(200);
      expect(await getRevokedAt(s13h.sessionId)).toBeNull();

      // Subcase B: clear system_setting row again, tighten default 12 -> 4
      await testApp.db.delete(systemSettings);
      const cutoffMs = nowMs - 4 * HOUR_MS;

      const { session: s5h } = await createWebSession();
      const { session: sBefore } = await createWebSession();
      const { session: sExact } = await createWebSession();
      const { session: sAfter } = await createWebSession();
      const { session: s3h } = await createWebSession();
      const { session: sAlreadyRevoked } = await createWebSession();

      await setSession(s5h.sessionId, {
        created_at: new Date(nowMs - 5 * HOUR_MS),
        last_seen_at: freshLastSeen,
        expires_at: farExpires,
      });
      await setSession(sBefore.sessionId, {
        created_at: new Date(cutoffMs - 1),
        last_seen_at: freshLastSeen,
        expires_at: farExpires,
      });
      await setSession(sExact.sessionId, {
        created_at: new Date(cutoffMs),
        last_seen_at: freshLastSeen,
        expires_at: farExpires,
      });
      await setSession(sAfter.sessionId, {
        created_at: new Date(cutoffMs + 1),
        last_seen_at: freshLastSeen,
        expires_at: farExpires,
      });
      await setSession(s3h.sessionId, {
        created_at: new Date(nowMs - 3 * HOUR_MS),
        last_seen_at: freshLastSeen,
        expires_at: farExpires,
      });
      await setSession(sAlreadyRevoked.sessionId, {
        created_at: new Date(nowMs - 5 * HOUR_MS),
        last_seen_at: freshLastSeen,
        expires_at: farExpires,
        revoked_at: OLD_REVOKED_AT,
      });

      expect((await putSettings(admin, { 'auth.session_absolute_hours': 4 })).status).toBe(200);

      expect((await getRevokedAt(s5h.sessionId))?.getTime()).toBe(nowMs);
      expect((await getRevokedAt(sBefore.sessionId))?.getTime()).toBe(nowMs);
      expect(await getRevokedAt(sExact.sessionId)).toBeNull();
      expect(await getRevokedAt(sAfter.sessionId)).toBeNull();
      expect(await getRevokedAt(s3h.sessionId)).toBeNull();
      expect((await getRevokedAt(sAlreadyRevoked.sessionId))?.getTime()).toBe(
        OLD_REVOKED_AT.getTime(),
      );

      expect((await getMe(s5h.cookie)).status).toBe(401);
      expect((await getMe(sBefore.cookie)).status).toBe(401);
      expect((await getMe(sExact.cookie)).status).toBe(200);
      expect((await getMe(sAfter.cookie)).status).toBe(200);
      expect((await getMe(s3h.cookie)).status).toBe(200);

      // Widen 4 -> 12: s5h stays 401, s3h stays 200
      expect((await putSettings(admin, { 'auth.session_absolute_hours': 12 })).status).toBe(200);
      expect((await getMe(s5h.cookie)).status).toBe(401);
      expect((await getMe(s3h.cookie)).status).toBe(200);
    });

    it('S8 (clock advance during lock wait): cutoff stays pinned to pre-lock time while revoked_at uses post-lock clock', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: FIXED_NOW });
      await refreshAdminSession(admin, FIXED_NOW);
      const t0Ms = FIXED_NOW.getTime();
      const t1Ms = t0Ms + 7 * 1000;
      const cutoffMs = t0Ms - 4 * HOUR_MS;
      const freshLastSeen = new Date(t0Ms - 10 * 1000);
      const farExpires = new Date(t0Ms + 8 * HOUR_MS);

      const { session: sBefore } = await createWebSession();
      const { session: sExact } = await createWebSession();
      const { session: sAfter } = await createWebSession();

      await setSession(sBefore.sessionId, {
        created_at: new Date(cutoffMs - 1),
        last_seen_at: freshLastSeen,
        expires_at: farExpires,
      });
      await setSession(sExact.sessionId, {
        created_at: new Date(cutoffMs),
        last_seen_at: freshLastSeen,
        expires_at: farExpires,
      });
      // Created 1s after T0 cutoff: must STAY ALIVE even though clock jumps +7s during lock wait!
      await setSession(sAfter.sessionId, {
        created_at: new Date(cutoffMs + 1000),
        last_seen_at: freshLastSeen,
        expires_at: farExpires,
      });

      // Advance clock from T0 to T1 while lockSessionsUnqueued executes (simulating lock wait)
      const settingsService = testApp.app.get(SettingsService);
      const proto = settingsService as unknown as {
        lockSessionsUnqueued: (tx: Db, condition: unknown, timeoutMs: number) => Promise<string[]>;
      };
      const origLock = proto.lockSessionsUnqueued.bind(settingsService);
      vi.spyOn(proto, 'lockSessionsUnqueued').mockImplementationOnce(
        async (tx, condition, timeoutMs) => {
          const ids = await origLock(tx, condition, timeoutMs);
          vi.setSystemTime(new Date(t1Ms));
          return ids;
        },
      );

      expect((await putSettings(admin, { 'auth.session_absolute_hours': 4 })).status).toBe(200);

      // revoked_at MUST equal T1 (post-lock), NOT T0 (start of setManyInTx)!
      expect((await getRevokedAt(sBefore.sessionId))?.getTime()).toBe(t1Ms);
      // cutoff MUST stay pinned to T0 so sExact and sAfter are NOT revoked!
      expect(await getRevokedAt(sExact.sessionId)).toBeNull();
      expect(await getRevokedAt(sAfter.sessionId)).toBeNull();
    });

    it('T11-07 & S8: saving admin own 5h session revoked at exact clock; dual settings save persists both values and runs both revocations', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: FIXED_NOW });
      const nowMs = FIXED_NOW.getTime();
      const freshLastSeen = new Date(nowMs - 10 * 1000);
      const farExpires = new Date(nowMs + 8 * HOUR_MS);

      // Subcase 1: saving admin's own 5h-old session is revoked immediately on 12 -> 4
      const { session: selfAdmin } = await createWebSession(['ADMIN']);
      await setSession(selfAdmin.sessionId, {
        created_at: new Date(nowMs - 5 * HOUR_MS),
        last_seen_at: freshLastSeen,
        expires_at: farExpires,
      });

      const saveRes = await putSettings(selfAdmin, { 'auth.session_absolute_hours': 4 });
      expect(saveRes.status).toBe(200);
      expectSafeMatch(
        saveRes.body,
        {
          'auth.session_absolute_hours': { value: 4, default: 12 },
        },
        'saveRes body must match the expected value (body withheld)',
      );

      expect((await getRevokedAt(selfAdmin.sessionId))?.getTime()).toBe(nowMs);
      const nextRes = await getMe(selfAdmin.cookie);
      expect(nextRes.status).toBe(401);
      expectSafeErrorCode(nextRes.body, 'UNAUTHENTICATED');

      // Subcase 2: change both auth.session_idle_minutes and auth.session_absolute_hours in one request
      await testApp.db.delete(systemSettings);
      const { session: dualAdmin } = await createWebSession(['ADMIN']);
      const { session: idleExpired } = await createWebSession();
      const { session: absExpired } = await createWebSession();
      const { session: freshUser } = await createWebSession();
      const { session: alreadyRevoked } = await createWebSession();

      await setSession(idleExpired.sessionId, {
        created_at: new Date(nowMs - 1 * HOUR_MS),
        last_seen_at: new Date(nowMs - 45 * MINUTE_MS),
        expires_at: farExpires,
      });
      await setSession(absExpired.sessionId, {
        created_at: new Date(nowMs - 5 * HOUR_MS),
        last_seen_at: new Date(nowMs - 1 * MINUTE_MS),
        expires_at: farExpires,
      });
      await setSession(freshUser.sessionId, {
        created_at: new Date(nowMs - 1 * HOUR_MS),
        last_seen_at: new Date(nowMs - 1 * MINUTE_MS),
        expires_at: farExpires,
      });
      await setSession(alreadyRevoked.sessionId, {
        created_at: new Date(nowMs - 5 * HOUR_MS),
        last_seen_at: new Date(nowMs - 45 * MINUTE_MS),
        expires_at: farExpires,
        revoked_at: OLD_REVOKED_AT,
      });
      await setSession(dualAdmin.sessionId, {
        created_at: new Date(nowMs - 1 * HOUR_MS),
        last_seen_at: new Date(nowMs - 29 * MINUTE_MS),
        expires_at: farExpires,
      });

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

      // Verify both revocation outcomes with exact timestamps
      expect((await getRevokedAt(idleExpired.sessionId))?.getTime()).toBe(nowMs);
      expect((await getRevokedAt(absExpired.sessionId))?.getTime()).toBe(nowMs);
      expect(await getRevokedAt(freshUser.sessionId)).toBeNull();
      expect(await getRevokedAt(dualAdmin.sessionId)).toBeNull();
      expect((await getRevokedAt(alreadyRevoked.sessionId))?.getTime()).toBe(
        OLD_REVOKED_AT.getTime(),
      );

      // Verify BOTH setting values were persisted by reading GET /api/v1/settings back
      const readBack = await getSettings(dualAdmin);
      expect(readBack.status).toBe(200);
      expectSafeMatch(
        readBack.body,
        {
          'auth.session_idle_minutes': { value: 60, default: 30 },
          'auth.session_absolute_hours': { value: 4, default: 12 },
        },
        'readBack body must match the expected value (body withheld)',
      );
    });

    it('S1 & S2 (SQL order & READ COMMITTED): first query sets transaction_timeout=60000ms, then lock_timeout, M1_SETTINGS_WRITE, verifyWriterInTx, and FOR UPDATE SKIP LOCKED', async () => {
      await refreshAdminSession(admin, new Date());

      const captured: Array<{ query: string; setConfigVal?: string; advisory?: number[] }> = [];
      let txIsolation: string | undefined;

      const origTransaction = testApp.db.transaction.bind(testApp.db);
      const txSpy = vi.spyOn(testApp.db, 'transaction').mockImplementation((async (
        cb: (tx: Db) => Promise<unknown>,
        cfg?: unknown,
      ) =>
        origTransaction(async (tx) => {
          const isoRes = await tx.execute(sql`SHOW transaction_isolation`);
          txIsolation = extractRows<{ transaction_isolation: string }>(isoRes)[0]
            ?.transaction_isolation;

          const session = tx._.session as unknown as {
            logger: { logQuery(query: string, params: unknown[]): void };
          };
          const origLogger = session.logger;
          session.logger = {
            logQuery(query, params) {
              const entry: { query: string; setConfigVal?: string; advisory?: number[] } = {
                query,
              };
              if (/set_config\(/i.test(query) && typeof params[0] === 'string') {
                entry.setConfigVal = params[0];
              }
              if (/pg_advisory_xact_lock\(/i.test(query)) {
                entry.advisory = params.map(Number);
              }
              captured.push(entry);
              origLogger.logQuery(query, params);
            },
          };
          try {
            return await cb(tx);
          } finally {
            session.logger = origLogger;
          }
        }, cfg as never)) as typeof testApp.db.transaction);

      try {
        const res = await putSettings(admin, {
          'auth.session_idle_minutes': 45,
          'auth.session_absolute_hours': 8,
        });
        expect(res.status).toBe(200);
      } finally {
        txSpy.mockRestore();
      }

      // S1: transaction must be READ COMMITTED
      expectSafe(
        Object.is(txIsolation, 'read committed'),
        'txIsolation must match the expected value (value withheld)',
      );

      // S2 & B5: VERY FIRST statement of SettingsWriteService.update tx must be local transaction_timeout = '60000ms'
      expect(captured.length).toBeGreaterThan(0);
      expectSafe(
        typeof captured[0]!.query === 'string' &&
          /set_config\('transaction_timeout',\s*\$1,\s*true\)/i.test(captured[0]!.query),
        'captured[0] .query must match the expected value (value withheld)',
      );
      expectSafe(
        Object.is(captured[0]!.setConfigVal, '60000ms'),
        'captured[0] .setConfigVal must match the expected value (value withheld)',
      );

      // B5: transaction_timeout is transaction-local (`true`), so after commit it returns to '0'
      const afterTimeoutRes = await testApp.db.execute(sql`SHOW transaction_timeout`);
      expectSafe(
        Object.is(
          extractRows<{ transaction_timeout: string }>(afterTimeoutRes)[0]?.transaction_timeout,
          '0',
        ),
        'extractRows transaction_timeout string afterTimeoutRes [0].t must match the expected value (value withheld)',
      );

      const lockTimeoutIdx = captured.findIndex((e) => /set_config\('lock_timeout'/i.test(e.query));
      const settingsLockIdx = captured.findIndex((e) => /pg_advisory_xact_lock\(/i.test(e.query));
      const userShareIdx = captured.findIndex(
        (e) => /from\s+"user"(?:\s|$)/i.test(e.query) && /for\s+share\b/i.test(e.query),
      );
      const sessionUpdateIdx = captured.findIndex(
        (e) =>
          /from\s+"user_session"(?:\s|$)/i.test(e.query) &&
          /for\s+update\b/i.test(e.query) &&
          !/skip\s+locked\b/i.test(e.query),
      );
      const skipLockedIndices = captured
        .map((e, idx) => ({ e, idx }))
        .filter(
          ({ e }) =>
            /from\s+"user_session"(?:\s|$)/i.test(e.query) &&
            /for\s+update\s+skip\s+locked\b/i.test(e.query),
        )
        .map(({ idx }) => idx);

      expect(lockTimeoutIdx).toBe(1);
      expect(settingsLockIdx).toBeGreaterThan(lockTimeoutIdx);
      expectSafeEqual(
        captured[settingsLockIdx]!.advisory,
        [1003, 0],
        'captured[settingsLockIdx] .advisory must match the expected value (value withheld)',
      );
      expect(userShareIdx).toBeGreaterThan(settingsLockIdx);
      expect(sessionUpdateIdx).toBeGreaterThan(userShareIdx);
      // Both idle and absolute revocations must use lockSessionsUnqueued (FOR UPDATE SKIP LOCKED)
      expect(skipLockedIndices.length).toBe(2);
      expect(skipLockedIndices[0]!).toBeGreaterThan(sessionUpdateIdx);
    });

    it('C1 (PGlite): session-creation login tx sets local transaction_timeout=30000ms first, leaves wrong-password tx unchanged, and 30s + 60s < min idle 5m', async () => {
      expect(LOGIN_TX_TIMEOUT_MS).toBe(30_000);
      expect(SETTINGS_TX_TIMEOUT_MS).toBe(60_000);
      const idleSchema = SYSTEM_SETTINGS['auth.session_idle_minutes'].schema;
      expect(idleSchema.safeParse(5).success).toBe(true);
      expect(idleSchema.safeParse(4).success).toBe(false);
      expect(LOGIN_TX_TIMEOUT_MS + SETTINGS_TX_TIMEOUT_MS).toBeLessThan(5 * 60 * 1_000);

      const user = await insertTestUser(testApp.db, { username: 'c1.pglite.login.user' });
      const { txTraces, restore } = traceTxSetConfig(testApp.db);

      try {
        const okRes = await awaitSensitiveRequest(
          'POST /api/v1/auth/login (C1 PGlite ok)',
          request(testApp.app.getHttpServer())
            .post('/api/v1/auth/login')
            .set('Connection', 'close')
            .send({ username: user.username, password: user.password }),
        );
        expect(okRes.status).toBe(200);
        expect(txTraces.length).toBe(1);
        expect(txTraces[0]!.length).toBeGreaterThan(0);
        expectSafe(
          typeof txTraces[0]![0]!.query.trim() === 'string' &&
            /^SELECT\s+set_config\('transaction_timeout',\s*\$1,\s*true\)$/i.test(
              txTraces[0]![0]!.query.trim(),
            ),
          'txTraces[0] [0] .query.trim must match the expected value (value withheld)',
        );
        expectSafeEqual(
          txTraces[0]![0]!.setConfigParams,
          ['30000ms'],
          'txTraces[0] [0] .setConfigParams must match the expected value (value withheld)',
        );

        const afterShowRes = await testApp.db.execute(sql`SHOW transaction_timeout`);
        expectSafe(
          Object.is(
            extractRows<{ transaction_timeout: string }>(afterShowRes)[0]?.transaction_timeout,
            '0',
          ),
          'extractRows transaction_timeout string afterShowRes [0].tran must match the expected value (value withheld)',
        );

        // Wrong-password transaction must remain unchanged (no transaction_timeout set)
        txTraces.length = 0;
        const failRes = await awaitSensitiveRequest(
          'POST /api/v1/auth/login (C1 PGlite wrong password)',
          request(testApp.app.getHttpServer())
            .post('/api/v1/auth/login')
            .set('Connection', 'close')
            .send({ username: user.username, password: 'WrongPassword#999!' }),
        );
        expect(failRes.status).toBe(401);
        expect(txTraces.length).toBe(1);
        expect(txTraces[0]!.some((q) => /transaction_timeout/i.test(q.query))).toBe(false);
      } finally {
        restore();
      }
    });

    it('C1 (PGlite, module default): with the LOGIN_TIMING that M1Module provides, the login tx still starts with local transaction_timeout=30000ms', async () => {
      const defaultApp = await createTestApp({ loginTiming: 'module-default' });
      try {
        // The point of this case: AuthService holds no LoginTiming object, as on the real server
        expect(defaultApp.app.get(LOGIN_TIMING, { strict: false })).toBeUndefined();

        const user = await insertTestUser(defaultApp.db, { username: 'c1.module.default.user' });
        const { txTraces, restore } = traceTxSetConfig(defaultApp.db);
        try {
          const res = await awaitSensitiveRequest(
            'POST /api/v1/auth/login (C1 module default)',
            request(defaultApp.app.getHttpServer())
              .post('/api/v1/auth/login')
              .set('Connection', 'close')
              .send({ username: user.username, password: user.password }),
          );
          expect(res.status).toBe(200);
        } finally {
          restore();
        }

        expect(txTraces.length).toBe(1);
        expectSafe(
          Object.is(
            txTraces[0]![0]?.query.trim(),
            "SELECT set_config('transaction_timeout', $1, true)",
          ),
          'txTraces[0] [0].query.trim must match the expected value (value withheld)',
        );
        expectSafeEqual(
          txTraces[0]!.flatMap((q) => (q.setConfigParams ? [q.setConfigParams] : [])),
          [['30000ms']],
          'txTraces[0] .flatMap q must match the expected value (value withheld)',
        );
      } finally {
        await defaultApp.close();
      }
    });

    it('S1 (PGlite unqueued timeout): lockSessionsUnqueued returns 429 LOCK_TIMEOUT and rolls back when a matching session stays locked past ADMIN_LOCK_TIMEOUT_MS', async () => {
      const timeoutApp = await createTestApp({ env: { ADMIN_LOCK_TIMEOUT_MS: '120' } });
      try {
        const timeoutAdmin = await createAndLoginUser(
          timeoutApp.db,
          timeoutApp.app.getHttpServer(),
          {
            username: 's1.timeout.admin',
            all_stations: true,
            roleCodes: ['ADMIN'],
          },
        );
        const { session: expired } = await createWebSession(['ENG'], timeoutApp);
        await setSession(
          expired.sessionId,
          { created_at: new Date(Date.now() - 5 * HOUR_MS) },
          timeoutApp,
        );

        // Simulate another transaction holding the row lock on `expired` by intercepting
        // the `FOR UPDATE SKIP LOCKED` pass in `lockSessionsUnqueued` so it returns `[]`
        // while the unlocked `SELECT` still sees `expired`.
        const origTx = timeoutApp.db.transaction.bind(timeoutApp.db);
        const txSpy = vi.spyOn(timeoutApp.db, 'transaction').mockImplementation((async (
          cb: (tx: Db) => Promise<unknown>,
          cfg?: unknown,
        ) =>
          origTx(async (tx) => {
            const origSelect = tx.select.bind(tx);
            tx.select = ((...args: Parameters<typeof origSelect>) => {
              const builder = origSelect(...args);
              const origFrom = builder.from.bind(builder);
              builder.from = ((...fromArgs: Parameters<typeof origFrom>) => {
                const fromRes = origFrom(...fromArgs);
                if (fromArgs[0] !== userSessions) {
                  return fromRes;
                }
                const origWhere = fromRes.where.bind(fromRes);
                fromRes.where = (...whereArgs: Parameters<typeof origWhere>) => {
                  const whereRes = origWhere(...whereArgs);
                  const origOrderBy = whereRes.orderBy.bind(whereRes);
                  whereRes.orderBy = ((...orderArgs: Parameters<typeof origOrderBy>) => {
                    const orderRes = origOrderBy(...orderArgs);
                    const origFor = orderRes.for.bind(orderRes);
                    orderRes.for = (...forArgs: Parameters<typeof origFor>) => {
                      const forRes = origFor(...forArgs);
                      const opts = forArgs[1] as { skipLocked?: boolean } | undefined;
                      if (opts?.skipLocked) {
                        const emptyPromise = Promise.resolve([]);
                        return Object.assign(forRes, {
                          then: emptyPromise.then.bind(emptyPromise),
                        });
                      }
                      return forRes;
                    };
                    return orderRes;
                  }) as typeof whereRes.orderBy;
                  return whereRes;
                };
                return fromRes;
              }) as typeof builder.from;
              return builder;
            }) as typeof tx.select;
            return cb(tx);
          }, cfg as never)) as typeof timeoutApp.db.transaction);

        try {
          const res = await putSettings(
            timeoutAdmin,
            { 'auth.session_absolute_hours': 4 },
            timeoutApp,
          );
          expect(res.status).toBe(429);
          expectSafeMatch(
            res.body,
            {
              code: 'RATE_LIMITED',
              details: { reason: 'LOCK_TIMEOUT' },
            },
            'res body must match the expected value (body withheld)',
          );
        } finally {
          txSpy.mockRestore();
        }

        // Setting change and revocation must both be rolled back!
        const readBack = await getSettings(timeoutAdmin, timeoutApp);
        expect(readBack.status).toBe(200);
        expectSafeMatch(
          readBack.body,
          {
            'auth.session_absolute_hours': { value: 12, default: 12 },
          },
          'readBack body must match the expected value (body withheld)',
        );
        expect(await getRevokedAt(expired.sessionId, timeoutApp)).toBeNull();
      } finally {
        await timeoutApp.close();
      }
    });

    it.each([
      {
        mode: 'idle' as const,
        settingKey: 'auth.session_idle_minutes' as const,
        firstValue: 60,
        secondValue: 90,
        lateSessionId: '11111111-2222-4333-8444-555555555551',
      },
      {
        mode: 'absolute' as const,
        settingKey: 'auth.session_absolute_hours' as const,
        firstValue: 4,
        secondValue: 3,
        lateSessionId: '11111111-2222-4333-8444-555555555552',
      },
    ])(
      'B1 (PGlite, $mode): UPDATE enforces both ANY(lockedIds) and condition with one array param, and skips UPDATE when lockedIds is empty',
      async ({ mode, settingKey, firstValue, secondValue, lateSessionId }) => {
        vi.useFakeTimers({ toFake: ['Date'], now: FIXED_NOW });
        await testApp.db
          .delete(userSessions)
          .where(notInArray(userSessions.user_id, [admin.id, admin2.id]));
        await refreshAdminSession(admin, FIXED_NOW);
        await refreshAdminSession(admin2, FIXED_NOW);

        const nowMs = FIXED_NOW.getTime();
        const freshLastSeen = new Date(nowMs - 10 * 1000);
        const farExpires = new Date(nowMs + 8 * HOUR_MS);
        const expiredPatch =
          mode === 'idle'
            ? {
                created_at: new Date(nowMs - 1 * HOUR_MS),
                last_seen_at: new Date(nowMs - 45 * MINUTE_MS),
                expires_at: farExpires,
              }
            : {
                created_at: new Date(nowMs - 5 * HOUR_MS),
                last_seen_at: freshLastSeen,
                expires_at: farExpires,
              };
        const nonMatchingPatch =
          mode === 'idle' ? { last_seen_at: FIXED_NOW } : { created_at: FIXED_NOW };

        const { session: sLocked } = await createWebSession();
        const { session: sNoLongerMatches } = await createWebSession();
        const lateUser = await insertTestUser(testApp.db, { username: `b1.late.${mode}.user` });

        await setSession(sLocked.sessionId, expiredPatch);
        await setSession(sNoLongerMatches.sessionId, expiredPatch);

        let lockedIdsReturned: string[] = [];
        const settingsService = testApp.app.get(SettingsService);
        const proto = settingsService as unknown as {
          lockSessionsUnqueued: (
            tx: Db,
            condition: unknown,
            timeoutMs: number,
          ) => Promise<string[]>;
        };
        const origLock = proto.lockSessionsUnqueued.bind(settingsService);
        vi.spyOn(proto, 'lockSessionsUnqueued').mockImplementationOnce(
          async (tx, condition, timeoutMs) => {
            const ids = await origLock(tx, condition, timeoutMs);
            lockedIdsReturned = [...ids];
            // 1. Insert a matching session AFTER scan (outside `ids`) -> proves ANY(lockedIds)
            await awaitSensitiveDb(
              `B1 PGlite insert late ${mode} session`,
              tx.insert(userSessions).values({
                id: lateSessionId,
                token_hash: hashSessionToken(`b1-pglite-late-${mode}-token`),
                csrf_token: `b1-pglite-late-${mode}-csrf`,
                user_id: lateUser.id,
                client_type: 'WEB',
                created_at: expiredPatch.created_at,
                last_seen_at: expiredPatch.last_seen_at,
                expires_at: farExpires,
                revoked_at: null,
                ip: null,
                user_agent: null,
              }),
            );
            // 2. Update one already-locked session so it no longer satisfies `condition` -> proves AND condition
            await tx
              .update(userSessions)
              .set(nonMatchingPatch)
              .where(eq(userSessions.id, sNoLongerMatches.sessionId));
            return ids;
          },
        );

        const updateCalls: Array<{ query: string; arrayParams: unknown[][] }> = [];
        const origTx = testApp.db.transaction.bind(testApp.db);
        const txSpy = vi.spyOn(testApp.db, 'transaction').mockImplementation((async (
          cb: (tx: Db) => Promise<unknown>,
          cfg?: unknown,
        ) =>
          origTx(async (tx) => {
            const session = tx._.session as unknown as {
              logger: { logQuery(query: string, params: unknown[]): void };
            };
            const origLogger = session.logger;
            session.logger = {
              logQuery(query, params) {
                if (
                  /^update\s+"user_session"(?:\s|$)/i.test(query.trim()) &&
                  /\bset\s+"revoked_at"/i.test(query)
                ) {
                  updateCalls.push({
                    query,
                    arrayParams: params.filter((p): p is unknown[] => Array.isArray(p)),
                  });
                }
                origLogger.logQuery(query, params);
              },
            };
            try {
              return await cb(tx);
            } finally {
              session.logger = origLogger;
            }
          }, cfg as never)) as typeof testApp.db.transaction);

        try {
          expect((await putSettings(admin, { [settingKey]: firstValue })).status).toBe(200);
          expectSafeEqual(
            [...lockedIdsReturned].sort(),
            [sLocked.sessionId, sNoLongerMatches.sessionId].sort(),
            '[...lockedIdsReturned].sort must match the expected value (value withheld)',
          );

          // sLocked: in lockedIds AND still matches condition -> revoked at exact nowMs
          expect((await getRevokedAt(sLocked.sessionId))?.getTime()).toBe(nowMs);
          // lateSessionId: matches condition but NOT in lockedIds -> untouched
          expect(await getRevokedAt(lateSessionId)).toBeNull();
          // sNoLongerMatches: in lockedIds but NO LONGER satisfies condition -> untouched
          expect(await getRevokedAt(sNoLongerMatches.sessionId)).toBeNull();

          expect(updateCalls.length).toBe(1);
          expectSafe(
            typeof updateCalls[0]!.query === 'string' &&
              /=\s*ANY\(\$\d+::uuid\[\]\)/i.test(updateCalls[0]!.query),
            'updateCalls[0] .query must match the expected value (value withheld)',
          );
          expect(updateCalls[0]!.arrayParams.length).toBe(1);
          expectSafeEqual(
            [...(updateCalls[0]!.arrayParams[0] as string[])].sort(),
            [sLocked.sessionId, sNoLongerMatches.sessionId].sort(),
            '[... updateCalls[0] .arrayParams[0]].sort must match the expected value (value withheld)',
          );

          // Remove lateSessionId so zero sessions match -> empty lockedIds skips UPDATE completely
          await testApp.db.delete(userSessions).where(eq(userSessions.id, lateSessionId));
          updateCalls.length = 0;
          expect((await putSettings(admin, { [settingKey]: secondValue })).status).toBe(200);
          expectSafeEqual(updateCalls, [], 'no update statement must be issued');
        } finally {
          txSpy.mockRestore();
        }
      },
    );

    describe('B2 (PGlite): controlled clock proves two-pass acquisition before deadline, exact 120ms boundary 429, and rollback after first revocation', () => {
      function spySkipLockedPass(
        db: Db,
        onSkipLocked: (pass: number) => 'empty' | 'real',
      ): { getCalls: () => number; restore: () => void } {
        let calls = 0;
        const origTx = db.transaction.bind(db);
        const txSpy = vi.spyOn(db, 'transaction').mockImplementation((async (
          cb: (tx: Db) => Promise<unknown>,
          cfg?: unknown,
        ) =>
          origTx(async (tx) => {
            const origSelect = tx.select.bind(tx);
            tx.select = ((...args: Parameters<typeof origSelect>) => {
              const builder = origSelect(...args);
              const origFrom = builder.from.bind(builder);
              builder.from = ((...fromArgs: Parameters<typeof origFrom>) => {
                const fromRes = origFrom(...fromArgs);
                if (fromArgs[0] !== userSessions) {
                  return fromRes;
                }
                const origWhere = fromRes.where.bind(fromRes);
                fromRes.where = (...whereArgs: Parameters<typeof origWhere>) => {
                  const whereRes = origWhere(...whereArgs);
                  const origOrderBy = whereRes.orderBy.bind(whereRes);
                  whereRes.orderBy = ((...orderArgs: Parameters<typeof origOrderBy>) => {
                    const orderRes = origOrderBy(...orderArgs);
                    const origFor = orderRes.for.bind(orderRes);
                    orderRes.for = (...forArgs: Parameters<typeof origFor>) => {
                      const forRes = origFor(...forArgs);
                      const opts = forArgs[1] as { skipLocked?: boolean } | undefined;
                      if (opts?.skipLocked) {
                        calls += 1;
                        if (onSkipLocked(calls) === 'empty') {
                          const emptyPromise = Promise.resolve([]);
                          return Object.assign(forRes, {
                            then: emptyPromise.then.bind(emptyPromise),
                          });
                        }
                      }
                      return forRes;
                    };
                    return orderRes;
                  }) as typeof whereRes.orderBy;
                  return whereRes;
                };
                return fromRes;
              }) as typeof builder.from;
              return builder;
            }) as typeof tx.select;
            return cb(tx);
          }, cfg as never)) as typeof db.transaction);

        return {
          getCalls: () => calls,
          restore: () => txSpy.mockRestore(),
        };
      }

      it('B2(a) (PGlite): pass 1 skips locked row, pass 2 locks all rows before 120ms deadline (119ms) -> 200 in exactly 2 passes', async () => {
        const timeoutApp = await createTestApp({ env: { ADMIN_LOCK_TIMEOUT_MS: '120' } });
        try {
          vi.useFakeTimers({ toFake: ['Date'], now: FIXED_NOW });
          const nowMs = FIXED_NOW.getTime();
          const timeoutAdmin = await createAndLoginUser(
            timeoutApp.db,
            timeoutApp.app.getHttpServer(),
            {
              username: 'b2a.admin',
              all_stations: true,
              roleCodes: ['ADMIN'],
            },
          );
          const { session: absExpired } = await createWebSession(['ENG'], timeoutApp);
          await setSession(
            absExpired.sessionId,
            {
              created_at: new Date(nowMs - 5 * HOUR_MS),
              last_seen_at: new Date(nowMs - 10 * 1000),
              expires_at: new Date(nowMs + 8 * HOUR_MS),
            },
            timeoutApp,
          );

          let fakePerfMs = 1_000;
          const perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => fakePerfMs);
          const passSpy = spySkipLockedPass(timeoutApp.db, (pass) => {
            if (pass === 1) {
              fakePerfMs = 1_050;
              return 'empty';
            }
            // Acquired 1ms BEFORE 120ms deadline (deadline = 1_120)
            fakePerfMs = 1_119;
            return 'real';
          });

          try {
            const res = await putSettings(
              timeoutAdmin,
              { 'auth.session_absolute_hours': 4 },
              timeoutApp,
            );
            expect(res.status).toBe(200);
            expect(passSpy.getCalls()).toBe(2);
          } finally {
            passSpy.restore();
            perfSpy.mockRestore();
          }

          const readBack = await getSettings(timeoutAdmin, timeoutApp);
          expect(readBack.status).toBe(200);
          expectSafeMatch(
            readBack.body,
            {
              'auth.session_absolute_hours': { value: 4, default: 12 },
            },
            'readBack body must match the expected value (body withheld)',
          );
          expect((await getRevokedAt(absExpired.sessionId, timeoutApp))?.getTime()).toBe(nowMs);
        } finally {
          await timeoutApp.close();
        }
      });

      it('B2(b) (PGlite): pass 2 locks all rows at EXACT 120ms deadline (left === 0) -> 429 LOCK_TIMEOUT in 2 passes and rolls back', async () => {
        const timeoutApp = await createTestApp({ env: { ADMIN_LOCK_TIMEOUT_MS: '120' } });
        try {
          vi.useFakeTimers({ toFake: ['Date'], now: FIXED_NOW });
          const nowMs = FIXED_NOW.getTime();
          const timeoutAdmin = await createAndLoginUser(
            timeoutApp.db,
            timeoutApp.app.getHttpServer(),
            {
              username: 'b2b.admin',
              all_stations: true,
              roleCodes: ['ADMIN'],
            },
          );
          const { session: absExpired } = await createWebSession(['ENG'], timeoutApp);
          await setSession(
            absExpired.sessionId,
            {
              created_at: new Date(nowMs - 5 * HOUR_MS),
              last_seen_at: new Date(nowMs - 10 * 1000),
              expires_at: new Date(nowMs + 8 * HOUR_MS),
            },
            timeoutApp,
          );

          let fakePerfMs = 1_000;
          const perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => fakePerfMs);
          const passSpy = spySkipLockedPass(timeoutApp.db, (pass) => {
            if (pass === 1) {
              fakePerfMs = 1_050;
              return 'empty';
            }
            // Exact deadline: 1_000 + 120 = 1_120 -> left === 0 must return 429!
            fakePerfMs = 1_120;
            return 'real';
          });

          try {
            const res = await putSettings(
              timeoutAdmin,
              { 'auth.session_absolute_hours': 4 },
              timeoutApp,
            );
            expect(res.status).toBe(429);
            expectSafeMatch(
              res.body,
              {
                code: 'RATE_LIMITED',
                details: { reason: 'LOCK_TIMEOUT' },
              },
              'res body must match the expected value (body withheld)',
            );
            expect(passSpy.getCalls()).toBe(2);
          } finally {
            passSpy.restore();
            perfSpy.mockRestore();
          }

          const readBack = await getSettings(timeoutAdmin, timeoutApp);
          expect(readBack.status).toBe(200);
          expectSafeMatch(
            readBack.body,
            {
              'auth.session_absolute_hours': { value: 12, default: 12 },
            },
            'readBack body must match the expected value (body withheld)',
          );
          expect(await getRevokedAt(absExpired.sessionId, timeoutApp)).toBeNull();
        } finally {
          await timeoutApp.close();
        }
      });

      it('B2(c) (PGlite): idle setting + revocation complete in tx (verified in-tx), then absolute revocation times out at exact 120ms -> 429 and rolls back both settings & all revocations', async () => {
        const timeoutApp = await createTestApp({ env: { ADMIN_LOCK_TIMEOUT_MS: '120' } });
        try {
          vi.useFakeTimers({ toFake: ['Date'], now: FIXED_NOW });
          const nowMs = FIXED_NOW.getTime();
          const timeoutAdmin = await createAndLoginUser(
            timeoutApp.db,
            timeoutApp.app.getHttpServer(),
            {
              username: 'b2c.admin',
              all_stations: true,
              roleCodes: ['ADMIN'],
            },
          );
          const { session: absExpired } = await createWebSession(['ENG'], timeoutApp);
          const { session: idleExpired } = await createWebSession(['ENG'], timeoutApp);
          await setSession(
            absExpired.sessionId,
            {
              created_at: new Date(nowMs - 5 * HOUR_MS),
              last_seen_at: new Date(nowMs - 10 * 1000),
              expires_at: new Date(nowMs + 8 * HOUR_MS),
            },
            timeoutApp,
          );
          await setSession(
            idleExpired.sessionId,
            {
              created_at: new Date(nowMs - 1 * HOUR_MS),
              last_seen_at: new Date(nowMs - 45 * MINUTE_MS),
              expires_at: new Date(nowMs + 8 * HOUR_MS),
            },
            timeoutApp,
          );

          let fakePerfMs = 1_000;
          let lockInvocation = 0;
          let inTxIdleVerified = false;
          const perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => fakePerfMs);

          const settingsService = timeoutApp.app.get(SettingsService);
          const proto = settingsService as unknown as {
            lockSessionsUnqueued: (
              tx: Db,
              condition: unknown,
              timeoutMs: number,
            ) => Promise<string[]>;
          };
          const origLock = proto.lockSessionsUnqueued.bind(settingsService);
          vi.spyOn(proto, 'lockSessionsUnqueued').mockImplementation(
            async (tx, condition, timeoutMs) => {
              lockInvocation += 1;
              if (lockInvocation === 2) {
                // Verify BEFORE absolute revocation times out that idle setting + idle revocation
                // AND absolute setting have ALREADY been written inside this transaction!
                const inTxSettings = await tx
                  .select({ key: systemSettings.key, value: systemSettings.value })
                  .from(systemSettings)
                  .where(
                    inArray(systemSettings.key, [
                      'auth.session_idle_minutes',
                      'auth.session_absolute_hours',
                    ]),
                  )
                  .orderBy(asc(systemSettings.key));
                expectSafeEqual(
                  inTxSettings,
                  [
                    { key: 'auth.session_absolute_hours', value: 4 },
                    { key: 'auth.session_idle_minutes', value: 60 },
                  ],
                  'inTxSettings must match the expected value (value withheld)',
                );
                const inTxSessions = await tx
                  .select({ id: userSessions.id, revoked_at: userSessions.revoked_at })
                  .from(userSessions)
                  .where(inArray(userSessions.id, [idleExpired.sessionId, absExpired.sessionId]));
                const byId = new Map(inTxSessions.map((r) => [r.id, r.revoked_at]));
                expect(byId.get(idleExpired.sessionId)?.getTime()).toBe(nowMs);
                expectSafe(
                  Object.is(byId.get(absExpired.sessionId), null),
                  'byId.get absExpired.sessionId must match the expected value (value withheld)',
                );
                inTxIdleVerified = true;
                // Fresh start clock for absolute revocation lock deadline (deadline = 2_120)
                fakePerfMs = 2_000;
              }
              return origLock(tx, condition, timeoutMs);
            },
          );

          // Pass 1: idle revocation succeeds immediately.
          // Pass 2 & 3: absolute revocation skips on pass 1 (+50ms), acquires at exact 120ms deadline on pass 2 -> 429!
          const passSpy = spySkipLockedPass(timeoutApp.db, (pass) => {
            if (pass === 1) {
              return 'real';
            }
            if (pass === 2) {
              fakePerfMs = 2_050;
              return 'empty';
            }
            fakePerfMs = 2_120;
            return 'real';
          });

          try {
            const res = await putSettings(
              timeoutAdmin,
              {
                'auth.session_idle_minutes': 60,
                'auth.session_absolute_hours': 4,
              },
              timeoutApp,
            );
            expect(res.status).toBe(429);
            expectSafeMatch(
              res.body,
              {
                code: 'RATE_LIMITED',
                details: { reason: 'LOCK_TIMEOUT' },
              },
              'res body must match the expected value (body withheld)',
            );
            expect(inTxIdleVerified).toBe(true);
            expect(lockInvocation).toBe(2);
            expect(passSpy.getCalls()).toBe(3);
          } finally {
            passSpy.restore();
            perfSpy.mockRestore();
          }

          // BOTH settings and ALL session revocations must be rolled back!
          const committedSettings = await timeoutApp.db
            .select({ key: systemSettings.key, value: systemSettings.value })
            .from(systemSettings);
          expectSafeEqual(committedSettings, [], 'rolled back settings must not be committed');
          const readBack = await getSettings(timeoutAdmin, timeoutApp);
          expect(readBack.status).toBe(200);
          expectSafeMatch(
            readBack.body,
            {
              'auth.session_idle_minutes': { value: 30, default: 30 },
              'auth.session_absolute_hours': { value: 12, default: 12 },
            },
            'readBack body must match the expected value (body withheld)',
          );
          expect(await getRevokedAt(idleExpired.sessionId, timeoutApp)).toBeNull();
          expect(await getRevokedAt(absExpired.sessionId, timeoutApp)).toBeNull();
        } finally {
          await timeoutApp.close();
        }
      });
    });

    it('A7 (PGlite): startLateSessionInsertTx withholds Drizzle params on client_type constraint error and forwards sanitized error to deferred', async () => {
      const a7User = await insertTestUser(testApp.db, { username: 'a7.sensitive.user' });
      const sentinelTokenHash = hashSessionToken('a7-secret-session-token-sentinel');
      const sentinelCsrf = 'a7-secret-csrf-token-sentinel';
      const now = new Date();

      const { inserted, txPromise } = startLateSessionInsertTx(testApp.db, {
        id: '11111111-2222-4333-8444-555555555559',
        token_hash: sentinelTokenHash,
        csrf_token: sentinelCsrf,
        user_id: a7User.id,
        client_type: 'INVALID_CLIENT',
        created_at: now,
        last_seen_at: now,
        expires_at: new Date(now.getTime() + HOUR_MS),
        revoked_at: null,
        ip: null,
        user_agent: null,
      });

      let insertedErr: unknown;
      try {
        await awaitWithTimeout(inserted.promise, 5_000, 'A7 deferred rejection');
      } catch (err) {
        insertedErr = err;
      }

      let txErr: unknown;
      try {
        await txPromise;
      } catch (err) {
        txErr = err;
      }

      for (const err of [insertedErr, txErr]) {
        expectSafe(err instanceof Error, 'A7 error must be an Error instance');
        const e = err as Error;
        expectSafe(
          e.message === 'late login session insert tx: query failed (details withheld)',
          'A7 error message must contain only the safe label',
        );
        expectSafe(e.cause === undefined, 'A7 error must not attach raw cause');
        const combined = `${e.message}\n${e.stack ?? ''}`;
        for (const secret of [sentinelTokenHash, sentinelCsrf, 'INVALID_CLIENT']) {
          expectSafe(
            !combined.includes(secret),
            'A7 sanitized error must not contain SQL bind parameters',
          );
        }
      }
    });

    it('A7 (PGlite): a failed insert raises no unhandledRejection when the caller awaits only `inserted`', async () => {
      const user = await insertTestUser(testApp.db, { username: 'a7.inserted.only.user' });
      const now = new Date();
      let unhandledCount = 0;
      const onUnhandled = (): void => {
        unhandledCount += 1;
      };
      process.on('unhandledRejection', onUnhandled);
      try {
        // `txPromise` is left alone on purpose, as in a test that stops at the failed insert
        const sentinelTokenHash = hashSessionToken('a7-inserted-only-token');
        const sentinelCsrf = 'a7-inserted-only-csrf';
        const { inserted } = startLateSessionInsertTx(testApp.db, {
          id: '11111111-2222-4333-8444-555555555558',
          token_hash: sentinelTokenHash,
          csrf_token: sentinelCsrf,
          user_id: user.id,
          client_type: 'INVALID_CLIENT',
          created_at: now,
          last_seen_at: now,
          expires_at: new Date(now.getTime() + HOUR_MS),
          revoked_at: null,
          ip: null,
          user_agent: null,
        });
        let insertedErr: unknown;
        try {
          await awaitWithTimeout(inserted.promise, 5_000, 'A7 deferred rejection');
        } catch (err) {
          insertedErr = err;
        }
        expectSafe(insertedErr instanceof Error, 'A7 error must be an Error instance');
        const e = insertedErr as Error;
        expectSafe(
          e.message === 'late login session insert tx: query failed (details withheld)',
          'A7 error message must contain only the safe label',
        );
        expectSafe(e.cause === undefined, 'A7 error must not attach raw cause');
        const combined = `${e.message}\n${e.stack ?? ''}`;
        for (const secret of [sentinelTokenHash, sentinelCsrf, 'INVALID_CLIENT']) {
          expectSafe(
            !combined.includes(secret),
            'A7 sanitized error must not contain SQL bind parameters',
          );
        }

        // Node reports unhandled rejections after the microtasks, before the next event loop turn
        await new Promise<void>((resolve) => setImmediate(resolve));
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(unhandledCount).toBe(0);
      } finally {
        process.off('unhandledRejection', onUnhandled);
      }
    });

    describe.runIf(HAS_POSTGRES)(
      'S1, S2, S11, S12, B1, B4, B5, B8 PostgreSQL concurrency, deadlock avoidance & transaction_timeout',
      { timeout: 60_000 },
      () => {
        it('S2-PG: setTransactionTimeout(300ms) aborts slow tx with 25P04, rolls back both settings & session, keeps local scope, and pool stays healthy', async () => {
          const { session: target } = await createWebSession();
          const now = new Date();
          let writesConfirmedInTx = false;
          let sleepErrCode: string | undefined;
          let outerErr: unknown;

          try {
            await awaitWithTimeout(
              testApp.db.transaction(async (tx) => {
                await setTransactionTimeout(tx, 300);
                await tx.insert(systemSettings).values([
                  {
                    key: 'auth.session_idle_minutes',
                    value: 60,
                    created_at: now,
                    created_by: admin.id,
                    updated_at: now,
                    updated_by: admin.id,
                  },
                  {
                    key: 'auth.session_absolute_hours',
                    value: 4,
                    created_at: now,
                    created_by: admin.id,
                    updated_at: now,
                    updated_by: admin.id,
                  },
                ]);
                await tx
                  .update(userSessions)
                  .set({ revoked_at: now })
                  .where(eq(userSessions.id, target.sessionId));

                // Confirm BOTH settings (exact key+value pairs) and session revocation are written inside tx BEFORE sleeping
                const inTxSettings = await tx
                  .select({ key: systemSettings.key, value: systemSettings.value })
                  .from(systemSettings)
                  .where(
                    inArray(systemSettings.key, [
                      'auth.session_idle_minutes',
                      'auth.session_absolute_hours',
                    ]),
                  )
                  .orderBy(asc(systemSettings.key));
                const [inTxSession] = await tx
                  .select({ revoked_at: userSessions.revoked_at })
                  .from(userSessions)
                  .where(eq(userSessions.id, target.sessionId));
                expectSafeEqual(
                  inTxSettings,
                  [
                    { key: 'auth.session_absolute_hours', value: 4 },
                    { key: 'auth.session_idle_minutes', value: 60 },
                  ],
                  'inTxSettings must match the expected value (value withheld)',
                );
                expect(inTxSession?.revoked_at?.getTime()).toBe(now.getTime());
                writesConfirmedInTx = true;

                try {
                  await tx.execute(sql`SELECT pg_sleep(0.7)`);
                } catch (err) {
                  sleepErrCode = getPgError(err)?.code;
                  throw err;
                }
              }),
              5_000,
              'PG transaction_timeout(300ms)',
            );
          } catch (err) {
            outerErr = err;
          }

          expect(writesConfirmedInTx).toBe(true);
          expectSafe(
            Object.is(sleepErrCode, '25P04'),
            'sleepErrCode must match the expected value (value withheld)',
          );
          expectSafe(
            isVerifiedTxTimeoutOuterError(outerErr),
            'outer error must be 25P04 or verified pg closed-connection error',
          );

          // Neither setting nor session revocation committed
          const settingRows = await testApp.db
            .select({ key: systemSettings.key, value: systemSettings.value })
            .from(systemSettings)
            .where(
              inArray(systemSettings.key, [
                'auth.session_idle_minutes',
                'auth.session_absolute_hours',
              ]),
            );
          expectSafeEqual(settingRows, [], 'timed out settings write must leave no setting row');
          expect(await getRevokedAt(target.sessionId)).toBeNull();

          // Subsequent normal request succeeds -> pool recovered cleanly from terminated connection
          const nextRes = await getMe(target.cookie);
          expect(nextRes.status).toBe(200);

          // B5 local scope: run all three SHOW transaction_timeout checks (before, inside tx, after)
          // on the SAME pinned PoolClient and assert identical pg_backend_pid().
          const pool = (testApp.db as unknown as { $client: pg.Pool }).$client;
          const pinnedClient = await pool.connect();
          try {
            const pinnedDb = drizzlePg(pinnedClient) as unknown as Db;
            const showTimeoutAndPid = async (
              conn: Db,
            ): Promise<{ timeout: string; pid: number }> => {
              const timeoutRes = await conn.execute(sql`SHOW transaction_timeout`);
              const pidRes = await conn.execute(sql`SELECT pg_backend_pid() AS pid`);
              const timeout = extractRows<{ transaction_timeout: string }>(timeoutRes)[0]
                ?.transaction_timeout;
              const pid = Number(extractRows<{ pid: number | string }>(pidRes)[0]?.pid ?? 0);
              expect(timeout).toBeDefined();
              expect(pid).toBeGreaterThan(0);
              return { timeout: timeout!, pid };
            };

            const beforeState = await showTimeoutAndPid(pinnedDb);
            expectSafe(
              Object.is(beforeState.timeout, '0'),
              'beforeState.timeout must match the expected value (value withheld)',
            );

            let insideState: { timeout: string; pid: number } | undefined;
            await pinnedDb.transaction(async (tx) => {
              await setTransactionTimeout(tx, 300);
              insideState = await showTimeoutAndPid(tx);
            });

            const afterState = await showTimeoutAndPid(pinnedDb);
            expectSafeEqual(
              insideState,
              { timeout: '300ms', pid: beforeState.pid },
              'insideState must match the expected value (value withheld)',
            );
            expectSafeEqual(
              afterState,
              { timeout: '0', pid: beforeState.pid },
              'afterState must match the expected value (value withheld)',
            );
          } finally {
            pinnedClient.release();
          }
        });

        it('T11-07 PG: serializes two concurrent admins on M1_SETTINGS_WRITE when both sessions exceed new absolute limit', async () => {
          vi.useFakeTimers({ toFake: ['Date'], now: FIXED_NOW });
          const { session: blockerAdmin } = await createWebSession(['ADMIN']);
          const { session: waiterAdmin } = await createWebSession(['ADMIN']);

          const nowMs = FIXED_NOW.getTime();
          await setSession(blockerAdmin.sessionId, { created_at: new Date(nowMs - 5 * HOUR_MS) });
          await setSession(waiterAdmin.sessionId, { created_at: new Date(nowMs - 5 * HOUR_MS) });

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
          expectSafeErrorCode(waiterResult.body, 'UNAUTHENTICATED');
          expect((await getRevokedAt(blockerAdmin.sessionId))?.getTime()).toBe(nowMs);
          expect((await getRevokedAt(waiterAdmin.sessionId))?.getTime()).toBe(nowMs);
        });

        it('S11 PG: serializes two concurrent admins at distinct timestamps when blocker (5h) is revoked at t1 and waiter (2h) widens at t2 without overwriting t1', async () => {
          const t1 = FIXED_NOW;
          const t2 = new Date(FIXED_NOW.getTime() + 30 * 1000);
          vi.useFakeTimers({ toFake: ['Date'], now: t1 });

          const { session: blockerAdmin } = await createWebSession(['ADMIN']);
          const { session: waiterAdmin } = await createWebSession(['ADMIN']);

          await setSession(blockerAdmin.sessionId, {
            created_at: new Date(t1.getTime() - 5 * HOUR_MS),
          });
          await setSession(waiterAdmin.sessionId, {
            created_at: new Date(t1.getTime() - 2 * HOUR_MS),
          });

          const settingsService = testApp.app.get(SettingsService);
          const origSetManyInTx = settingsService.setManyInTx.bind(settingsService);
          let setManyCalls = 0;
          vi.spyOn(settingsService, 'setManyInTx').mockImplementation(async (...args) => {
            setManyCalls += 1;
            if (setManyCalls === 2) {
              vi.setSystemTime(t2);
            }
            return origSetManyInTx(...args);
          });

          const { blockerResult, waiterResult } = await raceBlockerThenWaiterOnAdvisoryLock(
            {
              db: testApp.db,
              lockKey: EXPECTED_SETTINGS_WRITE_LOCK,
            },
            () => putSettings(blockerAdmin, { 'auth.session_absolute_hours': 4 }),
            () => putSettings(waiterAdmin, { 'auth.session_absolute_hours': 6 }),
          );

          expect(blockerResult.status).toBe(200);
          expect(waiterResult.status).toBe(200);
          expect(setManyCalls).toBe(2);
          // B8: blocker's revoked_at MUST remain exact t1 (not overwritten by waiter widening at t2!)
          expect((await getRevokedAt(blockerAdmin.sessionId))?.getTime()).toBe(t1.getTime());
          expect(await getRevokedAt(waiterAdmin.sessionId)).toBeNull();

          const readBack = await getSettings(waiterAdmin);
          expect(readBack.status).toBe(200);
          expectSafeMatch(
            readBack.body,
            {
              'auth.session_absolute_hours': { value: 6, default: 12 },
            },
            'readBack body must match the expected value (body withheld)',
          );
        });

        it('S12 PG: bounds waiting on M1_SETTINGS_WRITE with ADMIN_LOCK_TIMEOUT_MS and returns 429 LOCK_TIMEOUT', async () => {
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

            const lockHeld = createDeferred<void>();
            const releaseLock = createDeferred<void>();
            const holder = awaitSensitiveDb(
              'S12 PG advisory lock holder tx',
              timeoutApp.db.transaction(async (tx) => {
                await tx.execute(
                  sql`SELECT pg_advisory_xact_lock(${EXPECTED_SETTINGS_WRITE_LOCK[0]}, ${EXPECTED_SETTINGS_WRITE_LOCK[1]})`,
                );
                const pidRes = await tx.execute(sql`SELECT pg_backend_pid() AS pid`);
                expect(
                  Number(extractRows<{ pid: number | string }>(pidRes)[0]?.pid ?? 0),
                ).toBeGreaterThan(0);
                lockHeld.resolve();
                await releaseLock.promise;
              }),
            ).catch((err: unknown) => {
              lockHeld.reject(err);
              throw err;
            });
            void holder.catch(() => undefined);

            await awaitWithTimeout(
              lockHeld.promise,
              5_000,
              'S12 PG holder acquiring advisory lock',
            );
            const reqPromise = awaitSensitiveRequest(
              'PUT /settings lock timeout',
              request(timeoutApp.app.getHttpServer())
                .put('/api/v1/settings')
                .set('Connection', 'close')
                .set('Cookie', timeoutAdmin.cookie)
                .set('X-CSRF-Token', timeoutAdmin.csrfToken)
                .send({ 'auth.session_absolute_hours': 6 }),
            );
            void reqPromise.catch(() => undefined);
            try {
              let hung = false;
              let res: request.Response | null = null;
              try {
                res = await awaitWithTimeout(reqPromise, 2_000, 'PUT /settings lock timeout');
              } catch {
                hung = true;
                // Release lock first so server cleans up cleanly before failing with AssertionError
                releaseLock.resolve();
                await holder;
                await reqPromise.catch(() => undefined);
              }
              expect(hung).toBe(false);
              expect(res?.status).toBe(429);
              expectSafeMatch(
                res?.body,
                {
                  code: 'RATE_LIMITED',
                  details: { reason: 'LOCK_TIMEOUT' },
                },
                'response body must match the expected value (body withheld)',
              );
            } finally {
              releaseLock.resolve();
              await holder;
            }
          } finally {
            await timeoutApp.close();
          }
        });

        it('S1-RACE PG: POST /auth/password racing PUT /settings on a 2-session user in opposite lock order never deadlocks (no 500)', async () => {
          // ADMIN_LOCK_TIMEOUT_MS = 2500 > PostgreSQL default deadlock_timeout (1000ms)
          // so plain UPDATE hits 40P01 (500) before lock_timeout, while lockSessionsUnqueued returns 429 cleanly.
          const raceApp = await createTestApp({ env: { ADMIN_LOCK_TIMEOUT_MS: '2500' } });
          try {
            const raceAdmin = await createAndLoginUser(raceApp.db, raceApp.app.getHttpServer(), {
              username: 's1.cpw.admin',
              all_stations: true,
              roleCodes: ['ADMIN'],
            });
            const u = await createWebSession(['ENG'], raceApp);
            const s1 = u.session;
            const s2 = await loginFresh(
              raceApp.db,
              raceApp.app.getHttpServer(),
              u.username,
              u.password,
            );

            // Backdate in strict order s1 then s2 so heap ctid(s1) < ctid(s2)
            const fiveHoursAgo = new Date(Date.now() - 5 * HOUR_MS);
            await setSession(s1.sessionId, { created_at: fiveHoursAgo }, raceApp);
            await setSession(s2.sessionId, { created_at: fiveHoursAgo }, raceApp);

            const ctidCheck = await raceApp.db.execute(sql`
              SELECT id FROM user_session
              WHERE id IN (${s1.sessionId}, ${s2.sessionId})
              ORDER BY ctid ASC
            `);
            expectSafeEqual(
              extractRows<{ id: string }>(ctidCheck).map((r) => r.id),
              [s1.sessionId, s2.sessionId],
              'extractRows id string ctidCheck .map r must match the expected value (value withheld)',
            );

            const holdingS2 = createDeferred<void>();
            const proceedRevoke = createDeferred<void>();
            const sessionService = raceApp.app.get(SessionService);
            const origRevokeAll = sessionService.revokeAllForUser.bind(sessionService);
            vi.spyOn(sessionService, 'revokeAllForUser').mockImplementationOnce(
              async (userId, exceptSessionId, tx) => {
                holdingS2.resolve();
                await proceedRevoke.promise;
                return origRevokeAll(userId, exceptSessionId, tx);
              },
            );

            // changePassword uses s2 -> locks s2 in isActiveById, pauses right before revoking s1
            let changePwEarlyStatus: number | null = null;
            const changePwPromise = awaitSensitiveRequest(
              'POST /api/v1/auth/password (S1 race)',
              request(raceApp.app.getHttpServer())
                .post('/api/v1/auth/password')
                .set('Connection', 'close')
                .set('Cookie', s2.cookie)
                .set('X-CSRF-Token', s2.csrfToken)
                .send({
                  current_password: u.password,
                  new_password: 'NewStrongPassword987!',
                }),
            ).then((res) => {
              changePwEarlyStatus = res.status;
              return res;
            });
            void changePwPromise.catch(() => undefined);

            await Promise.race([
              awaitWithTimeout(holdingS2.promise, 10_000, 'changePassword holding s2'),
              changePwPromise.then((res) => {
                throw new Error(
                  `changePassword settled early with HTTP ${res.status} before locking s2`,
                );
              }),
            ]);
            expect(changePwEarlyStatus).toBeNull();

            const skipSpy = spySkipLockedCount(raceApp.db);
            try {
              // Start PUT /settings (12 -> 4): locks s1 first, then encounters s2 (held by changePassword)
              const settingsPromise = putSettings(
                raceAdmin,
                { 'auth.session_absolute_hours': 4 },
                raceApp,
              );
              void settingsPromise.catch(() => undefined);

              // Wait deterministically until PUT /settings has locked s1 and either polled s2 via
              // lockSessionsUnqueued (pass 2) or blocked on s2 via plain UPDATE.
              await waitForPgCondition(
                async () => skipSpy.getCount() >= 2 || (await hasUserSessionLockWaiter(raceApp.db)),
                5_000,
                'PUT /settings reaching s2 after locking s1',
              );

              proceedRevoke.resolve();

              const [changePwRes, settingsRes] = await Promise.all([
                changePwPromise,
                settingsPromise,
              ]);

              expect(changePwRes.status).toBe(204);
              expectSafe(
                [200, 429].includes(settingsRes.status),
                '[200 429] must match the expected value (value withheld)',
              );
              expectSafe(
                (await getRevokedAt(s1.sessionId, raceApp)) !== null,
                's1 must be revoked by changePassword',
              );
              const readBack = await getSettings(raceAdmin, raceApp);
              expect(readBack.status).toBe(200);
              if (settingsRes.status === 429) {
                expect(await getRevokedAt(s2.sessionId, raceApp)).toBeNull();
                expectSafeMatch(
                  readBack.body,
                  {
                    'auth.session_absolute_hours': { value: 12, default: 12 },
                  },
                  'readBack body must match the expected value (body withheld)',
                );
              } else {
                expectSafe(
                  (await getRevokedAt(s2.sessionId, raceApp)) !== null,
                  's2 must be revoked when settings update succeeds',
                );
                expectSafeMatch(
                  readBack.body,
                  {
                    'auth.session_absolute_hours': { value: 4, default: 12 },
                  },
                  'readBack body must match the expected value (body withheld)',
                );
              }
            } finally {
              skipSpy.restore();
              proceedRevoke.resolve();
            }
          } finally {
            await raceApp.close();
          }
        });

        async function runAdminTargetOppositeOrderRace(
          flowName: 'lock' | 'resetPassword',
        ): Promise<void> {
          // ADMIN_LOCK_TIMEOUT_MS = 2500 > PostgreSQL deadlock_timeout (1000ms)
          const raceApp = await createTestApp({ env: { ADMIN_LOCK_TIMEOUT_MS: '2500' } });
          try {
            const settingsAdmin = await createAndLoginUser(
              raceApp.db,
              raceApp.app.getHttpServer(),
              {
                username: `s1.${flowName}.settings.admin`,
                all_stations: true,
                roleCodes: ['ADMIN'],
              },
            );
            const userAdmin = await createAndLoginUser(raceApp.db, raceApp.app.getHttpServer(), {
              username: `s1.${flowName}.user.admin`,
              all_stations: true,
              roleCodes: ['ADMIN'],
            });

            const target = await createWebSession(['ENG'], raceApp);
            const dummy = await createWebSession(['ENG'], raceApp);
            const targetS2 = await loginFresh(
              raceApp.db,
              raceApp.app.getHttpServer(),
              target.username,
              target.password,
            );

            // Force deterministic opposite ordering between heap ctid and UUID ASC:
            // ctid order: sHigh (UUID ffff...) -> sMid (dummy, UUID 8888...) -> sLow (UUID 0000...)
            const highId = 'ffffffff-0000-4000-8000-000000000003';
            const midId = '88888888-0000-4000-8000-000000000002';
            const lowId = '00000000-0000-4000-8000-000000000001';
            const fiveHoursAgo = new Date(Date.now() - 5 * HOUR_MS);

            // Update in strict order: sHigh, then sMid, then sLow so physical heap order is [highId, midId, lowId]
            await raceApp.db
              .update(userSessions)
              .set({ id: highId, created_at: fiveHoursAgo })
              .where(eq(userSessions.id, target.session.sessionId));
            await raceApp.db
              .update(userSessions)
              .set({ id: midId, created_at: fiveHoursAgo })
              .where(eq(userSessions.id, dummy.session.sessionId));
            await raceApp.db
              .update(userSessions)
              .set({ id: lowId, created_at: fiveHoursAgo })
              .where(eq(userSessions.id, targetS2.sessionId));

            const ctidCheck = await raceApp.db.execute(sql`
              SELECT id FROM user_session
              WHERE id IN (${highId}, ${midId}, ${lowId})
              ORDER BY ctid ASC
            `);
            expectSafeEqual(
              extractRows<{ id: string }>(ctidCheck).map((r) => r.id),
              [highId, midId, lowId],
              'extractRows id string ctidCheck .map r must match the expected value (value withheld)',
            );

            // Step 1: helper tx holds sMid (unrelated dummy user's session)
            const midHeld = createDeferred<void>();
            const releaseMid = createDeferred<void>();
            const midHolder = awaitSensitiveDb(
              `S1-RACE PG midHolder tx (${flowName})`,
              raceApp.db.transaction(async (tx) => {
                await tx
                  .select({ id: userSessions.id })
                  .from(userSessions)
                  .where(eq(userSessions.id, midId))
                  .for('update');
                midHeld.resolve();
                await releaseMid.promise;
              }),
            ).catch((err: unknown) => {
              midHeld.reject(err);
              throw err;
            });
            void midHolder.catch(() => undefined);

            await awaitWithTimeout(midHeld.promise, 5_000, 'helper holding sMid');

            const skipSpy = spySkipLockedCount(raceApp.db);
            try {
              // Step 2: start PUT /settings (12 -> 4)
              // - Plain UPDATE scans heap: locks sHigh, then pauses blocked on sMid!
              // - lockSessionsUnqueued: locks sLow & sHigh (SKIP LOCKED), polls sMid!
              const settingsPromise = putSettings(
                settingsAdmin,
                { 'auth.session_absolute_hours': 4 },
                raceApp,
              );
              void settingsPromise.catch(() => undefined);

              await waitForPgCondition(
                async () => skipSpy.getCount() >= 2 || (await hasUserSessionLockWaiter(raceApp.db)),
                5_000,
                `PUT /settings reaching sMid (${flowName})`,
              );

              // Step 3: start users.lock or users.resetPassword on target user (locks target sessions ORDER BY id ASC)
              // - Plain UPDATE: locks sLow, then blocks on sHigh (held by PUT /settings) -> opposite cycle ready!
              // - lockSessionsUnqueued: waits on sLow (held by PUT /settings) -> no cycle!
              const [targetRow] = await raceApp.db
                .select({ version: users.version })
                .from(users)
                .where(eq(users.id, target.userId));
              expect(targetRow).toBeDefined();

              let flowEarlyStatus: number | null = null;
              const flowPromise = (
                flowName === 'lock'
                  ? awaitSensitiveRequest(
                      'PUT /api/v1/users/:id (lock S1 race)',
                      request(raceApp.app.getHttpServer())
                        .put(`/api/v1/users/${target.userId}`)
                        .set('Connection', 'close')
                        .set('Cookie', userAdmin.cookie)
                        .set('X-CSRF-Token', userAdmin.csrfToken)
                        .send({
                          full_name: 'Locked Target User',
                          locale: 'vi',
                          role_codes: ['ENG'],
                          all_stations: true,
                          station_ids: [],
                          locked: true,
                          base_version: targetRow!.version,
                        }),
                    )
                  : awaitSensitiveRequest(
                      'POST /api/v1/users/:id/reset-password (S1 race)',
                      request(raceApp.app.getHttpServer())
                        .post(`/api/v1/users/${target.userId}/reset-password`)
                        .set('Connection', 'close')
                        .set('Cookie', userAdmin.cookie)
                        .set('X-CSRF-Token', userAdmin.csrfToken)
                        .send({}),
                    )
              ).then((res) => {
                flowEarlyStatus = res.status;
                return res;
              });
              void flowPromise.catch(() => undefined);

              // Wait until flow is queued on a user_session row lock held by PUT /settings.
              // Fail fast with AssertionError if flow returns early (e.g. 400 validation error) instead of waiting for timeout.
              await waitForPgCondition(
                async () => {
                  if (flowEarlyStatus !== null) {
                    return true;
                  }
                  const res = await raceApp.db.execute(sql`
                    SELECT COUNT(*)::int AS cnt
                    FROM pg_stat_activity
                    WHERE datname = current_database()
                      AND state = 'active'
                      AND wait_event_type = 'Lock'
                      AND query ILIKE '%user_session%'
                      AND query ILIKE '%for update%'
                  `);
                  return (extractRows<{ cnt: number }>(res)[0]?.cnt ?? 0) >= 1;
                },
                5_000,
                `${flowName} waiting on user_session lock`,
              );
              expect(flowEarlyStatus).toBeNull();

              // Step 4: release sMid -> plain UPDATE moves to sLow and hits 40P01 deadlock (500);
              // lockSessionsUnqueued acquires sMid, commits 200, and unblocks flow to commit 200!
              releaseMid.resolve();
              await midHolder;

              const [settingsRes, flowRes] = await Promise.all([settingsPromise, flowPromise]);
              expectSafe(
                [200, 429].includes(settingsRes.status),
                '[200 429] must match the expected value (value withheld)',
              );
              expect(flowRes.status).toBe(200);

              // Verify final DB consistency: target sessions revoked, and unrelated dummy midId revoked ONLY by PUT /settings
              const finalSessions = await raceApp.db
                .select({ id: userSessions.id, revoked_at: userSessions.revoked_at })
                .from(userSessions)
                .where(inArray(userSessions.id, [highId, lowId]));
              expectSafeEqual(
                finalSessions.map((s) => s.id).sort(),
                [lowId, highId],
                'finalSessions.map s must match the expected value (value withheld)',
              );
              for (const s of finalSessions) {
                expectSafe(s.revoked_at !== null, 'target session must be revoked');
              }

              const midRevokedAt = await getRevokedAt(midId, raceApp);
              if (settingsRes.status === 200) {
                expectSafe(midRevokedAt !== null, 'midId must be revoked by PUT /settings');
              } else {
                expect(midRevokedAt).toBeNull();
              }

              const readBack = await getSettings(settingsAdmin, raceApp);
              expect(readBack.status).toBe(200);
              expectSafeMatch(
                readBack.body,
                {
                  'auth.session_absolute_hours': {
                    value: settingsRes.status === 200 ? 4 : 12,
                    default: 12,
                  },
                },
                'readBack body must match the expected value (body withheld)',
              );

              const [finalUser] = await raceApp.db
                .select({
                  locked: users.locked,
                  must_change_password: users.must_change_password,
                })
                .from(users)
                .where(eq(users.id, target.userId));
              if (flowName === 'lock') {
                expect(finalUser?.locked).toBe(true);
              } else {
                expect(finalUser?.must_change_password).toBe(true);
              }
            } finally {
              skipSpy.restore();
              releaseMid.resolve();
              await midHolder;
            }
          } finally {
            await raceApp.close();
          }
        }

        it('S1-RACE PG: PUT /users/:id (lock) racing PUT /settings on a 2-session user in opposite lock order never deadlocks (no 500)', async () => {
          await runAdminTargetOppositeOrderRace('lock');
        });

        it('S1-RACE PG: POST /users/:id/reset-password racing PUT /settings on a 2-session user in opposite lock order never deadlocks (no 500)', async () => {
          await runAdminTargetOppositeOrderRace('resetPassword');
        });

        it('B1-PG: late-committed login session after last scan does not deadlock with reset-password (no 40P01, H revoked)', async () => {
          // ADMIN_LOCK_TIMEOUT_MS = 2500 > PostgreSQL deadlock_timeout (1000ms) so plain UPDATE hits 40P01 (500)
          const raceApp = await createTestApp({ env: { ADMIN_LOCK_TIMEOUT_MS: '2500' } });
          try {
            const settingsAdmin = await createAndLoginUser(
              raceApp.db,
              raceApp.app.getHttpServer(),
              {
                username: 'b1.pg.settings.admin',
                all_stations: true,
                roleCodes: ['ADMIN'],
              },
            );
            const userAdmin = await createAndLoginUser(raceApp.db, raceApp.app.getHttpServer(), {
              username: 'b1.pg.user.admin',
              all_stations: true,
              roleCodes: ['ADMIN'],
            });
            const target = await createWebSession(['ENG'], raceApp);

            const highId = 'ffffffff-0000-4000-8000-000000000012';
            const lowId = '00000000-0000-4000-8000-000000000011';
            const nowMs = Date.now();
            const now = new Date(nowMs);

            // Seed old idle limit = 5m (cutoff = now - 5m + 2m = now - 3m)
            await raceApp.db.insert(systemSettings).values({
              key: 'auth.session_idle_minutes',
              value: 5,
              created_at: now,
              created_by: settingsAdmin.id,
              updated_at: now,
              updated_by: settingsAdmin.id,
            });

            // Target has expired session H (UUID ffff..., last_seen_at = now - 10m < cutoff)
            await raceApp.db
              .update(userSessions)
              .set({
                id: highId,
                created_at: new Date(nowMs - 1 * HOUR_MS),
                last_seen_at: new Date(nowMs - 10 * MINUTE_MS),
                expires_at: new Date(nowMs + 11 * HOUR_MS),
              })
              .where(eq(userSessions.id, target.session.sessionId));

            // Step 1: uncommitted login tx inserts session L (UUID 0000..., last_seen_at = now - 4m < cutoff)
            const {
              inserted: lateInserted,
              commit: commitLate,
              txPromise: lateLoginTx,
            } = startLateSessionInsertTx(raceApp.db, {
              id: lowId,
              token_hash: hashSessionToken('b1-pg-late-login-token'),
              csrf_token: 'b1-pg-late-login-csrf',
              user_id: target.userId,
              client_type: 'WEB',
              created_at: new Date(nowMs - 4 * MINUTE_MS),
              last_seen_at: new Date(nowMs - 4 * MINUTE_MS),
              expires_at: new Date(nowMs + 11 * HOUR_MS),
              revoked_at: null,
              ip: null,
              user_agent: null,
            });
            await awaitWithTimeout(lateInserted.promise, 5_000, 'late login tx inserting L');

            // Step 2: pause PUT /settings right after lockSessionsUnqueued finishes (holding H, not seeing L)
            const afterScan = createDeferred<void>();
            const proceedUpdate = createDeferred<void>();
            const settingsService = raceApp.app.get(SettingsService);
            const proto = settingsService as unknown as {
              lockSessionsUnqueued: (
                tx: Db,
                condition: unknown,
                timeoutMs: number,
              ) => Promise<string[]>;
            };
            const origLock = proto.lockSessionsUnqueued.bind(settingsService);
            vi.spyOn(proto, 'lockSessionsUnqueued').mockImplementationOnce(
              async (tx, condition, timeoutMs) => {
                const locked = await origLock(tx, condition, timeoutMs);
                afterScan.resolve();
                await proceedUpdate.promise;
                return locked;
              },
            );

            // Intercept reset-password right BEFORE revokeAllForUser so we prove H was ALREADY
            // revoked by PUT /settings while L is still unrevoked until reset-password runs.
            let revokeAllIntercepted = false;
            let beforeRevokeAllById = new Map<string, Date | null>();
            const sessionService = raceApp.app.get(SessionService);
            const origRevokeAll = sessionService.revokeAllForUser.bind(sessionService);
            vi.spyOn(sessionService, 'revokeAllForUser').mockImplementationOnce(
              async (userId, exceptSessionId, tx) => {
                const committedRows = await raceApp.db
                  .select({ id: userSessions.id, revoked_at: userSessions.revoked_at })
                  .from(userSessions)
                  .where(inArray(userSessions.id, [highId, lowId]));
                beforeRevokeAllById = new Map(committedRows.map((r) => [r.id, r.revoked_at]));
                revokeAllIntercepted = true;
                return origRevokeAll(userId, exceptSessionId, tx);
              },
            );

            try {
              const settingsPromise = putSettings(
                settingsAdmin,
                { 'auth.session_idle_minutes': 30 },
                raceApp,
              );
              void settingsPromise.catch(() => undefined);
              await awaitWithTimeout(afterScan.promise, 5_000, 'PUT /settings finishing scan');

              // Step 3: commit late login tx -> L is now visible and matches idle cutoff
              commitLate.resolve();
              await lateLoginTx;

              // Step 4: reset-password locks L (0000...) then blocks waiting on H (ffff..., held by PUT /settings)
              let resetEarlyStatus: number | null = null;
              const resetPromise = awaitSensitiveRequest(
                'POST /api/v1/users/:id/reset-password (B1-PG)',
                request(raceApp.app.getHttpServer())
                  .post(`/api/v1/users/${target.userId}/reset-password`)
                  .set('Connection', 'close')
                  .set('Cookie', userAdmin.cookie)
                  .set('X-CSRF-Token', userAdmin.csrfToken)
                  .send({}),
              ).then((res) => {
                resetEarlyStatus = res.status;
                return res;
              });
              void resetPromise.catch(() => undefined);

              await waitForPgCondition(
                async () => {
                  if (resetEarlyStatus !== null) {
                    return true;
                  }
                  const res = await raceApp.db.execute(sql`
                    SELECT COUNT(*)::int AS cnt
                    FROM pg_stat_activity
                    WHERE datname = current_database()
                      AND state = 'active'
                      AND wait_event_type = 'Lock'
                      AND query ILIKE '%user_session%'
                      AND query ILIKE '%for update%'
                  `);
                  return (extractRows<{ cnt: number }>(res)[0]?.cnt ?? 0) >= 1;
                },
                5_000,
                'B1-PG reset-password waiting on H lock',
              );
              expect(resetEarlyStatus).toBeNull();

              // Step 5: resume PUT /settings UPDATE -> touches ONLY lockedIds [H], commits 200 without waiting on L!
              // Without `id = ANY(lockedIds)`, UPDATE tries to lock L (held by reset-password) -> 40P01 deadlock!
              proceedUpdate.resolve();

              const [settingsRes, resetRes] = await Promise.all([settingsPromise, resetPromise]);
              expect(settingsRes.status).toBe(200);
              expect(resetRes.status).toBe(200);

              // Right before reset-password's revokeAllForUser: H was ALREADY revoked by PUT /settings, L still live
              expect(revokeAllIntercepted).toBe(true);
              expectSafeEqual(
                [...beforeRevokeAllById.keys()].sort(),
                [lowId, highId],
                '[...beforeRevokeAllById.keys ].sort must match the expected value (value withheld)',
              );
              const highRevokedBeforeReset = beforeRevokeAllById.get(highId) ?? null;
              expectSafe(
                highRevokedBeforeReset !== null,
                'H must already be revoked by PUT /settings before reset-password runs revokeAllForUser',
              );
              expectSafe(
                Object.is(beforeRevokeAllById.get(lowId), null),
                'beforeRevokeAllById.get lowId must match the expected value (value withheld)',
              );

              // After reset-password completes: L is now revoked and H keeps PUT /settings's exact revoked_at
              const afterResetRows = await raceApp.db
                .select({ id: userSessions.id, revoked_at: userSessions.revoked_at })
                .from(userSessions)
                .where(inArray(userSessions.id, [highId, lowId]));
              const afterResetById = new Map(afterResetRows.map((r) => [r.id, r.revoked_at]));
              expectSafeEqual(
                [...afterResetById.keys()].sort(),
                [lowId, highId],
                '[...afterResetById.keys ].sort must match the expected value (value withheld)',
              );
              expect(afterResetById.get(highId)?.getTime()).toBe(highRevokedBeforeReset!.getTime());
              expectSafe(afterResetById.get(lowId) !== null, 'L must be revoked by reset-password');

              const readBack = await getSettings(settingsAdmin, raceApp);
              expect(readBack.status).toBe(200);
              expectSafeMatch(
                readBack.body,
                {
                  'auth.session_idle_minutes': { value: 30, default: 30 },
                },
                'readBack body must match the expected value (body withheld)',
              );
            } finally {
              commitLate.resolve();
              proceedUpdate.resolve();
              await lateLoginTx.catch(() => undefined);
            }
          } finally {
            await raceApp.close();
          }
        });

        it('C1-PG: login txTimeoutMs=300 aborts a login held 700ms after its LOGIN_OK row, rolls back all four writes without leaking secrets, and the next login succeeds', async () => {
          const capturedLogs: string[] = [];
          const c1Logger = new AppLogger('C1PgTest', {
            write: (line) => {
              capturedLogs.push(line);
            },
          });
          const c1App = await createTestApp({
            logger: c1Logger,
            loginTiming: { stepMs: 1, txTimeoutMs: 300 },
          });
          try {
            const loginPassword = 'C1TxTimeoutSecret#2026!';
            const user = await insertTestUser(c1App.db, {
              username: 'c1.pg.timeout.user',
              password: loginPassword,
            });
            await assignRolesToUser(c1App.db, user.id, ['ENG']);

            const oldSession = await loginFresh(
              c1App.db,
              c1App.app.getHttpServer(),
              user.username,
              loginPassword,
            );
            const beforeLastLoginAt = new Date('2026-06-15T10:00:00.000Z');
            await c1App.db
              .update(users)
              .set({ last_login_at: beforeLastLoginAt })
              .where(eq(users.id, user.id));
            const beforeAuditId = await getMaxAuditId(c1App.db);

            // Capture the login tx and the secrets it generates, so we can read inside that tx and
            // assert that neither the HTTP response nor the server logs ever leak them.
            let loginTx: Db | undefined;
            let createdSessionId: string | undefined;
            let createdToken: string | undefined;
            let createdCsrfToken: string | undefined;
            const sessionService = c1App.app.get(SessionService);
            const origCreate = sessionService.create.bind(sessionService);
            vi.spyOn(sessionService, 'create').mockImplementationOnce(async (...args) => {
              const created = await origCreate(...args);
              loginTx = args[4];
              createdSessionId = created.sessionId;
              createdToken = created.token;
              createdCsrfToken = created.csrfToken;
              return created;
            });

            const readLoginWrites = async (conn: Db) => {
              const sessions = await conn
                .select({ id: userSessions.id, revoked_at: userSessions.revoked_at })
                .from(userSessions)
                .where(eq(userSessions.user_id, user.id));
              const [userRow] = await conn
                .select({ last_login_at: users.last_login_at })
                .from(users)
                .where(eq(users.id, user.id));
              const audits = await getAuditRowsAfter(conn, beforeAuditId, {
                entity: 'auth',
                entityId: String(user.id),
              });
              const oldRow = sessions.find((row) => row.id === oldSession.sessionId);
              const newRows = sessions.filter((row) => row.id !== oldSession.sessionId);
              return {
                newSessionIds: newRows.map((row) => row.id),
                newSessionsLive: newRows.every((row) => row.revoked_at === null),
                oldSessionFound: oldRow !== undefined,
                oldSessionRevoked: (oldRow?.revoked_at ?? null) !== null,
                lastLoginAtMs: userRow?.last_login_at?.getTime() ?? null,
                auditCount: audits.length,
                loginOkCount: audits.filter((row) => row.field === 'LOGIN_OK').length,
              };
            };

            // Let the login write its LOGIN_OK row first, read all four writes back inside the same
            // tx, and only then hold it for 700 ms (> txTimeoutMs 300 ms). Nothing is asserted in
            // here: a failed assertion would only turn into the expected 500.
            let inTx: Awaited<ReturnType<typeof readLoginWrites>> | undefined;
            let sleepErrCode: string | undefined;
            const auditService = c1App.app.get(AuditService);
            const origWrite = auditService.write.bind(auditService);
            vi.spyOn(auditService, 'write').mockImplementationOnce(async (tx, actor, rows) => {
              await origWrite(tx, actor, rows);
              // The tx that created the session, so that a write sent elsewhere cannot follow it
              const conn = loginTx ?? tx;
              inTx = await readLoginWrites(conn);
              try {
                await conn.execute(sql`SELECT pg_sleep(0.7)`);
              } catch (err) {
                sleepErrCode = getPgError(err)?.code;
                throw err;
              }
            });

            const loginStartMs = Date.now();
            const timedOutRes = await awaitSensitiveRequest(
              'POST /api/v1/auth/login (C1-PG timeout)',
              request(c1App.app.getHttpServer())
                .post('/api/v1/auth/login')
                .set('Connection', 'close')
                .set('Cookie', oldSession.cookie)
                .send({ username: user.username, password: loginPassword }),
            );
            const loginEndMs = Date.now();

            expect(timedOutRes.status).toBe(500);
            expectSafe(
              isExactErrorBody(timedOutRes.body, 'INTERNAL_ERROR', 'Internal server error'),
              'C1-PG 500 response must hold exactly the generic INTERNAL_ERROR body',
            );
            expectSafe(
              timedOutRes.headers['set-cookie'] === undefined,
              'C1-PG 500 response must not set any cookie',
            );

            // Inside the tx, before the timeout: all four writes were really there
            expect(inTx).toBeDefined();
            expectSafe(
              createdSessionId !== undefined &&
                inTx!.newSessionIds.length === 1 &&
                inTx!.newSessionIds[0] === createdSessionId &&
                inTx!.newSessionsLive,
              'login tx must hold exactly one new live session before the timeout',
            );
            expectSafe(
              inTx!.oldSessionFound && inTx!.oldSessionRevoked,
              'login tx must have revoked the old session before the timeout',
            );
            expectSafe(
              inTx!.lastLoginAtMs !== null &&
                inTx!.lastLoginAtMs >= loginStartMs &&
                inTx!.lastLoginAtMs <= loginEndMs,
              'login tx must have set last_login_at to the time of this login before the timeout',
            );
            expect(inTx!.auditCount).toBe(1);
            expect(inTx!.loginOkCount).toBe(1);

            // After the abort: all four are back to what they were
            const afterAbort = await readLoginWrites(c1App.db);
            expect(afterAbort.newSessionIds.length).toBe(0);
            expectSafe(
              afterAbort.oldSessionFound && !afterAbort.oldSessionRevoked,
              'aborted login must leave the old session live',
            );
            expect((await getMe(oldSession.cookie, c1App)).status).toBe(200);
            expectSafe(
              Object.is(afterAbort.lastLoginAtMs, beforeLastLoginAt.getTime()),
              'afterAbort.lastLoginAtMs must match the expected value (value withheld)',
            );
            expect(afterAbort.auditCount).toBe(0);
            expectSafe(
              Object.is(sleepErrCode, '25P04'),
              'sleepErrCode must match the expected value (value withheld)',
            );

            // Response and captured logs must never expose a secret of the new or the old session
            expectSafe(
              createdToken !== undefined && createdCsrfToken !== undefined,
              'sessionService.create must have run before the timeout',
            );
            const oldToken = oldSession.cookie.slice(oldSession.cookie.indexOf('=') + 1);
            expectSafe(oldToken.length >= 40, 'old session token must be a real token');
            const responseText = `${timedOutRes.text}\n${JSON.stringify(timedOutRes.headers)}`;
            const logText = capturedLogs.join('\n');
            expect(capturedLogs.length).toBeGreaterThanOrEqual(1);
            for (const secret of [
              createdCsrfToken!,
              createdToken!,
              hashSessionToken(createdToken!),
              oldSession.csrfToken,
              oldToken,
              hashSessionToken(oldToken),
              loginPassword,
            ]) {
              expectSafe(
                !responseText.includes(secret),
                'C1-PG 500 response must not contain CSRF token, session token/hash, or password',
              );
              expectSafe(
                !logText.includes(secret),
                'C1-PG captured logs must not contain CSRF token, session token/hash, or password',
              );
            }

            // Subsequent normal login succeeds (pool recovered cleanly from terminated connection)
            const retryRes = await awaitSensitiveRequest(
              'POST /api/v1/auth/login (C1-PG retry)',
              request(c1App.app.getHttpServer())
                .post('/api/v1/auth/login')
                .set('Connection', 'close')
                .set('Cookie', oldSession.cookie)
                .send({ username: user.username, password: loginPassword }),
            );
            expect(retryRes.status).toBe(200);
            expectSafe(
              (await getRevokedAt(oldSession.sessionId, c1App)) !== null,
              'subsequent successful login must revoke previous session',
            );
            const auditsAfterRetry = await getAuditRowsAfter(c1App.db, beforeAuditId, {
              entity: 'auth',
              entityId: String(user.id),
            });
            expect(auditsAfterRetry.length).toBe(1);
            expectSafe(
              auditsAfterRetry[0]!.field === 'LOGIN_OK',
              'subsequent login must write its LOGIN_OK audit row',
            );
          } finally {
            await c1App.close();
          }
        });
      },
    );

    // Reference admin2 so unused-var lint stays clean if PG tests are skipped
    it('allows a second admin to save settings cleanly after another admin', async () => {
      await refreshAdminSession(admin, new Date());
      await refreshAdminSession(admin2, new Date());
      const res1 = await putSettings(admin, { 'auth.session_absolute_hours': 10 });
      expect(res1.status).toBe(200);
      const res2 = await putSettings(admin2, { 'auth.session_absolute_hours': 12 });
      expect(res2.status).toBe(200);
    });
  },
);
