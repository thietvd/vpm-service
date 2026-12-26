import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { inspect } from 'node:util';
import { Test, type TestingModule } from '@nestjs/testing';
import { TPBANK_TMS_TEMPLATE } from '@vpm/email-parser';
import { asc, count, eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  testSender,
  TMS_SENDER,
  tmsTemplateDefinition,
} from '../../../../packages/shared/test/fixtures/email-template.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import type { AuditActor } from '../../src/common/request-context.js';
import { ENV, loadEnv } from '../../src/config/env.js';
import type { DbHandle } from '../../src/db/client.js';
import { DB_HANDLE, DbModule } from '../../src/db/db.module.js';
import { ADVISORY_LOCKS } from '../../src/db/pg-utils.js';
import { JOB_QUEUE, type JobQueue } from '../../src/jobs/job-queue.js';
import { CoreModule } from '../../src/modules/m1-platform/core/core.module.js';
import {
  EmailIngestError,
  EmailIngestService,
} from '../../src/modules/m5-tickets/email/email-ingest.service.js';
import { EmailTemplateService } from '../../src/modules/m5-tickets/email/email-template.service.js';
import { EmailModule } from '../../src/modules/m5-tickets/email/email.module.js';
import { splitHeaderBlock } from '../../src/modules/m5-tickets/email/file-mail-source.js';
import type { SourceMail } from '../../src/modules/m5-tickets/email/mail-source.js';
import {
  emailMessages,
  emailTemplates,
  type EmailTemplateRow,
} from '../../src/modules/m5-tickets/email/schema.js';
import {
  EML_STORE,
  emlKeyOf,
  EncryptedEmlStore,
  type EmlStore,
} from '../../src/storage/eml-store.js';
import { raceBlockerThenWaiterOnAdvisoryLock } from '../helpers/advisory-race.js';
import { insertTestCustomer } from '../helpers/rbac.js';
import { awaitSensitiveDb } from '../helpers/sensitive-db.js';
import { createTestDb, type TestDb } from '../helpers/test-db.js';
import { HAS_POSTGRES } from '../helpers/writer-verification.js';

const SYSTEM: AuditActor = { userId: null, source: 'SYSTEM' };
const SYSTEM_SENDER = testSender('vpm.system');
const RECEIVED_AT = new Date('2026-12-09T03:00:05Z');
const HEADER_DATE = new Date('2026-12-09T03:00:00Z');
const SAMPLE_PATH = path.resolve(
  import.meta.dirname,
  '../../../../docs/test-emails/emails/sample-023-cdm-assigned.eml',
);

class MemoryEmlStore implements EmlStore {
  readonly stored = new Map<string, Buffer>();
  puts = 0;
  failing = false;

  put(key: string, eml: Buffer): Promise<void> {
    this.puts += 1;
    if (this.failing) {
      return Promise.reject(new Error(`cannot write ${key} of ${TMS_SENDER}`));
    }
    this.stored.set(key, eml);
    return Promise.resolve();
  }

  get(key: string): Promise<Buffer> {
    return Promise.resolve(this.stored.get(key)!);
  }
}

class MemoryQueue implements JobQueue {
  readonly ids: number[] = [];
  failing = false;

  enqueueEmail(_tx: unknown, emailId: number): Promise<void> {
    if (this.failing) {
      return Promise.reject(new Error(`cannot enqueue for ${TMS_SENDER}`));
    }
    this.ids.push(emailId);
    return Promise.resolve();
  }
}

interface MailOptions {
  from?: string;
  subject?: string;
  messageId?: string | null;
  dmarc?: string;
  headers?: string[];
  body?: string[];
  /** Runs while the message is being downloaded, before `fetchRaw` returns or throws. */
  duringFetch?: () => Promise<unknown>;
  fetchError?: Error;
}

function mailOf(sourceId: string, opts: MailOptions = {}) {
  const messageId = opts.messageId === undefined ? `<${sourceId}@example.invalid>` : opts.messageId;
  const raw = Buffer.from(
    [
      `Authentication-Results: mx.example.com; spf=pass; dkim=pass; dmarc=${opts.dmarc ?? 'pass'}`,
      `From: ${opts.from ?? `TMS Sender <${TMS_SENDER}>`}`,
      `To: Alerts <${testSender('ALERTS')}>, ${testSender('second')}`,
      `Cc: ${testSender('alerts')}, ${testSender('copy')}`,
      `Subject: ${opts.subject ?? 'TPBank KPSC VTM 00900001'}`,
      ...(messageId === null ? [] : [`Message-ID: ${messageId}`]),
      ...(opts.headers ?? ['Date: Wed, 09 Dec 2026 10:00:00 +0700']),
      ...(opts.body ?? ['Content-Type: text/plain', '', 'body']),
    ].join('\r\n'),
    'utf8',
  );
  return {
    sourceId,
    threadId: 'thread-1',
    receivedAt: RECEIVED_AT,
    headerBlock: splitHeaderBlock(raw),
    fetchRaw: vi.fn(async () => {
      await opts.duringFetch?.();
      if (opts.fetchError) {
        throw opts.fetchError;
      }
      return raw;
    }),
  } satisfies SourceMail;
}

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
    const handle: DbHandle = {
      db: testDb.db,
      migrate: async () => {},
      close: async () => {},
      pendingMigrations: () => Promise.resolve(0),
      bossOptions: () => {
        throw new Error('bossOptions is not available on fakeHandle');
      },
    };
    moduleRef = await Test.createTestingModule({ imports: [DbModule, CoreModule, EmailModule] })
      .overrideProvider(ENV)
      .useValue(env)
      .overrideProvider(DB_HANDLE)
      .useValue(handle)
      .overrideProvider(EML_STORE)
      .useFactory({
        factory: (): EmlStore => ({
          put: (key, eml) => store.put(key, eml),
          get: (key) => store.get(key),
        }),
      })
      .overrideProvider(JOB_QUEUE)
      .useFactory({
        factory: (): JobQueue => ({ enqueueEmail: (tx, id) => queue.enqueueEmail(tx, id) }),
      })
      .compile();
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
    queue = new MemoryQueue();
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
    return { mails: mails?.n, files: store.stored.size, jobs: queue.ids.length };
  };

  const rows = () => testDb.db.select().from(emailMessages).orderBy(asc(emailMessages.id));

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
    expectSafe(row?.subject.includes('KPSC') === true, 'subject must be stored');
    expectSafe(row?.header_date?.getTime() === HEADER_DATE.getTime(), 'wrong header_date');
    expectSafe(row?.received_at.getTime() === RECEIVED_AT.getTime(), 'wrong received_at');
    expectSafe(row?.gmail_thread_id === 'thread-1', 'wrong gmail_thread_id');
    expectSafe(row?.rfc_message_id === `<${sourceId}@example.invalid>`, 'wrong rfc_message_id');
    expect(row?.auth_result).toEqual({ spf: 'pass', dkim: 'pass', dmarc });
  };

  const withDdl = async <T>(up: string, down: string, run: () => Promise<T>): Promise<T> => {
    await testDb.db.execute(sql.raw(up));
    try {
      return await run();
    } finally {
      await testDb.db.execute(sql.raw(down));
    }
  };

  describe('messages that are skipped', () => {
    const stranger = testSender('stranger');
    it.each([
      ['reply', TMS_SENDER, 'Re: KPSC', 'RE_FW', true],
      ['unknown sender', stranger, 'KPSC', 'NGUOI_GUI_LA', false],
      ['system sender', SYSTEM_SENDER.toUpperCase(), 'KPSC', 'VONG_LAP', false],
      ['reply of an unknown sender', stranger, 'Re: KPSC', 'RE_FW', false],
    ])('T07-02: %s: no download, no file, no job', async (_name, from, subject, reason, known) => {
      const mail = mailOf('skip', { from: `Name <${from}>`, subject });
      const result = await service.ingest(mail);
      expect(result.outcome).toBe('BO_QUA');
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
      },
      { keys: new Map([[1, randomBytes(32)]]), currentKeyId: 1 },
    );
    const real = new EmailIngestService(testDb.db, env, templates, encrypted, queue);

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
    expectSafe(key === emlKeyOf('file:sample', RECEIVED_AT), 'T07-03: wrong eml_path');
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

    const skipped = await service.ingest(mailOf('m2', { subject: 'Re: KPSC' }));
    expect(await service.ingest(mailOf('m2'))).toEqual({
      outcome: 'DA_CO',
      emailId: skipped.emailId,
    });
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
      logged = '';
      expect(await service.ingest(copy)).toEqual({
        outcome: 'TRUNG_RFC',
        emailId: first.emailId,
      });
      expect(fetchCount(copy)).toBe(0);
      expect(store.puts).toBe(1);
      expect(await totals()).toEqual({ mails: 1, files: 1, jobs: 1 });
      expectSafe(
        logged.includes(`email_message.id=${first.emailId})`) && !/shared|KPSC|@/.test(logged),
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
      const skipped = await service.ingest(mailOf('c1', { messageId, subject: 'Re: KPSC' }));
      expect(skipped.outcome).toBe('BO_QUA');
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
    ['reply', { subject: 'Re: KPSC' }, 'BO_QUA', 'BO_QUA', 'RE_FW', 0],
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

    it('gives LOI, then the next scan stores it on the same row', async () => {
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
    queue.failing = true;
    expect(await ingestErrorOf(() => service.ingest(mailOf('m1')))).toBe('clean');
    expect(await totals()).toEqual({ mails: 0, files: 1, jobs: 0 });

    queue.failing = false;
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
    expect(await totals()).toEqual({ mails: 0, files: 1, jobs: 0 });

    expect((await service.ingest(mailOf('m1'))).outcome).toBe('DA_LUU');
    expect((await stateOf('m1'))?.customer_id).toBe(otherCustomerId);
    expect(await totals()).toEqual({ mails: 1, files: 1, jobs: 1 });
  });

  describe('a database error leaves ingest without SQL, parameters or cause', () => {
    // The database error names the sender, like the parameters Drizzle adds to it.
    const failInsert = async <T>(run: () => Promise<T>) => {
      await testDb.db.execute(sql`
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
      ['a skipped message', { subject: 'Re: KPSC' }, 0],
      ['a failed download', { fetchError: new Error('network') }, 0],
      ['a stored message', {}, 1],
    ])('the insert of %s fails', async (_name, opts, files) => {
      expect(await failInsert(() => ingestErrorOf(() => service.ingest(mailOf('m1', opts))))).toBe(
        'clean',
      );
      expectSafe(
        logged.includes('code=55P03') && !LEAK.test(logged) && !logged.includes('[email]'),
        'the log must hold only the SQLSTATE',
      );
      expect(await totals()).toEqual({ mails: 0, files, jobs: 0 });
    });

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
      ['NUL in the subject', { subject: '=?utf-8?B?AEtQU0M=?=' }, (row) => row.subject === 'KPSC'],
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
        'a Message-ID longer than 998 bytes',
        { messageId: `<${randomBytes(4000).toString('hex')}@example.invalid>` },
        (row) => row.rfc_message_id === null,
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

    it('keeps a Message-ID of exactly 998 bytes', async () => {
      const exact = `<${'a'.repeat(980)}@example.invalid>`;
      expect(exact.length).toBe(998);
      await service.ingest(mailOf('known', { messageId: exact }));
      expectSafe((await rows())[0]?.rfc_message_id === exact, 'the Message-ID must be kept');
    });
  });
});
