import type { EmailHealthDto, EmailMode, EmailState } from '@vpm/shared';
import { eq, gt, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  testSender,
  tmsTemplateDefinition,
} from '../../../../packages/shared/test/fixtures/email-template.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import type { WriteCaller } from '../../src/common/request-context.js';
import type { Db } from '../../src/db/client.js';
import { rolePermissions, userSessions } from '../../src/modules/m1-platform/schema.js';
import { EmailHealthService } from '../../src/modules/m5-tickets/email/email-health.service.js';
import { MailSourceStateService } from '../../src/modules/m5-tickets/email/mail-source-state.service.js';
import {
  emailMessages,
  emailTemplates,
  mailSourceStates,
} from '../../src/modules/m5-tickets/email/schema.js';
import { createAndLoginUser, insertTestCustomer, type LoggedInTestUser } from '../helpers/rbac.js';
import { sendJson, type ApiResult } from '../helpers/record-version.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { capturePerTxSql, createCustomRole } from '../helpers/writer-verification.js';

const SECOND = 1000;
const HOUR = 3600 * SECOND;
const DAY = 24 * HOUR;
/** 12:00 in `+07:00`. Every time in this file counts back from here, never from the clock. */
const NOW = new Date('2026-12-20T05:00:00.000Z');

type NewMail = typeof emailMessages.$inferInsert;

const EMPTY_EDIT: NewMail['manual_edit'] = {
  v: 1,
  reference_no: null,
  fault_start_time: null,
  fault_description: null,
  tower: null,
  contact_name: null,
  contact_phone: null,
};

interface Mail {
  state: EmailState;
  reason?: NewMail['reason'];
  template?: number;
  /** How long before `NOW` the mail came, in milliseconds. */
  ago: number;
  /** From the receipt to the first result, in milliseconds. */
  delay?: number;
  edited?: boolean;
}

/** The whole body of a refusal, on both ways to one. A failure never prints a value of the body. */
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

const NOT_CONFIGURED_CONNECTION: EmailHealthDto['connection'] = {
  status: 'NOT_CONFIGURED',
  last_success_at: null,
  last_error: null,
  last_error_at: null,
  failure_count: 0,
};

const EMPTY_QUEUE_ALERT: EmailHealthDto['queue_alert'] = {
  waiting: 0,
  over_count: false,
  longest_wait_ms: null,
  over_wait: false,
  max_waiting: 10,
  wait_minutes: 15,
};

describe('GET /emails/health (#253)', { timeout: 30_000 }, () => {
  let testApp: TestApp;
  let db: Db;
  let admin: LoggedInTestUser;
  let adminSessionId: string;
  let coord: LoggedInTestUser;
  let customerId: number;
  let lastMail = 0;

  beforeAll(async () => {
    testApp = await createTestApp();
    db = testApp.db;
    const login = (username: string, role: string) =>
      createAndLoginUser(db, testApp.app.getHttpServer(), {
        username,
        roleCodes: [role],
        all_stations: true,
      });
    admin = await login('health.admin', 'ADMIN');
    const [adminSession] = await db
      .select({ id: userSessions.id })
      .from(userSessions)
      .where(eq(userSessions.user_id, admin.id))
      .limit(1);
    adminSessionId = adminSession!.id;
    coord = await login('health.coord', 'COORD');
    customerId = (await insertTestCustomer(db, { name: 'Health Bank' })).id;
  });

  afterAll(async () => {
    await testApp.close();
  });

  beforeEach(async () => {
    await db.delete(emailMessages);
    await db.delete(emailTemplates);
    await db.delete(mailSourceStates);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const service = () => testApp.app.get(EmailHealthService, { strict: false });

  const read = (now = NOW): Promise<EmailHealthDto> => {
    const caller: WriteCaller = {
      userId: admin.id,
      sessionId: adminSessionId,
      actor: { userId: admin.id, source: 'WEB' },
    };
    return service().get(caller, now);
  };

  const request = (user: LoggedInTestUser) =>
    sendJson(testApp.app.getHttpServer(), user, 'get', '/emails/health');

  const addTemplate = async (code: string, mode: EmailMode = 'CHAY_THU'): Promise<number> => {
    const [row] = await db
      .insert(emailTemplates)
      .values({
        customer_id: customerId,
        code,
        name: `Template ${code}`,
        mode,
        ...tmsTemplateDefinition([testSender(code)]),
      })
      .returning({ id: emailTemplates.id });
    return row!.id;
  };

  const rowOf = ({ state, reason = null, template, ago, delay, edited }: Mail): NewMail => {
    const receivedAt = new Date(NOW.getTime() - ago);
    const isIgnored = reason === 'TU_CHOI_THU_CONG';
    lastMail += 1;
    return {
      gmail_message_id: `file:health-${lastMail}`,
      sender: 'sender@example.com',
      subject: 'Subject',
      received_at: receivedAt,
      state,
      reason,
      template_id: template ?? null,
      first_processed_at: delay === undefined ? null : new Date(receivedAt.getTime() + delay),
      manual_edit: edited ? EMPTY_EDIT : null,
      manual_edited_at: edited ? NOW : null,
      ignored_at: isIgnored ? NOW : null,
      ignored_note: isIgnored ? 'Note' : null,
    };
  };

  const addMails = async (mails: Mail[]): Promise<void> => {
    await db.insert(emailMessages).values(mails.map(rowOf));
  };

  const queued = (ago: number, extra: Partial<Mail> = {}): Mail => ({
    state: 'HANG_DOI_TAY',
    reason: 'KHONG_KHOP_MAU',
    ago,
    ...extra,
  });

  /** A template with `processed` mails, of which `inQueue` wait for a person. */
  const addRate = async (code: string, inQueue: number, processed: number): Promise<void> => {
    const template = await addTemplate(code);
    await addMails(
      Array.from({ length: processed }, (_, index) =>
        index < inQueue
          ? queued(HOUR, { template })
          : { state: 'DA_PHAN_TICH', ago: HOUR, template },
      ),
    );
  };

  it('T08-01: an empty database gives zeros and nulls', async () => {
    const template = await addTemplate('unused');
    expect(await read()).toEqual({
      generated_at: '2026-12-20T12:00:00+07:00',
      connection: NOT_CONFIGURED_CONNECTION,
      last_received_at: null,
      queue: { waiting: 0, oldest_received_at: null, edited: 0 },
      queue_alert: EMPTY_QUEUE_ALERT,
      silence: { last_mail_at: null, quiet_ms: null, level: 'NONE' },
      pending: { new_count: 0, error_count: 0, system_error_count: 0 },
      last_24h: {
        received: 0,
        skipped: 0,
        delay_ms: { sample: 0, p50: null, p99: null, max: null },
      },
      templates: [
        {
          id: template,
          name: 'Template unused',
          mode: 'CHAY_THU',
          processed_24h: 0,
          queued_24h: 0,
          queue_rate: null,
          over_rate: false,
        },
      ],
    });
    await db.delete(emailTemplates);
    expect((await read()).templates).toEqual([]);
  });

  it('T08-02: every state, and the mails on both edges of the 24 hours', async () => {
    const trial = await addTemplate('trial');
    const off = await addTemplate('off', 'OFF');
    const idle = await addTemplate('idle', 'HO_TRO');
    // Moves the lowest id to the end of the table, so that only the order of the query puts it first.
    await db.update(emailTemplates).set({ name: 'Moved' }).where(eq(emailTemplates.id, trial));

    await addMails([
      // The template on trial, inside the 24 hours.
      { state: 'DA_PHAN_TICH', template: trial, ago: DAY, delay: 1 * SECOND },
      queued(3 * HOUR, { template: trial, delay: 2 * SECOND }),
      queued(4 * HOUR, {
        reason: 'LOI_HE_THONG',
        template: trial,
        delay: 3 * SECOND,
        edited: true,
      }),
      { state: 'TRUNG', template: trial, ago: 7 * HOUR, delay: 0 },
      { state: 'DA_TAO_TICKET', template: trial, ago: 8 * HOUR, delay: 4 * SECOND },
      { state: 'TMS_KHONG_KHOP', template: trial, ago: 9 * HOUR },
      { state: 'CHO_XAC_NHAN', template: trial, ago: 10 * HOUR, delay: 6 * SECOND },
      { state: 'DA_CAP_NHAT_TICKET', template: trial, ago: 0, delay: 5 * SECOND },
      {
        state: 'BO_QUA',
        reason: 'TU_CHOI_THU_CONG',
        template: trial,
        ago: 5 * HOUR,
        delay: HOUR,
      },
      { state: 'BO_QUA', reason: 'RE_FW', template: trial, ago: 6 * HOUR, delay: 0 },
      { state: 'MOI', template: trial, ago: 1 * HOUR },
      { state: 'LOI', template: trial, ago: 2 * HOUR },
      // Outside: 1 ms too early, older ones, and two after `now`.
      { state: 'DA_PHAN_TICH', template: trial, ago: DAY + 1, delay: HOUR },
      queued(30 * HOUR, { reason: 'LOI_HE_THONG', template: trial, delay: HOUR }),
      { state: 'BO_QUA', reason: 'VONG_LAP', template: trial, ago: 50 * HOUR, delay: 0 },
      { state: 'LOI', template: trial, ago: 26 * HOUR },
      { state: 'MOI', template: trial, ago: -1 },
      { state: 'DA_PHAN_TICH', template: trial, ago: -5 * SECOND, delay: HOUR },
      // The template that is off.
      { state: 'MOI', template: off, ago: 1 * HOUR },
      { state: 'DA_PHAN_TICH', template: off, ago: 2 * HOUR, delay: 10 * SECOND },
      // No template.
      { state: 'BO_QUA', reason: 'NGUOI_GUI_LA', ago: 1 * HOUR, delay: 0 },
      { state: 'LOI', ago: 40 * HOUR },
      { state: 'MOI', ago: 2 * HOUR },
    ]);

    expect(await read()).toEqual({
      generated_at: '2026-12-20T12:00:00+07:00',
      connection: NOT_CONFIGURED_CONNECTION,
      last_received_at: '2026-12-20T12:00:05+07:00',
      queue: {
        waiting: 2,
        oldest_received_at: '2026-12-19T06:00:00+07:00',
        edited: 1,
      },
      queue_alert: {
        waiting: 2,
        over_count: false,
        // Oldest waiting is Saturday 2026-12-19 06:00 (+07:00). Default calendar: Sat 08:30-12:00, Sun off -> 3.5 hours.
        longest_wait_ms: 12_600_000,
        over_wait: true,
        max_waiting: 10,
        wait_minutes: 15,
      },
      silence: {
        last_mail_at: '2026-12-20T12:00:05+07:00',
        quiet_ms: null,
        level: 'NONE',
      },
      pending: { new_count: 2, error_count: 3, system_error_count: 2 },
      last_24h: {
        received: 16,
        skipped: 3,
        // 0, 1, 2, 3, 4, 5, 6 and 10 seconds: p99 lies 0.93 of the way from 6 to 10.
        delay_ms: { sample: 8, p50: 3500, p99: 9720, max: 10_000 },
      },
      templates: [
        {
          id: trial,
          name: 'Moved',
          mode: 'CHAY_THU',
          processed_24h: 9,
          queued_24h: 3,
          queue_rate: 1 / 3,
          over_rate: true,
        },
        {
          id: off,
          name: 'Template off',
          mode: 'OFF',
          processed_24h: 1,
          queued_24h: 0,
          queue_rate: 0,
          over_rate: false,
        },
        {
          id: idle,
          name: 'Template idle',
          mode: 'HO_TRO',
          processed_24h: 0,
          queued_24h: 0,
          queue_rate: null,
          over_rate: false,
        },
      ],
    });
  });

  it('T08-02b: a negative delay counts as 0 before the percentiles, which are rounded last', async () => {
    await addMails([
      { state: 'DA_PHAN_TICH', ago: HOUR, delay: -1000 },
      { state: 'DA_PHAN_TICH', ago: HOUR, delay: 1000 },
    ]);
    // A `Date` holds whole milliseconds only, so the half comes from the database.
    await db
      .update(emailMessages)
      .set({
        first_processed_at: sql`${emailMessages.first_processed_at} + interval '500 microseconds'`,
      })
      .where(gt(emailMessages.first_processed_at, emailMessages.received_at));
    // Halfway from 0 to 1000.5 is 500.25, and 99% of the way is 990.495. Rounding each delay first
    // would give 501 and 991.
    expect((await read()).last_24h.delay_ms).toEqual({ sample: 2, p50: 500, p99: 990, max: 1001 });
  });

  it('T08-02c: `generated_at` is the exact end of the 24 hours, also within a second', async () => {
    const template = await addTemplate('edges');
    await addMails([
      { state: 'DA_PHAN_TICH', template, ago: 0 },
      { state: 'BO_QUA', reason: 'RE_FW', template, ago: -1, delay: 0 },
      { state: 'DA_PHAN_TICH', template, ago: DAY },
      { state: 'BO_QUA', reason: 'RE_FW', template, ago: DAY + 1, delay: 0 },
    ]);
    const { generated_at, last_24h, templates } = await read(new Date(NOW.getTime() + 900));
    expect(generated_at).toBe('2026-12-20T12:00:00+07:00');
    expect([last_24h.received, last_24h.skipped]).toEqual([2, 0]);
    expect(templates.map(({ processed_24h }) => processed_24h)).toEqual([2]);
  });

  it('T08-03: processing a mail again does not change its delay', async () => {
    await addMails([{ state: 'DA_PHAN_TICH', ago: 3 * HOUR, delay: 2 * SECOND }]);
    const receivedAt = NOW.getTime() - 3 * HOUR;
    const wanted = { sample: 1, p50: 2000, p99: 2000, max: 2000 };
    for (const processedAfter of [2 * SECOND, HOUR]) {
      await db.update(emailMessages).set({ processed_at: new Date(receivedAt + processedAfter) });
      expect((await read()).last_24h.delay_ms).toEqual(wanted);
    }
  });

  it('T08-04: 10 waiting mails and a rate of 5% are allowed, 11 and 6% are not', async () => {
    const queueOf = async () => {
      const { queue, queue_alert } = await read();
      return [queue.waiting, queue_alert.over_count];
    };
    await addMails(Array.from({ length: 10 }, () => queued(2 * DAY)));
    expect(await queueOf()).toEqual([10, false]);
    await addMails([queued(2 * DAY)]);
    expect(await queueOf()).toEqual([11, true]);

    await addRate('five', 5, 100);
    await addRate('six', 6, 100);
    const { templates } = await read();
    expect(templates.map(({ queue_rate, over_rate }) => [queue_rate, over_rate])).toEqual([
      [0.05, false],
      [0.06, true],
    ]);
  });

  it('T08-05: COORD gets 403; the right to manage templates is enough on its own', async () => {
    expectForbidden(await request(coord));

    const { code } = await createCustomRole(db, {
      code: 'HEALTH_ONLY',
      permissions: ['email_template.manage'],
    });
    const viewer = await createAndLoginUser(db, testApp.app.getHttpServer(), {
      username: 'health.only',
      roleCodes: [code],
    });
    const { status, body } = await request(viewer);
    expect(status).toBe(200);
    expect(Object.keys(body as object).sort()).toEqual([
      'connection',
      'generated_at',
      'last_24h',
      'last_received_at',
      'pending',
      'queue',
      'queue_alert',
      'silence',
      'templates',
    ]);
  });

  it('T08-10: the oldest waiting mail leaves out edited ones, the last mail counts skipped ones', async () => {
    await addMails([5, 6, 7].map((hours) => queued(hours * HOUR, { edited: true })));
    expect((await read()).queue).toEqual({
      waiting: 0,
      oldest_received_at: null,
      edited: 3,
    });

    await addMails([
      queued(2 * HOUR),
      queued(3 * HOUR),
      { state: 'BO_QUA', reason: 'NGUOI_GUI_LA', ago: HOUR, delay: 0 },
    ]);
    const health = await read();
    expect(health.queue).toEqual({
      waiting: 2,
      oldest_received_at: '2026-12-20T09:00:00+07:00',
      edited: 3,
    });
    expect(health.last_received_at).toBe('2026-12-20T11:00:00+07:00');
  });

  it('T08-11: exactly 5% is never over the limit, whatever the number of mails', async () => {
    await addRate('of-20', 1, 20);
    await addRate('of-60', 3, 60);
    await addRate('of-140', 7, 140);
    await addRate('of-39', 2, 39);
    const { templates } = await read();
    expect(templates.map((item) => [item.queued_24h, item.processed_24h, item.over_rate])).toEqual([
      [1, 20, false],
      [3, 60, false],
      [7, 140, false],
      [2, 39, true],
    ]);
  });

  it('T08-12: a reader who loses the right after the guard gets 403 and no number', async () => {
    await addMails([queued(HOUR)]);
    const role = await createCustomRole(db, {
      code: 'HEALTH_REVOKED',
      permissions: ['email_template.manage'],
    });
    const reader = await createAndLoginUser(db, testApp.app.getHttpServer(), {
      username: 'health.revoked',
      roleCodes: [role.code],
    });
    expect((await request(reader)).status).toBe(200);

    const health = service();
    const get = health.get.bind(health);
    const reads = vi.spyOn(health, 'get').mockImplementationOnce(async (caller) => {
      await db.delete(rolePermissions).where(eq(rolePermissions.role_id, role.id));
      return get(caller);
    });
    // The first request loses the right on its way, so the transaction refuses it.
    expectForbidden(await request(reader));
    expect(reads).toHaveBeenCalledTimes(1);
    // The second one never had the right, so the guard does.
    expectForbidden(await request(reader));
    expect(reads).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a number', { generated_at: 'canary' }],
    ['details', { details: { queue: 'canary' } }],
    ['another code', { code: 'canary' }],
    ['another message', { message: 'canary' }],
  ])('T08-12: a refusal with %s fails the check, which does not print it', (_, extra) => {
    const body = { code: 'FORBIDDEN', message: 'Insufficient permissions' };
    expectForbidden({ status: 403, body });
    expect(() => expectForbidden({ status: 403, body: { ...body, ...extra } })).toThrow(
      /^A refusal must (?!.*canary)/,
    );
  });

  it('T08-15: a new mail counts only when it has a template that is not off', async () => {
    const trial = await addTemplate('trial');
    const off = await addTemplate('off', 'OFF');
    await addMails([
      { state: 'MOI', ago: HOUR },
      { state: 'MOI', ago: HOUR, template: off },
      { state: 'MOI', ago: HOUR, template: off },
      { state: 'MOI', ago: HOUR, template: trial },
      { state: 'MOI', ago: 3 * DAY, template: trial },
      { state: 'MOI', ago: 4 * DAY, template: trial },
    ]);
    expect((await read()).pending).toEqual({
      new_count: 3,
      error_count: 0,
      system_error_count: 0,
    });
  });

  it('reads in one read-only transaction, with as many queries for 6 templates as for 1', async () => {
    const countQueries = async () => {
      const traces = await capturePerTxSql(db, async () => {
        await read();
      });
      expect(traces.map(({ config }) => config)).toEqual([
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      ]);
      return traces[0]!.queries.length;
    };
    await addRate('t-0', 1, 1);
    const forOne = await countQueries();
    for (const code of ['t-1', 't-2', 't-3', 't-4', 't-5']) {
      await addRate(code, 1, 2);
    }
    expect(await countQueries()).toBe(forOne);
  });

  it('T03-20: EmailHealthService.get keeps millisecond precision for connection, queue_alert and silence, and reads mail_source_state once', async () => {
    const template = await addTemplate('ms-precision');
    const sourceState = testApp.app.get(MailSourceStateService, { strict: false });
    const getStateSpy = vi.spyOn(sourceState, 'get');

    // Monday 2026-12-21: default calendar Mon-Fri 08:30-18:00 (+07:00), silence window 08:00-21:00.
    // Source started at 08:00:00.000; last_started_at updated to 09:50:00.000; succeeded at 09:50:00.000.
    await sourceState.markStarted('imap-ms', new Date('2026-12-21T08:00:00.000+07:00'));
    await sourceState.markStarted('imap-ms', new Date('2026-12-21T09:50:00.000+07:00'));
    await sourceState.markSuccess('imap-ms', new Date('2026-12-21T09:50:00.000+07:00'));

    // One waiting mail at 09:45:00.000 (15m before 10:00:00.000).
    // One processed mail at 08:00:00.000 (120m before 10:00:00.000, 240m before 12:00:00.000).
    await db.insert(emailMessages).values([
      {
        gmail_message_id: 'file:t03-20-waiting',
        sender: 'sender@example.com',
        subject: 'Waiting',
        received_at: new Date('2026-12-21T09:45:00.000+07:00'),
        state: 'HANG_DOI_TAY',
        reason: 'KHONG_KHOP_MAU',
        template_id: null,
      },
      {
        gmail_message_id: 'file:t03-20-silence',
        sender: 'sender@example.com',
        subject: 'Processed',
        received_at: new Date('2026-12-21T08:00:00.000+07:00'),
        state: 'DA_PHAN_TICH',
        reason: null,
        template_id: template,
      },
    ]);

    // Exactly at 10:00:00.000 -> 10m (OK), 15m (over_wait false), 120m (NONE).
    const atExact = await read(new Date('2026-12-21T10:00:00.000+07:00'));
    expect(getStateSpy).toHaveBeenCalledTimes(1);
    expect(atExact.generated_at).toBe('2026-12-21T10:00:00+07:00');
    expect(atExact.connection).toEqual({
      status: 'OK',
      last_success_at: '2026-12-21T09:50:00+07:00',
      last_error: null,
      last_error_at: null,
      failure_count: 0,
    });
    expect(atExact.queue_alert).toEqual({
      waiting: 1,
      over_count: false,
      longest_wait_ms: 15 * 60_000,
      over_wait: false,
      max_waiting: 10,
      wait_minutes: 15,
    });
    expect(atExact.silence).toEqual({
      last_mail_at: '2026-12-21T08:00:00+07:00',
      quiet_ms: 120 * 60_000,
      level: 'NONE',
    });

    // +1 ms (10:00:00.001) -> STALE, over_wait true, WARNING (even though generated_at truncates to :00).
    const atPlus1ms = await read(new Date('2026-12-21T10:00:00.001+07:00'));
    expect(atPlus1ms.generated_at).toBe('2026-12-21T10:00:00+07:00');
    expect(atPlus1ms.connection).toEqual({
      status: 'STALE',
      last_success_at: '2026-12-21T09:50:00+07:00',
      last_error: null,
      last_error_at: null,
      failure_count: 0,
    });
    expect(atPlus1ms.queue_alert).toEqual({
      waiting: 1,
      over_count: false,
      longest_wait_ms: 15 * 60_000 + 1,
      over_wait: true,
      max_waiting: 10,
      wait_minutes: 15,
    });
    expect(atPlus1ms.silence).toEqual({
      last_mail_at: '2026-12-21T08:00:00+07:00',
      quiet_ms: 120 * 60_000 + 1,
      level: 'WARNING',
    });

    // Silence 240m exact (12:00:00.000) -> WARNING; +1 ms (12:00:00.001) -> CRITICAL.
    expect((await read(new Date('2026-12-21T12:00:00.000+07:00'))).silence).toEqual({
      last_mail_at: '2026-12-21T08:00:00+07:00',
      quiet_ms: 240 * 60_000,
      level: 'WARNING',
    });
    expect((await read(new Date('2026-12-21T12:00:00.001+07:00'))).silence).toEqual({
      last_mail_at: '2026-12-21T08:00:00+07:00',
      quiet_ms: 240 * 60_000 + 1,
      level: 'CRITICAL',
    });
  });

  it('reports a database failure by its code only', async () => {
    await testApp.owner!.db.execute(
      sql`ALTER TABLE "email_message" RENAME TO "email_message_away"`,
    );
    try {
      await expect(read()).rejects.toMatchObject({
        name: 'EmailTemplateStoreError',
        message: 'EMAIL_TEMPLATE_STORE_FAILED',
        code: '42P01',
      });
    } finally {
      await testApp.owner!.db.execute(
        sql`ALTER TABLE "email_message_away" RENAME TO "email_message"`,
      );
    }
  });
});
