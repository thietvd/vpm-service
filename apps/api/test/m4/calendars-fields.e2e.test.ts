import { asc, desc, eq, gt } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';
import { auditLog } from '../../src/modules/m1-platform/schema.js';
import { holidays, workCalendars } from '../../src/modules/m4-sla-config/schema.js';
import {
  createAndLoginUser,
  insertTestCustomer,
  insertTestStation,
  type LoggedInTestUser,
} from '../helpers/rbac.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { createCustomRole } from '../helpers/writer-verification.js';

interface HolidayResponse {
  id: number;
  calendar_id: number;
  date: string;
  name: string;
  created_at: string;
  updated_at: string;
}

interface WorkCalendarResponse {
  id: number;
  customer_id: number | null;
  station_id: number | null;
  weekday_start: string;
  weekday_end: string;
  saturday_start: string | null;
  saturday_end: string | null;
  sunday_start: string | null;
  sunday_end: string | null;
  timezone: '+07:00';
  version: number;
  effective_from: string;
  holidays: HolidayResponse[];
  can_edit: boolean;
  created_at: string;
  updated_at: string;
}

describe('M4 Work Calendars & Holidays field coverage (e2e, #376)', { timeout: 30_000 }, () => {
  let testApp: TestApp;
  let adminUser: LoggedInTestUser;

  beforeAll(async () => {
    testApp = await createTestApp();
    const server = testApp.app.getHttpServer();

    adminUser = await createAndLoginUser(testApp.db, server, {
      username: 'm4.calf.admin',
      full_name: 'Admin Calendars Fields',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
  }, 30_000);

  afterAll(async () => {
    await testApp.close();
  });

  async function maxAuditId(): Promise<number> {
    const [row] = await testApp.db
      .select({ id: auditLog.id })
      .from(auditLog)
      .orderBy(desc(auditLog.id))
      .limit(1);
    return row?.id ?? 0;
  }

  async function auditRowsAfter(afterId: number) {
    const rows = await testApp.db
      .select({
        entity: auditLog.entity,
        entity_id: auditLog.entity_id,
        field: auditLog.field,
        old_value: auditLog.old_value,
        new_value: auditLog.new_value,
        user_id: auditLog.user_id,
        source: auditLog.source,
      })
      .from(auditLog)
      .where(gt(auditLog.id, afterId))
      .orderBy(asc(auditLog.id));
    return rows.sort((a, b) =>
      `${a.entity}:${a.entity_id}:${a.field ?? ''}`.localeCompare(
        `${b.entity}:${b.entity_id}:${b.field ?? ''}`,
      ),
    );
  }

  async function captureCalendarState() {
    const calRows = await testApp.db
      .select({
        id: workCalendars.id,
        customer_id: workCalendars.customer_id,
        station_id: workCalendars.station_id,
        weekday_start: workCalendars.weekday_start,
        weekday_end: workCalendars.weekday_end,
        saturday_start: workCalendars.saturday_start,
        saturday_end: workCalendars.saturday_end,
        sunday_start: workCalendars.sunday_start,
        sunday_end: workCalendars.sunday_end,
        timezone: workCalendars.timezone,
        version: workCalendars.version,
        effective_from: workCalendars.effective_from,
      })
      .from(workCalendars)
      .orderBy(asc(workCalendars.id));

    const holRows = await testApp.db
      .select({
        id: holidays.id,
        calendar_id: holidays.calendar_id,
        date: holidays.date,
        name: holidays.name,
      })
      .from(holidays)
      .orderBy(asc(holidays.id));

    return { calRows, holRows };
  }

  async function getCalendarById(id: number): Promise<WorkCalendarResponse> {
    const res = await request(testApp.app.getHttpServer())
      .get(`/api/v1/sla/calendars/${id}`)
      .set('Cookie', adminUser.cookie);
    expect(res.status).toBe(200);
    return res.body as WorkCalendarResponse;
  }

  async function listCalendars(): Promise<WorkCalendarResponse[]> {
    const res = await request(testApp.app.getHttpServer())
      .get('/api/v1/sla/calendars')
      .set('Cookie', adminUser.cookie);
    expect(res.status).toBe(200);
    return res.body as WorkCalendarResponse[];
  }

  it('T376-31: POST and PUT /sla/calendars persist null for all four weekend cells on create and when clearing weekend hours', async () => {
    const server = testApp.app.getHttpServer();
    const custCreateOff = await insertTestCustomer(testApp.db, { name: 'Weekend Off Create 376' });
    const custEditOff = await insertTestCustomer(testApp.db, { name: 'Weekend Off Edit 376' });

    // Part 1: Create calendar with both weekend pairs null
    const createRes = await request(server)
      .post('/api/v1/sla/calendars')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        customer_id: custCreateOff.id,
        station_id: null,
        weekday_start: '08:15',
        weekday_end: '17:15',
        saturday_start: null,
        saturday_end: null,
        sunday_start: null,
        sunday_end: null,
        holidays: [],
      });
    expect(createRes.status).toBe(201);
    const created = createRes.body as WorkCalendarResponse;
    expectSafe(created.saturday_start === null, 'POST saturday_start must be null');
    expectSafe(created.saturday_end === null, 'POST saturday_end must be null');
    expectSafe(created.sunday_start === null, 'POST sunday_start must be null');
    expectSafe(created.sunday_end === null, 'POST sunday_end must be null');

    const gotCreated = await getCalendarById(created.id);
    expectSafe(gotCreated.saturday_start === null, 'GET by id saturday_start must be null');
    expectSafe(gotCreated.saturday_end === null, 'GET by id saturday_end must be null');
    expectSafe(gotCreated.sunday_start === null, 'GET by id sunday_start must be null');
    expectSafe(gotCreated.sunday_end === null, 'GET by id sunday_end must be null');

    const listedCreated = (await listCalendars()).find((c) => c.id === created.id);
    expectSafe(listedCreated?.saturday_start === null, 'GET list saturday_start must be null');
    expectSafe(listedCreated?.saturday_end === null, 'GET list saturday_end must be null');
    expectSafe(listedCreated?.sunday_start === null, 'GET list sunday_start must be null');
    expectSafe(listedCreated?.sunday_end === null, 'GET list sunday_end must be null');

    // Part 2: Create calendar WITH both Saturday and Sunday hours, then edit both to null
    const withWeekendRes = await request(server)
      .post('/api/v1/sla/calendars')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        customer_id: custEditOff.id,
        station_id: null,
        weekday_start: '08:00',
        weekday_end: '17:30',
        saturday_start: '08:30',
        saturday_end: '12:30',
        sunday_start: '09:00',
        sunday_end: '13:00',
        holidays: [],
      });
    expect(withWeekendRes.status).toBe(201);
    const v1 = withWeekendRes.body as WorkCalendarResponse;

    const clearRes = await request(server)
      .put(`/api/v1/sla/calendars/${v1.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        weekday_start: '08:00',
        weekday_end: '17:30',
        saturday_start: null,
        saturday_end: null,
        sunday_start: null,
        sunday_end: null,
        base_version: 1,
      });
    expect(clearRes.status).toBe(200);
    const v2 = clearRes.body as WorkCalendarResponse;
    expectSafe(v2.version === 2, 'clearing weekend hours must create version 2');
    expectSafe(v2.saturday_start === null, 'PUT cleared saturday_start must be null');
    expectSafe(v2.saturday_end === null, 'PUT cleared saturday_end must be null');
    expectSafe(v2.sunday_start === null, 'PUT cleared sunday_start must be null');
    expectSafe(v2.sunday_end === null, 'PUT cleared sunday_end must be null');

    const gotV2 = await getCalendarById(v2.id);
    expectSafe(gotV2.saturday_start === null, 'GET cleared saturday_start must be null');
    expectSafe(gotV2.saturday_end === null, 'GET cleared saturday_end must be null');
    expectSafe(gotV2.sunday_start === null, 'GET cleared sunday_start must be null');
    expectSafe(gotV2.sunday_end === null, 'GET cleared sunday_end must be null');

    const listedV2 = (await listCalendars()).find((c) => c.id === v2.id);
    expectSafe(listedV2?.saturday_start === null, 'GET list cleared saturday_start must be null');
    expectSafe(listedV2?.saturday_end === null, 'GET list cleared saturday_end must be null');
    expectSafe(listedV2?.sunday_start === null, 'GET list cleared sunday_start must be null');
    expectSafe(listedV2?.sunday_end === null, 'GET list cleared sunday_end must be null');

    // Old v1 DB row retains its original weekend hours
    const [dbV1] = await testApp.db.select().from(workCalendars).where(eq(workCalendars.id, v1.id));
    expectSafe(
      dbV1?.saturday_start === '08:30' &&
        dbV1?.saturday_end === '12:30' &&
        dbV1?.sunday_start === '09:00' &&
        dbV1?.sunday_end === '13:00',
      'v1 row must retain its weekend hours in DB',
    );
  });

  it('T376-32: POST /sla/calendars saves distinct saturday_start and rejects saturday_end <= saturday_start', async () => {
    const server = testApp.app.getHttpServer();
    const custValid = await insertTestCustomer(testApp.db, { name: 'Sat Distinct Post 376' });
    const custBad = await insertTestCustomer(testApp.db, { name: 'Sat Invalid Post 376' });

    const createRes = await request(server)
      .post('/api/v1/sla/calendars')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        customer_id: custValid.id,
        station_id: null,
        weekday_start: '08:00',
        weekday_end: '17:30',
        saturday_start: '09:15',
        saturday_end: '13:45',
        sunday_start: null,
        sunday_end: null,
        holidays: [],
      });
    expect(createRes.status).toBe(201);
    const created = createRes.body as WorkCalendarResponse;
    expectSafe(created.weekday_start === '08:00', 'POST weekday_start must be 08:00');
    expectSafe(created.weekday_end === '17:30', 'POST weekday_end must be 17:30');
    expectSafe(created.saturday_start === '09:15', 'POST saturday_start must be 09:15');
    expectSafe(created.saturday_end === '13:45', 'POST saturday_end must be 13:45');

    const got = await getCalendarById(created.id);
    expectSafe(got.weekday_start === '08:00', 'GET weekday_start must be 08:00');
    expectSafe(got.weekday_end === '17:30', 'GET weekday_end must be 17:30');
    expectSafe(got.saturday_start === '09:15', 'GET saturday_start must be 09:15');
    expectSafe(got.saturday_end === '13:45', 'GET saturday_end must be 13:45');

    const beforeBad = await captureCalendarState();
    const endBeforeStart = await request(server)
      .post('/api/v1/sla/calendars')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        customer_id: custBad.id,
        station_id: null,
        weekday_start: '08:00',
        weekday_end: '17:30',
        saturday_start: '12:00',
        saturday_end: '09:00',
        sunday_start: null,
        sunday_end: null,
        holidays: [],
      });
    expect(endBeforeStart.status).toBe(400);
    expectSafe(
      (endBeforeStart.body as { code: string }).code === 'VALIDATION_FAILED',
      'POST saturday_end < saturday_start must fail with VALIDATION_FAILED',
    );

    const equalTimes = await request(server)
      .post('/api/v1/sla/calendars')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        customer_id: custBad.id,
        station_id: null,
        weekday_start: '08:00',
        weekday_end: '17:30',
        saturday_start: '10:00',
        saturday_end: '10:00',
        sunday_start: null,
        sunday_end: null,
        holidays: [],
      });
    expect(equalTimes.status).toBe(400);
    expectSafe(
      (equalTimes.body as { code: string }).code === 'VALIDATION_FAILED',
      'POST saturday_end === saturday_start must fail with VALIDATION_FAILED',
    );
    expectSafeEqual(
      await captureCalendarState(),
      beforeBad,
      'invalid POST saturday hours must not change DB state',
    );
  });

  it('T376-32: PUT /sla/calendars/:id saves distinct saturday_start and rejects saturday_end <= saturday_start', async () => {
    const server = testApp.app.getHttpServer();
    const custPut = await insertTestCustomer(testApp.db, { name: 'Sat Distinct Put 376' });

    const seedRes = await request(server)
      .post('/api/v1/sla/calendars')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        customer_id: custPut.id,
        station_id: null,
        weekday_start: '08:00',
        weekday_end: '17:00',
        saturday_start: '08:30',
        saturday_end: '12:00',
        sunday_start: null,
        sunday_end: null,
        holidays: [],
      });
    expect(seedRes.status).toBe(201);
    const v1 = seedRes.body as WorkCalendarResponse;

    const putValid = await request(server)
      .put(`/api/v1/sla/calendars/${v1.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        weekday_start: '07:30',
        weekday_end: '16:30',
        saturday_start: '10:15',
        saturday_end: '14:30',
        sunday_start: null,
        sunday_end: null,
        base_version: 1,
      });
    expect(putValid.status).toBe(200);
    const v2 = putValid.body as WorkCalendarResponse;
    expectSafe(v2.weekday_start === '07:30', 'PUT weekday_start must be 07:30');
    expectSafe(v2.weekday_end === '16:30', 'PUT weekday_end must be 16:30');
    expectSafe(v2.saturday_start === '10:15', 'PUT saturday_start must be 10:15');
    expectSafe(v2.saturday_end === '14:30', 'PUT saturday_end must be 14:30');

    const gotV2 = await getCalendarById(v2.id);
    expectSafe(gotV2.weekday_start === '07:30', 'GET v2 weekday_start must be 07:30');
    expectSafe(gotV2.weekday_end === '16:30', 'GET v2 weekday_end must be 16:30');
    expectSafe(gotV2.saturday_start === '10:15', 'GET v2 saturday_start must be 10:15');
    expectSafe(gotV2.saturday_end === '14:30', 'GET v2 saturday_end must be 14:30');

    const beforeBadPut = await captureCalendarState();
    const putEndBeforeStart = await request(server)
      .put(`/api/v1/sla/calendars/${v2.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        weekday_start: '07:30',
        weekday_end: '16:30',
        saturday_start: '13:00',
        saturday_end: '09:00',
        sunday_start: null,
        sunday_end: null,
        base_version: 2,
      });
    expect(putEndBeforeStart.status).toBe(400);
    expectSafe(
      (putEndBeforeStart.body as { code: string }).code === 'VALIDATION_FAILED',
      'PUT saturday_end < saturday_start must fail with VALIDATION_FAILED',
    );

    const putEqual = await request(server)
      .put(`/api/v1/sla/calendars/${v2.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        weekday_start: '07:30',
        weekday_end: '16:30',
        saturday_start: '11:00',
        saturday_end: '11:00',
        sunday_start: null,
        sunday_end: null,
        base_version: 2,
      });
    expect(putEqual.status).toBe(400);
    expectSafe(
      (putEqual.body as { code: string }).code === 'VALIDATION_FAILED',
      'PUT saturday_end === saturday_start must fail with VALIDATION_FAILED',
    );
    expectSafeEqual(
      await captureCalendarState(),
      beforeBadPut,
      'invalid PUT saturday hours must not change DB state',
    );
  });

  it('T376-33: POST and PUT /sla/calendars save non-null Sunday hours and reject unpaired Sunday null without adding rows', async () => {
    const server = testApp.app.getHttpServer();
    const custSun = await insertTestCustomer(testApp.db, { name: 'Sunday Hours 376' });
    const custBadSun = await insertTestCustomer(testApp.db, { name: 'Sunday Bad 376' });

    // Create with non-null Sunday hours
    const createRes = await request(server)
      .post('/api/v1/sla/calendars')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        customer_id: custSun.id,
        station_id: null,
        weekday_start: '08:00',
        weekday_end: '17:00',
        saturday_start: '08:30',
        saturday_end: '12:30',
        sunday_start: '09:15',
        sunday_end: '14:45',
        holidays: [],
      });
    expect(createRes.status).toBe(201);
    const v1 = createRes.body as WorkCalendarResponse;
    expectSafe(v1.sunday_start === '09:15', 'POST sunday_start must be 09:15');
    expectSafe(v1.sunday_end === '14:45', 'POST sunday_end must be 14:45');

    const gotV1 = await getCalendarById(v1.id);
    expectSafe(gotV1.sunday_start === '09:15', 'GET v1 sunday_start must be 09:15');
    expectSafe(gotV1.sunday_end === '14:45', 'GET v1 sunday_end must be 14:45');

    // Update Sunday hours to new non-null values
    const putRes = await request(server)
      .put(`/api/v1/sla/calendars/${v1.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        weekday_start: '08:00',
        weekday_end: '17:00',
        saturday_start: '08:30',
        saturday_end: '12:30',
        sunday_start: '10:00',
        sunday_end: '15:30',
        base_version: 1,
      });
    expect(putRes.status).toBe(200);
    const v2 = putRes.body as WorkCalendarResponse;
    expectSafe(v2.sunday_start === '10:00', 'PUT v2 sunday_start must be 10:00');
    expectSafe(v2.sunday_end === '15:30', 'PUT v2 sunday_end must be 15:30');

    const gotV2 = await getCalendarById(v2.id);
    expectSafe(gotV2.sunday_start === '10:00', 'GET v2 sunday_start must be 10:00');
    expectSafe(gotV2.sunday_end === '15:30', 'GET v2 sunday_end must be 15:30');

    // Reject missing sunday_start and missing sunday_end on POST and PUT; row count unchanged
    const beforeRejects = await captureCalendarState();

    const postMissingStart = await request(server)
      .post('/api/v1/sla/calendars')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        customer_id: custBadSun.id,
        station_id: null,
        weekday_start: '08:00',
        weekday_end: '17:00',
        saturday_start: null,
        saturday_end: null,
        sunday_start: null,
        sunday_end: '13:00',
        holidays: [],
      });
    expect(postMissingStart.status).toBe(400);
    expectSafe(
      (postMissingStart.body as { code: string }).code === 'VALIDATION_FAILED',
      'POST missing sunday_start must fail with 400 VALIDATION_FAILED',
    );

    const postMissingEnd = await request(server)
      .post('/api/v1/sla/calendars')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        customer_id: custBadSun.id,
        station_id: null,
        weekday_start: '08:00',
        weekday_end: '17:00',
        saturday_start: null,
        saturday_end: null,
        sunday_start: '09:00',
        sunday_end: null,
        holidays: [],
      });
    expect(postMissingEnd.status).toBe(400);
    expectSafe(
      (postMissingEnd.body as { code: string }).code === 'VALIDATION_FAILED',
      'POST missing sunday_end must fail with 400 VALIDATION_FAILED',
    );

    const putMissingStart = await request(server)
      .put(`/api/v1/sla/calendars/${v2.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        weekday_start: '08:00',
        weekday_end: '17:00',
        saturday_start: '08:30',
        saturday_end: '12:30',
        sunday_start: null,
        sunday_end: '14:00',
        base_version: 2,
      });
    expect(putMissingStart.status).toBe(400);
    expectSafe(
      (putMissingStart.body as { code: string }).code === 'VALIDATION_FAILED',
      'PUT missing sunday_start must fail with 400 VALIDATION_FAILED',
    );

    const putMissingEnd = await request(server)
      .put(`/api/v1/sla/calendars/${v2.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        weekday_start: '08:00',
        weekday_end: '17:00',
        saturday_start: '08:30',
        saturday_end: '12:30',
        sunday_start: '09:00',
        sunday_end: null,
        base_version: 2,
      });
    expect(putMissingEnd.status).toBe(400);
    expectSafe(
      (putMissingEnd.body as { code: string }).code === 'VALIDATION_FAILED',
      'PUT missing sunday_end must fail with 400 VALIDATION_FAILED',
    );

    expectSafeEqual(
      await captureCalendarState(),
      beforeRejects,
      'rejected Sunday requests must leave calendar and holiday rows unchanged',
    );
  });

  it('T376-35: PUT /sla/holidays and PUT /sla/calendars/:id reject duplicate holiday dates with 400 and keep existing calendar and holidays intact', async () => {
    const server = testApp.app.getHttpServer();
    const custDup = await insertTestCustomer(testApp.db, { name: 'Holiday Dup Put 376' });

    const createRes = await request(server)
      .post('/api/v1/sla/calendars')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        customer_id: custDup.id,
        station_id: null,
        weekday_start: '08:00',
        weekday_end: '17:00',
        saturday_start: null,
        saturday_end: null,
        sunday_start: null,
        sunday_end: null,
        holidays: [{ date: '2027-01-01', name: 'Tết Dương lịch' }],
      });
    expect(createRes.status).toBe(201);
    const v1 = createRes.body as WorkCalendarResponse;

    const beforeState = await captureCalendarState();
    const auditBefore = await maxAuditId();

    // Duplicate date via PUT /sla/holidays -> 400 VALIDATION_FAILED
    const dupHolRes = await request(server)
      .put('/api/v1/sla/holidays')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        calendar_id: v1.id,
        base_version: 1,
        holidays: [
          { date: '2027-05-01', name: 'Ngày lễ A' },
          { date: '2027-05-01', name: 'Ngày lễ B' },
        ],
      });
    expect(dupHolRes.status).toBe(400);
    expectSafe(
      (dupHolRes.body as { code: string }).code === 'VALIDATION_FAILED',
      'PUT /sla/holidays duplicate dates must return 400 VALIDATION_FAILED',
    );
    expectSafeEqual(
      await captureCalendarState(),
      beforeState,
      'duplicate PUT /sla/holidays must not add version or modify holidays',
    );

    // Duplicate date via PUT /sla/calendars/:id -> 400 VALIDATION_FAILED
    const dupCalRes = await request(server)
      .put(`/api/v1/sla/calendars/${v1.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        weekday_start: '08:15',
        weekday_end: '17:15',
        saturday_start: null,
        saturday_end: null,
        sunday_start: null,
        sunday_end: null,
        base_version: 1,
        holidays: [
          { date: '2027-09-02', name: 'Quốc khánh 1' },
          { date: '2027-09-02', name: 'Quốc khánh 2' },
        ],
      });
    expect(dupCalRes.status).toBe(400);
    expectSafe(
      (dupCalRes.body as { code: string }).code === 'VALIDATION_FAILED',
      'PUT /sla/calendars/:id duplicate dates must return 400 VALIDATION_FAILED',
    );
    expectSafeEqual(
      await captureCalendarState(),
      beforeState,
      'duplicate PUT /sla/calendars/:id must not add version or modify holidays',
    );
    expectSafeEqual(
      await auditRowsAfter(auditBefore),
      [],
      'duplicate holiday PUTs must write zero audit rows',
    );

    // GET still returns v1 with original holiday intact
    const got = await getCalendarById(v1.id);
    expectSafe(got.version === 1, 'calendar version must still be 1');
    expectSafeEqual(
      got.holidays.map((h) => ({ date: h.date, name: h.name })),
      [{ date: '2027-01-01', name: 'Tết Dương lịch' }],
      'existing holiday must remain intact after rejected duplicate PUTs',
    );
  });

  it('T376-36: PUT /sla/holidays changes a holiday date so GET returns the new date without the old date', async () => {
    const server = testApp.app.getHttpServer();
    const custChange = await insertTestCustomer(testApp.db, { name: 'Holiday Change Date 376' });

    const createRes = await request(server)
      .post('/api/v1/sla/calendars')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        customer_id: custChange.id,
        station_id: null,
        weekday_start: '08:00',
        weekday_end: '17:00',
        saturday_start: null,
        saturday_end: null,
        sunday_start: null,
        sunday_end: null,
        holidays: [
          { date: '2027-04-30', name: 'Ngày Giải phóng' },
          { date: '2027-05-01', name: 'Quốc tế Lao động' },
        ],
      });
    expect(createRes.status).toBe(201);
    const v1 = createRes.body as WorkCalendarResponse;

    // Change 2027-04-30 to 2027-04-29 while keeping 2027-05-01
    const putRes = await request(server)
      .put('/api/v1/sla/holidays')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        calendar_id: v1.id,
        base_version: 1,
        holidays: [
          { date: '2027-04-29', name: 'Ngày Giải phóng' },
          { date: '2027-05-01', name: 'Quốc tế Lao động' },
        ],
      });
    expect(putRes.status).toBe(200);
    const v2 = putRes.body as WorkCalendarResponse;
    expectSafe(v2.version === 2, 'changing holiday date must create version 2');
    expectSafeEqual(
      v2.holidays.map((h) => ({ date: h.date, name: h.name })),
      [
        { date: '2027-04-29', name: 'Ngày Giải phóng' },
        { date: '2027-05-01', name: 'Quốc tế Lao động' },
      ],
      'PUT response must contain new date and exclude old date',
    );

    // Readback via GET /sla/calendars/:id
    const gotV2 = await getCalendarById(v2.id);
    expectSafeEqual(
      gotV2.holidays.map((h) => ({ date: h.date, name: h.name })),
      [
        { date: '2027-04-29', name: 'Ngày Giải phóng' },
        { date: '2027-05-01', name: 'Quốc tế Lao động' },
      ],
      'GET /sla/calendars/:id must return new holiday date and not old date',
    );

    // Readback via GET /sla/holidays?calendar_id=
    const holGetRes = await request(server)
      .get(`/api/v1/sla/holidays?calendar_id=${v2.id}`)
      .set('Cookie', adminUser.cookie);
    expect(holGetRes.status).toBe(200);
    expectSafeEqual(
      (holGetRes.body as HolidayResponse[]).map((h) => ({ date: h.date, name: h.name })),
      [
        { date: '2027-04-29', name: 'Ngày Giải phóng' },
        { date: '2027-05-01', name: 'Quốc tế Lao động' },
      ],
      'GET /sla/holidays must return new holiday date and not old date',
    );

    // Readback via GET /sla/calendars list
    const listed = (await listCalendars()).find((c) => c.id === v2.id);
    expectSafeEqual(
      listed?.holidays.map((h) => ({ date: h.date, name: h.name })),
      [
        { date: '2027-04-29', name: 'Ngày Giải phóng' },
        { date: '2027-05-01', name: 'Quốc tế Lao động' },
      ],
      'GET /sla/calendars must return new holiday date and not old date',
    );

    // Prior v1 holidays stay immutable in DB
    const v1HolGet = await request(server)
      .get(`/api/v1/sla/holidays?calendar_id=${v1.id}`)
      .set('Cookie', adminUser.cookie);
    expect(v1HolGet.status).toBe(200);
    expectSafeEqual(
      (v1HolGet.body as HolidayResponse[]).map((h) => ({ date: h.date, name: h.name })),
      [
        { date: '2027-04-30', name: 'Ngày Giải phóng' },
        { date: '2027-05-01', name: 'Quốc tế Lao động' },
      ],
      'v1 holidays must remain immutable after changing holiday date in v2',
    );
  });

  it('T376-38: scope-refused create, hour update, and holiday update leave all existing calendar and holiday contents unchanged', async () => {
    const server = testApp.app.getHttpServer();

    const parentSt = await insertTestStation(testApp.db, { name: 'T38 Parent', type: 'OPT' });
    const ownSt = await insertTestStation(testApp.db, {
      name: 'T38 Own',
      type: 'OPT',
      parent_id: parentSt.id,
    });
    const outsideSt = await insertTestStation(testApp.db, { name: 'T38 Outside', type: 'OPT' });

    const custExisting = await insertTestCustomer(testApp.db, { name: 'T38 Existing Bank' });
    const custCreateTarget = await insertTestCustomer(testApp.db, { name: 'T38 New Bank' });

    const seedCal = async (
      customerId: number | null,
      stationId: number | null,
      weekdayStart: string,
      holidayDate: string,
      holidayName: string,
    ): Promise<WorkCalendarResponse> => {
      const res = await request(server)
        .post('/api/v1/sla/calendars')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          customer_id: customerId,
          station_id: stationId,
          weekday_start: weekdayStart,
          weekday_end: '17:30',
          saturday_start: '08:30',
          saturday_end: '12:00',
          sunday_start: null,
          sunday_end: null,
          effective_from: '2026-01-15T00:00:00+07:00',
          holidays: [{ date: holidayDate, name: holidayName }],
        });
      expect(res.status).toBe(201);
      return res.body as WorkCalendarResponse;
    };

    const parentCal = await seedCal(null, parentSt.id, '08:00', '2027-02-01', 'Parent Holiday');
    const outsideCal = await seedCal(null, outsideSt.id, '08:10', '2027-02-02', 'Outside Holiday');
    const noStationCal = await seedCal(
      custExisting.id,
      null,
      '08:20',
      '2027-02-03',
      'Customer Holiday',
    );
    await seedCal(null, ownSt.id, '08:30', '2027-02-04', 'Own Holiday');

    const role = await createCustomRole(testApp.db, {
      code: 'T38_SCOPED_SLA',
      permissions: ['sla.manage'],
    });
    const scopedUser = await createAndLoginUser(testApp.db, server, {
      username: 'm4.t38.scoped',
      full_name: 'Scoped SLA User T38',
      roleCodes: [role.code],
      stationIds: [ownSt.id],
    });

    const cases: Array<{
      label: string;
      expectedStatus: number;
      run: () => Promise<request.Response>;
    }> = [
      // Foreign station (404): create, update hours, update holidays
      {
        label: 'outside create',
        expectedStatus: 404,
        run: () =>
          request(server)
            .post('/api/v1/sla/calendars')
            .set('Cookie', scopedUser.cookie)
            .set('X-CSRF-Token', scopedUser.csrfToken)
            .send({
              customer_id: custCreateTarget.id,
              station_id: outsideSt.id,
              weekday_start: '07:00',
              weekday_end: '16:00',
              saturday_start: null,
              saturday_end: null,
              sunday_start: null,
              sunday_end: null,
              holidays: [{ date: '2027-06-01', name: 'Injected' }],
            }),
      },
      {
        label: 'outside update',
        expectedStatus: 404,
        run: () =>
          request(server)
            .put(`/api/v1/sla/calendars/${outsideCal.id}`)
            .set('Cookie', scopedUser.cookie)
            .set('X-CSRF-Token', scopedUser.csrfToken)
            .send({
              weekday_start: '07:00',
              weekday_end: '19:00',
              saturday_start: null,
              saturday_end: null,
              sunday_start: null,
              sunday_end: null,
              effective_from: '2026-06-01T00:00:00+07:00',
              base_version: outsideCal.version,
            }),
      },
      {
        label: 'outside updateHolidays',
        expectedStatus: 404,
        run: () =>
          request(server)
            .put('/api/v1/sla/holidays')
            .set('Cookie', scopedUser.cookie)
            .set('X-CSRF-Token', scopedUser.csrfToken)
            .send({
              calendar_id: outsideCal.id,
              base_version: outsideCal.version,
              holidays: [{ date: '2027-06-02', name: 'Injected Outside' }],
            }),
      },
      // Parent station (403): create, update hours, update holidays
      {
        label: 'parent create',
        expectedStatus: 403,
        run: () =>
          request(server)
            .post('/api/v1/sla/calendars')
            .set('Cookie', scopedUser.cookie)
            .set('X-CSRF-Token', scopedUser.csrfToken)
            .send({
              customer_id: custCreateTarget.id,
              station_id: parentSt.id,
              weekday_start: '07:00',
              weekday_end: '16:00',
              saturday_start: null,
              saturday_end: null,
              sunday_start: null,
              sunday_end: null,
              holidays: [{ date: '2027-06-03', name: 'Injected Parent' }],
            }),
      },
      {
        label: 'parent update',
        expectedStatus: 403,
        run: () =>
          request(server)
            .put(`/api/v1/sla/calendars/${parentCal.id}`)
            .set('Cookie', scopedUser.cookie)
            .set('X-CSRF-Token', scopedUser.csrfToken)
            .send({
              weekday_start: '07:00',
              weekday_end: '19:00',
              saturday_start: null,
              saturday_end: null,
              sunday_start: null,
              sunday_end: null,
              effective_from: '2026-06-01T00:00:00+07:00',
              base_version: parentCal.version,
            }),
      },
      {
        label: 'parent updateHolidays',
        expectedStatus: 403,
        run: () =>
          request(server)
            .put('/api/v1/sla/holidays')
            .set('Cookie', scopedUser.cookie)
            .set('X-CSRF-Token', scopedUser.csrfToken)
            .send({
              calendar_id: parentCal.id,
              base_version: parentCal.version,
              holidays: [{ date: '2027-06-04', name: 'Injected Parent Hol' }],
            }),
      },
      // No-station calendar (403): create, update hours, update holidays
      {
        label: 'no-station create',
        expectedStatus: 403,
        run: () =>
          request(server)
            .post('/api/v1/sla/calendars')
            .set('Cookie', scopedUser.cookie)
            .set('X-CSRF-Token', scopedUser.csrfToken)
            .send({
              customer_id: custCreateTarget.id,
              station_id: null,
              weekday_start: '07:00',
              weekday_end: '16:00',
              saturday_start: null,
              saturday_end: null,
              sunday_start: null,
              sunday_end: null,
              holidays: [{ date: '2027-06-05', name: 'Injected NoStation' }],
            }),
      },
      {
        label: 'no-station update',
        expectedStatus: 403,
        run: () =>
          request(server)
            .put(`/api/v1/sla/calendars/${noStationCal.id}`)
            .set('Cookie', scopedUser.cookie)
            .set('X-CSRF-Token', scopedUser.csrfToken)
            .send({
              weekday_start: '07:00',
              weekday_end: '19:00',
              saturday_start: null,
              saturday_end: null,
              sunday_start: null,
              sunday_end: null,
              effective_from: '2026-06-01T00:00:00+07:00',
              base_version: noStationCal.version,
            }),
      },
      {
        label: 'no-station updateHolidays',
        expectedStatus: 403,
        run: () =>
          request(server)
            .put('/api/v1/sla/holidays')
            .set('Cookie', scopedUser.cookie)
            .set('X-CSRF-Token', scopedUser.csrfToken)
            .send({
              calendar_id: noStationCal.id,
              base_version: noStationCal.version,
              holidays: [{ date: '2027-06-06', name: 'Injected NoStation Hol' }],
            }),
      },
    ];

    for (const tc of cases) {
      const beforeState = await captureCalendarState();
      const auditBefore = await maxAuditId();
      const res = await tc.run();
      expect(res.status, tc.label).toBe(tc.expectedStatus);
      const afterState = await captureCalendarState();
      expectSafeEqual(
        afterState,
        beforeState,
        'scope-refused write must leave every calendar and holiday content unchanged',
      );
      expectSafeEqual(
        await auditRowsAfter(auditBefore),
        [],
        'scope-refused write must leave audit_log unchanged',
      );
    }
  });

  it('T376-40: PUT /sla/calendars/:id audits each of the six hour cells and effective_from with exact old and new values', async () => {
    const server = testApp.app.getHttpServer();
    const custAudit = await insertTestCustomer(testApp.db, { name: 'Calendar Audit Hours 376' });

    const cur = {
      id: 0,
      version: 1,
      weekday_start: '08:00',
      weekday_end: '17:00',
      saturday_start: '08:30',
      saturday_end: '12:30',
      sunday_start: '09:00',
      sunday_end: '13:00',
      effective_from: '2026-02-01T00:00:00+07:00',
    };

    const seedRes = await request(server)
      .post('/api/v1/sla/calendars')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        customer_id: custAudit.id,
        station_id: null,
        weekday_start: cur.weekday_start,
        weekday_end: cur.weekday_end,
        saturday_start: cur.saturday_start,
        saturday_end: cur.saturday_end,
        sunday_start: cur.sunday_start,
        sunday_end: cur.sunday_end,
        effective_from: cur.effective_from,
        holidays: [{ date: '2027-01-01', name: 'Tết' }],
      });
    expect(seedRes.status).toBe(201);
    cur.id = (seedRes.body as WorkCalendarResponse).id;

    type CalendarAuditField =
      | 'weekday_start'
      | 'weekday_end'
      | 'saturday_start'
      | 'saturday_end'
      | 'sunday_start'
      | 'sunday_end'
      | 'effective_from';

    const steps: Array<{ field: CalendarAuditField; nextValue: string }> = [
      { field: 'weekday_start', nextValue: '08:15' },
      { field: 'weekday_end', nextValue: '17:45' },
      { field: 'saturday_start', nextValue: '08:45' },
      { field: 'saturday_end', nextValue: '13:15' },
      { field: 'sunday_start', nextValue: '09:30' },
      { field: 'sunday_end', nextValue: '14:00' },
      { field: 'effective_from', nextValue: '2026-05-01T00:00:00+07:00' },
    ];

    for (const step of steps) {
      const prevValue = cur[step.field];
      const prevVersion = cur.version;
      const prevId = cur.id;

      const [prevDbRow] = await testApp.db
        .select()
        .from(workCalendars)
        .where(eq(workCalendars.id, prevId));
      expect(prevDbRow).toBeDefined();

      const payload = {
        weekday_start: cur.weekday_start,
        weekday_end: cur.weekday_end,
        saturday_start: cur.saturday_start,
        saturday_end: cur.saturday_end,
        sunday_start: cur.sunday_start,
        sunday_end: cur.sunday_end,
        effective_from: cur.effective_from,
        base_version: prevVersion,
        [step.field]: step.nextValue,
      };

      const auditBefore = await maxAuditId();
      const res = await request(server)
        .put(`/api/v1/sla/calendars/${prevId}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send(payload);
      expect(res.status).toBe(200);
      const updated = res.body as WorkCalendarResponse;

      expectSafe(updated.id !== prevId, 'calendar update must insert a new row id');
      expectSafe(updated.version === prevVersion + 1, 'calendar update must bump version by 1');
      expectSafe(
        updated[step.field] === step.nextValue,
        'calendar PUT response must contain updated cell value',
      );

      // Prior version row in DB stays immutable
      const [prevDbAfter] = await testApp.db
        .select()
        .from(workCalendars)
        .where(eq(workCalendars.id, prevId));
      expectSafeEqual(prevDbAfter, prevDbRow, 'prior calendar version row must remain immutable');

      const actualAudit = await auditRowsAfter(auditBefore);
      const expectedAudit = [
        {
          entity: 'work_calendar',
          entity_id: String(updated.id),
          field: step.field,
          old_value: prevValue,
          new_value: step.nextValue,
          user_id: adminUser.id,
          source: 'WEB',
        },
        {
          entity: 'work_calendar',
          entity_id: String(updated.id),
          field: 'version',
          old_value: String(prevVersion),
          new_value: String(prevVersion + 1),
          user_id: adminUser.id,
          source: 'WEB',
        },
      ].sort((a, b) => a.field.localeCompare(b.field));

      expectSafeEqual(
        actualAudit,
        expectedAudit,
        'calendar cell update must audit exact changed field and version',
      );

      cur[step.field] = step.nextValue;
      cur.version = updated.version;
      cur.id = updated.id;
    }

    // Final GET readback matches all 7 updated fields
    const finalCal = await getCalendarById(cur.id);
    expectSafe(
      finalCal.weekday_start === '08:15' &&
        finalCal.weekday_end === '17:45' &&
        finalCal.saturday_start === '08:45' &&
        finalCal.saturday_end === '13:15' &&
        finalCal.sunday_start === '09:30' &&
        finalCal.sunday_end === '14:00' &&
        finalCal.effective_from === '2026-05-01T00:00:00+07:00' &&
        finalCal.version === 8,
      'GET must return all seven updated calendar fields',
    );
  });
});
