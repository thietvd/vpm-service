import { isDeepStrictEqual } from 'node:util';
import { asc, eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import type { Db } from '../../src/db/client.js';
import { ADVISORY_LOCKS, acquireAdvisoryXactLock } from '../../src/db/pg-utils.js';
import { CallerVerificationService } from '../../src/modules/m1-platform/core/caller-verification.service.js';
import {
  auditLog,
  userRoles,
  users,
  userSessions,
  userStations,
} from '../../src/modules/m1-platform/schema.js';
import { createAndLoginUser, insertTestStation, type LoggedInTestUser } from '../helpers/rbac.js';
import { versionOf } from '../helpers/record-version.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import {
  awaitSensitiveRequest,
  capturePerTxSql,
  createCustomRole,
  getBackendPid,
  HAS_POSTGRES,
  runLockTimeoutRace,
  waitForBlockedByPid,
  type CapturedTxTrace,
} from '../helpers/writer-verification.js';

/** Long enough for the T160-03 race to commit while the request waits for RBAC_ADMIN. */
const LOCK_TIMEOUT_MS = 1000;
const HOLD_AFTER_WAITER_MS = 3000;
const MISSING_USER_ID = 999_999;
const USER_NOT_FOUND = { code: 'NOT_FOUND', message: 'User not found' };

type Action = 'update' | 'reset';

/** A user manager of one station must not learn from a lock that a user outside of it exists (#160). */
describe('M1 row locks on a target user outside the station scope', { timeout: 25_000 }, () => {
  let testApp: TestApp;
  let ownStationId: number;
  let otherStationId: number;
  let manager: LoggedInTestUser;
  let outsider: LoggedInTestUser;
  let colleague: LoggedInTestUser;

  const createManager = (username: string) =>
    createAndLoginUser(testApp.db, testApp.app.getHttpServer(), {
      username,
      roleCodes: ['T160_MANAGER'],
      stationIds: [ownStationId],
    });

  const createEngineer = (username: string, stationId: number) =>
    createAndLoginUser(testApp.db, testApp.app.getHttpServer(), {
      username,
      roleCodes: ['ENG'],
      stationIds: [stationId],
    });

  beforeAll(async () => {
    testApp = await createTestApp({ env: { ADMIN_LOCK_TIMEOUT_MS: String(LOCK_TIMEOUT_MS) } });
    ownStationId = (await insertTestStation(testApp.db, { name: 'T160 own' })).id;
    otherStationId = (await insertTestStation(testApp.db, { name: 'T160 other' })).id;
    await createCustomRole(testApp.db, { code: 'T160_MANAGER', permissions: ['user.manage'] });
    manager = await createManager('t160.manager');
    outsider = await createEngineer('t160.outsider', otherStationId);
    colleague = await createEngineer('t160.colleague', ownStationId);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await testApp.close();
  });

  async function send(
    action: Action,
    caller: LoggedInTestUser,
    targetId: number,
    opts: { locked?: boolean; baseVersion?: number } = {},
  ): Promise<{ status: number; body: unknown }> {
    const server = testApp.app.getHttpServer();
    const url = `/api/v1/users/${targetId}`;
    const req =
      action === 'update'
        ? request(server).put(url)
        : request(server).post(`${url}/reset-password`);
    req.set('Cookie', caller.cookie).set('X-CSRF-Token', caller.csrfToken);
    const res = await awaitSensitiveRequest(
      `${action} a user`,
      action === 'reset'
        ? req
        : req.send({
            full_name: 'T160 Must Not Be Saved',
            email: null,
            phone: null,
            locale: 'vi',
            role_codes: ['ENG'],
            station_ids: [ownStationId],
            all_stations: false,
            locked: opts.locked ?? false,
            base_version: opts.baseVersion ?? 1,
          }),
    );
    return { status: res.status, body: res.body as unknown };
  }

  /** The one transaction under RBAC_ADMIN, with the response of the request that opened it. */
  async function traceWrite(
    sendWrite: () => Promise<{ status: number; body: unknown }>,
  ): Promise<{ status: number; body: unknown; trace: CapturedTxTrace }> {
    let res: { status: number; body: unknown } | undefined;
    const traces = await capturePerTxSql(testApp.db, async () => {
      res = await sendWrite();
    });
    const adminTraces = traces.filter((trace) => trace.acquiredRbacAdmin);
    expect(adminTraces.length).toBe(1);
    return { ...res!, trace: adminTraces[0]! };
  }

  /** Commits `change` after the guards and the pre-check, right before the write transaction. */
  function beforeWriteTx(change: () => Promise<void>): void {
    const verifier = testApp.app.get(CallerVerificationService);
    const runAdminTx = verifier.runAdminTx.bind(verifier);
    vi.spyOn(verifier, 'runAdminTx').mockImplementationOnce(async (db, fn) => {
      await change();
      return runAdminTx(db, fn);
    });
  }

  async function moveToStation(db: Db, userId: number, stationId: number): Promise<void> {
    await db
      .update(userStations)
      .set({ station_id: stationId })
      .where(eq(userStations.user_id, userId));
  }

  async function readState(targetId: number) {
    return {
      users: await testApp.db.select().from(users).orderBy(asc(users.id)),
      audit: await testApp.db.select().from(auditLog).orderBy(asc(auditLog.id)),
      sessions: await testApp.db
        .select({ id: userSessions.id, revoked: userSessions.revoked_at })
        .from(userSessions)
        .where(eq(userSessions.user_id, targetId))
        .orderBy(asc(userSessions.id)),
    };
  }

  async function expectUnchanged(
    before: Awaited<ReturnType<typeof readState>>,
    targetId: number,
  ): Promise<void> {
    const after = await readState(targetId);
    expectSafe(isDeepStrictEqual(after.users, before.users), 'no user may change');
    expectSafe(isDeepStrictEqual(after.audit, before.audit), 'nothing may be audited');
    expectSafe(
      isDeepStrictEqual(after.sessions, before.sessions),
      'the sessions of the target must stay',
    );
  }

  const callerLocksOnly = (callerId: number) => [
    { table: 'user', strength: 'share', ids: [callerId] },
    { table: 'user_session', strength: 'update', ids: [callerId] },
  ];

  it.each([false, true])(
    'T160-01, T160-02: PUT /users/:id runs the same SQL for a user outside the scope and a missing id (locked=%s)',
    async (locked) => {
      const before = await readState(outsider.id);
      const outside = await traceWrite(() => send('update', manager, outsider.id, { locked }));
      const missing = await traceWrite(() => send('update', manager, MISSING_USER_ID, { locked }));

      expect([outside.status, missing.status]).toEqual([404, 404]);
      expect(outside.body).toEqual(USER_NOT_FOUND);
      expect(missing.body).toEqual(USER_NOT_FOUND);
      expect(outside.trace.rowLocks).toEqual(callerLocksOnly(manager.id));
      expect(missing.trace.rowLocks).toEqual(callerLocksOnly(manager.id));
      expect(outside.trace.queries).toEqual(missing.trace.queries);
      await expectUnchanged(before, outsider.id);
    },
  );

  it('T160-03: reset-password locks nothing of a target that left the scope after the pre-check', async () => {
    const target = await createEngineer('t160.leaves', ownStationId);
    const before = await readState(target.id);
    beforeWriteTx(() => moveToStation(testApp.db, target.id, otherStationId));

    const { status, body, trace } = await traceWrite(() => send('reset', manager, target.id));

    expect(status).toBe(404);
    expect(body).toEqual(USER_NOT_FOUND);
    expect(trace.rowLocks).toEqual(callerLocksOnly(manager.id));
    await expectUnchanged(before, target.id);
  });

  describe.each<Action>(['update', 'reset'])('T160-06: %s', (action) => {
    it.each([
      {
        name: 'account',
        expected: { status: 401, code: 'UNAUTHENTICATED' },
        revoke: async (id: number) => {
          await testApp.db.update(users).set({ locked: true }).where(eq(users.id, id));
        },
      },
      {
        name: 'session',
        expected: { status: 401, code: 'UNAUTHENTICATED' },
        revoke: async (id: number) => {
          await testApp.db
            .update(userSessions)
            .set({ revoked_at: new Date() })
            .where(eq(userSessions.user_id, id));
        },
      },
      {
        name: 'permission',
        expected: { status: 403, code: 'FORBIDDEN' },
        revoke: async (id: number) => {
          await testApp.db.delete(userRoles).where(eq(userRoles.user_id, id));
        },
      },
    ])(
      'a caller that loses its $name meanwhile gets $expected.status, not 404',
      async ({ name, expected, revoke }) => {
        const caller = await createManager(`t160.${action}.${name}`);
        const target = await createEngineer(`t160.${action}.${name}.target`, ownStationId);
        beforeWriteTx(async () => {
          await moveToStation(testApp.db, target.id, otherStationId);
          await revoke(caller.id);
        });

        const { status, body, trace } = await traceWrite(() => send(action, caller, target.id));

        expect({ status, code: (body as { code?: unknown }).code }).toEqual(expected);
        expect(trace.rowLocks).toEqual(callerLocksOnly(caller.id));
      },
    );
  });

  describe.runIf(HAS_POSTGRES)('PostgreSQL, another transaction holds the lock', () => {
    const lockUserRow = async (tx: Db, userId: number) => {
      await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
    };
    const lockSessionRow = async (tx: Db, userId: number) => {
      const rows = await tx
        .select({ id: userSessions.id })
        .from(userSessions)
        .where(eq(userSessions.user_id, userId))
        .for('update');
      expect(rows.length).toBe(1);
    };

    it.each([
      { id: 'T160-01', row: 'user', locked: false, holdLock: lockUserRow },
      { id: 'T160-02', row: 'user_session', locked: true, holdLock: lockSessionRow },
    ])(
      '$id: PUT /users/:id answers 404 without waiting for the $row row of a user outside the scope',
      async ({ locked, holdLock }) => {
        const before = await readState(outsider.id);

        const { waiter, res, responseAt, blockerReleasedAt } = await runLockTimeoutRace({
          db: testApp.db,
          holdAfterWaiterMs: HOLD_AFTER_WAITER_MS,
          holdLock: (tx) => holdLock(tx, outsider.id),
          sendRequest: async () => ({
            outside: await send('update', manager, outsider.id, { locked }),
            missing: await send('update', manager, MISSING_USER_ID, { locked }),
          }),
        });

        expect(res.outside).toEqual({ status: 404, body: USER_NOT_FOUND });
        expect(res.missing).toEqual({ status: 404, body: USER_NOT_FOUND });
        expect(waiter).toBeNull();
        expect(responseAt).toBeLessThan(blockerReleasedAt);
        await expectUnchanged(before, outsider.id);
      },
    );

    it('T160-03: reset-password answers 404 for a locked target that left the scope after the pre-check', async () => {
      const target = await createEngineer('t160.pg.leaves', ownStationId);
      const before = await readState(target.id);

      const { waiter, res } = await testApp.db.transaction(async (rowTx) => {
        await lockUserRow(rowTx, target.id);
        let done = false;
        const race = await testApp.db.transaction(async (adminTx) => {
          await acquireAdvisoryXactLock(adminTx, ADVISORY_LOCKS.RBAC_ADMIN);
          const pid = await getBackendPid(adminTx);
          const pending = send('reset', manager, target.id).finally(() => {
            done = true;
          });
          pending.catch(() => undefined);
          // The pre-check is over once the request waits for RBAC_ADMIN.
          const observed = await waitForBlockedByPid(testApp.db, pid, () => done);
          await moveToStation(adminTx, target.id, otherStationId);
          // Wrapped, so that this transaction commits before the response is awaited.
          return { observed, pending };
        });
        return { waiter: race.observed, res: await race.pending };
      });

      expect(waiter).not.toBeNull();
      expect(res).toEqual({ status: 404, body: USER_NOT_FOUND });
      await expectUnchanged(before, target.id);
    });

    it.each<Action>(['update', 'reset'])(
      '[Hồi quy] T160-04: %s still answers 429 while the row of a user inside the scope is locked',
      async (action) => {
        const before = await readState(colleague.id);
        const baseVersion = await versionOf(testApp.db, 'user', colleague.id);

        const { waiter, res, responseAt, blockerReleasedAt } = await runLockTimeoutRace({
          db: testApp.db,
          holdAfterWaiterMs: HOLD_AFTER_WAITER_MS,
          holdLock: (tx) => lockUserRow(tx, colleague.id),
          sendRequest: () => send(action, manager, colleague.id, { baseVersion }),
        });

        expect(waiter).not.toBeNull();
        expect(res.status).toBe(429);
        expect(res.body).toMatchObject({
          code: 'RATE_LIMITED',
          details: { reason: 'LOCK_TIMEOUT' },
        });
        expect(responseAt).toBeLessThan(blockerReleasedAt);
        await expectUnchanged(before, colleague.id);
      },
    );
  });
});
