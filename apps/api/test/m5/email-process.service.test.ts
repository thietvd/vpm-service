import 'reflect-metadata';
import { isDeepStrictEqual } from 'node:util';
import type { TestingModule } from '@nestjs/testing';
import type { TableFields } from '@vpm/email-parser';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  testSender,
  TMS_SENDER,
  tmsTemplateDefinition,
} from '../../../../packages/shared/test/fixtures/email-template.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import type { AuditActor } from '../../src/common/request-context.js';
import { loadEnv } from '../../src/config/env.js';
import type { Db } from '../../src/db/client.js';
import { ADVISORY_LOCKS, extractRows } from '../../src/db/pg-utils.js';
import { catalogs } from '../../src/modules/m1-platform/schema.js';
import { branches, contacts, customerConfigs } from '../../src/modules/m2-customers/schema.js';
import { EquipmentService } from '../../src/modules/m3-equipment/equipment.service.js';
import { equipment, equipmentContacts } from '../../src/modules/m3-equipment/schema.js';
import { slaLevels } from '../../src/modules/m4-sla-config/schema.js';
import { EmailIngestService } from '../../src/modules/m5-tickets/email/email-ingest.service.js';
import {
  EmailFileMissingError,
  EmailProcessService,
} from '../../src/modules/m5-tickets/email/email-process.service.js';
import { EmailTemplateService } from '../../src/modules/m5-tickets/email/email-template.service.js';
import {
  emailMessages,
  emailTemplates,
  type EmailMessageRow,
  type EmailTemplateRow,
} from '../../src/modules/m5-tickets/email/schema.js';
import { raceBlockerThenWaiterOnAdvisoryLock } from '../helpers/advisory-race.js';
import {
  CLEAN_TEXT,
  CONTACT_LINES,
  DIRECTORY_CONTACTS,
  MAIL_CONTACT,
  ODD_TEXT,
  OTHER_PROBLEM,
  PEOPLE,
  RENAMED_TERMINAL,
  SECOND_TERMINAL,
  SHARED_MESSAGE_ID,
  TERMINAL,
  UNNAMED_CONTACT,
} from '../helpers/email-fixtures.js';
import { emlKeyOf } from '../../src/storage/eml-store.js';
import { errorCodeOf, unexpectedLogLines } from '../helpers/email-log.js';
import {
  captureFakes,
  createEmailModule,
  MemoryEmlStore,
  MemoryQueue,
  RECEIVED_AT,
  tmsMailOf,
  TOO_MANY_PARTS,
  type TmsMailOptions,
} from '../helpers/email-pipeline.js';
import { captureEmailState, expectEmailStateChanges } from '../helpers/email-state.js';
import { insertTestCustomer, insertTestStation } from '../helpers/rbac.js';
import { awaitSensitiveDb } from '../helpers/sensitive-db.js';
import { createTestDb, type TestDb } from '../helpers/test-db.js';
import { HAS_POSTGRES } from '../helpers/writer-verification.js';

/** Lets one test change what the table parser returns, or make it throw. */
const parser = vi.hoisted(() => ({
  change: null as ((fields: TableFields) => TableFields) | null,
}));
vi.mock('@vpm/email-parser', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@vpm/email-parser')>();
  return {
    ...actual,
    parseTableFields: (...args: Parameters<typeof actual.parseTableFields>) => {
      const fields = actual.parseTableFields(...args);
      return parser.change ? parser.change(fields) : fields;
    },
  };
});

const SYSTEM: AuditActor = { userId: null, source: 'SYSTEM' };
const EVERYTHING = { from: new Date('2026-01-01T00:00:00Z'), to: new Date('2027-01-01T00:00:00Z') };
const MODEL = 'PROC_MODEL';
const INC_A = '000000000001';
const INC_B = '000000000002';
const INC_C = '000000000003';

/** A time on 9 December 2026, `+07:00`. */
const at = (time: string) => new Date(`2026-12-09T${time}:00+07:00`);

describe('EmailProcessService', { timeout: 60_000 }, () => {
  let testDb: TestDb;
  let moduleRef: TestingModule;
  let ingest: EmailIngestService;
  let processor: EmailProcessService;
  let templates: EmailTemplateService;
  let customerId: number;
  let otherCustomerId: number;
  let stationId: number;
  let branchId: number;
  let slaLevelId: number;
  let template: EmailTemplateRow;
  let store: MemoryEmlStore;
  let queue: MemoryQueue;
  let logged: string;
  let serial = 0;

  beforeAll(async () => {
    testDb = await createTestDb();
    const { db } = testDb;
    moduleRef = await createEmailModule(
      db,
      loadEnv({ NODE_ENV: 'test' }),
      {
        store: () => store,
        queue: () => queue,
      },
      testDb.owner,
    );
    ingest = moduleRef.get(EmailIngestService);
    processor = moduleRef.get(EmailProcessService);
    templates = moduleRef.get(EmailTemplateService);
    customerId = (await insertTestCustomer(db, { name: 'Process Bank' })).id;
    otherCustomerId = (await insertTestCustomer(db, { name: 'Other Bank' })).id;
    stationId = (await insertTestStation(db, { name: 'Process Station' })).id;
    const [branch] = await db
      .insert(branches)
      .values({ customer_id: customerId, name: 'Process Branch' })
      .returning({ id: branches.id });
    branchId = branch!.id;
    const [level] = await db.select({ id: slaLevels.id }).from(slaLevels).limit(1);
    slaLevelId = level!.id;
    await db.insert(catalogs).values({
      group: 'EQUIPMENT_TYPE',
      code: MODEL,
      parent_code: 'VTM',
      label_vi: 'Model',
      label_en: 'Model',
      sort: 900,
    });
  });

  afterAll(async () => {
    await moduleRef.close();
    await testDb.close();
  });

  beforeEach(async () => {
    const { db } = testDb;
    await db.delete(emailMessages);
    await db.delete(emailTemplates);
    await db.delete(equipmentContacts);
    await db.delete(contacts);
    await db.delete(equipment);
    await db.execute(sql`DELETE FROM test_job`);
    template = await createTemplate('tms', TMS_SENDER, customerId);
    store = new MemoryEmlStore();
    queue = new MemoryQueue(db);
    parser.change = null;
    logged = '';
    for (const stream of [process.stdout, process.stderr]) {
      vi.spyOn(stream, 'write').mockImplementation((chunk) => {
        logged += String(chunk);
        return true;
      });
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
    expectSafe(unexpectedLogLines(logged) === 0, 'the log may hold only ids and codes');
  });

  const createTemplate = async (code: string, sender: string, customer: number) => {
    const created = await templates.create(SYSTEM, {
      customerId: customer,
      code,
      name: 'Template',
      definition: tmsTemplateDefinition([sender]),
    });
    return templates.setMode(SYSTEM, created.id, 'CHAY_THU');
  };

  /** There is no edit function yet, so change the row and count the version like `setMode` does. */
  const editTemplate = (
    values: Partial<typeof emailTemplates.$inferInsert>,
    templateId = template.id,
  ) =>
    awaitSensitiveDb(
      'edit the template',
      testDb.db
        .update(emailTemplates)
        .set({ ...values, version: sql`${emailTemplates.version} + 1` })
        .where(eq(emailTemplates.id, templateId)),
    );

  const setModeOnly = (mode: 'OFF' | 'CHAY_THU') =>
    testDb.db.update(emailTemplates).set({ mode }).where(eq(emailTemplates.id, template.id));

  const addDevice = async (values: Partial<typeof equipment.$inferInsert> = {}) => {
    serial += 1;
    const [device] = await awaitSensitiveDb(
      'insert a device',
      testDb.db
        .insert(equipment)
        .values({
          serial_no: `PROC-${serial}`,
          terminal_no: TERMINAL,
          equipment_type: MODEL,
          customer_id: customerId,
          branch_id: branchId,
          station_id: stationId,
          sla_level_id: slaLevelId,
          equipment_status: 'IN_USE',
          ...values,
        })
        .returning({ id: equipment.id }),
    );
    return device!.id;
  };

  const add = async (name: string, opts: TmsMailOptions = {}) => {
    const mail = tmsMailOf(`gm-${name}`, opts);
    const result = await awaitSensitiveDb('ingest a mail', ingest.ingest(mail));
    expect(result.outcome).toBe('DA_LUU');
    return result.emailId;
  };

  /** An unexpected error must not reach Vitest, which would print it. */
  const processMail = (id: number) => awaitSensitiveDb('process a mail', processor.process(id));
  const markExhausted = (id: number) =>
    awaitSensitiveDb('give up on a mail', processor.markExhausted(id));

  const addAndProcess = async (name: string, opts: TmsMailOptions = {}) => {
    const id = await add(name, opts);
    await processMail(id);
    return id;
  };

  const rowOf = async (id: number): Promise<EmailMessageRow> => {
    const [row] = await testDb.db.select().from(emailMessages).where(eq(emailMessages.id, id));
    return row!;
  };

  /** Codes only, so an assertion may print it: state, reason, lifecycle, id of the head. */
  const resultOf = async (id: number) => {
    const row = await rowOf(id);
    return [row.state, row.reason, row.lifecycle, row.head_email_id];
  };

  const repeatOf = async (id: number) => (await rowOf(id)).parsed?.repeat;
  const contactOf = async (id: number) => (await rowOf(id)).parsed?.enrich?.contact;
  const matchReasonOf = async (id: number) => (await rowOf(id)).parsed?.match?.reason;

  const REPEATED = { repeat: true, same_problem: true };
  const ALONE = { repeat: false, same_problem: null };

  const jobCount = async () =>
    extractRows(await testDb.db.execute(sql`SELECT email_id FROM test_job`)).length;

  /** Everything a run can touch: every mail, the file store, the queue. */
  const captureState = async () => ({
    rows: await testDb.db.select().from(emailMessages).orderBy(asc(emailMessages.id)),
    ...(await captureFakes(testDb.db, store, queue)),
  });

  /** `allowed` names the only things that may differ: mails by id, and reads of the file store. */
  const expectSameState = async (
    before: Awaited<ReturnType<typeof captureState>>,
    allowed: { mails?: number[]; gets?: number } = {},
  ) => {
    const after = await captureState();
    const kept = ({ rows }: typeof before) =>
      rows.filter(({ id }) => !(allowed.mails ?? []).includes(id));
    expectSafe(
      after.rows.length === before.rows.length && isDeepStrictEqual(kept(after), kept(before)),
      'a mail that must stay as it is has changed',
    );
    expectSafe(after.gets - before.gets === (allowed.gets ?? 0), 'wrong number of file reads');
    expectSafe(
      after.puts === before.puts && isDeepStrictEqual(after.files, before.files),
      'the file store has changed',
    );
    expectSafe(
      isDeepStrictEqual([after.queued, after.jobs], [before.queued, before.jobs]),
      'a job was created or removed',
    );
  };

  const expectNoEffect = async (
    act: () => Promise<unknown>,
    allowed?: Parameters<typeof expectSameState>[1],
  ) => {
    const before = await captureState();
    await act();
    await expectSameState(before, allowed);
  };

  const reprocess = (range: Partial<Parameters<EmailProcessService['reprocess']>[0]> = {}) =>
    awaitSensitiveDb(
      'queue mails again',
      processor.reprocess({ templateId: template.id, ...EVERYTHING, ...range }),
    );

  /** Queues the mails again and processes each job, like the worker does. */
  const reprocessAll = async () => {
    const already = queue.ids.length;
    const queued = await reprocess();
    const ids = queue.ids.slice(already);
    expect(ids.length).toBe(queued);
    for (const id of ids) {
      await processMail(id);
    }
    return queued;
  };

  describe('T08-04: device match', () => {
    it.each([
      ['no device', () => Promise.resolve(0), 'KHONG_TIM_THAY_THIET_BI'],
      [
        'two devices of one customer',
        async () => {
          await addDevice();
          await addDevice();
        },
        'NHIEU_THIET_BI',
      ],
      [
        'two devices of two customers',
        async () => {
          await addDevice();
          await addDevice({ customer_id: otherCustomerId, branch_id: null });
        },
        'NHIEU_THIET_BI',
      ],
      [
        'one device of another customer',
        () => addDevice({ customer_id: otherCustomerId, branch_id: null }),
        'KHAC_KHACH_HANG',
      ],
    ])('%s', async (_name, prepare, reason) => {
      await prepare();
      const id = await addAndProcess('m1');
      expect(await resultOf(id)).toEqual(['HANG_DOI_TAY', reason, 'TAO_MOI', id]);
      expect(await matchReasonOf(id)).toBe(reason);
      const { equipment_id, parsed } = await rowOf(id);
      expect(equipment_id).toBe(null);
      expect(parsed?.enrich === null).toBe(true);
      expect(parsed?.warning_flags).toEqual([]);
    });

    it('one device of the customer', async () => {
      const deviceId = await addDevice();
      const id = await addAndProcess('m1');
      expect(await resultOf(id)).toEqual(['DA_PHAN_TICH', null, 'TAO_MOI', id]);
      const { equipment_id, parsed } = await rowOf(id);
      expect(equipment_id).toBe(deviceId);
      expect(parsed?.match).toEqual({ result: 'TIM_THAY', no_type: 2, reason: null });
      const { contact, ...enrich } = parsed!.enrich!;
      expect(enrich).toEqual({
        equipment_id: deviceId,
        station_id: stationId,
        branch_id: branchId,
        equipment_type: MODEL,
        equipment_line: 'VTM',
        sla_level_id: slaLevelId,
      });
      expectSafe(
        isDeepStrictEqual(contact, MAIL_CONTACT),
        'T08-04: the contact must come from the mail',
      );
      expect(parsed?.warning_flags).toEqual([]);
    });
  });

  it.each([
    ['(a) Close received later', '11:00', 'DONG_TMS', false],
    ['(b) Close received earlier', '09:00', 'TMS_KHONG_KHOP', true],
  ])('T08-05: %s, processed first', async (_name, closeTime, lifecycle, afterClose) => {
    await addDevice();
    const assigned = await add('assigned', { receivedAt: at('10:00') });
    const close = await add('close', { step: 'Close', receivedAt: at(closeTime) });
    await processMail(close);
    expect(await resultOf(close)).toEqual(['DA_PHAN_TICH', null, 'TMS_KHONG_KHOP', null]);
    await processMail(assigned);
    expect(await resultOf(assigned)).toEqual(['DA_PHAN_TICH', null, 'TAO_MOI', assigned]);
    expect(await resultOf(close)).toEqual(['DA_PHAN_TICH', null, lifecycle, assigned]);
    expect((await rowOf(assigned)).parsed?.after_close).toBe(afterClose);
  });

  it.runIf(HAS_POSTGRES)(
    'PostgreSQL, T08-06: two equal assignments at the same time: one TAO_MOI, one BO_TRUNG',
    async () => {
      await addDevice();
      const early = await add('early', { receivedAt: at('10:00') });
      const late = await add('late', { receivedAt: at('10:01') });
      await raceBlockerThenWaiterOnAdvisoryLock(
        { db: testDb.db, lockKey: [ADVISORY_LOCKS.M5_EMAIL_CUSTOMER_NS, customerId] },
        () => processMail(late),
        () => processMail(early),
      );
      expect(await resultOf(early)).toEqual(['DA_PHAN_TICH', null, 'TAO_MOI', early]);
      expect(await resultOf(late)).toEqual(['DA_PHAN_TICH', null, 'BO_TRUNG', early]);
    },
  );

  it('T08-07: the device is added later; only the first mail is processed again', async () => {
    const first = await addAndProcess('first', { receivedAt: at('10:00') });
    const resent = await addAndProcess('resent', { receivedAt: at('10:05') });
    const arrived = await addAndProcess('arrived', { step: 'Arrived', receivedAt: at('10:10') });
    expect(await resultOf(first)).toEqual([
      'HANG_DOI_TAY',
      'KHONG_TIM_THAY_THIET_BI',
      'TAO_MOI',
      first,
    ]);
    expect(await resultOf(resent)).toEqual(['DA_PHAN_TICH', null, 'GAN_CHO', first]);
    expect(await resultOf(arrived)).toEqual(['DA_PHAN_TICH', null, 'GAN_CHO', first]);

    const deviceId = await addDevice();
    await processMail(first);
    expect(await resultOf(first)).toEqual(['DA_PHAN_TICH', null, 'TAO_MOI', first]);
    expect(await resultOf(resent)).toEqual(['DA_PHAN_TICH', null, 'BO_TRUNG', first]);
    expect(await resultOf(arrived)).toEqual(['DA_PHAN_TICH', null, 'TMS_ARRIVED', first]);
    const again = await rowOf(resent);
    expect(again.equipment_id).toBe(deviceId);
    expect(again.parsed?.enrich?.equipment_id).toBe(deviceId);
    expect(again.parsed?.match?.reason).toBe(null);
  });

  it('T08-08: the same code at two customers gives two incidents', async () => {
    const otherSender = testSender('other');
    await createTemplate('other', otherSender, otherCustomerId);
    await addDevice();
    await addDevice({
      terminal_no: SECOND_TERMINAL,
      customer_id: otherCustomerId,
      branch_id: null,
    });
    const mine = await addAndProcess('mine', { receivedAt: at('10:00') });
    const theirs = await addAndProcess('theirs', {
      from: otherSender,
      terminal: SECOND_TERMINAL,
      receivedAt: at('10:05'),
    });
    expect(await resultOf(mine)).toEqual(['DA_PHAN_TICH', null, 'TAO_MOI', mine]);
    expect(await resultOf(theirs)).toEqual(['DA_PHAN_TICH', null, 'TAO_MOI', theirs]);
  });

  describe('T08-09: warning flags and the contact from the directory', () => {
    const NO_CONTACT = { contacts: CONTACT_LINES.none };
    const BARE = { equipment_status: 'RETIRED', sla_level_id: null, branch_id: null };

    const addPerson = async (
      deviceId: number,
      values: Pick<typeof contacts.$inferInsert, 'name' | 'mobile_phone'> &
        Partial<typeof contacts.$inferInsert>,
      db: Db = testDb.db,
    ) => {
      const [person] = await awaitSensitiveDb(
        'insert a contact',
        db
          .insert(contacts)
          .values({ customer_id: customerId, gender: 'MALE', ...values })
          .returning({ id: contacts.id }),
      );
      await db.insert(equipmentContacts).values({ equipment_id: deviceId, contact_id: person!.id });
    };

    it('(a) the second person has only an office phone', async () => {
      const deviceId = await addDevice(BARE);
      await addPerson(deviceId, PEOPLE.withoutPhone);
      await addPerson(deviceId, PEOPLE.officeOnly);
      await addPerson(deviceId, PEOPLE.mobile);
      const id = await addAndProcess('m1', NO_CONTACT);
      expect(await resultOf(id)).toEqual(['DA_PHAN_TICH', null, 'TAO_MOI', id]);
      const { parsed } = await rowOf(id);
      expect(parsed?.match?.result).toBe('KHONG_CON_SU_DUNG');
      expect(parsed?.warning_flags).toEqual([
        'MAY_KHONG_CON_SU_DUNG',
        'THIEU_MUC_SLA',
        'THIEU_CHI_NHANH',
      ]);
      expectSafe(
        isDeepStrictEqual(parsed?.enrich?.contact, DIRECTORY_CONTACTS.officeOnly),
        'T08-09: the contact must be the second person',
      );
    });

    it('(b) the directory is empty', async () => {
      await addDevice(BARE);
      const id = await addAndProcess('m1', NO_CONTACT);
      expect(await resultOf(id)).toEqual(['DA_PHAN_TICH', null, 'TAO_MOI', id]);
      const { parsed } = await rowOf(id);
      expect(parsed?.enrich?.contact === null).toBe(true);
      expect(parsed?.warning_flags).toEqual([
        'MAY_KHONG_CON_SU_DUNG',
        'THIEU_LIEN_HE',
        'THIEU_MUC_SLA',
        'THIEU_CHI_NHANH',
      ]);
    });

    it('mobile, then office, then home phone of the person with the lowest id', async () => {
      const deviceId = await addDevice();
      await addPerson(deviceId, PEOPLE.officeAndHome);
      await addPerson(deviceId, PEOPLE.mobile);
      const id = await addAndProcess('m1', NO_CONTACT);
      expectSafe(
        isDeepStrictEqual(await contactOf(id), DIRECTORY_CONTACTS.officeAndHome),
        'T08-09: the office phone comes before the home phone',
      );
    });

    it('a leading apostrophe and outer spaces are removed from the name, not from raw', async () => {
      const deviceId = await addDevice();
      const fromMail = await addAndProcess('m1', { inc: INC_A, contacts: CONTACT_LINES.quoted });
      expectSafe(
        isDeepStrictEqual(await contactOf(fromMail), MAIL_CONTACT),
        'the name from the mail must be normalized',
      );
      const raw = (await rowOf(fromMail)).parsed?.contacts[0]?.raw;
      expectSafe(raw === CONTACT_LINES.quoted[0]?.trim(), 'raw must stay as it was sent');

      const unnamed = await addAndProcess('m2', { inc: INC_B, contacts: CONTACT_LINES.unnamed });
      expectSafe(
        isDeepStrictEqual(await contactOf(unnamed), UNNAMED_CONTACT),
        'a name that is only an apostrophe must be empty',
      );

      await addPerson(deviceId, PEOPLE.quoted);
      const fromDirectory = await addAndProcess('m3', { inc: INC_C, ...NO_CONTACT });
      expectSafe(
        isDeepStrictEqual(await contactOf(fromDirectory), DIRECTORY_CONTACTS.quoted),
        'the name from the directory must be normalized',
      );
    });

    it('the device moves to another customer between the two reads: none of their contacts', async () => {
      const deviceId = await addDevice();
      const devices = moduleRef.get(EquipmentService, { strict: false });
      const getSystemProfile = devices.getSystemProfile.bind(devices);
      let reads = 0;
      vi.spyOn(devices, 'getSystemProfile').mockImplementation(async (id, tx) => {
        // PostgreSQL: another connection commits. PGlite has one connection, so write in this one.
        const move = async (db: Db) => {
          await db
            .update(equipment)
            .set({ customer_id: otherCustomerId, branch_id: null })
            .where(eq(equipment.id, deviceId));
          await addPerson(deviceId, { ...PEOPLE.mobile, customer_id: otherCustomerId }, db);
        };
        await (HAS_POSTGRES ? testDb.db.transaction(move) : move(tx));
        const profile = await getSystemProfile(id, tx);
        reads = profile.contacts.length;
        return profile;
      });
      const id = await addAndProcess('m1', NO_CONTACT);
      expect(reads).toBe(1);
      expectSafe((await contactOf(id)) === null, 'a contact of another customer was stored');
      const { parsed } = await rowOf(id);
      expect(parsed?.enrich?.equipment_id).toBe(deviceId);
      expect(parsed?.warning_flags).toEqual(['THIEU_LIEN_HE']);
    });
  });

  describe('T08-10: the template is OFF', () => {
    const turnOnAndReprocess = async (id: number) => {
      store.failing = false;
      store.duringGet = null;
      await templates.setMode(SYSTEM, template.id, 'CHAY_THU');
      expect(await reprocessAll()).toBe(1);
      expect(await resultOf(id)).toEqual(['DA_PHAN_TICH', null, 'TAO_MOI', id]);
    };

    it('(a) before the job runs: no read, no failure, also when the queue gives up', async () => {
      await addDevice();
      const id = await add('m1');
      await templates.setMode(SYSTEM, template.id, 'OFF');
      store.failing = true;
      await expectNoEffect(async () => {
        await processMail(id);
        await markExhausted(id);
        expect(await reprocess()).toBe(0);
      });
      const row = await rowOf(id);
      expect([row.state, row.retry_count, row.last_error]).toEqual(['MOI', 0, null]);
      await turnOnAndReprocess(id);
    });

    it('(b) between the analysis and the lock', async () => {
      await addDevice();
      const id = await add('m1');
      // Without a new version, so that only the check of the mode can stop the run.
      store.duringGet = () => setModeOnly('OFF');
      await expectNoEffect(() => processMail(id), { gets: 1 });
      expect((await rowOf(id)).state).toBe('MOI');
      await turnOnAndReprocess(id);
    });

    it('(c) while markExhausted waits for the lock', async () => {
      const id = await add('m1');
      const getById = templates.getById.bind(templates);
      vi.spyOn(templates, 'getById').mockImplementationOnce(async (templateId, tx) => {
        const found = await getById(templateId, tx);
        await setModeOnly('OFF');
        return found;
      });
      await expectNoEffect(() => markExhausted(id));
      expect((await rowOf(id)).state).toBe('MOI');
    });
  });

  it('T08-11: a mail that fails DMARC does not touch the incident', async () => {
    await addDevice();
    const assigned = await addAndProcess('assigned', { receivedAt: at('10:00') });
    await addAndProcess('arrived', { step: 'Arrived', receivedAt: at('10:30') });
    // Received first, so it would become the head of the incident.
    const forged = await add('forged', { dmarc: 'fail', receivedAt: at('09:00') });
    await expectNoEffect(() => processMail(forged), { mails: [forged], gets: 1 });
    expect(await resultOf(forged)).toEqual(['HANG_DOI_TAY', 'XAC_THUC_THAT_BAI', null, null]);
    const row = await rowOf(forged);
    expect(row.parsed !== null && row.reference_no !== null).toBe(true);
    // Also when the incident is computed again later.
    await expectNoEffect(() => processMail(assigned), { mails: [assigned], gets: 1 });
    expect(await resultOf(assigned)).toEqual(['DA_PHAN_TICH', null, 'TAO_MOI', assigned]);
  });

  describe('T08-12: repeat warning', () => {
    const early = { inc: INC_A, receivedAt: at('10:00'), start: '08-Dec-2026 09:00:00' };
    const later = (start: string) => ({ inc: INC_B, receivedAt: at('11:00'), start });

    const processLaterFirst = async (start: string) => {
      const second = await add('second', later(start));
      const first = await add('first', early);
      await processMail(second);
      await processMail(first);
      return { first, second };
    };

    it.each([
      ['23 hours', '09-Dec-2026 08:00:00', REPEATED],
      ['exactly 24 hours', '09-Dec-2026 09:00:00', REPEATED],
      ['25 hours', '09-Dec-2026 10:00:00', ALONE],
    ])('%s apart, the later mail processed first', async (_name, start, repeat) => {
      await addDevice();
      const { first, second } = await processLaterFirst(start);
      expect(await repeatOf(first)).toEqual(ALONE);
      expect(await repeatOf(second)).toEqual(repeat);
    });

    it('another first line of Problem', async () => {
      await addDevice();
      await addAndProcess('first', early);
      const second = await addAndProcess('second', {
        ...later('09-Dec-2026 08:00:00'),
        problem: OTHER_PROBLEM,
      });
      expect(await repeatOf(second)).toEqual({ repeat: true, same_problem: false });
    });

    it('the same Terminal No. on two devices', async () => {
      const oldDevice = await addDevice();
      const first = await addAndProcess('first', early);
      await testDb.db
        .update(equipment)
        .set({ terminal_no: RENAMED_TERMINAL })
        .where(eq(equipment.id, oldDevice));
      const newDevice = await addDevice();
      const second = await addAndProcess('second', later('09-Dec-2026 08:00:00'));
      expect((await rowOf(first)).equipment_id).toBe(oldDevice);
      expect((await rowOf(second)).equipment_id).toBe(newDevice);
      expect(await repeatOf(second)).toEqual(ALONE);
    });

    it('25 hours apart, then the window grows to 48 hours', async () => {
      await addDevice();
      const { first, second } = await processLaterFirst('09-Dec-2026 10:00:00');
      expect(await repeatOf(second)).toEqual(ALONE);
      await editTemplate({ options: { require_dmarc_pass: true, repeat_window_hours: 48 } });
      expect(await reprocessAll()).toBe(2);
      expect(await repeatOf(first)).toEqual(ALONE);
      expect(await repeatOf(second)).toEqual(REPEATED);
    });

    it('a mail one window away still compares with mails beyond the change', async () => {
      await addDevice();
      const gone = await addAndProcess('gone', { ...early, start: '06-Dec-2026 09:00:00' });
      await addAndProcess('beyond', {
        inc: INC_C,
        receivedAt: at('10:30'),
        start: '08-Dec-2026 01:00:00',
      });
      const second = await addAndProcess('second', later('07-Dec-2026 09:00:00'));
      expect(await repeatOf(second)).toEqual(REPEATED);
      await editTemplate({ condition: tmsTemplateDefinition([testSender('new')]).condition });
      await processMail(gone);
      expect((await rowOf(gone)).state).toBe('BO_QUA');
      expect(await repeatOf(second)).toEqual(REPEATED);
    });

    describe('two templates of one customer, 25 hours apart: each mail uses its own window', () => {
      const secondSender = testSender('second.tms');

      it.each([
        [24, 48, 'A B', REPEATED],
        [24, 48, 'B A', REPEATED],
        [24, 48, 'B A B', REPEATED],
        [48, 24, 'A B', ALONE],
        [48, 24, 'B A', ALONE],
        [48, 24, 'A B A', ALONE],
      ])('A %i hours, B %i hours, order %s', async (hoursA, hoursB, order, repeat) => {
        await addDevice();
        const second = await createTemplate('second', secondSender, customerId);
        const windowOf = (hours: number) => ({
          options: { require_dmarc_pass: true, repeat_window_hours: hours },
        });
        await editTemplate(windowOf(hoursA));
        await editTemplate(windowOf(hoursB), second.id);
        const ids: Record<string, number> = {
          A: await add('A', early),
          B: await add('B', { ...later('09-Dec-2026 10:00:00'), from: secondSender }),
        };
        for (const name of order.split(' ')) {
          await processMail(ids[name]!);
        }
        expect(await repeatOf(ids['A']!)).toEqual(ALONE);
        expect(await repeatOf(ids['B']!)).toEqual(repeat);

        // A leaves, 25 hours from B: outside the window of A itself when that is 24 hours.
        await editTemplate({ condition: tmsTemplateDefinition([testSender('new')]).condition });
        await processMail(ids['A']!);
        expect((await rowOf(ids['A']!)).state).toBe('BO_QUA');
        expect(await repeatOf(ids['B']!)).toEqual(ALONE);
      });
    });

    it('mails received at the same time are ordered by id in JavaScript', async () => {
      await addDevice();
      const upper = await addAndProcess('B', { inc: INC_A, receivedAt: at('10:00') });
      const lower = await addAndProcess('a', { inc: INC_B, receivedAt: at('10:00') });
      expect(await repeatOf(upper)).toEqual(ALONE);
      expect(await repeatOf(lower)).toEqual(REPEATED);
    });
  });

  it('T08-13: the file cannot be read, then the queue gives up', async () => {
    const id = await add('m1');
    store.failing = true;
    expect(await errorCodeOf(() => processor.process(id))).toBe('EML_READ_FAILED');
    let row = await rowOf(id);
    expect([row.state, row.retry_count, row.last_error]).toEqual(['MOI', 1, 'EML_READ_FAILED']);
    expect(row.processed_at).toBe(null);

    expectSafe(unexpectedLogLines(logged) === 0, 'T08-13: the log may hold only ids and codes');
    logged = '';
    await markExhausted(id);
    expectSafe(logged === '', 'T08-13: giving up on a mail logs nothing');
    row = await rowOf(id);
    expect([row.state, row.reason]).toEqual(['HANG_DOI_TAY', 'LOI_HE_THONG']);
    expect([row.retry_count, row.last_error]).toEqual([1, 'EML_READ_FAILED']);
    expect(row.processed_at !== null).toBe(true);

    store.failing = false;
    await addDevice();
    await processMail(id);
    row = await rowOf(id);
    expect([row.state, row.reason, row.last_error]).toEqual(['DA_PHAN_TICH', null, null]);
    expect(row.retry_count).toBe(1);
  });

  it('#275: the file is gone: the queue sees the same code as for any file it cannot read', async () => {
    const id = await add('m1');
    store.stored.clear();
    expect(await errorCodeOf(() => processor.process(id))).toBe('EML_READ_FAILED');
    const row = await rowOf(id);
    expect([row.state, row.retry_count, row.last_error]).toEqual(['MOI', 1, 'EML_READ_FAILED']);
    expectSafe(
      logged.includes(`(email_message.id=${id}, code=EML_READ_FAILED, sqlstate=UNKNOWN)`),
      'the log must hold the same code',
    );
  });

  it('#240: a mail with too many parts goes to a person', async () => {
    const id = await add('m1', { body: TOO_MANY_PARTS });
    expect(await errorCodeOf(() => processor.process(id))).toBe('EML_READ_FAILED');
    let row = await rowOf(id);
    expect([row.state, row.retry_count]).toEqual(['MOI', 1]);
    await markExhausted(id);
    row = await rowOf(id);
    expect([row.state, row.reason]).toEqual(['HANG_DOI_TAY', 'LOI_HE_THONG']);
    expect(row.last_error).toBe('EML_READ_FAILED');
  });

  it.each([
    ['of exactly the size limit is read', 0, 'no error', 'HANG_DOI_TAY'],
    ['over the size limit cannot be read', 1, 'EML_READ_FAILED', 'MOI'],
  ])('a file %s', async (_name, over, code, state) => {
    const id = await add('m1');
    const file = store.stored.get((await rowOf(id)).eml_path!)!;
    // Only says that it is large: 50 000 000 bytes, and 29 that the encryption adds.
    Object.defineProperty(file, 'byteLength', { value: 50_000_029 + over });
    expect(await errorCodeOf(() => processor.process(id))).toBe(code);
    const row = await rowOf(id);
    expect([row.state, row.retry_count, row.last_error]).toEqual([
      state,
      over,
      over === 0 ? null : code,
    ]);
  });

  /** The same mail with a file attached. */
  const withAttachment = (raw: Buffer): Buffer => {
    const type = 'Content-Type: text/html; charset=utf-8\r\n\r\n';
    const [headers, html] = raw.toString('utf8').split(type);
    const parts = [
      `${type}${html}`,
      'Content-Type: application/pdf\r\nContent-Disposition: attachment; filename=a.pdf\r\n\r\nfile',
    ];
    return Buffer.from(
      `${headers}Content-Type: multipart/mixed; boundary=b\r\n\r\n` +
        `${parts.map((part) => `--b\r\n${part}\r\n`).join('')}--b--\r\n`,
    );
  };

  it.each([
    ['analysed', {}, 'DA_PHAN_TICH', false],
    ['analysed, with a file', {}, 'DA_PHAN_TICH', true],
    ['skipped by the filter', { subject: 'Re: KPSC' }, 'BO_QUA', false],
    ['skipped by the filter, with a file', { subject: 'Re: KPSC' }, 'BO_QUA', true],
  ])(
    'a mail that could not be read at first gets has_attachment: %s',
    async (_name, opts, state, hasFile) => {
      await addDevice();
      const id = await add('m1', { body: TOO_MANY_PARTS });
      const { eml_path: key, has_attachment: before } = await rowOf(id);
      expect(before).toBe(null);
      // The same file, now readable.
      const raw = await tmsMailOf('gm-m1', opts).fetchRaw();
      store.stored.set(key!, hasFile ? withAttachment(raw) : raw);
      await processMail(id);
      const row = await rowOf(id);
      expect([row.state, row.has_attachment]).toEqual([state, hasFile]);
    },
  );

  it('T08-14: markExhausted keeps a mail that has a result', async () => {
    await addDevice();
    const id = await addAndProcess('m1');
    expect((await rowOf(id)).state).toBe('DA_PHAN_TICH');
    await expectNoEffect(() => markExhausted(id));
  });

  describe('#228 T01-07: first_processed_at', () => {
    const FIRST = new Date('2026-12-09T04:00:00Z');
    const LATER = new Date('2026-12-09T05:00:00Z');
    const timesOf = async (id: number) => {
      const row = await rowOf(id);
      return [row.first_processed_at, row.processed_at];
    };

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'], now: FIRST });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('keeps the first time when the mail is processed again', async () => {
      const id = await add('m1');
      expect(await timesOf(id)).toEqual([null, null]);
      await processMail(id);
      expect(await timesOf(id)).toEqual([FIRST, FIRST]);
      vi.setSystemTime(LATER);
      await processMail(id);
      expect(await timesOf(id)).toEqual([FIRST, LATER]);
    });

    it('is set when the queue gives up, and kept when the mail is processed later', async () => {
      const id = await add('m1');
      await markExhausted(id);
      expect(await timesOf(id)).toEqual([FIRST, FIRST]);
      vi.setSystemTime(LATER);
      await processMail(id);
      expect(await timesOf(id)).toEqual([FIRST, LATER]);
    });

    it('is kept when the queue gives up on a mail that had a result', async () => {
      const id = await add('m1');
      await awaitSensitiveDb(
        'set the first time of a mail',
        testDb.db
          .update(emailMessages)
          .set({ first_processed_at: FIRST })
          .where(eq(emailMessages.id, id)),
      );
      vi.setSystemTime(LATER);
      await markExhausted(id);
      expect(await timesOf(id)).toEqual([FIRST, LATER]);
    });
  });

  describe('T08-15: errors and logs hold only codes and ids', () => {
    const expectCleanLog = (id: number | null, code: string) => {
      expectSafe(
        logged.includes(id === null ? `(code=${code}` : `email_message.id=${id}, code=${code}`),
        'T08-15: the log must hold the id and the code',
      );
      expectSafe(unexpectedLogLines(logged) === 0, 'T08-15: the log leaks details');
    };

    /** The database error quotes the subject, like the parameters Drizzle adds to it. */
    const failUpdate = async <T>(when: string, run: () => Promise<T>): Promise<T> => {
      await testDb.owner!.db.execute(sql`
        CREATE OR REPLACE FUNCTION force_update_failure() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'forced % %', NEW.sender, NEW.subject; END $$
      `);
      await testDb.owner!.db.execute(
        sql.raw(`CREATE TRIGGER "force_update_failure" BEFORE UPDATE ON "email_message"
          FOR EACH ROW WHEN (${when}) EXECUTE FUNCTION force_update_failure()`),
      );
      try {
        return await run();
      } finally {
        await testDb.owner!.db.execute(sql`DROP TRIGGER "force_update_failure" ON "email_message"`);
      }
    };

    const withoutTable = async <T>(table: string, run: () => Promise<T>): Promise<T> => {
      await testDb.owner!.db.execute(sql.raw(`ALTER TABLE "${table}" RENAME TO "table_away"`));
      try {
        return await run();
      } finally {
        await testDb.owner!.db.execute(sql.raw(`ALTER TABLE "table_away" RENAME TO "${table}"`));
      }
    };

    const failuresOf = async (id: number) => {
      const row = await rowOf(id);
      return [row.state, row.retry_count, row.last_error];
    };

    it('the file cannot be read', async () => {
      const id = await add('m1');
      store.failing = true;
      expect(await errorCodeOf(() => processor.process(id))).toBe('EML_READ_FAILED');
      expectCleanLog(id, 'EML_READ_FAILED');
    });

    it('a copy with the same Message-ID (TRUNG_RFC)', async () => {
      const id = await add('m1', { messageId: SHARED_MESSAGE_ID });
      const copy = tmsMailOf('gm-m2', { messageId: SHARED_MESSAGE_ID });
      const { outcome } = await awaitSensitiveDb('ingest a copy', ingest.ingest(copy));
      expect(outcome).toBe('TRUNG_RFC');
      expectSafe(
        logged.includes(`email_message.id=${id})`) && unexpectedLogLines(logged) === 0,
        'T08-15: the log must hold only the id of the stored mail',
      );
    });

    it('the parser throws an error that quotes the mail', async () => {
      const id = await add('m1');
      parser.change = (fields) => {
        throw new Error(`cannot parse ${fields.referenceNo} of ${TMS_SENDER}`);
      };
      expect(await errorCodeOf(() => processor.process(id))).toBe('PARSE_FAILED');
      expectCleanLog(id, 'PARSE_FAILED');
      expect(await failuresOf(id)).toEqual(['MOI', 1, 'PARSE_FAILED']);
    });

    it('step 1: the template cannot be read', async () => {
      const id = await add('m1');
      const code = await withoutTable('email_template', () =>
        errorCodeOf(() => processor.process(id)),
      );
      expect(code).toBe('PROCESS_FAILED');
      expectCleanLog(id, 'PROCESS_FAILED');
      expectSafe(logged.includes('sqlstate=42P01)'), 'T08-15: the log must hold the SQLSTATE');
      expect(await failuresOf(id)).toEqual(['MOI', 1, 'PROCESS_FAILED']);
    });

    it('step 1: the mail cannot be read, and neither can the failure be written', async () => {
      const id = await add('m1');
      const code = await withoutTable('email_message', () =>
        errorCodeOf(() => processor.process(id)),
      );
      expect(code).toBe('PROCESS_FAILED');
      expectCleanLog(id, 'PROCESS_FAILED');
      expect(await failuresOf(id)).toEqual(['MOI', 0, null]);
    });

    it('step 5: the result cannot be written', async () => {
      const id = await add('m1');
      const code = await failUpdate('NEW.processed_at IS NOT NULL', () =>
        errorCodeOf(() => processor.process(id)),
      );
      expect(code).toBe('PROCESS_FAILED');
      expectCleanLog(id, 'PROCESS_FAILED');
      expect(await failuresOf(id)).toEqual(['MOI', 1, 'PROCESS_FAILED']);
      expect((await rowOf(id)).parsed === null).toBe(true);
    });

    it('the failure cannot be written', async () => {
      const id = await add('m1');
      store.failing = true;
      const code = await failUpdate('NEW.retry_count > OLD.retry_count', () =>
        errorCodeOf(() => processor.process(id)),
      );
      expect(code).toBe('EML_READ_FAILED');
      expectCleanLog(id, 'EML_READ_FAILED');
      expect(await failuresOf(id)).toEqual(['MOI', 0, null]);
    });

    it('markExhausted cannot write', async () => {
      const id = await add('m1');
      const code = await failUpdate(`NEW.state = 'HANG_DOI_TAY'`, () =>
        errorCodeOf(() => processor.markExhausted(id)),
      );
      expect(code).toBe('PROCESS_FAILED');
      expectCleanLog(id, 'PROCESS_FAILED');
      expect(await failuresOf(id)).toEqual(['MOI', 1, 'PROCESS_FAILED']);
    });

    it('reprocess cannot create a job', async () => {
      await add('m1');
      queue.error = new Error(`cannot enqueue for ${TMS_SENDER}`);
      const range = { templateId: template.id, ...EVERYTHING };
      expect(await errorCodeOf(() => processor.reprocess(range))).toBe('PROCESS_FAILED');
      expectCleanLog(null, 'PROCESS_FAILED');
      expect(await jobCount()).toBe(1);
    });
  });

  describe('T08-16: the template changes between the analysis and the lock', () => {
    it('the result follows the new template', async () => {
      await addDevice();
      const definition = tmsTemplateDefinition();
      const { address } = definition.fields;
      await editTemplate({
        fields: { ...definition.fields, address: { ...address, column: 'Old name' } },
      });
      const id = await add('m1');
      store.duringGet = async () => {
        store.duringGet = null;
        await editTemplate({ fields: definition.fields });
      };
      await processMail(id);
      expect(await resultOf(id)).toEqual(['DA_PHAN_TICH', null, 'TAO_MOI', id]);
      expect((await rowOf(id)).template_version).toBe(template.version + 2);
      expect(store.gets).toBe(2);
    });

    it('a template that keeps changing fails the run after three restarts', async () => {
      const id = await add('m1');
      store.duringGet = () => editTemplate({});
      expect(await errorCodeOf(() => processor.process(id))).toBe('PROCESS_FAILED');
      expect(store.gets).toBe(4);
      const row = await rowOf(id);
      expect([row.state, row.retry_count, row.last_error]).toEqual(['MOI', 1, 'PROCESS_FAILED']);
    });
  });

  it('T08-17: the sender leaves the template, then comes back', async () => {
    await addDevice();
    const assigned = await addAndProcess('assigned', { receivedAt: at('10:00') });
    const close = await addAndProcess('close', { step: 'Close', receivedAt: at('11:00') });
    const before = await Promise.all([assigned, close].map(rowOf));
    expect(before.map((row) => row.lifecycle)).toEqual(['TAO_MOI', 'DONG_TMS']);

    await editTemplate({ condition: tmsTemplateDefinition([testSender('new')]).condition });
    await processMail(assigned);
    expect(await resultOf(assigned)).toEqual(['BO_QUA', 'NGUOI_GUI_LA', null, null]);
    const skipped = await rowOf(assigned);
    const cleared = ['parsed', 'reference_no', 'step', 'fault_start_time', 'equipment_id'] as const;
    expect(cleared.filter((column) => skipped[column] !== null)).toEqual([]);
    expect(await resultOf(close)).toEqual(['DA_PHAN_TICH', null, 'TMS_KHONG_KHOP', null]);

    await editTemplate({ condition: tmsTemplateDefinition().condition });
    expect(await reprocessAll()).toBe(2);
    const after = await Promise.all([assigned, close].map(rowOf));
    const result = (row: EmailMessageRow) => ({
      ...row,
      processed_at: null,
      updated_at: null,
      template_version: null,
    });
    expectSafe(
      isDeepStrictEqual(after.map(result), before.map(result)),
      'T08-17: both mails must be as they were',
    );
  });

  // The cell of m1 holds two codes. The first template reads the first one, the edited one the last.
  it.each([
    ['the same device', TERMINAL],
    ['another device', SECOND_TERMINAL],
  ])('a mail moves from incident A to B, where B is on %s', async (_name, terminalB) => {
    await addDevice();
    const deviceB = terminalB === TERMINAL ? null : await addDevice({ terminal_no: terminalB });
    const onB = { terminal: terminalB };
    const codes = `INC${INC_A} INC${INC_B}`;
    const closeB = await add('closeB', { inc: INC_B, step: 'Close', receivedAt: at('09:30') });
    const m1 = await add('m1', { reference: codes, receivedAt: at('10:00') });
    const m2 = await add('m2', { inc: INC_A, receivedAt: at('10:05') });
    const closeA = await add('closeA', { inc: INC_A, step: 'Close', receivedAt: at('10:30') });
    const b1 = await add('b1', { inc: INC_B, receivedAt: at('11:00'), ...onB });
    const witness = await add('witness', { inc: INC_C, receivedAt: at('12:00'), ...onB });
    const all = [closeB, m1, m2, closeA, b1, witness];
    const incidentOf = async (id: number) => {
      const row = await rowOf(id);
      return [row.lifecycle, row.head_email_id, row.parsed?.after_close, row.parsed?.repeat.repeat];
    };

    for (const id of all) {
      await processMail(id);
    }
    expect(await incidentOf(m1)).toEqual(['TAO_MOI', m1, false, false]);
    expect(await incidentOf(m2)).toEqual(['BO_TRUNG', m1, false, false]);
    expect(await incidentOf(closeA)).toEqual(['DONG_TMS', m1, false, false]);
    expect(await incidentOf(closeB)).toEqual(['TMS_KHONG_KHOP', b1, false, false]);
    expect(await incidentOf(b1)).toEqual(['TAO_MOI', b1, true, deviceB === null]);
    expect(await incidentOf(witness)).toEqual(['TAO_MOI', witness, false, true]);

    const { fields } = tmsTemplateDefinition();
    const lastCode = { ...fields.reference_no, regex: '\\b([A-Z]{1,4}\\d{10,16})$' };
    await editTemplate({ fields: { ...fields, reference_no: lastCode } });
    const expectMoved = async () => {
      expect(await incidentOf(m1)).toEqual(['TAO_MOI', m1, true, false]);
      expect(await incidentOf(m2)).toEqual(['TAO_MOI', m2, false, true]);
      expect(await incidentOf(closeA)).toEqual(['DONG_TMS', m2, false, false]);
      expect(await incidentOf(closeB)).toEqual(['TMS_KHONG_KHOP', m1, false, false]);
      expect(await incidentOf(b1)).toEqual(['CAP_NHAT_GUI_LAI', m1, true, false]);
      expect(await incidentOf(witness)).toEqual(['TAO_MOI', witness, false, deviceB === null]);
    };
    await processMail(m1);
    await expectMoved();
    for (const order of [[m1], all, all.toReversed()]) {
      for (const id of order) {
        await processMail(id);
      }
      await expectMoved();
    }
  });

  it.each([
    ['M1, M2', (ids: number[]) => ids],
    ['M2, M1', (ids: number[]) => ids.toReversed()],
  ])('T08-18: DMARC becomes required, processed again as %s', async (_name, reorder) => {
    await addDevice();
    await editTemplate({ options: { require_dmarc_pass: false, repeat_window_hours: 24 } });
    const m1 = await addAndProcess('m1', { dmarc: 'fail', receivedAt: at('10:00') });
    const m2 = await addAndProcess('m2', { step: 'Arrived', receivedAt: at('10:30') });
    expect(await resultOf(m2)).toEqual(['DA_PHAN_TICH', null, 'TMS_ARRIVED', m1]);

    await editTemplate({ options: { require_dmarc_pass: true, repeat_window_hours: 24 } });
    for (const id of reorder([m1, m2])) {
      await processMail(id);
    }
    expect(await resultOf(m1)).toEqual(['HANG_DOI_TAY', 'XAC_THUC_THAT_BAI', null, null]);
    expect(await resultOf(m2)).toEqual(['DA_PHAN_TICH', null, 'TMS_KHONG_KHOP', null]);
  });

  it.each([
    ['the late mail last', ['m1', 'm2', 'm0']],
    ['the order of arrival', ['m0', 'm1', 'm2']],
  ])('T08-19: %s: m1 waits, so m2 is no repeat', async (_name, order) => {
    await addDevice();
    const ids: Record<string, number> = {
      m0: await add('m0', { inc: INC_A, receivedAt: at('10:00'), start: '' }),
      m1: await add('m1', {
        inc: INC_A,
        receivedAt: at('10:05'),
        start: '09-Dec-2026 10:00:00',
      }),
      m2: await add('m2', {
        inc: INC_B,
        receivedAt: at('11:00'),
        start: '09-Dec-2026 11:00:00',
      }),
    };
    for (const name of order) {
      if (name === 'm0' && order[0] !== 'm0') {
        expect(await repeatOf(ids['m2']!)).toEqual(REPEATED);
      }
      await processMail(ids[name]!);
    }
    const { m0, m1, m2 } = ids as Record<'m0' | 'm1' | 'm2', number>;
    expect(await resultOf(m0)).toEqual([
      'HANG_DOI_TAY',
      'THIEU_TRUONG_BAT_BUOC',
      'THIEU_TRUONG_BAT_BUOC',
      m0,
    ]);
    expect(await resultOf(m1)).toEqual(['DA_PHAN_TICH', null, 'GAN_CHO', m0]);
    expect(await resultOf(m2)).toEqual(['DA_PHAN_TICH', null, 'TAO_MOI', m2]);
    expect(await repeatOf(m2)).toEqual(ALONE);
  });

  it('T08-20: a device that matched is kept when its code changes later', async () => {
    const deviceId = await addDevice();
    const assigned = await addAndProcess('assigned', { receivedAt: at('10:00') });
    await testDb.db.update(equipment).set({ terminal_no: RENAMED_TERMINAL });
    const close = await addAndProcess('close', { step: 'Close', receivedAt: at('11:00') });
    expect(await resultOf(assigned)).toEqual(['DA_PHAN_TICH', null, 'TAO_MOI', assigned]);
    expect((await rowOf(assigned)).equipment_id).toBe(deviceId);
    expect(await resultOf(close)).toEqual(['DA_PHAN_TICH', null, 'DONG_TMS', assigned]);
  });

  describe('mails that must not be processed', () => {
    const refuse = (id: number) =>
      awaitSensitiveDb(
        'refuse a mail',
        testDb.db
          .update(emailMessages)
          .set({
            state: 'BO_QUA',
            reason: 'TU_CHOI_THU_CONG',
            ignored_at: new Date(),
            ignored_note: 'Test note',
          })
          .where(eq(emailMessages.id, id)),
      );

    it('T08-21: refused by a person: no job, no change', async () => {
      const id = await add('m1');
      await refuse(id);
      await expectNoEffect(async () => {
        expect(await reprocess()).toBe(0);
        await processMail(id);
        await markExhausted(id);
      });
    });

    it('T08-21: refused between the analysis and the lock', async () => {
      const id = await add('m1');
      const { gets } = store;
      let refused: Awaited<ReturnType<typeof captureState>> | null = null;
      store.duringGet = async () => {
        // Once: a second read must not move the reference state.
        store.duringGet = null;
        await refuse(id);
        refused = await captureState();
      };
      await processMail(id);
      expect(refused !== null).toBe(true);
      expect(store.gets - gets).toBe(1);
      await expectSameState(refused!);
    });

    it.each(['eml_path', 'template_id', 'customer_id'] as const)('without %s', async (column) => {
      const id = await add('m1');
      await testDb.db
        .update(emailMessages)
        .set({ [column]: null })
        .where(eq(emailMessages.id, id));
      await expectNoEffect(async () => {
        await processMail(id);
        await markExhausted(id);
      });
    });

    it('a mail that does not exist', async () => {
      await add('m1');
      await expectNoEffect(async () => {
        await processMail(2_000_000_000);
        await markExhausted(2_000_000_000);
      });
    });
  });

  describe('reprocess', () => {
    it('takes the stored mails of the template in [from, to), in every state with a result', async () => {
      const from = at('10:00');
      const to = at('12:00');
      const inside = [
        await add('from', { receivedAt: from }),
        await add('inside', { receivedAt: at('11:00') }),
        await add('last', { receivedAt: new Date(to.getTime() - 1) }),
        await add('skipped', { receivedAt: at('11:30') }),
      ];
      await add('before', { receivedAt: new Date(from.getTime() - 1) });
      await add('to', { receivedAt: to });
      const noFile = await add('no-file', { receivedAt: at('11:00') });
      const set = (id: number, values: Partial<typeof emailMessages.$inferInsert>) =>
        testDb.db.update(emailMessages).set(values).where(eq(emailMessages.id, id));
      await set(noFile, { eml_path: null });
      await set(inside[1]!, { state: 'DA_PHAN_TICH' });
      await set(inside[2]!, { state: 'HANG_DOI_TAY', reason: 'LOI_HE_THONG' });
      await set(inside[3]!, { state: 'BO_QUA', reason: 'NGUOI_GUI_LA' });
      const other = await createTemplate('other', testSender('other'), otherCustomerId);
      await add('other', { from: testSender('other'), receivedAt: at('11:00') });

      queue = new MemoryQueue(testDb.db);
      expect(await reprocess({ from, to })).toBe(4);
      expect(queue.ids).toEqual(inside);
      expect(await reprocess({ templateId: other.id, from, to })).toBe(1);
      expect(await reprocess({ templateId: 2_000_000_000, from, to })).toBe(0);
    });

    const addStored = (length: number) =>
      testDb.db.insert(emailMessages).values(
        Array.from({ length }, (_unused, i) => ({
          gmail_message_id: `gm-bulk-${i}`,
          sender: '',
          subject: '',
          received_at: RECEIVED_AT,
          eml_path: emlKeyOf(`gm-bulk-${i}`, RECEIVED_AT),
          customer_id: customerId,
          template_id: template.id,
        })),
      );

    it('stops when the template turns OFF between two batches', async () => {
      await addStored(500);
      const { db } = testDb;
      const transaction = db.transaction.bind(db);
      let late = 0;
      const spy = vi.spyOn(db, 'transaction').mockImplementation(async (...args) => {
        spy.mockRestore();
        const result = await transaction(...args);
        await templates.setMode(SYSTEM, template.id, 'OFF');
        late = await add('late');
        return result;
      });
      expect(await reprocess()).toBe(500);
      expect(late > 0).toBe(true);
      expect([queue.ids.length, new Set(queue.ids).size, await jobCount()]).toEqual([
        500, 500, 500,
      ]);
      expect(queue.ids.includes(late)).toBe(false);
      expect((await rowOf(late)).state).toBe('MOI');
    });

    it.runIf(HAS_POSTGRES)(
      'PostgreSQL: the template turns OFF while a batch waits for the lock: no job',
      async () => {
        await addStored(3);
        const { waiterResult } = await raceBlockerThenWaiterOnAdvisoryLock<unknown, number>(
          { db: testDb.db, lockKey: [ADVISORY_LOCKS.M5_EMAIL_CUSTOMER_NS, customerId] },
          () => templates.setMode(SYSTEM, template.id, 'OFF'),
          () => reprocess(),
        );
        expect(waiterResult).toBe(0);
        expect([queue.ids.length, await jobCount()]).toEqual([0, 0]);
      },
    );

    it('queues 500 mails per transaction', async () => {
      await addStored(1001);
      const stored = await testDb.db
        .select({ id: emailMessages.id })
        .from(emailMessages)
        .orderBy(asc(emailMessages.id));
      const range = { templateId: template.id, ...EVERYTHING };
      expect(await reprocess()).toBe(1001);
      expect(queue.ids).toEqual(stored.map(({ id }) => id));

      await testDb.db.execute(sql`DELETE FROM test_job`);
      queue = new MemoryQueue(testDb.db);
      queue.duringEnqueue = () => {
        queue.error = queue.ids.length === 700 ? new Error('queue') : null;
        return Promise.resolve();
      };
      expect(await errorCodeOf(() => processor.reprocess(range))).toBe('PROCESS_FAILED');
      expect(await jobCount()).toBe(500);
    });
  });

  describe('text and dates that PostgreSQL cannot store', () => {
    it('a NUL and a lone surrogate are cleaned everywhere in parsed', async () => {
      await addDevice();
      parser.change = (fields) => ({
        ...fields,
        address: ODD_TEXT.address,
        problemLines: [ODD_TEXT.problem],
        contactLines: fields.contactLines.map((line) => ({ ...line, name: ODD_TEXT.name })),
        events: [[[ODD_TEXT.cell]]],
      });
      const id = await addAndProcess('m1');
      expect(await resultOf(id)).toEqual(['DA_PHAN_TICH', null, 'TAO_MOI', id]);
      const { parsed } = await rowOf(id);
      expectSafe(
        isDeepStrictEqual(
          [
            parsed?.address,
            parsed?.problem_lines,
            parsed?.fault_description,
            parsed?.contacts[0]?.name,
            parsed?.enrich?.contact?.name,
            parsed?.events,
          ],
          [
            CLEAN_TEXT.address,
            [CLEAN_TEXT.problem],
            CLEAN_TEXT.problem,
            CLEAN_TEXT.name,
            CLEAN_TEXT.name,
            [[[CLEAN_TEXT.cell]]],
          ],
        ),
        'every string must be cleaned',
      );
    });

    it('a Start Date before the year 1 counts as missing', async () => {
      await addDevice();
      parser.change = (fields) => ({ ...fields, faultStartTime: '0001-01-01T00:00:00+07:00' });
      const id = await addAndProcess('m1');
      expect(await resultOf(id)).toEqual([
        'HANG_DOI_TAY',
        'THIEU_TRUONG_BAT_BUOC',
        'THIEU_TRUONG_BAT_BUOC',
        id,
      ]);
      const row = await rowOf(id);
      expect([row.fault_start_time, row.parsed?.fault_start_time]).toEqual([null, null]);
    });

    it.each(['01-Jan-0100 00:00:00', '31-Dec-9999 23:59:59'])(
      'the earliest and the latest Start Date are stored (%s)',
      async (start) => {
        await addDevice();
        await addAndProcess('m1', { inc: INC_A, start });
        const id = await addAndProcess('m2', { inc: INC_B, start });
        const [row] = await testDb.db
          .select({ id: emailMessages.id })
          .from(emailMessages)
          .where(
            and(
              eq(emailMessages.id, id),
              sql`${emailMessages.fault_start_time} = (${emailMessages.parsed} ->> 'fault_start_time')::timestamptz`,
            ),
          );
        expect(row?.id).toBe(id);
        expect((await repeatOf(id))?.repeat).toBe(true);
      },
    );
  });

  it('T316-09: refuses to process or reprocess a mail whose eml_path belongs to another mail', async () => {
    const T_SETUP = new Date('2026-12-10T01:00:00.000Z');
    const T_FAIL_MOI = new Date('2026-12-10T02:00:00.000Z');
    const T_FAIL_MANUAL = new Date('2026-12-10T03:00:00.000Z');
    const T_REPROCESS_A = new Date('2026-12-10T04:00:00.000Z');
    vi.useFakeTimers({ toFake: ['Date'], now: T_SETUP });
    try {
      const stationBId = (await insertTestStation(testDb.db, { name: 'Process Station B' })).id;
      expect(stationBId).not.toBe(stationId);
      const deviceAId = await addDevice({ station_id: stationId, terminal_no: TERMINAL });
      const deviceBId = await addDevice({ station_id: stationBId, terminal_no: SECOND_TERMINAL });
      const idA = await addAndProcess('a', { inc: INC_A, problem: 'Confidential fault of A' });
      const beforeA = await rowOf(idA);
      expect(beforeA.equipment_id).toBe(deviceAId);
      const keyA = beforeA.eml_path!;

      const [insertedB] = await awaitSensitiveDb(
        'insert mail B pointing to key of A',
        testDb.db
          .insert(emailMessages)
          .values({
            gmail_message_id: 'file:t316-09-b.eml',
            sender: TMS_SENDER,
            subject: 'KPSC B',
            received_at: RECEIVED_AT,
            eml_path: keyA,
            state: 'MOI',
            customer_id: customerId,
            template_id: template.id,
            template_version: template.version,
            equipment_id: deviceBId,
          })
          .returning({ id: emailMessages.id }),
      );
      const idB = insertedB!.id;
      const captureFullState = () =>
        captureEmailState({ db: testDb.db, store, queue, logs: () => logged });

      for (const [state, reason, expectedRetry, runAt] of [
        ['MOI', null, 1, T_FAIL_MOI],
        ['HANG_DOI_TAY', 'KHONG_KHOP_MAU', 2, T_FAIL_MANUAL],
      ] as const) {
        await testDb.db
          .update(emailMessages)
          .set({ state, reason, last_error: null })
          .where(eq(emailMessages.id, idB));
        const before = await captureFullState();
        vi.setSystemTime(runAt);

        let errKind = 'none';
        try {
          await processor.process(idB);
        } catch (err) {
          errKind =
            err instanceof EmailFileMissingError && err.message === 'EML_READ_FAILED'
              ? 'missing'
              : 'other';
        }
        expect(errKind).toBe('missing');

        const after = await captureFullState();
        expectEmailStateChanges(
          before,
          after,
          {
            updatedRows: {
              [idB]: {
                retry_count: expectedRetry,
                last_error: 'EML_READ_FAILED',
                updated_at: runAt,
              },
            },
            storeOps: { gets: 0 },
            logs: [
              `[EmailProcessService] Email processing failed (email_message.id=${idB}, code=EML_READ_FAILED, sqlstate=UNKNOWN)`,
            ],
          },
          `T316-09 (${state})`,
        );
      }

      // Owner A can still be reprocessed normally even while B points to the same key.
      const beforeReprocessA = await captureFullState();
      vi.setSystemTime(T_REPROCESS_A);
      const processedA = await processor.process(idA);
      expect(processedA).toBe(true);
      const afterReprocessA = await captureFullState();
      expectEmailStateChanges(
        beforeReprocessA,
        afterReprocessA,
        {
          updatedRows: {
            [idA]: {
              processed_at: T_REPROCESS_A,
              updated_at: T_REPROCESS_A,
            },
          },
          storeOps: { gets: 1 },
          logs: [],
        },
        'T316-09 (A)',
      );
      expect(await resultOf(idA)).toEqual(['DA_PHAN_TICH', null, 'TAO_MOI', idA]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('T376-25: EmailProcessService uses saved customer_config d10_review_rules including custom rules and empty list', async () => {
    await addDevice();
    const defaultNotify = {
      to: [],
      cc: [],
      events: {
        NEW: false,
        ASSIGN: false,
        PAUSE: false,
        ARRIVED: false,
        SOLVING: false,
        SOLVED: false,
        APPROVAL: false,
      },
    };

    try {
      // 1. Unconfigured customer falls back to default D10 rules
      const defaultHit = await addAndProcess('d10-def-hit', {
        inc: '000000000011',
        problem: 'Laser Printer paper jam',
      });
      const defaultMiss = await addAndProcess('d10-def-miss', {
        inc: '000000000012',
        problem: 'Card Reader error',
      });
      expect((await rowOf(defaultHit)).parsed?.is_review_fault).toBe(true);
      expect((await rowOf(defaultMiss)).parsed?.is_review_fault).toBe(false);

      // 2. Insert another customer's config first with opposite rules (matches Laser Printer / Open slow transaction,
      // does not match Card Reader / Cash Jam) so a missing customer_id filter reads the wrong row in both turns below.
      await testDb.db.insert(customerConfigs).values({
        customer_id: otherCustomerId,
        bank_notify_config: defaultNotify,
        d10_review_rules: [
          { match: 'prefix', pattern: 'Laser Printer' },
          { match: 'contains', pattern: 'Open slow transaction' },
        ],
      });

      // Custom rules stored in customer_config override defaults (case-insensitive prefix & contains)
      await testDb.db.insert(customerConfigs).values({
        customer_id: customerId,
        bank_notify_config: defaultNotify,
        d10_review_rules: [
          { match: 'prefix', pattern: 'Card Reader' },
          { match: 'contains', pattern: 'Cash Jam' },
        ],
      });

      const customPrefix = await addAndProcess('d10-custom-prefix', {
        inc: '000000000021',
        problem: 'card reader timeout',
      });
      const customContains = await addAndProcess('d10-custom-contains', {
        inc: '000000000022',
        problem: 'ATM cash jam detected',
      });
      const customDefaultIgnored = await addAndProcess('d10-custom-def-off', {
        inc: '000000000023',
        problem: 'Laser Printer paper jam',
      });
      expect((await rowOf(customPrefix)).parsed?.is_review_fault).toBe(true);
      expect((await rowOf(customContains)).parsed?.is_review_fault).toBe(true);
      expect((await rowOf(customDefaultIgnored)).parsed?.is_review_fault).toBe(false);

      // 3. Explicit empty d10_review_rules [] disables default rules (otherCustomerId row still matches both)
      await testDb.db
        .update(customerConfigs)
        .set({ d10_review_rules: [] })
        .where(eq(customerConfigs.customer_id, customerId));

      const emptyPrefix = await addAndProcess('d10-empty-prefix', {
        inc: '000000000031',
        problem: 'Laser Printer paper jam',
      });
      const emptyContains = await addAndProcess('d10-empty-contains', {
        inc: '000000000032',
        problem: 'Open slow transaction timeout',
      });
      expect((await rowOf(emptyPrefix)).parsed?.is_review_fault).toBe(false);
      expect((await rowOf(emptyContains)).parsed?.is_review_fault).toBe(false);
    } finally {
      await testDb.db
        .delete(customerConfigs)
        .where(inArray(customerConfigs.customer_id, [customerId, otherCustomerId]));
    }
  });
});
