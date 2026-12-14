import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADVISORY_LOCKS, extractRows } from '../../src/db/pg-utils.js';
import { auditLog, teams, users } from '../../src/modules/m1-platform/schema.js';
import { createAndLoginUser, insertTestStation, type LoggedInTestUser } from '../helpers/rbac.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';

const HAS_POSTGRES = Boolean(process.env['TEST_DATABASE_URL']);

async function waitForAdvisoryWaiter(
  db: TestApp['db'],
  lockKey: readonly [number, number],
  timeoutMs = 3000,
): Promise<boolean> {
  const [classId, objId] = lockKey;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await db.execute<{ waiting: number }>(sql`
      SELECT COUNT(*)::int AS waiting
      FROM pg_locks
      WHERE locktype = 'advisory'
        AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
        AND classid = ${classId}
        AND objid = ${objId}
        AND objsubid = 2
        AND granted = false
    `);
    const waiting = Number(extractRows<{ waiting: number | string }>(res)[0]?.waiting ?? 0);
    if (waiting > 0) {
      return true;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 15));
  }
  return false;
}

describe.skipIf(!HAS_POSTGRES)('M1 Admin Lock Timeout (Postgres e2e)', { timeout: 20_000 }, () => {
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

  it('returns 429 RATE_LIMITED (LOCK_TIMEOUT) on PUT /users/{id} when RBAC_ADMIN is held > 200ms and rolls back cleanly', async () => {
    const server = testApp.app.getHttpServer();

    const auditsBefore = await testApp.db.select().from(auditLog);
    const lockAcquired = Promise.withResolvers<void>();
    const releaseBlocker = Promise.withResolvers<void>();

    const blockerPromise = testApp.db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(${ADVISORY_LOCKS.RBAC_ADMIN[0]}, ${ADVISORY_LOCKS.RBAC_ADMIN[1]})`,
      );
      lockAcquired.resolve();
      await releaseBlocker.promise;
    });

    await lockAcquired.promise;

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
      });

    // Confirm the request actually queued on RBAC_ADMIN, then hold until it times out.
    await waitForAdvisoryWaiter(testApp.db, ADVISORY_LOCKS.RBAC_ADMIN, 1000);
    const res = await reqPromise;

    releaseBlocker.resolve();
    await blockerPromise;

    expect(res.status).toBe(429);
    expect(res.body).toMatchObject({
      code: 'RATE_LIMITED',
      details: { reason: 'LOCK_TIMEOUT' },
    });
    expect(typeof (res.body as { message?: unknown }).message).toBe('string');

    const [targetRow] = await testApp.db
      .select()
      .from(users)
      .where(eq(users.id, targetEng.id))
      .limit(1);
    expect(targetRow?.full_name).toBe('Original Name');

    const auditsAfter = await testApp.db.select().from(auditLog);
    expect(auditsAfter).toHaveLength(auditsBefore.length);
  });

  it('returns 429 RATE_LIMITED (LOCK_TIMEOUT) when FOR UPDATE on target user times out after RBAC_ADMIN is acquired', async () => {
    const server = testApp.app.getHttpServer();

    const auditsBefore = await testApp.db.select().from(auditLog);
    const rowLocked = Promise.withResolvers<void>();
    const releaseRowLock = Promise.withResolvers<void>();

    // Simulate a Task 2 transaction holding FOR UPDATE on target user row without RBAC_ADMIN.
    const blockerPromise = testApp.db.transaction(async (tx) => {
      await tx.select().from(users).where(eq(users.id, targetEng.id)).for('update');
      rowLocked.resolve();
      await releaseRowLock.promise;
    });

    await rowLocked.promise;

    const res = await request(server)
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
      });

    releaseRowLock.resolve();
    await blockerPromise;

    expect(res.status).toBe(429);
    expect(res.body).toMatchObject({
      code: 'RATE_LIMITED',
      details: { reason: 'LOCK_TIMEOUT' },
    });

    const [targetRow] = await testApp.db
      .select()
      .from(users)
      .where(eq(users.id, targetEng.id))
      .limit(1);
    expect(targetRow?.full_name).toBe('Original Name');

    const auditsAfter = await testApp.db.select().from(auditLog);
    expect(auditsAfter).toHaveLength(auditsBefore.length);
  });

  it('returns 429 RATE_LIMITED (LOCK_TIMEOUT) on POST /teams when RBAC_ADMIN is held > 200ms', async () => {
    const server = testApp.app.getHttpServer();

    const auditsBefore = await testApp.db.select().from(auditLog);
    const teamsBefore = await testApp.db.select().from(teams);
    const lockAcquired = Promise.withResolvers<void>();
    const releaseBlocker = Promise.withResolvers<void>();

    const blockerPromise = testApp.db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(${ADVISORY_LOCKS.RBAC_ADMIN[0]}, ${ADVISORY_LOCKS.RBAC_ADMIN[1]})`,
      );
      lockAcquired.resolve();
      await releaseBlocker.promise;
    });

    await lockAcquired.promise;

    const res = await request(server)
      .post('/api/v1/teams')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        station_id: hnStationId,
        name: 'Team Timeout Test',
        lead_user_id: leadUser.id,
        active: true,
      });

    releaseBlocker.resolve();
    await blockerPromise;

    expect(res.status).toBe(429);
    expect(res.body).toMatchObject({
      code: 'RATE_LIMITED',
      details: { reason: 'LOCK_TIMEOUT' },
    });

    const teamsAfter = await testApp.db.select().from(teams);
    expect(teamsAfter).toHaveLength(teamsBefore.length);

    const auditsAfter = await testApp.db.select().from(auditLog);
    expect(auditsAfter).toHaveLength(auditsBefore.length);
  });
});
