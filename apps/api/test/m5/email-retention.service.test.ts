import 'reflect-metadata';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { TestingModule } from '@nestjs/testing';
import {
  EMAIL_STATES,
  MANUAL_QUEUE_REASONS,
  SKIP_REASONS,
  type EmailState,
  type ParsedEmailV1,
} from '@vpm/shared';
import { and, asc, desc, eq, gt, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { testSender } from '../../../../packages/shared/test/fixtures/email-template.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import type { AuditActor } from '../../src/common/request-context.js';
import { loadEnv } from '../../src/config/env.js';
import { AuditService } from '../../src/modules/m1-platform/core/audit.service.js';
import { SettingsService } from '../../src/modules/m1-platform/core/settings.service.js';
import { auditLog, systemSettings } from '../../src/modules/m1-platform/schema.js';
import { EmailIngestService } from '../../src/modules/m5-tickets/email/email-ingest.service.js';
import {
  EMAIL_RETENTION_CRON,
  EmailRetentionService,
  RETENTION_BATCH,
} from '../../src/modules/m5-tickets/email/email-retention.service.js';
import { emailMessages } from '../../src/modules/m5-tickets/email/schema.js';
import { emlKeyOf, EncryptedEmlStore, type EmlStore } from '../../src/storage/eml-store.js';
import { FileBlobStore } from '../../src/storage/file-blob.js';
import { S3BlobStore } from '../../src/storage/s3-blob.js';
import { unexpectedLogLines } from '../helpers/email-log.js';
import {
  createEmailModule,
  mailOf,
  MemoryEmlStore,
  MemoryQueue,
} from '../helpers/email-pipeline.js';
import { awaitSensitiveDb } from '../helpers/sensitive-db.js';
import { createTestDb, type TestDb } from '../helpers/test-db.js';

const SYSTEM: AuditActor = { userId: null, source: 'SYSTEM' };
/** 24 months, the default, before this time is 2026-12-26T10:00:00+07:00. */
const NOW = new Date('2028-12-26T10:00:00+07:00');
const CUTOFF = '2026-12-26T10:00:00+07:00';
const EXPIRED = new Date('2026-12-01T00:00:00Z');

const sourceIdOf = (name: string) => `file:${name}.eml`;
/** The key as it was before each run had its own: mails stored that way must still expire. */
const keyOf = (name: string) =>
  `eml/2026/12/${createHash('sha256').update(sourceIdOf(name)).digest('hex')}.bin`;

/** The reason that the state needs. */
const reasonOf = (state: EmailState) =>
  state === 'BO_QUA' ? SKIP_REASONS[0] : state === 'HANG_DOI_TAY' ? MANUAL_QUEUE_REASONS[0] : null;

describe('EmailRetentionService', { timeout: 60_000 }, () => {
  let testDb: TestDb;
  let moduleRef: TestingModule;
  let service: EmailRetentionService;
  let memory: MemoryEmlStore;
  let store: EmlStore;
  let lastAuditId: number;
  let logged: string;

  beforeAll(async () => {
    testDb = await createTestDb();
    moduleRef = await createEmailModule(testDb.db, loadEnv({ NODE_ENV: 'test' }), {
      store: () => store,
      queue: () => new MemoryQueue(testDb.db),
    });
    service = moduleRef.get(EmailRetentionService);
  });

  afterAll(async () => {
    await moduleRef.close();
    await testDb.close();
  });

  beforeEach(async () => {
    await testDb.db.delete(emailMessages);
    await testDb.db.delete(systemSettings);
    memory = new MemoryEmlStore();
    store = memory;
    // Rows of the log can never be deleted, so each test only looks at the new ones.
    const [last] = await testDb.db
      .select({ id: auditLog.id })
      .from(auditLog)
      .orderBy(desc(auditLog.id))
      .limit(1);
    lastAuditId = Number(last?.id ?? 0);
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

  /** A mail with a file, received long before the cutoff unless `values` says otherwise. */
  const addMail = async (
    name: string,
    values: Partial<typeof emailMessages.$inferInsert> = {},
  ): Promise<number> => {
    const eml_path = values.eml_path === undefined ? keyOf(name) : values.eml_path;
    if (eml_path !== null) {
      await store.put(eml_path, Buffer.from(`mail ${name}`));
    }
    const [row] = await awaitSensitiveDb(
      'insert a mail',
      testDb.db
        .insert(emailMessages)
        .values({
          gmail_message_id: sourceIdOf(name),
          sender: testSender('alerts'),
          subject: 'KPSC',
          received_at: EXPIRED,
          ...values,
          eml_path,
        })
        .returning({ id: emailMessages.id }),
    );
    return row!.id;
  };

  const rows = () => testDb.db.select().from(emailMessages).orderBy(asc(emailMessages.id));

  /** `name` of each mail, in order, with what is left of its file. */
  const files = async () =>
    (await rows()).map((row) => ({
      name: /^file:(.*)\.eml$/.exec(row.gmail_message_id)?.[1],
      has_path: row.eml_path !== null,
      deleted_at: row.eml_deleted_at?.toISOString() ?? null,
    }));

  const kept = (name: string) => ({ name, has_path: true, deleted_at: null });
  const gone = (name: string, at = NOW) => ({
    name,
    has_path: false,
    deleted_at: at.toISOString(),
  });

  const newAudits = async () =>
    testDb.db
      .select({
        entity_id: auditLog.entity_id,
        field: auditLog.field,
        old_value: auditLog.old_value,
        new_value: auditLog.new_value,
        user_id: auditLog.user_id,
        source: auditLog.source,
      })
      .from(auditLog)
      .where(and(eq(auditLog.entity, 'email_retention'), gt(auditLog.id, lastAuditId)))
      .orderBy(asc(auditLog.id));

  const auditOf = (
    deleted: number,
    failed: number,
    { orphans = 0, cutoff = CUTOFF, day = '2028-12-26' } = {},
  ) => ({
    entity_id: day,
    field: null,
    old_value: null,
    new_value: JSON.stringify({ cutoff, deleted, failed, orphans }),
    user_id: null,
    source: 'SYSTEM',
  });

  /** An error of the store or the database holds keys and addresses, so no matcher ever gets one. */
  const failsWith = (run: Promise<unknown>, message: string) =>
    run.then(
      () => false,
      (err: unknown) => err instanceof Error && err.message === message,
    );
  const expectIncomplete = async (run: Promise<unknown>) =>
    expectSafe(
      await failsWith(run, 'EMAIL_RETENTION_INCOMPLETE'),
      'purge must fail with EMAIL_RETENTION_INCOMPLETE',
    );

  /** Files on the disk, encrypted, as without S3. */
  const withRealStore = async (run: (root: string) => Promise<void>) => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'vpm-retention-'));
    store = new EncryptedEmlStore(new FileBlobStore(root), {
      keys: new Map([[1, randomBytes(32)]]),
      currentKeyId: 1,
    });
    try {
      await run(root);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  };

  it('the schedule and the batch are the ones of the plan', () => {
    expect([EMAIL_RETENTION_CRON, RETENTION_BATCH]).toEqual(['0 2 * * *', 200]);
  });

  it('T01-01: deletes only what is strictly older than the retention time', async () => {
    for (const [name, time] of [
      ['before', '09:59:59'],
      ['same', '10:00:00'],
      ['after', '10:00:01'],
    ] as const) {
      await addMail(name, { received_at: new Date(`2026-12-26T${time}+07:00`) });
    }
    expect(await service.purge(NOW)).toEqual({ deleted: 1, failed: 0, orphans: 0 });
    expect(await files()).toEqual([gone('before'), kept('same'), kept('after')]);
    expectSafe(
      [...memory.stored.keys()].join() === [keyOf('same'), keyOf('after')].join(),
      'T01-01: only the file of the oldest mail may be deleted',
    );
    expect(await newAudits()).toEqual([auditOf(1, 0)]);
  });

  it('the cutoff has whole seconds, so the audit row holds the one that was used', async () => {
    await addMail('before', { received_at: new Date('2026-12-26T09:59:59.999+07:00') });
    await addMail('same second', { received_at: new Date('2026-12-26T10:00:00.200+07:00') });
    const now = new Date('2028-12-26T10:00:00.500+07:00');
    expect(await service.purge(now)).toEqual({ deleted: 1, failed: 0, orphans: 0 });
    expect(await files()).toEqual([gone('before', now), kept('same second')]);
    expect(await newAudits()).toEqual([auditOf(1, 0)]);
  });

  it('a stop during a batch: the current mail is completed, no other one is deleted', async () => {
    for (const name of ['m1', 'm2', 'm3']) {
      await addMail(name);
    }
    const stop = new AbortController();
    const remove = memory.delete.bind(memory);
    vi.spyOn(memory, 'delete').mockImplementation(async (key) => {
      await remove(key);
      if (key === keyOf('m2')) {
        stop.abort();
      }
    });
    await expectIncomplete(service.purge(NOW, stop.signal));
    expect(await files()).toEqual([gone('m1'), gone('m2'), kept('m3')]);
    expect(memory.deletes).toBe(2);
    expect(await newAudits()).toEqual([auditOf(2, 0)]);

    expect(await service.purge(NOW, new AbortController().signal)).toEqual({
      deleted: 1,
      failed: 0,
      orphans: 0,
    });
    expect(await newAudits()).toEqual([auditOf(2, 0), auditOf(1, 0)]);
  });

  it('a stop before the first batch: no mail is read, nothing is deleted or recorded', async () => {
    await addMail('m1');
    const select = vi.spyOn(testDb.db, 'select');
    await expectIncomplete(service.purge(NOW, AbortSignal.abort()));
    const reads = select.mock.calls.length;
    select.mockRestore();
    // Only the setting.
    expect([reads, memory.deletes]).toEqual([1, 0]);
    expect(await files()).toEqual([kept('m1')]);
    expect(await newAudits()).toEqual([]);
  });

  it('a stop while the last batch is read, which is empty: the run is not complete', async () => {
    await addMail('m1');
    const stop = new AbortController();
    const select = testDb.db.select.bind(testDb.db);
    let reads = 0;
    const spy = vi
      .spyOn(testDb.db, 'select')
      .mockImplementation((...args: Parameters<typeof select>) => {
        reads += 1;
        // The setting, the first batch, then this one, which finds nothing.
        if (reads === 3) {
          stop.abort();
        }
        return select(...args);
      });
    await expectIncomplete(service.purge(NOW, stop.signal));
    spy.mockRestore();
    expect(reads).toBe(3);
    expect(await files()).toEqual([gone('m1')]);
    expect(await newAudits()).toEqual([auditOf(1, 0)]);
    expectSafe(logged.includes('Email retention stopped early'), 'the log must tell of the stop');
  });

  it('the next batch cannot be read: what was deleted is on record, then the error leaves', async () => {
    await addMail('m1');
    await addMail('m2');
    memory.undeletable.add(keyOf('m2'));
    const select = testDb.db.select.bind(testDb.db);
    let reads = 0;
    const spy = vi
      .spyOn(testDb.db, 'select')
      .mockImplementation((...args: Parameters<typeof select>) => {
        reads += 1;
        // The setting, the first batch, then this one.
        if (reads === 3) {
          throw new Error('SECOND_BATCH_FAILED');
        }
        return select(...args);
      });
    const isOriginal = await failsWith(service.purge(NOW), 'SECOND_BATCH_FAILED');
    spy.mockRestore();
    expectSafe(isOriginal, 'the error of the read must leave purge');
    expect(await files()).toEqual([gone('m1'), kept('m2')]);
    expect(await newAudits()).toEqual([auditOf(1, 1)]);
  });

  it.each([
    ['with its folder', false],
    ['and its folder is still there, but empty', true],
  ])('the disk is away %s: the row keeps its path until it is back', async (_name, isEmpty) => {
    await withRealStore(async (root) => {
      await addMail('m1');
      await rename(root, `${root}-away`);
      try {
        if (isEmpty) {
          await mkdir(root);
        }
        await expectIncomplete(service.purge(NOW));
      } finally {
        await rm(root, { recursive: true, force: true });
        await rename(`${root}-away`, root);
      }
      expect(await files()).toEqual([kept('m1')]);
      expectSafe(existsSync(path.join(root, keyOf('m1'))), 'the file must still be there');

      expect(await service.purge(NOW)).toEqual({ deleted: 1, failed: 0, orphans: 0 });
      expect(await files()).toEqual([gone('m1')]);
      expectSafe(!existsSync(path.join(root, keyOf('m1'))), 'the file must be gone');
      // Without the root, the files cannot be listed either.
      expect(await newAudits()).toEqual([auditOf(0, isEmpty ? 1 : 2), auditOf(1, 0)]);
    });
  });

  describe('the audit row cannot be written', () => {
    const PAUSE = 500;
    /** `write` fails this many times. Returns the pauses between the attempts, which take no time. */
    const failWrite = (times: number) => {
      const spy = vi.spyOn(moduleRef.get(AuditService), 'write');
      for (let i = 0; i < times; i += 1) {
        spy.mockRejectedValueOnce(new Error('AUDIT_FAILED'));
      }
      const pauses: (number | undefined)[] = [];
      vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms?: number) => {
        pauses.push(ms);
        queueMicrotask(run);
      }) as unknown as typeof setTimeout);
      return { spy, pauses };
    };
    const notRecorded = (counts: string) =>
      logged.includes(
        `Email retention not recorded (cutoff=${CUTOFF}, ${counts}, orphans=0, code=AUDIT_WRITE_FAILED, sqlstate=UNKNOWN)`,
      );

    it('once: the next attempt writes one row with the right counts', async () => {
      await addMail('m1');
      const { spy, pauses } = failWrite(1);
      expect(await service.purge(NOW)).toEqual({ deleted: 1, failed: 0, orphans: 0 });
      expect([spy.mock.calls.length, pauses]).toEqual([2, [PAUSE]]);
      expect(await newAudits()).toEqual([auditOf(1, 0)]);
      expectSafe(!logged.includes('not recorded'), 'nothing was lost');
    });

    it('three times: the run fails, and the log holds what the row would', async () => {
      await addMail('m1');
      const { spy, pauses } = failWrite(3);
      expectSafe(await failsWith(service.purge(NOW), 'AUDIT_FAILED'), 'the run must fail');
      expect([spy.mock.calls.length, pauses]).toEqual([3, [PAUSE, PAUSE]]);
      expect(await files()).toEqual([gone('m1')]);
      expect(await newAudits()).toEqual([]);
      expectSafe(notRecorded('deleted=1, failed=0'), 'the log must hold the counts');
    });

    it('after the next batch could not be read: the error of the read leaves', async () => {
      await addMail('m1');
      failWrite(3);
      const next = service as unknown as { nextBatch(...args: unknown[]): Promise<unknown[]> };
      const nextBatch = next.nextBatch.bind(service);
      vi.spyOn(next, 'nextBatch')
        .mockImplementationOnce((...args) => nextBatch(...args))
        .mockRejectedValueOnce(new Error('SECOND_BATCH_FAILED'));
      const isOriginal = await failsWith(service.purge(NOW), 'SECOND_BATCH_FAILED');
      expectSafe(isOriginal, 'the first error must leave purge');
      expectSafe(notRecorded('deleted=1, failed=0'), 'the log must hold the counts');
    });

    it('after a file could not be deleted: the code of the run leaves', async () => {
      await addMail('m1');
      memory.undeletable.add(keyOf('m1'));
      failWrite(3);
      await expectIncomplete(service.purge(NOW));
      expectSafe(notRecorded('deleted=0, failed=1'), 'the log must hold the counts');
    });
  });

  it('two runs at the same time: each mail is deleted and counted once', async () => {
    const names = ['m1', 'm2', 'm3', 'm4'];
    for (const name of names) {
      await addMail(name);
    }
    const counts = await Promise.all([service.purge(NOW), service.purge(NOW)]);
    expect([counts[0].deleted + counts[1].deleted, counts[0].failed + counts[1].failed]).toEqual([
      names.length,
      0,
    ]);
    expect(await files()).toEqual(names.map((name) => gone(name)));
    expect(memory.stored.size).toBe(0);
  });

  it('T01-02: counts months in Vietnam time, back to the last day of a short month', async () => {
    await moduleRef.get(SettingsService).setMany(SYSTEM, { eml_retention_months: 1 });
    const now = new Date('2027-03-31T00:30:00+07:00');
    await addMail('before', { received_at: new Date('2027-02-28T00:29:59+07:00') });
    await addMail('same', { received_at: new Date('2027-02-28T00:30:00+07:00') });
    expect(await service.purge(now)).toEqual({ deleted: 1, failed: 0, orphans: 0 });
    expect(await files()).toEqual([gone('before', now), kept('same')]);
    expect(await newAudits()).toEqual([
      auditOf(1, 0, { cutoff: '2027-02-28T00:30:00+07:00', day: '2027-03-31' }),
    ]);
  });

  it('T01-03: the file is gone and everything else in the row stays', async () => {
    await withRealStore(async (root) => {
      const id = await addMail('m1', {
        state: 'DA_PHAN_TICH',
        lifecycle: 'OPEN',
        version: 3,
        reference_no: 'INC000000000001',
        parsed: { v: 1 } as unknown as ParsedEmailV1,
      });
      const [before] = await rows();
      expect(await service.purge(NOW)).toEqual({ deleted: 1, failed: 0, orphans: 0 });

      const [after, ...others] = await rows();
      expect(others.length).toBe(0);
      expectSafe(
        JSON.stringify(after) ===
          JSON.stringify({ ...before, eml_path: null, eml_deleted_at: NOW, updated_at: NOW }),
        'T01-03: only the three columns of the deletion may change',
      );
      expect(after?.id).toBe(id);
      expectSafe(!existsSync(path.join(root, keyOf('m1'))), 'T01-03: the file must be gone');
      expectSafe(
        await failsWith(store.get(keyOf('m1')), 'EML_STORE_GET_FAILED'),
        'T01-03: reading the file must fail',
      );
    });
  });

  it('T01-04: a file that cannot be deleted does not stop the others', async () => {
    await addMail('m1');
    const failedId = await addMail('m2');
    await addMail('m3');
    memory.undeletable.add(keyOf('m2'));

    await expectIncomplete(service.purge(NOW));
    expect(await files()).toEqual([gone('m1'), kept('m2'), gone('m3')]);
    expectSafe(
      [...memory.stored.keys()].join() === keyOf('m2'),
      'T01-04: the row that keeps its path must keep its file',
    );
    expect(await newAudits()).toEqual([auditOf(2, 1)]);
    expectSafe(
      logged.includes(`(email_message.id=${failedId}, code=EML_DELETE_FAILED, sqlstate=UNKNOWN)`),
      'T01-04: the log must hold the id and the code',
    );
  });

  it('T01-05: the file is gone but the update failed: the next run completes the row', async () => {
    await withRealStore(async (root) => {
      await addMail('m1');
      await addMail('m2');
      await testDb.db.execute(sql`
        CREATE OR REPLACE FUNCTION force_failure() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.gmail_message_id = 'file:m1.eml' THEN
            RAISE EXCEPTION 'forced failure %', NEW.sender USING ERRCODE = '55P03';
          END IF;
          RETURN NEW;
        END $$
      `);
      await testDb.db.execute(sql`
        CREATE TRIGGER force_failure BEFORE UPDATE ON email_message
          FOR EACH ROW EXECUTE FUNCTION force_failure()
      `);
      try {
        await expectIncomplete(service.purge(NOW));
      } finally {
        await testDb.db.execute(sql`DROP TRIGGER force_failure ON email_message`);
      }
      expect(await files()).toEqual([kept('m1'), gone('m2')]);
      expectSafe(!existsSync(path.join(root, keyOf('m1'))), 'T01-05: the file must be gone');
      expectSafe(
        logged.includes('code=EML_DELETE_FAILED, sqlstate=55P03'),
        'T01-05: the log must hold the SQLSTATE',
      );

      expect(await service.purge(NOW)).toEqual({ deleted: 1, failed: 0, orphans: 0 });
      expect(await files()).toEqual([gone('m1'), gone('m2')]);
      expect(await newAudits()).toEqual([auditOf(1, 1), auditOf(1, 0)]);
    });
  });

  it('T01-06: a whole batch that fails does not hide the mails after it', async () => {
    const names = Array.from({ length: 401 }, (_, i) => `m${i}`);
    for (const name of names) {
      memory.stored.set(keyOf(name), Buffer.from('mail'));
    }
    for (const name of names.slice(0, 200)) {
      memory.undeletable.add(keyOf(name));
    }
    await awaitSensitiveDb(
      'insert the mails',
      testDb.db.insert(emailMessages).values(
        names.map((name) => ({
          gmail_message_id: sourceIdOf(name),
          sender: testSender('alerts'),
          subject: 'KPSC',
          received_at: EXPIRED,
          eml_path: keyOf(name),
        })),
      ),
    );
    // One read of the setting and four batches. Without a limit, a loop that never ends would hang.
    const select = testDb.db.select.bind(testDb.db);
    let reads = 0;
    const spy = vi
      .spyOn(testDb.db, 'select')
      .mockImplementation((...args: Parameters<typeof select>) => {
        reads += 1;
        if (reads > 10) {
          throw new Error('TOO_MANY_READS');
        }
        return select(...args);
      });
    await expectIncomplete(service.purge(NOW));
    spy.mockRestore();

    expect([reads, memory.deletes]).toEqual([5, 401]);
    expect(await files()).toEqual([
      ...names.slice(0, 200).map(kept),
      ...names.slice(200).map((name) => gone(name)),
    ]);
    expect(memory.stored.size).toBe(200);
    expect(await newAudits()).toEqual([auditOf(201, 200)]);
  });

  it.each([
    ['accepts the deletion without doing it', 202, {}],
    ['only hides the file behind a delete marker', 204, { 'x-amz-delete-marker': 'true' }],
  ] as const)('a bucket that %s: the row keeps its path', async (_name, status, headers) => {
    const server = createServer((req, res) => {
      req.resume().on('end', () => {
        const isDelete = req.method === 'DELETE';
        res
          .writeHead(isDelete ? status : 200, isDelete ? headers : {})
          .end(
            req.method === 'GET'
              ? '<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>'
              : undefined,
          );
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const config = {
        endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        region: 'us-east-1',
        bucket: 'vpm-test-bucket',
        accessKeyId: 'fake-access-id',
        secretAccessKey: 'fake-secret-value',
        forcePathStyle: true,
      };
      store = new EncryptedEmlStore(new S3BlobStore(config, { maxAttempts: 1 }));
      const id = await addMail('m1');
      await expectIncomplete(service.purge(NOW));
      expect(await files()).toEqual([kept('m1')]);
      expect(await newAudits()).toEqual([auditOf(0, 1)]);
      expectSafe(
        logged.includes(`(email_message.id=${id}, code=EML_DELETE_FAILED, sqlstate=UNKNOWN)`),
        'the log must hold the id and the code',
      );
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('T01-07: nothing has expired: no deletion and no audit row', async () => {
    await addMail('recent', { received_at: NOW });
    await addMail('no-file', { eml_path: null });
    expect(await service.purge(NOW)).toEqual({ deleted: 0, failed: 0, orphans: 0 });
    expect(await files()).toEqual([
      kept('recent'),
      { name: 'no-file', has_path: false, deleted_at: null },
    ]);
    expect(memory.deletes).toBe(0);
    expect(await newAudits()).toEqual([]);
  });

  it('T01-15: deletes the file of a mail in any state, and a second run finds nothing', async () => {
    for (const state of EMAIL_STATES) {
      await addMail(state, { state, reason: reasonOf(state) });
    }
    expect(await service.purge(NOW)).toEqual({
      deleted: EMAIL_STATES.length,
      failed: 0,
      orphans: 0,
    });
    expect(await files()).toEqual(EMAIL_STATES.map((state) => gone(state)));
    expect((await rows()).map((row) => row.state)).toEqual([...EMAIL_STATES]);
    expect(memory.stored.size).toBe(0);

    expect(await service.purge(NOW)).toEqual({ deleted: 0, failed: 0, orphans: 0 });
    expect(memory.deletes).toBe(EMAIL_STATES.length);
    expect(await newAudits()).toEqual([auditOf(EMAIL_STATES.length, 0)]);
  });

  it('T01-15: the same mails scanned again: nothing is downloaded and no row changes', async () => {
    for (const state of EMAIL_STATES) {
      await addMail(state, { state, reason: reasonOf(state) });
    }
    await service.purge(NOW);
    const before = await rows();
    const { puts } = memory;

    const results: unknown[] = [];
    let downloads = 0;
    for (const state of EMAIL_STATES) {
      const mail = mailOf(sourceIdOf(state), { receivedAt: EXPIRED });
      results.push(await moduleRef.get(EmailIngestService).ingest(mail));
      downloads += mail.fetchRaw.mock.calls.length;
    }
    expect(results).toEqual(before.map(({ id }) => ({ outcome: 'DA_CO', emailId: id })));
    expect([downloads, memory.puts - puts]).toEqual([0, 0]);
    expectSafe(
      JSON.stringify(await rows()) === JSON.stringify(before),
      'T01-15: a scan must not change a mail whose file has expired',
    );
  });

  it('deletes the file of a mail stored with a key of its run, and one with the older key', async () => {
    await addMail('new', { eml_path: emlKeyOf(sourceIdOf('new'), EXPIRED) });
    await addMail('old');
    expect(await service.purge(NOW)).toEqual({ deleted: 2, failed: 0, orphans: 0 });
    expect(await files()).toEqual([gone('new'), gone('old')]);
    expect(memory.stored.size).toBe(0);
  });

  it('never deletes a file whose key is not one of the mail', async () => {
    await addMail('recent', { received_at: NOW });
    const ids = [
      await addMail('m1', { eml_path: keyOf('recent') }),
      await addMail('m2', { eml_path: 'eml/2026/12/other.bin' }),
      await addMail('m3', { eml_path: '../backup/database.bin' }),
    ];
    await addMail('m4');
    const before = [...memory.stored.keys()].filter((key) => key !== keyOf('m4'));

    await expectIncomplete(service.purge(NOW));
    expect(await files()).toEqual([kept('recent'), kept('m1'), kept('m2'), kept('m3'), gone('m4')]);
    expectSafe(
      [...memory.stored.keys()].join() === before.join(),
      'a file of another mail is gone',
    );
    expect(memory.deletes).toBe(1);
    expect(await newAudits()).toEqual([auditOf(1, 3)]);
    expectSafe(
      ids.every((id) => logged.includes(`(email_message.id=${id}, code=EML_KEY_MISMATCH)`)),
      'the log must hold the id and the code of each',
    );
  });

  describe('files that no row points at', () => {
    const DAY = 24 * 60 * 60 * 1000;
    const LONG_AGO = new Date('2026-11-02T00:00:00Z');
    const orphanOf = (name: string, month = '2026/11') =>
      keyOf(name)
        .replace('2026/12', month)
        .replace('.bin', `-${'ab'.repeat(16)}.bin`);

    const addFile = (key: string, modifiedAt = LONG_AGO) => {
      memory.stored.set(key, Buffer.from('mail'));
      memory.modifiedAt.set(key, modifiedAt);
      return key;
    };
    const expectLeft = (...keys: string[]) =>
      expectSafe(
        [...memory.stored.keys()].sort().join() === keys.sort().join(),
        'wrong files are left',
      );
    /** In the order in which they are listed. */
    const addSorted = (...names: string[]) => names.map((name) => addFile(orphanOf(name))).sort();

    it('are deleted when they are from a month before the cutoff', async () => {
      addFile(orphanOf('m1'));
      addFile(orphanOf('m2', '2025/12'));
      // Without the tail, as older versions named it.
      addFile(keyOf('m3').replace('2026/12', '2026/01'));
      expect(await service.purge(NOW)).toEqual({ deleted: 0, failed: 0, orphans: 3 });
      expectLeft();
      expect(await newAudits()).toEqual([auditOf(0, 0, { orphans: 3 })]);
      expectSafe(
        logged.includes('Email retention finished (deleted=0, failed=0, orphans=3)'),
        'the log must hold the counts',
      );

      expect(await service.purge(NOW)).toEqual({ deleted: 0, failed: 0, orphans: 0 });
      expect((await newAudits()).length).toBe(1);
    });

    it('stay in the month of the cutoff and later, and no later file is read', async () => {
      addFile(orphanOf('m1'));
      const left = [addFile(orphanOf('m2', '2026/12')), addFile(orphanOf('m3', '2027/01'))];
      let listed = 0;
      const list = memory.list.bind(memory);
      vi.spyOn(memory, 'list').mockImplementation(async function* (prefix) {
        for await (const file of list(prefix)) {
          listed += 1;
          yield file;
        }
      });
      expect(await service.purge(NOW)).toEqual({ deleted: 0, failed: 0, orphans: 1 });
      expectLeft(...left);
      expect(listed).toBe(2);
    });

    it('the month is the one of UTC, as in the key', async () => {
      await moduleRef.get(SettingsService).setMany(SYSTEM, { eml_retention_months: 1 });
      const key = addFile(orphanOf('m1'));
      // The cutoff is 2026-12-01T03:00:00+07:00, which is still November in UTC.
      const early = new Date('2027-01-01T03:00:00+07:00');
      expect(await service.purge(early)).toEqual({ deleted: 0, failed: 0, orphans: 0 });
      expectLeft(key);
      const late = new Date('2027-01-01T07:00:00+07:00');
      expect(await service.purge(late)).toEqual({ deleted: 0, failed: 0, orphans: 1 });
    });

    it('stay for 24 hours after they were written', async () => {
      const recent = addFile(orphanOf('m1'), new Date(NOW.getTime() - DAY));
      addFile(orphanOf('m2'), new Date(NOW.getTime() - DAY - 1));
      expect(await service.purge(NOW)).toEqual({ deleted: 0, failed: 0, orphans: 1 });
      expectLeft(recent);
    });

    it('do not include the file of a mail that could not be deleted before', async () => {
      const [mine, other] = [addFile(orphanOf('m1')), addFile(orphanOf('m2'))];
      await addMail('m1', { eml_path: mine });
      // The key is of another mail, so the first step does not touch the file.
      await addMail('m3', { eml_path: other });
      // The next deletion of the same file would work.
      const remove = vi.spyOn(memory, 'delete').mockRejectedValueOnce(new Error('away'));
      await expectIncomplete(service.purge(NOW));
      expect(await files()).toEqual([kept('m1'), kept('m3')]);
      expectLeft(mine, other);
      expect(remove.mock.calls.length).toBe(1);
      expect(await newAudits()).toEqual([auditOf(0, 2)]);
    });

    it('stay when the key is not one that the system writes', async () => {
      const key = orphanOf('m1');
      const left = [
        'eml/0000/other.bin',
        'eml/2026/11/other.bin',
        `${key}.bak`,
        key.replace('/11/', '/11/copy/'),
        key.replace('/11/', '/00/'),
        key.replace('eml/', 'backup/'),
      ].map((name) => addFile(name));
      addFile(key);
      expect(await service.purge(NOW)).toEqual({ deleted: 0, failed: 0, orphans: 1 });
      expectLeft(...left);
    });

    it('are looked up in batches', async () => {
      const names = Array.from({ length: RETENTION_BATCH + 1 }, (_, i) => `m${i}`);
      addSorted(...names);
      const select = vi.spyOn(testDb.db, 'select');
      expect(await service.purge(NOW)).toEqual({ deleted: 0, failed: 0, orphans: names.length });
      const reads = select.mock.calls.length;
      select.mockRestore();
      // The setting, the mails that have expired, and two batches of files.
      expect(reads).toBe(4);
      expectLeft();
    });

    it('a stop during the scan: the next file stays, and the run is not complete', async () => {
      const [, ...left] = addSorted('m1', 'm2', 'm3');
      const stop = new AbortController();
      const remove = memory.delete.bind(memory);
      vi.spyOn(memory, 'delete').mockImplementation(async (key) => {
        await remove(key);
        stop.abort();
      });
      await expectIncomplete(service.purge(NOW, stop.signal));
      expectLeft(...left);
      expect(await newAudits()).toEqual([auditOf(0, 0, { orphans: 1 })]);
      expectSafe(logged.includes('Email retention stopped early'), 'the log must tell of the stop');
    });

    it('a stop while the files are listed: nothing is deleted', async () => {
      const left = addSorted('m1', 'm2');
      const stop = new AbortController();
      const list = memory.list.bind(memory);
      vi.spyOn(memory, 'list').mockImplementation(async function* (prefix) {
        yield* list(prefix);
        stop.abort();
      });
      await expectIncomplete(service.purge(NOW, stop.signal));
      expectLeft(...left);
      expect(await newAudits()).toEqual([]);
    });

    it('one cannot be deleted: the others are, and the run is not complete', async () => {
      const [first] = addSorted('m1', 'm2', 'm3');
      memory.undeletable.add(first!);
      await expectIncomplete(service.purge(NOW));
      expectLeft(first!);
      expect(await newAudits()).toEqual([auditOf(0, 1, { orphans: 2 })]);
      expectSafe(
        logged.includes('Email file without a mail not deleted (code=EML_DELETE_FAILED)'),
        'the log must hold the code',
      );
    });

    it('the list fails halfway: what was listed is deleted, and the run is not complete', async () => {
      const [, second] = addSorted('m1', 'm2');
      const list = memory.list.bind(memory);
      vi.spyOn(memory, 'list').mockImplementation(async function* (prefix) {
        for await (const file of list(prefix)) {
          yield file;
          throw new Error(`cannot list ${prefix}`);
        }
      });
      await expectIncomplete(service.purge(NOW));
      expectLeft(second!);
      expect(await newAudits()).toEqual([auditOf(0, 1, { orphans: 1 })]);
      expectSafe(
        logged.includes('Email files not listed (code=EML_LIST_FAILED)'),
        'the log must hold the code',
      );
    });

    it('the rows cannot be read: no file is deleted, and the error leaves', async () => {
      const left = addSorted('m1', 'm2');
      const select = testDb.db.select.bind(testDb.db);
      let reads = 0;
      const spy = vi
        .spyOn(testDb.db, 'select')
        .mockImplementation((...args: Parameters<typeof select>) => {
          reads += 1;
          // The setting, the mails that have expired, then this one.
          if (reads === 3) {
            throw new Error('LOOKUP_FAILED');
          }
          return select(...args);
        });
      const isOriginal = await failsWith(service.purge(NOW), 'LOOKUP_FAILED');
      spy.mockRestore();
      expectSafe(isOriginal, 'the error of the read must leave purge');
      expectLeft(...left);
    });
  });

  it('a row that no longer points at the deleted file is neither changed nor counted', async () => {
    await addMail('m1');
    const remove = memory.delete.bind(memory);
    vi.spyOn(memory, 'delete').mockImplementation(async (key) => {
      await remove(key);
      await testDb.db.update(emailMessages).set({ eml_path: keyOf('new') });
    });
    expect(await service.purge(NOW)).toEqual({ deleted: 0, failed: 0, orphans: 0 });
    expect(await files()).toEqual([kept('m1')]);
    expect(await newAudits()).toEqual([]);
  });
});
