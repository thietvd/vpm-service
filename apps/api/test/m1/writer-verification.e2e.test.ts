import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import writeXlsxFile from 'write-excel-file/node';
import {
  catalogs,
  systemSettings,
  userSessions,
  users,
} from '../../src/modules/m1-platform/schema.js';
import { customers } from '../../src/modules/m2-customers/schema.js';
import { equipment } from '../../src/modules/m3-equipment/schema.js';
import {
  assignRolesToUser,
  assignStationsToUser,
  createAndLoginUser,
  insertTestCustomer,
  insertTestStation,
  type LoggedInTestUser,
} from '../helpers/rbac.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { insertTestUser } from '../helpers/test-user.js';
import {
  HAS_POSTGRES,
  captureTxSql,
  createCustomRole,
  expectWriterVerificationSql,
  getAuditRowsAfter,
  getBackendPid,
  getMaxAuditId,
  loginFresh,
  runRevokeFirstRace,
  runWriterFirstRace,
  waitForRowLockWaiter,
} from '../helpers/writer-verification.js';

const BLOCKER_HOLD_MS = 2500;
const MAX_WAIT_TIMEOUT_BUDGET_MS = 1500;

describe(
  'M1 Catalog & Settings Writer Caller Verification + Lock Timeout (e2e)',
  { timeout: 30_000 },
  () => {
    let testApp: TestApp;
    let adminUser: LoggedInTestUser;
    let catSettingsWriter: LoggedInTestUser;

    beforeAll(async () => {
      testApp = await createTestApp();
      const server = testApp.app.getHttpServer();

      adminUser = await createAndLoginUser(testApp.db, server, {
        username: 'm1.wv.admin',
        all_stations: true,
        roleCodes: ['ADMIN'],
      });

      const role = await createCustomRole(testApp.db, {
        code: 'CAT_SETTINGS_CUSTOM',
        permissions: ['catalog.manage', 'settings.manage'],
      });

      catSettingsWriter = await createAndLoginUser(testApp.db, server, {
        username: 'm1.wv.writer',
        roleCodes: [role.code],
      });
    });

    afterAll(async () => {
      await testApp.close();
    });

    it('runs verifyWriterInTx in strict lock order on PUT /catalog/:group and PUT /settings (including empty {})', async () => {
      const server = testApp.app.getHttpServer();

      // 1. PUT /catalog/:group
      const catSql = await captureTxSql(testApp.db, async () => {
        const res = await request(server)
          .put('/api/v1/catalog/OS')
          .set('Cookie', catSettingsWriter.cookie)
          .set('X-CSRF-Token', catSettingsWriter.csrfToken)
          .send({
            items: [
              {
                code: 'WV_CUSTOM_OS',
                parent_code: null,
                label_vi: 'Hệ điều hành kiểm thử',
                label_en: 'Test OS',
                sort: 99,
                active: true,
              },
            ],
          });
        expect(res.status).toBe(200);
      });
      expectWriterVerificationSql(catSql, {
        beforeSql: /from\s+"catalog"[\s\S]*for\s+update/i,
      });

      // 2. PUT /settings with values
      const setSql = await captureTxSql(testApp.db, async () => {
        const res = await request(server)
          .put('/api/v1/settings')
          .set('Cookie', catSettingsWriter.cookie)
          .set('X-CSRF-Token', catSettingsWriter.csrfToken)
          .send({ 'auth.max_failed_logins': 6 });
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({
          'auth.max_failed_logins': { value: 6, default: 5 },
        });
      });
      expectWriterVerificationSql(setSql, {
        beforeSql: /from\s+"system_setting"[\s\S]*for\s+update/i,
      });

      // 3. PUT /settings with empty {} MUST STILL verify caller in tx before returning settings
      const emptySetSql = await captureTxSql(testApp.db, async () => {
        const res = await request(server)
          .put('/api/v1/settings')
          .set('Cookie', catSettingsWriter.cookie)
          .set('X-CSRF-Token', catSettingsWriter.csrfToken)
          .send({});
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({
          'auth.max_failed_logins': { value: 6, default: 5 },
        });
      });
      expectWriterVerificationSql(emptySetSql, {
        beforeSql: /select\s+"key",\s*"value"\s+from\s+"system_setting"\s*$/i,
      });
    });

    it('rolls back PUT /catalog/:group cleanly on mid-tx error (second item fails after first item updates)', async () => {
      const server = testApp.app.getHttpServer();
      const auditBefore = await getMaxAuditId(testApp.db);

      const res = await request(server)
        .put('/api/v1/catalog/EQUIPMENT_TYPE')
        .set('Cookie', catSettingsWriter.cookie)
        .set('X-CSRF-Token', catSettingsWriter.csrfToken)
        .send({
          items: [
            {
              code: 'WV_ROLLBACK_OK_TYPE',
              parent_code: 'ATM',
              label_vi: 'Loại sẽ rollback',
              label_en: 'Will Rollback',
              sort: 50,
              active: true,
            },
            {
              code: 'WV_ROLLBACK_BAD_PARENT',
              parent_code: 'NON_EXISTENT_LINE',
              label_vi: 'Cha lỗi',
              label_en: 'Bad Parent',
              sort: 51,
              active: true,
            },
          ],
        });

      expect(res.status).toBe(422);
      expect(res.body).toMatchObject({ code: 'CATALOG_PARENT_INVALID' });

      const created = await testApp.db
        .select()
        .from(catalogs)
        .where(eq(catalogs.code, 'WV_ROLLBACK_OK_TYPE'));
      expect(created).toHaveLength(0);

      const audits = await getAuditRowsAfter(testApp.db, auditBefore, {
        entity: 'catalog',
        userId: catSettingsWriter.id,
      });
      expect(audits).toHaveLength(0);
    });

    describe.runIf(HAS_POSTGRES)('PostgreSQL real concurrency races (Catalog & Settings)', () => {
      it('catalog revoke-first (session revoked): PUT /catalog/:group blocks on session lock, rejects 401 with zero write/audit', async () => {
        const server = testApp.app.getHttpServer();
        const actor = await insertTestUser(testApp.db, { username: 'cat.race.sess.actor' });
        await assignRolesToUser(testApp.db, actor.id, ['CAT_SETTINGS_CUSTOM']);
        const fresh = await loginFresh(testApp.db, server, actor.username, actor.password);

        const auditBefore = await getMaxAuditId(testApp.db);

        const { res } = await runRevokeFirstRace({
          db: testApp.db,
          holdAndMutate: async (tx) => {
            await tx
              .select()
              .from(userSessions)
              .where(eq(userSessions.id, fresh.sessionId))
              .for('update');
            await tx
              .update(userSessions)
              .set({ revoked_at: new Date() })
              .where(eq(userSessions.id, fresh.sessionId));
          },
          sendRequest: () =>
            request(server)
              .put('/api/v1/catalog/OS')
              .set('Cookie', fresh.cookie)
              .set('X-CSRF-Token', fresh.csrfToken)
              .send({
                items: [
                  {
                    code: 'MUST_NOT_INSERT_CAT',
                    parent_code: null,
                    label_vi: 'Không được ghi',
                    label_en: 'Must Not Insert',
                    sort: 100,
                    active: true,
                  },
                ],
              }),
        });

        expect(res.status).toBe(401);
        expect(res.body).toMatchObject({ code: 'UNAUTHENTICATED' });

        const rows = await testApp.db
          .select()
          .from(catalogs)
          .where(eq(catalogs.code, 'MUST_NOT_INSERT_CAT'));
        expect(rows).toHaveLength(0);

        const audits = await getAuditRowsAfter(testApp.db, auditBefore, {
          entity: 'catalog',
          userId: actor.id,
        });
        expect(audits).toHaveLength(0);
      });

      it('catalog writer-first (PUT /catalog/:group vs PUT /roles/:id): role update waits for writer, follow-up gets 403', async () => {
        const server = testApp.app.getHttpServer();
        const role = await createCustomRole(testApp.db, {
          code: 'CAT_WF_ROLE',
          nameVi: 'Vai trò danh mục',
          nameEn: 'Catalog Role',
          permissions: ['catalog.manage'],
        });
        const actor = await insertTestUser(testApp.db, { username: 'cat.wf.actor' });
        await assignRolesToUser(testApp.db, actor.id, [role.code]);
        const actorFresh = await loginFresh(testApp.db, server, actor.username, actor.password);
        const adminFresh = await loginFresh(
          testApp.db,
          server,
          adminUser.username,
          adminUser.password,
        );

        const { writeRes, revokeRes } = await runWriterFirstRace({
          db: testApp.db,
          holdBusinessLock: async (tx) => {
            await tx.select().from(catalogs).where(eq(catalogs.group, 'OS')).for('update');
          },
          sendWrite: () =>
            request(server)
              .put('/api/v1/catalog/OS')
              .set('Cookie', actorFresh.cookie)
              .set('X-CSRF-Token', actorFresh.csrfToken)
              .send({
                items: [
                  {
                    code: 'WF_CAT_ADDED',
                    parent_code: null,
                    label_vi: 'Đã thêm',
                    label_en: 'Added',
                    sort: 101,
                    active: true,
                  },
                ],
              }),
          sendRevoke: () =>
            request(server)
              .put(`/api/v1/roles/${role.id}`)
              .set('Cookie', adminFresh.cookie)
              .set('X-CSRF-Token', adminFresh.csrfToken)
              .send({
                name_vi: 'Vai trò danh mục',
                name_en: 'Catalog Role',
                permissions: ['customer.view'],
              }),
        });

        expect(writeRes.status).toBe(200);
        expect(revokeRes.status).toBe(200);

        const followUp = await request(server)
          .put('/api/v1/catalog/OS')
          .set('Cookie', actorFresh.cookie)
          .set('X-CSRF-Token', actorFresh.csrfToken)
          .send({
            items: [
              {
                code: 'WF_CAT_SHOULD_FAIL',
                parent_code: null,
                label_vi: 'Lỗi',
                label_en: 'Fail',
                sort: 102,
                active: true,
              },
            ],
          });
        expect(followUp.status).toBe(403);
      });

      it('settings revoke-first (user locked): PUT /settings with {} AND non-empty body block on user lock and reject 401', async () => {
        const server = testApp.app.getHttpServer();

        // Empty {}
        const actorEmpty = await insertTestUser(testApp.db, { username: 'set.race.empty.actor' });
        await assignRolesToUser(testApp.db, actorEmpty.id, ['CAT_SETTINGS_CUSTOM']);
        const freshEmpty = await loginFresh(
          testApp.db,
          server,
          actorEmpty.username,
          actorEmpty.password,
        );

        const { res: emptyRes } = await runRevokeFirstRace({
          db: testApp.db,
          holdAndMutate: async (tx) => {
            await tx.select().from(users).where(eq(users.id, actorEmpty.id)).for('update');
            await tx.update(users).set({ locked: true }).where(eq(users.id, actorEmpty.id));
          },
          sendRequest: () =>
            request(server)
              .put('/api/v1/settings')
              .set('Cookie', freshEmpty.cookie)
              .set('X-CSRF-Token', freshEmpty.csrfToken)
              .send({}),
        });
        expect(emptyRes.status).toBe(401);
        expect(emptyRes.body).toMatchObject({ code: 'UNAUTHENTICATED' });

        // Non-empty body
        const actorVal = await insertTestUser(testApp.db, { username: 'set.race.val.actor' });
        await assignRolesToUser(testApp.db, actorVal.id, ['CAT_SETTINGS_CUSTOM']);
        const freshVal = await loginFresh(testApp.db, server, actorVal.username, actorVal.password);

        const auditBefore = await getMaxAuditId(testApp.db);
        const { res: valRes } = await runRevokeFirstRace({
          db: testApp.db,
          holdAndMutate: async (tx) => {
            await tx.select().from(users).where(eq(users.id, actorVal.id)).for('update');
            await tx.update(users).set({ locked: true }).where(eq(users.id, actorVal.id));
          },
          sendRequest: () =>
            request(server)
              .put('/api/v1/settings')
              .set('Cookie', freshVal.cookie)
              .set('X-CSRF-Token', freshVal.csrfToken)
              .send({ 'auth.lockout_minutes': 29 }),
        });

        expect(valRes.status).toBe(401);
        const audits = await getAuditRowsAfter(testApp.db, auditBefore, {
          entity: 'system_setting',
          entityId: 'auth.lockout_minutes',
          userId: actorVal.id,
        });
        expect(audits).toHaveLength(0);
      });

      it('settings writer-first (PUT /settings vs PUT /roles/:id): role update waits for writer, follow-up gets 403', async () => {
        const server = testApp.app.getHttpServer();
        const role = await createCustomRole(testApp.db, {
          code: 'SET_WF_ROLE',
          nameVi: 'Vai trò cấu hình hệ thống',
          nameEn: 'System Settings Role',
          permissions: ['settings.manage'],
        });
        const actor = await insertTestUser(testApp.db, { username: 'set.wf.actor' });
        await assignRolesToUser(testApp.db, actor.id, [role.code]);
        const actorFresh = await loginFresh(testApp.db, server, actor.username, actor.password);
        const adminFresh = await loginFresh(
          testApp.db,
          server,
          adminUser.username,
          adminUser.password,
        );

        // Ensure auth.max_failed_logins row exists before locking it FOR UPDATE
        const seedRes = await request(server)
          .put('/api/v1/settings')
          .set('Cookie', adminFresh.cookie)
          .set('X-CSRF-Token', adminFresh.csrfToken)
          .send({ 'auth.max_failed_logins': 5 });
        expect(seedRes.status).toBe(200);

        const { writeRes, revokeRes } = await runWriterFirstRace({
          db: testApp.db,
          holdBusinessLock: async (tx) => {
            await tx
              .select()
              .from(systemSettings)
              .where(eq(systemSettings.key, 'auth.max_failed_logins'))
              .for('update');
          },
          sendWrite: () =>
            request(server)
              .put('/api/v1/settings')
              .set('Cookie', actorFresh.cookie)
              .set('X-CSRF-Token', actorFresh.csrfToken)
              .send({ 'auth.max_failed_logins': 7 }),
          sendRevoke: () =>
            request(server)
              .put(`/api/v1/roles/${role.id}`)
              .set('Cookie', adminFresh.cookie)
              .set('X-CSRF-Token', adminFresh.csrfToken)
              .send({
                name_vi: 'Vai trò cấu hình hệ thống',
                name_en: 'System Settings Role',
                permissions: ['customer.view'],
              }),
        });

        expect(writeRes.status).toBe(200);
        expect(revokeRes.status).toBe(200);

        const followUp = await request(server)
          .put('/api/v1/settings')
          .set('Cookie', actorFresh.cookie)
          .set('X-CSRF-Token', actorFresh.csrfToken)
          .send({});
        expect(followUp.status).toBe(403);
      });
    });

    describe.runIf(HAS_POSTGRES)(
      'PostgreSQL 429 RATE_LIMITED (LOCK_TIMEOUT) on verification & business locks',
      () => {
        let timeoutApp: TestApp;
        let timeoutAdmin: LoggedInTestUser;
        let timeoutCustId: number;
        let timeoutStationName: string;
        let timeoutCustName: string;
        let timeoutEqId: number;

        beforeAll(async () => {
          timeoutApp = await createTestApp({
            env: { ADMIN_LOCK_TIMEOUT_MS: '200' },
          });
          const server = timeoutApp.app.getHttpServer();

          const st = await insertTestStation(timeoutApp.db, { name: 'HN 429 WV', type: 'OPT' });
          timeoutStationName = st.name;

          timeoutAdmin = await createAndLoginUser(timeoutApp.db, server, {
            username: 'wv.timeout.admin',
            all_stations: true,
            roleCodes: ['ADMIN'],
          });
          await assignStationsToUser(timeoutApp.db, timeoutAdmin.id, [st.id]);

          const cust = await insertTestCustomer(timeoutApp.db, { name: 'Timeout WV Bank' });
          timeoutCustId = cust.id;
          timeoutCustName = cust.name;

          const eqRes = await request(server)
            .post('/api/v1/equipment')
            .set('Cookie', timeoutAdmin.cookie)
            .set('X-CSRF-Token', timeoutAdmin.csrfToken)
            .send({
              serial_no: 'SN-429-WV-EQ',
              equipment_type: 'I60XL',
              customer_id: timeoutCustId,
              station_id: st.id,
              equipment_status: 'IN_USE',
            });
          expect(eqRes.status).toBe(201);
          timeoutEqId = (eqRes.body as { id: number }).id;
        });

        afterAll(async () => {
          await timeoutApp.close();
        });

        it('returns 429 RATE_LIMITED (LOCK_TIMEOUT) when verification lock on "user" times out', async () => {
          const server = timeoutApp.app.getHttpServer();
          const fresh = await loginFresh(
            timeoutApp.db,
            server,
            timeoutAdmin.username,
            timeoutAdmin.password,
          );
          const auditBefore = await getMaxAuditId(timeoutApp.db);

          const lockAcquired = Promise.withResolvers<number>();
          let blockerReleasedAt = 0;

          const blockerPromise = timeoutApp.db.transaction(async (tx) => {
            const pid = await getBackendPid(tx);
            await tx.select().from(users).where(eq(users.id, timeoutAdmin.id)).for('update');
            lockAcquired.resolve(pid);
            await new Promise<void>((resolve) => setTimeout(resolve, BLOCKER_HOLD_MS));
            blockerReleasedAt = Date.now();
          });

          const blockerPid = await lockAcquired.promise;
          let reqDone = false;
          const waiterPromise = waitForRowLockWaiter(timeoutApp.db, blockerPid, () => reqDone);
          const reqPromise = Promise.resolve(
            request(server)
              .put('/api/v1/settings')
              .set('Cookie', fresh.cookie)
              .set('X-CSRF-Token', fresh.csrfToken)
              .send({ 'auth.max_failed_logins': 8 }),
          ).then((r) => {
            reqDone = true;
            return { res: r, responseAt: Date.now() };
          });

          const [waiter, { res, responseAt }] = await Promise.all([waiterPromise, reqPromise]);
          await blockerPromise;

          expect(waiter).not.toBeNull();
          expect(res.status).toBe(429);
          expect(res.body).toMatchObject({
            code: 'RATE_LIMITED',
            details: { reason: 'LOCK_TIMEOUT' },
          });
          expect(responseAt).toBeLessThan(blockerReleasedAt);
          expect(responseAt - waiter!.observedAt).toBeLessThan(MAX_WAIT_TIMEOUT_BUDGET_MS);

          const audits = await getAuditRowsAfter(timeoutApp.db, auditBefore, {
            entity: 'system_setting',
            userId: timeoutAdmin.id,
          });
          expect(audits).toHaveLength(0);
        });

        it('returns 429 RATE_LIMITED (LOCK_TIMEOUT) when business row lock times out on PUT /customers/:id and real Excel import', async () => {
          const server = timeoutApp.app.getHttpServer();
          const fresh = await loginFresh(
            timeoutApp.db,
            server,
            timeoutAdmin.username,
            timeoutAdmin.password,
          );

          // Part A: PUT /customers/:id blocked on customer row lock
          const lockCust = Promise.withResolvers<number>();
          let custReleasedAt = 0;
          const custBlocker = timeoutApp.db.transaction(async (tx) => {
            const pid = await getBackendPid(tx);
            await tx.select().from(customers).where(eq(customers.id, timeoutCustId)).for('update');
            lockCust.resolve(pid);
            await new Promise<void>((resolve) => setTimeout(resolve, BLOCKER_HOLD_MS));
            custReleasedAt = Date.now();
          });

          const custBlockerPid = await lockCust.promise;
          let custReqDone = false;
          const custWaiterPromise = waitForRowLockWaiter(
            timeoutApp.db,
            custBlockerPid,
            () => custReqDone,
          );
          const custReqPromise = Promise.resolve(
            request(server)
              .put(`/api/v1/customers/${timeoutCustId}`)
              .set('Cookie', fresh.cookie)
              .set('X-CSRF-Token', fresh.csrfToken)
              .send({ name: 'Should Timeout', register_address: '1 St', active: true }),
          ).then((r) => {
            custReqDone = true;
            return { res: r, responseAt: Date.now() };
          });

          const [custWaiter, custOutcome] = await Promise.all([custWaiterPromise, custReqPromise]);
          await custBlocker;

          expect(custWaiter).not.toBeNull();
          expect(custOutcome.res.status).toBe(429);
          expect(custOutcome.res.body).toMatchObject({
            code: 'RATE_LIMITED',
            details: { reason: 'LOCK_TIMEOUT' },
          });
          expect(custOutcome.responseAt).toBeLessThan(custReleasedAt);
          expect(custOutcome.responseAt - custWaiter!.observedAt).toBeLessThan(
            MAX_WAIT_TIMEOUT_BUDGET_MS,
          );

          // Part B: POST /equipment/import (dry_run=false) blocked on equipment row lock -> 429 LOCK_TIMEOUT
          // (distinct from import concurrency-slot 429 which has no details.reason === 'LOCK_TIMEOUT')
          const impBuf = await writeXlsxFile([
            [
              { value: 'Số seri (S/N)', type: String },
              { value: 'Loại thiết bị', type: String },
              { value: 'Khách hàng', type: String },
              { value: 'Trạm dịch vụ', type: String },
            ],
            [
              { value: 'SN-429-WV-EQ', type: String, format: '@' },
              { value: 'I60XL', type: String },
              { value: timeoutCustName, type: String },
              { value: timeoutStationName, type: String },
            ],
          ]).toBuffer();

          const lockEq = Promise.withResolvers<number>();
          let eqReleasedAt = 0;
          const eqBlocker = timeoutApp.db.transaction(async (tx) => {
            const pid = await getBackendPid(tx);
            await tx.select().from(equipment).where(eq(equipment.id, timeoutEqId)).for('update');
            lockEq.resolve(pid);
            await new Promise<void>((resolve) => setTimeout(resolve, BLOCKER_HOLD_MS));
            eqReleasedAt = Date.now();
          });

          const eqBlockerPid = await lockEq.promise;
          let eqReqDone = false;
          const eqWaiterPromise = waitForRowLockWaiter(
            timeoutApp.db,
            eqBlockerPid,
            () => eqReqDone,
          );
          const eqReqPromise = Promise.resolve(
            request(server)
              .post('/api/v1/equipment/import')
              .set('Cookie', fresh.cookie)
              .set('X-CSRF-Token', fresh.csrfToken)
              .field('mode', 'ALL_OR_NOTHING')
              .field('dry_run', 'false')
              .attach('file', impBuf, 'timeout-eq.xlsx'),
          ).then((r) => {
            eqReqDone = true;
            return { res: r, responseAt: Date.now() };
          });

          const [eqWaiter, eqOutcome] = await Promise.all([eqWaiterPromise, eqReqPromise]);
          await eqBlocker;

          expect(eqWaiter).not.toBeNull();
          expect(eqOutcome.res.status).toBe(429);
          expect(eqOutcome.res.body).toMatchObject({
            code: 'RATE_LIMITED',
            details: { reason: 'LOCK_TIMEOUT' },
          });
          expect(eqOutcome.responseAt).toBeLessThan(eqReleasedAt);
          expect(eqOutcome.responseAt - eqWaiter!.observedAt).toBeLessThan(
            MAX_WAIT_TIMEOUT_BUDGET_MS,
          );
        });
      },
    );
  },
);
