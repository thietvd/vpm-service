import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stations } from '../../src/modules/m1-platform/schema.js';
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

  it('orders effective_from DESC before version DESC even when a higher version has an earlier effective_from (Item 4)', async () => {
    const custOrd = await insertTestCustomer(testApp.db, { name: 'Order Priority Bank' });

    const calV3 = await seedCalendar({
      customer_id: custOrd.id,
      station_id: null,
      weekday_start: '07:00',
      weekday_end: '16:00',
      version: 3,
      effective_from: new Date('2027-12-01T00:00:00Z'),
    });
    const calV4 = await seedCalendar({
      customer_id: custOrd.id,
      station_id: null,
      weekday_start: '08:00',
      weekday_end: '17:00',
      version: 4,
      effective_from: new Date('2027-06-01T00:00:00Z'),
    });

    // At 2028-01-01 both are effective: v3 (2027-12-01) MUST beat v4 (2027-06-01)
    const r2028 = await calendarsService.resolve(
      custOrd.id,
      null,
      new Date('2028-01-01T00:00:00Z'),
    );
    expect(r2028.calendarId).toBe(calV3);
    expect(r2028.version).toBe(3);

    // At 2027-08-01 only v4 is effective
    const r2027Aug = await calendarsService.resolve(
      custOrd.id,
      null,
      new Date('2027-08-01T00:00:00Z'),
    );
    expect(r2027Aug.calendarId).toBe(calV4);
    expect(r2027Aug.version).toBe(4);
  });

  it('breaks effective_from ties by highest version regardless of insert order (Item 4)', async () => {
    const custTie1 = await insertTestCustomer(testApp.db, { name: 'Tie Bank Asc' });
    const custTie2 = await insertTestCustomer(testApp.db, { name: 'Tie Bank Desc' });
    const sameEff = new Date('2026-05-01T00:00:00Z');

    // Insert lower version first, then higher version
    await seedCalendar({
      customer_id: custTie1.id,
      station_id: null,
      weekday_start: '08:00',
      weekday_end: '17:00',
      version: 1,
      effective_from: sameEff,
    });
    const tie1High = await seedCalendar({
      customer_id: custTie1.id,
      station_id: null,
      weekday_start: '08:30',
      weekday_end: '17:30',
      version: 2,
      effective_from: sameEff,
    });

    // Insert higher version first, then lower version
    const tie2High = await seedCalendar({
      customer_id: custTie2.id,
      station_id: null,
      weekday_start: '09:00',
      weekday_end: '18:00',
      version: 5,
      effective_from: sameEff,
    });
    await seedCalendar({
      customer_id: custTie2.id,
      station_id: null,
      weekday_start: '07:30',
      weekday_end: '16:30',
      version: 2,
      effective_from: sameEff,
    });

    const r1 = await calendarsService.resolve(custTie1.id, null, sameEff);
    expect(r1.calendarId).toBe(tie1High);
    expect(r1.version).toBe(2);

    const r2 = await calendarsService.resolve(custTie2.id, null, sameEff);
    expect(r2.calendarId).toBe(tie2High);
    expect(r2.version).toBe(5);
  });

  it('prefers CUSTOMER (A, null) over STATION (null, HN) when both are effective on the exact same station and no CUSTOMER_STATION exists (Item 5)', async () => {
    const custIso = await insertTestCustomer(testApp.db, { name: 'Isolated Customer Wins Bank' });
    const stIso = await insertTestStation(testApp.db, { name: 'Isolated HN', type: 'OPT' });
    const eff = new Date('2026-01-01T00:00:00Z');

    const calCust = await seedCalendar({
      customer_id: custIso.id,
      station_id: null,
      weekday_start: '08:00',
      weekday_end: '17:00',
      version: 1,
      effective_from: eff,
    });
    await seedCalendar({
      customer_id: null,
      station_id: stIso.id,
      weekday_start: '09:00',
      weekday_end: '18:00',
      version: 1,
      effective_from: eff,
    });

    const resolved = await calendarsService.resolve(
      custIso.id,
      stIso.id,
      new Date('2026-06-01T00:00:00Z'),
    );
    expect(resolved).toMatchObject({
      calendarId: calCust,
      version: 1,
      scope: 'CUSTOMER',
      stationId: null,
    });
  });

  it('supports running resolve inside an existing caller transaction including uncommitted parent-station climbing (Item 8 / Round 2 Item 4)', async () => {
    const custTx = await insertTestCustomer(testApp.db, { name: 'Tx Resolve Bank' });
    const custOther = await insertTestCustomer(testApp.db, { name: 'Tx Climb Bank B' });
    const eff = new Date('2026-02-01T00:00:00Z');

    await testApp.db.transaction(async (tx) => {
      const now = new Date();
      const [inserted] = await tx
        .insert(workCalendars)
        .values({
          customer_id: custTx.id,
          station_id: null,
          weekday_start: '07:45',
          weekday_end: '16:45',
          saturday_start: null,
          saturday_end: null,
          sunday_start: null,
          sunday_end: null,
          timezone: '+07:00',
          version: 1,
          effective_from: eff,
          created_at: now,
          created_by: null,
          updated_at: now,
          updated_by: null,
        })
        .returning({ id: workCalendars.id });

      // Calling resolve with the open tx sees the uncommitted customer calendar inside this tx
      const resolved = await calendarsService.resolve(
        custTx.id,
        null,
        new Date('2026-03-01T00:00:00Z'),
        tx,
      );
      expect(resolved).toMatchObject({
        calendarId: inserted!.id,
        version: 1,
        scope: 'CUSTOMER',
        stationId: null,
        weekday: ['07:45', '16:45'],
      });

      // Uncommitted parent-child station hierarchy + parent calendar inside the same tx
      const [parentSt] = await tx
        .insert(stations)
        .values({
          parent_id: null,
          name: 'Tx Parent Region',
          type: 'OPT',
          province: null,
          city: null,
          active: true,
          created_at: now,
          created_by: null,
          updated_at: now,
          updated_by: null,
        })
        .returning({ id: stations.id });
      const [childSt] = await tx
        .insert(stations)
        .values({
          parent_id: parentSt!.id,
          name: 'Tx Child Branch',
          type: 'BRANCH',
          province: null,
          city: null,
          active: true,
          created_at: now,
          created_by: null,
          updated_at: now,
          updated_by: null,
        })
        .returning({ id: stations.id });
      const [parentCal] = await tx
        .insert(workCalendars)
        .values({
          customer_id: null,
          station_id: parentSt!.id,
          weekday_start: '07:15',
          weekday_end: '16:15',
          saturday_start: null,
          saturday_end: null,
          sunday_start: null,
          sunday_end: null,
          timezone: '+07:00',
          version: 1,
          effective_from: eff,
          created_at: now,
          created_by: null,
          updated_at: now,
          updated_by: null,
        })
        .returning({ id: workCalendars.id });

      const climbedInTx = await calendarsService.resolve(
        custOther.id,
        childSt!.id,
        new Date('2026-03-01T00:00:00Z'),
        tx,
      );
      expect(climbedInTx).toMatchObject({
        calendarId: parentCal!.id,
        version: 1,
        scope: 'STATION',
        stationId: parentSt!.id,
        weekday: ['07:15', '16:15'],
      });
    });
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

  it('T376-37: uses the selected calendar whole without merging holidays or hours from other calendars (D55)', async () => {
    const custWhole = await insertTestCustomer(testApp.db, { name: 'D55 Whole Bank A 376' });
    const custOnly = await insertTestCustomer(testApp.db, { name: 'D55 Whole Bank B 376' });
    const custNoHol = await insertTestCustomer(testApp.db, { name: 'D55 Whole Bank Empty 376' });
    const stWhole = await insertTestStation(testApp.db, {
      name: 'D55 Whole Station 376',
      type: 'OPT',
    });

    const eff2035 = new Date('2035-01-01T00:00:00Z');
    const at2035 = new Date('2035-06-01T00:00:00Z');
    const now = new Date();

    const insertCal = async (opts: {
      customer_id: number | null;
      station_id: number | null;
      weekday: [string, string];
      saturday: [string, string] | null;
      sunday: [string, string] | null;
      version: number;
      holidayDates: string[];
    }): Promise<number> => {
      const [row] = await testApp.db
        .insert(workCalendars)
        .values({
          customer_id: opts.customer_id,
          station_id: opts.station_id,
          weekday_start: opts.weekday[0],
          weekday_end: opts.weekday[1],
          saturday_start: opts.saturday ? opts.saturday[0] : null,
          saturday_end: opts.saturday ? opts.saturday[1] : null,
          sunday_start: opts.sunday ? opts.sunday[0] : null,
          sunday_end: opts.sunday ? opts.sunday[1] : null,
          timezone: '+07:00',
          version: opts.version,
          effective_from: eff2035,
          created_at: now,
          created_by: null,
          updated_at: now,
          updated_by: null,
        })
        .returning({ id: workCalendars.id });
      if (!row) {
        throw new Error('Failed to insert D55 calendar');
      }
      if (opts.holidayDates.length > 0) {
        await testApp.db.insert(holidays).values(
          opts.holidayDates.map((d) => ({
            calendar_id: row.id,
            date: d,
            name: `D55 Holiday ${d}`,
            created_at: now,
            created_by: null,
            updated_at: now,
            updated_by: null,
          })),
        );
      }
      return row.id;
    };

    // Version 2 of DEFAULT effective in 2035 so existing 2025-2028 tests are untouched.
    await insertCal({
      customer_id: null,
      station_id: null,
      weekday: ['08:30', '18:00'],
      saturday: ['08:30', '12:00'],
      sunday: null,
      version: 2,
      holidayDates: ['2035-01-01'],
    });

    // STATION calendar at stWhole with distinct hours & holiday
    await insertCal({
      customer_id: null,
      station_id: stWhole.id,
      weekday: ['08:00', '17:00'],
      saturday: ['08:00', '12:30'],
      sunday: null,
      version: 1,
      holidayDates: ['2035-04-30'],
    });

    // CUSTOMER calendar for custWhole with distinct hours & holiday
    await insertCal({
      customer_id: custWhole.id,
      station_id: null,
      weekday: ['07:30', '16:30'],
      saturday: ['09:00', '13:00'],
      sunday: null,
      version: 1,
      holidayDates: ['2035-05-01'],
    });

    // CUSTOMER_STATION calendar for (custWhole, stWhole) with distinct hours & holiday
    const calCustStation = await insertCal({
      customer_id: custWhole.id,
      station_id: stWhole.id,
      weekday: ['07:00', '15:30'],
      saturday: ['09:30', '12:30'],
      sunday: ['10:00', '14:00'],
      version: 1,
      holidayDates: ['2035-09-02'],
    });

    // CUSTOMER calendar for custOnly (no CUSTOMER_STATION) to prove CUSTOMER does not merge STATION/DEFAULT
    const calCustOnly = await insertCal({
      customer_id: custOnly.id,
      station_id: null,
      weekday: ['07:45', '16:45'],
      saturday: ['09:15', '13:15'],
      sunday: null,
      version: 1,
      holidayDates: ['2035-03-08'],
    });

    // CUSTOMER_STATION with empty holidays while CUSTOMER, STATION, and DEFAULT all have holidays
    await insertCal({
      customer_id: custNoHol.id,
      station_id: null,
      weekday: ['08:15', '17:15'],
      saturday: null,
      sunday: null,
      version: 1,
      holidayDates: ['2035-07-01'],
    });
    const calCustStationEmpty = await insertCal({
      customer_id: custNoHol.id,
      station_id: stWhole.id,
      weekday: ['07:15', '16:15'],
      saturday: null,
      sunday: ['11:00', '15:00'],
      version: 1,
      holidayDates: [],
    });

    // 1. CUSTOMER_STATION selected: exact own hours and ONLY its own holiday (not CUSTOMER, STATION, or DEFAULT)
    const rCustSt = await calendarsService.resolve(custWhole.id, stWhole.id, at2035);
    expect(rCustSt).toEqual({
      calendarId: calCustStation,
      version: 1,
      scope: 'CUSTOMER_STATION',
      stationId: stWhole.id,
      weekday: ['07:00', '15:30'],
      saturday: ['09:30', '12:30'],
      sunday: ['10:00', '14:00'],
      holidays: ['2035-09-02'],
    });

    // 2. CUSTOMER selected: exact own hours and ONLY its own holiday (not STATION or DEFAULT)
    const rCust = await calendarsService.resolve(custOnly.id, stWhole.id, at2035);
    expect(rCust).toEqual({
      calendarId: calCustOnly,
      version: 1,
      scope: 'CUSTOMER',
      stationId: null,
      weekday: ['07:45', '16:45'],
      saturday: ['09:15', '13:15'],
      sunday: null,
      holidays: ['2035-03-08'],
    });

    // 3. Selected calendar with zero holidays keeps [] (never inherits holidays from CUSTOMER, STATION, or DEFAULT)
    const rEmpty = await calendarsService.resolve(custNoHol.id, stWhole.id, at2035);
    expect(rEmpty).toEqual({
      calendarId: calCustStationEmpty,
      version: 1,
      scope: 'CUSTOMER_STATION',
      stationId: stWhole.id,
      weekday: ['07:15', '16:15'],
      saturday: null,
      sunday: ['11:00', '15:00'],
      holidays: [],
    });
  });
});
