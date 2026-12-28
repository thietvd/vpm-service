import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

const NO_CALENDAR = '404 NOT_FOUND: Work calendar not found';
const NO_STATION = '404 NOT_FOUND: Station not found';
const READ_ONLY = '403 FORBIDDEN: Work calendar is read-only for this station scope';

/** The answers of the five APIs that take one calendar. A `POST` on a taken scope ends with 409. */
const ANSWERS = {
  edit: {
    get: '200 can_edit=true',
    holidays: '200',
    create: '409 CONFLICT: Work calendar already exists for this scope',
    update: '200 can_edit=true, saved',
    updateHolidays: '200 can_edit=true, saved',
  },
  view: {
    get: '200 can_edit=false',
    holidays: '200',
    create: READ_ONLY,
    update: READ_ONLY,
    updateHolidays: READ_ONLY,
  },
  none: {
    get: NO_CALENDAR,
    holidays: NO_CALENDAR,
    create: NO_STATION,
    update: NO_CALENDAR,
    updateHolidays: NO_CALENDAR,
  },
} as const satisfies Record<Access, Record<string, string>>;
const APIS = ['get', 'holidays', 'create', 'update', 'updateHolidays'] as const;
type Api = (typeof APIS)[number];

const MISSING_ID = 2_147_483_647;

const HOURS = {
  weekday_start: '08:00',
  weekday_end: '17:00',
  saturday_start: null,
  saturday_end: null,
  sunday_start: null,
  sunday_end: null,
};

interface Calendar {
  label: string;
  place: Place;
  customerId: number | null;
  id: number;
  version: number;
}

interface Answer {
  status: number;
  body: unknown;
}

const isRefusal = (answer: string) => /^40[34] /.test(answer);

describe('M4 calendars by station scope (e2e, #298)', { timeout: 60_000 }, () => {
  let testApp: TestApp;
  let origin: string;
  let customerId: number;
  let otherCustomerId: number;
  const stationIds = {} as Record<StationName, number>;
  const users = new Map<string, LoggedInTestUser>();
  /** The latest version of each scope. */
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
    calendars.push({
      label: 'default',
      place: null,
      customerId: null,
      id: seeded!.id,
      version: seeded!.version,
    });
    const now = new Date();
    for (const place of [null, ...STATIONS]) {
      for (const customer of place === null ? [customerId] : [null, customerId]) {
        const [row] = await db
          .insert(workCalendars)
          .values({
            ...HOURS,
            customer_id: customer,
            station_id: place === null ? null : stationIds[place],
            timezone: '+07:00',
            version: 1,
            effective_from: new Date('2026-01-01T00:00:00Z'),
            created_at: now,
            updated_at: now,
          })
          .returning({ id: workCalendars.id });
        await db.insert(holidays).values({
          calendar_id: row!.id,
          date: '2027-01-01',
          name: 'New Year',
          created_at: now,
          updated_at: now,
        });
        calendars.push({
          label: [customer === null ? null : 'customer', place].filter(Boolean).join(' at '),
          place,
          customerId: customer,
          id: row!.id,
          version: 1,
        });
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
  async function countRows(): Promise<string> {
    const res = await testApp.db.execute<{ total: string }>(sql`
      SELECT concat_ws('/',
        (SELECT count(*) FROM "work_calendar"),
        (SELECT count(*) FROM "holiday"),
        (SELECT count(*) FROM "audit_log")) AS total
    `);
    return extractRows<{ total: string }>(res)[0]!.total;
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

  function send(caller: string, api: Api, calendar: Calendar): Promise<Answer> {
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
        });
      case 'update':
        return call(caller, 'PUT', `calendars/${calendar.id}`, {
          ...nextHours(),
          base_version: calendar.version,
        });
      case 'updateHolidays':
        return call(caller, 'PUT', 'holidays', {
          calendar_id: calendar.id,
          holidays: nextHolidays(),
          base_version: calendar.version,
        });
    }
  }

  /** The answer in one line. Follows the calendar to its new version. */
  function describeAnswer({ status, body }: Answer, calendar: Calendar): string {
    if (status >= 400) {
      const { code, message, ...rest } = body as { code: string; message: string };
      const details = status === 409 || Object.keys(rest).length === 0 ? '' : ', with details';
      return `${status} ${code}: ${message}${details}`;
    }
    if (Array.isArray(body)) {
      return String(status);
    }
    const dto = body as { id: number; version: number; can_edit: unknown };
    const saved = dto.version === calendar.version + 1 && dto.id !== calendar.id;
    calendar.id = dto.id;
    calendar.version = dto.version;
    return `${status} can_edit=${String(dto.can_edit)}${saved ? ', saved' : ''}`;
  }

  const accessOf = (caller: ScopedCaller, place: Place): Access =>
    place === null ? 'view' : ACCESS[caller][place];

  /** Every calendar through every API: lines `calendar / api: answer`. */
  async function answersOf(caller: string): Promise<string[]> {
    const lines: string[] = [];
    for (const calendar of calendars) {
      for (const api of APIS) {
        const before = await countRows();
        const answer = describeAnswer(await send(caller, api, calendar), calendar);
        const wrote = isRefusal(answer) && (await countRows()) !== before;
        lines.push(`${calendar.label} / ${api}: ${answer}${wrote ? ', BUT WROTE' : ''}`);
      }
    }
    return lines;
  }

  const listed = (rows: { id: number; can_edit: unknown; holidays: unknown[] }[]) =>
    rows
      .map((row) => `${row.id} can_edit=${String(row.can_edit)} holidays=${row.holidays.length}`)
      .sort();

  async function listOf(caller: string): Promise<string[]> {
    const { status, body } = await call(caller, 'GET', 'calendars');
    expect(status).toBe(200);
    return listed(body as { id: number; can_edit: unknown; holidays: unknown[] }[]);
  }

  /** The rows of the list, with the default calendar without a holiday until someone adds one. */
  async function expectedList(accessTo: (place: Place) => Access): Promise<string[]> {
    const rows = [];
    for (const { id, place } of calendars) {
      const access = accessTo(place);
      if (access !== 'none') {
        const found = await testApp.db.select().from(holidays).where(eq(holidays.calendar_id, id));
        rows.push({ id, can_edit: access === 'edit', holidays: found });
      }
    }
    return listed(rows);
  }

  describe('T09-01: each cell of the table', () => {
    it.each(SCOPED_CALLERS)('%s: the five APIs of one calendar', async (caller) => {
      const expected = calendars.flatMap(({ label, place }) =>
        APIS.map((api) => `${label} / ${api}: ${ANSWERS[accessOf(caller, place)][api]}`),
      );
      expect(await answersOf(caller)).toEqual(expected);
    });

    it.each(SCOPED_CALLERS)('%s: the list', async (caller) => {
      expect(await listOf(caller)).toEqual(await expectedList((place) => accessOf(caller, place)));
    });

    it('an old version follows the scope too', async () => {
      const calendar = calendars.find(({ label }) => label === 'own')!;
      const [first] = await testApp.db
        .select()
        .from(workCalendars)
        .where(eq(workCalendars.station_id, stationIds.own))
        .orderBy(asc(workCalendars.version))
        .limit(1);
      expect(first!.id).not.toBe(calendar.id);
      const old: Calendar = { ...calendar, id: first!.id, version: first!.version };
      const oldAnswers = async (caller: string) => {
        const lines: string[] = [];
        for (const api of ['get', 'holidays', 'update', 'updateHolidays'] as const) {
          lines.push(describeAnswer(await send(caller, api, old), { ...old }));
        }
        return lines;
      };
      const stale = '409 STALE_VERSION: Work calendar version does not match latest version';

      expect(await oldAnswers('atOwn')).toEqual(['200 can_edit=true', '200', stale, stale]);
      expect(await oldAnswers('atChild')).toEqual([
        '200 can_edit=false',
        '200',
        READ_ONLY,
        READ_ONLY,
      ]);
      expect(await oldAnswers('atSibling')).toEqual([
        NO_CALENDAR,
        NO_CALENDAR,
        NO_CALENDAR,
        NO_CALENDAR,
      ]);
    });

    it('creates the calendar of the own station and of a station below', async () => {
      const created: number[] = [];
      for (const place of ['own', 'child'] as const) {
        const { status, body } = await call('atOwn', 'POST', 'calendars', {
          ...HOURS,
          customer_id: otherCustomerId,
          station_id: stationIds[place],
        });
        expect(status).toBe(201);
        expect(body).toMatchObject({ station_id: stationIds[place], version: 1, can_edit: true });
        created.push((body as { id: number }).id);
      }
      for (const id of created) {
        await testApp.db.delete(workCalendars).where(eq(workCalendars.id, id));
      }
    });
  });

  describe('T09-02: [Hồi quy] all stations', () => {
    it.each(['admin', 'everywhere'])('%s may see and change every calendar', async (caller) => {
      const expected = calendars.flatMap(({ label }) =>
        APIS.map((api) => `${label} / ${api}: ${ANSWERS.edit[api]}`),
      );
      expect(await answersOf(caller)).toEqual(expected);
      expect(await listOf(caller)).toEqual(await expectedList(() => 'edit'));
    });

    it('creates a calendar without a station, and keeps the order of the errors', async () => {
      const created = await call('everywhere', 'POST', 'calendars', {
        ...HOURS,
        customer_id: otherCustomerId,
        station_id: null,
      });
      expect(created.status).toBe(201);
      expect(created.body).toMatchObject({ station_id: null, can_edit: true });
      await testApp.db
        .delete(workCalendars)
        .where(eq(workCalendars.id, (created.body as { id: number }).id));

      const noCustomer = { code: 'NOT_FOUND', message: 'Customer not found' };
      const wrongScope = { customer_id: MISSING_ID, station_id: MISSING_ID };
      const own = calendars.find(({ label }) => label === 'own')!;
      expect(await call('everywhere', 'POST', 'calendars', { ...HOURS, ...wrongScope })).toEqual({
        status: 404,
        body: noCustomer,
      });
      expect(
        await call('everywhere', 'PUT', `calendars/${own.id}`, {
          ...HOURS,
          ...wrongScope,
          base_version: own.version,
        }),
      ).toEqual({ status: 404, body: noCustomer });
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
    const NOT_FOUND_CALENDAR: Answer = {
      status: 404,
      body: { code: 'NOT_FOUND', message: 'Work calendar not found' },
    };
    const NOT_FOUND_STATION: Answer = {
      status: 404,
      body: { code: 'NOT_FOUND', message: 'Station not found' },
    };
    const calendarOf = (label: string) => calendars.find((item) => item.label === label)!;

    /** The changes sent to a foreign calendar. Each one alone would end with another error. */
    const updates = (): Record<string, Record<string, unknown>> => ({
      'the right version': {},
      'an old version': { base_version: 99 },
      'another station': { station_id: stationIds.own },
      'a foreign station': { station_id: stationIds.outside },
      'no station': { station_id: null },
      'a customer that does not exist': { customer_id: MISSING_ID },
      'another customer': { customer_id: otherCustomerId },
    });

    it.each(['sibling', 'customer at sibling', 'outside', 'customer at outside'])(
      'the calendar "%s"',
      async (label) => {
        const { id, version } = calendarOf(label);
        const before = await countRows();
        for (const calendarId of [id, MISSING_ID]) {
          expect(await call('atOwn', 'GET', `calendars/${calendarId}`)).toEqual(NOT_FOUND_CALENDAR);
          expect(await call('atOwn', 'GET', `holidays?calendar_id=${calendarId}`)).toEqual(
            NOT_FOUND_CALENDAR,
          );
          for (const [name, patch] of Object.entries(updates())) {
            const body = { ...nextHours(), base_version: version, ...patch };
            expect(await call('atOwn', 'PUT', `calendars/${calendarId}`, body), name).toEqual(
              NOT_FOUND_CALENDAR,
            );
          }
          for (const baseVersion of [version, 99]) {
            const body = {
              calendar_id: calendarId,
              holidays: nextHolidays(),
              base_version: baseVersion,
            };
            expect(await call('atOwn', 'PUT', 'holidays', body)).toEqual(NOT_FOUND_CALENDAR);
          }
        }
        expect(await countRows()).toBe(before);
      },
    );

    it('the station of a new calendar', async () => {
      const before = await countRows();
      for (const stationId of [stationIds.sibling, stationIds.outside, MISSING_ID]) {
        for (const customer of [null, customerId, otherCustomerId, MISSING_ID]) {
          const body = { ...nextHours(), customer_id: customer, station_id: stationId };
          expect(await call('atOwn', 'POST', 'calendars', body)).toEqual(NOT_FOUND_STATION);
        }
      }
      expect(await countRows()).toBe(before);
    });

    it('the station sent with the own calendar', async () => {
      const { id, version } = calendarOf('own');
      const before = await countRows();
      for (const stationId of [stationIds.sibling, stationIds.outside, MISSING_ID]) {
        for (const patch of [{}, { base_version: 99 }, { customer_id: MISSING_ID }]) {
          const body = {
            ...nextHours(),
            base_version: version,
            station_id: stationId,
            ...patch,
          };
          expect(await call('atOwn', 'PUT', `calendars/${id}`, body)).toEqual(NOT_FOUND_STATION);
        }
      }
      expect(await countRows()).toBe(before);
    });

    it('[Hồi quy] the own calendar cannot move to a station that the caller may see', async () => {
      const { id, version } = calendarOf('own');
      for (const stationId of [null, stationIds.parent, stationIds.child]) {
        const body = { ...nextHours(), base_version: version, station_id: stationId };
        expect(await call('atOwn', 'PUT', `calendars/${id}`, body)).toEqual({
          status: 400,
          body: {
            code: 'VALIDATION_FAILED',
            message: 'Cannot change customer_id or station_id of an existing calendar scope',
          },
        });
      }
    });

    it('without a station, 403 comes before any other error of a new calendar', async () => {
      const body = { ...nextHours(), customer_id: MISSING_ID, station_id: null };
      expect(describeAnswer(await call('atOwn', 'POST', 'calendars', body), calendars[0]!)).toBe(
        READ_ONLY,
      );
    });

    it('a refused write never waits for the lock of the calendar', async () => {
      const lockedScopes = async (run: () => Promise<unknown>) => {
        const traces = await capturePerTxSql(testApp.db, async () => {
          await run();
        });
        return traces
          .flatMap(({ advisoryKeys }) => advisoryKeys)
          .filter(([space]) => space === ADVISORY_LOCKS.M4_CALENDAR_SCOPE_NS).length;
      };
      for (const label of ['parent', 'sibling']) {
        for (const api of ['create', 'update', 'updateHolidays'] as const) {
          expect(await lockedScopes(() => send('atOwn', api, calendarOf(label)))).toBe(0);
        }
      }
      // The count itself works: a write that is let in does take the lock.
      expect(await lockedScopes(() => send('atOwn', 'create', calendarOf('own')))).toBe(1);
    });
  });

  it('a read checks `sla.manage` again inside its transaction', async () => {
    const service = testApp.app.get(CalendarsService);
    const { id } = calendars[0]!;
    const caller: WriteCaller = {
      userId: users.get('powerless')!.id,
      sessionId: 'unused',
      actor: { userId: users.get('powerless')!.id, source: 'WEB' },
    };
    const refusal = { status: 403, code: 'FORBIDDEN', message: 'Insufficient permissions' };
    await expect(service.list(caller)).rejects.toMatchObject(refusal);
    await expect(service.getById(id, caller)).rejects.toMatchObject(refusal);
    await expect(service.listHolidays(id, caller)).rejects.toMatchObject(refusal);
  });
});
