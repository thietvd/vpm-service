import 'reflect-metadata';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { TestingModule } from '@nestjs/testing';
import { TPBANK_TMS_TEMPLATE } from '@vpm/email-parser';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadExpected } from '../../../../packages/email-parser/test/load-samples.js';
import { expectExactIdSet, expectSafe } from '../../../web/e2e/helpers-core.js';
import type { AuditActor } from '../../src/common/request-context.js';
import { loadEnv } from '../../src/config/env.js';
import { branches } from '../../src/modules/m2-customers/schema.js';
import { equipment } from '../../src/modules/m3-equipment/schema.js';
import { slaLevels } from '../../src/modules/m4-sla-config/schema.js';
import { EmailIngestService } from '../../src/modules/m5-tickets/email/email-ingest.service.js';
import { EmailProcessService } from '../../src/modules/m5-tickets/email/email-process.service.js';
import { EmailTemplateService } from '../../src/modules/m5-tickets/email/email-template.service.js';
import { FileMailSource } from '../../src/modules/m5-tickets/email/file-mail-source.js';
import { emailMessages, type EmailMessageRow } from '../../src/modules/m5-tickets/email/schema.js';
import { captureOutput, unexpectedLogLines } from '../helpers/email-log.js';
import {
  captureFakes,
  createEmailModule,
  MemoryEmlStore,
  MemoryQueue,
} from '../helpers/email-pipeline.js';
import { insertTestCustomer, insertTestStation } from '../helpers/rbac.js';
import { awaitSensitiveDb } from '../helpers/sensitive-db.js';
import { createTestDb, type TestDb } from '../helpers/test-db.js';
import { HAS_POSTGRES } from '../helpers/writer-verification.js';

const SYSTEM: AuditActor = { userId: null, source: 'SYSTEM' };
const EMAILS_DIR = path.resolve(import.meta.dirname, '../../../../docs/test-emails/emails');

type Expected = Record<string, unknown> & { file: string };
type Parsed = NonNullable<EmailMessageRow['parsed']>;

/** The table of T08-01: field of `expected.json` → the stored value it is compared with. */
const PARSED_FIELDS: Record<string, (parsed: Parsed) => unknown> = {
  terminal_no: (p) => p.terminal_no,
  reference_no: (p) => p.reference_no,
  step: (p) => p.step,
  step_raw: (p) => p.tms_step_raw,
  step_valid: (p) => p.step_valid,
  fault_start_time: (p) => p.fault_start_time,
  fault_name: (p) => p.fault_name,
  fault_category: (p) => p.fault_category,
  email_type: (p) => p.email_type,
  machine_type: (p) => p.atm_name.machine_type,
  location_tag: (p) => p.atm_name.location_tag,
  tower: (p) => p.tower.tower,
  tower_note: (p) => p.tower.tower_note,
  tower_inferred: (p) => p.tower.tower_inferred,
  problem_first_line: (p) => p.problem_lines[0] ?? '',
  contacts_count: (p) => p.contacts.length,
  events_count: (p) => p.events.length,
  has_primary_contact: (p) => p.contacts.some((contact) => contact.phone !== null),
  is_d10_review_fault: (p) => p.is_review_fault,
  repeat_24h: (p) => p.repeat.repeat,
  repeat_24h_same_problem: (p) => p.repeat.same_problem,
};

function expectedState(e: Expected): { state: string; reason: unknown } {
  if (e['filter_action'] === 'BO_QUA') {
    const reason = e['reject_reason'] === 'NON_TMS_SENDER' ? 'NGUOI_GUI_LA' : e['reject_reason'];
    return { state: 'BO_QUA', reason };
  }
  const queued = e['queue_reason'];
  return queued !== null && queued !== 'LOAI_LOI_CAN_DUYET'
    ? { state: 'HANG_DOI_TAY', reason: queued }
    : { state: 'DA_PHAN_TICH', reason: null };
}

const fileOf = (row: EmailMessageRow) => row.gmail_message_id.replace(/^file:/, '');

/** `file.field` for each difference: a failing test must not print a mail. */
function differences(
  actual: readonly EmailMessageRow[],
  expected: readonly EmailMessageRow[],
  fields: readonly (keyof EmailMessageRow)[],
): string[] {
  const byFile = new Map(actual.map((row) => [fileOf(row), row]));
  return expected.flatMap((row) =>
    fields
      .filter((field) => !isDeepStrictEqual(byFile.get(fileOf(row))?.[field], row[field]))
      .map((field) => `${fileOf(row)}.${field}`),
  );
}

describe('70 sample mails through the whole pipeline', { timeout: 120_000 }, () => {
  const expected = loadExpected() as Expected[];
  let testDb: TestDb;
  let moduleRef: TestingModule;
  let ingest: EmailIngestService;
  let processor: EmailProcessService;
  let store: MemoryEmlStore;
  let queue: MemoryQueue;
  /** Rows after `ingest`, and after `process` in the order of arrival. */
  let ingested: EmailMessageRow[];
  let first: EmailMessageRow[];

  const rows = () => testDb.db.select().from(emailMessages).orderBy(asc(emailMessages.id));
  const queuedIds = () => [...queue.ids];

  /** T08-15: every run over the sample mails goes through here, so all of its output is checked. */
  const observed = async (run: () => Promise<unknown>) => {
    const output = await captureOutput(run);
    expectSafe(unexpectedLogLines(output) === 0, 'T08-15: the log may hold only ids and codes');
  };

  const processAll = (ids: readonly number[]) =>
    observed(async () => {
      for (const id of ids) {
        await awaitSensitiveDb('process a sample mail', processor.process(id));
      }
    });

  /** All 70 mails again: 67 files are read, nothing else happens to the file store or the queue. */
  const processAllAgain = async (ids: readonly number[]) => {
    expect(new Set(ids).size).toBe(70);
    const before = await captureFakes(testDb.db, store, queue);
    expect([before.files.length, before.queued.length, before.jobs.length]).toEqual([67, 67, 67]);
    await processAll(ids);
    const after = await captureFakes(testDb.db, store, queue);
    expect(after.gets - before.gets).toBe(67);
    expect(after.puts - before.puts).toBe(0);
    expectSafe(isDeepStrictEqual(after.files, before.files), 'a stored file has changed');
    expectSafe(
      isDeepStrictEqual([after.queued, after.jobs], [before.queued, before.jobs]),
      'a job was created or removed',
    );
  };

  /** The three mails that `ingest` skipped: they have no file and no job. */
  const skippedRows = (all: readonly EmailMessageRow[]) =>
    all.filter((row) => row.eml_path === null);

  /** Puts every row back to what `ingest` wrote. The ids stay, so `head_email_id` can be compared. */
  const resetRows = async () => {
    for (const row of ingested) {
      const { id, ...values } = row;
      await awaitSensitiveDb(
        'reset a row',
        testDb.db.update(emailMessages).set(values).where(eq(emailMessages.id, id)),
      );
    }
  };

  beforeAll(async () => {
    testDb = await createTestDb();
    const { db } = testDb;
    store = new MemoryEmlStore();
    queue = new MemoryQueue(db);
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

    const customerId = (await insertTestCustomer(db, { name: 'Golden Bank' })).id;
    const stationId = (await insertTestStation(db, { name: 'Golden Station' })).id;
    const [branch] = await db
      .insert(branches)
      .values({ customer_id: customerId, name: 'Golden Branch' })
      .returning({ id: branches.id });
    const [level] = await db.select({ id: slaLevels.id }).from(slaLevels).limit(1);
    const terminals = new Set(expected.flatMap((e) => (e['terminal_no'] as string | null) ?? []));
    await awaitSensitiveDb(
      'insert the devices',
      db.insert(equipment).values(
        [...terminals].map((terminal, i) => ({
          serial_no: `GOLDEN-${i}`,
          terminal_no: terminal,
          equipment_type: 'GOLDEN_MODEL',
          customer_id: customerId,
          branch_id: branch!.id,
          station_id: stationId,
          sla_level_id: level!.id,
          equipment_status: 'IN_USE',
        })),
      ),
    );

    const templates = moduleRef.get(EmailTemplateService);
    const created = await templates.create(SYSTEM, {
      customerId,
      code: 'tpbank-tms',
      name: 'TPBank TMS',
      definition: TPBANK_TMS_TEMPLATE,
    });
    await templates.setMode(SYSTEM, created.id, 'CHAY_THU');

    const startedAt = performance.now();
    await observed(async () => {
      for await (const mail of new FileMailSource(EMAILS_DIR).list()) {
        await awaitSensitiveDb('ingest a sample mail', ingest.ingest(mail));
      }
    });
    ingested = await rows();
    const processStartedAt = performance.now();
    await processAll(queuedIds());
    const finishedAt = performance.now();
    first = await rows();

    const count = (state: string) => first.filter((row) => row.state === state).length;
    process.stdout.write(
      `[email-golden] ${HAS_POSTGRES ? 'postgres' : 'pglite'} total=${first.length}` +
        ` DA_PHAN_TICH=${count('DA_PHAN_TICH')} HANG_DOI_TAY=${count('HANG_DOI_TAY')}` +
        ` BO_QUA=${count('BO_QUA')} ingest_ms=${Math.round(processStartedAt - startedAt)}` +
        ` process_ms=${Math.round(finishedAt - processStartedAt)}\n`,
    );
  }, 120_000);

  afterAll(async () => {
    await moduleRef.close();
    await testDb.close();
  });

  it('T08-01: every mail matches expected.json', () => {
    expectExactIdSet(
      first.map(fileOf),
      expected.map((e) => e.file),
      'T08-01: file names',
    );
    expect(expected.length).toBe(70);

    const byFile = new Map(first.map((row) => [fileOf(row), row]));
    const wrong: string[] = [];
    for (const e of expected) {
      const row = byFile.get(e.file)!;
      const check = (field: string, isRight: boolean) => {
        if (!isRight) {
          wrong.push(`${e.file}.${field}`);
        }
      };
      const { state, reason } = expectedState(e);
      check('state', row.state === state);
      check('reason', row.reason === reason);
      if (state === 'BO_QUA') {
        continue;
      }
      check('lifecycle', row.lifecycle === e['lifecycle']);
      for (const [field, read] of Object.entries(PARSED_FIELDS)) {
        check(field, field in e && row.parsed !== null && read(row.parsed) === e[field]);
      }
      const { parsed } = row;
      check('reference_no column', row.reference_no === parsed?.reference_no);
      check('step column', row.step === parsed?.step);
      const startsAt = parsed?.fault_start_time ? Date.parse(parsed.fault_start_time) : null;
      check('fault_start_time column', (row.fault_start_time?.getTime() ?? null) === startsAt);
      check('equipment_id', row.equipment_id === (parsed?.enrich?.equipment_id ?? null));
      check('processed', row.processed_at !== null && row.last_error === null);
    }
    // Only file and field names, never a value.
    expect(wrong).toEqual([]);

    const counts: Record<string, number> = {};
    for (const { state } of first) {
      counts[state] = (counts[state] ?? 0) + 1;
    }
    expect(counts).toEqual({ DA_PHAN_TICH: 62, HANG_DOI_TAY: 5, BO_QUA: 3 });
  });

  it('T376-85: the sender, the results of the checks, two fields and the device match expected.json', async () => {
    // From the devices themselves, not from what the pipeline found.
    const devices = await awaitSensitiveDb(
      'read the devices',
      testDb.db.select({ id: equipment.id, terminal: equipment.terminal_no }).from(equipment),
    );
    const deviceOf = new Map(devices.map(({ id, terminal }) => [terminal, id]));
    expectSafe(deviceOf.size === devices.length, 'T376-85: a terminal has two devices');

    const byFile = new Map(first.map((row) => [fileOf(row), row]));
    const wrong: string[] = [];
    const compared = { mails: 0, read: 0, skipped: 0, withDevice: 0 };
    for (const e of expected) {
      const row = byFile.get(e.file)!;
      const check = (field: string, isRight: boolean) => {
        if (!isRight) {
          wrong.push(`${e.file}.${field}`);
        }
      };
      compared.mails += 1;
      check('sender', typeof e['sender'] === 'string' && row.sender === e['sender']);
      const auth = e['auth'] as { spf: string; dkim: string; dmarc: string };
      check(
        'auth_result',
        isDeepStrictEqual(row.auth_result, { spf: auth.spf, dkim: auth.dkim, dmarc: auth.dmarc }),
      );
      if (e['filter_action'] === 'BO_QUA') {
        compared.skipped += 1;
        check('parsed', row.parsed === null);
        check('lifecycle', row.lifecycle === null);
        check('equipment_id', row.equipment_id === null);
        continue;
      }
      compared.read += 1;
      check('subject_ok', row.parsed?.subject_ok === e['subject_ok']);
      check('has_field_table', row.parsed?.has_field_table === e['has_field_table']);
      // Only a mail that assigns the work looks for a device.
      const isAssignment = e['step'] === 'Assigned' || e['step'] === 'In Progress';
      const device = isAssignment ? deviceOf.get(e['terminal_no'] as string) : null;
      check('equipment_id', device !== undefined && row.equipment_id === device);
      compared.withDevice += typeof device === 'number' ? 1 : 0;
    }
    // Only file and field names, never a value.
    expect(wrong).toEqual([]);
    expect(compared).toEqual({ mails: 70, read: 67, skipped: 3, withDevice: 50 });
  });

  it('T08-02: processing all of them again changes nothing', async () => {
    expect(first.filter((row) => row.parsed?.repeat.repeat).length).toBe(2);
    await processAllAgain(first.map((row) => row.id));
    const fields = Object.keys(first[0]!) as (keyof EmailMessageRow)[];
    const again = await rows();
    expect(again.length).toBe(70);
    expect(
      differences(
        again,
        first,
        fields.filter((field) => field !== 'processed_at' && field !== 'updated_at'),
      ),
    ).toEqual([]);
    // These keep their two dates as well.
    expect(skippedRows(again).length).toBe(3);
    expect(differences(skippedRows(again), skippedRows(first), fields)).toEqual([]);
  });

  it.each([
    ['reverse order', (ids: number[]) => ids.toReversed()],
    // 27 and 70 have no common factor, so every index is used once.
    [
      'a fixed mixed order',
      (ids: number[]) => ids.map((_id, i) => ids[(i * 27 + 5) % ids.length]!),
    ],
  ])('T08-03: %s gives the same result', async (_name, reorder) => {
    await resetRows();
    await processAllAgain(reorder(ingested.map((row) => row.id)));
    const reordered = await rows();
    expect(reordered.length).toBe(70);
    expect(
      differences(reordered, first, [
        'state',
        'reason',
        'lifecycle',
        'head_email_id',
        'equipment_id',
        'parsed',
      ]),
    ).toEqual([]);
    const fields = Object.keys(first[0]!) as (keyof EmailMessageRow)[];
    expect(differences(skippedRows(reordered), skippedRows(ingested), fields)).toEqual([]);
  });
});
