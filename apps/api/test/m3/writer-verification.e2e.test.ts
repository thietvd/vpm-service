import { TransactionRollbackError, and, asc, eq, ne, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';
import * as cryptoModule from '../../src/common/crypto.js';
import { extractRows } from '../../src/db/pg-utils.js';
import { AuditService } from '../../src/modules/m1-platform/core/audit.service.js';
import {
  rolePermissions,
  roles,
  userStations,
  users,
} from '../../src/modules/m1-platform/schema.js';
import { equipment, equipmentContacts } from '../../src/modules/m3-equipment/schema.js';
import {
  assignRolesToUser,
  assignStationsToUser,
  createAndLoginUser,
  insertTestCustomer,
  insertTestStation,
  type LoggedInTestUser,
} from '../helpers/rbac.js';
import {
  errorOf,
  errorWithoutDetails,
  sendJson,
  versionOf,
  type ApiResult,
} from '../helpers/record-version.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { insertTestUser } from '../helpers/test-user.js';
import {
  HAS_POSTGRES,
  awaitSensitiveRequest,
  awaitWithTimeout,
  captureTxSql,
  createCustomRole,
  expectWriterVerificationSql,
  getAuditRowsAfter,
  getBackendPid,
  getMaxAuditId,
  loginFresh,
  runRevokeFirstRace,
  runWriterFirstRace,
  waitForBlockedByPid,
} from '../helpers/writer-verification.js';
import { expectExactIdSet, expectSafe } from '../../../web/e2e/helpers-core.js';

const BIOS_VALUE_BASE = ['bios', 'test', '1'].join('-');
const BIOS_VALUE_NEW = ['bios', 'test', '2'].join('-');

const BLOCKED_POLL_INTERVAL_MS = 10;
const BLOCKED_POLL_TIMEOUT_MS = 4000;

/** Số tiến trình khác nhau đang cùng chờ `blockerPid`; dừng khi đủ `wanted`, `isDone` hoặc hết hạn. */
async function waitForBlockedBackends(
  db: TestApp['db'],
  blockerPid: number,
  wanted: number,
  isDone: () => boolean,
): Promise<number> {
  const deadline = Date.now() + BLOCKED_POLL_TIMEOUT_MS;
  let blocked = 0;
  while (blocked < wanted && !isDone() && Date.now() < deadline) {
    const res = await db.execute<{ blocked: number }>(sql`
      SELECT COUNT(DISTINCT pid)::int AS blocked
      FROM pg_locks
      WHERE NOT granted
        AND ${blockerPid} = ANY(pg_blocking_pids(pid))
    `);
    blocked = Number(extractRows<{ blocked: number }>(res)[0]?.blocked ?? 0);
    if (blocked < wanted) {
      await new Promise<void>((resolve) => setTimeout(resolve, BLOCKED_POLL_INTERVAL_MS));
    }
  }
  return blocked;
}

describe('M3 Equipment Writer Caller Verification (e2e)', { timeout: 25_000 }, () => {
  let testApp: TestApp;
  let adminUser: LoggedInTestUser;
  let m3Writer: LoggedInTestUser;
  let hnStationId: number;
  let hcmStationId: number;
  let customerId: number;
  let contactId: number;
  let baseEqId: number;

  beforeAll(async () => {
    testApp = await createTestApp();
    const server = testApp.app.getHttpServer();

    const hn = await insertTestStation(testApp.db, { name: 'HN M3 WV', type: 'OPT' });
    const hcm = await insertTestStation(testApp.db, { name: 'HCM M3 WV', type: 'OPT' });
    hnStationId = hn.id;
    hcmStationId = hcm.id;

    adminUser = await createAndLoginUser(testApp.db, server, {
      username: 'm3.wv.admin',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });

    const role = await createCustomRole(testApp.db, {
      code: 'M3_WRITER_CUSTOM',
      permissions: [
        'equipment.view',
        'equipment.manage',
        'equipment.view_sensitive',
        'contact.manage',
      ],
    });

    m3Writer = await createAndLoginUser(testApp.db, server, {
      username: 'm3.wv.writer',
      roleCodes: [role.code],
      stationIds: [hnStationId],
    });

    const cust = await insertTestCustomer(testApp.db, { name: 'M3 WV Bank' });
    customerId = cust.id;

    const ctRes = await request(server)
      .post(`/api/v1/customers/${customerId}/contacts`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ name: 'M3 Contact', gender: 'MALE', mobile_phone: '0902000001' });
    expect(ctRes.status).toBe(201);
    contactId = (ctRes.body as { id: number }).id;

    const eqRes = await request(server)
      .post('/api/v1/equipment')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        serial_no: 'SN-M3-WV-BASE',
        equipment_type: 'I60XL',
        customer_id: customerId,
        station_id: hnStationId,
        equipment_status: 'IN_USE',
        bios_password: BIOS_VALUE_BASE,
        list_price: 1000,
      });
    expect(eqRes.status).toBe(201);
    baseEqId = (eqRes.body as { id: number }).id;
  });

  afterAll(async () => {
    await testApp.close();
  });

  it('runs verifyWriterInTx in strict lock order on POST/PUT equipment, GET bios-password, and PUT contacts while preserving station_id IN (...) in FOR UPDATE', async () => {
    const server = testApp.app.getHttpServer();

    // 1. POST /equipment
    let createdId = 0;
    const postSql = await captureTxSql(testApp.db, async () => {
      const res = await request(server)
        .post('/api/v1/equipment')
        .set('Cookie', m3Writer.cookie)
        .set('X-CSRF-Token', m3Writer.csrfToken)
        .send({
          serial_no: 'SN-M3-WV-NEW',
          equipment_type: 'I60XL',
          customer_id: customerId,
          station_id: hnStationId,
          equipment_status: 'IN_USE',
          bios_password: BIOS_VALUE_NEW,
        });
      expect(res.status).toBe(201);
      createdId = (res.body as { id: number }).id;
    });
    expectWriterVerificationSql(postSql, { beforeSql: /insert\s+into\s+"equipment"/i });

    // 2. PUT /equipment/:id (must keep station_id IN (...) in FOR UPDATE)
    const putSql = await captureTxSql(testApp.db, async () => {
      const res = await request(server)
        .put(`/api/v1/equipment/${createdId}`)
        .set('Cookie', m3Writer.cookie)
        .set('X-CSRF-Token', m3Writer.csrfToken)
        .send({
          serial_no: 'SN-M3-WV-NEW',
          terminal_no: 'TERM-WV-1',
          equipment_type: 'I60XL',
          customer_id: customerId,
          station_id: hnStationId,
          equipment_status: 'IN_USE',
          base_version: await versionOf(testApp.db, 'equipment', createdId),
        });
      expect(res.status).toBe(200);
    });
    expectWriterVerificationSql(putSql, {
      beforeSql: /from\s+"equipment"[\s\S]*"equipment"\."station_id"\s+in\s*\([\s\S]*for\s+update/i,
    });

    // 3. GET /equipment/:id/bios-password (verifies BEFORE reading equipment & writing audit)
    const biosSql = await captureTxSql(testApp.db, async () => {
      const res = await awaitSensitiveRequest(
        'GET bios-password',
        request(server)
          .get(`/api/v1/equipment/${createdId}/bios-password`)
          .set('Cookie', m3Writer.cookie),
      );
      expect(res.status).toBe(200);
      const biosBody = res.body as Record<string, unknown>;
      expect(Object.keys(biosBody).join(',') === 'bios_password').toBe(true);
      expect(biosBody['bios_password'] === BIOS_VALUE_NEW).toBe(true);
    });
    expectWriterVerificationSql(biosSql, { beforeSql: /from\s+"equipment"/i });

    // 4. PUT /equipment/:id/contacts (must keep station_id IN (...) in FOR UPDATE)
    const contactsSql = await captureTxSql(testApp.db, async () => {
      const res = await request(server)
        .put(`/api/v1/equipment/${createdId}/contacts`)
        .set('Cookie', m3Writer.cookie)
        .set('X-CSRF-Token', m3Writer.csrfToken)
        .send({ contact_ids: [contactId], base_contact_ids: [] });
      expect(res.status).toBe(200);
    });
    expectWriterVerificationSql(contactsSql, {
      beforeSql: /from\s+"equipment"[\s\S]*"equipment"\."station_id"\s+in\s*\([\s\S]*for\s+update/i,
    });
  });

  it('[regression] rolls back M3 write transaction cleanly after INSERT when audit write throws', async () => {
    const server = testApp.app.getHttpServer();
    const auditBefore = await getMaxAuditId(testApp.db);
    const auditService = testApp.app.get(AuditService);
    const spy = vi
      .spyOn(auditService, 'write')
      .mockRejectedValueOnce(new Error('Simulated mid-tx M3 audit failure'));

    try {
      const res = await request(server)
        .put(`/api/v1/equipment/${baseEqId}/contacts`)
        .set('Cookie', m3Writer.cookie)
        .set('X-CSRF-Token', m3Writer.csrfToken)
        .send({ contact_ids: [contactId], base_contact_ids: [] });
      expect(res.status).toBe(500);
    } finally {
      spy.mockRestore();
    }

    const links = await testApp.db
      .select()
      .from(equipmentContacts)
      .where(eq(equipmentContacts.equipment_id, baseEqId));
    expectSafeEqual(links, [], 'rejected writer must leave no equipment_contact link');

    const audits = await getAuditRowsAfter(testApp.db, auditBefore, {
      entity: 'equipment_contact',
      entityId: String(baseEqId),
      userId: m3Writer.id,
    });
    expectSafeEqual(audits, [], 'rejected writer must not add an audit row (contact attach)');
  });

  describe.runIf(HAS_POSTGRES)('PostgreSQL real concurrency races (M3 & GET BIOS)', () => {
    it('revoke-first (station scope removed): PUT /equipment/:id blocks on user lock, then rejects 404 with zero mutation/audit', async () => {
      const server = testApp.app.getHttpServer();
      const actor = await insertTestUser(testApp.db, { username: 'm3.race.scope.actor' });
      await assignRolesToUser(testApp.db, actor.id, ['M3_WRITER_CUSTOM']);
      await assignStationsToUser(testApp.db, actor.id, [hnStationId]);
      const fresh = await loginFresh(testApp.db, server, actor.username, actor.password);

      const auditBefore = await getMaxAuditId(testApp.db);
      const equipmentVersion = await versionOf(testApp.db, 'equipment', baseEqId);

      const { res } = await runRevokeFirstRace({
        db: testApp.db,
        holdAndMutate: async (tx) => {
          await tx.select().from(users).where(eq(users.id, actor.id)).for('update');
          await tx.delete(userStations).where(eq(userStations.user_id, actor.id));
          await tx.insert(userStations).values({
            user_id: actor.id,
            station_id: hcmStationId,
            created_at: new Date(),
            updated_at: new Date(),
          });
        },
        sendRequest: () =>
          request(server)
            .put(`/api/v1/equipment/${baseEqId}`)
            .set('Cookie', fresh.cookie)
            .set('X-CSRF-Token', fresh.csrfToken)
            .send({
              serial_no: 'SN-M3-WV-BASE',
              terminal_no: 'MUST-NOT-SET',
              equipment_type: 'I60XL',
              customer_id: customerId,
              station_id: hnStationId,
              equipment_status: 'IN_USE',
              base_version: equipmentVersion,
            }),
      });

      expect(res.status).toBe(404);
      const [row] = await testApp.db.select().from(equipment).where(eq(equipment.id, baseEqId));
      expectSafe(
        Object.is(row?.terminal_no, null),
        'row.terminal_no must match the expected value (value withheld)',
      );
      const audits = await getAuditRowsAfter(testApp.db, auditBefore, {
        entity: 'equipment',
        entityId: String(baseEqId),
        userId: actor.id,
      });
      expectSafeEqual(audits, [], 'rejected writer must not add an audit row (terminal update)');
    });

    it('revoke-first (GET BIOS permission revoked): blocks on role lock, returns 403 BEFORE decryptSecret and writes zero BIOS_PASSWORD_VIEWED audit', async () => {
      const server = testApp.app.getHttpServer();
      const role = await createCustomRole(testApp.db, {
        code: 'M3_BIOS_REVOKE_ROLE',
        permissions: ['equipment.view', 'equipment.view_sensitive'],
      });
      const actor = await insertTestUser(testApp.db, { username: 'm3.bios.revoke.actor' });
      await assignRolesToUser(testApp.db, actor.id, [role.code]);
      await assignStationsToUser(testApp.db, actor.id, [hnStationId]);
      const fresh = await loginFresh(testApp.db, server, actor.username, actor.password);

      const auditBefore = await getMaxAuditId(testApp.db);
      const decryptSpy = vi.spyOn(cryptoModule, 'decryptSecret');

      try {
        const { res } = await runRevokeFirstRace({
          db: testApp.db,
          holdAndMutate: async (tx) => {
            await tx.update(roles).set({ updated_at: new Date() }).where(eq(roles.id, role.id));
            await tx
              .delete(rolePermissions)
              .where(
                and(
                  eq(rolePermissions.role_id, role.id),
                  eq(rolePermissions.permission, 'equipment.view_sensitive'),
                ),
              );
          },
          sendRequest: () =>
            awaitSensitiveRequest(
              'GET bios-password',
              request(server)
                .get(`/api/v1/equipment/${baseEqId}/bios-password`)
                .set('Cookie', fresh.cookie),
            ),
        });

        const errBody = res.body as Record<string, unknown>;
        expect(res.status).toBe(403);
        expect(errBody['code'] === 'FORBIDDEN').toBe(true);
        expect('bios_password' in errBody).toBe(false);
        expect(decryptSpy.mock.calls.length).toBe(0);

        const audits = await getAuditRowsAfter(testApp.db, auditBefore, {
          entity: 'equipment',
          entityId: String(baseEqId),
          userId: actor.id,
        });
        expectSafeEqual(audits, [], 'rejected writer must not add an audit row (BIOS read)');
      } finally {
        decryptSpy.mockRestore();
      }
    });

    it('revoke-first (GET BIOS station removed): blocks on user lock, returns 404 BEFORE decryptSecret and writes zero BIOS_PASSWORD_VIEWED audit', async () => {
      const server = testApp.app.getHttpServer();
      const actor = await insertTestUser(testApp.db, { username: 'm3.bios.scope.actor' });
      await assignRolesToUser(testApp.db, actor.id, ['M3_WRITER_CUSTOM']);
      await assignStationsToUser(testApp.db, actor.id, [hnStationId]);
      const fresh = await loginFresh(testApp.db, server, actor.username, actor.password);

      const auditBefore = await getMaxAuditId(testApp.db);
      const decryptSpy = vi.spyOn(cryptoModule, 'decryptSecret');

      try {
        const { res } = await runRevokeFirstRace({
          db: testApp.db,
          holdAndMutate: async (tx) => {
            await tx.select().from(users).where(eq(users.id, actor.id)).for('update');
            await tx.delete(userStations).where(eq(userStations.user_id, actor.id));
          },
          sendRequest: () =>
            awaitSensitiveRequest(
              'GET bios-password',
              request(server)
                .get(`/api/v1/equipment/${baseEqId}/bios-password`)
                .set('Cookie', fresh.cookie),
            ),
        });

        const errBody = res.body as Record<string, unknown>;
        expect(res.status).toBe(404);
        expect(errBody['code'] === 'NOT_FOUND').toBe(true);
        expect('bios_password' in errBody).toBe(false);
        expect(decryptSpy.mock.calls.length).toBe(0);

        const audits = await getAuditRowsAfter(testApp.db, auditBefore, {
          entity: 'equipment',
          entityId: String(baseEqId),
          userId: actor.id,
        });
        expectSafeEqual(
          audits,
          [],
          'rejected writer must not add an audit row (BIOS read after revoke)',
        );
      } finally {
        decryptSpy.mockRestore();
      }
    });

    it('writer-first (PUT /equipment/:id vs PUT /users/:id station change): PUT /users waits for writer, follow-up PUT /equipment returns 404', async () => {
      const server = testApp.app.getHttpServer();
      const eqRes = await request(server)
        .post('/api/v1/equipment')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          serial_no: 'SN-M3-WF-STATION',
          equipment_type: 'I60XL',
          customer_id: customerId,
          station_id: hnStationId,
          equipment_status: 'IN_USE',
        });
      expect(eqRes.status).toBe(201);
      const eqId = (eqRes.body as { id: number }).id;

      const actor = await insertTestUser(testApp.db, { username: 'm3.wf.station.actor' });
      await assignRolesToUser(testApp.db, actor.id, ['M3_WRITER_CUSTOM']);
      await assignStationsToUser(testApp.db, actor.id, [hnStationId]);
      const actorFresh = await loginFresh(testApp.db, server, actor.username, actor.password);
      const adminFresh = await loginFresh(
        testApp.db,
        server,
        adminUser.username,
        adminUser.password,
      );

      const actorVersion = await versionOf(testApp.db, 'user', actor.id);
      const equipmentVersion = await versionOf(testApp.db, 'equipment', eqId);
      const { writeRes, revokeRes } = await runWriterFirstRace({
        db: testApp.db,
        holdBusinessLock: async (tx) => {
          await tx.select().from(equipment).where(eq(equipment.id, eqId)).for('update');
        },
        sendWrite: () =>
          request(server)
            .put(`/api/v1/equipment/${eqId}`)
            .set('Cookie', actorFresh.cookie)
            .set('X-CSRF-Token', actorFresh.csrfToken)
            .send({
              serial_no: 'SN-M3-WF-STATION',
              terminal_no: 'WF-OK-1',
              equipment_type: 'I60XL',
              customer_id: customerId,
              station_id: hnStationId,
              equipment_status: 'IN_USE',
              base_version: equipmentVersion,
            }),
        sendRevoke: () =>
          request(server)
            .put(`/api/v1/users/${actor.id}`)
            .set('Cookie', adminFresh.cookie)
            .set('X-CSRF-Token', adminFresh.csrfToken)
            .send({
              full_name: actor.full_name,
              email: null,
              phone: null,
              locale: 'vi',
              role_codes: ['M3_WRITER_CUSTOM'],
              station_ids: [hcmStationId],
              all_stations: false,
              locked: false,
              base_version: actorVersion,
            }),
      });

      expect(writeRes.status).toBe(200);
      expect(revokeRes.status).toBe(200);

      const followUp = await request(server)
        .put(`/api/v1/equipment/${eqId}`)
        .set('Cookie', actorFresh.cookie)
        .set('X-CSRF-Token', actorFresh.csrfToken)
        .send({
          serial_no: 'SN-M3-WF-STATION',
          terminal_no: 'WF-MUST-FAIL',
          equipment_type: 'I60XL',
          customer_id: customerId,
          station_id: hnStationId,
          equipment_status: 'IN_USE',
          base_version: await versionOf(testApp.db, 'equipment', eqId),
        });
      expect(followUp.status).toBe(404);
    });

    it('writer-first (PUT /equipment/:id/contacts vs POST /auth/logout): session revoke waits for writer, follow-up returns 401', async () => {
      const server = testApp.app.getHttpServer();
      const eqRes = await request(server)
        .post('/api/v1/equipment')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          serial_no: 'SN-M3-WF-LOGOUT',
          equipment_type: 'I60XL',
          customer_id: customerId,
          station_id: hnStationId,
          equipment_status: 'IN_USE',
        });
      expect(eqRes.status).toBe(201);
      const eqId = (eqRes.body as { id: number }).id;

      const actor = await insertTestUser(testApp.db, { username: 'm3.wf.logout.actor' });
      await assignRolesToUser(testApp.db, actor.id, ['M3_WRITER_CUSTOM']);
      await assignStationsToUser(testApp.db, actor.id, [hnStationId]);
      const actorFresh = await loginFresh(testApp.db, server, actor.username, actor.password);

      const { writeRes, revokeRes } = await runWriterFirstRace({
        db: testApp.db,
        holdBusinessLock: async (tx) => {
          await tx.select().from(equipment).where(eq(equipment.id, eqId)).for('update');
        },
        sendWrite: () =>
          request(server)
            .put(`/api/v1/equipment/${eqId}/contacts`)
            .set('Cookie', actorFresh.cookie)
            .set('X-CSRF-Token', actorFresh.csrfToken)
            .send({ contact_ids: [contactId], base_contact_ids: [] }),
        sendRevoke: () =>
          request(server)
            .post('/api/v1/auth/logout')
            .set('Cookie', actorFresh.cookie)
            .set('X-CSRF-Token', actorFresh.csrfToken),
        expectedRevokeStatus: 204,
      });

      expect(writeRes.status).toBe(200);
      expect(revokeRes.status).toBe(204);

      const followUp = await request(server)
        .put(`/api/v1/equipment/${eqId}/contacts`)
        .set('Cookie', actorFresh.cookie)
        .set('X-CSRF-Token', actorFresh.csrfToken)
        .send({ contact_ids: [], base_contact_ids: [contactId] });
      expect(followUp.status).toBe(401);
    });

    it('rollback after first write holds verification lock until rollback: PUT /users waits in pg_locks, write rolls back cleanly, follow-up gets 401', async () => {
      const server = testApp.app.getHttpServer();
      const eqRes = await request(server)
        .post('/api/v1/equipment')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          serial_no: 'SN-M3-RB-LOCK',
          equipment_type: 'I60XL',
          customer_id: customerId,
          station_id: hnStationId,
          equipment_status: 'IN_USE',
        });
      expect(eqRes.status).toBe(201);
      const eqId = (eqRes.body as { id: number }).id;

      const actor = await insertTestUser(testApp.db, { username: 'm3.rb.lock.actor' });
      await assignRolesToUser(testApp.db, actor.id, ['M3_WRITER_CUSTOM']);
      await assignStationsToUser(testApp.db, actor.id, [hnStationId]);
      const actorFresh = await loginFresh(testApp.db, server, actor.username, actor.password);
      const adminFresh = await loginFresh(
        testApp.db,
        server,
        adminUser.username,
        adminUser.password,
      );

      const auditBefore = await getMaxAuditId(testApp.db);
      const auditService = testApp.app.get(AuditService);
      const afterInsertPid = Promise.withResolvers<number>();
      const triggerRollback = Promise.withResolvers<void>();

      const actorVersion = await versionOf(testApp.db, 'user', actor.id);
      let revokeDone = false;
      let writePromise: Promise<request.Response> | null = null;
      let revokePromise: Promise<request.Response> | null = null;
      let revokerWaiterPromise: Promise<{ pid: number; observedAt: number } | null> | null = null;

      // Nothing may fail between this and `try`, whose `finally` puts the real method back.
      const spy = vi.spyOn(auditService, 'write').mockImplementationOnce(async (tx) => {
        try {
          const pid = await getBackendPid(tx);
          afterInsertPid.resolve(pid);
          await awaitWithTimeout(triggerRollback.promise, 6000, 'triggerRollback');
        } catch (err) {
          afterInsertPid.reject(err);
          throw err;
        }
        throw new Error('Simulated post-insert rollback failure');
      });

      try {
        writePromise = Promise.resolve()
          .then(() =>
            request(server)
              .put(`/api/v1/equipment/${eqId}/contacts`)
              .set('Cookie', actorFresh.cookie)
              .set('X-CSRF-Token', actorFresh.csrfToken)
              .send({ contact_ids: [contactId], base_contact_ids: [] }),
          )
          .then((res) => {
            afterInsertPid.reject(
              new Error(`Write finished before post-insert hook (HTTP ${res.status})`),
            );
            return res;
          })
          .catch((err: unknown) => {
            afterInsertPid.reject(err);
            throw err;
          });
        writePromise.catch(() => undefined);

        const writerPid = await awaitWithTimeout(
          afterInsertPid.promise,
          4000,
          'Writer reaching post-insert audit hook',
        );

        revokePromise = Promise.resolve()
          .then(() =>
            request(server)
              .put(`/api/v1/users/${actor.id}`)
              .set('Cookie', adminFresh.cookie)
              .set('X-CSRF-Token', adminFresh.csrfToken)
              .send({
                full_name: actor.full_name,
                email: null,
                phone: null,
                locale: 'vi',
                role_codes: ['M3_WRITER_CUSTOM'],
                station_ids: [hnStationId],
                all_stations: false,
                locked: true,
                base_version: actorVersion,
              }),
          )
          .finally(() => {
            revokeDone = true;
          });
        revokePromise.catch(() => undefined);

        revokerWaiterPromise = waitForBlockedByPid(testApp.db, writerPid, () => revokeDone, 4000);
        const revokerWaiter = await revokerWaiterPromise;

        triggerRollback.resolve();
        const [writeRes, revokeRes] = await Promise.all([writePromise, revokePromise]);

        if (revokeRes.status !== 200) {
          throw new Error(`Expected revocation HTTP 200, got HTTP ${revokeRes.status}`);
        }
        expectSafe(
          !Object.is(revokerWaiter, null),
          'revokerWaiter must match the expected value (value withheld)',
        );
        expect(writeRes.status).toBe(500);
      } finally {
        revokeDone = true;
        triggerRollback.resolve();
        spy.mockRestore();
        await Promise.allSettled([
          ...(revokerWaiterPromise ? [revokerWaiterPromise] : []),
          ...(writePromise ? [writePromise] : []),
          ...(revokePromise ? [revokePromise] : []),
        ]);
      }

      const links = await testApp.db
        .select()
        .from(equipmentContacts)
        .where(eq(equipmentContacts.equipment_id, eqId));
      expectSafeEqual(links, [], 'rolled back writer must leave no equipment_contact link');

      const audits = await getAuditRowsAfter(testApp.db, auditBefore, {
        entity: 'equipment_contact',
        entityId: String(eqId),
        userId: actor.id,
      });
      expectSafeEqual(audits, [], 'rolled back writer must not add an audit row');

      const followUp = await request(server)
        .put(`/api/v1/equipment/${eqId}/contacts`)
        .set('Cookie', actorFresh.cookie)
        .set('X-CSRF-Token', actorFresh.csrfToken)
        .send({ contact_ids: [contactId], base_contact_ids: [] });
      expect(followUp.status).toBe(401);
    });

    it('T376-13: concurrent PUT /equipment/:id/contacts from two sessions returns 409 STALE_VERSION and keeps equipment.version unchanged', async () => {
      const server = testApp.app.getHttpServer();

      const ct2Res = await request(server)
        .post(`/api/v1/customers/${customerId}/contacts`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({ name: 'M3 Concurrent Contact 2', gender: 'FEMALE', mobile_phone: '0902000099' });
      expect(ct2Res.status).toBe(201);
      const contactId2 = (ct2Res.body as { id: number }).id;

      const eqRes = await request(server)
        .post('/api/v1/equipment')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          serial_no: 'SN-M3-T376-13',
          equipment_type: 'I60XL',
          customer_id: customerId,
          station_id: hnStationId,
          equipment_status: 'IN_USE',
        });
      expect(eqRes.status).toBe(201);
      const eqId = (eqRes.body as { id: number }).id;
      expect(await versionOf(testApp.db, 'equipment', eqId)).toBe(1);

      const sessionA = await loginFresh(testApp.db, server, adminUser.username, adminUser.password);
      const sessionB = await loginFresh(testApp.db, server, m3Writer.username, m3Writer.password);

      const targets = [[contactId], [contactId2]] as const;
      const results = await Promise.all(
        [sessionA, sessionB].map((session, i) =>
          request(server)
            .put(`/api/v1/equipment/${eqId}/contacts`)
            .set('Cookie', session.cookie)
            .set('X-CSRF-Token', session.csrfToken)
            .send({ contact_ids: [...targets[i]!], base_contact_ids: [] }),
        ),
      );

      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      const winnerIdx = results.findIndex((r) => r.status === 200);
      const loserRes = results[1 - winnerIdx]!;

      expectSafeEqual(
        errorOf({ status: loserRes.status, body: loserRes.body as unknown }),
        errorWithoutDetails(409, 'STALE_VERSION'),
        'losing concurrent PUT /equipment/:id/contacts must return 409 STALE_VERSION without details',
      );
      expect(await versionOf(testApp.db, 'equipment', eqId)).toBe(1);

      const detailRes = await request(server)
        .get(`/api/v1/equipment/${eqId}`)
        .set('Cookie', adminUser.cookie);
      expect(detailRes.status).toBe(200);
      expect((detailRes.body as { version: number }).version).toBe(1);

      const links = await testApp.db
        .select({ contact_id: equipmentContacts.contact_id })
        .from(equipmentContacts)
        .where(eq(equipmentContacts.equipment_id, eqId));
      expectExactIdSet(
        links.map((r) => r.contact_id),
        [...targets[winnerIdx]!],
        'stored equipment_contact links must match the winning concurrent PUT',
      );
    });

    it('T376-69: two sessions sending POST /equipment with the same serial_no at once give one 201 and one 409 CONFLICT, and only the winner is stored', async () => {
      const server = testApp.app.getHttpServer();
      const serialNo = 'SN-M3-T376-69';
      const machinesWithSerial = () =>
        testApp.db.select().from(equipment).where(eq(equipment.serial_no, serialNo));
      const callers = [
        { user: adminUser, model: 'T69 admin model', terminal_no: 'TML-T69-ADMIN' },
        { user: m3Writer, model: 'T69 writer model', terminal_no: 'TML-T69-WRITER' },
      ] as const;
      const sessions = [
        await loginFresh(testApp.db, server, adminUser.username, adminUser.password),
        await loginFresh(testApp.db, server, m3Writer.username, m3Writer.password),
      ] as const;
      const otherMachinesBefore = await testApp.db
        .select()
        .from(equipment)
        .orderBy(asc(equipment.id));
      const auditBefore = await getMaxAuditId(testApp.db);

      // Giao dịch riêng chèn trước cùng serial_no mà chưa commit: cả hai POST phải đứng chờ nó.
      const blockerPid = Promise.withResolvers<number>();
      const release = Promise.withResolvers<void>();
      const blocker = testApp.db
        .transaction(async (tx) => {
          await tx.insert(equipment).values({
            serial_no: serialNo,
            equipment_type: 'I60XL',
            model: 'T69 blocker model',
            customer_id: customerId,
            station_id: hnStationId,
          });
          blockerPid.resolve(await getBackendPid(tx));
          await awaitWithTimeout(release.promise, 6000, 'Blocker release');
          tx.rollback();
        })
        .catch((err: unknown) => {
          blockerPid.reject(err);
          if (err instanceof TransactionRollbackError) {
            return;
          }
          throw err;
        });
      blocker.catch(() => undefined);

      let finishedPosts = 0;
      let posts: Array<Promise<ApiResult>> = [];
      let results: ApiResult[];
      try {
        const pid = await awaitWithTimeout(blockerPid.promise, 4000, 'Blocker insert');
        posts = callers.map((caller, i) =>
          sendJson(server, sessions[i]!, 'post', '/equipment', {
            serial_no: serialNo,
            equipment_type: 'I60XL',
            model: caller.model,
            terminal_no: caller.terminal_no,
            customer_id: customerId,
            station_id: hnStationId,
          }).finally(() => {
            finishedPosts += 1;
          }),
        );
        for (const post of posts) {
          post.catch(() => undefined);
        }
        expect(await waitForBlockedBackends(testApp.db, pid, 2, () => finishedPosts > 0)).toBe(2);
        expect(finishedPosts).toBe(0);
        release.resolve();
        await blocker;
        results = await Promise.all(posts);
      } finally {
        release.resolve();
        await Promise.allSettled([blocker, ...posts]);
      }

      expect(results.map((res) => res.status).sort()).toEqual([201, 409]);
      const winnerIndex = results.findIndex((res) => res.status === 201);
      const winner = callers[winnerIndex]!;
      const loserResult = results[1 - winnerIndex]!;
      expectSafeEqual(
        errorOf(loserResult),
        { status: 409, code: 'CONFLICT', details: 'other', currentVersion: undefined },
        'the losing POST must return 409 CONFLICT',
      );
      expectSafeEqual(
        (loserResult.body as { details?: unknown }).details,
        { field: 'serial_no' },
        'the losing POST must name only the serial_no field',
      );

      const stored = await machinesWithSerial();
      expect(stored.length).toBe(1);
      const machine = stored[0]!;
      expectSafeEqual(
        {
          id: machine.id,
          model: machine.model,
          terminal_no: machine.terminal_no,
          created_by: machine.created_by,
          version: machine.version,
        },
        {
          id: (results[winnerIndex]!.body as { id: number }).id,
          model: winner.model,
          terminal_no: winner.terminal_no,
          created_by: winner.user.id,
          version: 1,
        },
        'the only stored machine must be the one sent by the winner',
      );
      expectSafeEqual(
        await testApp.db
          .select()
          .from(equipment)
          .where(ne(equipment.serial_no, serialNo))
          .orderBy(asc(equipment.id)),
        otherMachinesBefore,
        'the other machines must stay unchanged',
      );

      const auditRows = await getAuditRowsAfter(testApp.db, auditBefore);
      expectSafeEqual(
        auditRows
          .map((row) => [row.entity, row.entity_id, row.user_id, row.field, row.new_value])
          .sort((a, b) => (String(a[3]) < String(b[3]) ? -1 : 1)),
        [
          ['customer_id', String(customerId)],
          ['equipment_type', 'I60XL'],
          ['model', winner.model],
          ['serial_no', serialNo],
          ['station_id', String(hnStationId)],
          ['terminal_no', winner.terminal_no],
        ].map(([field, value]) => ['equipment', String(machine.id), winner.user.id, field, value]),
        'only the winner may write audit rows, with exactly the stored values',
      );
    });
  });
});
