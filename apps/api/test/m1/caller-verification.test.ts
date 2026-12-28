import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../src/common/errors.js';
import type { WriteCaller } from '../../src/common/request-context.js';
import type { Env } from '../../src/config/env.js';
import type { Db } from '../../src/db/client.js';
import { ADVISORY_LOCKS } from '../../src/db/pg-utils.js';
import { AuditService } from '../../src/modules/m1-platform/core/audit.service.js';
import {
  CallerVerificationService,
  type VerifyCallerOptions,
} from '../../src/modules/m1-platform/core/caller-verification.service.js';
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
  rowLocksOf,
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

describe('CallerVerificationService.verifyWriterInTx and verifyInTx', () => {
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

  describe('verifyInTx with isTargetVisible (#160)', () => {
    let caller: WriteCaller;
    let callerId: number;
    let targetId: number;

    beforeAll(async () => {
      // The target gets the lower id: ascending order must put it before the caller.
      const target = await insertTestUser(testDb.db, { username: 'vw.visible.target' });
      targetId = target.id;
      await sessionService.create(target.id, '127.0.0.1', 'vitest', 'WEB');
      const admin = await insertTestUser(testDb.db, {
        username: 'vw.visible.caller',
        all_stations: true,
      });
      await assignRolesToUser(testDb.db, admin.id, ['ADMIN']);
      const session = await sessionService.create(admin.id, '127.0.0.1', 'vitest', 'WEB');
      callerId = admin.id;
      caller = makeCaller(admin.id, session.sessionId);
    });

    async function traceVerify(opts?: VerifyCallerOptions) {
      let lockedIds: number[] = [];
      const [trace] = await capturePerTxSql(testDb.db, () =>
        verifier.runAdminTx(testDb.db, async (tx) => {
          const { lockedUsers } = await verifier.verifyInTx(tx, caller, ['user.manage'], opts);
          lockedIds = [...lockedUsers.keys()];
        }),
      );
      return { ...trace!, lockedIds };
    }

    function visibilityProbe(visible: boolean) {
      return vi.fn(async (tx: Db) => {
        await tx.execute(sql`SELECT 160 AS visibility_probe`);
        return visible;
      });
    }

    it.each([true, false])(
      'T160-05: asks isTargetVisible once, after RBAC_ADMIN and before any row lock (visible=%s)',
      async (visible) => {
        const isTargetVisible = visibilityProbe(visible);
        const { queries, advisoryKeys } = await traceVerify({
          targetUserId: targetId,
          revokeTargetSessions: true,
          isTargetVisible,
        });

        expect(isTargetVisible.mock.calls.length).toBe(1);
        expect(advisoryKeys).toEqual([ADVISORY_LOCKS.RBAC_ADMIN]);
        const advisoryIdx = queries.findIndex((q) => /pg_advisory_xact_lock\(/i.test(q));
        const probeIdx = queries.findIndex((q) => q.includes('visibility_probe'));
        const firstRowLockIdx = queries.findIndex((q) => rowLocksOf(q).length > 0);
        expect(advisoryIdx).toBeGreaterThanOrEqual(0);
        expect(probeIdx).toBeGreaterThan(advisoryIdx);
        expect(firstRowLockIdx).toBeGreaterThan(probeIdx);
      },
    );

    it('T160-05: an invisible target takes the same locks as no target at all', async () => {
      const invisible = await traceVerify({
        targetUserId: targetId,
        revokeTargetSessions: true,
        isTargetVisible: visibilityProbe(false),
      });
      const withoutTarget = await traceVerify();

      expect(invisible.rowLocks).toEqual([
        { table: 'user', strength: 'share', ids: [callerId] },
        { table: 'user_session', strength: 'update', ids: [callerId] },
      ]);
      expect(invisible.rowLocks).toEqual(withoutTarget.rowLocks);
      expect(invisible.lockedIds).toEqual([callerId]);
    });

    it('[Hồi quy] a visible target, or one without isTargetVisible, is locked with its sessions', async () => {
      const target = { targetUserId: targetId, revokeTargetSessions: true };
      const visible = await traceVerify({ ...target, isTargetVisible: visibilityProbe(true) });
      const unchecked = await traceVerify(target);

      expect(visible.rowLocks).toEqual([
        { table: 'user', strength: 'update', ids: [targetId, callerId] },
        { table: 'user_session', strength: 'update', ids: [callerId, targetId] },
      ]);
      expect(unchecked.rowLocks).toEqual(visible.rowLocks);
      expect(visible.lockedIds).toEqual([targetId, callerId]);
    });

    it.each([
      ['FOR UPDATE', 'update'],
      ['FOR NO KEY UPDATE', 'no key update'],
      ['FOR SHARE', 'share'],
      ['FOR KEY SHARE', 'key share'],
    ])('T160-05: the lock set shows a target session locked %s', async (clause, strength) => {
      const run = (table: string) =>
        traceVerify({
          targetUserId: targetId,
          isTargetVisible: async (tx) => {
            await tx.execute(
              sql`SELECT id FROM ${sql.raw(table)} WHERE user_id = ${targetId} ${sql.raw(clause)}`,
            );
            return false;
          },
        });

      const targetLock = { table: 'user_session', strength, ids: [targetId] };
      expect((await run('user_session')).rowLocks[0]).toEqual(targetLock);
      expect((await run('"user_session"')).rowLocks[0]).toEqual(targetLock);
    });
  });
});

describe('rowLocksOf', () => {
  it.each([
    ['a plain read', 'select "id" from "user" where "id" = $1', []],
    ['an unquoted table', 'SELECT id FROM user_session WHERE user_id = $1 FOR UPDATE', ['update']],
    ['a schema', 'select 1 from "public"."user_session" for no key update', ['no key update']],
    [
      'words inside a string',
      "select 'x for share' from user_session for key share",
      ['key share'],
    ],
    ['no WHERE, SKIP LOCKED', 'select 1 from only user_session s for share skip locked', ['share']],
    [
      'an alias in OF',
      'select 1 from "user" u join user_session s on true for share of s',
      ['share'],
    ],
    ['a subquery', 'with x as (select 1 from user_session for share) select 1 from x', ['share']],
  ])('reads %s', (_name, query, strengths) => {
    expect(rowLocksOf(query, [7])).toEqual(
      strengths.map((strength) => ({ table: 'user_session', strength, ids: [7] })),
    );
  });

  it('names every table of a join without OF, but not those of a subquery', () => {
    const query =
      'select 1 from "user" inner join "team" on (true) where "user"."id" in (select user_id from user_role) for update';
    expect(rowLocksOf(query).map((lock) => lock.table)).toEqual(['user', 'team']);
  });

  it('keeps integer parameters only', () => {
    const params = [3, '4', 5.5, Number.NaN, 2 ** 60, null, true, 6];
    expect(rowLocksOf('select 1 from "user" for update', params)[0]?.ids).toEqual([3, 6]);
  });

  it.each([
    'select 1 for update',
    'select 1 from (select marker_160 from "user") x for update',
    'select 1 from "user" for update of marker_160',
  ])('throws a fixed message for a lock on an unknown table: %#', (query) => {
    let message = '';
    try {
      rowLocksOf(query, ['marker_160']);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toBe('A query locks rows of a table that rowLocksOf does not recognise');
  });
});
