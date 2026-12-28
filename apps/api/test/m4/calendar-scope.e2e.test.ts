import { and, asc, eq, gt, isNull, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiError } from '../../src/common/errors.js';
import type { WriteCaller } from '../../src/common/request-context.js';
import { ADVISORY_LOCKS, extractRows } from '../../src/db/pg-utils.js';
import { CalendarsService } from '../../src/modules/m4-sla-config/calendars.service.js';
import { holidays, workCalendars } from '../../src/modules/m4-sla-config/schema.js';
import {
  createAndLoginUser,
  insertTestCustomer,
  insertTestStation,
  type LoggedInTestUser,
} from '../helpers/rbac.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { capturePerTxSql, createCustomRole } from '../helpers/writer-verification.js';

/**
 * The stations:
 *
 *   grand ── parent ─┬─ own ── child
 *                    └─ sibling
 *   outside
 */
const STATIONS = ['grand', 'parent', 'own', 'child', 'sibling', 'outside'] as const;
type StationName = (typeof STATIONS)[number];
/** The station of a calendar. `null` is the calendar of the customer or the default one. */
type Place = StationName | null;

type Access = 'edit' | 'view' | 'none';

/** What a caller may do with the calendars of each station: the table of Task 09, by hand. */
const ACCESS = {
  atParent: {
    grand: 'view',
    parent: 'edit',
    own: 'edit',
    child: 'edit',
    sibling: 'edit',
    outside: 'none',
  },
  atOwn: {
    grand: 'view',
    parent: 'view',
    own: 'edit',
    child: 'edit',
    sibling: 'none',
    outside: 'none',
  },
  atChild: {
    grand: 'view',
    parent: 'view',
    own: 'view',
    child: 'edit',
    sibling: 'none',
    outside: 'none',
  },
  atSibling: {
    grand: 'view',
    parent: 'view',
    own: 'none',
    child: 'none',
    sibling: 'edit',
    outside: 'none',
  },
  /** `parent` is an ancestor of `child`, and assigned as well: that one may be edited. */
  atParentAndChild: {
    grand: 'view',
    parent: 'edit',
    own: 'edit',
    child: 'edit',
    sibling: 'edit',
    outside: 'none',
  },
  atOutside: {
    grand: 'none',
    parent: 'none',
    own: 'none',
    child: 'none',
    sibling: 'none',
    outside: 'edit',
  },
  nowhere: {
    grand: 'none',
    parent: 'none',
    own: 'none',
    child: 'none',
    sibling: 'none',
    outside: 'none',
  },
} as const satisfies Record<string, Record<StationName, Access>>;
type ScopedCaller = keyof typeof ACCESS;
const SCOPED_CALLERS = Object.keys(ACCESS) as ScopedCaller[];

const ASSIGNED: Record<ScopedCaller, StationName[]> = {
  atParent: ['parent'],
  atOwn: ['own'],
  atChild: ['child'],
  atSibling: ['sibling'],
  atParentAndChild: ['parent', 'child'],
  atOutside: ['outside'],
  nowhere: [],
};

interface Answer {
  status: number;
  body: unknown;
}

const NO_CALENDAR: Answer = {
  status: 404,
  body: { code: 'NOT_FOUND', message: 'Work calendar not found' },
};
const NO_STATION: Answer = {
  status: 404,
  body: { code: 'NOT_FOUND', message: 'Station not found' },
};
const NO_CUSTOMER: Answer = {
  status: 404,
  body: { code: 'NOT_FOUND', message: 'Customer not found' },
};
const READ_ONLY: Answer = {
  status: 403,
  body: { code: 'FORBIDDEN', message: 'Work calendar is read-only for this station scope' },
};
const TAKEN: Answer = {
  status: 409,
  body: {
    code: 'CONFLICT',
    message: 'Work calendar already exists for this scope',
    details: { field: 'scope' },
  },
};
const staleAt = (currentVersion: number): Answer => ({
  status: 409,
  body: {
    code: 'STALE_VERSION',
    message: 'Work calendar version does not match latest version',
    details: { current_version: currentVersion },
  },
});

const APIS = ['get', 'holidays', 'create', 'update', 'updateHolidays'] as const;
type Api = (typeof APIS)[number];
type SaveApi = 'update' | 'updateHolidays';

/** What the APIs refuse. Everything else is let in, and `checkApi` compares what comes back. */
const REFUSALS: Record<Access, Partial<Record<Api, Answer>>> = {
  edit: { create: TAKEN },
  view: { create: READ_ONLY, update: READ_ONLY, updateHolidays: READ_ONLY },
  none: {
    get: NO_CALENDAR,
    holidays: NO_CALENDAR,
    create: NO_STATION,
    update: NO_CALENDAR,
    updateHolidays: NO_CALENDAR,
  },
};

const MISSING_ID = 2_147_483_647;

const HOURS = {
  weekday_start: '08:00',
  weekday_end: '17:00',
  saturday_start: null,
  saturday_end: null,
  sunday_start: null,
  sunday_end: null,
};

interface Holiday {
  date: string;
  name: string;
}

interface CalendarVersion {
  id: number;
  version: number;
  holidays: Holiday[];
}

/** The latest version of a scope. */
interface Calendar extends CalendarVersion {
  label: string;
  place: Place;
  customerId: number | null;
  /** The version before the latest one at the start: a real row that is always out of date. */
  old: CalendarVersion;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const holidayOf = (row: unknown) =>
  isRecord(row) ? { calendar_id: row['calendar_id'], date: row['date'], name: row['name'] } : row;
const holidaysOf = (rows: unknown) => (Array.isArray(rows) ? rows.map(holidayOf) : rows);

/** The fields of a calendar that depend on the scope, as they are, without any conversion. */
const calendarOfBody = (row: unknown) =>
  isRecord(row)
    ? {
        id: row['id'],
        version: row['version'],
        customer_id: row['customer_id'],
        station_id: row['station_id'],
        can_edit: row['can_edit'],
        holidays: holidaysOf(row['holidays']),
      }
    : row;

describe('M4 calendars by station scope (e2e, #298)', { timeout: 60_000 }, () => {
  let testApp: TestApp;
  let origin: string;
  let customerId: number;
  let otherCustomerId: number;
  const stationIds = {} as Record<StationName, number>;
  const users = new Map<string, LoggedInTestUser>();
  const calendars: Calendar[] = [];
  let changeSeq = 0;

  beforeAll(async () => {
    testApp = await createTestApp();
    const { db } = testApp;
    origin = await testApp.app.getUrl();

    const parents: Record<StationName, StationName | null> = {
      grand: null,
      parent: 'grand',
      own: 'parent',
      child: 'own',
      sibling: 'parent',
      outside: null,
    };
    for (const name of STATIONS) {
      const parent = parents[name];
      const { id } = await insertTestStation(db, {
        name: `Scope ${name}`,
        parent_id: parent === null ? null : stationIds[parent],
      });
      stationIds[name] = id;
    }
    customerId = (await insertTestCustomer(db, { name: 'Scope Bank A' })).id;
    otherCustomerId = (await insertTestCustomer(db, { name: 'Scope Bank B' })).id;

    const [seeded] = await db
      .select()
      .from(workCalendars)
      .where(and(isNull(workCalendars.customer_id), isNull(workCalendars.station_id)));
    const now = new Date();
    /** Each version has a holiday of its own, so that a mix-up of two calendars shows. */
    const insertVersion = async (
      label: string,
      place: Place,
      customer: number | null,
      version: number,
    ): Promise<CalendarVersion> => {
      const [row] = await db
        .insert(workCalendars)
        .values({
          ...HOURS,
          customer_id: customer,
          station_id: stationIdOf(place),
          timezone: '+07:00',
          version,
          effective_from: now,
          created_at: now,
          updated_at: now,
        })
        .returning({ id: workCalendars.id });
      const holiday = { date: '2027-01-01', name: `Holiday of ${label}, version ${version}` };
      await db
        .insert(holidays)
        .values({ ...holiday, calendar_id: row!.id, created_at: now, updated_at: now });
      return { id: row!.id, version, holidays: [holiday] };
    };
    calendars.push({
      label: 'default',
      place: null,
      customerId: null,
      ...(await insertVersion('default', null, null, seeded!.version + 1)),
      old: { id: seeded!.id, version: seeded!.version, holidays: [] },
    });
    for (const place of [null, ...STATIONS]) {
      for (const customer of place === null ? [customerId] : [null, customerId]) {
        const label = [customer === null ? null : 'customer', place].filter(Boolean).join(' at ');
        const old = await insertVersion(label, place, customer, 1);
        const latest = await insertVersion(label, place, customer, 2);
        calendars.push({ label, place, customerId: customer, ...latest, old });
      }
    }

    const role = await createCustomRole(db, { code: 'SCOPE_SLA', permissions: ['sla.manage'] });
    const powerless = await createCustomRole(db, { code: 'SCOPE_NO_SLA', permissions: [] });
    const server = testApp.app.getHttpServer();
    for (const caller of SCOPED_CALLERS) {
      users.set(
        caller,
        await createAndLoginUser(db, server, {
          username: `scope.${caller.toLowerCase()}`,
          roleCodes: [role.code],
          stationIds: ASSIGNED[caller].map((name) => stationIds[name]),
        }),
      );
    }
    for (const [caller, roleCode] of [
      ['admin', 'ADMIN'],
      ['everywhere', role.code],
      ['powerless', powerless.code],
    ] as const) {
      users.set(
        caller,
        await createAndLoginUser(db, server, {
          username: `scope.${caller}`,
          all_stations: true,
          roleCodes: [roleCode],
        }),
      );
    }
  });

  afterAll(async () => {
    await testApp.close();
  });

  /** `fetch` keeps its connection for the hundreds of calls; supertest opens one for each. */
  async function call(
    caller: string,
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    body?: Record<string, unknown>,
  ): Promise<Answer> {
    const user = users.get(caller)!;
    const res = await fetch(`${origin}/api/v1/sla/${path}`, {
      method,
      headers: {
        Cookie: user.cookie,
        'X-CSRF-Token': user.csrfToken,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json() };
  }

  /** How many calendars, holidays and audit rows there are. */
  async function countRows() {
    const res = await testApp.db.execute<Record<'calendars' | 'holidays' | 'audits', number>>(sql`
      SELECT
        (SELECT count(*)::int FROM "work_calendar") AS calendars,
        (SELECT count(*)::int FROM "holiday") AS holidays,
        (SELECT count(*)::int FROM "audit_log") AS audits
    `);
    return extractRows<Record<'calendars' | 'holidays' | 'audits', number>>(res)[0]!;
  }

  /** The whole answer of one refused call, and that this very call did not write anything. */
  async function expectRefused(label: string, run: () => Promise<Answer>, expected: Answer) {
    const before = await countRows();
    const answer = await run();
    const after = await countRows();
    expect(answer, label).toStrictEqual(expected);
    expect(after, `${label}: rows`).toStrictEqual(before);
  }

  /** A change that is new every time, so that a call that is let in by mistake leaves a trace. */
  const nextHours = () => {
    changeSeq += 1;
    const minutes = String(changeSeq % 60).padStart(2, '0');
    return { ...HOURS, weekday_end: `${17 + (Math.floor(changeSeq / 60) % 6)}:${minutes}` };
  };
  const nextHolidays = () => {
    changeSeq += 1;
    return [{ date: '2027-01-01', name: `Holiday ${changeSeq}` }];
  };
  const stationIdOf = (place: Place) => (place === null ? null : stationIds[place]);

  function send(
    caller: string,
    api: Api,
    calendar: Pick<Calendar, 'id' | 'version' | 'customerId' | 'place'>,
    patch: Record<string, unknown> = {},
  ): Promise<Answer> {
    switch (api) {
      case 'get':
        return call(caller, 'GET', `calendars/${calendar.id}`);
      case 'holidays':
        return call(caller, 'GET', `holidays?calendar_id=${calendar.id}`);
      case 'create':
        return call(caller, 'POST', 'calendars', {
          ...nextHours(),
          customer_id: calendar.customerId,
          station_id: stationIdOf(calendar.place),
          ...patch,
        });
      case 'update':
        return call(caller, 'PUT', `calendars/${calendar.id}`, {
          ...nextHours(),
          base_version: calendar.version,
          ...patch,
        });
      case 'updateHolidays':
        return call(caller, 'PUT', 'holidays', {
          calendar_id: calendar.id,
          holidays: nextHolidays(),
          base_version: calendar.version,
          ...patch,
        });
    }
  }

  const calendarOf = (label: string) => calendars.find((item) => item.label === label)!;
  const accessOf = (caller: ScopedCaller, place: Place): Access =>
    place === null ? 'view' : ACCESS[caller][place];

  const expectedHolidays = ({ id, holidays: rows }: CalendarVersion) =>
    rows.map(({ date, name }) => ({ calendar_id: id, date, name }));
  const expectedCalendar = (
    calendar: CalendarVersion & Pick<Calendar, 'customerId' | 'place'>,
    canEdit: boolean,
  ) => ({
    id: calendar.id,
    version: calendar.version,
    customer_id: calendar.customerId,
    station_id: stationIdOf(calendar.place),
    can_edit: canEdit,
    holidays: expectedHolidays(calendar),
  });

  async function expectRead(
    caller: string,
    api: 'get' | 'holidays',
    calendar: CalendarVersion & Pick<Calendar, 'label' | 'customerId' | 'place'>,
    canEdit: boolean,
  ) {
    const { status, body } = await send(caller, api, calendar);
    const label = `${calendar.label} / ${api}`;
    expect(status, label).toBe(200);
    if (api === 'get') {
      expect(calendarOfBody(body), label).toStrictEqual(expectedCalendar(calendar, canEdit));
    } else {
      expect(holidaysOf(body), label).toStrictEqual(expectedHolidays(calendar));
    }
  }

  const inScope = (customer: number | null, stationId: number | null) =>
    and(
      customer === null
        ? isNull(workCalendars.customer_id)
        : eq(workCalendars.customer_id, customer),
      stationId === null
        ? isNull(workCalendars.station_id)
        : eq(workCalendars.station_id, stationId),
    );

  /** Creates the calendar of an empty scope, compares it with the only row there, removes it. */
  async function expectCreated(caller: string, customer: number, place: Place) {
    const label = `create at ${place ?? 'no station'}`;
    const { status, body } = await call(caller, 'POST', 'calendars', {
      ...HOURS,
      customer_id: customer,
      station_id: stationIdOf(place),
    });
    expect(status, label).toBe(201);
    const rows = await testApp.db
      .select({ id: workCalendars.id })
      .from(workCalendars)
      .where(inScope(customer, stationIdOf(place)));
    expect(rows, label).toHaveLength(1);
    const { id } = rows[0]!;
    expect(calendarOfBody(body), label).toStrictEqual(
      expectedCalendar({ id, version: 1, holidays: [], customerId: customer, place }, true),
    );
    await testApp.db.delete(workCalendars).where(eq(workCalendars.id, id));
  }

  /** A change that is let in makes one new version, read back from the database by its scope. */
  async function expectSaved(caller: string, api: SaveApi, calendar: Calendar) {
    const label = `${calendar.label} / ${api}`;
    const sent = api === 'updateHolidays' ? nextHolidays() : calendar.holidays;
    const patch = api === 'updateHolidays' ? { holidays: sent } : {};
    const { status, body } = await send(caller, api, calendar, patch);
    expect(status, label).toBe(200);
    const added = await testApp.db
      .select({ id: workCalendars.id, version: workCalendars.version })
      .from(workCalendars)
      .where(
        and(
          inScope(calendar.customerId, stationIdOf(calendar.place)),
          gt(workCalendars.version, calendar.version),
        ),
      )
      .orderBy(asc(workCalendars.version));
    expect(
      added.map(({ version }) => version),
      label,
    ).toStrictEqual([calendar.version + 1]);
    const saved = { ...calendar, ...added[0]!, holidays: sent };
    expect(calendarOfBody(body), label).toStrictEqual(expectedCalendar(saved, true));
    // Only now, with the answer checked against the database, follow the scope to its new version.
    Object.assign(calendar, saved);
  }

  async function checkApi(caller: string, access: Access, api: Api, calendar: Calendar) {
    const refusal = REFUSALS[access][api];
    if (refusal !== undefined) {
      const label = `${calendar.label} / ${api}`;
      await expectRefused(label, () => send(caller, api, calendar), refusal);
    } else if (api === 'get' || api === 'holidays') {
      await expectRead(caller, api, calendar, access === 'edit');
    } else {
      await expectSaved(caller, api as SaveApi, calendar);
    }
  }

  /** Every calendar through every API. */
  async function checkEveryApi(caller: string, accessTo: (place: Place) => Access) {
    for (const calendar of calendars) {
      for (const api of APIS) {
        await checkApi(caller, accessTo(calendar.place), api, calendar);
      }
    }
  }

  async function checkList(caller: string, accessTo: (place: Place) => Access) {
    const { status, body } = await call(caller, 'GET', 'calendars');
    expect(status).toBe(200);
    const expected = calendars
      .filter(({ place }) => accessTo(place) !== 'none')
      .map((calendar) => expectedCalendar(calendar, accessTo(calendar.place) === 'edit'));
    const byId = (a: { id: unknown }, b: { id: unknown }) => Number(a.id) - Number(b.id);
    const rows = (body as unknown[]).map(calendarOfBody) as { id: unknown }[];
    expect(rows.sort(byId)).toStrictEqual(expected.sort(byId));
  }

  describe('T09-01: each cell of the table', () => {
    it.each(SCOPED_CALLERS)('%s: the five APIs of one calendar', async (caller) => {
      await checkEveryApi(caller, (place) => accessOf(caller, place));
    });

    it.each(SCOPED_CALLERS)('%s: the list', async (caller) => {
      await checkList(caller, (place) => accessOf(caller, place));
    });

    it.each(['own', 'customer at own'])(
      'an old version of "%s" follows the scope too',
      async (label) => {
        const calendar = calendarOf(label);
        const old = { ...calendar, ...calendar.old };
        expect(old.id).not.toBe(calendar.id);
        expect(old.version).toBeLessThan(calendar.version);
        const refuse = async (caller: string, api: Api, expected: Answer) =>
          expectRefused(`${caller} / ${api}`, () => send(caller, api, old), expected);

        for (const [caller, canEdit] of [
          ['atOwn', true],
          ['atChild', false],
        ] as const) {
          await expectRead(caller, 'get', old, canEdit);
          await expectRead(caller, 'holidays', old, canEdit);
          for (const api of ['update', 'updateHolidays'] as const) {
            await refuse(caller, api, canEdit ? staleAt(calendar.version) : READ_ONLY);
          }
        }
        for (const api of ['get', 'holidays', 'update', 'updateHolidays'] as const) {
          await refuse('atSibling', api, NO_CALENDAR);
        }
      },
    );

    it('creates the calendar of the own station and of a station below', async () => {
      await expectCreated('atOwn', otherCustomerId, 'own');
      await expectCreated('atOwn', otherCustomerId, 'child');
    });
  });

  describe('T09-02: [Hồi quy] all stations', () => {
    it.each(['admin', 'everywhere'])('%s may see and change every calendar', async (caller) => {
      await checkEveryApi(caller, () => 'edit');
      await checkList(caller, () => 'edit');
    });

    it('creates a calendar without a station, and keeps the order of the errors', async () => {
      await expectCreated('everywhere', otherCustomerId, null);

      const wrongScope = { customer_id: MISSING_ID, station_id: MISSING_ID };
      for (const api of ['create', 'update'] as const) {
        await expectRefused(
          api,
          () => send('everywhere', api, calendarOf('own'), wrongScope),
          NO_CUSTOMER,
        );
      }
    });

    it('`resolve` still finds the calendar of any station', async () => {
      const service = testApp.app.get(CalendarsService);
      const at = new Date(Date.now() + 60_000);
      for (const { place, customerId: customer, id } of calendars) {
        const resolved = await service.resolve(customer, stationIdOf(place), at);
        expect(resolved.calendarId).toBe(id);
      }
    });
  });

  describe('T09-03: a foreign calendar or station looks like one that does not exist', () => {
    /** Patches of a change to a calendar. Each one alone would end with another error. */
    const updates = ({ old }: Calendar): Record<string, Record<string, unknown>> => ({
      'the right version': {},
      'an old version': { base_version: old.version },
      'another station': { station_id: stationIds.own },
      'a foreign station': { station_id: stationIds.outside },
      'no station': { station_id: null },
      'a customer that does not exist': { customer_id: MISSING_ID },
      'another customer': { customer_id: otherCustomerId },
    });

    it.each(['sibling', 'customer at sibling', 'outside', 'customer at outside'])(
      'the calendar "%s"',
      async (label) => {
        const foreign = calendarOf(label);
        expect(foreign.old.version).toBeLessThan(foreign.version);
        for (const [side, target] of [
          ['foreign', foreign],
          ['missing', { ...foreign, id: MISSING_ID }],
        ] as const) {
          const refuse = (api: Api, name: string, patch?: Record<string, unknown>) =>
            expectRefused(
              `${side} / ${api} / ${name}`,
              () => send('atOwn', api, target, patch),
              NO_CALENDAR,
            );
          await refuse('get', 'read');
          await refuse('holidays', 'read');
          for (const [name, patch] of Object.entries(updates(foreign))) {
            await refuse('update', name, patch);
          }
          await refuse('updateHolidays', 'the right version');
          await refuse('updateHolidays', 'an old version', { base_version: foreign.old.version });
        }
      },
    );

    it('the old version is really old: with the own calendar it ends with 409', async () => {
      const own = calendarOf('own');
      for (const api of ['update', 'updateHolidays'] as const) {
        await expectRefused(
          api,
          () => send('atOwn', api, own, { base_version: own.old.version }),
          staleAt(own.version),
        );
      }
    });

    it('the station of a new calendar', async () => {
      for (const stationId of [stationIds.sibling, stationIds.outside, MISSING_ID]) {
        for (const customer of [null, customerId, otherCustomerId, MISSING_ID]) {
          await expectRefused(
            `station ${stationId}, customer ${customer}`,
            () =>
              send('atOwn', 'create', calendarOf('own'), {
                customer_id: customer,
                station_id: stationId,
              }),
            NO_STATION,
          );
        }
      }
    });

    it('the station sent with the own calendar', async () => {
      const own = calendarOf('own');
      for (const stationId of [stationIds.sibling, stationIds.outside, MISSING_ID]) {
        for (const patch of [{}, { base_version: own.old.version }, { customer_id: MISSING_ID }]) {
          await expectRefused(
            `station ${stationId}, ${Object.keys(patch).join() || 'the right version'}`,
            () => send('atOwn', 'update', own, { station_id: stationId, ...patch }),
            NO_STATION,
          );
        }
      }
    });

    it('[Hồi quy] the own calendar cannot move to a station that the caller may see', async () => {
      for (const place of [null, 'parent', 'child'] as const) {
        await expectRefused(
          `to ${place ?? 'no station'}`,
          () => send('atOwn', 'update', calendarOf('own'), { station_id: stationIdOf(place) }),
          {
            status: 400,
            body: {
              code: 'VALIDATION_FAILED',
              message: 'Cannot change customer_id or station_id of an existing calendar scope',
            },
          },
        );
      }
    });

    it('without a station, 403 comes before any other error of a new calendar', async () => {
      await expectRefused(
        'no station, missing customer',
        () => send('atOwn', 'create', calendarOf('default'), { customer_id: MISSING_ID }),
        READ_ONLY,
      );
    });

    it('a refused write never waits for the lock of the calendar', async () => {
      const lockedScopes = async (run: () => Promise<void>) => {
        const traces = await capturePerTxSql(testApp.db, run);
        return traces
          .flatMap(({ advisoryKeys }) => advisoryKeys)
          .filter(([space]) => space === ADVISORY_LOCKS.M4_CALENDAR_SCOPE_NS).length;
      };
      const own = calendarOf('own');
      const sibling = calendarOf('sibling');
      const missing = { ...sibling, id: MISSING_ID };
      const refused: [string, () => Promise<Answer>, Answer][] = [
        ...(['create', 'update', 'updateHolidays'] as const).flatMap(
          (api): [string, () => Promise<Answer>, Answer][] => [
            [`parent / ${api}`, () => send('atOwn', api, calendarOf('parent')), READ_ONLY],
            [
              `sibling / ${api}`,
              () => send('atOwn', api, sibling),
              api === 'create' ? NO_STATION : NO_CALENDAR,
            ],
            [
              `missing / ${api}`,
              () => send('atOwn', api, missing, api === 'create' ? { station_id: MISSING_ID } : {}),
              api === 'create' ? NO_STATION : NO_CALENDAR,
            ],
          ],
        ),
        ...[stationIds.sibling, stationIds.outside, MISSING_ID].map(
          (stationId): [string, () => Promise<Answer>, Answer] => [
            `own / update / station ${stationId}`,
            () => send('atOwn', 'update', own, { station_id: stationId }),
            NO_STATION,
          ],
        ),
      ];
      for (const [label, run, expected] of refused) {
        expect(await lockedScopes(() => expectRefused(label, run, expected)), label).toBe(0);
      }
      // The count itself works: every write that is let in does take the lock.
      const create = () => expectCreated('atOwn', otherCustomerId, 'own');
      expect(await lockedScopes(create), 'create').toBe(1);
      for (const api of ['update', 'updateHolidays'] as const) {
        expect(await lockedScopes(() => expectSaved('atOwn', api, own)), api).toBe(1);
      }
    });
  });

  describe('a read is one read-only transaction', () => {
    /** Every query of a read, in the order it must run. */
    const STEPS: [string, RegExp][] = [
      ['roles', /from "user_role"/i],
      ['permissions', /from "role_permission"/i],
      ['user', /from "user"/i],
      ['led teams', /from "team"/i],
      ['own stations', /scoped_stations/i],
      ['stations above', /lineage/i],
      ['calendar', /from "work_calendar"/i],
      ['holidays', /from "holiday"/i],
    ];
    /** What each query reads, in order. */
    const stepsOf = (queries: string[]) =>
      queries.map((query) => STEPS.find(([, pattern]) => pattern.test(query))?.[0] ?? query);

    it.each(['list', 'get', 'holidays'] as const)(
      '%s: the rights, the scope, then the calendar',
      async (api) => {
        const own = calendarOf('own');
        const traces = await capturePerTxSql(testApp.db, async () => {
          if (api === 'list') {
            await checkList('atOwn', (place) => accessOf('atOwn', place));
          } else {
            await expectRead('atOwn', api, own, true);
          }
        });
        expect(
          traces.map(({ config, queries }) => ({ config, steps: stepsOf(queries) })),
        ).toStrictEqual([
          {
            config: { isolationLevel: 'repeatable read', accessMode: 'read only' },
            steps: STEPS.map(([step]) => step),
          },
        ]);
      },
    );
  });

  it('a read checks `sla.manage` again inside its transaction', async () => {
    const service = testApp.app.get(CalendarsService);
    const { id } = calendars[0]!;
    const caller: WriteCaller = {
      userId: users.get('powerless')!.id,
      sessionId: 'unused',
      actor: { userId: users.get('powerless')!.id, source: 'WEB' },
    };
    const reads: Record<string, () => Promise<unknown>> = {
      list: () => service.list(caller),
      get: () => service.getById(id, caller),
      holidays: () => service.listHolidays(id, caller),
    };
    for (const [api, read] of Object.entries(reads)) {
      await expectRefused(
        api,
        async () => {
          try {
            return { status: 200, body: await read() };
          } catch (err) {
            if (err instanceof ApiError) {
              const { status, code, message } = err;
              return { status, body: { code, message } };
            }
            throw err;
          }
        },
        { status: 403, body: { code: 'FORBIDDEN', message: 'Insufficient permissions' } },
      );
    }
  });
});
