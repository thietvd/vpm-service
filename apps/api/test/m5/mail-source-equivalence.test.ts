import 'reflect-metadata';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  testSender,
  TMS_SENDER,
  tmsTemplateDefinition,
} from '../../../../packages/shared/test/fixtures/email-template.js';
import { expectExactIdSet, expectSafe } from '../../../web/e2e/helpers-core.js';
import type { AuditActor } from '../../src/common/request-context.js';
import { loadEnv } from '../../src/config/env.js';
import type { Db } from '../../src/db/client.js';
import { branches } from '../../src/modules/m2-customers/schema.js';
import { equipment } from '../../src/modules/m3-equipment/schema.js';
import { slaLevels } from '../../src/modules/m4-sla-config/schema.js';
import { EmailIngestService } from '../../src/modules/m5-tickets/email/email-ingest.service.js';
import { EmailProcessService } from '../../src/modules/m5-tickets/email/email-process.service.js';
import { EmailTemplateService } from '../../src/modules/m5-tickets/email/email-template.service.js';
import { FileMailSource } from '../../src/modules/m5-tickets/email/file-mail-source.js';
import {
  MAX_EML_BYTES,
  type MailSource,
  type SourceMail,
} from '../../src/modules/m5-tickets/email/mail-source.js';
import { MailSourceStateService } from '../../src/modules/m5-tickets/email/mail-source-state.service.js';
import { MailSweepService } from '../../src/modules/m5-tickets/email/mail-sweep.service.js';
import {
  emailMessages,
  mailSourceStates,
  type EmailMessageRow,
} from '../../src/modules/m5-tickets/email/schema.js';
import { OTHER_PROBLEM, SHARED_MESSAGE_ID, TERMINAL } from '../helpers/email-fixtures.js';
import { captureOutput, unexpectedLogLines } from '../helpers/email-log.js';
import {
  createEmailModule,
  mailOf,
  MemoryEmlStore,
  MemoryQueue,
  tmsMailOf,
} from '../helpers/email-pipeline.js';
import { insertTestCustomer, insertTestStation } from '../helpers/rbac.js';
import { awaitSensitiveDb } from '../helpers/sensitive-db.js';
import { createTestDb } from '../helpers/test-db.js';

// The real database, the real `ingest` and the real sweep. Only the file store and the queue are fakes.

const SYSTEM: AuditActor = { userId: null, source: 'SYSTEM' };

/** A minute on 9 December 2026. */
const at = (minute: number) => new Date(Date.UTC(2026, 11, 9, 3, minute));

/** One system of its own: a database, the services, a template and one device. */
async function openSystem() {
  const testDb = await createTestDb();
  const { db } = testDb;
  const fakes = { store: new MemoryEmlStore(), queue: new MemoryQueue(db) };
  const moduleRef = await createEmailModule(
    db,
    loadEnv({ NODE_ENV: 'test' }),
    { store: () => fakes.store, queue: () => fakes.queue },
    testDb.owner,
  );
  const customerId = (await insertTestCustomer(db, { name: 'Source Bank' })).id;
  const stationId = (await insertTestStation(db, { name: 'Source Station' })).id;
  const [branch] = await db
    .insert(branches)
    .values({ customer_id: customerId, name: 'Source Branch' })
    .returning({ id: branches.id });
  const [level] = await db.select({ id: slaLevels.id }).from(slaLevels).limit(1);
  await awaitSensitiveDb(
    'insert the device',
    db.insert(equipment).values({
      serial_no: 'SOURCE-1',
      terminal_no: TERMINAL,
      equipment_type: 'SOURCE_MODEL',
      customer_id: customerId,
      branch_id: branch!.id,
      station_id: stationId,
      sla_level_id: level!.id,
      equipment_status: 'IN_USE',
    }),
  );
  const templates = moduleRef.get(EmailTemplateService);
  const { id } = await templates.create(SYSTEM, {
    customerId,
    code: 'tms',
    name: 'Template',
    definition: tmsTemplateDefinition([TMS_SENDER]),
  });
  await templates.setMode(SYSTEM, id, 'CHAY_THU');

  return {
    db,
    fakes,
    state: moduleRef.get(MailSourceStateService),
    clear: async () => {
      await db.delete(emailMessages);
      await db.delete(mailSourceStates);
      await db.execute(sql`DELETE FROM test_job`);
      fakes.store = new MemoryEmlStore();
      fakes.queue = new MemoryQueue(db);
    },
    /** One scan by a sweep of its own, as after a restart of the worker. */
    scan: async (name: string, source: MailSource) => {
      const sweep = new MailSweepService(
        { name, source },
        moduleRef.get(EmailIngestService),
        moduleRef.get(MailSourceStateService),
      );
      let result: Awaited<ReturnType<MailSweepService['sweepOnce']>> | undefined;
      const output = await captureOutput(async () => {
        result = await awaitSensitiveDb('scan', sweep.sweepOnce());
      });
      expectSafe(unexpectedLogLines(output) === 0, 'the log may hold only ids, counts and codes');
      return result;
    },
    processAll: async () => {
      const processor = moduleRef.get(EmailProcessService);
      for (const emailId of [...fakes.queue.ids]) {
        await awaitSensitiveDb('process a mail', processor.process(emailId));
      }
    },
    rows: () =>
      awaitSensitiveDb(
        'read the mails',
        db.select().from(emailMessages).orderBy(asc(emailMessages.id)),
      ),
    close: async () => {
      await moduleRef.close();
      await testDb.close();
    },
  };
}

type System = Awaited<ReturnType<typeof openSystem>>;

/** Gives the mails in this order, and writes down what it is told about each. */
function boxOf(mails: SourceMail[], settle?: (sourceId: string) => Promise<void>) {
  const settled: string[] = [];
  const source: MailSource = {
    async *list() {
      for (const mail of mails) {
        yield await Promise.resolve(mail);
      }
    },
    settle: async ({ sourceId }, outcome) => {
      settled.push(`${sourceId} ${outcome}`);
      await settle?.(sourceId);
    },
  };
  return { source, settled };
}

/** The transaction that stores the mail with this id fails, after its job was written. */
function failFor(system: System, sourceId: string) {
  system.fakes.queue.duringEnqueue = async (tx: Db) => {
    const [mail] = await tx
      .select({ id: emailMessages.id })
      .from(emailMessages)
      .where(eq(emailMessages.gmail_message_id, sourceId));
    if (mail) {
      throw new Error('test failure');
    }
  };
}

describe('T376 mail sources and the sweep', { timeout: 60_000 }, () => {
  let system: System;

  beforeAll(async () => {
    system = await openSystem();
  }, 60_000);

  afterAll(() => system.close());

  beforeEach(() => system.clear());

  it('T376-70 the same mails from another kind of source are stored and read the same', async () => {
    const attached = [
      'Content-Type: multipart/mixed; boundary=b',
      '',
      '--b',
      'Content-Type: text/plain',
      '',
      'text',
      '--b',
      'Content-Type: application/pdf',
      'Content-Disposition: attachment; filename=a.pdf',
      '',
      'file',
      '--b--',
      '',
    ];
    const first = { inc: '000000000001', messageId: SHARED_MESSAGE_ID, receivedAt: at(0) };
    const mails = [
      tmsMailOf('1-new', first),
      tmsMailOf('2-changed', {
        inc: '000000000001',
        problem: OTHER_PROBLEM,
        receivedAt: at(1),
      }),
      tmsMailOf('3-arrived', { inc: '000000000001', step: 'Arrived', receivedAt: at(2) }),
      tmsMailOf('4-reply', { subject: 'Re: TPBank KPSC VTM 00900001', receivedAt: at(3) }),
      tmsMailOf('5-stranger', { from: testSender('stranger'), receivedAt: at(4) }),
      tmsMailOf('6-forged', { inc: '000000000002', dmarc: 'fail', receivedAt: at(5) }),
      mailOf('7-attached', { body: attached }),
      // The same message under another id, so it is not stored.
      tmsMailOf('8-copy', { ...first, receivedAt: at(7) }),
    ];
    const raws = await Promise.all(mails.map((mail) => mail.fetchRaw()));

    const dir = await mkdtemp(path.join(os.tmpdir(), 'vpm-equivalence-'));
    const other = await openSystem();
    try {
      for (const [i, raw] of raws.entries()) {
        await writeFile(path.join(dir, `${mails[i]!.sourceId}.eml`), raw);
      }
      const files = new FileMailSource(dir);
      // Everything that a source decides by itself differs from the files: the ids and the time.
      const box = boxOf(
        mails.map((mail, i) => ({
          ...mail,
          sourceId: `box-${i}`,
          threadId: `box-thread-${i}`,
          receivedAt: new Date(mail.receivedAt.getTime() + 7_000),
        })),
      );
      const counts = { seen: 8, saved: 5, failed: 0, error: null };
      expect(await system.scan('files', files)).toEqual(counts);
      expect(await other.scan('box', box.source)).toEqual(counts);
      await system.processAll();
      await other.processAll();

      const fromFiles = await system.rows();
      const fromBox = await other.rows();
      const listed: SourceMail[] = [];
      for await (const mail of files.list()) {
        listed.push(mail);
      }
      const stored = [0, 1, 2, 3, 4, 5, 6];
      expectExactIdSet(
        fromFiles.map((row) => row.gmail_message_id),
        stored.map((i) => `file:${mails[i]!.sourceId}.eml`),
        'T376-70 mails of the files',
        { ordered: true },
      );
      expectExactIdSet(
        fromBox.map((row) => row.gmail_message_id),
        stored.map((i) => `box-${i}`),
        'T376-70 mails of the box',
        { ordered: true },
      );
      expect(fromFiles.map((row) => [row.state, row.reason, row.lifecycle])).toEqual([
        ['DA_PHAN_TICH', null, 'TAO_MOI'],
        ['DA_PHAN_TICH', null, 'CAP_NHAT_GUI_LAI'],
        ['DA_PHAN_TICH', null, 'TMS_ARRIVED'],
        ['BO_QUA', 'RE_FW', null],
        ['BO_QUA', 'NGUOI_GUI_LA', null],
        ['HANG_DOI_TAY', 'XAC_THUC_THAT_BAI', null],
        ['HANG_DOI_TAY', 'KHONG_KHOP_MAU', 'KHONG_KHOP_MAU'],
      ]);
      expect(fromFiles.map((row) => row.has_attachment)).toEqual([
        false,
        false,
        false,
        null,
        null,
        false,
        true,
      ]);

      // These name the source, the time of arrival or the time of this run.
      const own = [
        'id',
        'gmail_message_id',
        'gmail_thread_id',
        'received_at',
        'eml_path',
        'processed_at',
        'first_processed_at',
        'created_at',
        'updated_at',
      ] as const satisfies (keyof EmailMessageRow)[];
      /** The id of a mail says only which one it is: compare its place. */
      const comparable = (all: EmailMessageRow[], row: EmailMessageRow) => ({
        ...row,
        head_email_id: row.head_email_id && all.findIndex(({ id }) => id === row.head_email_id),
      });
      const different = stored.flatMap((i) => {
        const a = comparable(fromFiles, fromFiles[i]!);
        const b = comparable(fromBox, fromBox[i]!);
        return (Object.keys(a) as (keyof EmailMessageRow)[])
          .filter((column) =>
            (own as readonly string[]).includes(column)
              ? (a[column] === null) !== (b[column] === null) && column !== 'gmail_thread_id'
              : !isDeepStrictEqual(a[column], b[column]),
          )
          .map((column) => `${i}.${column}`);
      });
      // Only the place of the mail and the name of the column, never a value.
      expect(different).toEqual([]);

      for (const i of stored) {
        for (const [who, row, mail] of [
          [system, fromFiles[i]!, listed[i]!],
          [
            other,
            fromBox[i]!,
            {
              threadId: `box-thread-${i}`,
              receivedAt: new Date(mails[i]!.receivedAt.getTime() + 7_000),
            },
          ],
        ] as const) {
          expectSafe(row.gmail_thread_id === mail.threadId, 'T376-70: wrong thread');
          expectSafe(
            row.received_at.getTime() === mail.receivedAt.getTime(),
            'T376-70: wrong time of arrival',
          );
          const file = row.eml_path === null ? null : who.fakes.store.stored.get(row.eml_path);
          expectSafe(
            row.state === 'BO_QUA' ? file === null : file?.equals(raws[i]!) === true,
            'T376-70: the stored file is not the mail',
          );
        }
      }
      expect([system.fakes.store.stored.size, other.fakes.store.stored.size]).toEqual([5, 5]);
      expect([system.fakes.queue.ids.length, other.fakes.queue.ids.length]).toEqual([5, 5]);
    } finally {
      await other.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('T376-71 three mails in a row that end as LOI do not stop the scan', async () => {
    const lost = (id: string) => mailOf(id, { fetchError: new Error('test failure') });
    const { source, settled } = boxOf([lost('a'), lost('b'), lost('c'), mailOf('d')]);
    expect(await system.scan('box', source)).toEqual({
      seen: 4,
      saved: 1,
      failed: 3,
      error: null,
    });
    expect(settled).toEqual(['a LOI', 'b LOI', 'c LOI', 'd DA_LUU']);
    const rows = await system.rows();
    const failed = ['LOI', 'EML_FETCH_FAILED', 1, false];
    expect(
      rows.map((row) => [
        row.gmail_message_id,
        row.state,
        row.last_error,
        row.retry_count,
        row.eml_path !== null,
      ]),
    ).toEqual([
      ['a', ...failed],
      ['b', ...failed],
      ['c', ...failed],
      ['d', 'MOI', null, 0, true],
    ]);
    expect(system.fakes.queue.ids).toEqual([rows[3]!.id]);
    const state = await system.state.get();
    expect([state?.last_error, state?.failure_count, state?.last_success_at === null]).toEqual([
      null,
      0,
      false,
    ]);
  });

  it('T376-72 a mail that cannot be stored does not replace the first error of the scan', async () => {
    const { source, settled } = boxOf([mailOf('a'), mailOf('b'), mailOf('c')], (sourceId) =>
      sourceId === 'a' ? Promise.reject(new Error('test failure')) : Promise.resolve(),
    );
    failFor(system, 'b');
    expect(await system.scan('box', source)).toEqual({
      seen: 3,
      saved: 2,
      failed: 1,
      error: 'MAILBOX_SETTLE_FAILED',
    });
    // Both errors did happen, in this order.
    expect(settled).toEqual(['a DA_LUU', 'b THAT_BAI', 'c DA_LUU']);
    expect((await system.rows()).map((row) => row.gmail_message_id)).toEqual(['a', 'c']);
    const state = await system.state.get();
    expect([state?.last_error, state?.failure_count]).toEqual(['MAILBOX_SETTLE_FAILED', 1]);
  });

  it('T376-73 the next run gets the mails that ended as LOI or THAT_BAI again, and stores them', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'vpm-again-'));
    try {
      for (const name of ['a', 'b', 'c']) {
        await writeFile(path.join(dir, `${name}.eml`), await mailOf(name).fetchRaw());
      }
      // The file of `a` cannot be stored, and the transaction of `b` fails.
      system.fakes.store.duringPut = () =>
        system.fakes.store.puts === 1
          ? Promise.reject(new Error('test failure'))
          : Promise.resolve();
      failFor(system, 'file:b.eml');
      expect(await system.scan('files', new FileMailSource(dir))).toEqual({
        seen: 3,
        saved: 1,
        failed: 2,
        error: 'MAIL_INGEST_FAILED',
      });
      const before = await system.rows();
      expect(before.map((row) => [row.gmail_message_id, row.state, row.last_error])).toEqual([
        ['file:a.eml', 'LOI', 'EML_STORE_FAILED'],
        ['file:c.eml', 'MOI', null],
      ]);

      system.fakes.store.duringPut = null;
      system.fakes.queue.duringEnqueue = null;
      expect(await system.scan('files', new FileMailSource(dir))).toEqual({
        seen: 3,
        saved: 2,
        failed: 0,
        error: null,
      });
      const after = await system.rows();
      const [a, c, b] = after;
      expect(
        after.map((row) => [row.gmail_message_id, row.state, row.last_error, row.retry_count]),
      ).toEqual([
        ['file:a.eml', 'MOI', null, 1],
        ['file:c.eml', 'MOI', null, 0],
        ['file:b.eml', 'MOI', null, 0],
      ]);
      expect(a!.id).toBe(before[0]!.id);
      expectSafe(isDeepStrictEqual(c, before[1]), 'T376-73: the mail that was stored has changed');
      for (const [row, name] of [
        [a!, 'a'],
        [b!, 'b'],
        [c!, 'c'],
      ] as const) {
        const raw = await mailOf(name).fetchRaw();
        expectSafe(raw.byteLength < MAX_EML_BYTES, 'T376-73: the mail is too large');
        expectSafe(
          system.fakes.store.stored.get(row.eml_path ?? '')?.equals(raw) === true,
          'T376-73: the stored file is not the mail',
        );
      }
      expect(system.fakes.store.stored.size).toBe(3);
      expect(system.fakes.queue.ids).toEqual([c!.id, a!.id, b!.id]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
