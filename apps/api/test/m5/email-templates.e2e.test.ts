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
import pg from 'pg';
import { PgBoss } from 'pg-boss';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  testSender,
  tmsTemplateDefinition,
} from '../../../../packages/shared/test/fixtures/email-template.js';
import { expectExactIdSet, expectSafe } from '../../../web/e2e/helpers-core.js';
import { createDeferred } from '../../../web/test/helpers/deferred.js';
import type { AuditActor } from '../../src/common/request-context.js';
import type { Db } from '../../src/db/client.js';
import { acquireAdvisoryXactLock, ADVISORY_LOCKS, extractRows } from '../../src/db/pg-utils.js';
import { BossService } from '../../src/jobs/boss.service.js';
import { QUEUES } from '../../src/jobs/job-queue.js';
import { JobSenderService } from '../../src/jobs/job-sender.service.js';
import { CallerVerificationService } from '../../src/modules/m1-platform/core/caller-verification.service.js';
import { rolePermissions, userSessions } from '../../src/modules/m1-platform/schema.js';
import { EmailProcessService } from '../../src/modules/m5-tickets/email/email-process.service.js';
import { EmailTemplateService } from '../../src/modules/m5-tickets/email/email-template.service.js';
import { emailMessages, emailTemplates } from '../../src/modules/m5-tickets/email/schema.js';
import { emlKeyOf } from '../../src/storage/eml-store.js';
import {
  captureAdvisoryLocks,
  raceBlockerThenWaiterOnAdvisoryLock,
} from '../helpers/advisory-race.js';
import { parseAuditJson } from '../helpers/audit-json.js';
import { captureOutput } from '../helpers/email-log.js';
import { createAndLoginUser, insertTestCustomer, type LoggedInTestUser } from '../helpers/rbac.js';
import { sendJson, type ApiResult, type ApiSession } from '../helpers/record-version.js';
import { awaitSensitiveDb } from '../helpers/sensitive-db.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { createTestDb, type TestDb } from '../helpers/test-db.js';
import {
  capturePerTxSql,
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
      definition = tmsTemplateDefinition(sender),
    }: {
      sender?: string[];
      customer?: number;
      mode?: EmailMode;
      definition?: EmailTemplateDefinition;
    } = {},
  ) => {
    const { id } = await awaitSensitiveDb(
      'create a template',
      service().create(SYSTEM, {
        customerId: customer,
        code,
        name: 'Template',
        definition,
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
  type AuditValues = Awaited<ReturnType<typeof auditsAfter>>[number];
  /** The audit rows of one template must be exactly these, in this order. */
  const expectAudits = async (afterId: number, id: number, wanted: AuditValues[]) => {
    expectSafe(
      isDeepStrictEqual(await auditsAfter(afterId, id), wanted),
      'the audit rows are different',
    );
  };

  /** Fails every write to `table` with this SQLSTATE while `run` runs. */
  const withFailingWrites = async <T>(
    table: 'email_template' | 'audit_log',
    state: string,
    run: () => Promise<T>,
  ): Promise<T> => {
    await testApp.owner!.db.execute(
      sql.raw(`CREATE OR REPLACE FUNCTION force_failure() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'forced failure' USING ERRCODE = '${state}'; END $$`),
    );
    await testApp.owner!.db.execute(
      sql.raw(`CREATE TRIGGER force_failure BEFORE INSERT OR UPDATE ON "${table}"
        FOR EACH ROW EXECUTE FUNCTION force_failure()`),
    );
    try {
      return await run();
    } finally {
      await testApp.owner!.db.execute(sql.raw(`DROP TRIGGER force_failure ON "${table}"`));
    }
  };

  it('lists the templates by id and shows one with exactly the agreed fields', async () => {
    const first = await addTemplate('list-a');
    const second = await addTemplate('list-b', { customer: otherCustomerId });
    // Moves the lower id to the end of the table, so that only the order of the query puts it first.
    await db.update(emailTemplates).set({ name: 'Moved' }).where(eq(emailTemplates.id, first.id));

    const res = await call(admin, 'get', '/templates');
    expect(answerOf(res)).toBe('200');
    const listed = res.body as EmailTemplateDto[];
    const ids = listed.map(({ id }) => id);
    expectSafe(
      isDeepStrictEqual(
        ids,
        [...ids].sort((a, b) => a - b),
      ) && isDeepStrictEqual(ids.slice(-2), [first.id, second.id]),
      'the list must hold the two new templates last, in the order of their ids',
    );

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

  it('BM2: a reader who loses the right after the guard gets 403 from both read routes', async () => {
    const { id } = await addTemplate('read-revoked');
    const role = await createCustomRole(db, { code: 'TEMPLATE_READER', permissions: [] });
    const reader = await createAndLoginUser(db, testApp.app.getHttpServer(), {
      username: 'template.reader',
      roleCodes: [role.code],
      all_stations: true,
    });
    const grant = () =>
      db.insert(rolePermissions).values({ role_id: role.id, permission: 'email_template.manage' });
    const revoke = () => db.delete(rolePermissions).where(eq(rolePermissions.role_id, role.id));

    const templates = service();
    const list = templates.list.bind(templates);
    const getDto = templates.getDto.bind(templates);
    vi.spyOn(templates, 'list').mockImplementationOnce(async (caller) => {
      await revoke();
      return list(caller);
    });
    vi.spyOn(templates, 'getDto').mockImplementationOnce(async (templateId, caller) => {
      await revoke();
      return getDto(templateId, caller);
    });
    const answers: string[] = [];
    for (const path of ['/templates', `/templates/${id}`]) {
      await grant();
      // The first call loses the right on its way, the second one keeps it.
      answers.push(answerOf(await call(reader, 'get', path)));
      await grant();
      answers.push(answerOf(await call(reader, 'get', path)));
      await revoke();
    }
    expect(answers).toEqual(['403 FORBIDDEN', '200', '403 FORBIDDEN', '200']);

    // Not with an ADMIN: the rights of that role are fixed, so nothing reads `role_permission`.
    await grant();
    const traces = await capturePerTxSql(db, async () => {
      for (const path of ['/templates', `/templates/${id}`]) {
        expect(answerOf(await call(reader, 'get', path))).toBe('200');
      }
    });
    await revoke();
    const reads = traces.filter(({ queries }) =>
      queries.some((query) => query.includes('from "email_template"')),
    );
    expect(reads.length).toBe(2);
    for (const { queries, config } of reads) {
      const [rights, template, customer] = ['role_permission', 'email_template', 'customer'].map(
        (table) => queries.findIndex((query) => query.includes(`from "${table}"`)),
      );
      expectSafe(
        rights! >= 0 && template! > rights! && customer! > template!,
        'one transaction must read the rights, then the templates, then the customers',
      );
      expect(config).toEqual({ isolationLevel: 'repeatable read', accessMode: 'read only' });
    }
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
      await expectAudits(before.audit, dto.id, [
        { field: 'name', old_value: 'Template', new_value: 'Renamed', ...by },
        { field: 'version', old_value: '1', new_value: '2', ...by },
      ]);
    });

    it('T04-04: a column and the senders change, and nothing else', async () => {
      // Every part that people cannot edit differs from the defaults, so a default put back is seen.
      const definition = tmsTemplateDefinition([testSender('t04')]);
      definition.condition.subject_hint_regex = '^Alert\\b';
      Object.assign(definition.fields.terminal_no, { regex: '^ATM-(\\d{2})(\\d{6})$', group: 2 });
      Object.assign(definition.fields.reference_no, { regex: '\\bREF\\d{8}\\b', group: 0 });
      definition.fields.step.allowed = ['Close', 'Assigned'];
      definition.options = { require_dmarc_pass: false, repeat_window_hours: 12 };
      const dto = await addTemplate('t04', { definition });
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
      expectSafe(
        isDeepStrictEqual(
          [row.version, row.name, row.mode, row.updated_by],
          [2, 'Template', 'OFF', admin.id],
        ),
        'the version, the name, the mode or the editor is different',
      );
      expect(row.updated_at.getTime()).toBeGreaterThan(before.row.updated_at.getTime());
      expectSafe(isDeepStrictEqual(res.body, await dtoOf(dto.id)), 'the answer is not up to date');

      const audits = await auditsAfter(before.audit, dto.id);
      expectSafe(
        isDeepStrictEqual(
          audits.map((row) => [
            row.field,
            parseAuditJson(row.old_value),
            parseAuditJson(row.new_value),
          ]),
          [
            ['version', 1, 2],
            ['condition', old.condition, wanted.condition],
            ['fields', old.fields, wanted.fields],
          ],
        ),
        'the audit rows are different',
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
      expectSafe(
        isDeepStrictEqual(options, { require_dmarc_pass: false, repeat_window_hours: 48 }),
        'both options must change',
      );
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
        expectSafe(
          row.version === 2 && row.name === 'Repaired',
          'the edit must raise the version once and set the name',
        );
        expectSafe(isDeepStrictEqual(row.fields, fields), 'the columns must be repaired');

        const audits = await auditsAfter(before.audit, dto.id);
        expectSafe(
          isDeepStrictEqual(
            audits.map(({ field }) => field),
            ['name', 'version', 'fields'],
          ) && isDeepStrictEqual(parseAuditJson(audits[2]?.old_value), broken),
          'the audit must hold the three changes and the stored columns as the old value',
        );
      },
    );

    it('P5: a stored field that this version does not know is never dropped', async () => {
      const { fields, ...rest } = tmsTemplateDefinition([testSender('unknown-field')]);
      const stored = { ...fields, amount: { source: 'html_table', column: 'Amount' } };
      const [inserted] = await awaitSensitiveDb(
        'insert the template with an unknown field',
        db
          .insert(emailTemplates)
          .values({
            customer_id: customerId,
            code: 'unknown-field',
            name: 'Template',
            ...rest,
            fields: stored,
          })
          .returning({ id: emailTemplates.id }),
      );
      const dto = await dtoOf(inserted!.id);
      const before = await snapshot(dto.id);
      let answer = '';
      const output = await captureOutput(async () => {
        const body = { ...bodyOf(dto), name: 'Changed' };
        answer = answerOf(await call(admin, 'put', `/templates/${dto.id}`, body));
      });
      expect(answer).toBe('500 INTERNAL_ERROR');
      expectSafe(!/@example\.com|html_table|amount/i.test(output), 'the log holds the template');
      await expectNothingWritten(before);
      expectSafe(
        isDeepStrictEqual((await rowOf(dto.id)).fields, stored),
        'the unknown field must still be there',
      );
    });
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
      await expectAudits(before.audit, dto.id, [
        { field: 'version', old_value: '1', new_value: '2', ...by },
        { field: 'mode', old_value: 'OFF', new_value: 'CHAY_THU', ...by },
      ]);
      const now = await dtoOf(dto.id);
      expectSafe(
        now.mode === 'CHAY_THU' && now.version === 2,
        'the mode must be on and the version one higher',
      );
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
      expectWriterVerificationSql(update, { beforeSql: /pg_advisory_xact_lock\(/i });

      const mode = await captureTxSql(db, async () => {
        locks = await captureAdvisoryLocks(() =>
          call(admin, 'put', `/templates/${dto.id}/mode`, { base_version: 2, mode: 'CHAY_THU' }),
        );
      });
      expect(locks).toEqual([[5001, customerId]]);
      expectWriterVerificationSql(mode, { beforeSql: /pg_advisory_xact_lock\(/i });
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
              const sourceId = `file:template-${serial}.eml`;
              const received_at = new Date(at);
              return {
                gmail_message_id: sourceId,
                sender: '',
                subject: 'Template test',
                received_at,
                eml_path: emlKeyOf(sourceId, received_at),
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
    const expectQueued = (res: ApiResult, queued: number) => {
      expect(answerOf(res)).toBe('200');
      expectSafe(isDeepStrictEqual(res.body, { queued }), 'the number of queued mails is wrong');
    };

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
      expectQueued(await reprocess(dto), 1);
    });

    it('#242: a mail with a waiting job gets no second one, and is still counted', async () => {
      const dto = await addTemplate('t242', { mode: 'CHAY_THU' });
      const [waiting, retrying, running, done, fresh] = await addMails(
        dto,
        Array.from({ length: 5 }, () => NOON),
      );
      const before = [waiting!, retrying!, running!, done!];
      for (const [index, state] of ['created', 'retry', 'active', 'completed'].entries()) {
        await db.transaction((tx) => boss.enqueueEmail(tx, before[index]!));
        await db.execute(sql`
          UPDATE pgboss.job SET state = ${state}::pgboss.job_state
          WHERE name = ${QUEUES.EMAIL_PROCESS} AND (data ->> 'email_id')::int = ${before[index]!}
        `);
      }

      expectQueued(await reprocess(dto), 5);
      // A running or finished job may have read the mail before the template was changed.
      const expected = [waiting!, retrying!, running!, running!, done!, done!, fresh!];
      expect(await queuedIds()).toEqual(expected);

      expectQueued(await reprocess(dto), 5);
      expect(await queuedIds()).toEqual(expected);
    });

    it('#242: a waiting job that pg-boss is about to delete does not count', async () => {
      const dto = await addTemplate('t242-old', { mode: 'CHAY_THU' });
      const ids = await addMails(
        dto,
        Array.from({ length: 3 }, () => NOON),
      );
      for (const [index, hours] of [-1, 1, 25].entries()) {
        await db.transaction((tx) => boss.enqueueEmail(tx, ids[index]!));
        await db.execute(sql`
          UPDATE pgboss.job SET keep_until = now() + ${hours} * interval '1 hour'
          WHERE name = ${QUEUES.EMAIL_PROCESS} AND (data ->> 'email_id')::int = ${ids[index]!}
        `);
      }
      const expected = [ids[0]!, ids[0]!, ids[1]!, ids[1]!, ids[2]!];
      for (let run = 1; run <= 2; run += 1) {
        expectQueued(await reprocess(dto), 3);
        expect(await queuedIds()).toEqual(expected);
      }
    });

    it('#242: two runs at the same time leave one job for each mail', async () => {
      const dto = await addTemplate('t242-two', { mode: 'CHAY_THU' });
      const ids = await addMails(
        dto,
        Array.from({ length: 40 }, () => NOON),
      );
      const processor = testApp.app.get(EmailProcessService, { strict: false });
      await testApp.app.get(JobSenderService, { strict: false }).ensureStarted();
      const run = () =>
        processor.reprocess({
          templateId: dto.id,
          from: new Date('2026-12-21T00:00:00+07:00'),
          to: new Date('2026-12-22T00:00:00+07:00'),
        });
      // Not through the API, whose first check takes the same lock in a transaction of its own.
      const { blockerResult, waiterResult } = await raceBlockerThenWaiterOnAdvisoryLock(
        { db, lockKey: [ADVISORY_LOCKS.M5_EMAIL_CUSTOMER_NS, dto.customer.id] },
        run,
        run,
      );
      expect([blockerResult, waiterResult]).toEqual([40, 40]);
      expect(await queuedIds()).toEqual(ids);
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

      expectQueued(await reprocess(dto), 2);
      expectExactIdSet(await queuedIds(), ids.slice(1, 3), 'one day');

      const twoDays = { from: '2026-12-21', to: '2026-12-22' };
      expectQueued(await reprocess(dto, twoDays), 3);
      await expectAudits(audit, dto.id, [reprocessAudit(DAY, 2), reprocessAudit(twoDays, 3)]);
    });

    /** pg-boss does not send the job of this mail. */
    const failSendOf = (emailId: number, how: 'an error' | 'no job' | 'a failed look-up') => {
      if (how === 'a failed look-up') {
        const findJobs = Reflect.get(PgBoss.prototype, 'findJobs') as (
          ...args: unknown[]
        ) => Promise<unknown>;
        vi.spyOn(PgBoss.prototype, 'findJobs').mockImplementation(function (
          this: PgBoss,
          ...args: unknown[]
        ) {
          return (args[1] as { key?: string }).key === String(emailId)
            ? Promise.reject(new Error('NOT_FOUND'))
            : (findJobs.apply(this, args) as Promise<never>);
        });
        return;
      }
      const send = Reflect.get(PgBoss.prototype, 'send') as (
        ...args: unknown[]
      ) => Promise<unknown>;
      vi.spyOn(PgBoss.prototype, 'send').mockImplementation(function (
        this: PgBoss,
        ...args: unknown[]
      ) {
        if ((args[1] as { email_id?: unknown }).email_id !== emailId) {
          return send.apply(this, args) as Promise<string | null>;
        }
        return how === 'no job' ? Promise.resolve(null) : Promise.reject(new Error('NOT_SENT'));
      });
    };

    it.each([
      ['T04-16', 'an error'],
      ['P4', 'no job'],
      ['#242', 'a failed look-up'],
    ] as const)(
      '%s: a second batch in which one mail gives %s ends with 503; the first batch and the audit stay',
      async (code, how) => {
        const dto = await addTemplate(`second-batch-${code.toLowerCase().replace('#', '')}`, {
          mode: 'CHAY_THU',
        });
        const ids = await addMails(
          dto,
          Array.from({ length: 502 }, () => NOON),
        );
        const { audit } = await snapshot(dto.id);
        failSendOf(ids[501]!, how);
        expect(answerOf(await reprocess(dto))).toBe('503 JOB_QUEUE_UNAVAILABLE');
        expectExactIdSet(await queuedIds(), ids.slice(0, 500), 'the first batch');
        await expectAudits(audit, dto.id, [reprocessAudit(DAY, null)]);
      },
    );

    it('N1: a failed audit of a failed run is logged by its codes, and the first error is answered', async () => {
      const dto = await addTemplate('audit-fails', { mode: 'CHAY_THU' });
      const [id] = await addMails(dto, [NOON]);
      const before = await snapshot(dto.id);
      failSendOf(id!, 'no job');
      let answer = '';
      const output = await captureOutput(async () => {
        answer = answerOf(await withFailingWrites('audit_log', '22000', () => reprocess(dto)));
      });
      expect(answer).toBe('503 JOB_QUEUE_UNAVAILABLE');
      const line = 'Failed reprocess not audited (code=JOB_QUEUE_UNAVAILABLE, sqlstate=22000)';
      expectSafe(output.split(line).length === 2, 'the failed audit must be logged once');
      expectSafe(!/forced failure|insert into|@example\.com/i.test(output), 'the log holds data');
      await expectNothingWritten(before);
    });

    describe('BM1: the rights are checked again in every batch', () => {
      let editor: LoggedInTestUser;
      let roleId: number;
      let audit: number;

      // A new role and user each time: a revoked session cannot be used again.
      beforeEach(async () => {
        serial += 1;
        const role = await createCustomRole(db, {
          code: `TEMPLATE_BATCH_${serial}`,
          permissions: ['email_template.manage'],
        });
        roleId = role.id;
        editor = await createAndLoginUser(db, testApp.app.getHttpServer(), {
          username: `template.batch${serial}`,
          roleCodes: [role.code],
          all_stations: true,
        });
      });

      const revokeRights = async () => {
        await db.delete(rolePermissions).where(eq(rolePermissions.role_id, roleId));
      };
      const revokeSession = async () => {
        await db
          .update(userSessions)
          .set({ revoked_at: new Date() })
          .where(eq(userSessions.user_id, editor.id));
      };
      const failNextCheckWithLockTimeout = () => {
        const callers = testApp.app.get(CallerVerificationService, { strict: false });
        const timeout = new pg.DatabaseError('lock timeout', 12, 'error');
        timeout.code = '55P03';
        vi.spyOn(callers, 'verifyWriterInTx').mockRejectedValueOnce(timeout);
        return Promise.resolve();
      };

      it.each([
        ['the rights are', '403 FORBIDDEN', revokeRights],
        ['the session is', '401 UNAUTHENTICATED', revokeSession],
      ])(
        '%s gone before the first batch: %s, nothing is queued or audited',
        async (_what, answer, revoke) => {
          const dto = await addTemplate(`revoked-first-${answer.slice(0, 3)}`, {
            mode: 'CHAY_THU',
          });
          await addMails(dto, [NOON]);
          audit = (await snapshot(dto.id)).audit;
          const sender = testApp.app.get(JobSenderService, { strict: false });
          const ensureStarted = sender.ensureStarted.bind(sender);
          vi.spyOn(sender, 'ensureStarted').mockImplementation(async () => {
            await ensureStarted();
            await revoke();
          });
          const res = await call(editor, 'post', `/templates/${dto.id}/reprocess`, DAY);
          expect(answerOf(res)).toBe(answer);
          expectExactIdSet(await queuedIds(), [], 'nothing is queued');
          await expectAudits(audit, dto.id, []);
        },
      );

      it.each([
        ['the rights are gone', '403 FORBIDDEN', revokeRights],
        ['the session is gone', '401 UNAUTHENTICATED', revokeSession],
        ['the check waits too long for a lock', '429 RATE_LIMITED', failNextCheckWithLockTimeout],
      ])(
        'between two batches %s: %s, the first batch stays, the run is audited',
        async (_what, answer, afterFirstBatch) => {
          const dto = await addTemplate(`refused-later-${answer.slice(0, 3)}`, {
            mode: 'CHAY_THU',
          });
          const ids = await addMails(
            dto,
            Array.from({ length: 501 }, () => NOON),
          );
          audit = (await snapshot(dto.id)).audit;

          const sender = testApp.app.get(JobSenderService, { strict: false });
          const enqueue = sender.enqueueEmail.bind(sender);
          let sent = 0;
          vi.spyOn(sender, 'enqueueEmail').mockImplementation(async (tx, id) => {
            await enqueue(tx, id);
            sent += 1;
          });
          const transaction = db.transaction.bind(db);
          let isDone = false;
          vi.spyOn(db, 'transaction').mockImplementation(async (run, config) => {
            const result = await transaction(run, config);
            if (sent === 500 && !isDone) {
              // The transaction of the first batch has just been committed.
              isDone = true;
              await afterFirstBatch();
            }
            return result;
          });

          const res = await call(editor, 'post', `/templates/${dto.id}/reprocess`, DAY);
          expect(answerOf(res)).toBe(answer);
          expectExactIdSet(await queuedIds(), ids.slice(0, 500), 'the first batch');
          await expectAudits(audit, dto.id, [{ ...reprocessAudit(DAY, null), user_id: editor.id }]);
        },
      );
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
      expectQueued(await reprocess(dto), 0);
      expect(await queuedIds()).toEqual([]);
      await expectAudits(audit, dto.id, [reprocessAudit(DAY, 0)]);
    });

    it('checks the rights in each transaction before its only lock, the one of the customer', async () => {
      const dto = await addTemplate('reprocess-locks', { mode: 'CHAY_THU' });
      let locks: number[][] = [];
      const traces = await capturePerTxSql(db, async () => {
        locks = await captureAdvisoryLocks(() => reprocess(dto));
      });
      // The check, then one empty batch.
      expect(locks).toEqual([
        [5001, customerId],
        [5001, customerId],
      ]);
      const locking = traces.filter(({ queries }) =>
        queries.some((query) => query.includes('pg_advisory_xact_lock(')),
      );
      expect(locking.length).toBe(2);
      for (const trace of locking) {
        expectWriterVerificationSql(trace, {
          beforeSql: /pg_advisory_xact_lock\(/i,
          expectedCount: 1,
        });
      }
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

describe('Email templates API without the schema of pg-boss (#332)', { timeout: 30_000 }, () => {
  it('T04-02: the API runs while pg-boss has no schema, and only the reprocess route needs it', async () => {
    const testDb = await createTestDb();
    let testApp: TestApp | undefined;
    const hasBossSchema = async () =>
      extractRows<{ present: boolean }>(
        await testDb.db.execute(sql`SELECT to_regnamespace('pgboss') IS NOT NULL AS present`),
      )[0]?.present;
    try {
      // The command `migrate` makes it, see `createTestDb`. It goes away before the API starts.
      if (await hasBossSchema()) {
        await testDb.owner!.db.execute(sql`ALTER SCHEMA pgboss RENAME TO pgboss_away`);
      }
      expect(await hasBossSchema()).toBe(false);

      testApp = await createTestApp({ testDb, useRealHandle: true });
      const { app, db } = testApp;
      const server = app.getHttpServer();
      const admin = await createAndLoginUser(db, server, {
        username: 'template.no.boss',
        roleCodes: ['ADMIN'],
        all_stations: true,
      });
      const customer = await insertTestCustomer(db, { name: 'Template Bank' });
      const call = (method: 'get' | 'post', path: string, body?: Record<string, unknown>) =>
        sendJson(server, admin, method, path, body);

      expect((await call('get', '/health')).status).toBe(200);
      expect(answerOf(await call('get', '/emails'))).toBe('200');
      expect(answerOf(await call('get', '/emails/queue'))).toBe('200');

      const templates = app.get(EmailTemplateService, { strict: false });
      const { id } = await awaitSensitiveDb(
        'create a template',
        templates.create(SYSTEM, {
          customerId: customer.id,
          code: 't02',
          name: 'Template',
          definition: tmsTemplateDefinition([testSender('t02')]),
        }),
      );
      await templates.setMode(SYSTEM, id, 'CHAY_THU');
      expect(answerOf(await call('get', `/emails/templates/${id}`))).toBe('200');
      const stateOf = async () => ({
        rows: await awaitSensitiveDb('read the templates', db.select().from(emailTemplates)),
        audit: await getMaxAuditId(db),
      });
      const before = await stateOf();
      const days = { from: '2026-12-21', to: '2026-12-21' };
      expect(answerOf(await call('post', `/emails/templates/${id}/reprocess`, days))).toBe(
        '503 JOB_QUEUE_UNAVAILABLE',
      );
      expectSafe(
        isDeepStrictEqual(await stateOf(), before),
        'the template or the audit log has changed',
      );
      expect(await hasBossSchema()).toBe(false);
    } finally {
      await (testApp ?? testDb).close();
    }
  });
});
