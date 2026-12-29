import { and, eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADVISORY_LOCKS, acquireAdvisoryXactLock } from '../../src/db/pg-utils.js';
import {
  rolePermissions,
  roles,
  users,
  userSessions,
  userStations,
} from '../../src/modules/m1-platform/schema.js';
import {
  holidays,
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
  capturePerTxSql,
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
  });
});
