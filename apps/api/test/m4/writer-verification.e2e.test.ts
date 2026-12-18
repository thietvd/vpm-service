import { and, eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADVISORY_LOCKS, acquireAdvisoryXactLock } from '../../src/db/pg-utils.js';
import { rolePermissions, roles, userSessions } from '../../src/modules/m1-platform/schema.js';
import { slaConfigs, slaLevels, workCalendars } from '../../src/modules/m4-sla-config/schema.js';
import {
  assignRolesToUser,
  createAndLoginUser,
  insertTestCustomer,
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
  getMaxAuditId,
  loginFresh,
  runRevokeFirstRace,
  runWriterFirstRace,
} from '../helpers/writer-verification.js';

describe('M4 SLA & Calendar Writer Caller Verification (e2e)', { timeout: 25_000 }, () => {
  let testApp: TestApp;
  let adminUser: LoggedInTestUser;
  let m4Writer: LoggedInTestUser;
  let m4Writer2: LoggedInTestUser;
  let customerId: number;

  beforeAll(async () => {
    testApp = await createTestApp();
    const server = testApp.app.getHttpServer();

    adminUser = await createAndLoginUser(testApp.db, server, {
      username: 'm4.wv.admin',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });

    const role = await createCustomRole(testApp.db, {
      code: 'M4_WRITER_CUSTOM',
      permissions: ['sla.manage'],
    });

    m4Writer = await createAndLoginUser(testApp.db, server, {
      username: 'm4.wv.writer1',
      roleCodes: [role.code],
    });
    m4Writer2 = await createAndLoginUser(testApp.db, server, {
      username: 'm4.wv.writer2',
      roleCodes: [role.code],
    });

    const cust = await insertTestCustomer(testApp.db, { name: 'M4 WV Bank' });
    customerId = cust.id;
  });

  afterAll(async () => {
    await testApp.close();
  });

  it('runs verifyWriterInTx BEFORE M4 advisory/row locks on all 6 M4 write endpoints', async () => {
    const server = testApp.app.getHttpServer();

    // 1. POST /sla/levels
    let levelId = 0;
    const postLvlSql = await captureTxSql(testApp.db, async () => {
      const res = await request(server)
        .post('/api/v1/sla/levels')
        .set('Cookie', m4Writer.cookie)
        .set('X-CSRF-Token', m4Writer.csrfToken)
        .send({ name: 'WV Level 1' });
      expect(res.status).toBe(201);
      levelId = (res.body as { id: number }).id;
    });
    expectWriterVerificationSql(postLvlSql, { beforeSql: /insert\s+into\s+"sla_level"/i });

    // 2. PUT /sla/levels/:id (verify BEFORE sla_level FOR UPDATE)
    const putLvlSql = await captureTxSql(testApp.db, async () => {
      const res = await request(server)
        .put(`/api/v1/sla/levels/${levelId}`)
        .set('Cookie', m4Writer.cookie)
        .set('X-CSRF-Token', m4Writer.csrfToken)
        .send({ name: 'WV Level 1 Updated' });
      expect(res.status).toBe(200);
    });
    expectWriterVerificationSql(putLvlSql, {
      beforeSql: /from\s+"sla_level"[\s\S]*for\s+update/i,
    });

    // 3. POST /sla/calendars (verify BEFORE M4_CALENDAR_SCOPE_NS advisory lock)
    let calId = 0;
    const postCalSql = await captureTxSql(testApp.db, async () => {
      const res = await request(server)
        .post('/api/v1/sla/calendars')
        .set('Cookie', m4Writer.cookie)
        .set('X-CSRF-Token', m4Writer.csrfToken)
        .send({
          customer_id: customerId,
          station_id: null,
          weekday_start: '08:00',
          weekday_end: '17:00',
          saturday_start: null,
          saturday_end: null,
          sunday_start: null,
          sunday_end: null,
          holidays: [],
        });
      expect(res.status).toBe(201);
      calId = (res.body as { id: number }).id;
    });
    expectWriterVerificationSql(postCalSql, { beforeSql: /pg_advisory_xact_lock/i });

    // 4. PUT /sla/calendars/:id (verify BEFORE M4_CALENDAR_SCOPE_NS advisory lock)
    const putCalSql = await captureTxSql(testApp.db, async () => {
      const res = await request(server)
        .put(`/api/v1/sla/calendars/${calId}`)
        .set('Cookie', m4Writer.cookie)
        .set('X-CSRF-Token', m4Writer.csrfToken)
        .send({
          weekday_start: '08:30',
          weekday_end: '17:30',
          saturday_start: null,
          saturday_end: null,
          sunday_start: null,
          sunday_end: null,
          base_version: 1,
        });
      expect(res.status).toBe(200);
    });
    expectWriterVerificationSql(putCalSql, { beforeSql: /pg_advisory_xact_lock/i });

    // 5. PUT /sla/holidays (verify BEFORE M4_CALENDAR_SCOPE_NS advisory lock)
    const putHolSql = await captureTxSql(testApp.db, async () => {
      const res = await request(server)
        .put('/api/v1/sla/holidays')
        .set('Cookie', m4Writer.cookie)
        .set('X-CSRF-Token', m4Writer.csrfToken)
        .send({
          calendar_id: calId,
          base_version: 2,
          holidays: [{ date: '2026-09-02', name: 'Quốc khánh' }],
        });
      expect(res.status).toBe(200);
    });
    expectWriterVerificationSql(putHolSql, { beforeSql: /pg_advisory_xact_lock/i });

    // 6. PUT /customers/:id/sla-config (verify BEFORE M4_SLA_CONFIG_NS advisory lock)
    const putCfgSql = await captureTxSql(testApp.db, async () => {
      const res = await request(server)
        .put(`/api/v1/customers/${customerId}/sla-config`)
        .set('Cookie', m4Writer.cookie)
        .set('X-CSRF-Token', m4Writer.csrfToken)
        .send({
          feedback_threshold_minutes: 30,
          early_arrival_warn_minutes: 120,
          subtract_pause: false,
          running_hours_per_day: 12,
          base_version: null,
        });
      expect(res.status).toBe(200);
    });
    expectWriterVerificationSql(putCfgSql, { beforeSql: /pg_advisory_xact_lock/i });
  });

  it('handles concurrent M4 writes from TWO DIFFERENT sessions cleanly (one 200/201, one 409)', async () => {
    const server = testApp.app.getHttpServer();
    const cust = await insertTestCustomer(testApp.db, { name: 'M4 TwoSession Bank' });

    // Calendars POST
    const calPayload = {
      customer_id: cust.id,
      station_id: null,
      weekday_start: '08:00',
      weekday_end: '17:00',
      saturday_start: null,
      saturday_end: null,
      sunday_start: null,
      sunday_end: null,
      holidays: [],
    };
    const [calA, calB] = await Promise.all([
      request(server)
        .post('/api/v1/sla/calendars')
        .set('Cookie', m4Writer.cookie)
        .set('X-CSRF-Token', m4Writer.csrfToken)
        .send(calPayload),
      request(server)
        .post('/api/v1/sla/calendars')
        .set('Cookie', m4Writer2.cookie)
        .set('X-CSRF-Token', m4Writer2.csrfToken)
        .send(calPayload),
    ]);
    expect([calA.status, calB.status].sort((a, b) => a - b)).toEqual([201, 409]);

    // SLA config PUT
    const [cfgA, cfgB] = await Promise.all([
      request(server)
        .put(`/api/v1/customers/${cust.id}/sla-config`)
        .set('Cookie', m4Writer.cookie)
        .set('X-CSRF-Token', m4Writer.csrfToken)
        .send({
          feedback_threshold_minutes: 25,
          early_arrival_warn_minutes: 120,
          subtract_pause: false,
          running_hours_per_day: 12,
          base_version: null,
        }),
      request(server)
        .put(`/api/v1/customers/${cust.id}/sla-config`)
        .set('Cookie', m4Writer2.cookie)
        .set('X-CSRF-Token', m4Writer2.csrfToken)
        .send({
          feedback_threshold_minutes: 35,
          early_arrival_warn_minutes: 120,
          subtract_pause: true,
          running_hours_per_day: 14,
          base_version: null,
        }),
    ]);
    expect([cfgA.status, cfgB.status].sort((a, b) => a - b)).toEqual([200, 409]);

    // SLA level commitment PUT
    const lvlRes = await request(server)
      .post('/api/v1/sla/levels')
      .set('Cookie', m4Writer.cookie)
      .set('X-CSRF-Token', m4Writer.csrfToken)
      .send({ name: 'M4 TwoSession Level' });
    expect(lvlRes.status).toBe(201);
    const lvlId = (lvlRes.body as { id: number }).id;

    const [lvlA, lvlB] = await Promise.all([
      request(server)
        .put(`/api/v1/sla/levels/${lvlId}`)
        .set('Cookie', m4Writer.cookie)
        .set('X-CSRF-Token', m4Writer.csrfToken)
        .send({
          commitments: [
            {
              with_part: false,
              response_hours: 4,
              handling_hours: 4,
              tat_hours: 8,
              early_arrival_warn_minutes: null,
              base_version: null,
            },
          ],
        }),
      request(server)
        .put(`/api/v1/sla/levels/${lvlId}`)
        .set('Cookie', m4Writer2.cookie)
        .set('X-CSRF-Token', m4Writer2.csrfToken)
        .send({
          commitments: [
            {
              with_part: false,
              response_hours: 6,
              handling_hours: 6,
              tat_hours: 12,
              early_arrival_warn_minutes: null,
              base_version: null,
            },
          ],
        }),
    ]);
    expect([lvlA.status, lvlB.status].sort((a, b) => a - b)).toEqual([200, 409]);
  });

  describe.runIf(HAS_POSTGRES)('PostgreSQL real concurrency races (M4)', () => {
    it('revoke-first (role permission removed): PUT /customers/:id/sla-config blocks on role lock, rejects 403 with zero version/audit', async () => {
      const server = testApp.app.getHttpServer();
      const cust = await insertTestCustomer(testApp.db, { name: 'M4 Race Role Bank' });
      const role = await createCustomRole(testApp.db, {
        code: 'M4_RACE_ROLE_REVOKE',
        permissions: ['sla.manage'],
      });
      const actor = await insertTestUser(testApp.db, { username: 'm4.race.role.actor' });
      await assignRolesToUser(testApp.db, actor.id, [role.code]);
      const fresh = await loginFresh(testApp.db, server, actor.username, actor.password);

      const auditBefore = await getMaxAuditId(testApp.db);

      const { res } = await runRevokeFirstRace({
        db: testApp.db,
        holdAndMutate: async (tx) => {
          await tx.update(roles).set({ updated_at: new Date() }).where(eq(roles.id, role.id));
          await tx
            .delete(rolePermissions)
            .where(
              and(
                eq(rolePermissions.role_id, role.id),
                eq(rolePermissions.permission, 'sla.manage'),
              ),
            );
        },
        sendRequest: () =>
          request(server)
            .put(`/api/v1/customers/${cust.id}/sla-config`)
            .set('Cookie', fresh.cookie)
            .set('X-CSRF-Token', fresh.csrfToken)
            .send({
              feedback_threshold_minutes: 40,
              early_arrival_warn_minutes: 120,
              subtract_pause: false,
              running_hours_per_day: 12,
              base_version: null,
            }),
      });

      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ code: 'FORBIDDEN' });

      const rows = await testApp.db
        .select()
        .from(slaConfigs)
        .where(eq(slaConfigs.customer_id, cust.id));
      expect(rows).toHaveLength(0);

      const audits = await getAuditRowsAfter(testApp.db, auditBefore, {
        entity: 'sla_config',
        entityId: String(cust.id),
        userId: actor.id,
      });
      expect(audits).toHaveLength(0);
    });

    it('revoke-first (session revoked): PUT /sla/calendars/:id blocks on session lock, rejects 401 with zero new version/audit', async () => {
      const server = testApp.app.getHttpServer();
      const cust = await insertTestCustomer(testApp.db, { name: 'M4 Race Session Bank' });
      const calRes = await request(server)
        .post('/api/v1/sla/calendars')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          customer_id: cust.id,
          station_id: null,
          weekday_start: '08:00',
          weekday_end: '17:00',
          saturday_start: null,
          saturday_end: null,
          sunday_start: null,
          sunday_end: null,
          holidays: [],
        });
      expect(calRes.status).toBe(201);
      const calId = (calRes.body as { id: number }).id;

      const actor = await insertTestUser(testApp.db, { username: 'm4.race.sess.actor' });
      await assignRolesToUser(testApp.db, actor.id, ['M4_WRITER_CUSTOM']);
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
            .put(`/api/v1/sla/calendars/${calId}`)
            .set('Cookie', fresh.cookie)
            .set('X-CSRF-Token', fresh.csrfToken)
            .send({
              weekday_start: '09:00',
              weekday_end: '18:00',
              saturday_start: null,
              saturday_end: null,
              sunday_start: null,
              sunday_end: null,
              base_version: 1,
            }),
      });

      expect(res.status).toBe(401);
      expect(res.body).toMatchObject({ code: 'UNAUTHENTICATED' });

      const cals = await testApp.db
        .select()
        .from(workCalendars)
        .where(eq(workCalendars.customer_id, cust.id));
      expect(cals).toHaveLength(1);

      const audits = await getAuditRowsAfter(testApp.db, auditBefore, {
        entity: 'work_calendar',
        userId: actor.id,
      });
      expect(audits).toHaveLength(0);
    });

    it('writer-first (PUT /sla/levels/:id vs PUT /users/:id lock): lock waits for writer, follow-up gets 401', async () => {
      const server = testApp.app.getHttpServer();
      const lvlRes = await request(server)
        .post('/api/v1/sla/levels')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({ name: 'M4 WF Lock Level' });
      expect(lvlRes.status).toBe(201);
      const lvlId = (lvlRes.body as { id: number }).id;

      const actor = await insertTestUser(testApp.db, { username: 'm4.wf.lvl.actor' });
      await assignRolesToUser(testApp.db, actor.id, ['M4_WRITER_CUSTOM']);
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
          await tx.select().from(slaLevels).where(eq(slaLevels.id, lvlId)).for('update');
        },
        sendWrite: () =>
          request(server)
            .put(`/api/v1/sla/levels/${lvlId}`)
            .set('Cookie', actorFresh.cookie)
            .set('X-CSRF-Token', actorFresh.csrfToken)
            .send({ name: 'M4 WF Lock Level Done' }),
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
              role_codes: ['M4_WRITER_CUSTOM'],
              station_ids: [],
              all_stations: false,
              locked: true,
            }),
      });

      expect(writeRes.status).toBe(200);
      expect(revokeRes.status).toBe(200);

      const followUp = await request(server)
        .put(`/api/v1/sla/levels/${lvlId}`)
        .set('Cookie', actorFresh.cookie)
        .set('X-CSRF-Token', actorFresh.csrfToken)
        .send({ name: 'Should Fail' });
      expect(followUp.status).toBe(401);
    });

    it('writer-first (PUT /customers/:id/sla-config holding M4_SLA_CONFIG_NS vs PUT /roles/:id): role update waits for writer, follow-up gets 403', async () => {
      const server = testApp.app.getHttpServer();
      const cust = await insertTestCustomer(testApp.db, { name: 'M4 WF Advisory Bank' });
      const role = await createCustomRole(testApp.db, {
        code: 'M4_WF_ADV_ROLE',
        nameVi: 'Vai trò SLA advisory',
        nameEn: 'SLA Advisory Role',
        permissions: ['sla.manage'],
      });
      const actor = await insertTestUser(testApp.db, { username: 'm4.wf.adv.actor' });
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
          await acquireAdvisoryXactLock(tx, [ADVISORY_LOCKS.M4_SLA_CONFIG_NS, cust.id]);
        },
        sendWrite: () =>
          request(server)
            .put(`/api/v1/customers/${cust.id}/sla-config`)
            .set('Cookie', actorFresh.cookie)
            .set('X-CSRF-Token', actorFresh.csrfToken)
            .send({
              feedback_threshold_minutes: 45,
              early_arrival_warn_minutes: 120,
              subtract_pause: false,
              running_hours_per_day: 12,
              base_version: null,
            }),
        sendRevoke: () =>
          request(server)
            .put(`/api/v1/roles/${role.id}`)
            .set('Cookie', adminFresh.cookie)
            .set('X-CSRF-Token', adminFresh.csrfToken)
            .send({
              name_vi: 'Vai trò SLA advisory',
              name_en: 'SLA Advisory Role',
              permissions: ['customer.view'],
            }),
      });

      expect(writeRes.status).toBe(200);
      expect(revokeRes.status).toBe(200);

      const followUp = await request(server)
        .put(`/api/v1/customers/${cust.id}/sla-config`)
        .set('Cookie', actorFresh.cookie)
        .set('X-CSRF-Token', actorFresh.csrfToken)
        .send({
          feedback_threshold_minutes: 50,
          early_arrival_warn_minutes: 120,
          subtract_pause: false,
          running_hours_per_day: 12,
          base_version: 1,
        });
      expect(followUp.status).toBe(403);
    });
  });
});
