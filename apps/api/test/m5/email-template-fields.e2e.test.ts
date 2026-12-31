import { isDeepStrictEqual } from 'node:util';
import type { TestingModule } from '@nestjs/testing';
import {
  API_ERROR_CODES,
  EMAIL_TEMPLATE_COLUMN_KEYS,
  M5_EMAIL_ERROR_CODES,
  type D10ReviewRule,
  type EmailTemplateColumnKey,
  type EmailTemplateDefinition,
  type EmailTemplateDto,
} from '@vpm/shared';
import { count, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  testSender,
  tmsTemplateDefinition,
} from '../../../../packages/shared/test/fixtures/email-template.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { ApiError } from '../../src/common/errors.js';
import { ENV, type Env } from '../../src/config/env.js';
import type { Db } from '../../src/db/client.js';
import { equipment } from '../../src/modules/m3-equipment/schema.js';
import { EmailIngestService } from '../../src/modules/m5-tickets/email/email-ingest.service.js';
import { EmailProcessService } from '../../src/modules/m5-tickets/email/email-process.service.js';
import { EmailTemplateService } from '../../src/modules/m5-tickets/email/email-template.service.js';
import { emailMessages, emailTemplates } from '../../src/modules/m5-tickets/email/schema.js';
import { parseAuditJson } from '../helpers/audit-json.js';
import { MAIL_ADDRESS } from '../helpers/email-fixtures.js';
import {
  createEmailModule,
  MemoryEmlStore,
  MemoryQueue,
  tmsMailOf,
  type TmsMailOptions,
} from '../helpers/email-pipeline.js';
import {
  createAndLoginUser,
  insertTestCustomer,
  insertTestStation,
  type LoggedInTestUser,
} from '../helpers/rbac.js';
import { configVersionOf, sendJson, type ApiResult } from '../helpers/record-version.js';
import { awaitSensitiveDb } from '../helpers/sensitive-db.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { getAuditRowsAfter, getMaxAuditId } from '../helpers/writer-verification.js';

const KNOWN_CODES: readonly string[] = [...API_ERROR_CODES, ...M5_EMAIL_ERROR_CODES];

/** Status and code only: a failing test must not print a sender. */
function answerOf({ status, body }: ApiResult): string {
  const { code } = (body ?? {}) as { code?: string };
  return status < 400
    ? String(status)
    : `${status} ${KNOWN_CODES.find((known) => known === code) ?? '(unknown code)'}`;
}

/** Every column but `terminal_no`, which `email-templates.e2e.test.ts` already changes. */
const OTHER_COLUMNS: [EmailTemplateColumnKey, string][] = [
  ['reference_no', 'Case number'],
  ['atm_name', 'Machine name'],
  ['fault_start_time', 'Began at'],
  ['fault_description', 'Fault text'],
  ['tower', 'Side'],
  ['contacts', 'People'],
  ['address', 'Site'],
  ['step', 'Stage'],
];

const NO_EVENTS = {
  NEW: false,
  ASSIGN: false,
  PAUSE: false,
  ARRIVED: false,
  SOLVING: false,
  SOLVED: false,
  APPROVAL: false,
};

describe('Email templates and customer rules, field by field (#376)', { timeout: 30_000 }, () => {
  const store = new MemoryEmlStore();
  let testApp: TestApp;
  let db: Db;
  let mailModule: TestingModule;
  let templates: EmailTemplateService;
  let processor: EmailProcessService;
  let admin: LoggedInTestUser;
  let customerId: number;
  let otherCustomerId: number;
  let stationId: number;
  let serial = 0;

  beforeAll(async () => {
    testApp = await createTestApp({ emlStore: store });
    db = testApp.db;
    const queue = new MemoryQueue(db);
    mailModule = await createEmailModule(
      db,
      testApp.app.get<Env>(ENV),
      { store: () => store, queue: () => queue },
      testApp.owner,
    );
    templates = testApp.app.get(EmailTemplateService, { strict: false });
    processor = testApp.app.get(EmailProcessService, { strict: false });
    customerId = (await insertTestCustomer(db, { name: 'Field Bank' })).id;
    otherCustomerId = (await insertTestCustomer(db, { name: 'Other Field Bank' })).id;
    stationId = (await insertTestStation(db, { name: 'Field Station' })).id;
    admin = await createAndLoginUser(db, testApp.app.getHttpServer(), {
      username: 'template.fields.admin',
      roleCodes: ['ADMIN'],
      all_stations: true,
    });
  }, 30_000);

  afterAll(async () => {
    await mailModule.close();
    await testApp.close();
  });

  const call = (method: 'get' | 'put', path: string, body?: Record<string, unknown>) =>
    sendJson(testApp.app.getHttpServer(), admin, method, path, body);

  const createTemplate = (code: string, senders = [testSender(code)], customer = customerId) =>
    templates.create(
      { userId: admin.id, source: 'WEB' },
      {
        customerId: customer,
        code,
        name: `Name of ${code}`,
        definition: tmsTemplateDefinition(senders),
      },
    );
  /** The id of a new template. */
  const addTemplate = async (code: string, customer = customerId): Promise<number> =>
    (await awaitSensitiveDb('create a template', createTemplate(code, undefined, customer))).id;
  const rowOf = async (id: number) => {
    const [row] = await awaitSensitiveDb(
      'read a template',
      db.select().from(emailTemplates).where(eq(emailTemplates.id, id)),
    );
    return row!;
  };

  /** `PUT` of the template as it is, with these changes. */
  const edit = async (
    id: number,
    change: (body: { columns: Record<string, string> }) => Record<string, unknown>,
  ): Promise<ApiResult> => {
    const res = await call('get', `/emails/templates/${id}`);
    expect(answerOf(res)).toBe('200');
    const { version, name, definition } = res.body as EmailTemplateDto;
    const body = {
      base_version: version,
      name,
      senders: definition.condition.sender,
      columns: Object.fromEntries(
        EMAIL_TEMPLATE_COLUMN_KEYS.map((key) => [key, definition.fields[key].column]),
      ),
      require_dmarc_pass: definition.options.require_dmarc_pass,
      repeat_window_hours: definition.options.repeat_window_hours,
    };
    return call('put', `/emails/templates/${id}`, { ...body, ...change(body) });
  };

  type AuditValue = [field: string, before: unknown, after: unknown];
  /**
   * The whole log after `afterId` holds exactly these rows, all of this template and by `admin`. The
   * values of the JSON columns are given as objects, because `jsonb` does not keep the order of keys.
   */
  const expectAudits = async (afterId: number, id: number, wanted: AuditValue[]) => {
    const isJson = (field: string | null) =>
      ['condition', 'fields', 'options', 'defaults'].includes(field ?? '');
    const rows = await getAuditRowsAfter(db, afterId);
    expect(rows.map(({ entity, field }) => `${entity}.${field}`)).toEqual(
      wanted.map(([field]) => `email_template.${field}`),
    );
    const wrong = rows.flatMap((row, index) => {
      const read = (value: string | null) =>
        value !== null && isJson(row.field) ? parseAuditJson(value) : value;
      const isRight = isDeepStrictEqual(
        [row.entity_id, read(row.old_value), read(row.new_value), row.user_id, row.source],
        [String(id), wanted[index]![1], wanted[index]![2], admin.id, 'WEB'],
      );
      return isRight ? [] : [row.field];
    });
    expect(wrong, 'fields whose audit row holds another value').toEqual([]);
  };

  const add = async (from: string, opts: TmsMailOptions = {}): Promise<number> => {
    serial += 1;
    const number = String(serial);
    const terminal = `0091${number.padStart(4, '0')}`;
    // Each mail has its own device and incident, so no mail changes the result of another one.
    await db.insert(equipment).values(
      [customerId, otherCustomerId].map((customer) => ({
        serial_no: `FIELD-${customer}-${number}`,
        terminal_no: terminal,
        equipment_type: 'CRS',
        customer_id: customer,
        station_id: stationId,
      })),
    );
    const mail = tmsMailOf(`gm-field-${number}`, {
      from: `Sender <${testSender(from)}>`,
      terminal,
      inc: number.padStart(12, '0'),
      ...opts,
    });
    const { outcome, emailId } = await awaitSensitiveDb(
      'ingest a mail',
      mailModule.get(EmailIngestService).ingest(mail),
    );
    expect(outcome).toBe('DA_LUU');
    await awaitSensitiveDb('process a mail', processor.process(emailId));
    return emailId;
  };
  const mailRowOf = async (id: number) => {
    const [row] = await db.select().from(emailMessages).where(eq(emailMessages.id, id));
    return row!;
  };

  it('T376-86 a renamed column of the template is read from the table of the next mail', async () => {
    const id = await addTemplate('tf-column');
    await addTemplate('tf-column-other', otherCustomerId);
    for (const code of ['tf-column', 'tf-column-other']) {
      const { id: templateId } = (await templates.findByCode(code))!;
      await templates.setMode({ userId: null, source: 'SYSTEM' }, templateId, 'CHAY_THU');
    }
    const before = await mailRowOf(await add('tf-column'));
    const tooEarly = await mailRowOf(await add('tf-column', { addressColumn: 'Site' }));

    const res = await edit(id, ({ columns }) => ({ columns: { ...columns, address: 'Site' } }));
    expect(answerOf(res)).toBe('200');
    const renamed = await mailRowOf(await add('tf-column', { addressColumn: 'Site' }));
    const oldName = await mailRowOf(await add('tf-column'));
    const other = await mailRowOf(await add('tf-column-other'));

    const resultOf = ({ parsed, template_version }: typeof renamed) => [
      template_version,
      parsed?.has_field_table,
      parsed?.address === MAIL_ADDRESS,
    ];
    expect(resultOf(before)).toEqual([2, true, true]);
    expect(resultOf(tooEarly)).toEqual([2, false, false]);
    expect(resultOf(renamed)).toEqual([3, true, true]);
    expect(resultOf(oldName)).toEqual([3, false, false]);
    expect(resultOf(other)).toEqual([2, true, true]);
    expectSafe(
      isDeepStrictEqual(await mailRowOf(before.id), before),
      'the mail from before the change must stay as it was',
    );
  });

  describe('T376-87: the audit log of a template', () => {
    it('T376-87 holds every value of a new template, and no old value', async () => {
      await addTemplate('tf-audit-decoy', otherCustomerId);
      const afterId = await getMaxAuditId(db);
      const id = await addTemplate('tf-audit-create');
      const { condition, fields, options, defaults } = tmsTemplateDefinition([
        testSender('tf-audit-create'),
      ]);
      await expectAudits(afterId, id, [
        ['customer_id', null, String(customerId)],
        ['code', null, 'tf-audit-create'],
        ['name', null, 'Name of tf-audit-create'],
        ['version', null, '1'],
        ['mode', null, 'OFF'],
        ['condition', null, condition],
        ['fields', null, fields],
        ['options', null, options],
        ['defaults', null, defaults],
      ]);
    });

    /** Edits a new template and checks the log and the template next to it. */
    const editAndExpect = async (
      code: string,
      change: Parameters<typeof edit>[1],
      wanted: AuditValue,
    ) => {
      const otherId = await addTemplate(`${code}-other`, otherCustomerId);
      const id = await addTemplate(code);
      const other = await rowOf(otherId);
      const afterId = await getMaxAuditId(db);
      expect(answerOf(await edit(id, change))).toBe('200');
      await expectAudits(afterId, id, [['version', '1', '2'], wanted]);
      expectSafe(
        isDeepStrictEqual(await rowOf(otherId), other),
        'the other template must not change',
      );
    };

    it.each(OTHER_COLUMNS)(
      'T376-87 holds the old and the new name of the column %s',
      async (key, column) => {
        const { fields } = tmsTemplateDefinition();
        await editAndExpect(
          `tf-col-${key.replaceAll('_', '-')}`,
          ({ columns }) => ({ columns: { ...columns, [key]: column } }),
          ['fields', fields, { ...fields, [key]: { ...fields[key], column } }],
        );
      },
    );

    it.each<[keyof EmailTemplateDefinition['options'], boolean | number]>([
      ['require_dmarc_pass', false],
      ['repeat_window_hours', 48],
    ])('T376-87 holds the old and the new value of the option %s', async (key, value) => {
      const before = { require_dmarc_pass: true, repeat_window_hours: 24 };
      await editAndExpect(`tf-opt-${key.replaceAll('_', '-')}`, () => ({ [key]: value }), [
        'options',
        before,
        { ...before, [key]: value },
      ]);
    });
  });

  it.each(['create', 'update'] as const)(
    'T376-88 the template that holds the sender stays as it was after EMAIL_SENDER_TAKEN: %s',
    async (path) => {
      const holderId = await addTemplate(`tf-holder-${path}`, otherCustomerId);
      const holder = await rowOf(holderId);
      const ownId = path === 'update' ? await addTemplate('tf-taker') : null;
      const own = ownId === null ? null : await rowOf(ownId);
      const afterId = await getMaxAuditId(db);
      const countTemplates = async () =>
        (await db.select({ total: count() }).from(emailTemplates))[0]!.total;
      const total = await countTemplates();

      const send = async (sender: string): Promise<string> => {
        const senders = [testSender('tf-taken-first'), testSender(sender)];
        if (ownId !== null) {
          return answerOf(await edit(ownId, () => ({ senders })));
        }
        try {
          await createTemplate('tf-new', senders);
          return '200';
        } catch (err) {
          return err instanceof ApiError ? `${err.status} ${err.code}` : '(other error)';
        }
      };

      expect(await send(`tf-holder-${path}`)).toBe('422 EMAIL_SENDER_TAKEN');
      expectSafe(
        isDeepStrictEqual(await rowOf(holderId), holder),
        'T376-88: the template that holds the sender must not change',
      );
      expectSafe(
        own === null || isDeepStrictEqual(await rowOf(own.id), own),
        'T376-88: the refused template must not change',
      );
      expect(await countTemplates()).toBe(total);
      expect(await getMaxAuditId(db)).toBe(afterId);

      // The same request with a free sender is accepted.
      expect(await send(`tf-free-${path}`)).toBe('200');
      expectSafe(
        isDeepStrictEqual(await rowOf(holderId), holder),
        'T376-88: an accepted request must not change the other template',
      );
      if (path === 'create') {
        await db.delete(emailTemplates).where(eq(emailTemplates.code, 'tf-new'));
      } else {
        await db.delete(emailTemplates).where(eq(emailTemplates.id, ownId!));
      }
    },
  );

  it('T376-90 the faults to review follow the rules of the customer, from the change on', async () => {
    for (const [code, customer] of [
      ['tf-rules', customerId],
      ['tf-rules-other', otherCustomerId],
    ] as const) {
      const id = await addTemplate(code, customer);
      await templates.setMode({ userId: null, source: 'SYSTEM' }, id, 'CHAY_THU');
    }
    const setRules = async (customer: number, rules: D10ReviewRule[]) => {
      const res = await call('put', `/customers/${customer}/config`, {
        bank_notify_config: { to: [], cc: [], events: NO_EVENTS },
        d10_review_rules: rules,
        base_version: await configVersionOf(db, customer),
      });
      expect(answerOf(res)).toBe('200');
    };
    /** Whether the mail needs a review, and its place in the incident. */
    const process = async (problem: string, from = 'tf-rules') => {
      const id = await add(from, { problem });
      const row = await mailRowOf(id);
      return { row, result: [row.parsed?.is_review_fault, row.lifecycle] };
    };
    const REVIEW = [true, 'LOAI_LOI_CAN_DUYET'];
    const NEW = [false, 'TAO_MOI'];

    await setRules(otherCustomerId, [{ match: 'contains', pattern: 'Belt' }]);
    await setRules(customerId, [{ match: 'prefix', pattern: 'Card' }]);
    const card = await process('Card stuck');
    const door = await process('Vault door open');
    expect(card.result).toEqual(REVIEW);
    expect(door.result).toEqual(NEW);

    await setRules(customerId, [{ match: 'contains', pattern: 'door' }]);
    expect((await process('Vault door open')).result).toEqual(REVIEW);
    expect((await process('Card stuck')).result).toEqual(NEW);
    // A default rule, and a rule of the other customer.
    expect((await process('Laser Printer fault')).result).toEqual(NEW);
    expect((await process('Broken belt')).result).toEqual(NEW);
    expect((await process('Broken belt', 'tf-rules-other')).result).toEqual(REVIEW);
    expect((await process('Vault door open', 'tf-rules-other')).result).toEqual(NEW);

    expectSafe(
      isDeepStrictEqual(
        [await mailRowOf(card.row.id), await mailRowOf(door.row.id)],
        [card.row, door.row],
      ),
      'T376-90: a mail processed before the change must stay as it was',
    );
  });
});
