import { asc, eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';
import { ADVISORY_LOCKS, extractRows } from '../../src/db/pg-utils.js';
import { auditLog, teams, users } from '../../src/modules/m1-platform/schema.js';
import { createAndLoginUser, insertTestStation, type LoggedInTestUser } from '../helpers/rbac.js';
import { versionOf } from '../helpers/record-version.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { expectSafeMatch } from '../helpers/auth-assertions.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';

const HAS_POSTGRES = Boolean(process.env['TEST_DATABASE_URL']);

/**
 * Fixed lock-hold duration well above the configured ADMIN_LOCK_TIMEOUT_MS (200ms) and below the
 * default 5000ms. With the 5000ms default, the waiter would outlast this hold and succeed (200)
 * after blocker release instead of timing out with 429 before release.
 */
const BLOCKER_HOLD_MS = 3000;
const MAX_WAIT_TIMEOUT_BUDGET_MS = 1500;

interface ObservedWaiter {
  pid: number;
  observedAt: number;
}

async function waitForAdvisoryWaiter(
  db: TestApp['db'],
  lockKey: readonly [number, number],
  blockerPid: number,
  isDone: () => boolean,
  timeoutMs = 2000,
): Promise<ObservedWaiter | null> {
  const [classId, objId] = lockKey;
  let dbError: Error | undefined;
  try {
    const observed = await vi.waitFor(
      async () => {
        if (isDone()) {
          return null;
        }
        let res: unknown;
        try {
          res = await db.execute<{ pid: number }>(sql`
            SELECT pid
            FROM pg_locks
            WHERE locktype = 'advisory'
              AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
              AND classid = ${classId}
              AND objid = ${objId}
              AND objsubid = 2
              AND granted = false
              AND ${blockerPid} = ANY(pg_blocking_pids(pid))
            LIMIT 1
          `);
        } catch (err) {
          dbError = err instanceof Error ? err : new Error(String(err));
          return null;
        }
        const pid = extractRows<{ pid: number | string }>(res)[0]?.pid;
        if (pid !== undefined) {
          return { pid: Number(pid), observedAt: Date.now() };
        }
        throw new Error('advisory waiter not yet observed');
      },
      { timeout: timeoutMs, interval: 5 },
    );
    if (dbError !== undefined) {
      throw dbError;
    }
    return observed;
  } catch (err) {
    if (dbError !== undefined) {
      throw dbError;
    }
    if (
      err instanceof Error &&
      (err.message === 'advisory waiter not yet observed' || err.message.startsWith('Timed out'))
    ) {
      return null;
    }
    throw err;
  }
}

async function waitForRowLockWaiterHoldingAdvisory(
  db: TestApp['db'],
  advisoryLockKey: readonly [number, number],
  blockerPid: number,
  isDone: () => boolean,
  timeoutMs = 2000,
): Promise<ObservedWaiter | null> {
  const [classId, objId] = advisoryLockKey;
  let dbError: Error | undefined;
  try {
    const observed = await vi.waitFor(
      async () => {
        if (isDone()) {
          return null;
        }
        let res: unknown;
        try {
          res = await db.execute<{ pid: number }>(sql`
            SELECT l.pid
            FROM pg_locks l
            WHERE l.granted = false
              AND l.locktype <> 'advisory'
              AND ${blockerPid} = ANY(pg_blocking_pids(l.pid))
              AND EXISTS (
                SELECT 1
                FROM pg_locks a
                WHERE a.pid = l.pid
                  AND a.locktype = 'advisory'
                  AND a.database = (SELECT oid FROM pg_database WHERE datname = current_database())
                  AND a.classid = ${classId}
                  AND a.objid = ${objId}
                  AND a.objsubid = 2
                  AND a.granted = true
              )
            LIMIT 1
          `);
        } catch (err) {
          dbError = err instanceof Error ? err : new Error(String(err));
          return null;
        }
        const pid = extractRows<{ pid: number | string }>(res)[0]?.pid;
        if (pid !== undefined) {
          return { pid: Number(pid), observedAt: Date.now() };
        }
        throw new Error('row lock waiter not yet observed');
      },
      { timeout: timeoutMs, interval: 5 },
    );
    if (dbError !== undefined) {
      throw dbError;
    }
    return observed;
  } catch (err) {
    if (dbError !== undefined) {
      throw dbError;
    }
    if (
      err instanceof Error &&
      (err.message === 'row lock waiter not yet observed' || err.message.startsWith('Timed out'))
    ) {
      return null;
    }
    throw err;
  }
}

describe.skipIf(!HAS_POSTGRES)('M1 Admin Lock Timeout (Postgres e2e)', { timeout: 25_000 }, () => {
  let testApp: TestApp;
  let adminUser: LoggedInTestUser;
  let targetEng: LoggedInTestUser;
  let leadUser: LoggedInTestUser;
  let hnStationId: number;

  beforeAll(async () => {
    testApp = await createTestApp({
      env: {
        ADMIN_LOCK_TIMEOUT_MS: '200',
      },
    });
    const server = testApp.app.getHttpServer();

    const hn = await insertTestStation(testApp.db, { name: 'HN Timeout', type: 'OPT' });
    hnStationId = hn.id;

    adminUser = await createAndLoginUser(testApp.db, server, {
      username: 'locktimeout.admin',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
    targetEng = await createAndLoginUser(testApp.db, server, {
      username: 'locktimeout.target',
      full_name: 'Original Name',
      roleCodes: ['ENG'],
      stationIds: [hnStationId],
    });
    leadUser = await createAndLoginUser(testApp.db, server, {
      username: 'locktimeout.lead',
      roleCodes: ['TEAM_LEAD'],
      stationIds: [hnStationId],
    });
  });

  afterAll(async () => {
    await testApp.close();
  });

  it('returns 429 RATE_LIMITED (LOCK_TIMEOUT) on PUT /users/{id} before blocker releases (3000ms hold, 200ms timeout) and leaves users/audit_log unchanged', async () => {
    const server = testApp.app.getHttpServer();

    const targetEngVersion = await versionOf(testApp.db, 'user', targetEng.id);
    const usersBefore = await testApp.db.select().from(users).orderBy(asc(users.id));
    const auditsBefore = await testApp.db.select().from(auditLog).orderBy(asc(auditLog.id));

    const lockAcquired = Promise.withResolvers<number>();
    let blockerReleasedAt = 0;

    const blockerPromise = testApp.db.transaction(async (tx) => {
      const pidRes = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
      const blockerPid = Number(extractRows<{ pid: number | string }>(pidRes)[0]!.pid);
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(${ADVISORY_LOCKS.RBAC_ADMIN[0]}, ${ADVISORY_LOCKS.RBAC_ADMIN[1]})`,
      );
      lockAcquired.resolve(blockerPid);
      await new Promise<void>((resolve) => setTimeout(resolve, BLOCKER_HOLD_MS));
      blockerReleasedAt = Date.now();
    });

    const blockerPid = await lockAcquired.promise;

    let reqDone = false;
    const waiterPromise = waitForAdvisoryWaiter(
      testApp.db,
      ADVISORY_LOCKS.RBAC_ADMIN,
      blockerPid,
      () => reqDone,
    );
    const reqPromise = request(server)
      .put(`/api/v1/users/${targetEng.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        full_name: 'Should Rollback',
        email: null,
        phone: null,
        locale: 'vi',
        role_codes: ['ENG'],
        station_ids: [hnStationId],
        all_stations: false,
        locked: false,
        base_version: targetEngVersion,
      })
      .then((r) => {
        reqDone = true;
        return { res: r, responseAt: Date.now() };
      });

    const [waiter, { res, responseAt }] = await Promise.all([waiterPromise, reqPromise]);

    await blockerPromise;

    expectSafe(!Object.is(waiter, null), 'waiter must match the expected value (value withheld)');
    expectSafe(
      !Object.is(waiter!.pid, blockerPid),
      'waiter .pid must match the expected value (value withheld)',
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
    expectSafe(
      Object.is(typeof (res.body as { message?: unknown }).message, 'string'),
      'typeof res.body.message must match the expected value (value withheld)',
    );
    expect(responseAt).toBeLessThan(blockerReleasedAt);
    expect(responseAt - waiter!.observedAt).toBeLessThan(MAX_WAIT_TIMEOUT_BUDGET_MS);

    const usersAfter = await testApp.db.select().from(users).orderBy(asc(users.id));
    const auditsAfter = await testApp.db.select().from(auditLog).orderBy(asc(auditLog.id));
    expectSafeEqual(
      usersAfter,
      usersBefore,
      'users table must remain unchanged after lock timeout',
    );
    expectSafeEqual(
      auditsAfter,
      auditsBefore,
      'audit_log table must remain unchanged after lock timeout',
    );
  });

  it('returns 429 RATE_LIMITED (LOCK_TIMEOUT) when FOR UPDATE on target user times out after RBAC_ADMIN is acquired', async () => {
    const server = testApp.app.getHttpServer();

    const targetEngVersion = await versionOf(testApp.db, 'user', targetEng.id);
    const usersBefore = await testApp.db.select().from(users).orderBy(asc(users.id));
    const auditsBefore = await testApp.db.select().from(auditLog).orderBy(asc(auditLog.id));

    const rowLocked = Promise.withResolvers<number>();
    let blockerReleasedAt = 0;

    // Simulate a Task 2 transaction holding FOR UPDATE on target user row without RBAC_ADMIN.
    const blockerPromise = testApp.db.transaction(async (tx) => {
      const pidRes = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
      const blockerPid = Number(extractRows<{ pid: number | string }>(pidRes)[0]!.pid);
      await tx.select().from(users).where(eq(users.id, targetEng.id)).for('update');
      rowLocked.resolve(blockerPid);
      await new Promise<void>((resolve) => setTimeout(resolve, BLOCKER_HOLD_MS));
      blockerReleasedAt = Date.now();
    });

    const blockerPid = await rowLocked.promise;

    let reqDone = false;
    const waiterPromise = waitForRowLockWaiterHoldingAdvisory(
      testApp.db,
      ADVISORY_LOCKS.RBAC_ADMIN,
      blockerPid,
      () => reqDone,
    );
    const reqPromise = request(server)
      .put(`/api/v1/users/${targetEng.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        full_name: 'Should Also Rollback',
        email: null,
        phone: null,
        locale: 'vi',
        role_codes: ['ENG'],
        station_ids: [hnStationId],
        all_stations: false,
        locked: false,
        base_version: targetEngVersion,
      })
      .then((r) => {
        reqDone = true;
        return { res: r, responseAt: Date.now() };
      });

    const [waiter, { res, responseAt }] = await Promise.all([waiterPromise, reqPromise]);

    await blockerPromise;

    expectSafe(!Object.is(waiter, null), 'waiter must match the expected value (value withheld)');
    expectSafe(
      !Object.is(waiter!.pid, blockerPid),
      'waiter .pid must match the expected value (value withheld)',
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
    expect(responseAt).toBeLessThan(blockerReleasedAt);
    expect(responseAt - waiter!.observedAt).toBeLessThan(MAX_WAIT_TIMEOUT_BUDGET_MS);

    const usersAfter = await testApp.db.select().from(users).orderBy(asc(users.id));
    const auditsAfter = await testApp.db.select().from(auditLog).orderBy(asc(auditLog.id));
    expectSafeEqual(
      usersAfter,
      usersBefore,
      'users table must remain unchanged after lock timeout',
    );
    expectSafeEqual(
      auditsAfter,
      auditsBefore,
      'audit_log table must remain unchanged after lock timeout',
    );
  });

  it('returns 429 RATE_LIMITED (LOCK_TIMEOUT) on POST /teams before blocker releases and leaves teams/audit_log unchanged', async () => {
    const server = testApp.app.getHttpServer();

    const teamsBefore = await testApp.db.select().from(teams).orderBy(asc(teams.id));
    const auditsBefore = await testApp.db.select().from(auditLog).orderBy(asc(auditLog.id));

    const lockAcquired = Promise.withResolvers<number>();
    let blockerReleasedAt = 0;

    const blockerPromise = testApp.db.transaction(async (tx) => {
      const pidRes = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
      const blockerPid = Number(extractRows<{ pid: number | string }>(pidRes)[0]!.pid);
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(${ADVISORY_LOCKS.RBAC_ADMIN[0]}, ${ADVISORY_LOCKS.RBAC_ADMIN[1]})`,
      );
      lockAcquired.resolve(blockerPid);
      await new Promise<void>((resolve) => setTimeout(resolve, BLOCKER_HOLD_MS));
      blockerReleasedAt = Date.now();
    });

    const blockerPid = await lockAcquired.promise;

    let reqDone = false;
    const waiterPromise = waitForAdvisoryWaiter(
      testApp.db,
      ADVISORY_LOCKS.RBAC_ADMIN,
      blockerPid,
      () => reqDone,
    );
    const reqPromise = request(server)
      .post('/api/v1/teams')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        station_id: hnStationId,
        name: 'Team Timeout Test',
        lead_user_id: leadUser.id,
        active: true,
      })
      .then((r) => {
        reqDone = true;
        return { res: r, responseAt: Date.now() };
      });

    const [waiter, { res, responseAt }] = await Promise.all([waiterPromise, reqPromise]);

    await blockerPromise;

    expectSafe(!Object.is(waiter, null), 'waiter must match the expected value (value withheld)');
    expectSafe(
      !Object.is(waiter!.pid, blockerPid),
      'waiter .pid must match the expected value (value withheld)',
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
    expect(responseAt).toBeLessThan(blockerReleasedAt);
    expect(responseAt - waiter!.observedAt).toBeLessThan(MAX_WAIT_TIMEOUT_BUDGET_MS);

    const teamsAfter = await testApp.db.select().from(teams).orderBy(asc(teams.id));
    const auditsAfter = await testApp.db.select().from(auditLog).orderBy(asc(auditLog.id));
    expectSafeEqual(
      teamsAfter,
      teamsBefore,
      'teams table must remain unchanged after team lock timeout',
    );
    expectSafeEqual(
      auditsAfter,
      auditsBefore,
      'audit_log table must remain unchanged after team lock timeout',
    );
  });
});
