import { asc, eq } from 'drizzle-orm';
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
import { versionOf } from '../helpers/record-version.js';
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
  runLockTimeoutRace,
  runRevokeFirstRace,
  runWriterFirstRace,
} from '../helpers/writer-verification.js';

const BLOCKER_HOLD_AFTER_WAITER_MS = 2500;
const MAX_WAIT_TIMEOUT_BUDGET_MS = 1500;
const IMPORT_BLOCKER_HOLD_AFTER_WAITER_MS = 7000;
const IMPORT_WAITER_OBSERVE_TIMEOUT_MS = 8000;
// Lower bound only has to separate the import's own 5s lock_timeout from the 200ms
// ADMIN_LOCK_TIMEOUT_MS of this app. `observedAt` is taken in Node after the pg_locks probe,
// i.e. later than PostgreSQL's real wait start, so a tight bound (4500ms) can flake on slow CI.
const IMPORT_MIN_WAIT_TIMEOUT_MS = 2500;
const IMPORT_MAX_WAIT_TIMEOUT_BUDGET_MS = 6500;

describe(
  'M1 Catalog & Settings Writer Caller Verification + Lock Timeout (e2e)',
  { timeout: 40_000 },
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

    it('[regression] rolls back PUT /catalog/:group cleanly on mid-tx error (second item fails after first item updates)', async () => {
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

        const roleVersion = await versionOf(testApp.db, 'role', role.id);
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
                base_version: roleVersion,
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

        const settingsBeforeEmpty = await testApp.db
          .select({ key: systemSettings.key, value: systemSettings.value })
          .from(systemSettings)
          .orderBy(asc(systemSettings.key));
        const auditBeforeEmpty = await getMaxAuditId(testApp.db);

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

        const settingsAfterEmpty = await testApp.db
          .select({ key: systemSettings.key, value: systemSettings.value })
          .from(systemSettings)
          .orderBy(asc(systemSettings.key));
        expect(settingsAfterEmpty).toEqual(settingsBeforeEmpty);
        const emptyAudits = await getAuditRowsAfter(testApp.db, auditBeforeEmpty, {
          entity: 'system_setting',
          userId: actorEmpty.id,
        });
        expect(emptyAudits).toHaveLength(0);

        // Non-empty body
        const actorVal = await insertTestUser(testApp.db, { username: 'set.race.val.actor' });
        await assignRolesToUser(testApp.db, actorVal.id, ['CAT_SETTINGS_CUSTOM']);
        const freshVal = await loginFresh(testApp.db, server, actorVal.username, actorVal.password);

        const [lockoutBefore] = await testApp.db
          .select({ value: systemSettings.value })
          .from(systemSettings)
          .where(eq(systemSettings.key, 'auth.lockout_minutes'));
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
        const [lockoutAfter] = await testApp.db
          .select({ value: systemSettings.value })
          .from(systemSettings)
          .where(eq(systemSettings.key, 'auth.lockout_minutes'));
        expect(lockoutAfter?.value).toEqual(lockoutBefore?.value);
        expect(lockoutAfter?.value).not.toBe(29);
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

        const roleVersion = await versionOf(testApp.db, 'role', role.id);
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
                base_version: roleVersion,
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
          const [settingBefore] = await timeoutApp.db
            .select({ value: systemSettings.value })
            .from(systemSettings)
            .where(eq(systemSettings.key, 'auth.max_failed_logins'));
          const auditBefore = await getMaxAuditId(timeoutApp.db);

          const { waiter, res, responseAt, blockerReleasedAt } = await runLockTimeoutRace({
            db: timeoutApp.db,
            holdAfterWaiterMs: BLOCKER_HOLD_AFTER_WAITER_MS,
            holdLock: async (tx) => {
              await tx.select().from(users).where(eq(users.id, timeoutAdmin.id)).for('update');
            },
            sendRequest: () =>
              request(server)
                .put('/api/v1/settings')
                .set('Cookie', fresh.cookie)
                .set('X-CSRF-Token', fresh.csrfToken)
                .send({ 'auth.max_failed_logins': 8 }),
          });

          expect(waiter).not.toBeNull();
          expect(res.status).toBe(429);
          expect(res.body).toMatchObject({
            code: 'RATE_LIMITED',
            details: { reason: 'LOCK_TIMEOUT' },
          });
          expect(responseAt).toBeLessThan(blockerReleasedAt);
          expect(responseAt - waiter!.observedAt).toBeLessThan(MAX_WAIT_TIMEOUT_BUDGET_MS);

          const [settingAfter] = await timeoutApp.db
            .select({ value: systemSettings.value })
            .from(systemSettings)
            .where(eq(systemSettings.key, 'auth.max_failed_logins'));
          expect(settingAfter?.value).toEqual(settingBefore?.value);
          expect(settingAfter?.value).not.toBe(8);

          const audits = await getAuditRowsAfter(timeoutApp.db, auditBefore, {
            entity: 'system_setting',
            entityId: 'auth.max_failed_logins',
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

          // Part A: PUT /customers/:id blocked on customer row lock (uses ADMIN_LOCK_TIMEOUT_MS=200ms)
          const custAuditBefore = await getMaxAuditId(timeoutApp.db);
          const timeoutCustVersion = await versionOf(timeoutApp.db, 'customer', timeoutCustId);
          const custOutcome = await runLockTimeoutRace({
            db: timeoutApp.db,
            holdAfterWaiterMs: BLOCKER_HOLD_AFTER_WAITER_MS,
            holdLock: async (tx) => {
              await tx
                .select()
                .from(customers)
                .where(eq(customers.id, timeoutCustId))
                .for('update');
            },
            sendRequest: () =>
              request(server)
                .put(`/api/v1/customers/${timeoutCustId}`)
                .set('Cookie', fresh.cookie)
                .set('X-CSRF-Token', fresh.csrfToken)
                .send({
                  name: 'Should Timeout',
                  register_address: '1 St',
                  active: true,
                  base_version: timeoutCustVersion,
                }),
          });

          expect(custOutcome.waiter).not.toBeNull();
          expect(custOutcome.res.status).toBe(429);
          expect(custOutcome.res.body).toMatchObject({
            code: 'RATE_LIMITED',
            details: { reason: 'LOCK_TIMEOUT' },
          });
          expect(custOutcome.responseAt).toBeLessThan(custOutcome.blockerReleasedAt);
          expect(custOutcome.responseAt - custOutcome.waiter!.observedAt).toBeLessThan(
            MAX_WAIT_TIMEOUT_BUDGET_MS,
          );

          const [custAfter] = await timeoutApp.db
            .select()
            .from(customers)
            .where(eq(customers.id, timeoutCustId));
          expect(custAfter?.name).toBe(timeoutCustName);
          const custAudits = await getAuditRowsAfter(timeoutApp.db, custAuditBefore, {
            entity: 'customer',
            entityId: String(timeoutCustId),
            userId: timeoutAdmin.id,
          });
          expect(custAudits).toHaveLength(0);

          // Part B: POST /equipment/import (dry_run=false) sets SET LOCAL lock_timeout = '5s'
          // AFTER verifyWriterInTx, so business row lock times out at 5s -> 429 LOCK_TIMEOUT
          // (distinct from import concurrency-slot 429 which has no details.reason === 'LOCK_TIMEOUT')
          const impBuf = await writeXlsxFile([
            [
              { value: 'Số seri (S/N)', type: String },
              { value: 'Loại thiết bị', type: String },
              { value: 'Khách hàng', type: String },
              { value: 'Trạm dịch vụ', type: String },
              { value: 'Ghi chú', type: String },
            ],
            [
              { value: 'SN-429-WV-EQ', type: String, format: '@' },
              { value: 'I60XL', type: String },
              { value: timeoutCustName, type: String },
              { value: timeoutStationName, type: String },
              { value: 'Must Not Persist', type: String },
            ],
          ]).toBuffer();

          const eqAuditBefore = await getMaxAuditId(timeoutApp.db);
          const eqOutcome = await runLockTimeoutRace({
            db: timeoutApp.db,
            holdAfterWaiterMs: IMPORT_BLOCKER_HOLD_AFTER_WAITER_MS,
            waiterObserveTimeoutMs: IMPORT_WAITER_OBSERVE_TIMEOUT_MS,
            holdLock: async (tx) => {
              await tx.select().from(equipment).where(eq(equipment.id, timeoutEqId)).for('update');
            },
            sendRequest: () =>
              request(server)
                .post('/api/v1/equipment/import')
                .set('Cookie', fresh.cookie)
                .set('X-CSRF-Token', fresh.csrfToken)
                .field('mode', 'ALL_OR_NOTHING')
                .field('dry_run', 'false')
                .attach('file', impBuf, 'timeout-eq.xlsx'),
          });

          expect(eqOutcome.waiter).not.toBeNull();
          expect(eqOutcome.res.status).toBe(429);
          expect(eqOutcome.res.body).toMatchObject({
            code: 'RATE_LIMITED',
            details: { reason: 'LOCK_TIMEOUT' },
          });
          expect(eqOutcome.responseAt).toBeLessThan(eqOutcome.blockerReleasedAt);
          const importWaitedMs = eqOutcome.responseAt - eqOutcome.waiter!.observedAt;
          expect(importWaitedMs).toBeGreaterThanOrEqual(IMPORT_MIN_WAIT_TIMEOUT_MS);
          expect(importWaitedMs).toBeLessThan(IMPORT_MAX_WAIT_TIMEOUT_BUDGET_MS);

          const [eqAfter] = await timeoutApp.db
            .select()
            .from(equipment)
            .where(eq(equipment.id, timeoutEqId));
          expect(eqAfter?.note).toBeNull();
          const eqAudits = await getAuditRowsAfter(timeoutApp.db, eqAuditBefore, {
            entity: 'equipment',
            entityId: String(timeoutEqId),
            userId: timeoutAdmin.id,
          });
          expect(eqAudits).toHaveLength(0);
        });
      },
    );
  },
);
