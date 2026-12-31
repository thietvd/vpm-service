import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';
import {
  ADVISORY_LOCKS,
  acquireAdvisoryXactLock,
  extractRows,
  setTransactionLockTimeout,
} from '../../src/db/pg-utils.js';
import {
  rolePermissions,
  roles,
  users,
  userSessions,
  userStations,
} from '../../src/modules/m1-platform/schema.js';
import {
  holidays,
  slaCommitments,
  slaConfigs,
  slaLevels,
  workCalendars,
} from '../../src/modules/m4-sla-config/schema.js';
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
  awaitWithTimeout,
  capturePerTxSql,
  captureTxSql,
  createCustomRole,
  expectWriterVerificationSql,
  getAuditRowsAfter,
  getBackendPid,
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
  let hnStationId: number;
  let customerId: number;

  beforeAll(async () => {
    testApp = await createTestApp();
    const server = testApp.app.getHttpServer();

    const hn = await insertTestStation(testApp.db, { name: 'HN M4 WV', type: 'OPT' });
    hnStationId = hn.id;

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
      // Writes calendars without a station, which needs all stations (#298).
      all_stations: true,
      roleCodes: [role.code],
    });
    m4Writer2 = await createAndLoginUser(testApp.db, server, {
      username: 'm4.wv.writer2',
      all_stations: true,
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
    expectWriterVerificationSql(postCalSql, { beforeSql: /pg_advisory_xact_lock\(/i });

    // 4. PUT /sla/calendars/:id (verify BEFORE M4_CALENDAR_SCOPE_NS advisory lock)
    let latestCalId = 0;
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
      latestCalId = (res.body as { id: number }).id;
    });
    expectWriterVerificationSql(putCalSql, { beforeSql: /pg_advisory_xact_lock\(/i });

    // 5. PUT /sla/holidays (verify BEFORE M4_CALENDAR_SCOPE_NS advisory lock)
    const putHolSql = await captureTxSql(testApp.db, async () => {
      const res = await request(server)
        .put('/api/v1/sla/holidays')
        .set('Cookie', m4Writer.cookie)
        .set('X-CSRF-Token', m4Writer.csrfToken)
        .send({
          calendar_id: latestCalId,
          base_version: 2,
          holidays: [{ date: '2026-09-02', name: 'Quốc khánh' }],
        });
      expect(res.status).toBe(200);
    });
    expectWriterVerificationSql(putHolSql, { beforeSql: /pg_advisory_xact_lock\(/i });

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
    expectWriterVerificationSql(putCfgSql, { beforeSql: /pg_advisory_xact_lock\(/i });
  });

  it('handles concurrent M4 writes from TWO DIFFERENT sessions cleanly (one 200/201, one 409) and verifies caller BEFORE M4 lock in each session', async () => {
    const server = testApp.app.getHttpServer();
    const cust = await insertTestCustomer(testApp.db, { name: 'M4 TwoSession Bank' });

    // Calendars POST: both sessions must run verifyWriterInTx BEFORE M4_CALENDAR_SCOPE_NS advisory lock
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
    let calStatuses: number[] = [];
    const calTraces = await capturePerTxSql(testApp.db, async () => {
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
      calStatuses = [calA.status, calB.status].sort((a, b) => a - b);
    });
    expect(calStatuses).toEqual([201, 409]);
    const calWriteTraces = calTraces.filter((t) =>
      t.queries.some((q) => /pg_advisory_xact_lock\(/i.test(q)),
    );
    expect(calWriteTraces).toHaveLength(2);
    for (const trace of calWriteTraces) {
      expectWriterVerificationSql(trace, { beforeSql: /pg_advisory_xact_lock\(/i });
    }

    // SLA config PUT: both sessions must run verifyWriterInTx BEFORE M4_SLA_CONFIG_NS advisory lock
    let cfgStatuses: number[] = [];
    const cfgTraces = await capturePerTxSql(testApp.db, async () => {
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
      cfgStatuses = [cfgA.status, cfgB.status].sort((a, b) => a - b);
    });
    expect(cfgStatuses).toEqual([200, 409]);
    const cfgWriteTraces = cfgTraces.filter((t) =>
      t.queries.some((q) => /pg_advisory_xact_lock\(/i.test(q)),
    );
    expect(cfgWriteTraces).toHaveLength(2);
    for (const trace of cfgWriteTraces) {
      expectWriterVerificationSql(trace, { beforeSql: /pg_advisory_xact_lock\(/i });
    }

    // SLA level commitment PUT: both sessions must run verifyWriterInTx BEFORE sla_level FOR UPDATE
    const lvlRes = await request(server)
      .post('/api/v1/sla/levels')
      .set('Cookie', m4Writer.cookie)
      .set('X-CSRF-Token', m4Writer.csrfToken)
      .send({ name: 'M4 TwoSession Level' });
    expect(lvlRes.status).toBe(201);
    const lvlId = (lvlRes.body as { id: number }).id;

    let lvlStatuses: number[] = [];
    const lvlTraces = await capturePerTxSql(testApp.db, async () => {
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
      lvlStatuses = [lvlA.status, lvlB.status].sort((a, b) => a - b);
    });
    expect(lvlStatuses).toEqual([200, 409]);
    const lvlWriteTraces = lvlTraces.filter((t) =>
      t.queries.some((q) => /from\s+"sla_level"[\s\S]*for\s+update/i.test(q)),
    );
    expect(lvlWriteTraces).toHaveLength(2);
    for (const trace of lvlWriteTraces) {
      expectWriterVerificationSql(trace, {
        beforeSql: /from\s+"sla_level"[\s\S]*for\s+update/i,
      });
    }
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

    it.each(['POST /sla/calendars', 'PUT /sla/calendars/:id', 'PUT /sla/holidays'] as const)(
      'T09-04: revoke-first (station removed): %s blocks on the user lock, then gets 404 with zero version/audit',
      async (route) => {
        const server = testApp.app.getHttpServer();
        const name = {
          'POST /sla/calendars': 'create',
          'PUT /sla/calendars/:id': 'hours',
          'PUT /sla/holidays': 'holidays',
        }[route];
        const station = await insertTestStation(testApp.db, { name: `M4 Race Station ${name}` });
        const hours = {
          weekday_start: '08:00',
          weekday_end: '17:00',
          saturday_start: null,
          saturday_end: null,
          sunday_start: null,
          sunday_end: null,
        };
        let calId = 0;
        if (route !== 'POST /sla/calendars') {
          const calRes = await request(server)
            .post('/api/v1/sla/calendars')
            .set('Cookie', adminUser.cookie)
            .set('X-CSRF-Token', adminUser.csrfToken)
            .send({ ...hours, customer_id: null, station_id: station.id });
          expect(calRes.status).toBe(201);
          calId = (calRes.body as { id: number }).id;
        }

        const actor = await insertTestUser(testApp.db, { username: `m4.race.station.${name}` });
        await assignRolesToUser(testApp.db, actor.id, ['M4_WRITER_CUSTOM']);
        await assignStationsToUser(testApp.db, actor.id, [station.id]);
        const fresh = await loginFresh(testApp.db, server, actor.username, actor.password);

        const send = () => {
          const req =
            route === 'POST /sla/calendars'
              ? request(server).post('/api/v1/sla/calendars')
              : request(server).put(
                  route === 'PUT /sla/holidays'
                    ? '/api/v1/sla/holidays'
                    : `/api/v1/sla/calendars/${calId}`,
                );
          return req
            .set('Cookie', fresh.cookie)
            .set('X-CSRF-Token', fresh.csrfToken)
            .send(
              {
                'POST /sla/calendars': { ...hours, customer_id: null, station_id: station.id },
                'PUT /sla/calendars/:id': { ...hours, weekday_end: '18:00', base_version: 1 },
                'PUT /sla/holidays': {
                  calendar_id: calId,
                  holidays: [{ date: '2027-01-01', name: 'New Year' }],
                  base_version: 1,
                },
              }[route],
            );
        };

        const auditBefore = await getMaxAuditId(testApp.db);
        const { res } = await runRevokeFirstRace({
          db: testApp.db,
          holdAndMutate: async (tx) => {
            await tx.select().from(users).where(eq(users.id, actor.id)).for('update');
            await tx.delete(userStations).where(eq(userStations.user_id, actor.id));
          },
          sendRequest: send,
        });

        expect(res.status).toBe(404);
        expect(res.body).toEqual({
          code: 'NOT_FOUND',
          message:
            route === 'POST /sla/calendars' ? 'Station not found' : 'Work calendar not found',
        });

        const cals = await testApp.db
          .select({ id: workCalendars.id })
          .from(workCalendars)
          .where(eq(workCalendars.station_id, station.id));
        expect(cals).toEqual(route === 'POST /sla/calendars' ? [] : [{ id: calId }]);
        const added = await testApp.db
          .select({ id: holidays.id })
          .from(holidays)
          .innerJoin(workCalendars, eq(holidays.calendar_id, workCalendars.id))
          .where(eq(workCalendars.station_id, station.id));
        expect(added).toEqual([]);

        const audits = await getAuditRowsAfter(testApp.db, auditBefore, {
          entity: 'work_calendar',
          userId: actor.id,
        });
        expect(audits).toHaveLength(0);
      },
    );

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
      await assignStationsToUser(testApp.db, actor.id, [hnStationId]);
      const actorFresh = await loginFresh(testApp.db, server, actor.username, actor.password);
      const adminFresh = await loginFresh(
        testApp.db,
        server,
        adminUser.username,
        adminUser.password,
      );

      const actorVersion = await versionOf(testApp.db, 'user', actor.id);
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
              station_ids: [hnStationId],
              all_stations: false,
              locked: true,
              base_version: actorVersion,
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

      const roleVersion = await versionOf(testApp.db, 'role', role.id);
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
              base_version: roleVersion,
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

    function calendarScopeLockKey(custId: number | null, stId: number | null): number {
      const c = custId ?? 0;
      const s = stId ?? 0;
      return (Math.imul(c, 2654435761) ^ Math.imul(s, 2246822519)) | 0;
    }

    interface AuditProjection {
      entity_id: string;
      field: string | null;
      old_value: string | null;
      new_value: string | null;
      user_id: number | null;
    }

    function projectAudits(rows: ReadonlyArray<AuditProjection>): AuditProjection[] {
      return rows
        .map((r) => ({
          entity_id: r.entity_id,
          field: r.field,
          old_value: r.old_value,
          new_value: r.new_value,
          user_id: r.user_id,
        }))
        .sort((a, b) =>
          `${a.entity_id}|${a.field ?? ''}|${a.old_value ?? ''}|${a.new_value ?? ''}|${String(a.user_id ?? '')}`.localeCompare(
            `${b.entity_id}|${b.field ?? ''}|${b.old_value ?? ''}|${b.new_value ?? ''}|${String(b.user_id ?? '')}`,
          ),
        );
    }

    async function waitForTwoWaiters(
      blockerPid: number,
      isEarlyDone: () => boolean,
      timeoutMs: number,
    ): Promise<number[]> {
      const deadline = Date.now() + timeoutMs;
      const pollIntervalMs = 15;
      let observed: number[] = [];
      while (!isEarlyDone() && Date.now() < deadline) {
        const res = await testApp.db.execute<{ pid: number | string }>(sql`
          WITH RECURSIVE wait_chain(pid) AS (
            SELECT l.pid
            FROM pg_locks l
            JOIN pg_stat_activity a ON a.pid = l.pid
            WHERE NOT l.granted
              AND a.datname = current_database()
              AND l.pid <> ${blockerPid}
              AND ${blockerPid} = ANY(pg_blocking_pids(l.pid))
            UNION
            SELECT l.pid
            FROM pg_locks l
            JOIN pg_stat_activity a ON a.pid = l.pid
            JOIN wait_chain w ON w.pid = ANY(pg_blocking_pids(l.pid))
            WHERE NOT l.granted
              AND a.datname = current_database()
              AND l.pid <> ${blockerPid}
          )
          SELECT pid
          FROM wait_chain
          ORDER BY pid ASC
        `);
        observed = extractRows<{ pid: number | string }>(res).map((r) => Number(r.pid));
        if (observed.length >= 2) {
          return observed;
        }
        await new Promise<void>((resolve) => setTimeout(resolve, pollIntervalMs));
      }
      return observed;
    }

    /**
     * Holds the business lock in a dedicated transaction, fires two independent user sessions in
     * parallel, waits until pg_locks confirms BOTH requests are blocked on the same lock, then
     * releases the lock so the two transactions truly interleave.
     */
    async function runTwoSessionLockRace<TRes>(opts: {
      holdLock: (tx: TestApp['db']) => Promise<void>;
      sendFirst: () => PromiseLike<TRes>;
      sendSecond: () => PromiseLike<TRes>;
      timeoutMs?: number;
    }): Promise<{ resA: TRes; resB: TRes }> {
      const timeoutMs = opts.timeoutMs ?? 5000;
      const fallbackHoldMs = timeoutMs + 3000;
      const locked = Promise.withResolvers<number>();
      const releaseBlocker = Promise.withResolvers<void>();

      const blockerTx = testApp.db
        .transaction(async (tx) => {
          let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
          try {
            await setTransactionLockTimeout(tx, timeoutMs);
            const pid = await getBackendPid(tx);
            await opts.holdLock(tx);
            locked.resolve(pid);
            await Promise.race([
              releaseBlocker.promise,
              new Promise<void>((resolve) => {
                fallbackTimer = setTimeout(resolve, fallbackHoldMs);
              }),
            ]);
          } finally {
            if (fallbackTimer !== undefined) {
              clearTimeout(fallbackTimer);
            }
          }
        })
        .catch((err: unknown) => {
          locked.reject(err);
          throw err;
        });
      blockerTx.catch(() => undefined);

      let completedCount = 0;
      let reqAPromise: Promise<TRes> | null = null;
      let reqBPromise: Promise<TRes> | null = null;

      try {
        const blockerPid = await awaitWithTimeout(
          locked.promise,
          timeoutMs,
          'Two-session race blocker acquiring lock',
        );

        reqAPromise = Promise.resolve()
          .then(() => opts.sendFirst())
          .finally(() => {
            completedCount += 1;
          });
        reqBPromise = Promise.resolve()
          .then(() => opts.sendSecond())
          .finally(() => {
            completedCount += 1;
          });
        reqAPromise.catch(() => undefined);
        reqBPromise.catch(() => undefined);

        const waiters = await waitForTwoWaiters(blockerPid, () => completedCount > 0, timeoutMs);

        releaseBlocker.resolve();
        await blockerTx;
        const [resA, resB] = await Promise.all([reqAPromise, reqBPromise]);

        if (waiters.length < 2) {
          throw new Error(
            `Expected 2 concurrent sessions to block on business lock in pg_locks, observed ${waiters.length}`,
          );
        }

        return { resA, resB };
      } finally {
        completedCount = 2;
        releaseBlocker.resolve();
        await Promise.allSettled([
          blockerTx,
          ...(reqAPromise ? [reqAPromise] : []),
          ...(reqBPromise ? [reqBPromise] : []),
        ]);
      }
    }

    it.each(['customer_station', 'customer', 'station'] as const)(
      'T376-34: two independent sessions concurrently creating a %s calendar produce 201 and 409 CONFLICT with one winning row and audit',
      async (scopeKind) => {
        const server = testApp.app.getHttpServer();
        const sessionA = await loginFresh(testApp.db, server, m4Writer.username, m4Writer.password);
        const sessionB = await loginFresh(
          testApp.db,
          server,
          m4Writer2.username,
          m4Writer2.password,
        );

        const scopeCust =
          scopeKind === 'station'
            ? null
            : (await insertTestCustomer(testApp.db, { name: `T376-34 Bank ${scopeKind}` })).id;
        const scopeStation =
          scopeKind === 'customer'
            ? null
            : (await insertTestStation(testApp.db, { name: `T376-34 Station ${scopeKind}` })).id;

        const payloadA = {
          customer_id: scopeCust,
          station_id: scopeStation,
          weekday_start: '07:30',
          weekday_end: '16:30',
          saturday_start: '08:00',
          saturday_end: '12:00',
          sunday_start: null,
          sunday_end: null,
          effective_from: '2026-03-01T00:00:00+07:00',
          holidays: [{ date: '2028-01-01', name: 'Session A Holiday' }],
        };
        const payloadB = {
          customer_id: scopeCust,
          station_id: scopeStation,
          weekday_start: '09:00',
          weekday_end: '18:00',
          saturday_start: '09:30',
          saturday_end: '13:30',
          sunday_start: null,
          sunday_end: null,
          effective_from: '2026-04-01T00:00:00+07:00',
          holidays: [{ date: '2028-05-01', name: 'Session B Holiday' }],
        };

        const auditBefore = await getMaxAuditId(testApp.db);

        const { resA, resB } = await runTwoSessionLockRace({
          holdLock: async (tx) => {
            await acquireAdvisoryXactLock(tx, [
              ADVISORY_LOCKS.M4_CALENDAR_SCOPE_NS,
              calendarScopeLockKey(scopeCust, scopeStation),
            ]);
          },
          sendFirst: () =>
            request(server)
              .post('/api/v1/sla/calendars')
              .set('Cookie', sessionA.cookie)
              .set('X-CSRF-Token', sessionA.csrfToken)
              .send(payloadA),
          sendSecond: () =>
            request(server)
              .post('/api/v1/sla/calendars')
              .set('Cookie', sessionB.cookie)
              .set('X-CSRF-Token', sessionB.csrfToken)
              .send(payloadB),
        });

        expectSafeEqual(
          [resA.status, resB.status].sort((a, b) => a - b),
          [201, 409],
          'concurrent calendar create must return one 201 and one 409',
        );

        const aWon = resA.status === 201;
        const winnerRes = aWon ? resA : resB;
        const loserRes = aWon ? resB : resA;
        const winnerUser = aWon ? m4Writer : m4Writer2;
        const winnerPayload = aWon ? payloadA : payloadB;

        expectSafe(
          (loserRes.body as { code: string }).code === 'CONFLICT',
          'losing calendar create must return CONFLICT',
        );
        expectSafe(
          (loserRes.body as { details?: { field?: string } }).details?.field === 'scope',
          'losing calendar create must report conflict on scope',
        );

        const winnerCalId = (winnerRes.body as { id: number }).id;

        const dbRows = await testApp.db
          .select()
          .from(workCalendars)
          .where(
            and(
              scopeCust === null
                ? isNull(workCalendars.customer_id)
                : eq(workCalendars.customer_id, scopeCust),
              scopeStation === null
                ? isNull(workCalendars.station_id)
                : eq(workCalendars.station_id, scopeStation),
            ),
          );
        expect(dbRows).toHaveLength(1);
        const saved = dbRows[0]!;
        expectSafe(saved.id === winnerCalId, 'only winning calendar id must exist in DB');
        expectSafe(saved.version === 1, 'winning calendar must be version 1');
        expectSafe(
          saved.weekday_start === winnerPayload.weekday_start &&
            saved.weekday_end === winnerPayload.weekday_end &&
            saved.saturday_start === winnerPayload.saturday_start &&
            saved.saturday_end === winnerPayload.saturday_end &&
            saved.created_by === winnerUser.id,
          'saved calendar row must match winner payload and user',
        );

        const savedHolidays = await testApp.db
          .select({ date: holidays.date, name: holidays.name })
          .from(holidays)
          .where(eq(holidays.calendar_id, saved.id))
          .orderBy(asc(holidays.date));
        expectSafeEqual(
          savedHolidays,
          winnerPayload.holidays,
          'saved holidays must match winning session payload',
        );

        const audits = await getAuditRowsAfter(testApp.db, auditBefore, {
          entity: 'work_calendar',
        });
        const scopeRows = (entityId: string, userId: number): AuditProjection[] => [
          ...(scopeCust !== null
            ? [
                {
                  entity_id: entityId,
                  field: 'customer_id',
                  old_value: null,
                  new_value: String(scopeCust),
                  user_id: userId,
                },
              ]
            : []),
          ...(scopeStation !== null
            ? [
                {
                  entity_id: entityId,
                  field: 'station_id',
                  old_value: null,
                  new_value: String(scopeStation),
                  user_id: userId,
                },
              ]
            : []),
        ];
        const expectedAuditA: AuditProjection[] = [
          ...scopeRows(String(winnerCalId), m4Writer.id),
          {
            entity_id: String(winnerCalId),
            field: 'effective_from',
            old_value: null,
            new_value: '2026-03-01T00:00:00+07:00',
            user_id: m4Writer.id,
          },
          {
            entity_id: String(winnerCalId),
            field: 'holidays',
            old_value: null,
            new_value: '[{"date":"2028-01-01","name":"Session A Holiday"}]',
            user_id: m4Writer.id,
          },
          {
            entity_id: String(winnerCalId),
            field: 'saturday_end',
            old_value: null,
            new_value: '12:00',
            user_id: m4Writer.id,
          },
          {
            entity_id: String(winnerCalId),
            field: 'saturday_start',
            old_value: null,
            new_value: '08:00',
            user_id: m4Writer.id,
          },
          {
            entity_id: String(winnerCalId),
            field: 'timezone',
            old_value: null,
            new_value: '+07:00',
            user_id: m4Writer.id,
          },
          {
            entity_id: String(winnerCalId),
            field: 'version',
            old_value: null,
            new_value: '1',
            user_id: m4Writer.id,
          },
          {
            entity_id: String(winnerCalId),
            field: 'weekday_end',
            old_value: null,
            new_value: '16:30',
            user_id: m4Writer.id,
          },
          {
            entity_id: String(winnerCalId),
            field: 'weekday_start',
            old_value: null,
            new_value: '07:30',
            user_id: m4Writer.id,
          },
        ];
        const expectedAuditB: AuditProjection[] = [
          ...scopeRows(String(winnerCalId), m4Writer2.id),
          {
            entity_id: String(winnerCalId),
            field: 'effective_from',
            old_value: null,
            new_value: '2026-04-01T00:00:00+07:00',
            user_id: m4Writer2.id,
          },
          {
            entity_id: String(winnerCalId),
            field: 'holidays',
            old_value: null,
            new_value: '[{"date":"2028-05-01","name":"Session B Holiday"}]',
            user_id: m4Writer2.id,
          },
          {
            entity_id: String(winnerCalId),
            field: 'saturday_end',
            old_value: null,
            new_value: '13:30',
            user_id: m4Writer2.id,
          },
          {
            entity_id: String(winnerCalId),
            field: 'saturday_start',
            old_value: null,
            new_value: '09:30',
            user_id: m4Writer2.id,
          },
          {
            entity_id: String(winnerCalId),
            field: 'timezone',
            old_value: null,
            new_value: '+07:00',
            user_id: m4Writer2.id,
          },
          {
            entity_id: String(winnerCalId),
            field: 'version',
            old_value: null,
            new_value: '1',
            user_id: m4Writer2.id,
          },
          {
            entity_id: String(winnerCalId),
            field: 'weekday_end',
            old_value: null,
            new_value: '18:00',
            user_id: m4Writer2.id,
          },
          {
            entity_id: String(winnerCalId),
            field: 'weekday_start',
            old_value: null,
            new_value: '09:00',
            user_id: m4Writer2.id,
          },
        ];
        expectSafeEqual(
          projectAudits(audits),
          projectAudits(aWon ? expectedAuditA : expectedAuditB),
          'audit_log must match the exact row set of the winning calendar create',
        );
      },
    );

    it('T376-41: commitment initial save from two sessions produces 200 and 409 STALE_VERSION with only winner persisted and audited', async () => {
      const server = testApp.app.getHttpServer();
      const sessionA = await loginFresh(testApp.db, server, m4Writer.username, m4Writer.password);
      const sessionB = await loginFresh(testApp.db, server, m4Writer2.username, m4Writer2.password);

      const lvlRes = await request(server)
        .post('/api/v1/sla/levels')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({ name: 'T376-41 Commitment Init Level' });
      expect(lvlRes.status).toBe(201);
      const lvlId = (lvlRes.body as { id: number }).id;

      const payloadA = {
        with_part: false,
        response_hours: 2,
        handling_hours: 5,
        tat_hours: 9,
        early_arrival_warn_minutes: 45,
        base_version: null,
      };
      const payloadB = {
        with_part: false,
        response_hours: 4,
        handling_hours: 8,
        tat_hours: 16,
        early_arrival_warn_minutes: 90,
        base_version: null,
      };

      const auditBefore = await getMaxAuditId(testApp.db);

      const { resA, resB } = await runTwoSessionLockRace({
        holdLock: async (tx) => {
          await tx.select().from(slaLevels).where(eq(slaLevels.id, lvlId)).for('update');
        },
        sendFirst: () =>
          request(server)
            .put(`/api/v1/sla/levels/${lvlId}`)
            .set('Cookie', sessionA.cookie)
            .set('X-CSRF-Token', sessionA.csrfToken)
            .send({ commitments: [payloadA] }),
        sendSecond: () =>
          request(server)
            .put(`/api/v1/sla/levels/${lvlId}`)
            .set('Cookie', sessionB.cookie)
            .set('X-CSRF-Token', sessionB.csrfToken)
            .send({ commitments: [payloadB] }),
      });

      expectSafeEqual(
        [resA.status, resB.status].sort((a, b) => a - b),
        [200, 409],
        'concurrent commitment initial save must return 200 and 409',
      );
      const aWon = resA.status === 200;
      const loserRes = aWon ? resB : resA;
      const winnerUser = aWon ? m4Writer : m4Writer2;
      const winnerPayload = aWon ? payloadA : payloadB;

      expectSafe(
        (loserRes.body as { code: string }).code === 'STALE_VERSION',
        'losing commitment initial save must return STALE_VERSION',
      );
      expectSafe(
        (loserRes.body as { details?: { current_version?: number } }).details?.current_version ===
          1,
        'losing commitment initial save must report current_version 1',
      );

      const rows = await testApp.db
        .select()
        .from(slaCommitments)
        .where(and(eq(slaCommitments.sla_level_id, lvlId), eq(slaCommitments.with_part, false)))
        .orderBy(asc(slaCommitments.version));
      expect(rows).toHaveLength(1);
      const saved = rows[0]!;
      expectSafe(
        saved.version === 1 &&
          saved.response_hours === winnerPayload.response_hours &&
          saved.handling_hours === winnerPayload.handling_hours &&
          saved.tat_hours === winnerPayload.tat_hours &&
          saved.early_arrival_warn_minutes === winnerPayload.early_arrival_warn_minutes &&
          saved.created_by === winnerUser.id,
        'only winning commitment v1 must be stored in DB',
      );

      const audits = await getAuditRowsAfter(testApp.db, auditBefore, {
        entity: 'sla_commitment',
      });
      const expectedAuditA: AuditProjection[] = [
        {
          entity_id: String(saved.id),
          field: 'early_arrival_warn_minutes',
          old_value: null,
          new_value: '45',
          user_id: m4Writer.id,
        },
        {
          entity_id: String(saved.id),
          field: 'handling_hours',
          old_value: null,
          new_value: '5',
          user_id: m4Writer.id,
        },
        {
          entity_id: String(saved.id),
          field: 'response_hours',
          old_value: null,
          new_value: '2',
          user_id: m4Writer.id,
        },
        {
          entity_id: String(saved.id),
          field: 'sla_level_id',
          old_value: null,
          new_value: String(lvlId),
          user_id: m4Writer.id,
        },
        {
          entity_id: String(saved.id),
          field: 'tat_hours',
          old_value: null,
          new_value: '9',
          user_id: m4Writer.id,
        },
        {
          entity_id: String(saved.id),
          field: 'version',
          old_value: null,
          new_value: '1',
          user_id: m4Writer.id,
        },
        {
          entity_id: String(saved.id),
          field: 'with_part',
          old_value: null,
          new_value: 'false',
          user_id: m4Writer.id,
        },
      ];
      const expectedAuditB: AuditProjection[] = [
        {
          entity_id: String(saved.id),
          field: 'early_arrival_warn_minutes',
          old_value: null,
          new_value: '90',
          user_id: m4Writer2.id,
        },
        {
          entity_id: String(saved.id),
          field: 'handling_hours',
          old_value: null,
          new_value: '8',
          user_id: m4Writer2.id,
        },
        {
          entity_id: String(saved.id),
          field: 'response_hours',
          old_value: null,
          new_value: '4',
          user_id: m4Writer2.id,
        },
        {
          entity_id: String(saved.id),
          field: 'sla_level_id',
          old_value: null,
          new_value: String(lvlId),
          user_id: m4Writer2.id,
        },
        {
          entity_id: String(saved.id),
          field: 'tat_hours',
          old_value: null,
          new_value: '16',
          user_id: m4Writer2.id,
        },
        {
          entity_id: String(saved.id),
          field: 'version',
          old_value: null,
          new_value: '1',
          user_id: m4Writer2.id,
        },
        {
          entity_id: String(saved.id),
          field: 'with_part',
          old_value: null,
          new_value: 'false',
          user_id: m4Writer2.id,
        },
      ];
      expectSafeEqual(
        projectAudits(audits),
        projectAudits(aWon ? expectedAuditA : expectedAuditB),
        'audit_log must match the exact row set of the winning commitment initial save',
      );
    });

    it('T376-41: commitment update from two sessions produces 200 and 409 STALE_VERSION with only winner persisted and audited', async () => {
      const server = testApp.app.getHttpServer();
      const sessionA = await loginFresh(testApp.db, server, m4Writer.username, m4Writer.password);
      const sessionB = await loginFresh(testApp.db, server, m4Writer2.username, m4Writer2.password);

      const lvlRes = await request(server)
        .post('/api/v1/sla/levels')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({ name: 'T376-41 Commitment Update Level' });
      expect(lvlRes.status).toBe(201);
      const lvlId = (lvlRes.body as { id: number }).id;

      const v1Res = await request(server)
        .put(`/api/v1/sla/levels/${lvlId}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          commitments: [
            {
              with_part: false,
              response_hours: 1,
              handling_hours: 2,
              tat_hours: 4,
              early_arrival_warn_minutes: 30,
              base_version: null,
            },
          ],
        });
      expect(v1Res.status).toBe(200);

      const payloadA = {
        with_part: false,
        response_hours: 3,
        handling_hours: 6,
        tat_hours: 12,
        early_arrival_warn_minutes: 60,
        base_version: 1,
      };
      const payloadB = {
        with_part: false,
        response_hours: 5,
        handling_hours: 10,
        tat_hours: 20,
        early_arrival_warn_minutes: 120,
        base_version: 1,
      };

      const auditBefore = await getMaxAuditId(testApp.db);

      const { resA, resB } = await runTwoSessionLockRace({
        holdLock: async (tx) => {
          await tx.select().from(slaLevels).where(eq(slaLevels.id, lvlId)).for('update');
        },
        sendFirst: () =>
          request(server)
            .put(`/api/v1/sla/levels/${lvlId}`)
            .set('Cookie', sessionA.cookie)
            .set('X-CSRF-Token', sessionA.csrfToken)
            .send({ commitments: [payloadA] }),
        sendSecond: () =>
          request(server)
            .put(`/api/v1/sla/levels/${lvlId}`)
            .set('Cookie', sessionB.cookie)
            .set('X-CSRF-Token', sessionB.csrfToken)
            .send({ commitments: [payloadB] }),
      });

      expectSafeEqual(
        [resA.status, resB.status].sort((a, b) => a - b),
        [200, 409],
        'concurrent commitment update must return 200 and 409',
      );
      const aWon = resA.status === 200;
      const loserRes = aWon ? resB : resA;
      const winnerUser = aWon ? m4Writer : m4Writer2;
      const winnerPayload = aWon ? payloadA : payloadB;

      expectSafe(
        (loserRes.body as { code: string }).code === 'STALE_VERSION',
        'losing commitment update must return STALE_VERSION',
      );
      expectSafe(
        (loserRes.body as { details?: { current_version?: number } }).details?.current_version ===
          2,
        'losing commitment update must report current_version 2',
      );

      const rows = await testApp.db
        .select()
        .from(slaCommitments)
        .where(and(eq(slaCommitments.sla_level_id, lvlId), eq(slaCommitments.with_part, false)))
        .orderBy(asc(slaCommitments.version));
      expect(rows).toHaveLength(2);
      const v2 = rows[1]!;
      expectSafe(
        v2.version === 2 &&
          v2.response_hours === winnerPayload.response_hours &&
          v2.handling_hours === winnerPayload.handling_hours &&
          v2.tat_hours === winnerPayload.tat_hours &&
          v2.early_arrival_warn_minutes === winnerPayload.early_arrival_warn_minutes &&
          v2.created_by === winnerUser.id,
        'only winning commitment v2 must be stored in DB',
      );

      const audits = await getAuditRowsAfter(testApp.db, auditBefore, {
        entity: 'sla_commitment',
      });
      const expectedAuditA: AuditProjection[] = [
        {
          entity_id: String(v2.id),
          field: 'early_arrival_warn_minutes',
          old_value: '30',
          new_value: '60',
          user_id: m4Writer.id,
        },
        {
          entity_id: String(v2.id),
          field: 'handling_hours',
          old_value: '2',
          new_value: '6',
          user_id: m4Writer.id,
        },
        {
          entity_id: String(v2.id),
          field: 'response_hours',
          old_value: '1',
          new_value: '3',
          user_id: m4Writer.id,
        },
        {
          entity_id: String(v2.id),
          field: 'tat_hours',
          old_value: '4',
          new_value: '12',
          user_id: m4Writer.id,
        },
        {
          entity_id: String(v2.id),
          field: 'version',
          old_value: '1',
          new_value: '2',
          user_id: m4Writer.id,
        },
      ];
      const expectedAuditB: AuditProjection[] = [
        {
          entity_id: String(v2.id),
          field: 'early_arrival_warn_minutes',
          old_value: '30',
          new_value: '120',
          user_id: m4Writer2.id,
        },
        {
          entity_id: String(v2.id),
          field: 'handling_hours',
          old_value: '2',
          new_value: '10',
          user_id: m4Writer2.id,
        },
        {
          entity_id: String(v2.id),
          field: 'response_hours',
          old_value: '1',
          new_value: '5',
          user_id: m4Writer2.id,
        },
        {
          entity_id: String(v2.id),
          field: 'tat_hours',
          old_value: '4',
          new_value: '20',
          user_id: m4Writer2.id,
        },
        {
          entity_id: String(v2.id),
          field: 'version',
          old_value: '1',
          new_value: '2',
          user_id: m4Writer2.id,
        },
      ];
      expectSafeEqual(
        projectAudits(audits),
        projectAudits(aWon ? expectedAuditA : expectedAuditB),
        'audit_log must match the exact row set of the winning commitment update',
      );
    });

    it('T376-41: sla-config initial save from two sessions produces 200 and 409 STALE_VERSION with only winner persisted and audited', async () => {
      const server = testApp.app.getHttpServer();
      const sessionA = await loginFresh(testApp.db, server, m4Writer.username, m4Writer.password);
      const sessionB = await loginFresh(testApp.db, server, m4Writer2.username, m4Writer2.password);
      const cust = await insertTestCustomer(testApp.db, { name: 'T376-41 Config Init Bank' });

      const payloadA = {
        feedback_threshold_minutes: 40,
        early_arrival_warn_minutes: 140,
        subtract_pause: true,
        running_hours_per_day: 11,
        base_version: null,
      };
      const payloadB = {
        feedback_threshold_minutes: 55,
        early_arrival_warn_minutes: 200,
        subtract_pause: false,
        running_hours_per_day: 15,
        base_version: null,
      };

      const auditBefore = await getMaxAuditId(testApp.db);

      const { resA, resB } = await runTwoSessionLockRace({
        holdLock: async (tx) => {
          await acquireAdvisoryXactLock(tx, [ADVISORY_LOCKS.M4_SLA_CONFIG_NS, cust.id]);
        },
        sendFirst: () =>
          request(server)
            .put(`/api/v1/customers/${cust.id}/sla-config`)
            .set('Cookie', sessionA.cookie)
            .set('X-CSRF-Token', sessionA.csrfToken)
            .send(payloadA),
        sendSecond: () =>
          request(server)
            .put(`/api/v1/customers/${cust.id}/sla-config`)
            .set('Cookie', sessionB.cookie)
            .set('X-CSRF-Token', sessionB.csrfToken)
            .send(payloadB),
      });

      expectSafeEqual(
        [resA.status, resB.status].sort((a, b) => a - b),
        [200, 409],
        'concurrent sla-config initial save must return 200 and 409',
      );
      const aWon = resA.status === 200;
      const loserRes = aWon ? resB : resA;
      const winnerUser = aWon ? m4Writer : m4Writer2;
      const winnerPayload = aWon ? payloadA : payloadB;

      expectSafe(
        (loserRes.body as { code: string }).code === 'STALE_VERSION',
        'losing sla-config initial save must return STALE_VERSION',
      );
      expectSafe(
        (loserRes.body as { details?: { current_version?: number } }).details?.current_version ===
          1,
        'losing sla-config initial save must report current_version 1',
      );

      const rows = await testApp.db
        .select()
        .from(slaConfigs)
        .where(eq(slaConfigs.customer_id, cust.id))
        .orderBy(asc(slaConfigs.rule_version));
      expect(rows).toHaveLength(1);
      const saved = rows[0]!;
      expectSafe(
        saved.rule_version === 1 &&
          saved.feedback_threshold_minutes === winnerPayload.feedback_threshold_minutes &&
          saved.early_arrival_warn_minutes === winnerPayload.early_arrival_warn_minutes &&
          saved.subtract_pause === winnerPayload.subtract_pause &&
          saved.running_hours_per_day === winnerPayload.running_hours_per_day &&
          saved.created_by === winnerUser.id,
        'only winning sla-config v1 must be stored in DB',
      );

      const audits = await getAuditRowsAfter(testApp.db, auditBefore, {
        entity: 'sla_config',
        entityId: String(cust.id),
      });
      const expectedAuditA: AuditProjection[] = [
        {
          entity_id: String(cust.id),
          field: 'early_arrival_warn_minutes',
          old_value: null,
          new_value: '140',
          user_id: m4Writer.id,
        },
        {
          entity_id: String(cust.id),
          field: 'feedback_threshold_minutes',
          old_value: null,
          new_value: '40',
          user_id: m4Writer.id,
        },
        {
          entity_id: String(cust.id),
          field: 'rule_version',
          old_value: null,
          new_value: '1',
          user_id: m4Writer.id,
        },
        {
          entity_id: String(cust.id),
          field: 'running_hours_per_day',
          old_value: null,
          new_value: '11',
          user_id: m4Writer.id,
        },
        {
          entity_id: String(cust.id),
          field: 'subtract_pause',
          old_value: null,
          new_value: 'true',
          user_id: m4Writer.id,
        },
      ];
      const expectedAuditB: AuditProjection[] = [
        {
          entity_id: String(cust.id),
          field: 'early_arrival_warn_minutes',
          old_value: null,
          new_value: '200',
          user_id: m4Writer2.id,
        },
        {
          entity_id: String(cust.id),
          field: 'feedback_threshold_minutes',
          old_value: null,
          new_value: '55',
          user_id: m4Writer2.id,
        },
        {
          entity_id: String(cust.id),
          field: 'rule_version',
          old_value: null,
          new_value: '1',
          user_id: m4Writer2.id,
        },
        {
          entity_id: String(cust.id),
          field: 'running_hours_per_day',
          old_value: null,
          new_value: '15',
          user_id: m4Writer2.id,
        },
        {
          entity_id: String(cust.id),
          field: 'subtract_pause',
          old_value: null,
          new_value: 'false',
          user_id: m4Writer2.id,
        },
      ];
      expectSafeEqual(
        projectAudits(audits),
        projectAudits(aWon ? expectedAuditA : expectedAuditB),
        'audit_log must match the exact row set of the winning sla-config initial save',
      );
    });

    it('T376-41: sla-config update from two sessions produces 200 and 409 STALE_VERSION with only winner persisted and audited', async () => {
      const server = testApp.app.getHttpServer();
      const sessionA = await loginFresh(testApp.db, server, m4Writer.username, m4Writer.password);
      const sessionB = await loginFresh(testApp.db, server, m4Writer2.username, m4Writer2.password);
      const cust = await insertTestCustomer(testApp.db, { name: 'T376-41 Config Update Bank' });

      const v1Res = await request(server)
        .put(`/api/v1/customers/${cust.id}/sla-config`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          feedback_threshold_minutes: 35,
          early_arrival_warn_minutes: 130,
          subtract_pause: false,
          running_hours_per_day: 12,
          base_version: null,
        });
      expect(v1Res.status).toBe(200);

      const payloadA = {
        feedback_threshold_minutes: 60,
        early_arrival_warn_minutes: 160,
        subtract_pause: true,
        running_hours_per_day: 14,
        base_version: 1,
      };
      const payloadB = {
        feedback_threshold_minutes: 80,
        early_arrival_warn_minutes: 220,
        subtract_pause: true,
        running_hours_per_day: 18,
        base_version: 1,
      };

      const auditBefore = await getMaxAuditId(testApp.db);

      const { resA, resB } = await runTwoSessionLockRace({
        holdLock: async (tx) => {
          await acquireAdvisoryXactLock(tx, [ADVISORY_LOCKS.M4_SLA_CONFIG_NS, cust.id]);
        },
        sendFirst: () =>
          request(server)
            .put(`/api/v1/customers/${cust.id}/sla-config`)
            .set('Cookie', sessionA.cookie)
            .set('X-CSRF-Token', sessionA.csrfToken)
            .send(payloadA),
        sendSecond: () =>
          request(server)
            .put(`/api/v1/customers/${cust.id}/sla-config`)
            .set('Cookie', sessionB.cookie)
            .set('X-CSRF-Token', sessionB.csrfToken)
            .send(payloadB),
      });

      expectSafeEqual(
        [resA.status, resB.status].sort((a, b) => a - b),
        [200, 409],
        'concurrent sla-config update must return 200 and 409',
      );
      const aWon = resA.status === 200;
      const loserRes = aWon ? resB : resA;
      const winnerUser = aWon ? m4Writer : m4Writer2;
      const winnerPayload = aWon ? payloadA : payloadB;

      expectSafe(
        (loserRes.body as { code: string }).code === 'STALE_VERSION',
        'losing sla-config update must return STALE_VERSION',
      );
      expectSafe(
        (loserRes.body as { details?: { current_version?: number } }).details?.current_version ===
          2,
        'losing sla-config update must report current_version 2',
      );

      const rows = await testApp.db
        .select()
        .from(slaConfigs)
        .where(eq(slaConfigs.customer_id, cust.id))
        .orderBy(asc(slaConfigs.rule_version));
      expect(rows).toHaveLength(2);
      const v2 = rows[1]!;
      expectSafe(
        v2.rule_version === 2 &&
          v2.feedback_threshold_minutes === winnerPayload.feedback_threshold_minutes &&
          v2.early_arrival_warn_minutes === winnerPayload.early_arrival_warn_minutes &&
          v2.subtract_pause === winnerPayload.subtract_pause &&
          v2.running_hours_per_day === winnerPayload.running_hours_per_day &&
          v2.created_by === winnerUser.id,
        'only winning sla-config v2 must be stored in DB',
      );

      const audits = await getAuditRowsAfter(testApp.db, auditBefore, {
        entity: 'sla_config',
        entityId: String(cust.id),
      });
      const expectedAuditA: AuditProjection[] = [
        {
          entity_id: String(cust.id),
          field: 'early_arrival_warn_minutes',
          old_value: '130',
          new_value: '160',
          user_id: m4Writer.id,
        },
        {
          entity_id: String(cust.id),
          field: 'feedback_threshold_minutes',
          old_value: '35',
          new_value: '60',
          user_id: m4Writer.id,
        },
        {
          entity_id: String(cust.id),
          field: 'rule_version',
          old_value: '1',
          new_value: '2',
          user_id: m4Writer.id,
        },
        {
          entity_id: String(cust.id),
          field: 'running_hours_per_day',
          old_value: '12',
          new_value: '14',
          user_id: m4Writer.id,
        },
        {
          entity_id: String(cust.id),
          field: 'subtract_pause',
          old_value: 'false',
          new_value: 'true',
          user_id: m4Writer.id,
        },
      ];
      const expectedAuditB: AuditProjection[] = [
        {
          entity_id: String(cust.id),
          field: 'early_arrival_warn_minutes',
          old_value: '130',
          new_value: '220',
          user_id: m4Writer2.id,
        },
        {
          entity_id: String(cust.id),
          field: 'feedback_threshold_minutes',
          old_value: '35',
          new_value: '80',
          user_id: m4Writer2.id,
        },
        {
          entity_id: String(cust.id),
          field: 'rule_version',
          old_value: '1',
          new_value: '2',
          user_id: m4Writer2.id,
        },
        {
          entity_id: String(cust.id),
          field: 'running_hours_per_day',
          old_value: '12',
          new_value: '18',
          user_id: m4Writer2.id,
        },
        {
          entity_id: String(cust.id),
          field: 'subtract_pause',
          old_value: 'false',
          new_value: 'true',
          user_id: m4Writer2.id,
        },
      ];
      expectSafeEqual(
        projectAudits(audits),
        projectAudits(aWon ? expectedAuditA : expectedAuditB),
        'audit_log must match the exact row set of the winning sla-config update',
      );
    });

    it('T376-41: calendar PUT from two sessions produces 200 and 409 STALE_VERSION with only winner persisted and audited', async () => {
      const server = testApp.app.getHttpServer();
      const sessionA = await loginFresh(testApp.db, server, m4Writer.username, m4Writer.password);
      const sessionB = await loginFresh(testApp.db, server, m4Writer2.username, m4Writer2.password);
      const cust = await insertTestCustomer(testApp.db, { name: 'T376-41 Calendar Put Bank' });

      const v1Res = await request(server)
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
          effective_from: '2026-01-01T00:00:00+07:00',
          holidays: [],
        });
      expect(v1Res.status).toBe(201);
      const v1Id = (v1Res.body as { id: number }).id;

      const payloadA = {
        weekday_start: '07:30',
        weekday_end: '16:30',
        saturday_start: '08:00',
        saturday_end: '12:00',
        sunday_start: null,
        sunday_end: null,
        effective_from: '2026-06-01T00:00:00+07:00',
        base_version: 1,
      };
      const payloadB = {
        weekday_start: '09:00',
        weekday_end: '18:30',
        saturday_start: '09:30',
        saturday_end: '13:30',
        sunday_start: null,
        sunday_end: null,
        effective_from: '2026-07-01T00:00:00+07:00',
        base_version: 1,
      };

      const auditBefore = await getMaxAuditId(testApp.db);

      const { resA, resB } = await runTwoSessionLockRace({
        holdLock: async (tx) => {
          await acquireAdvisoryXactLock(tx, [
            ADVISORY_LOCKS.M4_CALENDAR_SCOPE_NS,
            calendarScopeLockKey(cust.id, null),
          ]);
        },
        sendFirst: () =>
          request(server)
            .put(`/api/v1/sla/calendars/${v1Id}`)
            .set('Cookie', sessionA.cookie)
            .set('X-CSRF-Token', sessionA.csrfToken)
            .send(payloadA),
        sendSecond: () =>
          request(server)
            .put(`/api/v1/sla/calendars/${v1Id}`)
            .set('Cookie', sessionB.cookie)
            .set('X-CSRF-Token', sessionB.csrfToken)
            .send(payloadB),
      });

      expectSafeEqual(
        [resA.status, resB.status].sort((a, b) => a - b),
        [200, 409],
        'concurrent calendar PUT must return 200 and 409',
      );
      const aWon = resA.status === 200;
      const winnerRes = aWon ? resA : resB;
      const loserRes = aWon ? resB : resA;
      const winnerUser = aWon ? m4Writer : m4Writer2;
      const winnerPayload = aWon ? payloadA : payloadB;

      expectSafe(
        (loserRes.body as { code: string }).code === 'STALE_VERSION',
        'losing calendar PUT must return STALE_VERSION',
      );
      expectSafe(
        (loserRes.body as { details?: { current_version?: number } }).details?.current_version ===
          2,
        'losing calendar PUT must report current_version 2',
      );

      const rows = await testApp.db
        .select()
        .from(workCalendars)
        .where(and(eq(workCalendars.customer_id, cust.id), isNull(workCalendars.station_id)))
        .orderBy(asc(workCalendars.version));
      expect(rows).toHaveLength(2);
      const v2 = rows[1]!;
      expectSafe(
        v2.id === (winnerRes.body as { id: number }).id &&
          v2.version === 2 &&
          v2.weekday_start === winnerPayload.weekday_start &&
          v2.weekday_end === winnerPayload.weekday_end &&
          v2.saturday_start === winnerPayload.saturday_start &&
          v2.saturday_end === winnerPayload.saturday_end &&
          v2.created_by === winnerUser.id,
        'only winning calendar v2 must be stored in DB',
      );

      const audits = await getAuditRowsAfter(testApp.db, auditBefore, {
        entity: 'work_calendar',
      });
      const expectedAuditA: AuditProjection[] = [
        {
          entity_id: String(v2.id),
          field: 'effective_from',
          old_value: '2026-01-01T00:00:00+07:00',
          new_value: '2026-06-01T00:00:00+07:00',
          user_id: m4Writer.id,
        },
        {
          entity_id: String(v2.id),
          field: 'saturday_end',
          old_value: null,
          new_value: '12:00',
          user_id: m4Writer.id,
        },
        {
          entity_id: String(v2.id),
          field: 'saturday_start',
          old_value: null,
          new_value: '08:00',
          user_id: m4Writer.id,
        },
        {
          entity_id: String(v2.id),
          field: 'version',
          old_value: '1',
          new_value: '2',
          user_id: m4Writer.id,
        },
        {
          entity_id: String(v2.id),
          field: 'weekday_end',
          old_value: '17:00',
          new_value: '16:30',
          user_id: m4Writer.id,
        },
        {
          entity_id: String(v2.id),
          field: 'weekday_start',
          old_value: '08:00',
          new_value: '07:30',
          user_id: m4Writer.id,
        },
      ];
      const expectedAuditB: AuditProjection[] = [
        {
          entity_id: String(v2.id),
          field: 'effective_from',
          old_value: '2026-01-01T00:00:00+07:00',
          new_value: '2026-07-01T00:00:00+07:00',
          user_id: m4Writer2.id,
        },
        {
          entity_id: String(v2.id),
          field: 'saturday_end',
          old_value: null,
          new_value: '13:30',
          user_id: m4Writer2.id,
        },
        {
          entity_id: String(v2.id),
          field: 'saturday_start',
          old_value: null,
          new_value: '09:30',
          user_id: m4Writer2.id,
        },
        {
          entity_id: String(v2.id),
          field: 'version',
          old_value: '1',
          new_value: '2',
          user_id: m4Writer2.id,
        },
        {
          entity_id: String(v2.id),
          field: 'weekday_end',
          old_value: '17:00',
          new_value: '18:30',
          user_id: m4Writer2.id,
        },
        {
          entity_id: String(v2.id),
          field: 'weekday_start',
          old_value: '08:00',
          new_value: '09:00',
          user_id: m4Writer2.id,
        },
      ];
      expectSafeEqual(
        projectAudits(audits),
        projectAudits(aWon ? expectedAuditA : expectedAuditB),
        'audit_log must match the exact row set of the winning calendar PUT',
      );
    });

    it('T376-42: PUT /sla/holidays from two independent sessions produces 200 and 409 STALE_VERSION with only winner persisted and audited', async () => {
      const server = testApp.app.getHttpServer();
      const sessionA = await loginFresh(testApp.db, server, m4Writer.username, m4Writer.password);
      const sessionB = await loginFresh(testApp.db, server, m4Writer2.username, m4Writer2.password);
      const cust = await insertTestCustomer(testApp.db, { name: 'T376-42 Holiday Race Bank' });

      const v1Res = await request(server)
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
          effective_from: '2026-01-01T00:00:00+07:00',
          holidays: [{ date: '2028-01-01', name: 'Initial Holiday' }],
        });
      expect(v1Res.status).toBe(201);
      const v1Id = (v1Res.body as { id: number }).id;

      const holidaysA = [{ date: '2028-04-30', name: 'Winner A Holiday' }];
      const holidaysB = [{ date: '2028-09-02', name: 'Winner B Holiday' }];

      const auditBefore = await getMaxAuditId(testApp.db);

      const { resA, resB } = await runTwoSessionLockRace({
        holdLock: async (tx) => {
          await acquireAdvisoryXactLock(tx, [
            ADVISORY_LOCKS.M4_CALENDAR_SCOPE_NS,
            calendarScopeLockKey(cust.id, null),
          ]);
        },
        sendFirst: () =>
          request(server)
            .put('/api/v1/sla/holidays')
            .set('Cookie', sessionA.cookie)
            .set('X-CSRF-Token', sessionA.csrfToken)
            .send({
              calendar_id: v1Id,
              base_version: 1,
              effective_from: '2026-08-01T00:00:00+07:00',
              holidays: holidaysA,
            }),
        sendSecond: () =>
          request(server)
            .put('/api/v1/sla/holidays')
            .set('Cookie', sessionB.cookie)
            .set('X-CSRF-Token', sessionB.csrfToken)
            .send({
              calendar_id: v1Id,
              base_version: 1,
              effective_from: '2026-09-01T00:00:00+07:00',
              holidays: holidaysB,
            }),
      });

      expectSafeEqual(
        [resA.status, resB.status].sort((a, b) => a - b),
        [200, 409],
        'concurrent PUT /sla/holidays must return 200 and 409',
      );
      const aWon = resA.status === 200;
      const winnerRes = aWon ? resA : resB;
      const loserRes = aWon ? resB : resA;
      const winnerUser = aWon ? m4Writer : m4Writer2;
      const winnerHolidays = aWon ? holidaysA : holidaysB;

      expectSafe(
        (loserRes.body as { code: string }).code === 'STALE_VERSION',
        'losing PUT /sla/holidays must return STALE_VERSION',
      );
      expectSafe(
        (loserRes.body as { details?: { current_version?: number } }).details?.current_version ===
          2,
        'losing PUT /sla/holidays must report current_version 2',
      );

      const rows = await testApp.db
        .select()
        .from(workCalendars)
        .where(and(eq(workCalendars.customer_id, cust.id), isNull(workCalendars.station_id)))
        .orderBy(asc(workCalendars.version));
      expect(rows).toHaveLength(2);
      const v2 = rows[1]!;
      expectSafe(
        v2.id === (winnerRes.body as { id: number }).id &&
          v2.version === 2 &&
          v2.created_by === winnerUser.id,
        'only winning holiday version v2 must be stored in DB',
      );

      const v2Holidays = await testApp.db
        .select({ date: holidays.date, name: holidays.name })
        .from(holidays)
        .where(eq(holidays.calendar_id, v2.id))
        .orderBy(asc(holidays.date));
      expectSafeEqual(v2Holidays, winnerHolidays, 'v2 holidays must match winning session');

      // v1 holidays remain untouched
      const v1Holidays = await testApp.db
        .select({ date: holidays.date, name: holidays.name })
        .from(holidays)
        .where(eq(holidays.calendar_id, v1Id))
        .orderBy(asc(holidays.date));
      expectSafeEqual(
        v1Holidays,
        [{ date: '2028-01-01', name: 'Initial Holiday' }],
        'v1 holidays must stay immutable',
      );

      const audits = await getAuditRowsAfter(testApp.db, auditBefore, {
        entity: 'work_calendar',
      });
      const expectedAuditA: AuditProjection[] = [
        {
          entity_id: String(v2.id),
          field: 'effective_from',
          old_value: '2026-01-01T00:00:00+07:00',
          new_value: '2026-08-01T00:00:00+07:00',
          user_id: m4Writer.id,
        },
        {
          entity_id: String(v2.id),
          field: 'holidays',
          old_value: '[{"date":"2028-01-01","name":"Initial Holiday"}]',
          new_value: '[{"date":"2028-04-30","name":"Winner A Holiday"}]',
          user_id: m4Writer.id,
        },
        {
          entity_id: String(v2.id),
          field: 'version',
          old_value: '1',
          new_value: '2',
          user_id: m4Writer.id,
        },
      ];
      const expectedAuditB: AuditProjection[] = [
        {
          entity_id: String(v2.id),
          field: 'effective_from',
          old_value: '2026-01-01T00:00:00+07:00',
          new_value: '2026-09-01T00:00:00+07:00',
          user_id: m4Writer2.id,
        },
        {
          entity_id: String(v2.id),
          field: 'holidays',
          old_value: '[{"date":"2028-01-01","name":"Initial Holiday"}]',
          new_value: '[{"date":"2028-09-02","name":"Winner B Holiday"}]',
          user_id: m4Writer2.id,
        },
        {
          entity_id: String(v2.id),
          field: 'version',
          old_value: '1',
          new_value: '2',
          user_id: m4Writer2.id,
        },
      ];
      expectSafeEqual(
        projectAudits(audits),
        projectAudits(aWon ? expectedAuditA : expectedAuditB),
        'audit_log must match the exact row set of the winning holiday update',
      );
    });
  });
});
