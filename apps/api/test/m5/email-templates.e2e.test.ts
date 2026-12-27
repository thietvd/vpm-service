import { isDeepStrictEqual } from 'node:util';
import {
  API_ERROR_CODES,
  EMAIL_TEMPLATE_COLUMN_KEYS,
  M5_EMAIL_ERROR_CODES,
  toVnIso,
  type EmailMode,
  type EmailTemplateColumnKey,
  type EmailTemplateDefinition,
  type EmailTemplateDto,
} from '@vpm/shared';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  testSender,
  tmsTemplateDefinition,
} from '../../../../packages/shared/test/fixtures/email-template.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { createDeferred } from '../../../web/test/helpers/deferred.js';
import type { AuditActor } from '../../src/common/request-context.js';
import type { Db } from '../../src/db/client.js';
import { acquireAdvisoryXactLock, ADVISORY_LOCKS, extractRows } from '../../src/db/pg-utils.js';
import { BossService } from '../../src/jobs/boss.service.js';
import { QUEUES } from '../../src/jobs/job-queue.js';
import { JobSenderService } from '../../src/jobs/job-sender.service.js';
import { EmailTemplateService } from '../../src/modules/m5-tickets/email/email-template.service.js';
import { emailMessages, emailTemplates } from '../../src/modules/m5-tickets/email/schema.js';
import {
  captureAdvisoryLocks,
  raceBlockerThenWaiterOnAdvisoryLock,
} from '../helpers/advisory-race.js';
import { captureOutput } from '../helpers/email-log.js';
import { createAndLoginUser, insertTestCustomer, type LoggedInTestUser } from '../helpers/rbac.js';
import { sendJson, type ApiResult, type ApiSession } from '../helpers/record-version.js';
import { awaitSensitiveDb } from '../helpers/sensitive-db.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { createTestDb, type TestDb } from '../helpers/test-db.js';
import {
  captureTxSql,
  createCustomRole,
  expectWriterVerificationSql,
  getAuditRowsAfter,
  getMaxAuditId,
  HAS_POSTGRES,
} from '../helpers/writer-verification.js';

const SYSTEM: AuditActor = { userId: null, source: 'SYSTEM' };
const DAY_WITHOUT_MAILS = { from: '2020-01-01', to: '2020-01-01' };
const KNOWN_CODES: readonly string[] = [...API_ERROR_CODES, ...M5_EMAIL_ERROR_CODES];

/** Status, code and the known details only: a failing test must not print a sender. */
function answerOf({ status, body }: ApiResult): string {
  if (status < 400) {
    return String(status);
  }
  const { code, details } = (body ?? {}) as {
    code?: string;
    details?: { field?: unknown; current_version?: unknown };
  };
  return [
    status,
    KNOWN_CODES.find((known) => known === code) ?? '(unknown code)',
    ...(details?.field === 'senders' ? ['senders'] : []),
    ...(Number.isInteger(details?.current_version)
      ? [`current=${Number(details!.current_version)}`]
      : []),
  ].join(' ');
}

const definitionOf = (row: EmailTemplateDefinition): EmailTemplateDefinition => ({
  condition: row.condition,
  fields: row.fields,
  options: row.options,
  defaults: row.defaults,
});

/** A complete `PUT` body that changes nothing. */
function bodyOf({ version, name, definition }: EmailTemplateDto) {
  return {
    base_version: version,
    name,
    senders: definition.condition.sender,
    columns: Object.fromEntries(
      EMAIL_TEMPLATE_COLUMN_KEYS.map((key) => [key, definition.fields[key].column]),
    ) as Record<EmailTemplateColumnKey, string>,
    require_dmarc_pass: definition.options.require_dmarc_pass,
    repeat_window_hours: definition.options.repeat_window_hours,
  };
}

describe('Email templates API (#235)', { timeout: 30_000 }, () => {
  let testDb: TestDb;
  let testApp: TestApp;
  let db: Db;
  let admin: LoggedInTestUser;
  let secondAdmin: LoggedInTestUser;
  let coord: LoggedInTestUser;
  let templateOnly: LoggedInTestUser;
  let customerId: number;
  let otherCustomerId: number;

  beforeAll(async () => {
    testDb = await createTestDb();
    testApp = await createTestApp({ testDb, useRealHandle: true });
    db = testApp.db;
    const server = testApp.app.getHttpServer();
    await createCustomRole(db, {
      code: 'TEMPLATE_ONLY',
      permissions: ['email_template.manage'],
    });
    const login = (username: string, role: string) =>
      createAndLoginUser(db, server, { username, roleCodes: [role], all_stations: true });
    admin = await login('template.admin', 'ADMIN');
    secondAdmin = await login('template.admin2', 'ADMIN');
    coord = await login('template.coord', 'COORD');
    templateOnly = await login('template.only', 'TEMPLATE_ONLY');
    customerId = (await insertTestCustomer(db, { name: 'Template Bank' })).id;
    otherCustomerId = (await insertTestCustomer(db, { name: 'Other Bank' })).id;
  });

  afterAll(async () => {
    await testApp.close();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const call = (
    session: ApiSession,
    method: 'get' | 'post' | 'put',
    path: string,
    body?: Record<string, unknown>,
  ) => sendJson(testApp.app.getHttpServer(), session, method, `/emails${path}`, body);

  const service = () => testApp.app.get(EmailTemplateService, { strict: false });

  const rowOf = async (id: number) => {
    const [row] = await awaitSensitiveDb(
      'read a template',
      db.select().from(emailTemplates).where(eq(emailTemplates.id, id)),
    );
    return row!;
  };

  /** Read through the API, so with the key order that `jsonb` gave it. */
  const dtoOf = async (id: number) => {
    const res = await call(admin, 'get', `/templates/${id}`);
    expect(answerOf(res)).toBe('200');
    return res.body as EmailTemplateDto;
  };

  const addTemplate = async (
    code: string,
    {
      sender = [testSender(code)],
      customer = customerId,
      mode = 'OFF',
    }: { sender?: string[]; customer?: number; mode?: EmailMode } = {},
  ) => {
    const { id } = await awaitSensitiveDb(
      'create a template',
      service().create(SYSTEM, {
        customerId: customer,
        code,
        name: 'Template',
        definition: tmsTemplateDefinition(sender),
      }),
    );
    await service().setMode(SYSTEM, id, mode);
    return dtoOf(id);
  };

  /** Everything the API may change. Two equal results mean that nothing was written. */
  const snapshot = async (id: number) => ({ row: await rowOf(id), audit: await getMaxAuditId(db) });
  const expectNothingWritten = async (before: Awaited<ReturnType<typeof snapshot>>) => {
    expectSafe(
      isDeepStrictEqual(await snapshot(before.row.id), before),
      'the template or the audit log has changed',
    );
  };

  const auditsAfter = async (afterId: number, id: number) =>
    (await getAuditRowsAfter(db, afterId, { entity: 'email_template', entityId: String(id) })).map(
      ({ field, old_value, new_value, user_id, source }) => ({
        field,
        old_value,
        new_value,
        user_id,
        source,
      }),
    );

  /** Fails every write to `table` with this SQLSTATE while `run` runs. */
  const withFailingWrites = async <T>(
    table: 'email_template' | 'audit_log',
    state: string,
    run: () => Promise<T>,
  ): Promise<T> => {
    await db.execute(
      sql.raw(`CREATE OR REPLACE FUNCTION force_failure() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'forced failure' USING ERRCODE = '${state}'; END $$`),
    );
    await db.execute(
      sql.raw(`CREATE TRIGGER force_failure BEFORE INSERT OR UPDATE ON "${table}"
        FOR EACH ROW EXECUTE FUNCTION force_failure()`),
    );
    try {
      return await run();
    } finally {
      await db.execute(sql.raw(`DROP TRIGGER force_failure ON "${table}"`));
    }
  };

  it('T04-02: the API runs while pg-boss has no schema, and only the reprocess route needs it', async () => {
    const [found] = extractRows<{ schema: string | null }>(
      await db.execute(sql`SELECT to_regnamespace('pgboss')::text AS schema`),
    );
    expect(found?.schema).toBeNull();
    const health = await sendJson(testApp.app.getHttpServer(), admin, 'get', '/health');
    expect(health.status).toBe(200);
    expect(answerOf(await call(admin, 'get', ''))).toBe('200');
    expect(answerOf(await call(admin, 'get', '/queue'))).toBe('200');

    const { id } = await addTemplate('t02', { mode: 'CHAY_THU' });
    const before = await snapshot(id);
    const days = { from: '2026-12-21', to: '2026-12-21' };
    expect(answerOf(await call(admin, 'post', `/templates/${id}/reprocess`, days))).toBe(
      '503 JOB_QUEUE_UNAVAILABLE',
    );
    await expectNothingWritten(before);
  });

  it('lists the templates by id and shows one with exactly the agreed fields', async () => {
    const first = await addTemplate('list-a');
    const second = await addTemplate('list-b', { customer: otherCustomerId });
    // Moves the lower id to the end of the table, so that only the order of the query puts it first.
    await db.update(emailTemplates).set({ name: 'Moved' }).where(eq(emailTemplates.id, first.id));

    const res = await call(admin, 'get', '/templates');
    expect(answerOf(res)).toBe('200');
    const listed = res.body as EmailTemplateDto[];
    const ids = listed.map(({ id }) => id);
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
    expect(ids.slice(-2)).toEqual([first.id, second.id]);

    const row = await rowOf(second.id);
    const expected: EmailTemplateDto = {
      id: second.id,
      customer: { id: otherCustomerId, name: 'Other Bank' },
      code: 'list-b',
      name: 'Template',
      mode: 'OFF',
      version: 1,
      definition: definitionOf(row),
      updated_at: toVnIso(row.updated_at),
    };
    expectSafe(isDeepStrictEqual(second, expected), 'the detail is different');
    expectSafe(isDeepStrictEqual(listed.at(-1), expected), 'the item of the list is different');
    expect(answerOf(await call(admin, 'get', '/templates/999999'))).toBe('404 NOT_FOUND');
  });

  describe('PUT /emails/templates/{id}', () => {
    it('T04-15: the stored content writes nothing; a new name writes the name and the version', async () => {
      const dto = await addTemplate('t15');
      const before = await snapshot(dto.id);
      const same = await call(admin, 'put', `/templates/${dto.id}`, bodyOf(dto));
      expect(answerOf(same)).toBe('200');
      expectSafe(isDeepStrictEqual(same.body, dto), 'the answer must be the current template');
      await expectNothingWritten(before);

      const renamed = await call(admin, 'put', `/templates/${dto.id}`, {
        ...bodyOf(dto),
        name: 'Renamed',
      });
      expect(answerOf(renamed)).toBe('200');
      const by = { user_id: admin.id, source: 'WEB' };
      const audits = await auditsAfter(before.audit, dto.id);
      expect(audits.map(({ field }) => field)).toEqual(['name', 'version']);
      expectSafe(
        isDeepStrictEqual(audits, [
          { field: 'name', old_value: 'Template', new_value: 'Renamed', ...by },
          { field: 'version', old_value: '1', new_value: '2', ...by },
        ]),
        'the audit rows are different',
      );
    });

    it('T04-04: a column and the senders change, and nothing else', async () => {
      const dto = await addTemplate('t04');
      const before = await snapshot(dto.id);
      const body = bodyOf(dto);
      const res = await call(admin, 'put', `/templates/${dto.id}`, {
        ...body,
        senders: [testSender('t04-new').toUpperCase(), testSender('t04')],
        columns: { ...body.columns, terminal_no: 'Terminal' },
      });
      expect(answerOf(res)).toBe('200');

      const old = definitionOf(before.row);
      const wanted: EmailTemplateDefinition = {
        ...old,
        condition: { ...old.condition, sender: [testSender('t04-new'), testSender('t04')] },
        fields: { ...old.fields, terminal_no: { ...old.fields.terminal_no, column: 'Terminal' } },
      };
      const row = await rowOf(dto.id);
      expectSafe(isDeepStrictEqual(definitionOf(row), wanted), 'another part has changed');
      expect([row.version, row.name, row.mode, row.updated_by]).toEqual([
        2,
        'Template',
        'OFF',
        admin.id,
      ]);
      expect(row.updated_at.getTime()).toBeGreaterThan(before.row.updated_at.getTime());
      expectSafe(isDeepStrictEqual(res.body, await dtoOf(dto.id)), 'the answer is not up to date');

      const audits = await auditsAfter(before.audit, dto.id);
      expect(audits.map(({ field }) => field)).toEqual(['version', 'condition', 'fields']);
      const valuesOf = (index: number) =>
        [audits[index]!.old_value, audits[index]!.new_value].map(
          (value) => JSON.parse(value!) as unknown,
        );
      expectSafe(
        isDeepStrictEqual(
          [valuesOf(0), valuesOf(1), valuesOf(2)],
          [
            [1, 2],
            [old.condition, wanted.condition],
            [old.fields, wanted.fields],
          ],
        ),
        'the audited values are different',
      );
    });

    it('changes every other column and both options', async () => {
      const dto = await addTemplate('all-parts');
      const columns = Object.fromEntries(
        EMAIL_TEMPLATE_COLUMN_KEYS.map((key, i) => [key, `Column ${i}`]),
      ) as Record<EmailTemplateColumnKey, string>;
      const res = await call(admin, 'put', `/templates/${dto.id}`, {
        ...bodyOf(dto),
        columns,
        require_dmarc_pass: false,
        repeat_window_hours: 48,
      });
      expect(answerOf(res)).toBe('200');
      const { fields, options } = await rowOf(dto.id);
      expect(options).toEqual({ require_dmarc_pass: false, repeat_window_hours: 48 });
      const wanted = structuredClone(dto.definition.fields);
      for (const key of EMAIL_TEMPLATE_COLUMN_KEYS) {
        wanted[key].column = columns[key];
      }
      expectSafe(isDeepStrictEqual(fields, wanted), 'only the names of the columns may change');
    });

    it.each<[string, (dto: EmailTemplateDto) => Record<string, unknown>]>([
      ['regex', () => ({ regex: '.*' })],
      ['customer_id', () => ({ customer_id: otherCustomerId })],
      ['mode', () => ({ mode: 'CHAY_THU' })],
      ['a regex in a column', (dto) => ({ columns: { ...bodyOf(dto).columns, regex: '.*' } })],
      [
        'two columns that differ only by spaces and case',
        (dto) => ({ columns: { ...bodyOf(dto).columns, address: ' atm   name' } }),
      ],
    ])('T04-05: refuses %s', async (name, extraOf) => {
      const dto = await addTemplate(`t05-${name.replaceAll(/[^a-z]/g, '')}`.slice(0, 40));
      const before = await snapshot(dto.id);
      const body = { ...bodyOf(dto), name: 'Changed', ...extraOf(dto) };
      expect(answerOf(await call(admin, 'put', `/templates/${dto.id}`, body))).toBe(
        '400 VALIDATION_FAILED',
      );
      await expectNothingWritten(before);
    });

    it('T04-06: a sender of another template is refused in any case; an own one is not', async () => {
      // Stored in upper case directly: the check must not rely on the stored case.
      await awaitSensitiveDb(
        'insert the other template',
        db.insert(emailTemplates).values({
          customer_id: otherCustomerId,
          code: 't06-other',
          name: 'Template',
          ...tmsTemplateDefinition([testSender('t06-other').toUpperCase()]),
        }),
      );
      const dto = await addTemplate('t06');
      const before = await snapshot(dto.id);
      const put = (senders: string[]) =>
        call(admin, 'put', `/templates/${dto.id}`, { ...bodyOf(dto), senders });

      expect(answerOf(await put([testSender('t06'), testSender('T06-Other')]))).toBe(
        '422 EMAIL_SENDER_TAKEN senders',
      );
      expect(answerOf(await put([testSender('t06').toUpperCase()]))).toBe('200');
      await expectNothingWritten(before);
      expect(answerOf(await put([testSender('t06'), testSender('t06-more')]))).toBe('200');
    });

    // On PGlite the two requests run in turn. Only the api-postgres job proves that one waits.
    it('T04-07: two customers cannot take the same sender at the same time', async () => {
      const mine = await addTemplate('t07-a');
      const theirs = await addTemplate('t07-b', { customer: otherCustomerId });
      const put = (session: ApiSession, dto: EmailTemplateDto) =>
        call(session, 'put', `/templates/${dto.id}`, {
          ...bodyOf(dto),
          senders: [testSender('t07-shared')],
        });
      const { blockerResult, waiterResult } = await raceBlockerThenWaiterOnAdvisoryLock(
        { db, lockKey: ADVISORY_LOCKS.M5_EMAIL_TEMPLATE_SENDERS },
        () => put(admin, mine),
        () => put(secondAdmin, theirs),
      );
      expect([answerOf(blockerResult), answerOf(waiterResult)]).toEqual([
        '200',
        '422 EMAIL_SENDER_TAKEN senders',
      ]);
    });

    it.each(['the columns', 'the name only'])(
      'T04-17: a stored template with two equal column names can be repaired, sent with %s',
      async (change) => {
        const code = change === 'the columns' ? 't17-a' : 't17-b';
        const { fields, ...rest } = tmsTemplateDefinition([testSender(code)]);
        const broken = { ...fields, address: { ...fields.address, column: 'ATM  Name' } };
        const [inserted] = await awaitSensitiveDb(
          'insert the broken template',
          db
            .insert(emailTemplates)
            .values({ customer_id: customerId, code, name: 'Template', ...rest, fields: broken })
            .returning({ id: emailTemplates.id }),
        );
        const dto = await dtoOf(inserted!.id);
        const before = await snapshot(dto.id);
        const body = bodyOf(dto);
        const put = (columns: Record<string, string>) =>
          call(admin, 'put', `/templates/${dto.id}`, { ...body, name: 'Repaired', columns });

        if (change === 'the name only') {
          expect(answerOf(await put(body.columns))).toBe('400 VALIDATION_FAILED');
          await expectNothingWritten(before);
        }
        expect(answerOf(await put({ ...body.columns, address: fields.address.column }))).toBe(
          '200',
        );
        const row = await rowOf(dto.id);
        expect([row.version, row.name]).toEqual([2, 'Repaired']);
        expectSafe(isDeepStrictEqual(row.fields, fields), 'the columns must be repaired');

        const audits = await auditsAfter(before.audit, dto.id);
        expect(audits.map(({ field }) => field)).toEqual(['name', 'version', 'fields']);
        expectSafe(
          isDeepStrictEqual(JSON.parse(audits[2]!.old_value!), broken),
          'the old value must be the stored one',
        );
      },
    );
  });

  describe('PUT /emails/templates/{id}/mode', () => {
    it('T04-09: OFF to CHAY_THU counts once, the same mode writes nothing, later modes are refused', async () => {
      const dto = await addTemplate('t09');
      const before = await snapshot(dto.id);
      const put = (version: number, mode: string) =>
        call(admin, 'put', `/templates/${dto.id}/mode`, { base_version: version, mode });

      const on = await put(1, 'CHAY_THU');
      expect(answerOf(on)).toBe('200');
      const by = { user_id: admin.id, source: 'WEB' };
      const audits = await auditsAfter(before.audit, dto.id);
      expectSafe(
        isDeepStrictEqual(audits, [
          { field: 'version', old_value: '1', new_value: '2', ...by },
          { field: 'mode', old_value: 'OFF', new_value: 'CHAY_THU', ...by },
        ]),
        'the audit rows must be the version and the mode',
      );
      const now = await dtoOf(dto.id);
      expect([now.mode, now.version]).toEqual(['CHAY_THU', 2]);
      expectSafe(isDeepStrictEqual(on.body, now), 'the answer is not up to date');
      expectSafe(isDeepStrictEqual(now.definition, dto.definition), 'the definition has changed');

      const after = await snapshot(dto.id);
      const same = await put(2, 'CHAY_THU');
      expect(answerOf(same)).toBe('200');
      expectSafe(isDeepStrictEqual(same.body, now), 'the answer must be the current template');
      for (const mode of ['HO_TRO', 'TU_DONG']) {
        expect(answerOf(await put(2, mode))).toBe('422 EMAIL_MODE_NOT_AVAILABLE');
      }
      expect(answerOf(await put(2, 'UNKNOWN'))).toBe('400 VALIDATION_FAILED');
      await expectNothingWritten(after);
    });
  });

  describe('both ways to change a template', () => {
    it('T04-08: 404, then an old version, then the rules', async () => {
      await addTemplate('t08-taken');
      const dto = await addTemplate('t08');
      await call(admin, 'put', `/templates/${dto.id}`, { ...bodyOf(dto), name: 'Newer' });
      const before = await snapshot(dto.id);

      const old = { ...bodyOf(dto), name: 'Older', senders: [testSender('t08-taken')] };
      expect(answerOf(await call(admin, 'put', `/templates/${dto.id}`, old))).toBe(
        '409 STALE_VERSION current=2',
      );
      for (const mode of ['CHAY_THU', 'OFF', 'HO_TRO']) {
        expect(
          answerOf(
            await call(admin, 'put', `/templates/${dto.id}/mode`, { base_version: 1, mode }),
          ),
        ).toBe('409 STALE_VERSION current=2');
      }
      await expectNothingWritten(before);

      expect(answerOf(await call(admin, 'put', '/templates/999999', old))).toBe('404 NOT_FOUND');
      const mode = { base_version: 1, mode: 'HO_TRO' };
      expect(answerOf(await call(admin, 'put', '/templates/999999/mode', mode))).toBe(
        '404 NOT_FOUND',
      );
    });

    it('checks the rights in the transaction, then takes the locks in the agreed order', async () => {
      const dto = await addTemplate('locks');
      let locks: number[][] = [];
      const update = await captureTxSql(db, async () => {
        locks = await captureAdvisoryLocks(() =>
          call(admin, 'put', `/templates/${dto.id}`, { ...bodyOf(dto), name: 'Locked' }),
        );
      });
      expect(locks).toEqual([
        [5002, 0],
        [5001, customerId],
      ]);
      expectWriterVerificationSql(update, { beforeSql: /pg_advisory_xact_lock/i });

      const mode = await captureTxSql(db, async () => {
        locks = await captureAdvisoryLocks(() =>
          call(admin, 'put', `/templates/${dto.id}/mode`, { base_version: 2, mode: 'CHAY_THU' }),
        );
      });
      expect(locks).toEqual([[5001, customerId]]);
      expectWriterVerificationSql(mode, { beforeSql: /pg_advisory_xact_lock/i });
      expect((await rowOf(dto.id)).version).toBe(3);
    });

    it.each(['email_template', 'audit_log'] as const)(
      'a failed write to %s: 429 for a lock timeout, 500 for the rest, nothing kept or shown',
      async (table) => {
        const dto = await addTemplate(`fails-${table.replace('_', '-')}`);
        const before = await snapshot(dto.id);
        const answers: string[] = [];
        const output = await captureOutput(async () => {
          for (const state of ['55P03', '22000']) {
            await withFailingWrites(table, state, async () => {
              const put = await call(admin, 'put', `/templates/${dto.id}`, {
                ...bodyOf(dto),
                name: 'Failed',
              });
              const mode = await call(admin, 'put', `/templates/${dto.id}/mode`, {
                base_version: 1,
                mode: 'CHAY_THU',
              });
              answers.push(answerOf(put), answerOf(mode));
            });
          }
        });
        expect(answers).toEqual([
          '429 RATE_LIMITED',
          '429 RATE_LIMITED',
          '500 INTERNAL_ERROR',
          '500 INTERNAL_ERROR',
        ]);
        expectSafe(
          !/@example\.com|html_table|forced failure|update "|insert into/i.test(output),
          'the log holds the query or the template',
        );
        await expectNothingWritten(before);
      },
    );
  });

  describe('with the schema of pg-boss', () => {
    let boss: BossService;
    let serial = 0;

    beforeAll(async () => {
      boss = new BossService(testDb.handle!);
      await boss.start();
    });

    afterAll(async () => {
      await boss.stop();
    });

    beforeEach(async () => {
      await db.execute(sql`DELETE FROM pgboss.job WHERE name = ${QUEUES.EMAIL_PROCESS}`);
    });

    const queuedIds = async () =>
      extractRows<{ id: number }>(
        await db.execute(sql`
          SELECT (data ->> 'email_id')::int AS id FROM pgboss.job
          WHERE name = ${QUEUES.EMAIL_PROCESS} ORDER BY 1
        `),
      ).map(({ id }) => id);

    const addMails = async (dto: EmailTemplateDto, receivedAt: string[]) => {
      const rows = await awaitSensitiveDb(
        'insert mails',
        db
          .insert(emailMessages)
          .values(
            receivedAt.map((at) => {
              serial += 1;
              return {
                gmail_message_id: `file:template-${serial}.eml`,
                sender: '',
                subject: 'Template test',
                received_at: new Date(at),
                eml_path: `eml/template-${serial}`,
                state: 'DA_PHAN_TICH' as const,
                customer_id: dto.customer.id,
                template_id: dto.id,
              };
            }),
          )
          .returning({ id: emailMessages.id }),
      );
      return rows.map(({ id }) => id).sort((a, b) => a - b);
    };

    const DAY = { from: '2026-12-21', to: '2026-12-21' };
    const NOON = '2026-12-21T12:00:00+07:00';
    const reprocess = (dto: EmailTemplateDto, days: Record<string, unknown> = DAY) =>
      call(admin, 'post', `/templates/${dto.id}/reprocess`, days);
    const reprocessAudit = (days: { from: string; to: string }, queued: number | null) => ({
      field: 'reprocess',
      old_value: null,
      new_value: JSON.stringify({ ...days, queued }),
      user_id: admin.id,
      source: 'WEB',
    });

    it('T04-10: turning a template on queues nothing', async () => {
      const dto = await addTemplate('t10');
      await addMails(dto, [NOON]);
      const res = await call(admin, 'put', `/templates/${dto.id}/mode`, {
        base_version: 1,
        mode: 'CHAY_THU',
      });
      expect(answerOf(res)).toBe('200');
      expect(await queuedIds()).toEqual([]);
      // The same mail is queued when a person asks for it.
      expect((await reprocess(dto)).body).toEqual({ queued: 1 });
    });

    it('T04-11: a day is a whole +07:00 day, and a range ends after its last day', async () => {
      const dto = await addTemplate('t11', { mode: 'CHAY_THU' });
      const ids = await addMails(dto, [
        '2026-12-20T23:59:59+07:00',
        '2026-12-21T00:00:00+07:00',
        '2026-12-21T23:59:59+07:00',
        '2026-12-22T00:00:00+07:00',
      ]);
      const { audit } = await snapshot(dto.id);

      const res = await reprocess(dto);
      expect([res.status, res.body]).toEqual([200, { queued: 2 }]);
      expect(await queuedIds()).toEqual(ids.slice(1, 3));

      const twoDays = { from: '2026-12-21', to: '2026-12-22' };
      expect((await reprocess(dto, twoDays)).body).toEqual({ queued: 3 });
      expect(await auditsAfter(audit, dto.id)).toEqual([
        reprocessAudit(DAY, 2),
        reprocessAudit(twoDays, 3),
      ]);
    });

    it('T04-16: a second batch that cannot be sent gives 503; the first one and the audit stay', async () => {
      const dto = await addTemplate('t16', { mode: 'CHAY_THU' });
      const ids = await addMails(
        dto,
        Array.from({ length: 501 }, () => NOON),
      );
      const { audit } = await snapshot(dto.id);
      const sender = testApp.app.get(JobSenderService, { strict: false });
      const enqueue = sender.enqueueEmail.bind(sender);
      vi.spyOn(sender, 'enqueueEmail').mockImplementation((tx, id) =>
        id === ids[500] ? Promise.reject(new Error('second batch')) : enqueue(tx, id),
      );
      expect(answerOf(await reprocess(dto))).toBe('503 JOB_QUEUE_UNAVAILABLE');
      expect((await queuedIds()).length).toBe(500);
      expect(await auditsAfter(audit, dto.id)).toEqual([reprocessAudit(DAY, null)]);
    });

    it('refuses an unknown template, a template that is off and a wrong range', async () => {
      const dto = await addTemplate('reprocess-off');
      await addMails(dto, [NOON]);
      const before = await snapshot(dto.id);
      const start = vi.spyOn(testApp.app.get(JobSenderService, { strict: false }), 'ensureStarted');
      expect(answerOf(await reprocess(dto))).toBe('422 EMAIL_TEMPLATE_OFF');
      expect(answerOf(await reprocess({ ...dto, id: 999_999 }))).toBe('404 NOT_FOUND');
      for (const days of [
        { from: '2026-12-22', to: '2026-12-21' },
        { from: '2025-12-21', to: '2026-12-22' },
        { from: '2026-12-21' },
        { ...DAY, mode: 'CHAY_THU' },
      ]) {
        expect(answerOf(await reprocess(dto, days))).toBe('400 VALIDATION_FAILED');
      }
      expect(start.mock.calls.length).toBe(0);
      expect(await queuedIds()).toEqual([]);
      await expectNothingWritten(before);
    });

    it('a template turned off after the check queues nothing, and that is audited', async () => {
      const dto = await addTemplate('off-between', { mode: 'CHAY_THU' });
      await addMails(dto, [NOON]);
      const sender = testApp.app.get(JobSenderService, { strict: false });
      const ensureStarted = sender.ensureStarted.bind(sender);
      let audit = 0;
      vi.spyOn(sender, 'ensureStarted').mockImplementation(async () => {
        await ensureStarted();
        await service().setMode(SYSTEM, dto.id, 'OFF');
        audit = await getMaxAuditId(db);
      });
      const res = await reprocess(dto);
      expect([res.status, res.body]).toEqual([200, { queued: 0 }]);
      expect(await queuedIds()).toEqual([]);
      expect(await auditsAfter(audit, dto.id)).toEqual([reprocessAudit(DAY, 0)]);
    });

    it('checks the rights in the first transaction and takes only the lock of the customer', async () => {
      const dto = await addTemplate('reprocess-locks', { mode: 'CHAY_THU' });
      let locks: number[][] = [];
      const trace = await captureTxSql(db, async () => {
        locks = await captureAdvisoryLocks(() => reprocess(dto));
      });
      // The check, then one empty batch.
      expect(locks).toEqual([
        [5001, customerId],
        [5001, customerId],
      ]);
      expectWriterVerificationSql(trace, { beforeSql: /pg_advisory_xact_lock/i });
    });

    it('T04-12: only email_template.manage opens the five routes, also without email.handle', async () => {
      const dto = await addTemplate('t12', { mode: 'CHAY_THU' });
      const five = async (session: ApiSession) => {
        const path = `/templates/${dto.id}`;
        const results = [
          await call(session, 'get', '/templates'),
          await call(session, 'get', path),
          await call(session, 'put', path, bodyOf(dto)),
          await call(session, 'put', `${path}/mode`, { base_version: 2, mode: 'CHAY_THU' }),
          await call(session, 'post', `${path}/reprocess`, DAY),
        ];
        return results.map(answerOf);
      };
      const before = await snapshot(dto.id);
      expect(await five(coord)).toEqual(Array.from({ length: 5 }, () => '403 FORBIDDEN'));
      await expectNothingWritten(before);
      expect(await five(templateOnly)).toEqual(Array.from({ length: 5 }, () => '200'));
      expect(answerOf(await call(templateOnly, 'get', ''))).toBe('403 FORBIDDEN');
    });
  });

  // PGlite has one connection, so nobody can hold a lock there while a request waits for it.
  describe.skipIf(!HAS_POSTGRES)('PostgreSQL: waiting too long for a lock', () => {
    it.each([
      ['the senders', () => ADVISORY_LOCKS.M5_EMAIL_TEMPLATE_SENDERS, ['429', '200', '200']],
      [
        'the customer',
        () => [ADVISORY_LOCKS.M5_EMAIL_CUSTOMER_NS, customerId] as const,
        ['429', '429', '429'],
      ],
    ])('gives 429 while another transaction holds %s', async (name, keyOf, statuses) => {
      const dto = await addTemplate(`waits-${name.replaceAll(' ', '-')}`, { mode: 'CHAY_THU' });
      const impatient = await createTestApp({
        testDb: { db, handle: testDb.handle!, close: async () => {} },
        useRealHandle: true,
        env: { ADMIN_LOCK_TIMEOUT_MS: '200' },
      });
      const held = createDeferred<void>();
      const release = createDeferred<void>();
      const holder = db.transaction(async (tx) => {
        await acquireAdvisoryXactLock(tx, keyOf());
        held.resolve();
        await release.promise;
      });
      try {
        await held.promise;
        const path = `/emails/templates/${dto.id}`;
        const server = impatient.app.getHttpServer();
        const results = [
          await sendJson(server, admin, 'put', path, bodyOf(dto)),
          await sendJson(server, admin, 'put', `${path}/mode`, {
            base_version: 2,
            mode: 'CHAY_THU',
          }),
          await sendJson(server, admin, 'post', `${path}/reprocess`, DAY_WITHOUT_MAILS),
        ];
        expect(results.map(({ status }) => String(status))).toEqual(statuses);
      } finally {
        release.resolve();
        await holder;
        await impatient.close();
      }
    });
  });
});
