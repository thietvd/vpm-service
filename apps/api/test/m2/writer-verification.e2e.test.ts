import { and, eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuditService } from '../../src/modules/m1-platform/core/audit.service.js';
import { rolePermissions, roles, users } from '../../src/modules/m1-platform/schema.js';
import { branches, customerConfigs, customers } from '../../src/modules/m2-customers/schema.js';
import {
  assignRolesToUser,
  assignStationsToUser,
  createAndLoginUser,
  insertTestCustomer,
  insertTestStation,
  type LoggedInTestUser,
} from '../helpers/rbac.js';
import { configVersionOf, versionOf } from '../helpers/record-version.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { insertTestUser } from '../helpers/test-user.js';
import {
  HAS_POSTGRES,
  captureTxSql,
  createCustomRole,
  expectWriterVerificationSql,
  getAuditRowsAfter,
  getMaxAuditId,
  loginFresh,
  runRevokeFirstRace,
  runWriterFirstRace,
} from '../helpers/writer-verification.js';

const VALID_CONFIG_PAYLOAD = {
  bank_notify_config: {
    to: ['notify@example.com'],
    cc: [],
    events: {
      NEW: true,
      ASSIGN: false,
      PAUSE: false,
      ARRIVED: false,
      SOLVING: false,
      SOLVED: false,
      APPROVAL: false,
    },
  },
  d10_review_rules: [{ match: 'prefix' as const, pattern: 'Alert' }],
};

describe('M2 Writer Caller Verification (e2e)', { timeout: 25_000 }, () => {
  let testApp: TestApp;
  let adminUser: LoggedInTestUser;
  let m2Writer: LoggedInTestUser;
  let hnStationId: number;
  let customerId: number;

  beforeAll(async () => {
    testApp = await createTestApp();
    const server = testApp.app.getHttpServer();

    const hn = await insertTestStation(testApp.db, { name: 'HN M2 WV', type: 'OPT' });
    hnStationId = hn.id;

    adminUser = await createAndLoginUser(testApp.db, server, {
      username: 'm2.wv.admin',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });

    const role = await createCustomRole(testApp.db, {
      code: 'M2_WRITER_CUSTOM',
      nameVi: 'Quản lý M2 tùy chỉnh',
      nameEn: 'M2 Custom Writer',
      permissions: ['customer.view', 'customer.manage', 'contact.manage'],
    });

    m2Writer = await createAndLoginUser(testApp.db, server, {
      username: 'm2.wv.writer',
      roleCodes: [role.code],
    });

    const cust = await insertTestCustomer(testApp.db, { name: 'WV Base Bank' });
    customerId = cust.id;
  });

  afterAll(async () => {
    await testApp.close();
  });

  it('runs verifyWriterInTx in strict lock order on all 7 M2 write endpoints', async () => {
    const server = testApp.app.getHttpServer();

    // 1. POST /customers
    let createdCustId = 0;
    const postCustSql = await captureTxSql(testApp.db, async () => {
      const res = await request(server)
        .post('/api/v1/customers')
        .set('Cookie', m2Writer.cookie)
        .set('X-CSRF-Token', m2Writer.csrfToken)
        .send({ name: 'WV Created Bank', register_address: '10 Test Ave' });
      expect(res.status).toBe(201);
      createdCustId = (res.body as { id: number }).id;
    });
    expectWriterVerificationSql(postCustSql, { beforeSql: /insert\s+into\s+"customer"/i });

    // 2. PUT /customers/:id
    const putCustSql = await captureTxSql(testApp.db, async () => {
      const res = await request(server)
        .put(`/api/v1/customers/${createdCustId}`)
        .set('Cookie', m2Writer.cookie)
        .set('X-CSRF-Token', m2Writer.csrfToken)
        .send({
          name: 'WV Updated Bank',
          register_address: '11 Test Ave',
          active: true,
          base_version: await versionOf(testApp.db, 'customer', createdCustId),
        });
      expect(res.status).toBe(200);
    });
    expectWriterVerificationSql(putCustSql, {
      beforeSql: /from\s+"customer"[\s\S]*for\s+update/i,
    });

    // 3. POST /customers/:id/branches
    let createdBranchId = 0;
    const postBrSql = await captureTxSql(testApp.db, async () => {
      const res = await request(server)
        .post(`/api/v1/customers/${createdCustId}/branches`)
        .set('Cookie', m2Writer.cookie)
        .set('X-CSRF-Token', m2Writer.csrfToken)
        .send({ name: 'CN WV', address: '2 WV St', type: 'ONSITE' });
      expect(res.status).toBe(201);
      createdBranchId = (res.body as { id: number }).id;
    });
    expectWriterVerificationSql(postBrSql, { beforeSql: /insert\s+into\s+"branch"/i });

    // 4. PUT /customers/:id/branches/:branchId
    const putBrSql = await captureTxSql(testApp.db, async () => {
      const res = await request(server)
        .put(`/api/v1/customers/${createdCustId}/branches/${createdBranchId}`)
        .set('Cookie', m2Writer.cookie)
        .set('X-CSRF-Token', m2Writer.csrfToken)
        .send({
          name: 'CN WV Updated',
          address: '3 WV St',
          type: 'ONSITE',
          base_version: await versionOf(testApp.db, 'branch', createdBranchId),
        });
      expect(res.status).toBe(200);
    });
    expectWriterVerificationSql(putBrSql, {
      beforeSql: /from\s+"branch"[\s\S]*for\s+update/i,
    });

    // 5. POST /customers/:id/contacts
    let createdContactId = 0;
    const postCtSql = await captureTxSql(testApp.db, async () => {
      const res = await request(server)
        .post(`/api/v1/customers/${createdCustId}/contacts`)
        .set('Cookie', m2Writer.cookie)
        .set('X-CSRF-Token', m2Writer.csrfToken)
        .send({ name: 'Contact WV', gender: 'FEMALE', mobile_phone: '0901000002' });
      expect(res.status).toBe(201);
      createdContactId = (res.body as { id: number }).id;
    });
    expectWriterVerificationSql(postCtSql, { beforeSql: /insert\s+into\s+"contact"/i });

    // 6. PUT /customers/:id/contacts/:contactId
    const putCtSql = await captureTxSql(testApp.db, async () => {
      const res = await request(server)
        .put(`/api/v1/customers/${createdCustId}/contacts/${createdContactId}`)
        .set('Cookie', m2Writer.cookie)
        .set('X-CSRF-Token', m2Writer.csrfToken)
        .send({
          name: 'Contact WV Updated',
          gender: 'FEMALE',
          mobile_phone: '0901000003',
          base_version: await versionOf(testApp.db, 'contact', createdContactId),
        });
      expect(res.status).toBe(200);
    });
    expectWriterVerificationSql(putCtSql, {
      beforeSql: /from\s+"contact"[\s\S]*for\s+update/i,
    });

    // 7. PUT /customers/:id/config
    const putCfgSql = await captureTxSql(testApp.db, async () => {
      const res = await request(server)
        .put(`/api/v1/customers/${createdCustId}/config`)
        .set('Cookie', m2Writer.cookie)
        .set('X-CSRF-Token', m2Writer.csrfToken)
        .send({
          ...VALID_CONFIG_PAYLOAD,
          base_version: await configVersionOf(testApp.db, createdCustId),
        });
      expect(res.status).toBe(200);
    });
    expectWriterVerificationSql(putCfgSql, {
      beforeSql: /from\s+"customer"[\s\S]*for\s+update/i,
    });
  });

  it('[regression] rolls back M2 write transaction cleanly on mid-tx error with no partial writes or audit_log', async () => {
    const server = testApp.app.getHttpServer();
    const auditBefore = await getMaxAuditId(testApp.db);
    const auditService = testApp.app.get(AuditService);
    const spy = vi
      .spyOn(auditService, 'write')
      .mockRejectedValueOnce(new Error('Simulated mid-tx audit write failure'));

    try {
      const res = await request(server)
        .put(`/api/v1/customers/${customerId}`)
        .set('Cookie', m2Writer.cookie)
        .set('X-CSRF-Token', m2Writer.csrfToken)
        .send({
          name: 'Should Rollback Bank',
          register_address: '99 Rollback St',
          active: true,
          base_version: await versionOf(testApp.db, 'customer', customerId),
        });

      expect(res.status).toBe(500);
    } finally {
      spy.mockRestore();
    }

    const [row] = await testApp.db.select().from(customers).where(eq(customers.id, customerId));
    expect(row?.name).toBe('WV Base Bank');
    const audits = await getAuditRowsAfter(testApp.db, auditBefore, {
      entity: 'customer',
      entityId: String(customerId),
      userId: m2Writer.id,
    });
    expect(audits).toHaveLength(0);
  });

  describe.runIf(HAS_POSTGRES)('PostgreSQL real concurrency races (M2)', () => {
    it('revoke-first (user locked): PUT /customers/:id blocks on user lock, then rejects 401 with zero mutation/audit', async () => {
      const server = testApp.app.getHttpServer();
      const victim = await insertTestUser(testApp.db, { username: 'm2.race.lock.victim' });
      await assignRolesToUser(testApp.db, victim.id, ['M2_WRITER_CUSTOM']);
      const fresh = await loginFresh(testApp.db, server, victim.username, victim.password);

      const auditBefore = await getMaxAuditId(testApp.db);

      const customerVersion = await versionOf(testApp.db, 'customer', customerId);
      const { res } = await runRevokeFirstRace({
        db: testApp.db,
        holdAndMutate: async (tx) => {
          await tx.select().from(users).where(eq(users.id, victim.id)).for('update');
          await tx.update(users).set({ locked: true }).where(eq(users.id, victim.id));
        },
        sendRequest: () =>
          request(server)
            .put(`/api/v1/customers/${customerId}`)
            .set('Cookie', fresh.cookie)
            .set('X-CSRF-Token', fresh.csrfToken)
            .send({
              name: 'Must Not Persist',
              register_address: '99 Blocked St',
              active: true,
              base_version: customerVersion,
            }),
      });

      expect(res.status).toBe(401);
      expect(res.body).toMatchObject({ code: 'UNAUTHENTICATED' });

      const [row] = await testApp.db.select().from(customers).where(eq(customers.id, customerId));
      expect(row?.name).toBe('WV Base Bank');

      const audits = await getAuditRowsAfter(testApp.db, auditBefore, {
        entity: 'customer',
        entityId: String(customerId),
        userId: victim.id,
      });
      expect(audits).toHaveLength(0);
    });

    it('revoke-first (role permission removed): POST /customers/:id/branches blocks on role lock, then rejects 403', async () => {
      const server = testApp.app.getHttpServer();
      const customRole = await createCustomRole(testApp.db, {
        code: 'M2_RACE_ROLE_REVOKE',
        permissions: ['customer.manage'],
      });
      const actor = await insertTestUser(testApp.db, { username: 'm2.race.role.actor' });
      await assignRolesToUser(testApp.db, actor.id, [customRole.code]);
      const fresh = await loginFresh(testApp.db, server, actor.username, actor.password);

      const auditBefore = await getMaxAuditId(testApp.db);
      const branchesBefore = await testApp.db
        .select()
        .from(branches)
        .where(eq(branches.customer_id, customerId));

      const { res } = await runRevokeFirstRace({
        db: testApp.db,
        holdAndMutate: async (tx) => {
          await tx.update(roles).set({ updated_at: new Date() }).where(eq(roles.id, customRole.id));
          await tx
            .delete(rolePermissions)
            .where(
              and(
                eq(rolePermissions.role_id, customRole.id),
                eq(rolePermissions.permission, 'customer.manage'),
              ),
            );
        },
        sendRequest: () =>
          request(server)
            .post(`/api/v1/customers/${customerId}/branches`)
            .set('Cookie', fresh.cookie)
            .set('X-CSRF-Token', fresh.csrfToken)
            .send({ name: 'CN Must Not Exist', address: '99 Blocked St', type: 'ONSITE' }),
      });

      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ code: 'FORBIDDEN' });

      const branchesAfter = await testApp.db
        .select()
        .from(branches)
        .where(eq(branches.customer_id, customerId));
      expect(branchesAfter).toHaveLength(branchesBefore.length);

      const audits = await getAuditRowsAfter(testApp.db, auditBefore, {
        entity: 'branch',
        userId: actor.id,
      });
      expect(audits).toHaveLength(0);
    });

    it('writer-first (M2 PUT /customers/:id vs PUT /users/:id lock): revocation waits for writer, next write gets 401', async () => {
      const server = testApp.app.getHttpServer();
      const targetCust = await insertTestCustomer(testApp.db, { name: 'WriterFirst M2 Bank' });
      const actor = await insertTestUser(testApp.db, { username: 'm2.wf.actor' });
      await assignRolesToUser(testApp.db, actor.id, ['M2_WRITER_CUSTOM']);
      await assignStationsToUser(testApp.db, actor.id, [hnStationId]);
      const actorFresh = await loginFresh(testApp.db, server, actor.username, actor.password);
      const adminFresh = await loginFresh(
        testApp.db,
        server,
        adminUser.username,
        adminUser.password,
      );

      const actorVersion = await versionOf(testApp.db, 'user', actor.id);
      const targetCustVersion = await versionOf(testApp.db, 'customer', targetCust.id);
      const { writeRes, revokeRes } = await runWriterFirstRace({
        db: testApp.db,
        holdBusinessLock: async (tx) => {
          await tx.select().from(customers).where(eq(customers.id, targetCust.id)).for('update');
        },
        sendWrite: () =>
          request(server)
            .put(`/api/v1/customers/${targetCust.id}`)
            .set('Cookie', actorFresh.cookie)
            .set('X-CSRF-Token', actorFresh.csrfToken)
            .send({
              name: 'WriterFirst M2 Updated',
              register_address: '1 St',
              active: true,
              base_version: targetCustVersion,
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
              role_codes: ['M2_WRITER_CUSTOM'],
              station_ids: [hnStationId],
              all_stations: false,
              locked: true,
              base_version: actorVersion,
            }),
      });

      expect(writeRes.status).toBe(200);
      expect(revokeRes.status).toBe(200);

      const followUp = await request(server)
        .put(`/api/v1/customers/${targetCust.id}`)
        .set('Cookie', actorFresh.cookie)
        .set('X-CSRF-Token', actorFresh.csrfToken)
        .send({
          name: 'Should Fail After Lock',
          register_address: '2 St',
          active: true,
          base_version: await versionOf(testApp.db, 'customer', targetCust.id),
        });
      expect(followUp.status).toBe(401);
    });

    it('writer-first (M2 PUT /customers/:id/config vs PUT /roles/:id): role update waits for writer, next write gets 403', async () => {
      const server = testApp.app.getHttpServer();
      const targetCust = await insertTestCustomer(testApp.db, { name: 'WriterFirst Config Bank' });
      const role = await createCustomRole(testApp.db, {
        code: 'M2_WF_ROLE_CFG',
        nameVi: 'Vai trò cấu hình M2',
        nameEn: 'M2 Config Role',
        permissions: ['customer.manage'],
      });
      const actor = await insertTestUser(testApp.db, { username: 'm2.wf.cfg.actor' });
      await assignRolesToUser(testApp.db, actor.id, [role.code]);
      const actorFresh = await loginFresh(testApp.db, server, actor.username, actor.password);
      const adminFresh = await loginFresh(
        testApp.db,
        server,
        adminUser.username,
        adminUser.password,
      );

      const roleVersion = await versionOf(testApp.db, 'role', role.id);
      const targetCustConfigVersion = await configVersionOf(testApp.db, targetCust.id);
      const { writeRes, revokeRes } = await runWriterFirstRace({
        db: testApp.db,
        holdBusinessLock: async (tx) => {
          await tx.select().from(customers).where(eq(customers.id, targetCust.id)).for('update');
        },
        sendWrite: () =>
          request(server)
            .put(`/api/v1/customers/${targetCust.id}/config`)
            .set('Cookie', actorFresh.cookie)
            .set('X-CSRF-Token', actorFresh.csrfToken)
            .send({ ...VALID_CONFIG_PAYLOAD, base_version: targetCustConfigVersion }),
        sendRevoke: () =>
          request(server)
            .put(`/api/v1/roles/${role.id}`)
            .set('Cookie', adminFresh.cookie)
            .set('X-CSRF-Token', adminFresh.csrfToken)
            .send({
              name_vi: 'Vai trò cấu hình M2',
              name_en: 'M2 Config Role',
              permissions: ['customer.view'],
              base_version: roleVersion,
            }),
      });

      expect(writeRes.status).toBe(200);
      expect(revokeRes.status).toBe(200);

      const [saved] = await testApp.db
        .select()
        .from(customerConfigs)
        .where(eq(customerConfigs.customer_id, targetCust.id));
      expect(saved).toBeDefined();

      const followUp = await request(server)
        .put(`/api/v1/customers/${targetCust.id}/config`)
        .set('Cookie', actorFresh.cookie)
        .set('X-CSRF-Token', actorFresh.csrfToken)
        .send({
          ...VALID_CONFIG_PAYLOAD,
          base_version: await configVersionOf(testApp.db, targetCust.id),
        });
      expect(followUp.status).toBe(403);
    });
  });
});
