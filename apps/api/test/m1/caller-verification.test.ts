import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiError } from '../../src/common/errors.js';
import type { WriteCaller } from '../../src/common/request-context.js';
import type { Env } from '../../src/config/env.js';
import type { Db } from '../../src/db/client.js';
import { ADVISORY_LOCKS } from '../../src/db/pg-utils.js';
import { AuditService } from '../../src/modules/m1-platform/core/audit.service.js';
import { CallerVerificationService } from '../../src/modules/m1-platform/core/caller-verification.service.js';
import { PermissionService } from '../../src/modules/m1-platform/core/permission.service.js';
import { ScopeService } from '../../src/modules/m1-platform/core/scope.service.js';
import { SessionService } from '../../src/modules/m1-platform/core/session.service.js';
import { SettingsService } from '../../src/modules/m1-platform/core/settings.service.js';
import {
  rolePermissions,
  roles,
  userRoles,
  userSessions,
  users,
} from '../../src/modules/m1-platform/schema.js';
import { assignRolesToUser, assignStationsToUser, insertTestStation } from '../helpers/rbac.js';
import { createTestDb, type TestDb } from '../helpers/test-db.js';
import { insertTestUser } from '../helpers/test-user.js';
import {
  capturePerTxSql,
  captureTxSql,
  expectWriterVerificationSql,
} from '../helpers/writer-verification.js';

function captureSessionSql(tx: Db): string[] {
  const captured: string[] = [];
  const session = (
    tx as unknown as {
      _: {
        session: { prepareQuery: (query: { sql: string }, ...rest: unknown[]) => unknown };
      };
    }
  )._.session;
  const origPrepare = session.prepareQuery.bind(session);
  session.prepareQuery = (query: { sql: string }, ...rest: unknown[]) => {
    captured.push(query.sql);
    return origPrepare(query, ...rest);
  };
  return captured;
}

function makeCaller(userId: number, sessionId: string): WriteCaller {
  return {
    userId,
    sessionId,
    actor: { userId, source: 'WEB' },
  };
}

describe('CallerVerificationService.verifyWriterInTx', () => {
  let testDb: TestDb;
  let sessionService: SessionService;
  let verifier: CallerVerificationService;
  let stationId: number;
  let customRoleId: number;

  beforeAll(async () => {
    testDb = await createTestDb();
    const auditService = new AuditService();
    const settingsService = new SettingsService(testDb.db, auditService);
    sessionService = new SessionService(testDb.db, settingsService);
    const permissionService = new PermissionService(testDb.db);
    const scopeService = new ScopeService(testDb.db);
    const fakeEnv = { adminLockTimeoutMs: 5000 } as Env;

    verifier = new CallerVerificationService(
      fakeEnv,
      sessionService,
      permissionService,
      scopeService,
    );

    const st = await insertTestStation(testDb.db, { name: 'HN Verifier', type: 'OPT' });
    stationId = st.id;

    const now = new Date();
    const [customRole] = await testDb.db
      .insert(roles)
      .values({
        code: 'WRITER_VERIFY_CUSTOM',
        name_vi: 'Vai trò kiểm người gọi',
        name_en: 'Writer Verify Custom',
        created_at: now,
        updated_at: now,
      })
      .returning();
    customRoleId = customRole!.id;

    await testDb.db.insert(rolePermissions).values([
      {
        role_id: customRoleId,
        permission: 'customer.manage',
        created_at: now,
        updated_at: now,
      },
      {
        role_id: customRoleId,
        permission: 'equipment.manage',
        created_at: now,
        updated_at: now,
      },
    ]);
  });

  afterAll(async () => {
    await testDb.close();
  });

  it('verifies caller without RBAC_ADMIN in strict lock order: lock_timeout -> user FOR SHARE -> session FOR UPDATE -> role ORDER BY id ASC FOR SHARE OF role -> accessSummary -> station tree shared -> scope', async () => {
    const user = await insertTestUser(testDb.db, { username: 'vw.custom.ok' });
    await assignRolesToUser(testDb.db, user.id, ['WRITER_VERIFY_CUSTOM']);
    await assignStationsToUser(testDb.db, user.id, [stationId]);
    const session = await sessionService.create(user.id, '127.0.0.1', 'vitest', 'WEB');

    let capturedSql: string[] = [];
    const verify = (tx: Db) =>
      verifier.verifyWriterInTx(tx, makeCaller(user.id, session.sessionId), 'customer.manage');
    const result = await verifier.runAdminTx(testDb.db, async (tx) => {
      capturedSql = captureSessionSql(tx);
      return verify(tx);
    });
    const [trace] = await capturePerTxSql(testDb.db, async () => {
      await verifier.runAdminTx(testDb.db, verify);
    });

    expect(result.callerRoles).toEqual(['WRITER_VERIFY_CUSTOM']);
    expect(result.callerPermissions).toEqual(['customer.manage', 'equipment.manage']);
    expect(result.callerIsAdmin).toBe(false);
    expect(result.callerScope).toEqual({
      allStations: false,
      stationIds: [stationId],
      ledTeamIds: [],
    });

    // Only the tree, and not exclusively. RBAC_ADMIN must not be taken in any mode.
    expect(trace?.advisoryKeys).toEqual([ADVISORY_LOCKS.M1_STATION_TREE]);
    expect(capturedSql.some((q) => /pg_(?:try_)?advisory_xact_lock\s*\(/i.test(q))).toBe(false);

    const lockTimeoutIdx = capturedSql.findIndex((q) => /set_config\('lock_timeout'/i.test(q));
    const userShareIdx = capturedSql.findIndex(
      (q) => /from\s+"user"(?:\s|$)/i.test(q) && /for\s+share\b/i.test(q),
    );
    const sessionUpdateIdx = capturedSql.findIndex(
      (q) => /from\s+"user_session"(?:\s|$)/i.test(q) && /for\s+update\b/i.test(q),
    );
    const roleShareIdx = capturedSql.findIndex(
      (q) =>
        /from\s+"role"(?:\s|$)/i.test(q) &&
        /order\s+by\s+"role"\."id"\s+asc/i.test(q) &&
        /for\s+share\s+of\s+"role"/i.test(q),
    );
    const permReadIdx = capturedSql.findIndex((q) => /from\s+"role_permission"(?:\s|$)/i.test(q));
    const treeLockIdx = capturedSql.findIndex((q) => /pg_advisory_xact_lock_shared\(/i.test(q));
    const scopeReadIdx = capturedSql.findIndex((q) => /from\s+"user_station"/i.test(q));

    expect(lockTimeoutIdx).toBeGreaterThanOrEqual(0);
    expect(userShareIdx).toBeGreaterThan(lockTimeoutIdx);
    expect(sessionUpdateIdx).toBeGreaterThan(userShareIdx);
    expect(roleShareIdx).toBeGreaterThan(sessionUpdateIdx);
    expect(permReadIdx).toBeGreaterThan(roleShareIdx);
    expect(treeLockIdx).toBeGreaterThan(permReadIdx);
    expect(scopeReadIdx).toBeGreaterThan(treeLockIdx);
  });

  it('returns callerIsAdmin=true and allStations=true for ADMIN caller', async () => {
    const admin = await insertTestUser(testDb.db, {
      username: 'vw.admin.ok',
      all_stations: true,
    });
    await assignRolesToUser(testDb.db, admin.id, ['ADMIN']);
    const session = await sessionService.create(admin.id, '127.0.0.1', 'vitest', 'WEB');

    const result = await verifier.runAdminTx(testDb.db, (tx) =>
      verifier.verifyWriterInTx(tx, makeCaller(admin.id, session.sessionId), 'settings.manage'),
    );

    expect(result.callerIsAdmin).toBe(true);
    expect(result.callerRoles).toContain('ADMIN');
    expect(result.callerPermissions).toContain('settings.manage');
    expect(result.callerScope.allStations).toBe(true);
  });

  it('rejects locked=true user with 401 UNAUTHENTICATED, but allows future locked_until when locked=false', async () => {
    const lockedUser = await insertTestUser(testDb.db, {
      username: 'vw.locked',
      locked: true,
    });
    await assignRolesToUser(testDb.db, lockedUser.id, ['WRITER_VERIFY_CUSTOM']);
    const lockedSess = await sessionService.create(lockedUser.id, '127.0.0.1', 'vitest', 'WEB');

    await expect(
      verifier.runAdminTx(testDb.db, (tx) =>
        verifier.verifyWriterInTx(
          tx,
          makeCaller(lockedUser.id, lockedSess.sessionId),
          'customer.manage',
        ),
      ),
    ).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHENTICATED',
    });

    // Future locked_until (login brute-force lockout) with locked=false must NOT fail verifyWriterInTx.
    const throttleUser = await insertTestUser(testDb.db, { username: 'vw.locked.until' });
    await assignRolesToUser(testDb.db, throttleUser.id, ['WRITER_VERIFY_CUSTOM']);
    await testDb.db
      .update(users)
      .set({ locked_until: new Date(Date.now() + 15 * 60 * 1000) })
      .where(eq(users.id, throttleUser.id));
    const throttleSess = await sessionService.create(throttleUser.id, '127.0.0.1', 'vitest', 'WEB');

    const ok = await verifier.runAdminTx(testDb.db, (tx) =>
      verifier.verifyWriterInTx(
        tx,
        makeCaller(throttleUser.id, throttleSess.sessionId),
        'customer.manage',
      ),
    );
    expect(ok.callerPermissions).toContain('customer.manage');
  });

  it('rejects missing user and revoked session with 401 UNAUTHENTICATED', async () => {
    const ghostCaller = makeCaller(999_999, '00000000-0000-4000-8000-000000000001');
    await expect(
      verifier.runAdminTx(testDb.db, (tx) =>
        verifier.verifyWriterInTx(tx, ghostCaller, 'customer.manage'),
      ),
    ).rejects.toMatchObject({ status: 401, code: 'UNAUTHENTICATED' });

    const user = await insertTestUser(testDb.db, { username: 'vw.revoked.sess' });
    await assignRolesToUser(testDb.db, user.id, ['WRITER_VERIFY_CUSTOM']);
    const sess = await sessionService.create(user.id, '127.0.0.1', 'vitest', 'WEB');
    await testDb.db
      .update(userSessions)
      .set({ revoked_at: new Date() })
      .where(eq(userSessions.id, sess.sessionId));

    await expect(
      verifier.runAdminTx(testDb.db, (tx) =>
        verifier.verifyWriterInTx(tx, makeCaller(user.id, sess.sessionId), 'customer.manage'),
      ),
    ).rejects.toMatchObject({ status: 401, code: 'UNAUTHENTICATED' });
  });

  it('rejects missing required permission and user with no roles with 403 FORBIDDEN', async () => {
    const user = await insertTestUser(testDb.db, { username: 'vw.missing.perm' });
    await assignRolesToUser(testDb.db, user.id, ['WRITER_VERIFY_CUSTOM']);
    const sess = await sessionService.create(user.id, '127.0.0.1', 'vitest', 'WEB');

    await expect(
      verifier.runAdminTx(testDb.db, (tx) =>
        verifier.verifyWriterInTx(tx, makeCaller(user.id, sess.sessionId), 'sla.manage'),
      ),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    // Remove all roles from user -> 0 rows from role FOR SHARE OF role -> 403 cleanly.
    await testDb.db.delete(userRoles).where(eq(userRoles.user_id, user.id));
    await expect(
      verifier.runAdminTx(testDb.db, (tx) =>
        verifier.verifyWriterInTx(tx, makeCaller(user.id, sess.sessionId), 'customer.manage'),
      ),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
  });

  it('maps SQLSTATE 55P03 to 429 RATE_LIMITED (LOCK_TIMEOUT) via runAdminTx without swallowing other PG errors', async () => {
    await expect(
      verifier.runAdminTx(testDb.db, () => {
        const pgErr = Object.assign(new Error('canceling statement due to lock timeout'), {
          code: '55P03',
        });
        return Promise.reject(pgErr);
      }),
    ).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof ApiError &&
        err.status === 429 &&
        err.code === 'RATE_LIMITED' &&
        (err.details as { reason?: string } | undefined)?.reason === 'LOCK_TIMEOUT'
      );
    });

    const otherErr = Object.assign(new Error('unique_violation'), { code: '23505' });
    await expect(verifier.runAdminTx(testDb.db, () => Promise.reject(otherErr))).rejects.toBe(
      otherErr,
    );
  });

  it('keeps existing verifyInTx acquiring RBAC_ADMIN advisory lock unchanged (and captureTxSql detects parameterized RBAC_ADMIN)', async () => {
    const admin = await insertTestUser(testDb.db, {
      username: 'vw.legacy.admin',
      all_stations: true,
    });
    await assignRolesToUser(testDb.db, admin.id, ['ADMIN']);
    const sess = await sessionService.create(admin.id, '127.0.0.1', 'vitest', 'WEB');

    const legacyTrace = await captureTxSql(testDb.db, async () => {
      await verifier.runAdminTx(testDb.db, async (tx) => {
        await verifier.verifyInTx(tx, makeCaller(admin.id, sess.sessionId), ['user.manage']);
      });
    });
    expect(legacyTrace.acquiredRbacAdmin).toBe(true);

    const writerTrace = await captureTxSql(testDb.db, async () => {
      await verifier.runAdminTx(testDb.db, async (tx) => {
        await verifier.verifyWriterInTx(
          tx,
          makeCaller(admin.id, sess.sessionId),
          'customer.manage',
        );
      });
    });
    expectWriterVerificationSql(writerTrace);
  });
});
