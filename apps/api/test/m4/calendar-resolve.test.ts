import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { StationsService } from '../../src/modules/m1-platform/stations.service.js';
import { CalendarsService } from '../../src/modules/m4-sla-config/calendars.service.js';
import { holidays, workCalendars } from '../../src/modules/m4-sla-config/schema.js';
import { insertTestCustomer, insertTestStation } from '../helpers/rbac.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';

describe('M4 Calendar Resolve & Q7 Station Climbing', { timeout: 20_000 }, () => {
  let testApp: TestApp;
  let calendarsService: CalendarsService;
  let stationsService: StationsService;

  beforeAll(async () => {
    testApp = await createTestApp();
    calendarsService = testApp.app.get(CalendarsService);
    stationsService = testApp.app.get(StationsService);
  });

  afterAll(async () => {
    await testApp.close();
  });

  async function seedCalendar(opts: {
    customer_id: number | null;
    station_id: number | null;
    weekday_start: string;
    weekday_end: string;
    version: number;
    effective_from: Date;
    holidayDates?: string[];
  }): Promise<number> {
    const now = new Date();
    const [row] = await testApp.db
      .insert(workCalendars)
      .values({
        customer_id: opts.customer_id,
        station_id: opts.station_id,
        weekday_start: opts.weekday_start,
        weekday_end: opts.weekday_end,
        saturday_start: null,
        saturday_end: null,
        sunday_start: null,
        sunday_end: null,
        timezone: '+07:00',
        version: opts.version,
        effective_from: opts.effective_from,
        created_at: now,
        created_by: null,
        updated_at: now,
        updated_by: null,
      })
      .returning({ id: workCalendars.id });

    if (!row) {
      throw new Error('Failed to seed work_calendar');
    }

    if (opts.holidayDates && opts.holidayDates.length > 0) {
      await testApp.db.insert(holidays).values(
        opts.holidayDates.map((d) => ({
          calendar_id: row.id,
          date: d,
          name: `Holiday ${d}`,
          created_at: now,
          created_by: null,
          updated_at: now,
          updated_by: null,
        })),
      );
    }

    return row.id;
  }

  it('resolves exact scope priority, effective_from boundaries, and version tie-breakers', async () => {
    const custA = await insertTestCustomer(testApp.db, { name: 'Resolve Bank A' });
    const custB = await insertTestCustomer(testApp.db, { name: 'Resolve Bank B' });
    const stHn = await insertTestStation(testApp.db, { name: 'Resolve HN', type: 'OPT' });
    const stHcm = await insertTestStation(testApp.db, { name: 'Resolve HCM', type: 'OPT' });

    const tPast = new Date('2026-01-01T00:00:00Z');
    const tMid = new Date('2026-06-01T00:00:00Z');
    const tFuture = new Date('2026-12-31T00:00:00Z');

    // (A, HN)
    const calAHn = await seedCalendar({
      customer_id: custA.id,
      station_id: stHn.id,
      weekday_start: '07:00',
      weekday_end: '16:00',
      version: 1,
      effective_from: tPast,
      holidayDates: ['2026-09-02', '2026-01-01'],
    });
    // (A, null): v1 at tPast, v2 & v3 at tMid (v3 wins tie), v4 at tFuture
    const calAv1 = await seedCalendar({
      customer_id: custA.id,
      station_id: null,
      weekday_start: '08:00',
      weekday_end: '17:00',
      version: 1,
      effective_from: tPast,
    });
    await seedCalendar({
      customer_id: custA.id,
      station_id: null,
      weekday_start: '08:15',
      weekday_end: '17:15',
      version: 2,
      effective_from: tMid,
    });
    const calAv3 = await seedCalendar({
      customer_id: custA.id,
      station_id: null,
      weekday_start: '08:20',
      weekday_end: '17:20',
      version: 3,
      effective_from: tMid,
    });
    await seedCalendar({
      customer_id: custA.id,
      station_id: null,
      weekday_start: '09:00',
      weekday_end: '18:00',
      version: 4,
      effective_from: tFuture,
    });
    // (null, HN)
    const calHn = await seedCalendar({
      customer_id: null,
      station_id: stHn.id,
      weekday_start: '08:45',
      weekday_end: '17:45',
      version: 1,
      effective_from: tPast,
    });

    const atNow = new Date('2026-08-01T00:00:00Z');

    const rAHn = await calendarsService.resolve(custA.id, stHn.id, atNow);
    expect(rAHn).toMatchObject({
      calendarId: calAHn,
      version: 1,
      scope: 'CUSTOMER_STATION',
      stationId: stHn.id,
      weekday: ['07:00', '16:00'],
      holidays: ['2026-01-01', '2026-09-02'],
    });

    const rAHcm = await calendarsService.resolve(custA.id, stHcm.id, atNow);
    expect(rAHcm).toMatchObject({
      calendarId: calAv3,
      version: 3,
      scope: 'CUSTOMER',
      stationId: null,
      weekday: ['08:20', '17:20'],
    });

    // Exact boundary: at === tMid -> v3 is effective (Trap 6)
    const rExactBoundary = await calendarsService.resolve(custA.id, stHcm.id, tMid);
    expect(rExactBoundary.calendarId).toBe(calAv3);
    expect(rExactBoundary.version).toBe(3);

    // Before tMid -> v1 is effective
    const rBeforeMid = await calendarsService.resolve(
      custA.id,
      stHcm.id,
      new Date('2026-05-31T23:59:59Z'),
    );
    expect(rBeforeMid.calendarId).toBe(calAv1);
    expect(rBeforeMid.version).toBe(1);

    // Before tPast -> falls back to DEFAULT
    const rBeforePast = await calendarsService.resolve(
      custA.id,
      stHcm.id,
      new Date('2025-12-31T23:59:59Z'),
    );
    expect(rBeforePast.scope).toBe('DEFAULT');
    expect(rBeforePast.stationId).toBeNull();

    // (B, HN) -> STATION
    const rBHn = await calendarsService.resolve(custB.id, stHn.id, atNow);
    expect(rBHn).toMatchObject({
      calendarId: calHn,
      version: 1,
      scope: 'STATION',
      stationId: stHn.id,
    });

    // (B, HCM) -> DEFAULT
    const rBHcm = await calendarsService.resolve(custB.id, stHcm.id, atNow);
    expect(rBHcm.scope).toBe('DEFAULT');
    expect(rBHcm.stationId).toBeNull();
  });

  describe('Q7 parent-station climbing (MB -> HN -> HN-1; MN -> HCM)', () => {
    let mbId: number;
    let hnId: number;
    let hn1Id: number;
    let hcmId: number;
    let custAId: number;
    let custBId: number;
    let calMbId: number;
    let calHnFutureId: number;
    let calAOnlyId: number;
    let calAMbId: number;

    const past = new Date('2026-01-01T00:00:00Z');
    const now = new Date('2026-06-15T05:00:00Z');
    const tomorrow = new Date('2026-06-16T05:00:00Z');

    beforeAll(async () => {
      // Inactive MB proves station.active does not block climbing
      const mb = await insertTestStation(testApp.db, {
        name: 'Q7 MB',
        type: 'OPT',
        active: false,
      });
      const hn = await insertTestStation(testApp.db, {
        name: 'Q7 HN',
        type: 'OPT',
        parent_id: mb.id,
      });
      const hn1 = await insertTestStation(testApp.db, {
        name: 'Q7 HN-1',
        type: 'BRANCH',
        parent_id: hn.id,
      });
      const mn = await insertTestStation(testApp.db, { name: 'Q7 MN', type: 'OPT' });
      const hcm = await insertTestStation(testApp.db, {
        name: 'Q7 HCM',
        type: 'OPT',
        parent_id: mn.id,
      });

      mbId = mb.id;
      hnId = hn.id;
      hn1Id = hn1.id;
      hcmId = hcm.id;

      const custA = await insertTestCustomer(testApp.db, { name: 'Q7 Bank A' });
      const custB = await insertTestCustomer(testApp.db, { name: 'Q7 Bank B' });
      custAId = custA.id;
      custBId = custB.id;

      calMbId = await seedCalendar({
        customer_id: null,
        station_id: mbId,
        weekday_start: '08:00',
        weekday_end: '17:00',
        version: 1,
        effective_from: past,
      });
      calHnFutureId = await seedCalendar({
        customer_id: null,
        station_id: hnId,
        weekday_start: '07:30',
        weekday_end: '16:30',
        version: 1,
        effective_from: tomorrow,
      });
      calAOnlyId = await seedCalendar({
        customer_id: custAId,
        station_id: null,
        weekday_start: '09:00',
        weekday_end: '18:00',
        version: 1,
        effective_from: past,
      });
      calAMbId = await seedCalendar({
        customer_id: custAId,
        station_id: mbId,
        weekday_start: '07:00',
        weekday_end: '15:30',
        version: 1,
        effective_from: tomorrow,
      });
    });

    it('StationsService.ancestorIds returns nearest parent first and ignores inactive flag', async () => {
      expect(await stationsService.ancestorIds(hn1Id)).toEqual([hnId, mbId]);
      expect(await stationsService.ancestorIds(hnId)).toEqual([mbId]);
      expect(await stationsService.ancestorIds(mbId)).toEqual([]);
      expect(await stationsService.ancestorIds(999999)).toEqual([]);
    });

    it('climbs to parent station MB when child HN and grandchild HN-1 have no effective calendar', async () => {
      const rHn = await calendarsService.resolve(custBId, hnId, now);
      expect(rHn).toMatchObject({
        calendarId: calMbId,
        scope: 'STATION',
        stationId: mbId,
      });

      const rHn1 = await calendarsService.resolve(custBId, hn1Id, now);
      expect(rHn1).toMatchObject({
        calendarId: calMbId,
        scope: 'STATION',
        stationId: mbId,
      });
    });

    it('picks nearest effective parent HN over grandparent MB for HN-1', async () => {
      const rHn1 = await calendarsService.resolve(custBId, hn1Id, tomorrow);
      expect(rHn1).toMatchObject({
        calendarId: calHnFutureId,
        scope: 'STATION',
        stationId: hnId,
      });
    });

    it('skips future calendar at HN and climbs to effective parent MB', async () => {
      const rHn = await calendarsService.resolve(custBId, hnId, now);
      expect(rHn).toMatchObject({
        calendarId: calMbId,
        scope: 'STATION',
        stationId: mbId,
      });
    });

    it('prefers CUSTOMER_STATION at parent MB over generic CUSTOMER (A, null)', async () => {
      const rAHn = await calendarsService.resolve(custAId, hnId, tomorrow);
      expect(rAHn).toMatchObject({
        calendarId: calAMbId,
        scope: 'CUSTOMER_STATION',
        stationId: mbId,
      });
    });

    it('prefers CUSTOMER (A, null) over STATION (null, MB/HN) when no CUSTOMER_STATION is effective', async () => {
      const rAHn = await calendarsService.resolve(custAId, hnId, now);
      expect(rAHn).toMatchObject({
        calendarId: calAOnlyId,
        scope: 'CUSTOMER',
        stationId: null,
      });
    });

    it('falls back to DEFAULT for HCM when only MB/HN have calendars', async () => {
      const rHcm = await calendarsService.resolve(custBId, hcmId, tomorrow);
      expect(rHcm.scope).toBe('DEFAULT');
      expect(rHcm.stationId).toBeNull();
    });

    it('handles null customerId, null stationId, and non-existent stationId without error', async () => {
      const rNullCust = await calendarsService.resolve(null, hnId, tomorrow);
      expect(rNullCust).toMatchObject({
        calendarId: calHnFutureId,
        scope: 'STATION',
        stationId: hnId,
      });

      const rNullStation = await calendarsService.resolve(custAId, null, tomorrow);
      expect(rNullStation).toMatchObject({
        calendarId: calAOnlyId,
        scope: 'CUSTOMER',
        stationId: null,
      });

      const rUnknownStation = await calendarsService.resolve(custBId, 888888, now);
      expect(rUnknownStation.scope).toBe('DEFAULT');
      expect(rUnknownStation.stationId).toBeNull();
    });
  });
});
