import 'reflect-metadata';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { inspect, isDeepStrictEqual } from 'node:util';
import type { TestingModule } from '@nestjs/testing';
import { TPBANK_TMS_TEMPLATE } from '@vpm/email-parser';
import { and, asc, count, desc, eq, gt, sql, type SQLWrapper } from 'drizzle-orm';
import { PgDatabase, PgDialect, PgTransaction } from 'drizzle-orm/pg-core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  testSender,
  TMS_SENDER,
  tmsTemplateDefinition,
} from '../../../../packages/shared/test/fixtures/email-template.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { createDeferred } from '../../../web/test/helpers/deferred.js';
import { encryptBytes } from '../../src/common/crypto.js';
import type { AuditActor } from '../../src/common/request-context.js';
import { loadEnv } from '../../src/config/env.js';
import { createDb, type Db } from '../../src/db/client.js';
import { acquireAdvisoryXactLock, ADVISORY_LOCKS, extractRows } from '../../src/db/pg-utils.js';
import { AuditService } from '../../src/modules/m1-platform/core/audit.service.js';
import { SettingsService } from '../../src/modules/m1-platform/core/settings.service.js';
import { auditLog } from '../../src/modules/m1-platform/schema.js';
import {
  EmailIngestError,
  EmailIngestService,
} from '../../src/modules/m5-tickets/email/email-ingest.service.js';
import { EmailRetentionService } from '../../src/modules/m5-tickets/email/email-retention.service.js';
import { EmailTemplateService } from '../../src/modules/m5-tickets/email/email-template.service.js';
import { EmlFilesInUse } from '../../src/modules/m5-tickets/email/eml-files-in-use.js';
import {
  FileMailSource,
  splitHeaderBlock,
} from '../../src/modules/m5-tickets/email/file-mail-source.js';
import {
  emailMessages,
  emailTemplates,
  type EmailTemplateRow,
} from '../../src/modules/m5-tickets/email/schema.js';
import {
  MailTooLargeError,
  MAX_STORED_EML_BYTES,
} from '../../src/modules/m5-tickets/email/mail-source.js';
import { EncryptedEmlStore, isEmlKeyOf } from '../../src/storage/eml-store.js';
import {
  captureAdvisoryLocks,
  raceBlockerThenWaiterOnAdvisoryLock,
  waitForRefusedTryLock,
} from '../helpers/advisory-race.js';
import { unexpectedLogLines } from '../helpers/email-log.js';
import {
  createEmailModule,
  mailOf,
  MemoryEmlStore,
  MemoryQueue,
  RECEIVED_AT,
  TOO_MANY_PARTS,
  type MailOptions,
} from '../helpers/email-pipeline.js';
import {
  captureEmailState,
  expectEmailStateChanges,
  expectedNewEmailRow,
  matchValue,
  sha256Hex,
} from '../helpers/email-state.js';
import { pgUrlOf } from '../helpers/pg-url.js';
import { insertTestCustomer } from '../helpers/rbac.js';
import { awaitSensitiveDb } from '../helpers/sensitive-db.js';
import { createTestDb, type TestDb } from '../helpers/test-db.js';
import { HAS_POSTGRES } from '../helpers/writer-verification.js';

const SYSTEM: AuditActor = { userId: null, source: 'SYSTEM' };
const [TMS_LOCAL, TMS_DOMAIN] = TMS_SENDER.split('@');
const SYSTEM_SENDER = testSender('vpm.system');
const ALERT_SUBJECT = 'KPSC';
const REPLY_SUBJECT = 'Re: KPSC';
const NUL_SUBJECT = '=?utf-8?B?AEtQU0M=?=';
const HEADER_DATE = new Date('2026-12-09T03:00:00Z');
const SAMPLE_PATH = path.resolve(
  import.meta.dirname,
  '../../../../docs/test-emails/emails/sample-023-cdm-assigned.eml',
);

const fetchCount = (mail: ReturnType<typeof mailOf>) => mail.fetchRaw.mock.calls.length;

const LEAK = /@example\.com|failed query|insert into|select |forced failure|cannot |00900001/i;

/** A fixed label for what is wrong with the error, so a failing test never prints it. */
async function ingestErrorOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return 'no error';
  } catch (err) {
    if (!(err instanceof EmailIngestError)) {
      return 'not an EmailIngestError';
    }
    if (err.message !== 'EMAIL_INGEST_FAILED') {
      return 'not the fixed message';
    }
    const own = new Set(['stack', 'message', 'name']);
    if (!Object.getOwnPropertyNames(err).every((name) => own.has(name))) {
      return 'has an extra property';
    }
    return LEAK.test(inspect(err, { showHidden: true, depth: null }))
      ? 'leaks the original error'
      : 'clean';
  }
}

describe('EmailIngestService', { timeout: 60_000 }, () => {
  let testDb: TestDb;
  let moduleRef: TestingModule;
  let service: EmailIngestService;
  let templates: EmailTemplateService;
  let customerId: number;
  let otherCustomerId: number;
  let template: EmailTemplateRow;
  let store: MemoryEmlStore;
  let queue: MemoryQueue;
  let logged: string;

  const env = loadEnv({ NODE_ENV: 'test', EMAIL_SYSTEM_SENDERS: SYSTEM_SENDER });

  beforeAll(async () => {
    testDb = await createTestDb();
    moduleRef = await createEmailModule(
      testDb.db,
      env,
      {
        store: () => store,
        queue: () => queue,
      },
      testDb.owner,
    );
    service = moduleRef.get(EmailIngestService);
    templates = moduleRef.get(EmailTemplateService);
    customerId = (await insertTestCustomer(testDb.db, { name: 'Ingest Bank' })).id;
    otherCustomerId = (await insertTestCustomer(testDb.db, { name: 'Other Bank' })).id;
  });

  afterAll(async () => {
    await moduleRef.close();
    await testDb.close();
  });

  beforeEach(async () => {
    await testDb.db.delete(emailMessages);
    await testDb.db.delete(emailTemplates);
    template = await createTemplate('tms', [TMS_SENDER]);
    store = new MemoryEmlStore();
    queue = new MemoryQueue(testDb.db);
    await testDb.db.execute(sql`DELETE FROM test_job`);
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

  const createTemplate = async (code: string, sender: string[], customer = customerId) => {
    const created = await templates.create(SYSTEM, {
      customerId: customer,
      code,
      name: 'Template',
      definition: tmsTemplateDefinition(sender),
    });
    return templates.setMode(SYSTEM, created.id, 'CHAY_THU');
  };

  const updateTemplate = (values: Partial<typeof emailTemplates.$inferInsert>) =>
    awaitSensitiveDb(
      'update the template',
      testDb.db.update(emailTemplates).set(values).where(eq(emailTemplates.id, template.id)),
    );

  const totals = async () => {
    const [mails] = await testDb.db.select({ n: count() }).from(emailMessages);
    const jobs = extractRows(await testDb.db.execute(sql`SELECT email_id FROM test_job`));
    return { mails: mails?.n, files: store.stored.size, jobs: jobs.length };
  };

  const rows = () => testDb.db.select().from(emailMessages).orderBy(asc(emailMessages.id));

  /** Every file is the one of a row, and every row that names a file has it. */
  const isTraceable = async () => {
    const paths = (await rows()).flatMap((row) => row.eml_path ?? []);
    return paths.length === store.stored.size && paths.every((key) => store.stored.has(key));
  };

  /** The columns that hold no personal data, so an assertion may print them. */
  const stateOf = async (sourceId: string) => {
    const row = (await rows()).find((r) => r.gmail_message_id === sourceId);
    return row
      ? {
          id: row.id,
          state: row.state,
          reason: row.reason,
          stored: row.eml_path !== null,
          has_attachment: row.has_attachment,
          customer_id: row.customer_id,
          template_id: row.template_id,
          template_version: row.template_version,
          retry_count: row.retry_count,
          last_error: row.last_error,
          processed: row.processed_at !== null,
        }
      : null;
  };

  const expectHeaderColumns = async (sourceId: string, sender: string, dmarc = 'pass') => {
    const row = (await rows()).find((r) => r.gmail_message_id === sourceId);
    expectSafe(row?.sender === sender, 'sender must hold the lowercase address');
    expectSafe(
      row?.recipients.join(' ') ===
        [testSender('alerts'), testSender('second'), testSender('copy')].join(' '),
      'recipients must be To then Cc, lowercase, without duplicates',
    );
    expectSafe(row?.subject.includes(ALERT_SUBJECT) === true, 'subject must be stored');
    expectSafe(row?.header_date?.getTime() === HEADER_DATE.getTime(), 'wrong header_date');
    expectSafe(row?.received_at.getTime() === RECEIVED_AT.getTime(), 'wrong received_at');
    expectSafe(row?.gmail_thread_id === 'thread-1', 'wrong gmail_thread_id');
    expectSafe(row?.rfc_message_id === `<${sourceId}@example.invalid>`, 'wrong rfc_message_id');
    expect(row?.auth_result).toEqual({ spf: 'pass', dkim: 'pass', dmarc });
  };

  const withDdl = async <T>(up: string, down: string, run: () => Promise<T>): Promise<T> => {
    await testDb.owner!.db.execute(sql.raw(up));
    try {
      return await run();
    } finally {
      await testDb.owner!.db.execute(sql.raw(down));
    }
  };

  describe('#228 T01-07: first_processed_at', () => {
    const FIRST = new Date('2026-12-09T04:00:00Z');
    const timeOf = async (sourceId: string) =>
      (await rows()).find((row) => row.gmail_message_id === sourceId)?.first_processed_at;

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'], now: FIRST });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('is set when the message is skipped, and stays empty when it waits', async () => {
      const skipped = mailOf('skip', { subject: REPLY_SUBJECT });
      expectSafe(
        (await service.ingest(skipped)).outcome === 'BO_QUA',
        'T01-07: skipped message must be BO_QUA',
      );
      expect(await timeOf('skip')).toEqual(FIRST);
      expect((await service.ingest(mailOf('kept'))).outcome).toBe('DA_LUU');
      expect(await timeOf('kept')).toBe(null);
    });

    it('is empty for a failed download, and set when the retry skips the message', async () => {
      const failing = mailOf('m1', { fetchError: new Error('offline') });
      expect((await service.ingest(failing)).outcome).toBe('LOI');
      expect(await timeOf('m1')).toBe(null);
      await updateTemplate({ condition: tmsTemplateDefinition([testSender('new')]).condition });
      expect((await service.ingest(mailOf('m1'))).outcome).toBe('BO_QUA');
      expect(await timeOf('m1')).toEqual(FIRST);
    });
  });

  describe('messages that are skipped', () => {
    const stranger = testSender('stranger');
    it.each([
      ['reply', TMS_SENDER, REPLY_SUBJECT, 'RE_FW', true],
      ['unknown sender', stranger, ALERT_SUBJECT, 'NGUOI_GUI_LA', false],
      ['system sender', SYSTEM_SENDER.toUpperCase(), ALERT_SUBJECT, 'VONG_LAP', false],
      ['reply of an unknown sender', stranger, REPLY_SUBJECT, 'RE_FW', false],
    ])('T07-02: %s: no download, no file, no job', async (_name, from, subject, reason, known) => {
      const mail = mailOf('skip', { from: `Name <${from}>`, subject });
      const result = await service.ingest(mail);
      expectSafe(result.outcome === 'BO_QUA', 'T07-02: skipped message must be BO_QUA');
      expect(await stateOf('skip')).toEqual({
        id: result.emailId,
        state: 'BO_QUA',
        reason,
        stored: false,
        has_attachment: null,
        customer_id: known ? customerId : null,
        template_id: known ? template.id : null,
        template_version: known ? template.version : null,
        retry_count: 0,
        last_error: null,
        processed: true,
      });
      await expectHeaderColumns('skip', from.toLowerCase());
      expect(fetchCount(mail)).toBe(0);
      expect(store.puts).toBe(0);
      expect(await totals()).toEqual({ mails: 1, files: 0, jobs: 0 });
    });

    it('T07-14: a sender that is only a display name is stored as an empty sender', async () => {
      const mail = mailOf('forged', { from: `"${TMS_SENDER}"` });
      expect((await service.ingest(mail)).outcome).toBe('BO_QUA');
      expect((await stateOf('forged'))?.reason).toBe('NGUOI_GUI_LA');
      expectSafe((await rows())[0]?.sender === '', 'T07-14: sender must be empty');
      expect(fetchCount(mail)).toBe(0);
      expect(await totals()).toEqual({ mails: 1, files: 0, jobs: 0 });
    });
  });

  it('T07-03: stores the encrypted message, one MOI row and one job', async () => {
    const eml = await readFile(SAMPLE_PATH);
    await updateTemplate({ condition: TPBANK_TMS_TEMPLATE.condition });
    const blobs = new Map<string, Buffer>();
    const encrypted = new EncryptedEmlStore(
      {
        put: (key, body) => {
          blobs.set(key, body);
          return Promise.resolve();
        },
        get: (key) => Promise.resolve(blobs.get(key)!),
        delete: () => Promise.reject(new Error('nothing may be deleted here')),
        listDirs: () => Promise.reject(new Error('nothing may be listed here')),
        listFiles: () => Promise.reject(new Error('nothing may be listed here')),
        modifiedAt: (key) => Promise.resolve(blobs.has(key) ? new Date() : null),
      },
      { keys: new Map([[1, randomBytes(32)]]), currentKeyId: 1 },
    );
    const real = new EmailIngestService(
      testDb.db,
      env,
      templates,
      encrypted,
      queue,
      new EmlFilesInUse(),
    );

    const result = await real.ingest({
      sourceId: 'file:sample',
      threadId: null,
      receivedAt: RECEIVED_AT,
      headerBlock: splitHeaderBlock(eml),
      fetchRaw: () => Promise.resolve(eml),
    });

    expect(result.outcome).toBe('DA_LUU');
    const [row, ...others] = await rows();
    expect(others.length).toBe(0);
    expect(row?.id).toBe(result.emailId);
    expect([row?.state, row?.reason, row?.has_attachment]).toEqual(['MOI', null, false]);
    expect([row?.customer_id, row?.template_id]).toEqual([customerId, template.id]);
    expect(row?.processed_at === null).toBe(true);
    const key = row?.eml_path ?? '';
    expectSafe(
      key.startsWith('eml/2026/12/') && isEmlKeyOf(key, 'file:sample'),
      'T07-03: wrong eml_path',
    );
    expectSafe([...blobs.keys()].join() === key, 'T07-03: exactly one file, at eml_path');
    expectSafe(!blobs.get(key)!.includes('Subject:'), 'T07-03: the file must be encrypted');
    expectSafe((await encrypted.get(key)).equals(eml), 'T07-03: the file must be the message');
    expect(queue.ids).toEqual([result.emailId]);
  });

  it('T07-04: the same message again is DA_CO, without a download, a row or a job', async () => {
    const first = await service.ingest(mailOf('m1'));
    expect(first.outcome).toBe('DA_LUU');
    await expectHeaderColumns('m1', TMS_SENDER);
    const before = await stateOf('m1');

    const again = mailOf('m1');
    expect(await service.ingest(again)).toEqual({ outcome: 'DA_CO', emailId: first.emailId });
    expect(fetchCount(again)).toBe(0);
    expect(store.puts).toBe(1);
    expect(await stateOf('m1')).toEqual(before);
    expect(await totals()).toEqual({ mails: 1, files: 1, jobs: 1 });

    const skipped = await service.ingest(mailOf('m2', { subject: REPLY_SUBJECT }));
    const dupSkipped = await service.ingest(mailOf('m2'));
    expectSafe(
      isDeepStrictEqual(dupSkipped, { outcome: 'DA_CO', emailId: skipped.emailId }),
      'T07-04: duplicate skipped message must be DA_CO',
    );
    expect(await totals()).toEqual({ mails: 2, files: 1, jobs: 1 });
  });

  describe('T07-05: another message with the same Message-ID', () => {
    const messageId = '<shared@example.invalid>';

    it.each([
      ['(a) pass, then pass', 'pass', 'pass'],
      ['(d) pass, then fail', 'pass', 'fail'],
    ])('%s: TRUNG_RFC, nothing written', async (_name, firstDmarc, secondDmarc) => {
      const first = await service.ingest(mailOf('c1', { messageId, dmarc: firstDmarc }));
      const copy = mailOf('c2', { messageId, dmarc: secondDmarc });
      // The whole log stays, because `afterEach` checks every line.
      const { length: start } = logged;
      expect(await service.ingest(copy)).toEqual({
        outcome: 'TRUNG_RFC',
        emailId: first.emailId,
      });
      expect(fetchCount(copy)).toBe(0);
      expect(store.puts).toBe(1);
      expect(await totals()).toEqual({ mails: 1, files: 1, jobs: 1 });
      const ofCopy = logged.slice(start);
      expectSafe(
        ofCopy.includes(`email_message.id=${first.emailId})`) && !/shared|KPSC|@/.test(ofCopy),
        'T07-05: the log must hold only the id of the stored message',
      );
    });

    it('(b) fail, then pass: the real message is stored', async () => {
      const forged = await service.ingest(mailOf('c1', { messageId, dmarc: 'fail' }));
      expect(forged.outcome).toBe('DA_LUU');
      expect((await service.ingest(mailOf('c2', { messageId }))).outcome).toBe('DA_LUU');
      expect(await totals()).toEqual({ mails: 2, files: 2, jobs: 2 });
    });

    it('(c) BO_QUA, then pass: stored', async () => {
      const skipped = await service.ingest(mailOf('c1', { messageId, subject: REPLY_SUBJECT }));
      expectSafe(skipped.outcome === 'BO_QUA', 'T07-05: reply must be skipped');
      expect((await service.ingest(mailOf('c2', { messageId }))).outcome).toBe('DA_LUU');
      expect(await totals()).toEqual({ mails: 2, files: 1, jobs: 1 });
    });

    it('(c) BO_QUA that has a file, then pass: stored', async () => {
      // Only the state tells this row from a stored copy.
      await service.ingest(mailOf('c1', { messageId }));
      await testDb.db.update(emailMessages).set({ state: 'BO_QUA', reason: 'NGUOI_GUI_LA' });
      expect((await service.ingest(mailOf('c2', { messageId }))).outcome).toBe('DA_LUU');
      expect(await totals()).toEqual({ mails: 2, files: 2, jobs: 2 });
    });

    it('(e) LOI without a file, then pass: stored', async () => {
      store.failing = true;
      expect((await service.ingest(mailOf('c1', { messageId }))).outcome).toBe('LOI');
      store.failing = false;
      expect((await service.ingest(mailOf('c2', { messageId }))).outcome).toBe('DA_LUU');
      expect(await totals()).toEqual({ mails: 2, files: 1, jobs: 1 });
    });

    it.each([null, '  '])('(f) neither has a Message-ID (%j): both stored', async (none) => {
      expect((await service.ingest(mailOf('c1', { messageId: none }))).outcome).toBe('DA_LUU');
      expect((await service.ingest(mailOf('c2', { messageId: none }))).outcome).toBe('DA_LUU');
      expect(await totals()).toEqual({ mails: 2, files: 2, jobs: 2 });
    });

    it('a copy of another customer does not count', async () => {
      await createTemplate('other', [testSender('other')], otherCustomerId);
      await service.ingest(mailOf('c1', { messageId, from: testSender('other') }));
      expect((await service.ingest(mailOf('c2', { messageId }))).outcome).toBe('DA_LUU');
      expect(await totals()).toEqual({ mails: 2, files: 2, jobs: 2 });
    });
  });

  it.each([
    ['DMARC pass', { dmarc: 'pass' }, 'DA_LUU', 'MOI', null, 1],
    ['DMARC fail', { dmarc: 'fail' }, 'DA_LUU', 'MOI', null, 1],
    ['reply', { subject: REPLY_SUBJECT }, 'BO_QUA', 'BO_QUA', 'RE_FW', 0],
  ])('T07-06: template OFF, %s: no job', async (_name, opts, outcome, state, reason, files) => {
    await templates.setMode(SYSTEM, template.id, 'OFF');
    const mail = mailOf('off', opts);
    expect((await service.ingest(mail)).outcome).toBe(outcome);
    const row = await stateOf('off');
    expect([row?.state, row?.reason, row?.stored]).toEqual([state, reason, files === 1]);
    expect(fetchCount(mail)).toBe(files);
    expect(await totals()).toEqual({ mails: 1, files, jobs: 0 });
  });

  it('a message that fails DMARC still gets a job when the template is on', async () => {
    const result = await service.ingest(mailOf('m1', { dmarc: 'fail' }));
    expect(result.outcome).toBe('DA_LUU');
    await expectHeaderColumns('m1', TMS_SENDER, 'fail');
    expect(queue.ids).toEqual([result.emailId]);
  });

  describe('T07-07: the file cannot be stored', () => {
    const messageId = '<retry@example.invalid>';

    const failOnce = async () => {
      store.failing = true;
      const failed = await service.ingest(mailOf('m1', { messageId }));
      store.failing = false;
      expect(failed.outcome).toBe('LOI');
      return failed;
    };

    it('gives LOI once, then the next scan stores it on the same row', async () => {
      const failed = await failOnce();
      const before = await stateOf('m1');
      expect([before?.retry_count, before?.last_error]).toEqual([1, 'EML_STORE_FAILED']);
      expect(await totals()).toEqual({ mails: 1, files: 0, jobs: 0 });

      const retry = await service.ingest(mailOf('m1', { messageId }));
      expect(retry).toEqual({ outcome: 'DA_LUU', emailId: failed.emailId });
      expect(await stateOf('m1')).toEqual({
        ...before,
        state: 'MOI',
        stored: true,
        has_attachment: false,
        retry_count: 1,
        last_error: null,
      });
      expect(queue.ids).toEqual([failed.emailId]);
      expect(await totals()).toEqual({ mails: 1, files: 1, jobs: 1 });
    });

    it('counts every failure until the message is stored', async () => {
      store.failing = true;
      const failed = await service.ingest(mailOf('m1'));
      const failedState = {
        id: failed.emailId,
        state: 'LOI',
        reason: null,
        stored: false,
        has_attachment: null,
        customer_id: customerId,
        template_id: template.id,
        template_version: template.version,
        retry_count: 1,
        last_error: 'EML_STORE_FAILED',
        processed: false,
      };
      expect(failed.outcome).toBe('LOI');
      expect(await stateOf('m1')).toEqual(failedState);
      await expectHeaderColumns('m1', TMS_SENDER);
      expect(await totals()).toEqual({ mails: 1, files: 0, jobs: 0 });
      expectSafe(!LEAK.test(logged) && !logged.includes('eml/'), 'T07-07: the log leaks details');

      expect(await service.ingest(mailOf('m1'))).toEqual(failed);
      expect(await stateOf('m1')).toEqual({ ...failedState, retry_count: 2 });

      store.failing = false;
      expect(await service.ingest(mailOf('m1'))).toEqual({
        outcome: 'DA_LUU',
        emailId: failed.emailId,
      });
      expect(await stateOf('m1')).toEqual({
        ...failedState,
        state: 'MOI',
        stored: true,
        has_attachment: false,
        retry_count: 2,
        last_error: null,
      });
      expect(queue.ids).toEqual([failed.emailId]);
      expect(await totals()).toEqual({ mails: 1, files: 1, jobs: 1 });
    });

    it('gives TRUNG_RFC and removes the LOI row when a copy was stored in between', async () => {
      await failOnce();
      const copy = await service.ingest(mailOf('m2', { messageId }));
      expect(copy.outcome).toBe('DA_LUU');

      const retry = mailOf('m1', { messageId });
      expect(await service.ingest(retry)).toEqual({ outcome: 'TRUNG_RFC', emailId: copy.emailId });
      expect(fetchCount(retry)).toBe(0);
      expect((await rows()).map((r) => r.id)).toEqual([copy.emailId]);
      expect(queue.ids).toEqual([copy.emailId]);
      expect(store.stored.size).toBe(1);
    });

    it('also removes the LOI row when the copy is stored during the retry', async () => {
      await failOnce();
      let copyId = 0;
      const retry = mailOf('m1', {
        messageId,
        duringFetch: async () => {
          copyId = (await service.ingest(mailOf('m2', { messageId }))).emailId;
        },
      });
      expect(await service.ingest(retry)).toEqual({ outcome: 'TRUNG_RFC', emailId: copyId });
      expect((await rows()).map((r) => r.id)).toEqual([copyId]);
      expect(queue.ids).toEqual([copyId]);
    });

    it('also removes a LOI row that another run wrote after this run looked for one', async () => {
      const findBySender = templates.findBySender.bind(templates);
      let copyId = 0;
      // Between step 1 and step 5 of this run, another run fails and then a copy is stored.
      vi.spyOn(templates, 'findBySender').mockImplementationOnce(async (sender, tx) => {
        await failOnce();
        copyId = (await service.ingest(mailOf('m2', { messageId }))).emailId;
        return findBySender(sender, tx);
      });
      const late = mailOf('m1', { messageId });
      expect(await service.ingest(late)).toEqual({ outcome: 'TRUNG_RFC', emailId: copyId });
      expect(fetchCount(late)).toBe(0);
      expect((await rows()).map((row) => row.id)).toEqual([copyId]);
      expect(queue.ids).toEqual([copyId]);
      expect(await totals()).toEqual({ mails: 1, files: 1, jobs: 1 });
    });

    it('a LOI row becomes BO_QUA when the filter now skips the message', async () => {
      const failed = await failOnce();
      await updateTemplate({ condition: tmsTemplateDefinition([testSender('new')]).condition });
      const retry = mailOf('m1', { messageId });
      expect(await service.ingest(retry)).toEqual({ outcome: 'BO_QUA', emailId: failed.emailId });
      const row = await stateOf('m1');
      expect([row?.state, row?.reason, row?.last_error]).toEqual(['BO_QUA', 'NGUOI_GUI_LA', null]);
      expect([row?.customer_id, row?.template_id, row?.retry_count]).toEqual([null, null, 1]);
      expect(fetchCount(retry)).toBe(0);
      expect(await totals()).toEqual({ mails: 1, files: 0, jobs: 0 });
    });
  });

  it('T07-08: a failed download keeps only the error code', async () => {
    const fetchError = new Error(`cannot download the mail of ${testSender('victim')}`);
    const result = await service.ingest(mailOf('m1', { fetchError }));
    expect(result.outcome).toBe('LOI');
    const row = await stateOf('m1');
    expectSafe(row?.last_error === 'EML_FETCH_FAILED', 'T07-08: last_error must be the code');
    expect([row?.state, row?.retry_count]).toEqual(['LOI', 1]);
    expect(store.puts).toBe(0);
    expect(await totals()).toEqual({ mails: 1, files: 0, jobs: 0 });
    // The logger masks addresses, so look for the rest of the message too.
    expectSafe(
      logged.includes('code=EML_FETCH_FAILED') && !/victim|download|\[email\]/.test(logged),
      'T07-08: the log must hold only the error code',
    );
  });

  it('T07-09: a failed enqueue rolls the row back; the next scan stores it once', async () => {
    // The queue writes its job first, so a job that stays shows a write outside the transaction.
    queue.error = new Error(`cannot enqueue for ${TMS_SENDER}`);
    expect(await ingestErrorOf(() => service.ingest(mailOf('m1')))).toBe('clean');
    expect(await totals()).toEqual({ mails: 0, files: 0, jobs: 0 });

    queue.error = null;
    const result = await service.ingest(mailOf('m1'));
    expect(result.outcome).toBe('DA_LUU');
    expect(queue.ids).toEqual([result.emailId]);
    expect(await totals()).toEqual({ mails: 1, files: 1, jobs: 1 });
  });

  describe('T07-10: two runs at the same time', () => {
    const messageId = '<race@example.invalid>';

    // The other run finishes during the download, so these work on one PGlite connection too.
    it('(a) the same message is stored during the download: DA_CO, one row, one job', async () => {
      let first = 0;
      const late = mailOf('m1', {
        duringFetch: async () => {
          first = (await service.ingest(mailOf('m1'))).emailId;
          // Without the second look at the row, this change makes the late run fail.
          await updateTemplate({ customer_id: otherCustomerId });
        },
      });
      expect(await service.ingest(late)).toEqual({ outcome: 'DA_CO', emailId: first });
      expect(await totals()).toEqual({ mails: 1, files: 1, jobs: 1 });
    });

    it('(b) a copy is stored during the download: TRUNG_RFC, one row, one job', async () => {
      let first = 0;
      const late = mailOf('m1', {
        messageId,
        duringFetch: async () => {
          first = (await service.ingest(mailOf('m2', { messageId }))).emailId;
        },
      });
      expect(await service.ingest(late)).toEqual({ outcome: 'TRUNG_RFC', emailId: first });
      expect((await rows()).map((r) => r.id)).toEqual([first]);
      expect(queue.ids).toEqual([first]);
    });

    it.runIf(HAS_POSTGRES).each([
      ['(a) the same message', 'm1', 'DA_CO'],
      ['(b) two messages with one Message-ID', 'm2', 'TRUNG_RFC'],
    ])('PostgreSQL, %s: one row, one job', async (_name, waiterId, outcome) => {
      if (waiterId === 'm1') {
        // Commits with the first run. Only a second look at the row before the template is read
        // again gives DA_CO; falling through to ON CONFLICT would fail on the other customer.
        queue.duringEnqueue = async (tx) =>
          tx.update(emailTemplates).set({ customer_id: otherCustomerId });
      }
      const { blockerResult, waiterResult } = await raceBlockerThenWaiterOnAdvisoryLock(
        { db: testDb.db, lockKey: [ADVISORY_LOCKS.M5_EMAIL_CUSTOMER_NS, customerId] },
        () => service.ingest(mailOf('m1', { messageId })),
        () => service.ingest(mailOf(waiterId, { messageId })),
      );
      expect(blockerResult.outcome).toBe('DA_LUU');
      expect(waiterResult).toEqual({ outcome, emailId: blockerResult.emailId });
      expect((await rows()).map((r) => r.id)).toEqual([blockerResult.emailId]);
      expect(queue.ids).toEqual([blockerResult.emailId]);
    });
  });

  describe('#275: a mail whose file was deleted at the end of its retention time', () => {
    const messageId = '<expired@example.invalid>';

    const storeAndExpire = async (sourceId: string) => {
      const { outcome, emailId } = await service.ingest(mailOf(sourceId, { messageId }));
      expect(outcome).toBe('DA_LUU');
      await testDb.db.update(emailMessages).set({ eml_path: null, eml_deleted_at: new Date() });
      store.stored.clear();
      return emailId;
    };

    it('T01-11: the same mail again is DA_CO, without a download', async () => {
      const emailId = await storeAndExpire('m1');
      const again = mailOf('m1', { messageId });
      expect(await service.ingest(again)).toEqual({ outcome: 'DA_CO', emailId });
      expect([fetchCount(again), store.puts]).toEqual([0, 1]);
      expect(await totals()).toEqual({ mails: 1, files: 0, jobs: 1 });
    });

    it('T01-13: the same mail under another id is TRUNG_RFC, without a download or a row', async () => {
      const emailId = await storeAndExpire('m1');
      const renamed = mailOf('m2', { messageId });
      expect(await service.ingest(renamed)).toEqual({ outcome: 'TRUNG_RFC', emailId });
      expect([fetchCount(renamed), store.puts]).toEqual([0, 1]);
      expect(await totals()).toEqual({ mails: 1, files: 0, jobs: 1 });
    });

    it('T01-13: the copy is stored and expires during the download: TRUNG_RFC, without a file', async () => {
      let copyId = 0;
      const late = mailOf('m1', {
        messageId,
        duringFetch: async () => {
          copyId = await storeAndExpire('m2');
        },
      });
      const result = await service.ingest(late);
      expect(result).toEqual({ outcome: 'TRUNG_RFC', emailId: copyId });
      expect([fetchCount(late), store.puts, store.deletes]).toEqual([1, 2, 1]);
      expect(await totals()).toEqual({ mails: 1, files: 0, jobs: 1 });
    });

    it('T01-13: a failure that never had a file does not count as a copy', async () => {
      store.failing = true;
      expect((await service.ingest(mailOf('m1', { messageId }))).outcome).toBe('LOI');
      store.failing = false;
      expect((await service.ingest(mailOf('m2', { messageId }))).outcome).toBe('DA_LUU');
      expect(await totals()).toEqual({ mails: 2, files: 1, jobs: 1 });
    });
  });

  describe('T01-12: each run owns its file, and keeps it only with a row that points at it', () => {
    const messageId = '<leftover@example.invalid>';
    const unreadable = (opts: MailOptions = {}) =>
      mailOf('m1', { ...opts, headers: [`X-Filler: ${'a'.repeat(1_100_000)}`] });
    const kinds: [string, (opts?: MailOptions) => ReturnType<typeof mailOf>][] = [
      ['readable', (opts) => mailOf('m1', opts)],
      ['unreadable', unreadable],
    ];

    /** The mails whose files are left. Each file must also be the one of a row. */
    const expectFiles = async (...sourceIds: string[]) => {
      const left = [...store.stored.keys()].map((key) =>
        ['m1', 'm2'].find((id) => isEmlKeyOf(key, id)),
      );
      expectSafe(left.sort().join() === sourceIds.sort().join(), 'T01-12: wrong files are left');
      expectSafe(await isTraceable(), 'T01-12: a file has no row, or a row has no file');
    };

    /** `m1` is stored in the file store, then loses to its copy `m2`. */
    const loseToCopy = async () => {
      let copyId = 0;
      const late = mailOf('m1', {
        messageId,
        duringFetch: async () => {
          copyId = (await service.ingest(mailOf('m2', { messageId }))).emailId;
        },
      });
      const result = await service.ingest(late);
      expect(fetchCount(late)).toBe(1);
      expect(result).toEqual({ outcome: 'TRUNG_RFC', emailId: copyId });
      return copyId;
    };

    it('TRUNG_RFC: the file is deleted, and the one of the stored mail stays', async () => {
      await loseToCopy();
      await expectFiles('m2');
      expect(store.deletes).toBe(1);
      expect(await totals()).toEqual({ mails: 1, files: 1, jobs: 1 });
    });

    it.each(kinds)('DA_CO (%s): the file is deleted, not the one in use', async (_name, mail) => {
      let keptKey: string | undefined;
      const late = mail({
        duringFetch: async () => {
          await service.ingest(mail());
          [keptKey] = store.stored.keys();
        },
      });
      expect((await service.ingest(late)).outcome).toBe('DA_CO');
      await expectFiles('m1');
      expectSafe(store.stored.has(keptKey!), 'T01-12: the file of the first run must stay');
      expect([store.puts, store.deletes]).toEqual([2, 1]);
    });

    it('nothing is deleted when the copy is found before the download', async () => {
      await service.ingest(mailOf('m2', { messageId }));
      expect((await service.ingest(mailOf('m1', { messageId }))).outcome).toBe('TRUNG_RFC');
      await expectFiles('m2');
      expect(store.deletes).toBe(0);
    });

    it('a failed deletion still gives TRUNG_RFC and logs only the code', async () => {
      vi.spyOn(store, 'delete').mockRejectedValueOnce(new Error(`cannot delete of ${TMS_SENDER}`));
      const copyId = await loseToCopy();
      expect(store.stored.size).toBe(2);
      const line = `Unused email file not deleted (stored email_message.id=${copyId}, code=EML_DELETE_FAILED)`;
      expectSafe(logged.includes(line), 'T01-12: the log must hold the code of the failure');
    });

    it.each(kinds)(
      'a failed put that left a file (%s): LOI, without the file',
      async (_n, mail) => {
        const put = store.put.bind(store);
        vi.spyOn(store, 'put').mockImplementationOnce(async (key, eml) => {
          await put(key, eml);
          throw new Error(`cannot write of ${TMS_SENDER}`);
        });
        expect((await service.ingest(mail())).outcome).toBe('LOI');
        await expectFiles();
        expect((await service.ingest(mail())).outcome).toBe('DA_LUU');
        await expectFiles('m1');
      },
    );

    it('order 1: another run stores the same mail just before the deletion of this run', async () => {
      const [reached, release] = [createDeferred<void>(), createDeferred<void>()];
      const remove = store.delete.bind(store);
      vi.spyOn(store, 'delete').mockImplementationOnce(async (key) => {
        reached.resolve();
        await release.promise;
        return remove(key);
      });
      const slow = loseToCopy();
      await Promise.race([reached.promise, slow]);
      // The copy no longer counts, so the second run of `m1` stores it.
      await testDb.db.update(emailMessages).set({ state: 'BO_QUA', reason: 'NGUOI_GUI_LA' });
      const second = await service.ingest(mailOf('m1', { messageId }));
      release.resolve();
      await slow;

      expect(second.outcome).toBe('DA_LUU');
      await expectFiles('m1', 'm2');
      expect(await totals()).toEqual({ mails: 2, files: 2, jobs: 2 });
    });

    it('order 2: the file expires before a slow run of the same mail stores its own', async () => {
      const [fetching, release] = [createDeferred<void>(), createDeferred<void>()];
      const late = mailOf('m1', {
        duringFetch: () => {
          fetching.resolve();
          return release.promise;
        },
      });
      const slow = service.ingest(late);
      await fetching.promise;
      const { emailId } = await service.ingest(mailOf('m1'));
      const purged = await awaitSensitiveDb(
        'purge',
        moduleRef.get(EmailRetentionService).purge(new Date('2030-01-01Z')),
      );
      expect(purged).toEqual({ deleted: 1, failed: 0, orphans: 0 });
      release.resolve();

      expect(await slow).toEqual({ outcome: 'DA_CO', emailId });
      expect(store.puts).toBe(2);
      expect(await totals()).toEqual({ mails: 1, files: 0, jobs: 1 });
    });

    it('the last step fails, then a copy is stored first: no file is left without a row', async () => {
      queue.error = new Error('queue');
      expect(await ingestErrorOf(() => service.ingest(mailOf('m1', { messageId })))).toBe('clean');
      queue.error = null;
      expect(store.stored.size).toBe(0);

      expect((await service.ingest(mailOf('m2', { messageId }))).outcome).toBe('DA_LUU');
      expect((await service.ingest(mailOf('m1', { messageId }))).outcome).toBe('TRUNG_RFC');
      await expectFiles('m2');
    });

    /** The next transaction is committed, and its connection is lost before the answer. */
    const loseAnswer = () => {
      const transaction = testDb.db.transaction.bind(testDb.db);
      return vi.spyOn(testDb.db, 'transaction').mockImplementationOnce(async (run, config) => {
        await transaction(run, config);
        throw new Error(`connection lost for ${TMS_SENDER}`);
      });
    };

    it('an error after the commit: the file stays, because the row uses it', async () => {
      const spy = loseAnswer();
      const locks = await captureAdvisoryLocks(async () => {
        expect(await ingestErrorOf(() => service.ingest(mailOf('m1')))).toBe('clean');
      });
      expect(spy.mock.calls.length).toBe(2);
      // The second one waits for the end of the transaction whose result is not known.
      const lock = [ADVISORY_LOCKS.M5_EMAIL_CUSTOMER_NS, customerId];
      expect(locks).toEqual([lock, lock]);
      await expectFiles('m1');
      expect(store.deletes).toBe(0);
      const { id } = (await stateOf('m1'))!;
      expectSafe(
        logged.includes(`Email file kept (stored email_message.id=${id}, code=EML_IN_USE)`),
        'the log must tell why the file stays',
      );
      expect(await service.ingest(mailOf('m1'))).toEqual({ outcome: 'DA_CO', emailId: id });
    });

    it('an error after the commit of an unreadable mail: the file stays', async () => {
      loseAnswer();
      expect(await ingestErrorOf(() => service.ingest(unreadable()))).toBe('clean');
      await expectFiles('m1');
      expect(store.deletes).toBe(0);
    });

    // The write of an unreadable mail has no customer, so no lock tells when it has ended.
    it('an unreadable mail is committed only after its error: the row still has its file', async () => {
      const transaction = testDb.db.transaction.bind(testDb.db);
      let commit: () => Promise<unknown> = () => Promise.resolve();
      vi.spyOn(testDb.db, 'transaction').mockImplementationOnce((run, config) => {
        commit = () => transaction(run, config);
        return Promise.reject(new Error(`connection lost for ${TMS_SENDER}`));
      });
      expect(await ingestErrorOf(() => service.ingest(unreadable()))).toBe('clean');
      await awaitSensitiveDb('commit the mail', commit());
      await expectFiles('m1');
      expect(store.deletes).toBe(0);
      expectSafe(
        logged.includes('Email file kept (code=EML_RESULT_UNKNOWN, sqlstate=UNKNOWN)'),
        'the log must tell why the file stays',
      );
    });

    it.each([
      ['08006', 1],
      ['57P01', 1],
      ['40003', 1],
      ['23514', 0],
      ['57014', 0],
    ])('the write of an unreadable mail fails with %s: %i file left', async (code, left) => {
      const writer = service as unknown as { save(...args: unknown[]): Promise<number | null> };
      vi.spyOn(writer, 'save').mockRejectedValueOnce(
        Object.assign(new Error(`for ${TMS_SENDER}`), { severity: 'ERROR', code }),
      );
      expect(await ingestErrorOf(() => service.ingest(unreadable()))).toBe('clean');
      expect([store.stored.size, store.deletes]).toEqual([left, 1 - left]);
      expectSafe(
        logged.includes(`Email file kept (code=EML_RESULT_UNKNOWN, sqlstate=${code})`) ===
          (left === 1),
        'the log must tell why the file stays',
      );
    });

    it('another run stores the same mail between the error and the check: only its file stays', async () => {
      let keptKey: string | undefined;
      vi.spyOn(testDb.db, 'transaction').mockImplementationOnce(async () => {
        const [ownKey] = store.stored.keys();
        expect((await service.ingest(mailOf('m1'))).outcome).toBe('DA_LUU');
        keptKey = [...store.stored.keys()].find((key) => key !== ownKey);
        throw new Error(`connection lost for ${TMS_SENDER}`);
      });
      expect(await ingestErrorOf(() => service.ingest(mailOf('m1')))).toBe('clean');
      await expectFiles('m1');
      expectSafe(store.stored.has(keptKey!), 'T01-12: the file of the other run must stay');
      expect(await totals()).toEqual({ mails: 1, files: 1, jobs: 1 });
    });

    it('an error whose result cannot be checked: the file stays', async () => {
      loseAnswer().mockRejectedValueOnce(new Error(`no connection for ${TMS_SENDER}`));
      expect(await ingestErrorOf(() => service.ingest(mailOf('m1')))).toBe('clean');
      await expectFiles('m1');
      expect(store.deletes).toBe(0);
      expectSafe(
        logged.includes('Email file kept (code=EML_CHECK_FAILED, sqlstate=UNKNOWN)'),
        'the log must tell why the file stays',
      );
    });
  });

  describe('#286: the clean-up of files without a row, next to an ingest', () => {
    const HOUR_MS = 3_600_000;
    const START = new Date('2026-12-28T03:00:00Z');
    const LATER = new Date(START.getTime() + 25 * HOUR_MS);
    /** More than 24 months before `LATER`, in an earlier month. */
    const LONG_AGO = new Date('2024-06-10T00:00:00Z');
    const unreadable: MailOptions = { headers: [`X-Filler: ${'a'.repeat(1_100_000)}`] };
    const kinds: [string, MailOptions, number][] = [
      ['readable', {}, 1],
      ['headers that cannot be read', unreadable, 0],
    ];
    let lastAuditId: number;

    beforeEach(async () => {
      const [last] = await testDb.db
        .select({ id: auditLog.id })
        .from(auditLog)
        .orderBy(desc(auditLog.id))
        .limit(1);
      lastAuditId = Number(last?.id ?? 0);
      vi.useFakeTimers({ toFake: ['Date'], now: START });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    const oldMail = (opts: MailOptions) => mailOf('m1', { ...opts, receivedAt: LONG_AGO });
    /**
     * The clean-up of another process: it does not know which files this one is storing. So the locks
     * and the ages must do without that. `moduleRef` has the clean-up of the same process.
     */
    const retentionOfAnother = (db: Db = testDb.db) =>
      new EmailRetentionService(
        db,
        store,
        moduleRef.get(SettingsService),
        moduleRef.get(AuditService),
        new EmlFilesInUse(),
      );
    const ingestOfAnother = (db: Db = testDb.db) =>
      new EmailIngestService(db, env, templates, store, queue, new EmlFilesInUse());
    const purge = (now: Date) => awaitSensitiveDb('purge', retentionOfAnother().purge(now));
    /** A fixed label: the error of a query would hold keys. */
    const purgeResultOf = (retention: EmailRetentionService, now: Date) =>
      retention.purge(now).then(
        () => 'complete',
        (err: unknown) =>
          err instanceof Error && err.message === 'EMAIL_RETENTION_INCOMPLETE'
            ? err.message
            : 'another error',
      );
    /** The next deletion fails. The store carries it out only when the test calls the result. */
    const delayNextDelete = () => {
      const remove = store.delete.bind(store);
      const asked: string[] = [];
      vi.spyOn(store, 'delete').mockImplementationOnce((key) => {
        asked.push(key);
        return Promise.reject(new Error(`no answer for ${key}`));
      });
      return async () => {
        for (const key of asked) {
          await remove(key);
        }
        return asked.length;
      };
    };
    const lostFiles = async () =>
      (await rows()).filter((row) => !store.stored.has(row.eml_path ?? '')).length;
    /** The three numbers of each audit row of the clean-up in this test. */
    const recorded = async () => {
      const found = await testDb.db
        .select({ value: auditLog.new_value })
        .from(auditLog)
        .where(and(eq(auditLog.entity, 'email_retention'), gt(auditLog.id, lastAuditId)))
        .orderBy(asc(auditLog.id));
      return found.map(({ value }) => {
        const { deleted, failed, orphans } = JSON.parse(value!) as Record<string, unknown>;
        return { deleted, failed, orphans };
      });
    };
    const expectReadable = async (mail: ReturnType<typeof mailOf>) => {
      const [row] = await rows();
      const eml = await store.get(row!.eml_path!);
      expectSafe(eml.equals(await mail.fetchRaw()), 'the row must lead to the whole mail');
    };

    it.each(kinds)(
      'T10-07: the run stands still for 25 hours after its file, which is swept (%s)',
      async (_name, opts, jobs) => {
        let swept: unknown;
        store.duringPut = async () => {
          store.duringPut = null;
          vi.setSystemTime(LATER);
          swept = await purge(LATER);
        };
        expect(await ingestErrorOf(() => service.ingest(oldMail(opts)))).toBe('clean');
        expect(swept).toEqual({ deleted: 0, failed: 0, orphans: 1 });
        expect(await recorded()).toEqual([{ deleted: 0, failed: 0, orphans: 1 }]);
        expect(await totals()).toEqual({ mails: 0, files: 0, jobs: 0 });
        // The sweep, then the run itself.
        expect([store.puts, store.deletes]).toEqual([1, 2]);
        expectSafe(
          logged.includes('Email ingest failed (code=EML_FILE_NOT_THERE)') &&
            !logged.includes('Email file kept'),
          'T10-07: the log must hold the failure, and the file is not in doubt',
        );

        const again = oldMail(opts);
        expect((await service.ingest(again)).outcome).toBe('DA_LUU');
        expect(await totals()).toEqual({ mails: 1, files: 1, jobs });
        expect([store.puts, store.deletes]).toEqual([2, 2]);
        await expectReadable(again);
      },
    );

    it.each(kinds)(
      'R1: a row comes at most one hour after its file (%s)',
      async (_name, opts, jobs) => {
        const after = (ms: number) => {
          vi.setSystemTime(START);
          store.duringPut = () => Promise.resolve(vi.setSystemTime(START.getTime() + ms));
        };
        after(HOUR_MS + 1);
        expect(await ingestErrorOf(() => service.ingest(oldMail(opts)))).toBe('clean');
        expect(await totals()).toEqual({ mails: 0, files: 0, jobs: 0 });
        expect([store.puts, store.deletes]).toEqual([1, 1]);

        after(HOUR_MS);
        const inTime = oldMail(opts);
        expect((await service.ingest(inTime)).outcome).toBe('DA_LUU');
        expect(await totals()).toEqual({ mails: 1, files: 1, jobs });
        expect([store.puts, store.deletes]).toEqual([2, 1]);
        await expectReadable(inTime);
      },
    );

    it.each(kinds)(
      'T10-17: the clock of the store is 25 hours behind, and the file is swept at once (%s)',
      async (_name, opts, jobs) => {
        let swept: unknown;
        store.duringPut = async (key) => {
          store.duringPut = null;
          store.times.set(key, new Date(START.getTime() - 25 * HOUR_MS));
          swept = await purge(START);
        };
        expect(await ingestErrorOf(() => service.ingest(oldMail(opts)))).toBe('clean');
        expect(swept).toEqual({ deleted: 0, failed: 0, orphans: 1 });
        expect(await recorded()).toEqual([{ deleted: 0, failed: 0, orphans: 1 }]);
        expect(await totals()).toEqual({ mails: 0, files: 0, jobs: 0 });
        expect([store.puts, store.deletes]).toEqual([1, 2]);
        expectSafe(!logged.includes('Email file kept'), 'T10-17: the file is not in doubt');

        const again = oldMail(opts);
        expect((await service.ingest(again)).outcome).toBe('DA_LUU');
        expect(await totals()).toEqual({ mails: 1, files: 1, jobs });
        await expectReadable(again);
      },
    );

    it.each(kinds)(
      'T10-17: the store cannot tell whether the file is there: no row (%s)',
      async (_name, opts, jobs) => {
        const modifiedAt = vi
          .spyOn(store, 'modifiedAt')
          .mockRejectedValueOnce(new Error(`cannot check of ${TMS_SENDER}`));
        const locks = await captureAdvisoryLocks(async () => {
          expect(await ingestErrorOf(() => service.ingest(oldMail(opts)))).toBe('clean');
        });
        expect(modifiedAt.mock.calls.length).toBe(1);
        // No lock of the customer: the question comes first, and the file needs no second look.
        expect(locks).toEqual([]);
        expect(await totals()).toEqual({ mails: 0, files: 0, jobs: 0 });
        expect([store.puts, store.deletes]).toEqual([1, 1]);
        expectSafe(!logged.includes('Email file kept'), 'T10-17: the file is not in doubt');

        const again = oldMail(opts);
        expect((await service.ingest(again)).outcome).toBe('DA_LUU');
        expect(await totals()).toEqual({ mails: 1, files: 1, jobs });
        await expectReadable(again);
      },
    );

    // The store may delete long after its answer was given up, when no lock is held any more.
    it.each(kinds)(
      'T10-24: a deletion that failed for the sweep and is carried out after the run (%s)',
      async (_name, opts, jobs) => {
        const deleteNow = delayNextDelete();
        let swept: unknown;
        store.duringPut = async (key) => {
          store.duringPut = null;
          // The clock of the store is 23:59:55 behind. Ten seconds later the file is over 24 hours old.
          store.times.set(key, new Date(START.getTime() - 24 * HOUR_MS + 5_000));
          vi.setSystemTime(START.getTime() + 10_000);
          swept = await purgeResultOf(retentionOfAnother(), new Date());
        };
        const result = await ingestErrorOf(() => service.ingest(oldMail(opts)));
        expect(await deleteNow()).toBe(1);
        expect({ result, lost: await lostFiles() }).toEqual({ result: 'clean', lost: 0 });
        expect(swept).toBe('EMAIL_RETENTION_INCOMPLETE');
        expect(await recorded()).toEqual([{ deleted: 0, failed: 1, orphans: 0 }]);
        expect(await totals()).toEqual({ mails: 0, files: 0, jobs: 0 });
        // The run, then the late one. The one that failed did not reach the store.
        expect([store.puts, store.deletes]).toEqual([1, 2]);
        expectSafe(
          logged.includes('Unused email file not deleted (code=EML_DELETE_FAILED)') &&
            !logged.includes('Email file kept'),
          'T10-24: the log must tell of the deletion, and the file is not in doubt',
        );

        const again = oldMail(opts);
        expect((await service.ingest(again)).outcome).toBe('DA_LUU');
        expect(await totals()).toEqual({ mails: 1, files: 1, jobs });
        await expectReadable(again);
      },
    );

    describe('the clean-up of the same process leaves the file of a run alone, whatever the clock', () => {
      /** The row leads to its file, although the store carries out every deletion it was asked for. */
      const expectStored = async (
        mail: ReturnType<typeof mailOf>,
        jobs: number,
        run: { result: string; swept: string; deleteNow: () => Promise<number> },
      ) => {
        const { result, swept, deleteNow } = run;
        const asked = await deleteNow();
        expect({ result, swept, asked, lost: await lostFiles() }).toEqual({
          result: 'no error',
          swept: 'complete',
          asked: 0,
          lost: 0,
        });
        expect(await recorded()).toEqual([]);
        expect(await totals()).toEqual({ mails: 1, files: 1, jobs });
        expect([store.puts, store.deletes]).toEqual([1, 0]);
        await expectReadable(mail);
      };

      it.each(kinds)(
        'T10-27: the clock is 25 hours ahead when the sweep starts, and right before the file (%s)',
        async (_name, opts, jobs) => {
          const deleteNow = delayNextDelete();
          const [started, isPut] = [createDeferred<void>(), createDeferred<void>()];
          const listDirs = store.listDirs.bind(store);
          vi.spyOn(store, 'listDirs').mockImplementationOnce(async (...args) => {
            started.resolve();
            await isPut.promise;
            return listDirs(...args);
          });
          vi.setSystemTime(LATER);
          const swept = purgeResultOf(moduleRef.get(EmailRetentionService), new Date());
          await Promise.race([started.promise, swept]);
          vi.setSystemTime(START);
          store.duringPut = async () => {
            isPut.resolve();
            await swept;
          };
          const mail = oldMail(opts);
          const result = await ingestErrorOf(() => service.ingest(mail));
          await expectStored(mail, jobs, { result, swept: await swept, deleteNow });
        },
      );

      it.each(kinds)(
        'T10-28: the clock jumps 25 hours ahead after the file, and back before the row (%s)',
        async (_name, opts, jobs) => {
          const deleteNow = delayNextDelete();
          let swept = 'not run';
          store.duringPut = () => {
            const transaction = testDb.db.transaction.bind(testDb.db);
            // The next one is the one of the row: the file is stored, and the run has not ended.
            vi.spyOn(testDb.db, 'transaction').mockImplementationOnce(async (write, config) => {
              vi.setSystemTime(LATER);
              swept = await purgeResultOf(moduleRef.get(EmailRetentionService), new Date());
              vi.setSystemTime(START.getTime() + 10_000);
              return transaction(write, config);
            });
            return Promise.resolve();
          };
          const mail = oldMail(opts);
          const result = await ingestErrorOf(() => service.ingest(mail));
          await expectStored(mail, jobs, { result, swept, deleteNow });
        },
      );

      const ends = [
        { what: 'stores the mail', afterFile: () => {}, expected: 'no error', orphans: 0 },
        {
          what: 'is refused',
          afterFile: () => vi.setSystemTime(START.getTime() + HOUR_MS + 1),
          expected: 'clean',
          orphans: 1,
        },
        {
          what: 'cannot store the file',
          afterFile: () => {
            throw new Error('no answer');
          },
          expected: 'no error',
          orphans: 1,
        },
        {
          what: 'cannot write the row',
          afterFile: () =>
            vi
              .spyOn(testDb.db, 'transaction')
              .mockRejectedValueOnce(new Error(`connection lost for ${TMS_SENDER}`)),
          expected: 'clean',
          orphans: 1,
        },
      ];
      it.each(ends.flatMap((end) => kinds.map(([kind, opts]) => ({ ...end, kind, opts }))))(
        'T10-29: a run that $what has ended: a file that it leaves is swept later ($kind)',
        async ({ afterFile, expected, orphans, opts }) => {
          const { keys } = moduleRef.get(EmlFilesInUse);
          let during: unknown;
          store.duringPut = async (key) => {
            during = [keys.size, keys.has(key)];
            // The run cannot delete its file either.
            store.undeletable.add(key);
            await Promise.resolve();
            afterFile();
          };
          expect(await ingestErrorOf(() => service.ingest(oldMail(opts)))).toBe(expected);
          expect({ during, after: keys.size }).toEqual({ during: [1, true], after: 0 });
          expect(store.stored.size).toBe(1);

          store.undeletable.clear();
          const counts = await awaitSensitiveDb(
            'purge',
            moduleRef.get(EmailRetentionService).purge(LATER),
          );
          expect(counts).toEqual({ deleted: 1 - orphans, failed: 0, orphans });
          expect(store.stored.size).toBe(0);
        },
      );

      const captureState = () =>
        captureEmailState({ db: testDb.db, store, queue, logs: () => logged });

      const expectedStoredRow = (id: number, opts: MailOptions, emlPath: string) =>
        opts === unreadable
          ? expectedNewEmailRow({
              id,
              gmail_message_id: 'm1',
              gmail_thread_id: 'thread-1',
              sender: '',
              subject: '',
              received_at: LONG_AGO,
              eml_path: matchValue((value) => value === emlPath && isEmlKeyOf(value ?? '', 'm1')),
              state: 'HANG_DOI_TAY',
              reason: 'LOI_HE_THONG',
              last_error: 'EML_READ_FAILED',
              processed_at: START,
              first_processed_at: START,
              created_at: START,
              updated_at: START,
            })
          : expectedNewEmailRow({
              id,
              gmail_message_id: 'm1',
              rfc_message_id: '<m1@example.invalid>',
              gmail_thread_id: 'thread-1',
              sender: TMS_SENDER.toLowerCase(),
              recipients: [testSender('alerts'), testSender('second'), testSender('copy')],
              subject: 'TPBank KPSC VTM 00900001',
              received_at: LONG_AGO,
              header_date: HEADER_DATE,
              auth_result: { spf: 'pass', dkim: 'pass', dmarc: 'pass' },
              eml_path: matchValue((value) => value === emlPath && isEmlKeyOf(value ?? '', 'm1')),
              has_attachment: false,
              state: 'MOI',
              customer_id: customerId,
              template_id: template.id,
              template_version: template.version,
              created_at: START,
              updated_at: START,
            });

      const expectedFailedStoreRow = (id: number, opts: MailOptions) =>
        opts === unreadable
          ? expectedNewEmailRow({
              id,
              gmail_message_id: 'm1',
              gmail_thread_id: 'thread-1',
              sender: '',
              subject: '',
              received_at: LONG_AGO,
              state: 'LOI',
              retry_count: 1,
              last_error: 'EML_STORE_FAILED',
              created_at: START,
              updated_at: START,
            })
          : expectedNewEmailRow({
              id,
              gmail_message_id: 'm1',
              rfc_message_id: '<m1@example.invalid>',
              gmail_thread_id: 'thread-1',
              sender: TMS_SENDER.toLowerCase(),
              recipients: [testSender('alerts'), testSender('second'), testSender('copy')],
              subject: 'TPBank KPSC VTM 00900001',
              received_at: LONG_AGO,
              header_date: HEADER_DATE,
              auth_result: { spf: 'pass', dkim: 'pass', dmarc: 'pass' },
              state: 'LOI',
              customer_id: customerId,
              template_id: template.id,
              template_version: template.version,
              retry_count: 1,
              last_error: 'EML_STORE_FAILED',
              created_at: START,
              updated_at: START,
            });

      it.each(kinds)(
        'T316-05: adds the key only right before put, not while downloading (%s)',
        async (name, opts, jobs) => {
          const { keys } = moduleRef.get(EmlFilesInUse);
          const expectedFileHash = sha256Hex(await oldMail(opts).fetchRaw());
          const before = await captureState();
          const [fetching, releaseFetch] = [createDeferred<void>(), createDeferred<void>()];
          const [putting, releasePut] = [createDeferred<void>(), createDeferred<void>()];
          let putKey: string | undefined;
          let keysAtPutStart: string[] = [];
          const put = store.put.bind(store);
          vi.spyOn(store, 'put').mockImplementationOnce(async (key, eml) => {
            putKey = key;
            keysAtPutStart = [...keys];
            putting.resolve();
            await releasePut.promise;
            return put(key, eml);
          });

          const run = service.ingest(
            oldMail({
              ...opts,
              duringFetch: () => {
                fetching.resolve();
                return releaseFetch.promise;
              },
            }),
          );
          let result: Awaited<typeof run>;
          try {
            await Promise.race([fetching.promise, run]);
            expect(keys.size).toBe(0);

            releaseFetch.resolve();
            await Promise.race([putting.promise, run]);
            expectSafe(
              putKey !== undefined &&
                isEmlKeyOf(putKey, 'm1') &&
                keysAtPutStart.length === 1 &&
                keysAtPutStart[0] === putKey &&
                keys.size === 1 &&
                keys.has(putKey),
              'T316-05: the list must hold only the key of m1 being written as soon as put starts',
            );

            releasePut.resolve();
            result = await run;
          } finally {
            releaseFetch.resolve();
            releasePut.resolve();
            await run.catch(() => {});
          }
          expect(keys.size).toBe(0);
          const after = await captureState();
          const addedRows = [...after.rows.values()].filter((row) => !before.rows.has(row.id));
          expect(addedRows.length).toBe(1);
          const addedId = addedRows[0]!.id;
          expect(result).toEqual({ outcome: 'DA_LUU', emailId: addedId });
          expectEmailStateChanges(
            before,
            after,
            {
              addedRows: [expectedStoredRow(addedId, opts, putKey!)],
              files: {
                added: [
                  {
                    key: (key) => key === putKey && isEmlKeyOf(key, 'm1'),
                    hash: expectedFileHash,
                  },
                ],
              },
              storeOps: { puts: 1 },
              queuedIds: jobs === 1 ? [addedId] : [],
              logs:
                jobs === 1
                  ? []
                  : [
                      `[EmailIngestService] Email stored but not readable (email_message.id=${addedId}, code=EML_READ_FAILED)`,
                    ],
            },
            `T316-05 (${name})`,
          );
        },
      );

      it.each(kinds)(
        'T316-06: a failed put that left a file keeps its key in use until the run ends (%s)',
        async (name, opts) => {
          const { keys } = moduleRef.get(EmlFilesInUse);
          const before = await captureState();
          const put = store.put.bind(store);
          let putKey: string | undefined;
          vi.spyOn(store, 'put').mockImplementationOnce(async (key, eml) => {
            putKey = key;
            await put(key, eml);
            throw new Error(`lost answer for ${TMS_SENDER}`);
          });
          let keysDuringDelete: string[] = [];
          let deletedKey: string | undefined;
          let existedDuringDelete = false;
          const remove = store.delete.bind(store);
          vi.spyOn(store, 'delete').mockImplementationOnce(async (key) => {
            deletedKey = key;
            existedDuringDelete = store.stored.has(key);
            keysDuringDelete = [...keys];
            return remove(key);
          });
          let keysAfterSave: string[] = [];
          let rowExistsAfterSave = false;
          let deletesAtSave = -1;
          const writer = service as unknown as {
            save(...args: unknown[]): Promise<number | null>;
          };
          const save = writer.save.bind(service);
          vi.spyOn(writer, 'save').mockImplementationOnce(async (...args) => {
            deletesAtSave = store.deletes;
            const savedId = await save(...args);
            rowExistsAfterSave =
              savedId !== null && (await rows()).some((row) => row.id === savedId);
            keysAfterSave = [...keys];
            return savedId;
          });

          const result = await service.ingest(oldMail(opts));
          expect(keys.size).toBe(0);
          const after = await captureState();
          const addedRows = [...after.rows.values()].filter((row) => !before.rows.has(row.id));
          expect(addedRows.length).toBe(1);
          const addedId = addedRows[0]!.id;
          expect(result).toEqual({ outcome: 'LOI', emailId: addedId });
          expectSafe(
            putKey !== undefined &&
              isEmlKeyOf(putKey, 'm1') &&
              deletedKey === putKey &&
              existedDuringDelete &&
              keysDuringDelete.length === 1 &&
              keysDuringDelete[0] === putKey &&
              deletesAtSave === 1 &&
              rowExistsAfterSave &&
              keysAfterSave.length === 1 &&
              keysAfterSave[0] === putKey,
            'T316-06: the key of m1 must stay in use during discardFile and after LOI save completes',
          );
          expectEmailStateChanges(
            before,
            after,
            {
              addedRows: [expectedFailedStoreRow(addedId, opts)],
              storeOps: { puts: 1, deletes: 1 },
              logs: [
                `[EmailIngestService] Email not stored (email_message.id=${addedId}, code=EML_STORE_FAILED)`,
              ],
            },
            `T316-06 (${name})`,
          );
        },
      );

      it('M5: two concurrent runs of the same mail keep independent keys until each finishes', async () => {
        const { keys } = moduleRef.get(EmlFilesInUse);
        const expectedFileHash = sha256Hex(await oldMail({}).fetchRaw());
        const before = await captureState();
        const started = [createDeferred<void>(), createDeferred<void>()];
        const release = [createDeferred<void>(), createDeferred<void>()];
        const putKeys: string[] = [];
        const put = store.put.bind(store);
        vi.spyOn(store, 'put').mockImplementation(async (key, eml) => {
          const idx = putKeys.length;
          putKeys.push(key);
          started[idx]!.resolve();
          await release[idx]!.promise;
          return put(key, eml);
        });

        const first = service.ingest(oldMail({}));
        let second: ReturnType<EmailIngestService['ingest']> | undefined;
        let firstResult: Awaited<typeof first>;
        let secondResult: Awaited<typeof first>;
        try {
          // Wait for the first run to enter `put` before starting the second run so ordering is deterministic.
          await Promise.race([started[0]!.promise, first]);
          expectSafe(
            putKeys.length === 1 &&
              isEmlKeyOf(putKeys[0]!, 'm1') &&
              keys.size === 1 &&
              keys.has(putKeys[0]!),
            'M5: first run must hold its own key in filesInUse before second run starts',
          );

          second = service.ingest(oldMail({}));
          await Promise.race([started[1]!.promise, second]);
          expectSafe(
            putKeys.length === 2 &&
              putKeys[0] !== putKeys[1] &&
              isEmlKeyOf(putKeys[1]!, 'm1') &&
              keys.size === 2 &&
              keys.has(putKeys[0]!) &&
              keys.has(putKeys[1]!),
            'M5: both concurrent runs must hold their own distinct keys in filesInUse',
          );

          release[0]!.resolve();
          firstResult = await first;
          expectSafe(
            keys.size === 1 && !keys.has(putKeys[0]!) && keys.has(putKeys[1]!),
            'M5: finishing the first run must leave the second run key in filesInUse',
          );

          release[1]!.resolve();
          secondResult = await second;
        } finally {
          release[0]!.resolve();
          release[1]!.resolve();
          await Promise.allSettled(second ? [first, second] : [first]);
        }

        expect(keys.size).toBe(0);
        const after = await captureState();
        const addedRows = [...after.rows.values()].filter((row) => !before.rows.has(row.id));
        expect(addedRows.length).toBe(1);
        const addedId = addedRows[0]!.id;
        expect([firstResult, secondResult]).toEqual([
          { outcome: 'DA_LUU', emailId: addedId },
          { outcome: 'DA_CO', emailId: addedId },
        ]);
        expectEmailStateChanges(
          before,
          after,
          {
            addedRows: [expectedStoredRow(addedId, {}, putKeys[0]!)],
            files: {
              added: [
                {
                  key: (key) => key === putKeys[0] && isEmlKeyOf(key, 'm1'),
                  hash: expectedFileHash,
                },
              ],
            },
            storeOps: { puts: 2, deletes: 1 },
            queuedIds: [addedId],
            logs: [],
          },
          'M5 concurrent ingest',
        );
      });
    });

    describe('T316-04: distinct log codes for refused rows and database errors', () => {
      const captureState = () =>
        captureEmailState({ db: testDb.db, store, queue, logs: () => logged });

      it.each<[string, () => void]>([
        [
          'EML_ROW_TOO_LATE',
          () => {
            store.duringPut = () =>
              Promise.resolve(vi.setSystemTime(START.getTime() + HOUR_MS + 1));
          },
        ],
        [
          'EML_FILE_NOT_THERE',
          () => {
            vi.spyOn(store, 'modifiedAt').mockResolvedValueOnce(null);
          },
        ],
        [
          'EML_FILE_NOT_CHECKED',
          () => {
            vi.spyOn(store, 'modifiedAt').mockRejectedValueOnce(
              new Error(`store error for ${TMS_SENDER}`),
            );
          },
        ],
        [
          'EML_FILE_TOO_OLD',
          () => {
            store.duringPut = (key) =>
              Promise.resolve(store.times.set(key, new Date(START.getTime() - 12 * HOUR_MS - 1)));
          },
        ],
      ])('logs %s and throws clean EmailIngestError', async (code, arrange) => {
        arrange();
        const before = await captureState();
        expect(await ingestErrorOf(() => service.ingest(oldMail({})))).toBe('clean');
        const after = await captureState();
        expectEmailStateChanges(
          before,
          after,
          {
            storeOps: { puts: 1, deletes: 1 },
            logs: [`[EmailIngestService] Email ingest failed (code=${code})`],
          },
          `T316-04 (${code})`,
        );
      });

      it('logs SQLSTATE for a database error and throws clean EmailIngestError', async () => {
        const writer = service as unknown as { save(...args: unknown[]): Promise<number | null> };
        vi.spyOn(writer, 'save').mockRejectedValueOnce(
          Object.assign(new Error(`forced failure for ${TMS_SENDER}`), {
            severity: 'ERROR',
            code: '55P03',
          }),
        );
        const before = await captureState();
        expect(await ingestErrorOf(() => service.ingest(oldMail({})))).toBe('clean');
        const after = await captureState();
        expectEmailStateChanges(
          before,
          after,
          {
            storeOps: { puts: 1, deletes: 1 },
            logs: ['[EmailIngestService] Email ingest failed (code=55P03)'],
          },
          'T316-04 (55P03)',
        );
      });
    });

    it.each(kinds)(
      'T10-25: a row only for a file that is at most 12 hours old for the store (%s)',
      async (_name, opts, jobs) => {
        const fileOf = (age: number) => {
          store.duringPut = (key) =>
            Promise.resolve(store.times.set(key, new Date(START.getTime() - age)));
        };
        fileOf(12 * HOUR_MS + 1);
        expect(await ingestErrorOf(() => service.ingest(oldMail(opts)))).toBe('clean');
        expect(await totals()).toEqual({ mails: 0, files: 0, jobs: 0 });
        expect([store.puts, store.deletes]).toEqual([1, 1]);
        expectSafe(!logged.includes('Email file kept'), 'T10-25: the file is not in doubt');

        fileOf(12 * HOUR_MS);
        const inTime = oldMail(opts);
        expect((await service.ingest(inTime)).outcome).toBe('DA_LUU');
        expect(await totals()).toEqual({ mails: 1, files: 1, jobs });
        expect([store.puts, store.deletes]).toEqual([2, 1]);
        await expectReadable(inTime);
      },
    );

    it.each(kinds)(
      'T10-25: a store whose clock is 25 hours ahead: the row is written (%s)',
      async (_name, opts, jobs) => {
        store.duringPut = (key) => Promise.resolve(store.times.set(key, LATER));
        const mail = oldMail(opts);
        expect((await service.ingest(mail)).outcome).toBe('DA_LUU');
        expect(await totals()).toEqual({ mails: 1, files: 1, jobs });
        expect([store.puts, store.deletes]).toEqual([1, 0]);
        await expectReadable(mail);
      },
    );

    it.each(kinds)(
      'T10-17: the clock went back after the file was written: no row (%s)',
      async (_name, opts) => {
        store.duringPut = () => Promise.resolve(vi.setSystemTime(START.getTime() - 1));
        expect(await ingestErrorOf(() => service.ingest(oldMail(opts)))).toBe('clean');
        expect(await totals()).toEqual({ mails: 0, files: 0, jobs: 0 });
        expect([store.puts, store.deletes]).toEqual([1, 1]);
      },
    );

    it.each(kinds)('R1: a download of two hours does not count (%s)', async (_n, opts, jobs) => {
      const duringFetch = () => Promise.resolve(vi.setSystemTime(START.getTime() + 2 * HOUR_MS));
      const slow = oldMail({ ...opts, duringFetch });
      expect((await service.ingest(slow)).outcome).toBe('DA_LUU');
      expect(await totals()).toEqual({ mails: 1, files: 1, jobs });
      expect([store.puts, store.deletes]).toEqual([1, 0]);
      await expectReadable(slow);
    });

    it.each(kinds)(
      '#303: a mail over the size limit has no file, so no deadline (%s)',
      async (_name, opts) => {
        const duringFetch = () => Promise.resolve(vi.setSystemTime(LATER));
        const mail = oldMail({ ...opts, duringFetch, fetchError: new MailTooLargeError() });
        expect((await service.ingest(mail)).outcome).toBe('DA_LUU');
        const row = await stateOf('m1');
        expect([row?.state, row?.stored]).toEqual(['HANG_DOI_TAY', false]);
        expect(await totals()).toEqual({ mails: 1, files: 0, jobs: 0 });
        expect([store.puts, store.deletes]).toEqual([0, 0]);
      },
    );

    it('T10-14: the process ends after the file: the next run stores the mail, both files go', async () => {
      const stopped = createDeferred<void>();
      store.duringPut = () => {
        store.duringPut = null;
        stopped.resolve();
        return new Promise(() => {});
      };
      void ingestOfAnother().ingest(oldMail({}));
      await stopped.promise;
      expect((await service.ingest(oldMail({}))).outcome).toBe('DA_LUU');
      expect(await totals()).toEqual({ mails: 1, files: 2, jobs: 1 });

      expect(await purge(LATER)).toEqual({ deleted: 1, failed: 0, orphans: 1 });
      expect(await recorded()).toEqual([{ deleted: 1, failed: 0, orphans: 1 }]);
      expect(await totals()).toEqual({ mails: 1, files: 0, jobs: 1 });
      expect([store.puts, store.deletes]).toEqual([2, 2]);
      expect((await stateOf('m1'))?.stored).toBe(false);
    });

    /**
     * The advisory locks of each transaction, in order, `modifiedAt` for the question to the store,
     * and `select` for its first other read.
     */
    const transactionsOf = async (run: () => Promise<unknown>) => {
      const dialect = new PgDialect();
      const steps = new Map<unknown, string[]>();
      let current: unknown;
      const add = (tx: unknown, step: string) => {
        if (tx instanceof PgTransaction) {
          current = tx;
          steps.set(tx, [...(steps.get(tx) ?? []), step]);
        }
      };
      const modifiedAt = store.modifiedAt.bind(store);
      // eslint-disable-next-line @typescript-eslint/unbound-method
      const { execute, select } = PgDatabase.prototype;
      const spies = [
        vi.spyOn(store, 'modifiedAt').mockImplementation((key) => {
          add(current, 'modifiedAt');
          return modifiedAt(key);
        }),
        vi.spyOn(PgDatabase.prototype, 'execute').mockImplementation(function (
          this: PgDatabase<never>,
          query: unknown,
        ) {
          const { sql: text, params } = dialect.sqlToQuery((query as SQLWrapper).getSQL());
          const lock = /pg_advisory_xact_lock(_shared)?\(/.exec(text);
          if (lock) {
            add(this, `${lock[1] ? 'shared' : 'alone'} ${params.join()}`);
          }
          return execute.call(this, query as never);
        }),
        vi.spyOn(PgDatabase.prototype, 'select').mockImplementation(function (
          this: PgDatabase<never>,
          ...args: unknown[]
        ) {
          add(this, 'select');
          return select.apply(this, args as never);
        }),
      ];
      try {
        await run();
      } finally {
        for (const spy of spies) {
          spy.mockRestore();
        }
      }
      return [...steps.values()].map((list) => list.filter((step, i) => step !== list[i - 1]));
    };

    describe('R1: a transaction that may write a file name takes the shared lock first', () => {
      const files = 'shared 5003,0';
      const customer = () => `alone 5001,${customerId}`;
      const messageId = '<same@example.invalid>';

      it.each([
        ['DA_LUU', 'm1', {}],
        ['DA_CO', 'm1', {}],
        ['TRUNG_RFC', 'm2', { messageId }],
      ])('readable headers, %s', async (outcome, otherId, opts) => {
        let isOther = outcome === 'DA_LUU';
        let result: string | undefined;
        const transactions = await transactionsOf(async () => {
          const duringFetch = async () => {
            if (!isOther) {
              isOther = true;
              await service.ingest(mailOf(otherId, opts));
            }
          };
          result = (await service.ingest(mailOf('m1', { ...opts, duringFetch }))).outcome;
        });
        expect(result).toBe(outcome);
        // The other run, which stores the mail, takes the same ones.
        // With the file lock held, nothing can delete the file any more, so one look is enough.
        expect(transactions.map((steps) => steps.slice(0, 4))).toEqual(
          Array(outcome === 'DA_LUU' ? 1 : 2).fill([files, 'modifiedAt', customer(), 'select']),
        );
        expect(await totals()).toEqual({ mails: 1, files: 1, jobs: 1 });
      });

      it('headers that cannot be read', async () => {
        const transactions = await transactionsOf(() => service.ingest(mailOf('m1', unreadable)));
        expect(transactions).toEqual([[files, 'modifiedAt']]);
        expect(await totals()).toEqual({ mails: 1, files: 1, jobs: 0 });
      });

      it.each([
        ['too large', { fetchError: new MailTooLargeError() }, 1],
        ['too large, unreadable', { ...unreadable, fetchError: new MailTooLargeError() }, 0],
        ['not downloaded', { fetchError: new Error('offline') }, 0],
        ['not downloaded, unreadable', { ...unreadable, fetchError: new Error('offline') }, 0],
      ])('a mail without a file never takes it (%s)', async (_name, opts, count) => {
        const transactions = await transactionsOf(() => service.ingest(mailOf('m1', opts)));
        expect(transactions.map(([first]) => first)).toEqual(Array(count).fill(customer()));
        expect(transactions.flat().includes('modifiedAt')).toBe(false);
        expect(await totals()).toEqual({ mails: 1, files: 0, jobs: 0 });
      });
    });

    it.each([
      ['stores a mail', 1, () => service.ingest(mailOf('m1'))],
      ['stores a mail without readable headers', 1, () => service.ingest(mailOf('m1', unreadable))],
      [
        'finds a copy before the download',
        2,
        async () => {
          const messageId = '<same@example.invalid>';
          await service.ingest(mailOf('m2', { messageId }));
          expect((await service.ingest(mailOf('m1', { messageId }))).outcome).toBe('TRUNG_RFC');
        },
      ],
      [
        'looks for the row after an error',
        2,
        async () => {
          queue.error = new Error('queue');
          expect(await ingestErrorOf(() => service.ingest(mailOf('m1')))).toBe('clean');
        },
      ],
    ])('T10-23: read committed, whatever the default: a run that %s', async (_n, count, run) => {
      const transaction = vi.spyOn(testDb.db, 'transaction');
      await run();
      expect(transaction.mock.calls.map(([, config]) => config)).toEqual(
        Array(count).fill({ isolationLevel: 'read committed' }),
      );
    });

    describe.runIf(HAS_POSTGRES)('PostgreSQL', () => {
      /** Runs `action` once, after the row is written and before its transaction commits. */
      const beforeCommit = (kind: string, action: () => Promise<unknown>) => {
        if (kind === 'readable') {
          queue.duringEnqueue = action;
          return;
        }
        const writer = service as unknown as {
          save(...args: unknown[]): Promise<number | null>;
        };
        const save = writer.save.bind(service);
        vi.spyOn(writer, 'save').mockImplementationOnce(async (...args) => {
          const id = await save(...args);
          await action();
          return id;
        });
      };

      it.each(kinds)(
        'T10-08: the sweep comes between the row and its commit: the file stays (%s)',
        async (name, opts, jobs) => {
          let swept = 'not run';
          let during: unknown;
          const sweep = async () => {
            swept = await purgeResultOf(retentionOfAnother(), LATER);
            during = { files: store.stored.size, deletes: store.deletes };
          };
          beforeCommit(name, sweep);
          const mail = oldMail(opts);
          expect((await service.ingest(mail)).outcome).toBe('DA_LUU');
          expect(swept).toBe('EMAIL_RETENTION_INCOMPLETE');
          expect(during).toEqual({ files: 1, deletes: 0 });
          expect(await recorded()).toEqual([{ deleted: 0, failed: 1, orphans: 0 }]);
          expect(await totals()).toEqual({ mails: 1, files: 1, jobs });
          expect([store.puts, store.deletes]).toEqual([1, 0]);
          await expectReadable(mail);
          expectSafe(
            logged.includes('Email file sweep stopped (code=EML_SWEEP_LOCK_TIMEOUT)') &&
              logged.includes('Email retention stopped early (deleted=0, failed=1, orphans=0)'),
            'T10-08: the log must tell why the sweep ended',
          );
        },
      );

      /** The same database, through connections of its own. */
      const openPool = async (options = '') => {
        const [current] = extractRows<{ name: string }>(
          await testDb.db.execute(sql`SELECT current_database() AS name`),
        );
        const url = new URL(
          pgUrlOf(process.env['TEST_DATABASE_URL']!, { database: current!.name }),
        );
        if (options !== '') {
          url.searchParams.set('options', options);
        }
        return createDb({ kind: 'pg', url: url.toString(), connectionTimeoutMillis: 3000 });
      };
      /** Its transactions are `repeatable read` by default. */
      const openRepeatableRead = async () => {
        const pool = await openPool('-c default_transaction_isolation=repeatable\\ read');
        const level = extractRows(await pool.db.execute(sql`SHOW default_transaction_isolation`));
        expect(level).toEqual([{ default_transaction_isolation: 'repeatable read' }]);
        return pool;
      };

      /** The next question to the store for a file gets its answer only after `release`. */
      const holdNextAnswer = () => {
        const [asked, release] = [createDeferred<void>(), createDeferred<void>()];
        const modifiedAt = store.modifiedAt.bind(store);
        vi.spyOn(store, 'modifiedAt').mockImplementationOnce(async (key) => {
          // As of the question: what happens to the file meanwhile is not in the answer.
          const answer = await modifiedAt(key);
          asked.resolve();
          await release.promise;
          return answer;
        });
        return { asked: asked.promise, release: () => release.resolve() };
      };

      /** The entries of `pg_locks` for one advisory lock of this database. */
      const isLock = ([classId, objId]: readonly [number, number]) => sql`
        locktype = 'advisory' AND classid = ${classId} AND objid = ${objId}
          AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;
      /** `vi.waitFor` moves a fake clock on by `interval` at each look, the first one included. */
      const waitForLockWaiter = (lock: readonly [number, number]) =>
        vi.waitFor(
          async () => {
            const waiting = extractRows(
              await testDb.db.execute(
                sql`SELECT 1 AS waiting FROM pg_locks WHERE NOT granted AND ${isLock(lock)}`,
              ),
            );
            expect(waiting.length).toBe(1);
          },
          { timeout: 5_000, interval: 15 },
        );

      it.each(kinds)(
        'T10-16: the row is committed while the sweep waits for the lock: the file stays (%s)',
        async (name, opts, jobs) => {
          const sweeper = await openRepeatableRead();
          let swept: Promise<unknown> = Promise.resolve('not run');
          try {
            const retention = retentionOfAnother(sweeper.db);
            let seen: string | undefined;
            beforeCommit(name, async () => {
              let isDone = false;
              seen = await waitForRefusedTryLock(
                ADVISORY_LOCKS.M5_EMAIL_FILES,
                () => {
                  swept = retention
                    .purge(LATER)
                    // The error of a query would hold keys.
                    .catch(() => 'failed')
                    .finally(() => {
                      isDone = true;
                    });
                },
                () => isDone,
              );
            });
            const mail = oldMail(opts);
            expect((await service.ingest(mail)).outcome).toBe('DA_LUU');
            // The first question for the lock was refused, so the snapshot could be too old.
            expect(seen).toBe('refused');
            expect(await swept).toEqual({ deleted: 0, failed: 0, orphans: 0 });
            expect(await recorded()).toEqual([]);
            expect(await totals()).toEqual({ mails: 1, files: 1, jobs });
            expect([store.puts, store.deletes]).toEqual([1, 0]);
            await expectReadable(mail);
          } finally {
            await swept;
            await sweeper.close();
          }
        },
      );

      it.each(kinds)(
        'T10-21: the hour ends while the run waits for a lock: no row (%s)',
        async (name, opts) => {
          const lock =
            name === 'readable'
              ? ([ADVISORY_LOCKS.M5_EMAIL_CUSTOMER_NS, customerId] as const)
              : ADVISORY_LOCKS.M5_EMAIL_FILES;
          const [held, release] = [createDeferred<void>(), createDeferred<void>()];
          const holder = testDb.db.transaction(async (tx) => {
            await acquireAdvisoryXactLock(tx, lock);
            held.resolve();
            await release.promise;
          });
          await Promise.race([held.promise, holder]);
          store.duringPut = () => Promise.resolve(vi.setSystemTime(START.getTime() + 59 * 60_000));
          const run = ingestErrorOf(() => service.ingest(oldMail(opts)));
          try {
            await waitForLockWaiter(lock);
            // The minute makes up for the wait: it moved the clock on, already before the file was
            // written, so the file is a little younger than `START` tells.
            vi.setSystemTime(START.getTime() + HOUR_MS + 60_000);
          } finally {
            release.resolve();
            await holder;
          }
          expect(await run).toBe('clean');
          expect(await totals()).toEqual({ mails: 0, files: 0, jobs: 0 });
          expect([store.puts, store.deletes]).toEqual([1, 1]);
        },
      );

      it.each(kinds)(
        'T10-22: the sweep loses its connection while the store is asked: it deletes nothing (%s)',
        async (_name, opts, jobs) => {
          const sweeper = await openPool();
          const held = holdNextAnswer();
          let swept: Promise<string> = Promise.resolve('not run');
          try {
            let ended: unknown;
            store.duringPut = async (key) => {
              store.duringPut = null;
              store.times.set(key, new Date(START.getTime() - 25 * HOUR_MS));
              swept = purgeResultOf(retentionOfAnother(sweeper.db), START)
                // It may end without asking. The run must not be held in its place.
                .finally(held.release);
              await Promise.race([held.asked, swept]);
              // Only the sweep holds this lock now.
              ended = extractRows(
                await testDb.owner!.db.execute(sql`
                  SELECT pg_terminate_backend(pid) AS ended FROM pg_locks
                  WHERE granted AND ${isLock(ADVISORY_LOCKS.M5_EMAIL_FILES)}`),
              );
            };
            // The lock of the sweep is gone, but the file is too old for the store to get a row.
            const outcome = await ingestErrorOf(() => service.ingest(oldMail(opts)));
            held.release();
            const result = await swept;
            expect(ended).toEqual([{ ended: true }]);
            expect([outcome, result]).toEqual(['clean', 'another error']);
            expect(await recorded()).toEqual([]);
            expect(await totals()).toEqual({ mails: 0, files: 0, jobs: 0 });
            // Only the run deletes. The sweep was told that the file is there, and must look for a row.
            expect([store.puts, store.deletes]).toEqual([1, 1]);

            const again = oldMail(opts);
            expect((await service.ingest(again)).outcome).toBe('DA_LUU');
            expect(await totals()).toEqual({ mails: 1, files: 1, jobs });
            await expectReadable(again);
          } finally {
            held.release();
            await swept;
            await sweeper.close();
          }
        },
      );

      it.each<[string, string, string, MailOptions, number]>([
        ['TRUNG_RFC', 'a copy', 'm2', { messageId: '<same@example.invalid>' }, 1],
        ['DA_CO', 'the same mail', 'm1', {}, 1],
        ['DA_CO', 'the same mail without readable headers', 'm1', unreadable, 0],
      ])(
        'T10-23: %s: another run stores %s while the store is asked for the file',
        async (outcome, _name, otherId, opts, jobs) => {
          const pool = await openRepeatableRead();
          const held = holdNextAnswer();
          let slow: Promise<unknown> = Promise.resolve();
          try {
            slow = ingestOfAnother(pool.db)
              .ingest(mailOf('m1', opts))
              .catch(() => 'failed')
              .finally(held.release);
            await Promise.race([held.asked, slow]);
            const stored = mailOf(otherId, opts);
            const first = await service.ingest(stored);
            held.release();
            expect(first.outcome).toBe('DA_LUU');
            expect(await slow).toEqual({ outcome, emailId: first.emailId });
            expect(await totals()).toEqual({ mails: 1, files: 1, jobs });
            expect([store.puts, store.deletes]).toEqual([2, 1]);
            await expectReadable(stored);
          } finally {
            held.release();
            await slow;
            await pool.close();
          }
        },
      );

      it('T10-23: the row is committed while its run waits to look for it: the file stays', async () => {
        const pool = await openRepeatableRead();
        const [written, release] = [createDeferred<void>(), createDeferred<void>()];
        let commit: Promise<unknown> = Promise.resolve();
        let run: Promise<unknown> = Promise.resolve();
        try {
          const transaction = pool.db.transaction.bind(pool.db);
          vi.spyOn(pool.db, 'transaction').mockImplementationOnce(async (write, config) => {
            const writing = transaction(write, config);
            // The error of a query would hold keys.
            commit = writing.then(
              () => 'committed',
              () => 'failed',
            );
            await Promise.race([written.promise, commit]);
            throw new Error(`connection lost for ${TMS_SENDER}`);
          });
          queue.duringEnqueue = () => {
            written.resolve();
            return release.promise;
          };
          const mail = mailOf('m1');
          run = ingestErrorOf(() => ingestOfAnother(pool.db).ingest(mail));
          await waitForLockWaiter([ADVISORY_LOCKS.M5_EMAIL_CUSTOMER_NS, customerId]);
          release.resolve();
          expect([await commit, await run]).toEqual(['committed', 'clean']);
          expect(await totals()).toEqual({ mails: 1, files: 1, jobs: 1 });
          expect([store.puts, store.deletes]).toEqual([1, 0]);
          await expectReadable(mail);
        } finally {
          release.resolve();
          await Promise.all([commit, run]);
          await pool.close();
        }
      });
    });
  });

  // The new mode is committed only after the ingest has read the old one and waits for the lock.
  it.runIf(HAS_POSTGRES)(
    'PostgreSQL, T07-13: the template turns OFF while the run waits for the lock: no job',
    async () => {
      const { waiterResult } = await raceBlockerThenWaiterOnAdvisoryLock(
        { db: testDb.db, lockKey: [ADVISORY_LOCKS.M5_EMAIL_CUSTOMER_NS, customerId] },
        () => templates.setMode(SYSTEM, template.id, 'OFF'),
        () => service.ingest(mailOf('m1')),
      );
      expect(waiterResult.outcome).toBe('DA_LUU');
      const row = await stateOf('m1');
      expect([row?.state, row?.template_version]).toEqual(['MOI', template.version + 1]);
      expect(await totals()).toEqual({ mails: 1, files: 1, jobs: 0 });
    },
  );

  it.each([
    ['attachment', true],
    ['none', false],
  ])('T07-11: recipients and has_attachment (%s)', async (kind, expected) => {
    const part = ['Content-Type: text/plain', '', 'body'];
    const attached = [
      'Content-Type: multipart/mixed; boundary=b',
      '',
      '--b',
      ...part,
      '--b',
      'Content-Type: application/pdf',
      'Content-Disposition: attachment; filename=a.pdf',
      '',
      'data',
      '--b--',
      '',
    ];
    await service.ingest(mailOf('m1', { body: kind === 'attachment' ? attached : part }));
    expect((await stateOf('m1'))?.has_attachment).toBe(expected);
    await expectHeaderColumns('m1', TMS_SENDER);
  });

  it('#240: a mail that cannot be read is stored once, with a job', async () => {
    const mail = mailOf('m1', { body: TOO_MANY_PARTS });
    const result = await service.ingest(mail);
    expect(result.outcome).toBe('DA_LUU');
    const row = await stateOf('m1');
    expect([row?.state, row?.stored, row?.has_attachment]).toEqual(['MOI', true, null]);
    expect([row?.retry_count, row?.last_error]).toEqual([0, null]);
    expect(queue.ids).toEqual([result.emailId]);

    expect(await service.ingest(mail)).toEqual({ outcome: 'DA_CO', emailId: result.emailId });
    expect(await totals()).toEqual({ mails: 1, files: 1, jobs: 1 });
    expect([fetchCount(mail), store.puts]).toEqual([1, 1]);
    // One line for the two runs, with the id and the code.
    const line = `(email_message.id=${result.emailId}, code=EML_READ_FAILED)`;
    expectSafe(
      logged.split('\n').length === 2 && logged.includes(line) && unexpectedLogLines(logged) === 0,
      '#240: the log must hold one line, with only the id and the code',
    );
  });

  describe('#245: a mail with headers that cannot be read', () => {
    /** The parser refuses more than 1 MiB of headers. */
    const unreadable = (sourceId: string, opts: MailOptions = {}) =>
      mailOf(sourceId, { ...opts, headers: [`X-Filler: ${'a'.repeat(1_100_000)}`] });

    const queued = {
      state: 'HANG_DOI_TAY',
      reason: 'LOI_HE_THONG',
      stored: true,
      has_attachment: null,
      customer_id: null,
      template_id: null,
      template_version: null,
      retry_count: 0,
      last_error: 'EML_READ_FAILED',
      processed: true,
    };

    it.each([
      ['with a blank line', undefined],
      ['without a blank line', ['X-Last: 1']],
    ])('waits for a person, with its file and no job (%s)', async (_name, body) => {
      const mail = unreadable('m1', { body });
      const raw = Buffer.from(await mail.fetchRaw());
      const result = await service.ingest(mail);
      expect(result.outcome).toBe('DA_LUU');
      expect(await stateOf('m1')).toEqual({ id: result.emailId, ...queued });
      expect(await totals()).toEqual({ mails: 1, files: 1, jobs: 0 });
      const [row] = await rows();
      expectSafe(
        row?.sender === '' && row.subject === '' && row.recipients.length === 0,
        'nothing may be guessed from the headers',
      );
      expectSafe(
        [row?.rfc_message_id, row?.header_date, row?.auth_result].every((value) => value === null),
        'nothing may be guessed from the headers',
      );
      expectSafe(row?.received_at.getTime() === RECEIVED_AT.getTime(), 'wrong received_at');
      expectSafe(row?.gmail_thread_id === 'thread-1', 'wrong gmail_thread_id');
      expectSafe(
        row?.first_processed_at !== null &&
          row?.first_processed_at.getTime() === row?.processed_at?.getTime(),
        'wrong first_processed_at',
      );
      expectSafe(
        isEmlKeyOf(row?.eml_path ?? '', 'm1') &&
          store.stored.get(row!.eml_path!)?.equals(raw) === true,
        'the stored file must be the whole mail',
      );
      const line = `(email_message.id=${result.emailId}, code=EML_READ_FAILED)`;
      expectSafe(
        logged.split('\n').length === 2 && logged.includes(line),
        'the log must hold one line, with only the id and the code',
      );
    });

    it('the same mail again is DA_CO, without a download', async () => {
      const first = await service.ingest(unreadable('m1'));
      const again = unreadable('m1');
      expect(await service.ingest(again)).toEqual({ outcome: 'DA_CO', emailId: first.emailId });
      expect([fetchCount(again), store.puts]).toEqual([0, 1]);
      expect(await totals()).toEqual({ mails: 1, files: 1, jobs: 0 });
    });

    it.each([
      ['EML_FETCH_FAILED', { fetchError: new Error('cannot fetch tms.alerts@example.com') }],
      ['EML_STORE_FAILED', {}],
    ])('%s: a LOI row, which the next scan completes', async (code, opts) => {
      store.failing = code === 'EML_STORE_FAILED';
      const failed = await service.ingest(unreadable('m1', opts));
      expect(failed.outcome).toBe('LOI');
      const row = await stateOf('m1');
      expect([row?.state, row?.reason, row?.stored]).toEqual(['LOI', null, false]);
      expect([row?.retry_count, row?.last_error, row?.processed]).toEqual([1, code, false]);
      expectSafe((await rows())[0]?.first_processed_at === null, 'there is no result yet');
      // A store that fails cannot delete what it may have written either.
      const cleanUp = 'Unused email file not deleted (code=EML_DELETE_FAILED)';
      expectSafe(
        logged.split('\n').length === (store.failing ? 3 : 2) &&
          logged.includes(cleanUp) === store.failing &&
          logged.includes(`Email not stored (email_message.id=${failed.emailId}, code=${code})`),
        'the log must hold only the id and the codes',
      );

      store.failing = false;
      expect(await service.ingest(unreadable('m1'))).toEqual({
        outcome: 'DA_LUU',
        emailId: failed.emailId,
      });
      expect(await stateOf('m1')).toEqual({ id: failed.emailId, ...queued, retry_count: 1 });
      expect(await totals()).toEqual({ mails: 1, files: 1, jobs: 0 });
    });

    it('two runs at the same time leave one row and one file', async () => {
      let inner: Awaited<ReturnType<typeof service.ingest>> | undefined;
      const outer = await service.ingest(
        unreadable('m1', {
          duringFetch: async () => {
            inner = await service.ingest(unreadable('m1'));
          },
        }),
      );
      expect(inner?.outcome).toBe('DA_LUU');
      expect(outer).toEqual({ outcome: 'DA_CO', emailId: inner?.emailId });
      expect(await stateOf('m1')).toEqual({ id: inner?.emailId, ...queued });
      // Each writes its own file, and the late run deletes its one.
      expect([store.puts, store.deletes]).toEqual([2, 1]);
      expectSafe(await isTraceable(), 'every file must be found from its row');
      expect(await totals()).toEqual({ mails: 1, files: 1, jobs: 0 });
    });

    it('a run that fails to download never overwrites the row of a finished run', async () => {
      const outer = await service.ingest(
        unreadable('m1', {
          duringFetch: () => service.ingest(unreadable('m1')),
          fetchError: new Error('cannot fetch tms.alerts@example.com'),
        }),
      );
      expect(outer.outcome).toBe('DA_CO');
      expect(await stateOf('m1')).toEqual({ id: outer.emailId, ...queued });
      expect(await totals()).toEqual({ mails: 1, files: 1, jobs: 0 });
    });

    it('does not hold up the next mail of the scan', async () => {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'vpm-ingest-'));
      try {
        const files = { 'a.eml': unreadable('unused'), 'b.eml': mailOf('unused') };
        for (const [name, mail] of Object.entries(files)) {
          await writeFile(path.join(dir, name), await mail.fetchRaw());
          await utimes(path.join(dir, name), RECEIVED_AT, RECEIVED_AT);
        }
        for await (const mail of new FileMailSource(dir).list()) {
          await service.ingest(mail);
        }
        const states = (await rows()).map((row) => [row.gmail_message_id, row.state]);
        expect(states).toEqual([
          ['file:a.eml', 'HANG_DOI_TAY'],
          ['file:b.eml', 'MOI'],
        ]);
        expectSafe(
          (await rows())[0]?.received_at.getTime() === RECEIVED_AT.getTime(),
          'received_at must be the file time',
        );
        expect(await totals()).toEqual({ mails: 2, files: 2, jobs: 1 });
        expect(queue.ids).toEqual([(await rows())[1]?.id]);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  });

  describe('#303: a mail over the size limit', () => {
    // The agreed number, not the constant: a changed constant must fail here.
    const LIMIT = 50_000_000;

    /** Only says how large it is. */
    const sized = (sourceId: string, bytes: number, opts: MailOptions = {}) => {
      const mail = mailOf(sourceId, opts);
      const download = mail.fetchRaw.getMockImplementation()!;
      mail.fetchRaw.mockImplementation(async () => {
        const raw = Buffer.from(await download());
        Object.defineProperty(raw, 'byteLength', { value: bytes });
        return raw;
      });
      return mail;
    };
    const refused = (sourceId: string, opts: MailOptions = {}) =>
      mailOf(sourceId, { ...opts, fetchError: new MailTooLargeError() });
    const over = (sourceId: string, opts: MailOptions = {}) => sized(sourceId, LIMIT + 1, opts);
    const kinds: [string, (sourceId: string, opts?: MailOptions) => ReturnType<typeof mailOf>][] = [
      ['one byte over', over],
      ['refused by the source', refused],
    ];
    const unreadable = { headers: [`X-Filler: ${'a'.repeat(1_100_000)}`] };
    const queued = () => ({
      state: 'HANG_DOI_TAY',
      reason: 'LOI_HE_THONG',
      stored: false,
      has_attachment: null,
      customer_id: customerId,
      template_id: template.id,
      template_version: template.version,
      retry_count: 0,
      last_error: 'EML_FETCH_FAILED',
      processed: true,
    });
    const expectTooLargeLine = (emailId: number) =>
      expectSafe(
        logged.split('\n').length === 2 &&
          logged.includes(`Email too large (email_message.id=${emailId}, code=EML_TOO_LARGE)`),
        'the log must hold one line, with only the id and the code',
      );

    it('a mail of exactly the limit is stored as any other', async () => {
      const result = await service.ingest(sized('m1', LIMIT));
      expect(result.outcome).toBe('DA_LUU');
      expect((await stateOf('m1'))?.state).toBe('MOI');
      expect(await totals()).toEqual({ mails: 1, files: 1, jobs: 1 });
    });

    it('its encrypted file is as long as the limit for reading', () => {
      const ring = { keys: new Map([[1, randomBytes(32)]]), currentKeyId: 1 };
      const added = encryptBytes(Buffer.alloc(1_000), ring).byteLength - 1_000;
      expect([added, MAX_STORED_EML_BYTES]).toEqual([29, LIMIT + 29]);
    });

    it.each(kinds)('%s: waits for a person, without a file or a job', async (_name, make) => {
      const mail = make('m1');
      const result = await service.ingest(mail);
      expect(result.outcome).toBe('DA_LUU');
      expect(mail.fetchRaw.mock.calls).toEqual([[LIMIT]]);
      expect(await stateOf('m1')).toEqual({ id: result.emailId, ...queued() });
      await expectHeaderColumns('m1', TMS_SENDER);
      expect([store.puts, store.deletes]).toEqual([0, 0]);
      expect(await totals()).toEqual({ mails: 1, files: 0, jobs: 0 });
      expectTooLargeLine(result.emailId);
    });

    it.each(kinds)('%s, with headers that cannot be read: the same', async (_name, make) => {
      const result = await service.ingest(make('m1', unreadable));
      expect(result.outcome).toBe('DA_LUU');
      expect(await stateOf('m1')).toEqual({
        id: result.emailId,
        ...queued(),
        customer_id: null,
        template_id: null,
        template_version: null,
      });
      expect([store.puts, store.deletes]).toEqual([0, 0]);
      expect(await totals()).toEqual({ mails: 1, files: 0, jobs: 0 });
      expectTooLargeLine(result.emailId);
    });

    it.each(kinds)(
      '%s, with headers that cannot be read, and the row is refused: nothing to delete',
      async (_name, make) => {
        const writer = service as unknown as { save(...args: unknown[]): Promise<number | null> };
        vi.spyOn(writer, 'save').mockRejectedValueOnce(
          Object.assign(new Error(`for ${TMS_SENDER}`), { severity: 'ERROR', code: '23514' }),
        );
        expect(await ingestErrorOf(() => service.ingest(make('m1', unreadable)))).toBe('clean');
        expect([store.puts, store.deletes]).toEqual([0, 0]);
        expect(await totals()).toEqual({ mails: 0, files: 0, jobs: 0 });

        expect((await service.ingest(make('m1', unreadable))).outcome).toBe('DA_LUU');
        const row = await stateOf('m1');
        expect([row?.state, row?.stored]).toEqual(['HANG_DOI_TAY', false]);
        expect([store.puts, store.deletes]).toEqual([0, 0]);
      },
    );

    it.each([
      ['readable headers', {}],
      ['headers that cannot be read', unreadable],
    ])('the next scan is DA_CO, without a download (%s)', async (_name, opts) => {
      const first = await service.ingest(over('m1', opts));
      const again = over('m1', opts);
      expect(await service.ingest(again)).toEqual({ outcome: 'DA_CO', emailId: first.emailId });
      expect(fetchCount(again)).toBe(0);
      expect(await totals()).toEqual({ mails: 1, files: 0, jobs: 0 });
    });

    it('completes the LOI row of a download that failed before', async () => {
      const failed = await service.ingest(mailOf('m1', { fetchError: new Error('cannot fetch') }));
      expect(failed.outcome).toBe('LOI');
      const result = await service.ingest(over('m1'));
      expect(result).toEqual({ outcome: 'DA_LUU', emailId: failed.emailId });
      expect(await stateOf('m1')).toEqual({ id: failed.emailId, ...queued(), retry_count: 1 });
    });

    it('a copy stored during the download: TRUNG_RFC, and its file stays', async () => {
      const messageId = '<same@example.invalid>';
      let copy: Awaited<ReturnType<typeof service.ingest>> | undefined;
      const result = await service.ingest(
        over('m1', {
          messageId,
          duringFetch: async () => {
            copy = await service.ingest(mailOf('m2', { messageId }));
          },
        }),
      );
      expect(result).toEqual({ outcome: 'TRUNG_RFC', emailId: copy?.emailId });
      expect(store.deletes).toBe(0);
      expect(await totals()).toEqual({ mails: 1, files: 1, jobs: 1 });
      expectSafe(!logged.includes('EML_TOO_LARGE'), 'the stored copy is not too large');
    });

    it.each([
      ['readable headers', {}, 'MOI', 1],
      ['headers that cannot be read', unreadable, 'HANG_DOI_TAY', 0],
    ])('loses to a run that stored the mail (%s)', async (_name, opts, state, jobs) => {
      let first: Awaited<ReturnType<typeof service.ingest>> | undefined;
      const late = await service.ingest(
        over('m1', {
          ...opts,
          duringFetch: async () => {
            first = await service.ingest(mailOf('m1', opts));
          },
        }),
      );
      expect(late).toEqual({ outcome: 'DA_CO', emailId: first?.emailId });
      const row = await stateOf('m1');
      expect([row?.state, row?.stored]).toEqual([state, true]);
      expect(store.deletes).toBe(0);
      expect(await totals()).toEqual({ mails: 1, files: 1, jobs });
      expectSafe(!logged.includes('EML_TOO_LARGE'), 'the stored mail is not too large');
    });

    it('the sender leaves the template during the download: BO_QUA, without a file', async () => {
      const result = await service.ingest(
        over('m1', {
          duringFetch: () =>
            updateTemplate({ condition: tmsTemplateDefinition([testSender('new')]).condition }),
        }),
      );
      expect(result.outcome).toBe('BO_QUA');
      const row = await stateOf('m1');
      expect([row?.state, row?.reason, row?.last_error]).toEqual(['BO_QUA', 'NGUOI_GUI_LA', null]);
      expect(await totals()).toEqual({ mails: 1, files: 0, jobs: 0 });
      expectSafe(!logged.includes('EML_TOO_LARGE'), 'a skipped mail waits for nobody');
    });

    it.each([
      ['readable headers', {}],
      ['headers that cannot be read', unreadable],
    ])(
      'a failed write deletes no file, and the next scan completes it (%s)',
      async (_name, opts) => {
        const writer = service as unknown as { save(...args: unknown[]): Promise<number | null> };
        vi.spyOn(writer, 'save').mockRejectedValueOnce(new Error('connection lost'));
        expect(await ingestErrorOf(() => service.ingest(over('m1', opts)))).toBe('clean');
        expect([await totals(), store.deletes]).toEqual([{ mails: 0, files: 0, jobs: 0 }, 0]);
        expect((await service.ingest(over('m1', opts))).outcome).toBe('DA_LUU');
        expect((await stateOf('m1'))?.state).toBe('HANG_DOI_TAY');
      },
    );

    it('does not hide a later mail with the same Message-ID', async () => {
      const messageId = '<same@example.invalid>';
      await service.ingest(over('m1', { messageId }));
      expect((await service.ingest(mailOf('m2', { messageId }))).outcome).toBe('DA_LUU');
      expect(await totals()).toEqual({ mails: 2, files: 1, jobs: 1 });
    });
  });

  describe('#245: a source that says what cannot be stored', () => {
    // Different ids must stay different, so the odd character is not just removed.
    const hashOf = (id: string) =>
      `sha256:${createHash('sha256').update(id, 'utf16le').digest('hex')}`;
    const ODD_IDS = [
      'a\0',
      'a',
      hashOf('a\0'),
      'a\ud800',
      'a\ud801',
      `a${randomBytes(4_000).toString('hex')}`,
    ];
    const kinds: [string, MailOptions][] = [
      ['readable', {}],
      ['unreadable', { headers: [`X-Filler: ${'a'.repeat(1_100_000)}`] }],
    ];

    it.each(kinds)('ids (%s): every mail has a row and a file, once', async (_name, opts) => {
      const odd = (id: string) => ({ ...mailOf('m1', { ...opts, messageId: null }), sourceId: id });
      const ids: number[] = [];
      for (const id of ODD_IDS) {
        const { outcome, emailId } = await service.ingest(odd(id));
        expect(outcome).toBe('DA_LUU');
        ids.push(emailId);
      }
      expect(new Set(ids).size).toBe(ODD_IDS.length);
      for (const [i, id] of ODD_IDS.entries()) {
        expect(await service.ingest(odd(id))).toEqual({ outcome: 'DA_CO', emailId: ids[i] });
      }
      expectSafe(await isTraceable(), 'every file must be found from its row');
    });

    it('an id that can be stored stays as it is', async () => {
      for (const id of ['file:a.eml', 'x'.repeat(2_600)]) {
        await service.ingest({ ...mailOf('m1', { messageId: null }), sourceId: id });
      }
      const ids = (await rows()).map((row) => row.gmail_message_id);
      expectSafe(ids.join() === `file:a.eml,${'x'.repeat(2_600)}`, 'the ids must not change');
    });

    it.each(kinds)(
      'no time (%s): a run without a row leaves no file, and a retry stores one',
      async (_n, opts) => {
        const mail = { ...mailOf('m1', opts), receivedAt: new Date(NaN) };
        vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-31T23:59:00Z') });
        try {
          const failed = await withDdl(
            'ALTER TABLE email_message ADD CONSTRAINT no_row CHECK (id < 0) NOT VALID',
            'ALTER TABLE email_message DROP CONSTRAINT no_row',
            () => ingestErrorOf(() => service.ingest(mail)),
          );
          expect([failed, store.puts, store.stored.size]).toEqual(['clean', 1, 0]);
          vi.setSystemTime(new Date('2027-01-01T00:01:00Z'));
          expect((await service.ingest(mail)).outcome).toBe('DA_LUU');
        } finally {
          vi.useRealTimers();
        }
        expect((await rows()).length).toBe(1);
        expectSafe(await isTraceable(), 'every file must be found from its row');
      },
    );

    it.each(kinds)('thread and time (%s): stored at the time of the scan', async (_name, opts) => {
      const start = Date.now();
      for (const [i, time] of [NaN, Date.UTC(12_345, 0)].entries()) {
        const mail = mailOf(`m${i}`, opts);
        const odd = { ...mail, threadId: `t\0${i}`, receivedAt: new Date(time) };
        expect((await service.ingest(odd)).outcome).toBe('DA_LUU');
        expect((await service.ingest(odd)).outcome).toBe('DA_CO');
      }
      const saved = await rows();
      expect(saved.length).toBe(2);
      expectSafe(
        saved.every(({ received_at: at }) => at.getTime() >= start && at.getTime() <= Date.now()),
        'received_at must be the time of the scan',
      );
      expectSafe(
        new Set(saved.map((row) => row.gmail_thread_id)).size === 2 &&
          saved.every((row) => row.gmail_thread_id?.startsWith('sha256:') === true),
        'the threads must stay different',
      );
      expectSafe(await isTraceable(), 'every file must be found from its row');
    });
  });

  it('T07-13: the template turns OFF during the download: MOI, no job', async () => {
    const mail = mailOf('m1', {
      duringFetch: () => templates.setMode(SYSTEM, template.id, 'OFF'),
    });
    expect((await service.ingest(mail)).outcome).toBe('DA_LUU');
    const row = await stateOf('m1');
    expect([row?.state, row?.stored, row?.template_version]).toEqual([
      'MOI',
      true,
      template.version + 1,
    ]);
    expect(await totals()).toEqual({ mails: 1, files: 1, jobs: 0 });
  });

  it('T07-15: a run that fails to download never overwrites the row of a finished run', async () => {
    let first = 0;
    const late = mailOf('m1', {
      duringFetch: async () => {
        first = (await service.ingest(mailOf('m1'))).emailId;
      },
      fetchError: new Error('network'),
    });
    expect(await service.ingest(late)).toEqual({ outcome: 'DA_CO', emailId: first });
    const row = await stateOf('m1');
    expect([row?.id, row?.state, row?.stored]).toEqual([first, 'MOI', true]);
    expect([row?.last_error, row?.retry_count]).toEqual([null, 0]);
    expect(queue.ids).toEqual([first]);
    expect(await totals()).toEqual({ mails: 1, files: 1, jobs: 1 });
  });

  // Each of these rows is protected by only one half of the condition in the shared write.
  it.each([
    ['skipped, without a file', false],
    ['failed, with a file', true],
  ])('T07-15: a late failure keeps a row that is %s', async (_name, hasFile) => {
    let before: Awaited<ReturnType<typeof stateOf>> = null;
    const late = mailOf('m1', {
      duringFetch: async () => {
        await service.ingest(mailOf('m1', hasFile ? {} : { subject: REPLY_SUBJECT }));
        if (hasFile) {
          await testDb.db
            .update(emailMessages)
            .set({ state: 'LOI', last_error: 'EML_READ_FAILED', retry_count: 4 });
        }
        before = await stateOf('m1');
      },
      fetchError: new Error('network'),
    });
    const result = await service.ingest(late);
    expect(result.outcome).toBe('DA_CO');
    const after = await stateOf('m1');
    expect([after?.state, after?.stored]).toEqual([hasFile ? 'LOI' : 'BO_QUA', hasFile]);
    expect(after).toEqual(before);
    expect(result.emailId).toBe(after?.id);
    const kept = hasFile ? 1 : 0;
    expect(await totals()).toEqual({ mails: 1, files: kept, jobs: kept });
  });

  it('T07-16: the sender leaves the template during the download: BO_QUA, with the file', async () => {
    const mail = mailOf('m1', {
      duringFetch: () =>
        updateTemplate({ condition: tmsTemplateDefinition([testSender('new')]).condition }),
    });
    const result = await service.ingest(mail);
    expect(result.outcome).toBe('BO_QUA');
    expect(await stateOf('m1')).toEqual({
      id: result.emailId,
      state: 'BO_QUA',
      reason: 'NGUOI_GUI_LA',
      stored: true,
      has_attachment: false,
      customer_id: null,
      template_id: null,
      template_version: null,
      retry_count: 0,
      last_error: null,
      processed: true,
    });
    expect(await totals()).toEqual({ mails: 1, files: 1, jobs: 0 });
  });

  it('the sender moves to a template of another customer: fails, then the next scan stores it', async () => {
    const mail = mailOf('m1', {
      duringFetch: () => updateTemplate({ customer_id: otherCustomerId }),
    });
    expect(await ingestErrorOf(() => service.ingest(mail))).toBe('clean');
    expect(await totals()).toEqual({ mails: 0, files: 0, jobs: 0 });

    expect((await service.ingest(mailOf('m1'))).outcome).toBe('DA_LUU');
    expect((await stateOf('m1'))?.customer_id).toBe(otherCustomerId);
    expect(await totals()).toEqual({ mails: 1, files: 1, jobs: 1 });
  });

  describe('a database error leaves ingest without SQL, parameters or cause', () => {
    // The database error names the sender, like the parameters Drizzle adds to it.
    const failInsert = async <T>(run: () => Promise<T>) => {
      await testDb.owner!.db.execute(sql`
        CREATE OR REPLACE FUNCTION force_failure() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'forced failure %', NEW.sender USING ERRCODE = '55P03'; END $$
      `);
      return withDdl(
        `CREATE TRIGGER "force_failure" BEFORE INSERT ON "email_message"
           FOR EACH ROW EXECUTE FUNCTION force_failure()`,
        'DROP TRIGGER "force_failure" ON "email_message"',
        run,
      );
    };

    it.each([
      ['a skipped message', { subject: REPLY_SUBJECT }],
      ['a failed download', { fetchError: new Error('network') }],
      ['a stored message', {}],
      ['an unreadable message', { headers: [`X-Filler: ${'a'.repeat(1_100_000)}`] }],
    ])('the insert of %s fails', async (_name, opts) => {
      expect(await failInsert(() => ingestErrorOf(() => service.ingest(mailOf('m1', opts))))).toBe(
        'clean',
      );
      expectSafe(
        logged.includes('code=55P03') && !LEAK.test(logged) && !logged.includes('[email]'),
        'the log must hold only the SQLSTATE',
      );
      expect(await totals()).toEqual({ mails: 0, files: 0, jobs: 0 });
    });

    // The second one looks like a SQLSTATE, but the error does not come from PostgreSQL.
    it.each(['SECRET_MARKER_0123456789', 'ABCDE'])(
      'the code %s does not reach the log',
      async (marker) => {
        queue.error = Object.assign(new Error('queue'), { code: marker });
        expect(await ingestErrorOf(() => service.ingest(mailOf('m1')))).toBe('clean');
        expectSafe(
          logged.includes('code=UNKNOWN') && !logged.includes(marker),
          'the log must hold UNKNOWN, not the code of the error',
        );
        expect(await totals()).toEqual({ mails: 0, files: 0, jobs: 0 });
      },
    );

    it('the template lookup fails', async () => {
      const result = await withDdl(
        'ALTER TABLE "email_template" RENAME TO "email_template_away"',
        'ALTER TABLE "email_template_away" RENAME TO "email_template"',
        () => ingestErrorOf(() => service.ingest(mailOf('m1'))),
      );
      expect(result).toBe('clean');
      expect(await totals()).toEqual({ mails: 0, files: 0, jobs: 0 });
    });
  });

  // Anyone can send these headers. A message that can never be written would fail on every scan.
  describe('headers that PostgreSQL cannot store', () => {
    type Row = typeof emailMessages.$inferSelect;
    const cases: [string, MailOptions, (row: Row) => boolean][] = [
      ['NUL in the subject', { subject: NUL_SUBJECT }, (row) => row.subject === ALERT_SUBJECT],
      [
        'NUL in a recipient',
        { headers: ['To: <=?utf-8?B?AGE=?=@example.com>'] },
        (row) => row.recipients.includes('a@example.com'),
      ],
      [
        'a lone surrogate in a recipient',
        { headers: ['To: <=?utf-16be?B?2AAAYQ==?=@example.com>'] },
        (row) => row.recipients.includes('\ufffda@example.com'),
      ],
      [
        'a Date after the year 9999',
        { headers: ['Date: Fri, 01 Jan 12345 00:00:00 +0000'] },
        (row) => row.header_date === null,
      ],
      [
        'a Date before the year 1',
        { headers: ['Date: -000001-01-01T00:00:00Z'] },
        (row) => row.header_date === null,
      ],
    ];

    it.each(cases)('%s: the message is still stored', async (_name, opts, isClean) => {
      expect((await service.ingest(mailOf('known', opts))).outcome).toBe('DA_LUU');
      const stranger = mailOf('stranger', { ...opts, from: testSender('stranger') });
      expect((await service.ingest(stranger)).outcome).toBe('BO_QUA');
      const stored = await rows();
      expect(stored.length).toBe(2);
      expectSafe(stored.every(isClean), 'the odd header must be cleaned in both rows');
    });

    it('a NUL never turns a stranger into the sender of a template', async () => {
      const local = Buffer.from(`\0${TMS_LOCAL}`).toString('base64');
      const from = `<=?utf-8?B?${local}?=@${TMS_DOMAIN}>`;
      expect((await service.ingest(mailOf('odd', { from }))).outcome).toBe('BO_QUA');
      const row = await stateOf('odd');
      expect(row?.reason).toBe('NGUOI_GUI_LA');
      expect([row?.customer_id, row?.template_id]).toEqual([null, null]);
      expectSafe((await rows())[0]?.sender === '', 'the sender must be empty');
      expect(await totals()).toEqual({ mails: 1, files: 0, jobs: 0 });
    });

    it('recipients that only differ in a NUL are stored once', async () => {
      const local = Buffer.from('\0alerts').toString('base64');
      const encoded = `To: <=?utf-8?B?${local}?=@${TMS_DOMAIN}>`;
      const headers = [`Date: ${HEADER_DATE.toUTCString()}`, encoded];
      await service.ingest(mailOf('m1', { headers }));
      await expectHeaderColumns('m1', TMS_SENDER);
    });
  });

  describe('a Message-ID that the index or the column cannot hold is stored as its SHA-256', () => {
    const encodedId = (local: Buffer, charset: string) =>
      `=?${charset}?B?${local.toString('base64')}?=@example.invalid`;
    const longId = (last: string) => `<${'a'.repeat(980)}${last}@example.invalid>`;
    const nulId = (local: string) => encodedId(Buffer.from(local), 'utf-8');
    const surrogateId = (hex: string) => encodedId(Buffer.from(hex, 'hex'), 'utf-16be');

    it.each([
      ['longer than 998 bytes', longId('b'), longId('c')],
      ['very long', `<${'d'.repeat(8000)}@x>`, `<${'d'.repeat(8000)}@y>`],
      ['with a NUL', nulId('a\0b'), nulId('ab')],
      ['with a NUL in another place', nulId('a\0bc'), nulId('ab\0c')],
      ['with a lone surrogate', surrogateId('d8000061'), surrogateId('d8010061')],
    ])('%s: a real copy is TRUNG_RFC, a different one is stored', async (_name, id, otherId) => {
      const first = await service.ingest(mailOf('m1', { messageId: id }));
      expect(first.outcome).toBe('DA_LUU');
      const copy = await service.ingest(mailOf('m2', { messageId: id }));
      expect(copy).toEqual({ outcome: 'TRUNG_RFC', emailId: first.emailId });
      expect((await service.ingest(mailOf('m3', { messageId: otherId }))).outcome).toBe('DA_LUU');
      expect(await totals()).toEqual({ mails: 2, files: 2, jobs: 2 });
      const stored = (await rows())[0]?.rfc_message_id ?? '';
      expectSafe(/^sha256:[0-9a-f]{64}$/.test(stored), 'the first Message-ID must be a hash');
    });

    it('a Message-ID of exactly 998 bytes is kept', async () => {
      const exact = longId('');
      await service.ingest(mailOf('known', { messageId: exact }));
      expect(exact.length).toBe(998);
      expectSafe((await rows())[0]?.rfc_message_id === exact, 'the Message-ID must be kept');
    });
  });

  it.each(['Fri, 01 Jan 12345 00:00:00 +0000', '-100000-01-01T00:00:00Z'])(
    'FileMailSource: a Date that PostgreSQL cannot store gives the file time (%#)',
    async (date) => {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'vpm-ingest-'));
      try {
        const file = path.join(dir, 'odd.eml');
        const mail = mailOf('unused', { headers: [`Date: ${date}`] });
        await writeFile(file, await mail.fetchRaw());
        await utimes(file, RECEIVED_AT, RECEIVED_AT);
        const outcomes: string[] = [];
        for (let scan = 0; scan < 2; scan += 1) {
          store.failing = scan === 0;
          for await (const listed of new FileMailSource(dir).list()) {
            outcomes.push((await service.ingest(listed)).outcome);
          }
        }
        expect(outcomes).toEqual(['LOI', 'DA_LUU']);
        const [row] = await rows();
        expectSafe(row?.received_at.getTime() === RECEIVED_AT.getTime(), 'wrong received_at');
        expectSafe(
          row?.eml_path?.startsWith('eml/2026/12/') === true &&
            isEmlKeyOf(row.eml_path, 'file:odd.eml') &&
            store.stored.has(row.eml_path),
          'the file key must follow the file time',
        );
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );
});
