import { asc, desc, eq, gt } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';
import { auditLog } from '../../src/modules/m1-platform/schema.js';
import { CalendarsService } from '../../src/modules/m4-sla-config/calendars.service.js';
import { holidays, workCalendars } from '../../src/modules/m4-sla-config/schema.js';
import {
  createAndLoginUser,
  insertTestCustomer,
  insertTestStation,
  type LoggedInTestUser,
} from '../helpers/rbac.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { expectSafeMatch } from '../helpers/auth-assertions.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';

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
  created_at: string;
  updated_at: string;
}

describe('M4 Work Calendars & Holidays (e2e)', { timeout: 20_000 }, () => {
  let testApp: TestApp;
  let adminUser: LoggedInTestUser;
  let coordUser: LoggedInTestUser;
  let customerAId: number;
  let customerBId: number;
  let stationHnId: number;

  beforeAll(async () => {
    testApp = await createTestApp();
    const server = testApp.app.getHttpServer();
    const hn = await insertTestStation(testApp.db, { name: 'HN', type: 'OPT' });
    stationHnId = hn.id;

    const custA = await insertTestCustomer(testApp.db, { name: 'Calendar Bank A' });
    const custB = await insertTestCustomer(testApp.db, { name: 'Calendar Bank B' });
    customerAId = custA.id;
    customerBId = custB.id;

    adminUser = await createAndLoginUser(testApp.db, server, {
      username: 'm4.cal.admin',
      full_name: 'Admin Calendars',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
    coordUser = await createAndLoginUser(testApp.db, server, {
      username: 'm4.cal.coord',
      full_name: 'Coord Calendars',
      roleCodes: ['COORD'],
      stationIds: [hn.id],
    });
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

  afterAll(async () => {
    await testApp.close();
  });

  it('seeds default calendar, creates customer calendar, versions holidays & base-copy PUT, preserves immutability, and enforces STALE_VERSION + no-op', async () => {
    const server = testApp.app.getHttpServer();
    const calendarsService = testApp.app.get(CalendarsService);

    // 1. Default system calendar exists
    const listRes = await request(server)
      .get('/api/v1/sla/calendars')
      .set('Cookie', adminUser.cookie);
    expect(listRes.status).toBe(200);
    const seeded = listRes.body as WorkCalendarResponse[];
    expect(seeded.length).toBe(1);
    expectSafeMatch(
      seeded[0],
      {
        customer_id: null,
        station_id: null,
        weekday_start: '08:30',
        weekday_end: '18:00',
        saturday_start: '08:30',
        saturday_end: '12:00',
        sunday_start: null,
        sunday_end: null,
        timezone: '+07:00',
        version: 1,
        effective_from: '2000-01-01T00:00:00+07:00',
        holidays: [],
      },
      'seeded[0] must match the expected value (value withheld)',
    );

    // 2. Create calendar for customer A (accepts past effective_from)
    const pastEffective = '2025-01-01T00:00:00+07:00';
    const auditBeforeV1 = await maxAuditId();
    const createRes = await request(server)
      .post('/api/v1/sla/calendars')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        customer_id: customerAId,
        station_id: null,
        weekday_start: '08:00',
        weekday_end: '17:30',
        saturday_start: '08:00',
        saturday_end: '12:00',
        sunday_start: null,
        sunday_end: null,
        timezone: '+07:00',
        effective_from: pastEffective,
        holidays: [],
      });
    expect(createRes.status).toBe(201);
    const v1 = createRes.body as WorkCalendarResponse;
    expect(v1.version).toBe(1);
    expectSafe(
      Object.is(v1.effective_from, pastEffective),
      'v1.effective_from must match the expected value (value withheld)',
    );
    expectSafeEqual(v1.holidays, [], 'v1.holidays must match the expected value (value withheld)');

    // Capture DB snapshot of v1 IMMEDIATELY after POST (Review round 2 item 3)
    const [dbV1Before] = await testApp.db
      .select()
      .from(workCalendars)
      .where(eq(workCalendars.id, v1.id));
    const dbV1HolidaysBefore = await testApp.db
      .select()
      .from(holidays)
      .where(eq(holidays.calendar_id, v1.id))
      .orderBy(asc(holidays.date));
    expect(dbV1Before).toBeDefined();
    expectSafeEqual(dbV1HolidaysBefore, [], 'new calendar version 1 must have no holiday row');

    // Verify exact audit_log rows for v1 create
    const v1Audit = await auditRowsAfter(auditBeforeV1);
    expect(v1Audit.length).toBe(9);
    expectSafeEqual(
      v1Audit,
      [
        {
          entity: 'work_calendar',
          entity_id: String(v1.id),
          field: 'customer_id',
          old_value: null,
          new_value: String(customerAId),
          user_id: adminUser.id,
          source: 'WEB',
        },
        {
          entity: 'work_calendar',
          entity_id: String(v1.id),
          field: 'effective_from',
          old_value: null,
          new_value: pastEffective,
          user_id: adminUser.id,
          source: 'WEB',
        },
        {
          entity: 'work_calendar',
          entity_id: String(v1.id),
          field: 'holidays',
          old_value: null,
          new_value: '[]',
          user_id: adminUser.id,
          source: 'WEB',
        },
        {
          entity: 'work_calendar',
          entity_id: String(v1.id),
          field: 'saturday_end',
          old_value: null,
          new_value: '12:00',
          user_id: adminUser.id,
          source: 'WEB',
        },
        {
          entity: 'work_calendar',
          entity_id: String(v1.id),
          field: 'saturday_start',
          old_value: null,
          new_value: '08:00',
          user_id: adminUser.id,
          source: 'WEB',
        },
        {
          entity: 'work_calendar',
          entity_id: String(v1.id),
          field: 'timezone',
          old_value: null,
          new_value: '+07:00',
          user_id: adminUser.id,
          source: 'WEB',
        },
        {
          entity: 'work_calendar',
          entity_id: String(v1.id),
          field: 'version',
          old_value: null,
          new_value: '1',
          user_id: adminUser.id,
          source: 'WEB',
        },
        {
          entity: 'work_calendar',
          entity_id: String(v1.id),
          field: 'weekday_end',
          old_value: null,
          new_value: '17:30',
          user_id: adminUser.id,
          source: 'WEB',
        },
        {
          entity: 'work_calendar',
          entity_id: String(v1.id),
          field: 'weekday_start',
          old_value: null,
          new_value: '08:00',
          user_id: adminUser.id,
          source: 'WEB',
        },
      ],
      'calendar v1 create must audit all 9 fields',
    );

    // 3. Second POST for the same scope -> 409 CONFLICT
    const dupScopeRes = await request(server)
      .post('/api/v1/sla/calendars')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        customer_id: customerAId,
        station_id: null,
        weekday_start: '08:00',
        weekday_end: '17:30',
        saturday_start: null,
        saturday_end: null,
        sunday_start: null,
        sunday_end: null,
        holidays: [],
      });
    expect(dupScopeRes.status).toBe(409);
    expectSafe(
      Object.is((dupScopeRes.body as { code: string }).code, 'CONFLICT'),
      'dupScopeRes.body.code must match the expected value (value withheld)',
    );

    // 4. PUT /sla/holidays adds 2027-01-01 -> v2 has holiday, v1 remains untouched
    const auditBeforeV2 = await maxAuditId();
    const holV2Res = await request(server)
      .put('/api/v1/sla/holidays')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        calendar_id: v1.id,
        base_version: 1,
        effective_from: '2026-01-01T00:00:00+07:00',
        holidays: [{ date: '2027-01-01', name: " 'Tết Dương lịch " }],
      });
    expect(holV2Res.status).toBe(200);
    const v2 = holV2Res.body as WorkCalendarResponse;
    expect(v2.version).toBe(2);
    expectSafe(
      Object.is(v2.weekday_start, '08:00'),
      'v2.weekday_start must match the expected value (value withheld)',
    );
    expectSafe(
      Object.is(v2.weekday_end, '17:30'),
      'v2.weekday_end must match the expected value (value withheld)',
    );
    expect(v2.holidays.length).toBe(1);
    expectSafeMatch(
      v2.holidays[0],
      {
        date: '2027-01-01',
        name: 'Tết Dương lịch',
      },
      'v2.holidays[0] must match the expected value (value withheld)',
    );

    // Check GET /sla/holidays?calendar_id= for v1 and v2
    const holV1Get = await request(server)
      .get(`/api/v1/sla/holidays?calendar_id=${v1.id}`)
      .set('Cookie', adminUser.cookie);
    expect(holV1Get.status).toBe(200);
    expectSafeEqual(
      holV1Get.body,
      [],
      'holV1Get body must equal the expected value (body withheld)',
    );

    const holV2Get = await request(server)
      .get(`/api/v1/sla/holidays?calendar_id=${v2.id}`)
      .set('Cookie', adminUser.cookie);
    expect(holV2Get.status).toBe(200);
    expectSafeEqual(
      (holV2Get.body as HolidayResponse[]).map((h) => h.date),
      ['2027-01-01'],
      'holV2Get.body.map h must match the expected value (value withheld)',
    );

    // Verify v1 is still identical to its post-POST snapshot right after v2 creation (Review round 2 item 3)
    const [dbV1AfterV2] = await testApp.db
      .select()
      .from(workCalendars)
      .where(eq(workCalendars.id, v1.id));
    const dbV1HolidaysAfterV2 = await testApp.db
      .select()
      .from(holidays)
      .where(eq(holidays.calendar_id, v1.id))
      .orderBy(asc(holidays.date));
    expectSafeEqual(dbV1AfterV2, dbV1Before, 'calendar v1 row must be unchanged after creating v2');
    expectSafeEqual(
      dbV1HolidaysAfterV2,
      dbV1HolidaysBefore,
      'calendar v1 holidays must be unchanged after creating v2',
    );

    // Capture DB snapshot of v2 right after v2 creation (before v3/v4)
    const [dbV2Before] = await testApp.db
      .select()
      .from(workCalendars)
      .where(eq(workCalendars.id, v2.id));
    const dbV2HolidaysBefore = await testApp.db
      .select()
      .from(holidays)
      .where(eq(holidays.calendar_id, v2.id))
      .orderBy(asc(holidays.date));
    expect(dbV2Before).toBeDefined();
    expect(dbV2HolidaysBefore.length).toBe(1);

    // Verify exact audit_log rows for v2 holiday update
    const v2Audit = await auditRowsAfter(auditBeforeV2);
    expect(v2Audit.length).toBe(3);
    expectSafeEqual(
      v2Audit,
      [
        {
          entity: 'work_calendar',
          entity_id: String(v2.id),
          field: 'effective_from',
          old_value: pastEffective,
          new_value: '2026-01-01T00:00:00+07:00',
          user_id: adminUser.id,
          source: 'WEB',
        },
        {
          entity: 'work_calendar',
          entity_id: String(v2.id),
          field: 'holidays',
          old_value: '[]',
          new_value: JSON.stringify([{ date: '2027-01-01', name: 'Tết Dương lịch' }]),
          user_id: adminUser.id,
          source: 'WEB',
        },
        {
          entity: 'work_calendar',
          entity_id: String(v2.id),
          field: 'version',
          old_value: '1',
          new_value: '2',
          user_id: adminUser.id,
          source: 'WEB',
        },
      ],
      'calendar v2 holiday update must audit effective_from, holidays, and version',
    );

    // 5. Latest id with an old base_version -> 409 STALE_VERSION
    const staleHolRes = await send('put', '/api/v1/sla/holidays', {
      calendar_id: v2.id,
      base_version: 1,
      holidays: [{ date: '2027-04-30', name: '30/4' }],
    });
    expect(staleHolRes.status).toBe(409);
    expectSafeMatch(
      staleHolRes.body,
      {
        code: 'STALE_VERSION',
        details: { current_version: 2 },
      },
      'staleHolRes body must match the expected value (body withheld)',
    );

    // 6. No-op PUT with identical hours & normalized holidays (no effective_from) -> no new version, no audit rows
    const auditBeforeNoop = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity, 'work_calendar'));

    const noopRes = await request(server)
      .put(`/api/v1/sla/calendars/${v2.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        weekday_start: '08:00',
        weekday_end: '17:30',
        saturday_start: '08:00',
        saturday_end: '12:00',
        sunday_start: null,
        sunday_end: null,
        timezone: '+07:00',
        base_version: 2,
        holidays: [{ date: '2027-01-01', name: "''Tết Dương lịch " }],
      });
    expect(noopRes.status).toBe(200);
    expect((noopRes.body as WorkCalendarResponse).version).toBe(2);

    const auditAfterNoop = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity, 'work_calendar'));
    expect(auditAfterNoop.length).toBe(auditBeforeNoop.length);

    // 7. Create v3 with effective_from next year, then PUT from v3 (base_version: 3, effective_from today) -> v4
    const nextYear = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
    const v3Res = await request(server)
      .put(`/api/v1/sla/calendars/${v2.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        weekday_start: '09:00',
        weekday_end: '18:00',
        saturday_start: null,
        saturday_end: null,
        sunday_start: null,
        sunday_end: null,
        timezone: '+07:00',
        effective_from: nextYear,
        base_version: 2,
        holidays: [{ date: '2028-01-01', name: 'New Year 2028' }],
      });
    expect(v3Res.status).toBe(200);
    const v3 = v3Res.body as WorkCalendarResponse;
    expect(v3.version).toBe(3);

    // v2 is still in effect but no longer the latest: PUT from v2 -> 409 (#154); edit from v3 instead
    const todayIso = new Date(Date.now() - 60_000).toISOString();
    const fromV2Res = await send('put', `/api/v1/sla/calendars/${v2.id}`, {
      ...newHours,
      effective_from: todayIso,
      base_version: 3,
    });
    expect(fromV2Res.status).toBe(409);
    expectSafeMatch(
      fromV2Res.body,
      {
        code: 'STALE_VERSION',
        details: { current_version: 3 },
      },
      'fromV2Res body must match the expected value (body withheld)',
    );

    const v4Res = await request(server)
      .put(`/api/v1/sla/calendars/${v3.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        weekday_start: '08:15',
        weekday_end: '17:45',
        saturday_start: '08:15',
        saturday_end: '12:00',
        sunday_start: null,
        sunday_end: null,
        timezone: '+07:00',
        effective_from: todayIso,
        base_version: 3,
        holidays: [{ date: '2027-01-01', name: 'Tết Dương lịch' }],
      });
    expect(v4Res.status).toBe(200);
    const v4 = v4Res.body as WorkCalendarResponse;
    expect(v4.version).toBe(4);
    expectSafeEqual(
      v4.holidays.map((h) => h.date),
      ['2027-01-01'],
      'v4.holidays.map h must match the expected value (value withheld)',
    );

    // resolve(customerAId, null, now) returns v4 (v3 is next year)
    const resolved = await calendarsService.resolve(customerAId, null, new Date());
    expectSafe(
      Object.is(resolved.calendarId, v4.id),
      'resolved.calendarId must match the expected value (value withheld)',
    );
    expect(resolved.version).toBe(4);
    expectSafeEqual(
      resolved.weekday,
      ['08:15', '17:45'],
      'resolved.weekday must match the expected value (value withheld)',
    );
    expectSafeEqual(
      resolved.holidays,
      ['2027-01-01'],
      'resolved.holidays must match the expected value (value withheld)',
    );

    // Re-read v1, v1 holidays, v2, and v2 holidays from DB after v3/v4 and compare EVERY field
    const [dbV1After] = await testApp.db
      .select()
      .from(workCalendars)
      .where(eq(workCalendars.id, v1.id));
    const dbV1HolidaysAfter = await testApp.db
      .select()
      .from(holidays)
      .where(eq(holidays.calendar_id, v1.id))
      .orderBy(asc(holidays.date));
    const [dbV2After] = await testApp.db
      .select()
      .from(workCalendars)
      .where(eq(workCalendars.id, v2.id));
    const dbV2HolidaysAfter = await testApp.db
      .select()
      .from(holidays)
      .where(eq(holidays.calendar_id, v2.id))
      .orderBy(asc(holidays.date));
    expectSafeEqual(
      dbV1After,
      dbV1Before,
      'calendar v1 row must be unchanged after a later version',
    );
    expectSafeEqual(
      dbV1HolidaysAfter,
      dbV1HolidaysBefore,
      'calendar v1 holidays must be unchanged after a later version',
    );
    expectSafeEqual(
      dbV2After,
      dbV2Before,
      'calendar v2 row must be unchanged after a later version',
    );
    expectSafeEqual(
      dbV2HolidaysAfter,
      dbV2HolidaysBefore,
      'calendar v2 holidays must be unchanged after a later version',
    );

    // GET /sla/calendars/:id reads v2 accurately
    const getV2 = await request(server)
      .get(`/api/v1/sla/calendars/${v2.id}`)
      .set('Cookie', adminUser.cookie);
    expect(getV2.status).toBe(200);
    expect((getV2.body as WorkCalendarResponse).version).toBe(2);
    expectSafeEqual(
      (getV2.body as WorkCalendarResponse).holidays.map((h) => h.date),
      ['2027-01-01'],
      'getV2.body.holidays.map h must match the expected value (value withheld)',
    );

    // GET /sla/calendars returns only the latest version (v4) for customer A scope
    const listAfterRes = await request(server)
      .get('/api/v1/sla/calendars')
      .set('Cookie', adminUser.cookie);
    expect(listAfterRes.status).toBe(200);
    const custACals = (listAfterRes.body as WorkCalendarResponse[]).filter(
      (c) => c.customer_id === customerAId && c.station_id === null,
    );
    expect(custACals.length).toBe(1);
    expect(custACals[0]?.version).toBe(4);

    // PUT /sla/holidays with multiple holidays, then reversed order -> no-op (no new version, no audit)
    const multiHolRes = await request(server)
      .put('/api/v1/sla/holidays')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        calendar_id: v4.id,
        base_version: 4,
        holidays: [
          { date: '2027-04-30', name: 'Ngày Giải phóng' },
          { date: '2027-01-01', name: 'Tết Dương lịch' },
        ],
      });
    expect(multiHolRes.status).toBe(200);
    const v5 = multiHolRes.body as WorkCalendarResponse;
    expect(v5.version).toBe(5);
    expectSafeEqual(
      v5.holidays.map((h) => h.date),
      ['2027-01-01', '2027-04-30'],
      'v5.holidays.map h must match the expected value (value withheld)',
    );

    const auditBeforeReordered = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity, 'work_calendar'));
    const reorderedNoop = await request(server)
      .put('/api/v1/sla/holidays')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        calendar_id: v5.id,
        base_version: 5,
        holidays: [
          { date: '2027-01-01', name: " 'Tết Dương lịch " },
          { date: '2027-04-30', name: 'Ngày Giải phóng' },
        ],
      });
    expect(reorderedNoop.status).toBe(200);
    expect((reorderedNoop.body as WorkCalendarResponse).version).toBe(5);
    const auditAfterReordered = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity, 'work_calendar'));
    expect(auditAfterReordered.length).toBe(auditBeforeReordered.length);

    // 8. Only changing effective_from on PUT /calendars -> creates v6 + exact 2 audit rows (effective_from + version)
    const newEff = '2026-07-01T00:00:00+07:00';
    const auditBeforeV6 = await maxAuditId();
    const effOnlyRes = await request(server)
      .put(`/api/v1/sla/calendars/${v5.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        weekday_start: v5.weekday_start,
        weekday_end: v5.weekday_end,
        saturday_start: v5.saturday_start,
        saturday_end: v5.saturday_end,
        sunday_start: v5.sunday_start,
        sunday_end: v5.sunday_end,
        timezone: '+07:00',
        effective_from: newEff,
        base_version: 5,
        holidays: [
          { date: '2027-01-01', name: 'Tết Dương lịch' },
          { date: '2027-04-30', name: 'Ngày Giải phóng' },
        ],
      });
    expect(effOnlyRes.status).toBe(200);
    const v6 = effOnlyRes.body as WorkCalendarResponse;
    expect(v6.version).toBe(6);
    expectSafe(
      Object.is(v6.effective_from, newEff),
      'v6.effective_from must match the expected value (value withheld)',
    );

    const v6Audit = await auditRowsAfter(auditBeforeV6);
    expect(v6Audit.length).toBe(2);
    expectSafeEqual(
      v6Audit,
      [
        {
          entity: 'work_calendar',
          entity_id: String(v6.id),
          field: 'effective_from',
          old_value: v5.effective_from,
          new_value: newEff,
          user_id: adminUser.id,
          source: 'WEB',
        },
        {
          entity: 'work_calendar',
          entity_id: String(v6.id),
          field: 'version',
          old_value: '5',
          new_value: '6',
          user_id: adminUser.id,
          source: 'WEB',
        },
      ],
      'calendar v6 effective_from update must audit effective_from and version',
    );

    const auditBeforeSameEff = await maxAuditId();
    const sameEffNoop = await request(server)
      .put(`/api/v1/sla/calendars/${v6.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        weekday_start: v6.weekday_start,
        weekday_end: v6.weekday_end,
        saturday_start: v6.saturday_start,
        saturday_end: v6.saturday_end,
        sunday_start: v6.sunday_start,
        sunday_end: v6.sunday_end,
        timezone: '+07:00',
        effective_from: v6.effective_from,
        base_version: 6,
        holidays: [
          { date: '2027-01-01', name: 'Tết Dương lịch' },
          { date: '2027-04-30', name: 'Ngày Giải phóng' },
        ],
      });
    expect(sameEffNoop.status).toBe(200);
    expect((sameEffNoop.body as WorkCalendarResponse).version).toBe(6);
    expectSafeEqual(
      await auditRowsAfter(auditBeforeSameEff),
      [],
      'same effective date rejection must not add an audit row',
    );

    // 9. PUT /sla/holidays changing ONLY effective_from (holidays identical) -> creates v7 + exact 2 audit rows (Review round 2 item 2)
    const newHolEff = '2026-08-01T00:00:00+07:00';
    const auditBeforeV7 = await maxAuditId();
    const holEffOnlyRes = await request(server)
      .put('/api/v1/sla/holidays')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        calendar_id: v6.id,
        base_version: 6,
        effective_from: newHolEff,
        holidays: [
          { date: '2027-01-01', name: 'Tết Dương lịch' },
          { date: '2027-04-30', name: 'Ngày Giải phóng' },
        ],
      });
    expect(holEffOnlyRes.status).toBe(200);
    const v7 = holEffOnlyRes.body as WorkCalendarResponse;
    expect(v7.version).toBe(7);
    expectSafe(
      Object.is(v7.effective_from, newHolEff),
      'v7.effective_from must match the expected value (value withheld)',
    );

    const v7Audit = await auditRowsAfter(auditBeforeV7);
    expect(v7Audit.length).toBe(2);
    expectSafeEqual(
      v7Audit,
      [
        {
          entity: 'work_calendar',
          entity_id: String(v7.id),
          field: 'effective_from',
          old_value: newEff,
          new_value: newHolEff,
          user_id: adminUser.id,
          source: 'WEB',
        },
        {
          entity: 'work_calendar',
          entity_id: String(v7.id),
          field: 'version',
          old_value: '6',
          new_value: '7',
          user_id: adminUser.id,
          source: 'WEB',
        },
      ],
      'calendar v7 holiday effective_from update must audit effective_from and version',
    );
  });

  it('truncates effective_from to whole seconds on POST, PUT /calendars, and PUT /holidays so round-trip is a no-op (Item 2)', async () => {
    const server = testApp.app.getHttpServer();
    const custSec = await insertTestCustomer(testApp.db, { name: 'Second Precision Bank' });

    // POST with .500ms effective_from
    const postRes = await request(server)
      .post('/api/v1/sla/calendars')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        customer_id: custSec.id,
        station_id: null,
        weekday_start: '08:00',
        weekday_end: '17:00',
        saturday_start: null,
        saturday_end: null,
        sunday_start: null,
        sunday_end: null,
        timezone: '+07:00',
        effective_from: '2026-03-01T08:00:00.500+07:00',
        holidays: [{ date: '2026-05-01', name: 'Labor Day' }],
      });
    expect(postRes.status).toBe(201);
    const v1 = postRes.body as WorkCalendarResponse;
    expectSafe(
      Object.is(v1.effective_from, '2026-03-01T08:00:00+07:00'),
      'v1.effective_from must match the expected value (value withheld)',
    );

    // PUT /sla/calendars/:id sending back the exact effective_from returned by API -> no-op
    const auditBeforeCalPut = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity, 'work_calendar'));
    const roundTripCal = await request(server)
      .put(`/api/v1/sla/calendars/${v1.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        weekday_start: '08:00',
        weekday_end: '17:00',
        saturday_start: null,
        saturday_end: null,
        sunday_start: null,
        sunday_end: null,
        timezone: '+07:00',
        effective_from: v1.effective_from,
        base_version: 1,
        holidays: [{ date: '2026-05-01', name: 'Labor Day' }],
      });
    expect(roundTripCal.status).toBe(200);
    expect((roundTripCal.body as WorkCalendarResponse).version).toBe(1);
    const auditAfterCalPut = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity, 'work_calendar'));
    expect(auditAfterCalPut.length).toBe(auditBeforeCalPut.length);

    // PUT /sla/holidays with .750ms effective_from -> creates v2, then round-trip -> no-op
    const holV2Res = await request(server)
      .put('/api/v1/sla/holidays')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        calendar_id: v1.id,
        base_version: 1,
        effective_from: '2026-03-02T09:00:00.750+07:00',
        holidays: [{ date: '2026-09-02', name: 'National Day' }],
      });
    expect(holV2Res.status).toBe(200);
    const v2 = holV2Res.body as WorkCalendarResponse;
    expect(v2.version).toBe(2);
    expectSafe(
      Object.is(v2.effective_from, '2026-03-02T09:00:00+07:00'),
      'v2.effective_from must match the expected value (value withheld)',
    );

    const auditBeforeHolPut = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity, 'work_calendar'));
    const roundTripHol = await request(server)
      .put('/api/v1/sla/holidays')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        calendar_id: v2.id,
        base_version: 2,
        effective_from: v2.effective_from,
        holidays: [{ date: '2026-09-02', name: 'National Day' }],
      });
    expect(roundTripHol.status).toBe(200);
    expect((roundTripHol.body as WorkCalendarResponse).version).toBe(2);
    const auditAfterHolPut = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity, 'work_calendar'));
    expect(auditAfterHolPut.length).toBe(auditBeforeHolPut.length);
  });

  it('validates HH:MM, paired weekend nulls, duplicate holidays, effective_from tz, 404 refs, and blocks COORD with 403', async () => {
    const server = testApp.app.getHttpServer();

    // COORD -> 403 on all calendar & holiday endpoints
    expect(
      (await request(server).get('/api/v1/sla/calendars').set('Cookie', coordUser.cookie)).status,
    ).toBe(403);
    expect(
      (await request(server).get('/api/v1/sla/calendars/1').set('Cookie', coordUser.cookie)).status,
    ).toBe(403);
    expect(
      (
        await request(server)
          .post('/api/v1/sla/calendars')
          .set('Cookie', coordUser.cookie)
          .set('X-CSRF-Token', coordUser.csrfToken)
          .send({
            weekday_start: '08:00',
            weekday_end: '17:00',
            saturday_start: null,
            saturday_end: null,
            sunday_start: null,
            sunday_end: null,
          })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(server)
          .put('/api/v1/sla/calendars/1')
          .set('Cookie', coordUser.cookie)
          .set('X-CSRF-Token', coordUser.csrfToken)
          .send({
            weekday_start: '08:00',
            weekday_end: '17:00',
            saturday_start: null,
            saturday_end: null,
            sunday_start: null,
            sunday_end: null,
            base_version: 1,
          })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(server)
          .get('/api/v1/sla/holidays?calendar_id=1')
          .set('Cookie', coordUser.cookie)
      ).status,
    ).toBe(403);
    expect(
      (
        await request(server)
          .put('/api/v1/sla/holidays')
          .set('Cookie', coordUser.cookie)
          .set('X-CSRF-Token', coordUser.csrfToken)
          .send({ calendar_id: 1, base_version: 1, holidays: [] })
      ).status,
    ).toBe(403);

    const validBase = {
      customer_id: customerBId,
      station_id: stationHnId,
      weekday_start: '08:30',
      weekday_end: '18:00',
      saturday_start: null,
      saturday_end: null,
      sunday_start: null,
      sunday_end: null,
      timezone: '+07:00',
      holidays: [] as Array<{ date: string; name: string }>,
    };

    // Missing customer_id or station_id on POST /sla/calendars -> 400 VALIDATION_FAILED (Item 1)
    const missingCustomerId = {
      station_id: stationHnId,
      weekday_start: validBase.weekday_start,
      weekday_end: validBase.weekday_end,
      saturday_start: validBase.saturday_start,
      saturday_end: validBase.saturday_end,
      sunday_start: validBase.sunday_start,
      sunday_end: validBase.sunday_end,
      timezone: validBase.timezone,
      holidays: validBase.holidays,
    };
    const missingCustRes = await request(server)
      .post('/api/v1/sla/calendars')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send(missingCustomerId);
    expect(missingCustRes.status).toBe(400);
    expectSafe(
      Object.is((missingCustRes.body as { code: string }).code, 'VALIDATION_FAILED'),
      'missingCustRes.body.code must match the expected value (value withheld)',
    );

    const missingStationId = {
      customer_id: customerBId,
      weekday_start: validBase.weekday_start,
      weekday_end: validBase.weekday_end,
      saturday_start: validBase.saturday_start,
      saturday_end: validBase.saturday_end,
      sunday_start: validBase.sunday_start,
      sunday_end: validBase.sunday_end,
      timezone: validBase.timezone,
      holidays: validBase.holidays,
    };
    const missingStRes = await request(server)
      .post('/api/v1/sla/calendars')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send(missingStationId);
    expect(missingStRes.status).toBe(400);
    expectSafe(
      Object.is((missingStRes.body as { code: string }).code, 'VALIDATION_FAILED'),
      'missingStRes.body.code must match the expected value (value withheld)',
    );

    // Explicit null customer_id with valid station_id -> 201 (Item 1)
    const explicitNullCustRes = await request(server)
      .post('/api/v1/sla/calendars')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({ ...validBase, customer_id: null, station_id: stationHnId });
    expect(explicitNullCustRes.status).toBe(201);
    const stationOnlyCal = explicitNullCustRes.body as WorkCalendarResponse;

    // PUT /sla/calendars/:id changing customer_id or station_id -> 400 (Item 10)
    const changeCustScopeRes = await request(server)
      .put(`/api/v1/sla/calendars/${stationOnlyCal.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        customer_id: customerBId,
        station_id: stationHnId,
        weekday_start: '08:30',
        weekday_end: '18:00',
        saturday_start: null,
        saturday_end: null,
        sunday_start: null,
        sunday_end: null,
        base_version: 1,
      });
    expect(changeCustScopeRes.status).toBe(400);
    expectSafe(
      Object.is((changeCustScopeRes.body as { code: string }).code, 'VALIDATION_FAILED'),
      'changeCustScopeRes.body.code must match the expected value (value withheld)',
    );

    const changeStationScopeRes = await request(server)
      .put(`/api/v1/sla/calendars/${stationOnlyCal.id}`)
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        customer_id: null,
        station_id: null,
        weekday_start: '08:30',
        weekday_end: '18:00',
        saturday_start: null,
        saturday_end: null,
        sunday_start: null,
        sunday_end: null,
        base_version: 1,
      });
    expect(changeStationScopeRes.status).toBe(400);
    expectSafe(
      Object.is((changeStationScopeRes.body as { code: string }).code, 'VALIDATION_FAILED'),
      'changeStationScopeRes.body.code must match the expected value (value withheld)',
    );

    // PUT /sla/calendars/:id with non-existent id -> 404 (Item 10)
    const putMissingCalRes = await request(server)
      .put('/api/v1/sla/calendars/999999')
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send({
        weekday_start: '08:30',
        weekday_end: '18:00',
        saturday_start: null,
        saturday_end: null,
        sunday_start: null,
        sunday_end: null,
        base_version: 1,
      });
    expect(putMissingCalRes.status).toBe(404);

    // Half-null saturday -> 400
    expect(
      (
        await request(server)
          .post('/api/v1/sla/calendars')
          .set('Cookie', adminUser.cookie)
          .set('X-CSRF-Token', adminUser.csrfToken)
          .send({ ...validBase, saturday_start: '08:30', saturday_end: null })
      ).status,
    ).toBe(400);

    // Missing saturday_start (not null) -> 400 (Trap 2)
    const missingSatStart = {
      customer_id: validBase.customer_id,
      station_id: validBase.station_id,
      weekday_start: validBase.weekday_start,
      weekday_end: validBase.weekday_end,
      saturday_end: validBase.saturday_end,
      sunday_start: validBase.sunday_start,
      sunday_end: validBase.sunday_end,
      timezone: validBase.timezone,
      holidays: validBase.holidays,
    };
    expect(
      (
        await request(server)
          .post('/api/v1/sla/calendars')
          .set('Cookie', adminUser.cookie)
          .set('X-CSRF-Token', adminUser.csrfToken)
          .send(missingSatStart)
      ).status,
    ).toBe(400);

    // weekday_end < weekday_start -> 400
    expect(
      (
        await request(server)
          .post('/api/v1/sla/calendars')
          .set('Cookie', adminUser.cookie)
          .set('X-CSRF-Token', adminUser.csrfToken)
          .send({ ...validBase, weekday_start: '08:30', weekday_end: '08:00' })
      ).status,
    ).toBe(400);

    // Invalid HH:MM formats (8:30, 24:00) -> 400
    expect(
      (
        await request(server)
          .post('/api/v1/sla/calendars')
          .set('Cookie', adminUser.cookie)
          .set('X-CSRF-Token', adminUser.csrfToken)
          .send({ ...validBase, weekday_start: '8:30', weekday_end: '18:00' })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(server)
          .post('/api/v1/sla/calendars')
          .set('Cookie', adminUser.cookie)
          .set('X-CSRF-Token', adminUser.csrfToken)
          .send({ ...validBase, weekday_start: '08:30', weekday_end: '24:00' })
      ).status,
    ).toBe(400);

    // effective_from without timezone -> 400
    expect(
      (
        await request(server)
          .post('/api/v1/sla/calendars')
          .set('Cookie', adminUser.cookie)
          .set('X-CSRF-Token', adminUser.csrfToken)
          .send({ ...validBase, effective_from: '2026-12-15T08:00:00' })
      ).status,
    ).toBe(400);

    // Duplicate holiday dates in request -> 400
    expect(
      (
        await request(server)
          .post('/api/v1/sla/calendars')
          .set('Cookie', adminUser.cookie)
          .set('X-CSRF-Token', adminUser.csrfToken)
          .send({
            ...validBase,
            holidays: [
              { date: '2027-01-01', name: 'Day 1' },
              { date: '2027-01-01', name: 'Day 2' },
            ],
          })
      ).status,
    ).toBe(400);

    // Holiday name empty after normalizeText -> 400
    expect(
      (
        await request(server)
          .post('/api/v1/sla/calendars')
          .set('Cookie', adminUser.cookie)
          .set('X-CSRF-Token', adminUser.csrfToken)
          .send({
            ...validBase,
            holidays: [{ date: '2027-01-01', name: "  ''  " }],
          })
      ).status,
    ).toBe(400);

    // Invalid calendar date 2027-02-29 (non-leap year) -> 400
    expect(
      (
        await request(server)
          .post('/api/v1/sla/calendars')
          .set('Cookie', adminUser.cookie)
          .set('X-CSRF-Token', adminUser.csrfToken)
          .send({
            ...validBase,
            holidays: [{ date: '2027-02-29', name: 'Invalid Leap Day' }],
          })
      ).status,
    ).toBe(400);

    // Non-existent customer_id / station_id / calendar_id -> 404
    expect(
      (
        await request(server)
          .post('/api/v1/sla/calendars')
          .set('Cookie', adminUser.cookie)
          .set('X-CSRF-Token', adminUser.csrfToken)
          .send({ ...validBase, customer_id: 999999 })
      ).status,
    ).toBe(404);
    expect(
      (
        await request(server)
          .put('/api/v1/sla/calendars/1')
          .set('Cookie', adminUser.cookie)
          .set('X-CSRF-Token', adminUser.csrfToken)
          .send({
            customer_id: 999999,
            weekday_start: '08:30',
            weekday_end: '18:00',
            saturday_start: null,
            saturday_end: null,
            sunday_start: null,
            sunday_end: null,
            base_version: 1,
          })
      ).status,
    ).toBe(404);
    expect(
      (
        await request(server)
          .post('/api/v1/sla/calendars')
          .set('Cookie', adminUser.cookie)
          .set('X-CSRF-Token', adminUser.csrfToken)
          .send({ ...validBase, station_id: 999999 })
      ).status,
    ).toBe(404);
    expect(
      (
        await request(server)
          .put('/api/v1/sla/holidays')
          .set('Cookie', adminUser.cookie)
          .set('X-CSRF-Token', adminUser.csrfToken)
          .send({ calendar_id: 999999, base_version: 1, holidays: [] })
      ).status,
    ).toBe(404);
    expect(
      (
        await request(server)
          .get('/api/v1/sla/holidays?calendar_id=999999')
          .set('Cookie', adminUser.cookie)
      ).status,
    ).toBe(404);
  });

  it('handles concurrent POST same scope (one 201, one 409 CONFLICT) and concurrent PUT same base_version (one 200, one 409 STALE_VERSION)', async () => {
    const server = testApp.app.getHttpServer();
    const custRace = await insertTestCustomer(testApp.db, { name: 'Race Calendar Bank' });

    const payload = {
      customer_id: custRace.id,
      station_id: null,
      weekday_start: '08:00',
      weekday_end: '17:00',
      saturday_start: null,
      saturday_end: null,
      sunday_start: null,
      sunday_end: null,
      holidays: [],
    };

    const [postA, postB] = await Promise.all([
      request(server)
        .post('/api/v1/sla/calendars')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send(payload),
      request(server)
        .post('/api/v1/sla/calendars')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send(payload),
    ]);

    expect([postA.status, postB.status].sort((a, b) => a - b)).toEqual([201, 409]);
    const winner = postA.status === 201 ? postA : postB;
    const loser = postA.status === 409 ? postA : postB;
    expectSafe(
      Object.is((loser.body as { code: string }).code, 'CONFLICT'),
      'loser.body.code must match the expected value (value withheld)',
    );
    const calId = (winner.body as WorkCalendarResponse).id;

    // Verify DB has exactly one version row after concurrent POST (Item 10)
    const rowsAfterPost = await testApp.db
      .select()
      .from(workCalendars)
      .where(eq(workCalendars.customer_id, custRace.id));
    expect(rowsAfterPost.length).toBe(1);
    expect(rowsAfterPost[0]?.version).toBe(1);

    // Two concurrent PUTs with base_version: 1 -> one 200, one 409 STALE_VERSION
    const [putA, putB] = await Promise.all([
      request(server)
        .put(`/api/v1/sla/calendars/${calId}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          weekday_start: '08:30',
          weekday_end: '17:30',
          saturday_start: null,
          saturday_end: null,
          sunday_start: null,
          sunday_end: null,
          base_version: 1,
          holidays: [],
        }),
      request(server)
        .put(`/api/v1/sla/calendars/${calId}`)
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send({
          weekday_start: '09:00',
          weekday_end: '18:00',
          saturday_start: null,
          saturday_end: null,
          sunday_start: null,
          sunday_end: null,
          base_version: 1,
          holidays: [],
        }),
    ]);

    expect([putA.status, putB.status].sort((a, b) => a - b)).toEqual([200, 409]);
    const putLoser = putA.status === 409 ? putA : putB;
    expectSafe(
      Object.is((putLoser.body as { code: string }).code, 'STALE_VERSION'),
      'putLoser.body.code must match the expected value (value withheld)',
    );

    // Verify DB has exactly two versions (only one new version created) (Item 10)
    const rowsAfterPut = await testApp.db
      .select()
      .from(workCalendars)
      .where(eq(workCalendars.customer_id, custRace.id));
    expectSafeEqual(
      rowsAfterPut.map((r) => r.version).sort((a, b) => a - b),
      [1, 2],
      'rowsAfterPut.map r must match the expected value (value withheld)',
    );
  });

  const baseHours = {
    weekday_start: '08:00',
    weekday_end: '17:00',
    saturday_start: null,
    saturday_end: null,
    sunday_start: null,
    sunday_end: null,
  };
  const newHours = { ...baseHours, weekday_start: '09:00', weekday_end: '18:00' };

  function send(method: 'post' | 'put', path: string, body: object) {
    const agent = request(testApp.app.getHttpServer());
    return (method === 'post' ? agent.post(path) : agent.put(path))
      .set('Cookie', adminUser.cookie)
      .set('X-CSRF-Token', adminUser.csrfToken)
      .send(body);
  }

  async function createTwoVersions(customerName: string, v2Hours: typeof baseHours) {
    const customer = await insertTestCustomer(testApp.db, { name: customerName });
    const v1Res = await send('post', '/api/v1/sla/calendars', {
      customer_id: customer.id,
      station_id: null,
      ...baseHours,
      holidays: [],
    });
    expect(v1Res.status).toBe(201);
    const v1 = v1Res.body as WorkCalendarResponse;
    const v2Res = await send('put', `/api/v1/sla/calendars/${v1.id}`, {
      ...v2Hours,
      base_version: 1,
      holidays: [{ date: '2027-01-01', name: 'Tết Dương lịch' }],
    });
    expect(v2Res.status).toBe(200);
    return { customerId: customer.id, v1, v2: v2Res.body as WorkCalendarResponse };
  }

  async function calendarState(customerId: number) {
    const versions = await testApp.db
      .select()
      .from(workCalendars)
      .where(eq(workCalendars.customer_id, customerId))
      .orderBy(asc(workCalendars.version));
    const latest = versions.at(-1);
    const latestHolidays = await testApp.db
      .select()
      .from(holidays)
      .where(eq(holidays.calendar_id, latest?.id ?? 0))
      .orderBy(asc(holidays.date));
    return { versions, latestHolidays, auditId: await maxAuditId() };
  }

  it('PUT /sla/holidays: id bản cũ kèm base_version mới nhất -> 409 STALE_VERSION, không ghi gì (#154)', async () => {
    const { customerId, v1 } = await createTwoVersions('Old Id Holidays Bank', newHours);
    const before = await calendarState(customerId);

    const res = await send('put', '/api/v1/sla/holidays', {
      calendar_id: v1.id,
      base_version: 2,
      holidays: [{ date: '2027-04-30', name: 'Giải phóng miền Nam' }],
    });

    expect(res.status).toBe(409);
    expectSafeMatch(
      res.body,
      { code: 'STALE_VERSION', details: { current_version: 2 } },
      'res body must match the expected value (body withheld)',
    );
    expectSafeEqual(
      await calendarState(customerId),
      before,
      'calendar state must be unchanged after the first rejected write',
    );
  });

  it('PUT /sla/holidays: id bản cũ vẫn 409 khi nội dung trùng bản mới nhất (#154)', async () => {
    const { customerId, v1 } = await createTwoVersions('Old Id Same Content Bank', baseHours);
    const before = await calendarState(customerId);

    const res = await send('put', '/api/v1/sla/holidays', {
      calendar_id: v1.id,
      base_version: 2,
      holidays: [{ date: '2027-01-01', name: 'Tết Dương lịch' }],
    });

    expect(res.status).toBe(409);
    expectSafeMatch(
      res.body,
      { code: 'STALE_VERSION', details: { current_version: 2 } },
      'res body must match the expected value (body withheld)',
    );
    expectSafeEqual(
      await calendarState(customerId),
      before,
      'calendar state must be unchanged after the second rejected write',
    );
  });

  it('PUT /sla/calendars/:id: id bản cũ kèm base_version mới nhất -> 409, ngày lễ bản mới nhất còn nguyên (#154)', async () => {
    const { customerId, v1 } = await createTwoVersions('Old Id Calendar Bank', baseHours);
    const before = await calendarState(customerId);
    expectSafeEqual(
      before.latestHolidays.map((h) => h.date),
      ['2027-01-01'],
      'before.latestHolidays.map h must match the expected value (value withheld)',
    );

    // Không gửi holidays: mã cũ sao danh sách rỗng của v1, làm mất ngày lễ của v2.
    const res = await send('put', `/api/v1/sla/calendars/${v1.id}`, {
      ...newHours,
      base_version: 2,
    });

    expect(res.status).toBe(409);
    expectSafeMatch(
      res.body,
      { code: 'STALE_VERSION', details: { current_version: 2 } },
      'res body must match the expected value (body withheld)',
    );
    expectSafeEqual(
      await calendarState(customerId),
      before,
      'calendar state must be unchanged after the third rejected write',
    );
  });

  it('id mới nhất kèm base_version cũ -> 409 ở cả hai đường, không ghi gì (#154)', async () => {
    // Mỗi đường một khách hàng: đường này ghi nhầm không được làm đường kia bị chặn thay.
    const cal = await createTwoVersions('Old Version Calendar Bank', baseHours);
    const hol = await createTwoVersions('Old Version Holidays Bank', baseHours);
    const calBefore = await calendarState(cal.customerId);
    const calRes = await send('put', `/api/v1/sla/calendars/${cal.v2.id}`, {
      ...newHours,
      base_version: 1,
    });
    const calAfter = await calendarState(cal.customerId);
    const holBefore = await calendarState(hol.customerId);
    const holRes = await send('put', '/api/v1/sla/holidays', {
      calendar_id: hol.v2.id,
      base_version: 1,
      holidays: [{ date: '2027-04-30', name: 'Giải phóng miền Nam' }],
    });
    const holAfter = await calendarState(hol.customerId);

    const stale = { code: 'STALE_VERSION', details: { current_version: 2 } };
    expect({ calendar: calRes.status, holidays: holRes.status }).toEqual({
      calendar: 409,
      holidays: 409,
    });
    expectSafeMatch(
      calRes.body,
      stale,
      'calRes body must match the expected value (body withheld)',
    );
    expectSafeMatch(
      holRes.body,
      stale,
      'holRes body must match the expected value (body withheld)',
    );
    expectSafeEqual(
      calAfter,
      calBefore,
      'calendar rows must be unchanged after concurrent rejections',
    );
    expectSafeEqual(
      holAfter,
      holBefore,
      'holiday rows must be unchanged after concurrent rejections',
    );
  });

  it('[Hồi quy] id và base_version mới nhất vẫn ghi được: sửa lịch giữ ngày lễ, sửa ngày lễ giữ giờ (#154)', async () => {
    const { v2 } = await createTwoVersions('Latest Id Bank', baseHours);

    const calRes = await send('put', `/api/v1/sla/calendars/${v2.id}`, {
      ...newHours,
      base_version: 2,
    });
    expect(calRes.status).toBe(200);
    const v3 = calRes.body as WorkCalendarResponse;
    expectSafeMatch(
      v3,
      { ...newHours, version: 3 },
      'v3 must match the expected value (value withheld)',
    );
    expectSafeEqual(
      v3.holidays.map((h) => h.date),
      ['2027-01-01'],
      'v3.holidays.map h must match the expected value (value withheld)',
    );

    const holRes = await send('put', '/api/v1/sla/holidays', {
      calendar_id: v3.id,
      base_version: 3,
      holidays: [{ date: '2027-04-30', name: 'Giải phóng miền Nam' }],
    });
    expect(holRes.status).toBe(200);
    const v4 = holRes.body as WorkCalendarResponse;
    expectSafeMatch(
      v4,
      { ...newHours, version: 4 },
      'v4 must match the expected value (value withheld)',
    );
    expectSafeEqual(
      v4.holidays.map((h) => h.date),
      ['2027-04-30'],
      'v4.holidays.map h must match the expected value (value withheld)',
    );
  });
});
