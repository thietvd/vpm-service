import type { EmailQueueAlertDto, EmailState, Page, EmailListItemDto } from '@vpm/shared';
import { eq, ne } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  testSender,
  tmsTemplateDefinition,
} from '../../../../packages/shared/test/fixtures/email-template.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import type { Db } from '../../src/db/client.js';
import type { UserScope } from '../../src/modules/m1-platform/core/scope.service.js';
import { SettingsService } from '../../src/modules/m1-platform/core/settings.service.js';
import { rolePermissions, stations, systemSettings } from '../../src/modules/m1-platform/schema.js';
import { equipment } from '../../src/modules/m3-equipment/schema.js';
import { CalendarsService } from '../../src/modules/m4-sla-config/calendars.service.js';
import { workCalendars } from '../../src/modules/m4-sla-config/schema.js';
import { EmailAlertService } from '../../src/modules/m5-tickets/email/email-alert.service.js';
import { EmailQueryService } from '../../src/modules/m5-tickets/email/email-query.service.js';
import { MailSourceStateService } from '../../src/modules/m5-tickets/email/mail-source-state.service.js';
import {
  emailMessages,
  emailTemplates,
  mailSourceStates,
} from '../../src/modules/m5-tickets/email/schema.js';
import { createAndLoginUser, insertTestCustomer, type LoggedInTestUser } from '../helpers/rbac.js';
import { sendJson, type ApiResult } from '../helpers/record-version.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { createCustomRole } from '../helpers/writer-verification.js';

const MINUTE = 60_000;
const SYSTEM_ACTOR = { userId: null, source: 'SYSTEM' as const };
const EFFECTIVE_PAST = new Date('2026-01-01T00:00:00+07:00');

type NewMail = typeof emailMessages.$inferInsert;

const EMPTY_EDIT: NonNullable<NewMail['manual_edit']> = {
  v: 1,
  reference_no: null,
  fault_start_time: null,
  fault_description: null,
  tower: null,
  contact_name: null,
  contact_phone: null,
};

function expectForbidden({ status, body }: ApiResult): void {
  expect(status).toBe(403);
  const fields = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  expectSafe(
    Object.keys(fields).sort().join() === 'code,message',
    'A refusal must hold a code and a message, and nothing else',
  );
  expectSafe(fields['code'] === 'FORBIDDEN', 'A refusal must have the code FORBIDDEN');
  expectSafe(
    fields['message'] === 'Insufficient permissions',
    'A refusal must have the fixed message',
  );
}

describe('EmailAlertService & GET /emails/queue/alert (#319)', { timeout: 30_000 }, () => {
  let testApp: TestApp;
  let db: Db;
  let customerId: number;
  let customer2Id: number;
  let stationA: number;
  let stationB: number;
  let eqA1: number;
  let eqA2: number;
  let eqACustomer2: number;
  let eqB1: number;
  let templateId: number;
  let coordA: LoggedInTestUser;
  let eng: LoggedInTestUser;
  let seq = 0;

  beforeAll(async () => {
    testApp = await createTestApp();
    db = testApp.db;

    customerId = (await insertTestCustomer(db, { name: 'Alert Bank' })).id;
    customer2Id = (await insertTestCustomer(db, { name: 'Alert Bank Two' })).id;

    const addStation = async (name: string) => {
      const [row] = await db.insert(stations).values({ name, type: 'OPT' }).returning({
        id: stations.id,
      });
      return row!.id;
    };
    stationA = await addStation('Alert Station A');
    stationB = await addStation('Alert Station B');

    const addDevice = async (stationId: number, serial: string, ownerCustomerId = customerId) => {
      const [row] = await db
        .insert(equipment)
        .values({
          customer_id: ownerCustomerId,
          station_id: stationId,
          serial_no: serial,
          equipment_type: 'I60XL',
        })
        .returning({ id: equipment.id });
      return row!.id;
    };
    eqA1 = await addDevice(stationA, 'SN-ALERT-A1');
    eqA2 = await addDevice(stationA, 'SN-ALERT-A2');
    eqACustomer2 = await addDevice(stationA, 'SN-ALERT-A-C2', customer2Id);
    eqB1 = await addDevice(stationB, 'SN-ALERT-B1');

    const [tpl] = await db
      .insert(emailTemplates)
      .values({
        customer_id: customerId,
        code: 'alert-tpl',
        name: 'Alert Template',
        mode: 'CHAY_THU',
        ...tmsTemplateDefinition([testSender('alert')]),
      })
      .returning({ id: emailTemplates.id });
    templateId = tpl!.id;

    coordA = await createAndLoginUser(db, testApp.app.getHttpServer(), {
      username: 'alert.coord.a',
      roleCodes: ['COORD'],
      stationIds: [stationA],
      all_stations: false,
    });
    eng = await createAndLoginUser(db, testApp.app.getHttpServer(), {
      username: 'alert.eng',
      roleCodes: ['ENG'],
      all_stations: true,
    });
  });

  afterAll(async () => {
    await testApp.close();
  });

  beforeEach(async () => {
    await db.delete(emailMessages);
    await db.delete(mailSourceStates);
    await db.delete(systemSettings);
    // Keep only the seeded default work calendar (customer_id IS NULL AND station_id IS NULL).
    const allCals = await db.select().from(workCalendars);
    for (const cal of allCals) {
      if (cal.customer_id !== null || cal.station_id !== null) {
        await db.delete(workCalendars).where(eq(workCalendars.id, cal.id));
      }
    }
    // Set default calendar to the plan test calendar: Mon-Fri 08:30-18:00, Sat 08:30-12:00, Sun off.
    await db
      .update(workCalendars)
      .set({
        weekday_start: '08:30',
        weekday_end: '18:00',
        saturday_start: '08:30',
        saturday_end: '12:00',
        sunday_start: null,
        sunday_end: null,
      })
      .where(ne(workCalendars.id, -1));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const alertService = () => testApp.app.get(EmailAlertService, { strict: false });
  const sourceStateService = () => testApp.app.get(MailSourceStateService, { strict: false });
  const settingsService = () => testApp.app.get(SettingsService, { strict: false });
  const calendarsService = () => testApp.app.get(CalendarsService, { strict: false });

  const inReadTx = <T>(fn: (tx: Db) => Promise<T>) =>
    db.transaction(fn, { isolationLevel: 'repeatable read', accessMode: 'read only' });

  const addCalendar = async (opts: {
    customerId: number | null;
    stationId: number | null;
    weekday: [string, string];
    saturday?: [string, string] | null;
    sunday?: [string, string] | null;
  }) => {
    await db.insert(workCalendars).values({
      customer_id: opts.customerId,
      station_id: opts.stationId,
      weekday_start: opts.weekday[0],
      weekday_end: opts.weekday[1],
      saturday_start: opts.saturday ? opts.saturday[0] : null,
      saturday_end: opts.saturday ? opts.saturday[1] : null,
      sunday_start: opts.sunday ? opts.sunday[0] : null,
      sunday_end: opts.sunday ? opts.sunday[1] : null,
      timezone: '+07:00',
      version: 1,
      effective_from: EFFECTIVE_PAST,
    });
  };

  const addMail = async (opts: {
    receivedAt: Date;
    state?: EmailState;
    reason?: NewMail['reason'];
    customerId?: number | null;
    templateId?: number | null;
    equipmentId?: number | null;
    headEmailId?: number | null;
    edited?: boolean;
    manualEquipmentId?: number | null;
  }): Promise<number> => {
    seq += 1;
    const state = opts.state ?? 'HANG_DOI_TAY';
    const reason =
      opts.reason !== undefined
        ? opts.reason
        : state === 'HANG_DOI_TAY'
          ? 'KHONG_KHOP_MAU'
          : state === 'BO_QUA'
            ? 'RE_FW'
            : null;
    const [row] = await db
      .insert(emailMessages)
      .values({
        gmail_message_id: `file:alert-${seq}`,
        sender: 'sender@example.com',
        subject: `Subject ${seq}`,
        received_at: opts.receivedAt,
        state,
        reason,
        customer_id: opts.customerId === undefined ? customerId : opts.customerId,
        template_id: opts.templateId === undefined ? templateId : opts.templateId,
        equipment_id: opts.equipmentId ?? null,
        head_email_id: opts.headEmailId ?? null,
        manual_edit: opts.edited ? EMPTY_EDIT : null,
        manual_edited_at: opts.edited ? opts.receivedAt : null,
        manual_equipment_id: opts.manualEquipmentId ?? null,
      })
      .returning({ id: emailMessages.id });
    return row!.id;
  };

  const scopeOf = (stationIds: number[], allStations = false): UserScope => ({
    allStations,
    stationIds,
    ledTeamIds: [],
  });

  it('T03-01: counts working time across overnight close; strict > 15m; future received_at is 0', async () => {
    // Monday 2026-12-21 17:50 (+07:00): 10 working minutes left on Monday.
    await addMail({ receivedAt: new Date('2026-12-21T17:50:00+07:00'), equipmentId: eqA1 });

    // Tuesday 08:34:59 (+07:00) -> 14m59s = 899_000 ms -> not over
    expect(
      await inReadTx((tx) =>
        alertService().queueAlert(tx, undefined, new Date('2026-12-22T08:34:59+07:00')),
      ),
    ).toEqual({
      waiting: 1,
      over_count: false,
      longest_wait_ms: 899_000,
      over_wait: false,
      max_waiting: 10,
      wait_minutes: 15,
    });

    // Tuesday 08:35:00 (+07:00) -> exact 15m = 900_000 ms -> not over
    expect(
      await inReadTx((tx) =>
        alertService().queueAlert(tx, undefined, new Date('2026-12-22T08:35:00+07:00')),
      ),
    ).toEqual({
      waiting: 1,
      over_count: false,
      longest_wait_ms: 900_000,
      over_wait: false,
      max_waiting: 10,
      wait_minutes: 15,
    });

    // Tuesday 08:35:01 (+07:00) -> 15m01s = 901_000 ms -> over
    expect(
      await inReadTx((tx) =>
        alertService().queueAlert(tx, undefined, new Date('2026-12-22T08:35:01+07:00')),
      ),
    ).toEqual({
      waiting: 1,
      over_count: false,
      longest_wait_ms: 901_000,
      over_wait: true,
      max_waiting: 10,
      wait_minutes: 15,
    });

    // Future received_at yields 0, never negative.
    expect(
      await inReadTx((tx) =>
        alertService().queueAlert(tx, undefined, new Date('2026-12-21T17:45:00+07:00')),
      ),
    ).toEqual({
      waiting: 1,
      over_count: false,
      longest_wait_ms: 0,
      over_wait: false,
      max_waiting: 10,
      wait_minutes: 15,
    });
  });

  it('T03-02: takes longest working wait across groups, even when an earlier mail is at a closed station', async () => {
    await addCalendar({ customerId, stationId: stationA, weekday: ['08:30', '18:00'] });
    await addCalendar({ customerId, stationId: stationB, weekday: ['08:00', '22:00'] });

    // Mail 1 (earlier): 17:55 at station A -> only 5m working time by 19:00.
    await addMail({ receivedAt: new Date('2026-12-21T17:55:00+07:00'), equipmentId: eqA1 });
    // Mail 2 (later): 18:30 at station B -> 30m working time by 19:00.
    await addMail({ receivedAt: new Date('2026-12-21T18:30:00+07:00'), equipmentId: eqB1 });

    expect(
      await inReadTx((tx) =>
        alertService().queueAlert(tx, undefined, new Date('2026-12-21T19:00:00+07:00')),
      ),
    ).toEqual({
      waiting: 2,
      over_count: false,
      longest_wait_ms: 30 * MINUTE,
      over_wait: true,
      max_waiting: 10,
      wait_minutes: 15,
    });
  });

  it('T03-03: picks station calendar from mail device, head mail device, or customer calendar', async () => {
    // Three disjoint working windows on Monday 2026-12-21:
    // Station A: 08:00-10:00; Station B: 11:00-13:00; Customer: 14:00-16:00.
    await addCalendar({ customerId, stationId: stationA, weekday: ['08:00', '10:00'] });
    await addCalendar({ customerId, stationId: stationB, weekday: ['11:00', '13:00'] });
    await addCalendar({ customerId, stationId: null, weekday: ['14:00', '16:00'] });

    // Case 1: mail matched directly to station A device.
    await addMail({ receivedAt: new Date('2026-12-21T08:00:00+07:00'), equipmentId: eqA1 });
    expect(
      await inReadTx((tx) =>
        alertService().queueAlert(tx, undefined, new Date('2026-12-21T09:00:00+07:00')),
      ),
    ).toEqual({
      waiting: 1,
      over_count: false,
      longest_wait_ms: 60 * MINUTE,
      over_wait: true,
      max_waiting: 10,
      wait_minutes: 15,
    });

    // Case 2: mail has no device, but its head assignment has a device at station B.
    await db.delete(emailMessages);
    const headId = await addMail({
      receivedAt: new Date('2026-12-21T11:00:00+07:00'),
      state: 'DA_PHAN_TICH',
      equipmentId: eqB1,
    });
    await addMail({
      receivedAt: new Date('2026-12-21T11:20:00+07:00'),
      equipmentId: null,
      headEmailId: headId,
    });
    // At 12:00 only Station B calendar is open -> 40m (customer calendar 14:00-16:00 would give 0).
    expect(
      await inReadTx((tx) =>
        alertService().queueAlert(tx, undefined, new Date('2026-12-21T12:00:00+07:00')),
      ),
    ).toEqual({
      waiting: 1,
      over_count: false,
      longest_wait_ms: 40 * MINUTE,
      over_wait: true,
      max_waiting: 10,
      wait_minutes: 15,
    });

    // Case 3: mail has no device and no head device -> falls back to customer calendar (14:00-16:00).
    // Received 13:40, checked 14:10 -> customer calendar gives 10m (not over), whereas default calendar
    // (08:30-18:00) would give 30m (over_wait: true).
    await db.delete(emailMessages);
    await addMail({ receivedAt: new Date('2026-12-21T13:40:00+07:00'), equipmentId: null });
    const resolveSpy = vi.spyOn(calendarsService(), 'resolve');
    const case3Now = new Date('2026-12-21T14:10:00+07:00');
    expect(await inReadTx((tx) => alertService().queueAlert(tx, undefined, case3Now))).toEqual({
      waiting: 1,
      over_count: false,
      longest_wait_ms: 10 * MINUTE,
      over_wait: false,
      max_waiting: 10,
      wait_minutes: 15,
    });
    expect(resolveSpy).toHaveBeenCalledTimes(1);
    expect(resolveSpy).toHaveBeenCalledWith(customerId, null, case3Now, expect.anything());
  });

  it('T03-04: respects email.queue_max_waiting, email.queue_wait_minutes, and skips edited mails', async () => {
    const now = new Date('2026-12-21T10:00:00+07:00');
    const recent = new Date('2026-12-21T09:55:00+07:00'); // 5m working time

    // 10 waiting + 2 edited waiting mails -> waiting is 10, over_count is false.
    for (let i = 0; i < 10; i += 1) {
      await addMail({ receivedAt: recent, equipmentId: eqA1 });
    }
    await addMail({
      receivedAt: new Date('2026-12-21T08:30:00+07:00'),
      equipmentId: eqA1,
      edited: true,
    });
    await addMail({
      receivedAt: new Date('2026-12-21T08:30:00+07:00'),
      equipmentId: eqA1,
      edited: true,
    });
    expect(await inReadTx((tx) => alertService().queueAlert(tx, undefined, now))).toEqual({
      waiting: 10,
      over_count: false,
      longest_wait_ms: 5 * MINUTE,
      over_wait: false,
      max_waiting: 10,
      wait_minutes: 15,
    });

    // 11th waiting mail -> over_count is true.
    await addMail({ receivedAt: recent, equipmentId: eqA1 });
    expect(await inReadTx((tx) => alertService().queueAlert(tx, undefined, now))).toEqual({
      waiting: 11,
      over_count: true,
      longest_wait_ms: 5 * MINUTE,
      over_wait: false,
      max_waiting: 10,
      wait_minutes: 15,
    });

    // Change settings: max_waiting = 5, wait_minutes = 4.
    await db.delete(emailMessages);
    await settingsService().setMany(SYSTEM_ACTOR, {
      'email.queue_max_waiting': 5,
      'email.queue_wait_minutes': 4,
    });
    for (let i = 0; i < 5; i += 1) {
      await addMail({ receivedAt: new Date('2026-12-21T09:56:00+07:00'), equipmentId: eqA1 }); // exact 4m
    }
    expect(await inReadTx((tx) => alertService().queueAlert(tx, undefined, now))).toEqual({
      waiting: 5,
      over_count: false,
      longest_wait_ms: 4 * MINUTE,
      over_wait: false,
      max_waiting: 5,
      wait_minutes: 4,
    });

    await addMail({ receivedAt: recent, equipmentId: eqA1 }); // 6th mail, 5m > 4m
    expect(await inReadTx((tx) => alertService().queueAlert(tx, undefined, now))).toEqual({
      waiting: 6,
      over_count: true,
      longest_wait_ms: 5 * MINUTE,
      over_wait: true,
      max_waiting: 5,
      wait_minutes: 4,
    });
  });

  it('T03-05: COORD of station A sees zero waiting and no alert when station B has 11 overdue mails', async () => {
    const now = new Date('2026-12-21T11:00:00+07:00');
    for (let i = 0; i < 11; i += 1) {
      await addMail({ receivedAt: new Date('2026-12-21T09:00:00+07:00'), equipmentId: eqB1 });
    }
    expect(await inReadTx((tx) => alertService().queueAlert(tx, scopeOf([stationA]), now))).toEqual(
      {
        waiting: 0,
        over_count: false,
        longest_wait_ms: null,
        over_wait: false,
        max_waiting: 10,
        wait_minutes: 15,
      },
    );
  });

  it('T03-06: 50 waiting mails at the same customer and station resolve calendar only once', async () => {
    const now = new Date('2026-12-21T10:00:00+07:00');
    for (let i = 0; i < 50; i += 1) {
      await addMail({
        receivedAt: new Date(now.getTime() - (i + 1) * 10_000),
        equipmentId: i % 2 === 0 ? eqA1 : eqA2,
      });
    }
    const resolveSpy = vi.spyOn(calendarsService(), 'resolve');
    const result = await inReadTx((tx) => alertService().queueAlert(tx, undefined, now));
    expect(result).toEqual({
      waiting: 50,
      over_count: true,
      longest_wait_ms: 500_000,
      over_wait: false,
      max_waiting: 10,
      wait_minutes: 15,
    });
    expect(resolveSpy).toHaveBeenCalledTimes(1);
    expect(resolveSpy).toHaveBeenCalledWith(customerId, stationA, now, expect.anything());
  });

  it('T03-06b: two customers at the same station with different calendars resolve twice and pick the longer wait', async () => {
    // Customer 1 at station A: 08:30-18:00 (mail received 17:55 -> 5m working time by 19:00).
    // Customer 2 at station A: 08:00-22:00 (mail received 18:30 -> 30m working time by 19:00).
    await addCalendar({ customerId, stationId: stationA, weekday: ['08:30', '18:00'] });
    await addCalendar({
      customerId: customer2Id,
      stationId: stationA,
      weekday: ['08:00', '22:00'],
    });

    await addMail({
      receivedAt: new Date('2026-12-21T17:55:00+07:00'),
      customerId,
      equipmentId: eqA1,
    });
    await addMail({
      receivedAt: new Date('2026-12-21T18:30:00+07:00'),
      customerId: customer2Id,
      equipmentId: eqACustomer2,
    });

    const now = new Date('2026-12-21T19:00:00+07:00');
    const resolveSpy = vi.spyOn(calendarsService(), 'resolve');
    expect(await inReadTx((tx) => alertService().queueAlert(tx, undefined, now))).toEqual({
      waiting: 2,
      over_count: false,
      longest_wait_ms: 30 * MINUTE,
      over_wait: true,
      max_waiting: 10,
      wait_minutes: 15,
    });
    expect(resolveSpy).toHaveBeenCalledTimes(2);
    expect(resolveSpy).toHaveBeenCalledWith(customerId, stationA, now, expect.anything());
    expect(resolveSpy).toHaveBeenCalledWith(customer2Id, stationA, now, expect.anything());
  });

  it('T03-07: connection status follows precedence table, 10m boundary, and STALE beats ERROR', async () => {
    const now = new Date('2026-12-21T10:00:00.000+07:00');

    // No row -> NOT_CONFIGURED
    expect(await inReadTx((tx) => alertService().connection(tx, now))).toEqual({
      status: 'NOT_CONFIGURED',
      last_success_at: null,
      last_error: null,
      last_error_at: null,
      failure_count: 0,
    });

    // Started exactly 10m ago, succeeded -> OK
    const exact10m = new Date(now.getTime() - 10 * MINUTE);
    await sourceStateService().markStarted('imap-main', exact10m);
    await sourceStateService().markSuccess('imap-main', exact10m);
    expect(await inReadTx((tx) => alertService().connection(tx, now))).toEqual({
      status: 'OK',
      last_success_at: '2026-12-21T09:50:00+07:00',
      last_error: null,
      last_error_at: null,
      failure_count: 0,
    });

    // Started 10m + 1ms ago, no error -> STALE
    const over10m = new Date(now.getTime() - 10 * MINUTE - 1);
    await db
      .update(mailSourceStates)
      .set({ last_started_at: over10m })
      .where(eq(mailSourceStates.source, 'imap-main'));
    expect(await inReadTx((tx) => alertService().connection(tx, now))).toEqual({
      status: 'STALE',
      last_success_at: '2026-12-21T09:50:00+07:00',
      last_error: null,
      last_error_at: null,
      failure_count: 0,
    });

    // Started exactly 10m ago, with error -> ERROR
    const errAt = new Date('2026-12-21T09:55:00+07:00');
    await db
      .update(mailSourceStates)
      .set({ last_started_at: exact10m })
      .where(eq(mailSourceStates.source, 'imap-main'));
    await sourceStateService().markFailure('imap-main', 'MAILBOX_AUTH_FAILED', errAt);
    expect(await inReadTx((tx) => alertService().connection(tx, now))).toEqual({
      status: 'ERROR',
      last_success_at: '2026-12-21T09:50:00+07:00',
      last_error: 'MAILBOX_AUTH_FAILED',
      last_error_at: '2026-12-21T09:55:00+07:00',
      failure_count: 1,
    });

    // Both error AND > 10m -> STALE beats ERROR
    await db
      .update(mailSourceStates)
      .set({ last_started_at: over10m })
      .where(eq(mailSourceStates.source, 'imap-main'));
    expect(await inReadTx((tx) => alertService().connection(tx, now))).toEqual({
      status: 'STALE',
      last_success_at: '2026-12-21T09:50:00+07:00',
      last_error: 'MAILBOX_AUTH_FAILED',
      last_error_at: '2026-12-21T09:55:00+07:00',
      failure_count: 1,
    });
  });

  it('T03-08: silence counts only 08:00-21:00 (+07:00) overnight; >120m WARNING, >240m CRITICAL', async () => {
    await sourceStateService().markStarted('imap-main', new Date('2026-12-20T08:00:00+07:00'));
    await addMail({
      receivedAt: new Date('2026-12-21T20:00:00+07:00'),
      state: 'DA_PHAN_TICH',
    });

    const cases: Array<[string, number, 'NONE' | 'WARNING' | 'CRITICAL']> = [
      ['2026-12-21T21:30:00+07:00', 60 * MINUTE, 'NONE'],
      ['2026-12-22T08:30:00+07:00', 90 * MINUTE, 'NONE'],
      ['2026-12-22T09:00:00+07:00', 120 * MINUTE, 'NONE'],
      ['2026-12-22T09:00:01+07:00', 120 * MINUTE + 1000, 'WARNING'],
      ['2026-12-22T11:00:00+07:00', 240 * MINUTE, 'WARNING'],
      ['2026-12-22T11:00:01+07:00', 240 * MINUTE + 1000, 'CRITICAL'],
    ];

    for (const [iso, quietMs, level] of cases) {
      expect(await inReadTx((tx) => alertService().silence(tx, new Date(iso)))).toEqual({
        last_mail_at: '2026-12-21T20:00:00+07:00',
        quiet_ms: quietMs,
        level,
      });
    }
  });

  it('T03-09a: silence ignores a newer BO_QUA mail and keeps the earlier qualifying mail', async () => {
    await sourceStateService().markStarted('imap-main', new Date('2026-12-21T08:00:00+07:00'));
    await addMail({
      receivedAt: new Date('2026-12-21T08:30:00+07:00'),
      state: 'DA_PHAN_TICH',
      templateId,
    });
    await addMail({
      receivedAt: new Date('2026-12-21T09:50:00+07:00'),
      state: 'BO_QUA',
      reason: 'RE_FW',
      templateId,
    });

    expect(
      await inReadTx((tx) => alertService().silence(tx, new Date('2026-12-21T10:30:01+07:00'))),
    ).toEqual({
      last_mail_at: '2026-12-21T08:30:00+07:00',
      quiet_ms: 120 * MINUTE + 1000,
      level: 'WARNING',
    });
  });

  it('T03-09b: silence ignores a newer template-less mail and keeps the earlier qualifying mail', async () => {
    await sourceStateService().markStarted('imap-main', new Date('2026-12-21T08:00:00+07:00'));
    await addMail({
      receivedAt: new Date('2026-12-21T08:30:00+07:00'),
      state: 'DA_PHAN_TICH',
      templateId,
    });
    await addMail({
      receivedAt: new Date('2026-12-21T09:55:00+07:00'),
      state: 'MOI',
      templateId: null,
    });

    expect(
      await inReadTx((tx) => alertService().silence(tx, new Date('2026-12-21T10:30:01+07:00'))),
    ).toEqual({
      last_mail_at: '2026-12-21T08:30:00+07:00',
      quiet_ms: 120 * MINUTE + 1000,
      level: 'WARNING',
    });
  });

  it('T03-09c: silence with empty email_message counts from first_started_at; NOT_CONFIGURED stays NONE', async () => {
    // When NOT_CONFIGURED, even with an old qualifying mail -> quiet_ms null, level NONE.
    await addMail({
      receivedAt: new Date('2026-12-21T08:00:00+07:00'),
      state: 'DA_PHAN_TICH',
    });
    expect(
      await inReadTx((tx) => alertService().silence(tx, new Date('2026-12-21T15:00:00+07:00'))),
    ).toEqual({
      last_mail_at: '2026-12-21T08:00:00+07:00',
      quiet_ms: null,
      level: 'NONE',
    });

    // Completely empty email_message table, source started at 08:00 -> WARNING at 10:00:01.
    await db.delete(emailMessages);
    await sourceStateService().markStarted('imap-main', new Date('2026-12-21T08:00:00+07:00'));
    expect(
      await inReadTx((tx) => alertService().silence(tx, new Date('2026-12-21T10:00:01+07:00'))),
    ).toEqual({
      last_mail_at: null,
      quiet_ms: 120 * MINUTE + 1000,
      level: 'WARNING',
    });
  });

  it('T03-14: silence starts from first_started_at when the last mail is older than first_started_at', async () => {
    await addMail({
      receivedAt: new Date('2026-12-18T10:00:00+07:00'),
      state: 'DA_PHAN_TICH',
    });
    await sourceStateService().markStarted('imap-main', new Date('2026-12-21T08:00:00+07:00'));

    expect(
      await inReadTx((tx) => alertService().silence(tx, new Date('2026-12-21T09:00:00+07:00'))),
    ).toEqual({
      last_mail_at: '2026-12-18T10:00:00+07:00',
      quiet_ms: 60 * MINUTE,
      level: 'NONE',
    });
  });

  it('T03-10: GET /emails/queue/alert rejects ENG with 403, allows COORD with 200, does not hit :id', async () => {
    expectForbidden(await sendJson(testApp.app.getHttpServer(), eng, 'get', '/emails/queue/alert'));

    const res = await sendJson(testApp.app.getHttpServer(), coordA, 'get', '/emails/queue/alert');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      waiting: 0,
      over_count: false,
      longest_wait_ms: null,
      over_wait: false,
      max_waiting: 10,
      wait_minutes: 15,
    });
  });

  it('T03-16: scoped COORD waiting equals GET /emails/queue?handled=false total and HTTP response matches all 6 fields', async () => {
    const fixedNow = new Date('2026-12-21T10:00:00+07:00');
    // Visible: station A mail (10m waiting)
    await addMail({ receivedAt: new Date('2026-12-21T09:50:00+07:00'), equipmentId: eqA1 });
    // Hidden: station B mail (90m waiting — must not leak into count or longest_wait_ms)
    await addMail({ receivedAt: new Date('2026-12-21T08:30:00+07:00'), equipmentId: eqB1 });
    // Hidden: mail without device whose head assignment is at station B (90m waiting)
    const headB = await addMail({
      receivedAt: new Date('2026-12-21T08:30:00+07:00'),
      state: 'DA_PHAN_TICH',
      equipmentId: eqB1,
    });
    await addMail({
      receivedAt: new Date('2026-12-21T08:30:00+07:00'),
      equipmentId: null,
      headEmailId: headB,
    });
    // Visible: mail without any device (5m waiting)
    await addMail({ receivedAt: new Date('2026-12-21T09:55:00+07:00'), equipmentId: null });
    // Excluded from waiting: station A mail already edited (90m ago)
    await addMail({
      receivedAt: new Date('2026-12-21T08:30:00+07:00'),
      equipmentId: eqA1,
      edited: true,
    });

    vi.useFakeTimers({ toFake: ['Date'], now: fixedNow });
    try {
      const queueRes = await sendJson(
        testApp.app.getHttpServer(),
        coordA,
        'get',
        '/emails/queue?handled=false',
      );
      expect(queueRes.status).toBe(200);
      const queuePage = queueRes.body as Page<EmailListItemDto>;
      expect(queuePage.total).toBe(2);

      const alertRes = await sendJson(
        testApp.app.getHttpServer(),
        coordA,
        'get',
        '/emails/queue/alert',
      );
      expect(alertRes.status).toBe(200);
      const alert = alertRes.body as EmailQueueAlertDto;
      expect(alert.waiting).toBe(queuePage.total);
      expect(alert).toEqual({
        waiting: 2,
        over_count: false,
        longest_wait_ms: 10 * MINUTE,
        over_wait: false,
        max_waiting: 10,
        wait_minutes: 15,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('T03-17: revoking email.handle after guard passes returns 403 with no alert data', async () => {
    await addMail({ receivedAt: new Date('2026-12-21T09:00:00+07:00'), equipmentId: eqA1 });
    const role = await createCustomRole(db, {
      code: 'ALERT_REVOKED',
      permissions: ['email.handle'],
    });
    const reader = await createAndLoginUser(db, testApp.app.getHttpServer(), {
      username: 'alert.revoked',
      roleCodes: [role.code],
      all_stations: true,
    });
    expect(
      (await sendJson(testApp.app.getHttpServer(), reader, 'get', '/emails/queue/alert')).status,
    ).toBe(200);

    const queryService = testApp.app.get(EmailQueryService, { strict: false });
    const origInReadTx = queryService.inReadTx.bind(queryService);
    const spy = vi.spyOn(queryService, 'inReadTx').mockImplementationOnce(async (caller, run) => {
      await db.delete(rolePermissions).where(eq(rolePermissions.role_id, role.id));
      return origInReadTx(caller, run);
    });

    expectForbidden(
      await sendJson(testApp.app.getHttpServer(), reader, 'get', '/emails/queue/alert'),
    );
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
