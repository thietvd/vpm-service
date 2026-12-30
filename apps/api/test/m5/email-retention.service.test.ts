import 'reflect-metadata';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readdir, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { PGlite } from '@electric-sql/pglite';
import type { TestingModule } from '@nestjs/testing';
import {
  EMAIL_STATES,
  MANUAL_QUEUE_REASONS,
  SKIP_REASONS,
  type EmailState,
  type ParsedEmailV1,
} from '@vpm/shared';
import { and, asc, desc, eq, gt, sql, type SQLWrapper } from 'drizzle-orm';
import { PgDatabase, PgDialect, PgTransaction } from 'drizzle-orm/pg-core';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { testSender } from '../../../../packages/shared/test/fixtures/email-template.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { createDeferred } from '../../../web/test/helpers/deferred.js';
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
import { EmlFilesInUse } from '../../src/modules/m5-tickets/email/eml-files-in-use.js';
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
import {
  captureEmailState,
  expectEmailStateChanges,
  expectedRetentionAudit,
} from '../helpers/email-state.js';
import { awaitSensitiveDb } from '../helpers/sensitive-db.js';
import { createTestDb, type TestDb } from '../helpers/test-db.js';
import { HAS_POSTGRES } from '../helpers/writer-verification.js';
import { s3Page } from '../storage/s3-page.js';

const SYSTEM: AuditActor = { userId: null, source: 'SYSTEM' };
/** 24 months, the default, before this time is 2026-12-26T10:00:00+07:00. */
const NOW = new Date('2028-12-26T10:00:00+07:00');
const CUTOFF = '2026-12-26T10:00:00+07:00';
const EXPIRED = new Date('2026-12-01T00:00:00Z');
/** In the UTC month before the one of `CUTOFF`, so a file of this month may be swept. */
const LAST_MONTH = new Date('2026-11-10T00:00:00Z');
const LAST_MONTH_PREFIX = 'eml/2026/11/';
/** Two days before `NOW`. */
const WRITTEN_AT = new Date('2028-12-24T10:00:00+07:00');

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
  let queue: MemoryQueue;
  let lastAuditId: number;
  let logged: string;

  beforeAll(async () => {
    testDb = await createTestDb();
    moduleRef = await createEmailModule(
      testDb.db,
      loadEnv({ NODE_ENV: 'test' }),
      {
        store: () => store,
        queue: () => queue,
      },
      testDb.owner,
    );
    service = moduleRef.get(EmailRetentionService);
  });

  afterAll(async () => {
    await moduleRef.close();
    await testDb.close();
  });

  beforeEach(async () => {
    await testDb.db.delete(emailMessages);
    await testDb.db.delete(systemSettings);
    await testDb.db.execute(sql`DELETE FROM test_job`);
    memory = new MemoryEmlStore();
    store = memory;
    queue = new MemoryQueue(testDb.db);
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

  /** Inserts only the database row without touching the file store. */
  const addMailRow = async (
    name: string,
    values: Partial<typeof emailMessages.$inferInsert> = {},
  ): Promise<number> => {
    const eml_path = values.eml_path === undefined ? keyOf(name) : values.eml_path;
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

  /** A mail with a file, received long before the cutoff unless `values` says otherwise. */
  const addMail = async (
    name: string,
    values: Partial<typeof emailMessages.$inferInsert> = {},
  ): Promise<number> => {
    const eml_path = values.eml_path === undefined ? keyOf(name) : values.eml_path;
    if (eml_path !== null) {
      await store.put(eml_path, Buffer.from(`mail ${name}`));
      memory.times.set(eml_path, WRITTEN_AT);
    }
    return addMailRow(name, { ...values, eml_path });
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

  /** The new rows, without the code of the run, which must be another one in each. */
  const newAudits = async () => {
    const found = await testDb.db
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
    const runs = new Set<unknown>();
    const audits = found.map((row) => {
      const { run, ...new_value } = JSON.parse(row.new_value!) as Record<string, unknown>;
      expectSafe(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(String(run)), 'wrong run');
      runs.add(run);
      return { ...row, new_value };
    });
    expect(runs.size).toBe(audits.length);
    return audits;
  };

  const auditOf = (
    deleted: number,
    failed: number,
    { cutoff = CUTOFF, day = '2028-12-26', orphans = 0 } = {},
  ) => ({
    entity_id: day,
    field: null,
    old_value: null,
    new_value: { cutoff, deleted, failed, orphans },
    user_id: null,
    source: 'SYSTEM',
  });

  /** A run that must succeed. The error of a query would hold keys, and Vitest would print it. */
  const purge = (now = NOW, signal?: AbortSignal) =>
    awaitSensitiveDb('purge', service.purge(now, signal));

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

  /** Runs with a real `S3BlobStore` in front of a server that `respond` plays. */
  const withS3 = async (
    respond: (req: IncomingMessage, res: ServerResponse) => void,
    run: () => Promise<void>,
  ) => {
    const server = createServer((req, res) => {
      req.resume().on('end', () => respond(req, res));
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
      await run();
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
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
    expect(await purge(NOW)).toEqual({ deleted: 1, failed: 0, orphans: 0 });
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
    expect(await purge(now)).toEqual({ deleted: 1, failed: 0, orphans: 0 });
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

    expect(await purge(NOW, new AbortController().signal)).toEqual({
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
        // The setting, the first batch, its shared-key check, then this one, which finds nothing.
        if (reads === 4) {
          stop.abort();
        }
        return select(...args);
      });
    await expectIncomplete(service.purge(NOW, stop.signal));
    spy.mockRestore();
    expect(reads).toBe(4);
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
        // The setting, the first batch, its shared-key check, then this one.
        if (reads === 4) {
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

  // Without its folder, the files cannot be listed either.
  it.each([
    ['with its folder', false, 2],
    ['and its folder is still there, but empty', true, 1],
  ])(
    'the disk is away %s: the row keeps its path until it is back',
    async (_n, isEmpty, failed) => {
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

        expect(await purge(NOW)).toEqual({ deleted: 1, failed: 0, orphans: 0 });
        expect(await files()).toEqual([gone('m1')]);
        expectSafe(!existsSync(path.join(root, keyOf('m1'))), 'the file must be gone');
        expect(await newAudits()).toEqual([auditOf(0, failed), auditOf(1, 0)]);
      });
    },
  );

  describe('the audit row cannot be written', () => {
    const PAUSE = 500;
    /** `write` fails this many times. Returns the pauses between the attempts, which take no time. */
    const failWrite = (times: number) => {
      const spy = vi.spyOn(moduleRef.get(AuditService), 'write');
      for (let i = 0; i < times; i += 1) {
        spy.mockRejectedValueOnce(new Error('AUDIT_FAILED'));
      }
      return { spy, pauses: skipPauses() };
    };
    // Never the global timer: the driver of the database needs it.
    const skipPauses = () => {
      const pauses: number[] = [];
      vi.spyOn(
        service as unknown as { pause(ms: number): Promise<void> },
        'pause',
      ).mockImplementation((ms) => {
        pauses.push(ms);
        return Promise.resolve();
      });
      return pauses;
    };
    /** The next row is written, and the connection is lost before the answer. */
    const loseAnswer = () => {
      const audit = moduleRef.get(AuditService);
      const write = audit.write.bind(audit);
      return vi.spyOn(audit, 'write').mockImplementationOnce(async (...args) => {
        await write(...args);
        throw new Error('AUDIT_FAILED');
      });
    };
    const notRecorded = (counts: string) =>
      logged.includes(
        `Email retention not recorded (cutoff=${CUTOFF}, ${counts}, code=AUDIT_WRITE_FAILED, sqlstate=UNKNOWN)`,
      );

    it('once: the next attempt writes one row with the right counts', async () => {
      await addMail('m1');
      const { spy, pauses } = failWrite(1);
      expect(await purge(NOW)).toEqual({ deleted: 1, failed: 0, orphans: 0 });
      expect([spy.mock.calls.length, pauses]).toEqual([2, [PAUSE]]);
      expect(await newAudits()).toEqual([auditOf(1, 0)]);
      expectSafe(!logged.includes('not recorded'), 'nothing was lost');
    });

    it('is written, but its answer is lost: there is still one row', async () => {
      await addMail('m1');
      const spy = loseAnswer();
      const pauses = skipPauses();
      expect(await purge()).toEqual({ deleted: 1, failed: 0, orphans: 0 });
      expect([spy.mock.calls.length, pauses]).toEqual([1, [PAUSE]]);
      expect(await newAudits()).toEqual([auditOf(1, 0)]);
    });

    it('a row of another run with the same counts is not taken for the one of this run', async () => {
      await addMail('m1');
      await purge();
      await addMail('m2');
      failWrite(1);
      await purge();
      expect(await newAudits()).toEqual([auditOf(1, 0), auditOf(1, 0)]);
    });

    it.each([
      ['once: the third attempt finds the row', 1, [auditOf(1, 0)]],
      ['twice: the run fails', 2, [auditOf(1, 0)]],
    ])('the answer is lost, and the row cannot be looked up %s', async (_name, times, audits) => {
      await addMail('m1');
      const spy = loseAnswer();
      const pauses = skipPauses();
      const lookup = vi.spyOn(moduleRef.get(AuditService), 'isWritten');
      for (let i = 0; i < times; i += 1) {
        lookup.mockRejectedValueOnce(new Error('LOOKUP_FAILED'));
      }
      if (times === 1) {
        expect(await purge()).toEqual({ deleted: 1, failed: 0, orphans: 0 });
      } else {
        expectSafe(await failsWith(service.purge(NOW), 'LOOKUP_FAILED'), 'the run must fail');
      }
      expect([spy.mock.calls.length, lookup.mock.calls.length, pauses]).toEqual([
        1,
        2,
        [PAUSE, PAUSE],
      ]);
      expect(await newAudits()).toEqual(audits);
    });

    it('three times: the run fails, and the log holds what the row would', async () => {
      await addMail('m1');
      const { spy, pauses } = failWrite(3);
      expectSafe(await failsWith(service.purge(NOW), 'AUDIT_FAILED'), 'the run must fail');
      expect([spy.mock.calls.length, pauses]).toEqual([3, [PAUSE, PAUSE]]);
      expect(await files()).toEqual([gone('m1')]);
      expect(await newAudits()).toEqual([]);
      expectSafe(notRecorded('deleted=1, failed=0, orphans=0'), 'the log must hold the counts');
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
      expectSafe(notRecorded('deleted=1, failed=0, orphans=0'), 'the log must hold the counts');
    });

    it('after a file could not be deleted: the code of the run leaves', async () => {
      await addMail('m1');
      memory.undeletable.add(keyOf('m1'));
      failWrite(3);
      await expectIncomplete(service.purge(NOW));
      expectSafe(notRecorded('deleted=0, failed=1, orphans=0'), 'the log must hold the counts');
    });
  });

  it('two runs at the same time: each mail is deleted and counted once', async () => {
    const names = ['m1', 'm2', 'm3', 'm4'];
    for (const name of names) {
      await addMail(name);
    }
    const counts = await Promise.all([purge(), purge()]);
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
    expect(await purge(now)).toEqual({ deleted: 1, failed: 0, orphans: 0 });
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
      expect(await purge(NOW)).toEqual({ deleted: 1, failed: 0, orphans: 0 });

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
      await testDb.owner!.db.execute(sql`
        CREATE OR REPLACE FUNCTION force_failure() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.gmail_message_id = 'file:m1.eml' THEN
            RAISE EXCEPTION 'forced failure %', NEW.sender USING ERRCODE = '55P03';
          END IF;
          RETURN NEW;
        END $$
      `);
      await testDb.owner!.db.execute(sql`
        CREATE TRIGGER force_failure BEFORE UPDATE ON email_message
          FOR EACH ROW EXECUTE FUNCTION force_failure()
      `);
      try {
        await expectIncomplete(service.purge(NOW));
      } finally {
        await testDb.owner!.db.execute(sql`DROP TRIGGER force_failure ON email_message`);
      }
      expect(await files()).toEqual([kept('m1'), gone('m2')]);
      expectSafe(!existsSync(path.join(root, keyOf('m1'))), 'T01-05: the file must be gone');
      expectSafe(
        logged.includes('code=EML_DELETE_FAILED, sqlstate=55P03'),
        'T01-05: the log must hold the SQLSTATE',
      );

      expect(await purge(NOW)).toEqual({ deleted: 1, failed: 0, orphans: 0 });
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
    // One read of the setting, four batches, and one shared-key query per non-empty batch.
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

    expect([reads, memory.deletes]).toEqual([8, 401]);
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
    const respond = ({ method }: IncomingMessage, res: ServerResponse) => {
      const isDelete = method === 'DELETE';
      res
        .writeHead(isDelete ? status : 200, isDelete ? headers : {})
        .end(method === 'GET' ? s3Page([]) : '');
    };
    await withS3(respond, async () => {
      const id = await addMail('m1');
      await expectIncomplete(service.purge(NOW));
      expect(await files()).toEqual([kept('m1')]);
      expect(await newAudits()).toEqual([auditOf(0, 1)]);
      expectSafe(
        logged.includes(`(email_message.id=${id}, code=EML_DELETE_FAILED, sqlstate=UNKNOWN)`),
        'the log must hold the id and the code',
      );
    });
  });

  it('T01-07: nothing has expired: no deletion and no audit row', async () => {
    await addMail('recent', { received_at: NOW });
    await addMail('no-file', { eml_path: null });
    expect(await purge(NOW)).toEqual({ deleted: 0, failed: 0, orphans: 0 });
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
    expect(await purge(NOW)).toEqual({
      deleted: EMAIL_STATES.length,
      failed: 0,
      orphans: 0,
    });
    expect(await files()).toEqual(EMAIL_STATES.map((state) => gone(state)));
    expect((await rows()).map((row) => row.state)).toEqual([...EMAIL_STATES]);
    expect(memory.stored.size).toBe(0);

    expect(await purge(NOW)).toEqual({ deleted: 0, failed: 0, orphans: 0 });
    expect(memory.deletes).toBe(EMAIL_STATES.length);
    expect(await newAudits()).toEqual([auditOf(EMAIL_STATES.length, 0)]);
  });

  it('T01-15: the same mails scanned again: nothing is downloaded and no row changes', async () => {
    for (const state of EMAIL_STATES) {
      await addMail(state, { state, reason: reasonOf(state) });
    }
    await purge(NOW);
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
    expect(await purge(NOW)).toEqual({ deleted: 2, failed: 0, orphans: 0 });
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

  it('a row that no longer points at the deleted file is neither changed nor counted', async () => {
    await addMail('m1');
    const remove = memory.delete.bind(memory);
    vi.spyOn(memory, 'delete').mockImplementation(async (key) => {
      await remove(key);
      await testDb.db.update(emailMessages).set({ eml_path: keyOf('new') });
    });
    expect(await purge(NOW)).toEqual({ deleted: 0, failed: 0, orphans: 0 });
    expect(await files()).toEqual([kept('m1')]);
    expect(await newAudits()).toEqual([]);
  });

  describe('#316: shared eml_path across rows', () => {
    const captureState = () =>
      captureEmailState({ db: testDb.db, store: memory, queue, logs: () => logged });

    interface CapturedQuery {
      readonly sql: string;
      readonly params: readonly unknown[];
    }

    const LEADING_SQL_COMMENTS_RE = /^\s*(?:--[^\r\n]*(?:\r?\n|$)|\/\*[\s\S]*?\*\/\s*)*/;
    const SELECT_OR_WITH_RE = /^(?:select|with)\b/i;
    const EMAIL_MESSAGE_SOURCE_RE =
      /\b(?:from|join)\s+(?:"?public"?\s*\.\s*)?(?:"email_message"|email_message(?![a-z0-9_]))/i;
    const GROUP_BY_EML_PATH_RE =
      /\bgroup\s+by\s+(?:(?:"?public"?\s*\.\s*)?"?email_message"?\s*\.\s*)?"?eml_path"?\b/i;
    const SHARED_KEY_IN_RE =
      /\bwhere\s+(?:\(\s*)?(?:(?:"?public"?\s*\.\s*)?"?email_message"?\s*\.\s*)?"?eml_path"?\s+in\s*\(([^)]+)\)(?:\s*\))?\s+group\s+by\b/i;

    const isEmailMessageSelect = (sqlText: string): boolean => {
      const normalized = sqlText.replace(LEADING_SQL_COMMENTS_RE, '');
      return SELECT_OR_WITH_RE.test(normalized) && EMAIL_MESSAGE_SOURCE_RE.test(normalized);
    };

    const extractSharedKeyInParams = (query: CapturedQuery): string[] | null => {
      const match = SHARED_KEY_IN_RE.exec(query.sql);
      if (!match) {
        return null;
      }
      const placeholders = match[1]!
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part.length > 0);
      const values: string[] = [];
      for (const token of placeholders) {
        const paramMatch = /^\$(\d+)$/.exec(token);
        if (!paramMatch) {
          return null;
        }
        const value = query.params[Number(paramMatch[1]) - 1];
        if (typeof value !== 'string') {
          return null;
        }
        values.push(value);
      }
      return values;
    };

    const captureEmailMessageSelects = () => {
      const selects: CapturedQuery[] = [];
      const record = (sqlText: string, params: readonly unknown[] = []) => {
        if (isEmailMessageSelect(sqlText)) {
          selects.push({ sql: sqlText, params: [...params] });
        }
      };
      const client = (testDb.db as unknown as { $client?: unknown }).$client;
      if (client instanceof PGlite) {
        const origQuery = client.query.bind(client);
        const querySpy = vi.spyOn(client, 'query').mockImplementation((text, params, options) => {
          record(text, params ?? []);
          return origQuery(text, params, options);
        });
        const origExec = client.exec.bind(client);
        const execSpy = vi.spyOn(client, 'exec').mockImplementation((text, options) => {
          record(text, []);
          return origExec(text, options);
        });
        const origTransaction = client.transaction.bind(client);
        const txSpy = vi.spyOn(client, 'transaction').mockImplementation((callback) =>
          origTransaction((tx) => {
            const origTxQuery = tx.query.bind(tx);
            const origTxExec = tx.exec.bind(tx);
            const origTxSql = tx.sql.bind(tx);
            tx.query = ((text, params, options) => {
              record(text, params ?? []);
              return origTxQuery(text, params, options);
            }) as typeof tx.query;
            tx.exec = (text, options) => {
              record(text, []);
              return origTxExec(text, options);
            };
            tx.sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
              const text = strings.reduce(
                (acc, part, idx) => (idx === 0 ? part : `${acc}$${idx}${part}`),
                '',
              );
              record(text, values);
              return origTxSql(strings, ...values);
            }) as typeof tx.sql;
            return callback(tx);
          }),
        );
        return {
          all: (): readonly CapturedQuery[] => selects,
          restore: () => {
            txSpy.mockRestore();
            execSpy.mockRestore();
            querySpy.mockRestore();
          },
        };
      }
      if (client instanceof pg.Pool) {
        const clientProto = pg.Client.prototype as unknown as Record<
          'query',
          (this: pg.Client, ...args: unknown[]) => unknown
        >;
        const origQuery = clientProto.query;
        const querySpy = vi.spyOn(clientProto, 'query').mockImplementation(function (
          this: pg.Client,
          ...args: unknown[]
        ) {
          const [config, values] = args;
          const sqlText =
            typeof config === 'string'
              ? config
              : typeof config === 'object' &&
                  config !== null &&
                  'text' in config &&
                  typeof config.text === 'string'
                ? config.text
                : '';
          const params: readonly unknown[] = Array.isArray(values)
            ? values
            : typeof config === 'object' &&
                config !== null &&
                'values' in config &&
                Array.isArray(config.values)
              ? config.values
              : [];
          record(sqlText, params);
          return origQuery.apply(this, args);
        });
        return {
          all: (): readonly CapturedQuery[] => selects,
          restore: () => querySpy.mockRestore(),
        };
      }
      throw new Error('Unsupported test database client for query capture');
    };

    it('T316-01: keeps a file shared with an unexpired row, deletes others', async () => {
      const idA = await addMail('a');
      const putsAfterA = memory.puts;
      await addMailRow('b', { received_at: NOW, eml_path: keyOf('a') });
      expect(memory.puts).toBe(putsAfterA);
      const idC = await addMail('c');
      const before = await captureState();

      await expectIncomplete(service.purge(NOW));

      const after = await captureState();
      expectEmailStateChanges(
        before,
        after,
        {
          updatedRows: {
            [idC]: { eml_path: null, eml_deleted_at: NOW, updated_at: NOW },
          },
          files: { deleted: [keyOf('c')] },
          storeOps: { deletes: 1 },
          audits: [
            expectedRetentionAudit({
              day: '2028-12-26',
              cutoff: CUTOFF,
              deleted: 1,
              failed: 1,
              orphans: 0,
            }),
          ],
          logs: [
            `[EmailRetentionService] Email file not deleted (email_message.id=${idA}, code=EML_KEY_SHARED)`,
            '[EmailRetentionService] Email retention finished (deleted=1, failed=1, orphans=0)',
          ],
        },
        'T316-01',
      );
    });

    it('T316-02: two expired rows sharing A key: mismatch before shared, one error per mail', async () => {
      const idA = await addMail('a');
      const putsAfterA = memory.puts;
      const idB = await addMailRow('b', { eml_path: keyOf('a') });
      expect(memory.puts).toBe(putsAfterA);
      const before = await captureState();

      await expectIncomplete(service.purge(NOW));

      const after = await captureState();
      expectEmailStateChanges(
        before,
        after,
        {
          storeOps: { deletes: 0 },
          audits: [
            expectedRetentionAudit({
              day: '2028-12-26',
              cutoff: CUTOFF,
              deleted: 0,
              failed: 2,
              orphans: 0,
            }),
          ],
          logs: [
            `[EmailRetentionService] Email file not deleted (email_message.id=${idA}, code=EML_KEY_SHARED)`,
            `[EmailRetentionService] Email file not deleted (email_message.id=${idB}, code=EML_KEY_MISMATCH)`,
            '[EmailRetentionService] Email retention finished (deleted=0, failed=2, orphans=0)',
          ],
        },
        'T316-02',
      );
    });

    it.each(['m1', 'm2', 'm3'] as const)(
      'T316-03: checks all three batch keys in one shared-key query (shared=%s)',
      async (sharedName) => {
        const ids = {
          m1: await addMail('m1'),
          m2: await addMail('m2'),
          m3: await addMail('m3'),
        };
        const putsBeforeOutside = memory.puts;
        await addMailRow('outside', { received_at: NOW, eml_path: keyOf(sharedName) });
        expect(memory.puts).toBe(putsBeforeOutside);
        const before = await captureState();

        const captured = captureEmailMessageSelects();
        try {
          await expectIncomplete(service.purge(NOW));
        } finally {
          captured.restore();
        }

        const after = await captureState();
        const emailSelects = captured.all();
        // 1: first nextBatch, 2: sharedKeys for the batch, 3: empty nextBatch.
        expect(emailSelects.length).toBe(3);
        const sharedQueries = emailSelects.filter((q) => GROUP_BY_EML_PATH_RE.test(q.sql));
        expectSafe(sharedQueries.length === 1, 'T316-03: expected exactly 1 shared-key query');
        const inParams = extractSharedKeyInParams(sharedQueries[0]!);
        const expectedBatchKeys = [keyOf('m1'), keyOf('m2'), keyOf('m3')].sort();
        expectSafe(
          inParams !== null &&
            inParams.length === 3 &&
            isDeepStrictEqual([...inParams].sort(), expectedBatchKeys),
          'T316-03: shared-key query must filter eml_path by IN with the exact three keys of the batch',
        );
        const deletedNames = (['m1', 'm2', 'm3'] as const).filter((name) => name !== sharedName);
        const updatedRows = Object.fromEntries(
          deletedNames.map((name) => [
            ids[name],
            { eml_path: null, eml_deleted_at: NOW, updated_at: NOW },
          ]),
        );
        expectEmailStateChanges(
          before,
          after,
          {
            updatedRows,
            files: { deleted: deletedNames.map(keyOf) },
            storeOps: { deletes: 2 },
            audits: [
              expectedRetentionAudit({
                day: '2028-12-26',
                cutoff: CUTOFF,
                deleted: 2,
                failed: 1,
                orphans: 0,
              }),
            ],
            logs: [
              `[EmailRetentionService] Email file not deleted (email_message.id=${ids[sharedName]}, code=EML_KEY_SHARED)`,
              '[EmailRetentionService] Email retention finished (deleted=2, failed=1, orphans=0)',
            ],
          },
          `T316-03 (${sharedName})`,
        );
      },
    );

    it('T316-10: skips shared-key query when every mail in the batch has a mismatched key', async () => {
      const id1 = await addMail('bad1', { eml_path: 'eml/2026/12/other-1.bin' });
      const id2 = await addMail('bad2', { eml_path: 'eml/2026/12/other-2.bin' });
      const before = await captureState();

      const captured = captureEmailMessageSelects();
      try {
        await expectIncomplete(service.purge(NOW));
      } finally {
        captured.restore();
      }

      const after = await captureState();
      // 1: first nextBatch, 2: empty nextBatch (0 sharedKeys queries).
      expect(captured.all().length).toBe(2);
      expectEmailStateChanges(
        before,
        after,
        {
          storeOps: { deletes: 0 },
          audits: [
            expectedRetentionAudit({
              day: '2028-12-26',
              cutoff: CUTOFF,
              deleted: 0,
              failed: 2,
              orphans: 0,
            }),
          ],
          logs: [
            `[EmailRetentionService] Email file not deleted (email_message.id=${id1}, code=EML_KEY_MISMATCH)`,
            `[EmailRetentionService] Email file not deleted (email_message.id=${id2}, code=EML_KEY_MISMATCH)`,
            '[EmailRetentionService] Email retention finished (deleted=0, failed=2, orphans=0)',
          ],
        },
        'T316-10',
      );
    });

    it('M5: a stop while reading a non-empty batch or its shared keys deletes no file', async () => {
      await addMail('m1');
      await addMail('m2');
      for (const abortAtRead of [2, 3]) {
        const before = await captureState();
        const stop = new AbortController();
        const select = testDb.db.select.bind(testDb.db);
        let reads = 0;
        const spy = vi
          .spyOn(testDb.db, 'select')
          .mockImplementation((...args: Parameters<typeof select>) => {
            reads += 1;
            // Read 1: setting, Read 2: non-empty nextBatch, Read 3: sharedKeys.
            if (reads === abortAtRead) {
              stop.abort();
            }
            return select(...args);
          });
        try {
          await expectIncomplete(service.purge(NOW, stop.signal));
        } finally {
          spy.mockRestore();
        }

        const after = await captureState();
        expect(reads).toBe(abortAtRead);
        expectEmailStateChanges(
          before,
          after,
          {
            storeOps: { deletes: 0 },
            logs: [
              '[EmailRetentionService] Email retention stopped early (deleted=0, failed=0, orphans=0)',
            ],
          },
          `M5 retention abortAtRead=${abortAtRead}`,
        );
      }
    });

    it('shared-key query failure aborts the run like nextBatch failure', async () => {
      await addMail('m1');
      const before = await captureState();
      const select = testDb.db.select.bind(testDb.db);
      let reads = 0;
      const spy = vi
        .spyOn(testDb.db, 'select')
        .mockImplementation((...args: Parameters<typeof select>) => {
          reads += 1;
          // The setting, the first batch, then the shared-key query for that batch.
          if (reads === 3) {
            throw new Error('SHARED_QUERY_FAILED');
          }
          return select(...args);
        });
      let isOriginal: boolean;
      try {
        isOriginal = await failsWith(service.purge(NOW), 'SHARED_QUERY_FAILED');
      } finally {
        spy.mockRestore();
      }

      const after = await captureState();
      expectSafe(isOriginal, 'the error of the shared-key query must leave purge');
      expectEmailStateChanges(
        before,
        after,
        {
          storeOps: { deletes: 0 },
          logs: [
            '[EmailRetentionService] Email retention stopped early (deleted=0, failed=0, orphans=0)',
          ],
        },
        'shared-key query failure',
      );
    });
  });

  describe('#286: files that no mail points at', () => {
    const DAY_MS = 86_400_000;
    const monthOf = (month: string) => new Date(`${month}-10T00:00:00Z`);

    /** A file as an ingest leaves it when it stops before the row. Returns its key. */
    const addOrphan = async (
      name: string,
      { receivedAt = LAST_MONTH, writtenAt = WRITTEN_AT, key = '' } = {},
    ): Promise<string> => {
      const ownKey = key === '' ? emlKeyOf(sourceIdOf(name), receivedAt) : key;
      await memory.put(ownKey, Buffer.from(`mail ${name}`));
      memory.times.set(ownKey, writtenAt);
      return ownKey;
    };
    /** In the order in which the store lists them. */
    const addOrphans = async (count: number, receivedAt = LAST_MONTH) => {
      const keys: string[] = [];
      for (let i = 0; i < count; i += 1) {
        keys.push(await addOrphan(`orphan-${i}`, { receivedAt }));
      }
      return keys.sort();
    };

    /** All that a run may change. `left`: the keys that are still in the store. */
    const expectResult = async (expected: {
      left: readonly string[];
      deletes: number;
      audits: ReturnType<typeof auditOf>[];
      mails?: number;
    }) => {
      expectSafe(
        [...memory.stored.keys()].sort().join() === [...expected.left].sort().join(),
        'the wrong files are left',
      );
      expect({
        mails: (await rows()).length,
        deletes: memory.deletes,
        audits: await newAudits(),
      }).toEqual({
        mails: expected.mails ?? 0,
        deletes: expected.deletes,
        audits: expected.audits,
      });
    };
    const countOf = (line: string) => logged.split(line).length - 1;

    /** Every call of the store and the database that a stopped run must not make any more. */
    const watchCalls = () => {
      const spies = {
        listDirs: vi.spyOn(memory, 'listDirs'),
        listFiles: vi.spyOn(memory, 'listFiles'),
        modifiedAt: vi.spyOn(memory, 'modifiedAt'),
        select: vi.spyOn(testDb.db, 'select'),
        transaction: vi.spyOn(testDb.db, 'transaction'),
      };
      return () =>
        Object.fromEntries(
          Object.entries(spies).map(([name, spy]) => [name, spy.mock.calls.length]),
        );
    };

    /** Counts the reads in a transaction: the last look for a row, just before the deletion. */
    const watchReadsInTransaction = (beforeRead = () => {}) => {
      let reads = 0;
      // eslint-disable-next-line @typescript-eslint/unbound-method
      const { select } = PgDatabase.prototype;
      vi.spyOn(PgDatabase.prototype, 'select').mockImplementation(function (
        this: PgDatabase<never>,
        ...args: unknown[]
      ) {
        if (this instanceof PgTransaction) {
          reads += 1;
          beforeRead();
        }
        return select.apply(this, args as never);
      });
      return () => reads;
    };

    /** Something happens after the rows were read for the batch, before the lock of the first file. */
    const beforeFirstLock = (change: () => Promise<unknown>) => {
      const transaction = testDb.db.transaction.bind(testDb.db);
      vi.spyOn(testDb.db, 'transaction').mockImplementationOnce(async (run, config) => {
        await change();
        return transaction(run, config);
      });
    };

    it('T10-01: deletes only a file of an earlier month that no mail uses, with a key of ours', async () => {
      const now = new Date('2027-03-01T12:00:00+07:00');
      const writtenAt = new Date('2025-06-01T00:00:00Z');
      const [february, march, april] = ['2025-02', '2025-03', '2025-04'].map(monthOf);
      await addOrphan('february', { receivedAt: february, writtenAt });
      const left = [
        await addOrphan('march', { receivedAt: march, writtenAt }),
        await addOrphan('april', { receivedAt: april, writtenAt }),
        await addOrphan('odd', { key: 'eml/2025/02/notes.bin', writtenAt }),
      ];
      const used = emlKeyOf(sourceIdOf('used'), february!);
      await addMail('used', { received_at: february!, eml_path: used });
      memory.times.set(used, writtenAt);
      memory.undeletable.add(used);
      const calls = watchCalls();

      await expectIncomplete(service.purge(now));
      // One transaction: the file in use is not even a candidate.
      expect(calls()).toMatchObject({ listDirs: 2, listFiles: 1, modifiedAt: 1, transaction: 1 });
      await expectResult({
        left: [...left, used],
        mails: 1,
        // The file in use was tried once, by the step for expired mails.
        deletes: 2,
        audits: [
          auditOf(0, 1, { orphans: 1, cutoff: '2025-03-01T12:00:00+07:00', day: '2027-03-01' }),
        ],
      });
      expect(countOf('Email retention finished (deleted=0, failed=1, orphans=1)')).toBe(1);
    });

    it('T10-02: the month of the cutoff is the one in UTC, like the month in a key', async () => {
      const now = new Date('2027-03-01T03:00:00+07:00');
      const writtenAt = new Date('2025-06-01T00:00:00Z');
      await addOrphan('january', { receivedAt: monthOf('2025-01'), writtenAt });
      const february = await addOrphan('february', { receivedAt: monthOf('2025-02'), writtenAt });
      expect(await purge(now)).toEqual({ deleted: 0, failed: 0, orphans: 1 });
      await expectResult({
        left: [february],
        deletes: 1,
        audits: [
          auditOf(0, 0, { orphans: 1, cutoff: '2025-03-01T03:00:00+07:00', day: '2027-03-01' }),
        ],
      });
    });

    it('T10-03: only a file written more than 24 hours ago', async () => {
      const at = (age: number) => ({ writtenAt: new Date(NOW.getTime() - age) });
      const exact = await addOrphan('exact', at(DAY_MS));
      await addOrphan('older', at(DAY_MS + 1));
      expect(await purge()).toEqual({ deleted: 0, failed: 0, orphans: 1 });
      await expectResult({ left: [exact], deletes: 1, audits: [auditOf(0, 0, { orphans: 1 })] });
    });

    it('reads the months in order, only folders that are a year or a month, up to the cutoff', async () => {
      const digest = 'a'.repeat(64);
      const odd = ['eml/202/01', 'eml/20255/01', 'eml/x/01', 'eml/2025/13', 'eml/2025/1'].map(
        (dir) => `${dir}/${digest}.bin`,
      );
      for (const key of odd) {
        await addOrphan('odd', { key });
      }
      for (const month of ['2026-10', '2025-12', '2025-01']) {
        await addOrphan(month, { receivedAt: monthOf(month) });
      }
      const later = [
        await addOrphan('same month', { receivedAt: monthOf('2026-12') }),
        await addOrphan('next year', { receivedAt: monthOf('2027-01') }),
      ];
      const asked: string[] = [];
      memory.duringList = (prefix) => Promise.resolve(asked.push(prefix));
      expect(await purge()).toEqual({ deleted: 0, failed: 0, orphans: 3 });
      expect(asked).toEqual([
        'eml/',
        'eml/2025/',
        'eml/2025/01/',
        'eml/2025/12/',
        'eml/2026/',
        'eml/2026/10/',
      ]);
      await expectResult({
        left: [...odd, ...later],
        deletes: 3,
        audits: [auditOf(0, 0, { orphans: 3 })],
      });
    });

    it.each([
      ['page', 200],
      ['batch of the same page', 1000],
    ])('T10-04: a stop at the last file of a batch: the next %s is not read', async (_n, size) => {
      const keys = await addOrphans(201);
      memory.pageSize = size;
      const stop = new AbortController();
      memory.duringDelete = () => {
        if (memory.deletes === 200) {
          stop.abort();
        }
        return Promise.resolve();
      };
      const calls = watchCalls();
      await expectIncomplete(service.purge(NOW, stop.signal));
      // The setting, the expired mails, and the rows of the one batch.
      expect(calls()).toEqual({
        listDirs: 2,
        listFiles: 1,
        modifiedAt: 200,
        select: 3,
        transaction: 200,
      });
      await expectResult({
        left: keys.slice(200),
        deletes: 200,
        audits: [auditOf(0, 0, { orphans: 200 })],
      });
      expectSafe(
        logged.includes('Email retention stopped early (deleted=0, failed=0, orphans=200)'),
        'T10-04: the log must tell of the stop',
      );
    });

    it('reads every page, and asks for the rows of 200 files at a time', async () => {
      await addOrphans(401);
      memory.pageSize = 201;
      const calls = watchCalls();
      expect(await purge()).toEqual({ deleted: 0, failed: 0, orphans: 401 });
      // Two pages of 201 and 200 files: batches of 200, 1 and 200.
      expect(calls()).toEqual({
        listDirs: 2,
        listFiles: 2,
        modifiedAt: 401,
        select: 5,
        transaction: 401,
      });
      await expectResult({ left: [], deletes: 401, audits: [auditOf(0, 0, { orphans: 401 })] });
    });

    it.each([
      ['between two files', ['2025-05', '2025-05'], 1, 2],
      ['at the last file of a month', ['2025-05', '2025-06'], 1, 2],
      ['at the last file of a year', ['2025-05', '2026-05'], 1, 2],
      ['at the last file of all', ['2025-05'], 1, 2],
    ])('a stop %s: nothing more is read or deleted', async (_name, months, listFiles, listDirs) => {
      const keys: string[] = [];
      for (const [i, month] of months.entries()) {
        keys.push(await addOrphan(`m${i}`, { receivedAt: monthOf(month) }));
      }
      const stop = new AbortController();
      memory.duringDelete = () => Promise.resolve(stop.abort());
      const calls = watchCalls();
      await expectIncomplete(service.purge(NOW, stop.signal));
      expect(calls()).toEqual({ listDirs, listFiles, modifiedAt: 1, select: 3, transaction: 1 });
      await expectResult({
        left: keys.sort().slice(1),
        deletes: 1,
        audits: [auditOf(0, 0, { orphans: 1 })],
      });
    });

    it('T10-05: a stop while the last batch of mails is read: no file is listed', async () => {
      const key = await addOrphan('m1');
      const stop = new AbortController();
      const select = testDb.db.select.bind(testDb.db);
      let reads = 0;
      vi.spyOn(testDb.db, 'select').mockImplementation((...args: Parameters<typeof select>) => {
        reads += 1;
        // The setting, then this batch, which is empty.
        if (reads === 2) {
          stop.abort();
        }
        return select(...args);
      });
      const listDirs = vi.spyOn(memory, 'listDirs');
      await expectIncomplete(service.purge(NOW, stop.signal));
      expect([reads, listDirs.mock.calls.length]).toEqual([2, 0]);
      await expectResult({ left: [key], deletes: 0, audits: [] });
    });

    /** `purge` must end long before any time limit of the store. */
    const endsSoon = async (run: Promise<unknown>) => {
      let isIncomplete = false;
      void failsWith(run, 'EMAIL_RETENTION_INCOMPLETE').then((result) => {
        isIncomplete = result;
      });
      await vi.waitFor(
        () =>
          expectSafe(
            isIncomplete,
            'T10-06: purge must stop at once with EMAIL_RETENTION_INCOMPLETE',
          ),
        { timeout: 5_000, interval: 10 },
      );
      expect(countOf('Email retention stopped early (deleted=1, failed=0, orphans=0)')).toBe(1);
    };

    it.each(['eml/', 'eml/2026/', LAST_MONTH_PREFIX])(
      'T10-06: a stop while the store never answers for %s: no failure',
      async (hanging) => {
        const key = await addOrphan('orphan');
        await addMail('m1');
        const stop = new AbortController();
        memory.duringList = (prefix, signal) =>
          prefix === hanging
            ? new Promise((_resolve, reject) => {
                signal?.addEventListener('abort', () => reject(new Error('stopped')));
                setImmediate(() => stop.abort());
              })
            : Promise.resolve();
        await endsSoon(service.purge(NOW, stop.signal));
        await expectResult({ left: [key], mails: 1, deletes: 1, audits: [auditOf(1, 0)] });
        expect(countOf('EML_LIST_FAILED')).toBe(0);
      },
    );

    it.each([
      ['eml/', 1],
      ['eml/2026/', 2],
      [LAST_MONTH_PREFIX, 3],
    ])('T10-06, S3: a stop while the server never answers for %s', async (hanging, lists) => {
      const stop = new AbortController();
      const pages: Record<string, string> = {
        'eml/': s3Page([], { dirs: ['eml/2026/'] }),
        'eml/2026/': s3Page([], { dirs: [LAST_MONTH_PREFIX] }),
      };
      const listed: string[] = [];
      const respond = ({ method, url }: IncomingMessage, res: ServerResponse) => {
        if (method !== 'GET') {
          res.writeHead(method === 'DELETE' ? 204 : 200).end();
          return;
        }
        const prefix = new URL(url!, 'http://localhost').searchParams.get('prefix')!;
        listed.push(prefix);
        if (prefix === hanging) {
          stop.abort();
        } else {
          res.writeHead(200).end(pages[prefix]);
        }
      };
      await withS3(respond, async () => {
        await addMail('m1');
        await endsSoon(service.purge(NOW, stop.signal));
      });
      expect(listed.length).toBe(lists);
      expect(await files()).toEqual([gone('m1')]);
      expect(await newAudits()).toEqual([auditOf(1, 0)]);
      expect(countOf('EML_LIST_FAILED')).toBe(0);
    });

    it.each([
      ['a month', ['eml/2026/10/'], ['2026-10']],
      ['a year', ['eml/2025/'], ['2025-11']],
      ['a month and a year', ['eml/2025/', 'eml/2026/10/'], ['2025-11', '2026-10']],
    ])('T10-10: %s that cannot be read does not hide the next one', async (_n, broken, months) => {
      const left: string[] = [];
      for (const month of months) {
        left.push(await addOrphan(month, { receivedAt: monthOf(month) }));
      }
      await addOrphan('next');
      for (const prefix of broken) {
        memory.unlistable.add(prefix);
      }
      await expectIncomplete(service.purge(NOW));
      await expectResult({
        left,
        deletes: 1,
        audits: [auditOf(0, broken.length, { orphans: 1 })],
      });
      expect(countOf('Email files not listed (code=EML_LIST_FAILED)')).toBe(broken.length);
    });

    it('T10-10: the second page cannot be read: the first one and the next month are done', async () => {
      const keys = await addOrphans(2, monthOf('2026-10'));
      await addOrphan('next');
      memory.pageSize = 1;
      const listFiles = memory.listFiles.bind(memory);
      vi.spyOn(memory, 'listFiles').mockImplementation((prefix, opts) =>
        opts?.cursor === undefined
          ? listFiles(prefix, opts)
          : Promise.reject(new Error(`cannot list ${prefix}`)),
      );
      await expectIncomplete(service.purge(NOW));
      await expectResult({
        left: [keys[1]!],
        deletes: 2,
        audits: [auditOf(0, 1, { orphans: 2 })],
      });
    });

    /** Puts a file on the disk and sets its time. */
    const addDiskOrphan = async (root: string, name: string, month: string) => {
      const key = emlKeyOf(sourceIdOf(name), monthOf(month));
      await store.put(key, Buffer.from(`mail ${name}`));
      await utimes(path.join(root, key), WRITTEN_AT, WRITTEN_AT);
      return key;
    };

    // `chmod` does not stop Windows or root.
    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
      'T10-10, disk: folders without the right to read',
      async () => {
        await withRealStore(async (root) => {
          const left = [
            await addDiskOrphan(root, 'm1', '2025-11'),
            await addDiskOrphan(root, 'm2', '2026-10'),
          ];
          const removed = await addDiskOrphan(root, 'm3', '2026-11');
          const locked = ['eml/2025', 'eml/2026/10'].map((dir) => path.join(root, dir));
          for (const dir of locked) {
            await chmod(dir, 0o000);
          }
          try {
            await expectIncomplete(service.purge(NOW));
          } finally {
            for (const dir of locked) {
              await chmod(dir, 0o700);
            }
          }
          expectSafe(
            left.every((key) => existsSync(path.join(root, key))) &&
              !existsSync(path.join(root, removed)),
            'T10-10: only the file that can be read may be deleted',
          );
          expect(await newAudits()).toEqual([auditOf(0, 2, { orphans: 1 })]);
        });
      },
    );

    it('T10-13, disk: deletes the file and leaves a temporary one and one in use', async () => {
      await withRealStore(async (root) => {
        await addDiskOrphan(root, 'orphan', '2026-11');
        const used = await addDiskOrphan(root, 'used', '2026-11');
        await addMail('used', { received_at: NOW, eml_path: used });
        await utimes(path.join(root, used), WRITTEN_AT, WRITTEN_AT);
        const temp = `${LAST_MONTH_PREFIX}.${'0a'.repeat(16)}.tmp`;
        await writeFile(path.join(root, temp), 'x');
        await utimes(path.join(root, temp), WRITTEN_AT, WRITTEN_AT);

        expect(await purge()).toEqual({ deleted: 0, failed: 0, orphans: 1 });
        const left = (await readdir(path.join(root, LAST_MONTH_PREFIX))).map(
          (name) => `${LAST_MONTH_PREFIX}${name}`,
        );
        expectSafe(left.sort().join() === [temp, used].sort().join(), 'the wrong files are left');
        expect(await files()).toEqual([kept('used')]);
        expect(await newAudits()).toEqual([auditOf(0, 0, { orphans: 1 })]);
      });
    });

    it('T10-11: the years cannot be listed: one failure, and nothing else is tried', async () => {
      const key = await addOrphan('m1');
      memory.unlistable.add('eml/');
      const calls = watchCalls();
      await expectIncomplete(service.purge(NOW));
      expect(calls()).toEqual({
        listDirs: 1,
        listFiles: 0,
        modifiedAt: 0,
        select: 2,
        transaction: 0,
      });
      await expectResult({ left: [key], deletes: 0, audits: [auditOf(0, 1)] });
      expect(countOf('Email files not listed (code=EML_LIST_FAILED)')).toBe(1);
    });

    it.each([
      ['deleted', 3, 'Unused email file not deleted (code=EML_DELETE_FAILED)'],
      ['checked', 2, 'Unused email file not checked (code=EML_EXISTS_FAILED)'],
    ])('T10-11: a file that cannot be %s does not stop the others', async (op, deletes, line) => {
      const keys = await addOrphans(3);
      const broken = keys[1]!;
      if (op === 'deleted') {
        memory.undeletable.add(broken);
      } else {
        const modifiedAt = memory.modifiedAt.bind(memory);
        vi.spyOn(memory, 'modifiedAt').mockImplementation((key) =>
          key === broken ? Promise.reject(new Error(`cannot check ${key}`)) : modifiedAt(key),
        );
      }
      await expectIncomplete(service.purge(NOW));
      await expectResult({ left: [broken], deletes, audits: [auditOf(0, 1, { orphans: 2 })] });
      expect(countOf(line)).toBe(1);
    });

    it('T10-11: the rows of the second batch cannot be read: the first batch is on record', async () => {
      const keys = await addOrphans(201);
      const select = testDb.db.select.bind(testDb.db);
      let reads = 0;
      const spy = vi
        .spyOn(testDb.db, 'select')
        .mockImplementation((...args: Parameters<typeof select>) => {
          reads += 1;
          // The setting, the expired mails, the first batch of files, then this one.
          if (reads === 4) {
            throw new Error('SECOND_BATCH_FAILED');
          }
          return select(...args);
        });
      const isOriginal = await failsWith(service.purge(NOW), 'SECOND_BATCH_FAILED');
      spy.mockRestore();
      expectSafe(isOriginal, 'T10-11: the error of the read must leave purge');
      await expectResult({
        left: keys.slice(200),
        deletes: 200,
        audits: [auditOf(0, 0, { orphans: 200 })],
      });
    });

    it('T10-11: the database fails after the file is gone: it is still counted', async () => {
      const keys = await addOrphans(2);
      const transaction = testDb.db.transaction.bind(testDb.db);
      vi.spyOn(testDb.db, 'transaction').mockImplementationOnce(async (run, config) => {
        await transaction(run, config);
        throw new Error('COMMIT_FAILED');
      });
      expectSafe(
        await failsWith(service.purge(NOW), 'COMMIT_FAILED'),
        'T10-11: the error of the database must leave purge',
      );
      await expectResult({
        left: keys.slice(1),
        deletes: 1,
        audits: [auditOf(0, 0, { orphans: 1 })],
      });
    });

    it('T10-11: the lock stays busy for 5 seconds: the sweep ends, nothing is deleted', async () => {
      const keys = await addOrphans(2);
      const dialect = new PgDialect();
      let clock = 0;
      const asked: unknown[] = [];
      // eslint-disable-next-line @typescript-eslint/unbound-method
      const execute = PgDatabase.prototype.execute;
      vi.spyOn(performance, 'now').mockImplementation(() => clock);
      vi.spyOn(PgDatabase.prototype, 'execute').mockImplementation(function (
        this: PgDatabase<never>,
        query: unknown,
      ) {
        const { sql: text, params } = dialect.sqlToQuery((query as SQLWrapper).getSQL());
        if (!text.includes('pg_try_advisory_xact_lock(')) {
          return execute.call(this, query as never);
        }
        asked.push(params);
        // One millisecond is left after the first answer and none after the second. A longer limit
        // would ask again and get the lock.
        clock = asked.length === 1 ? 4_999 : 5_000;
        return Promise.resolve({ rows: [{ locked: asked.length > 2 }] }) as never;
      });
      await expectIncomplete(service.purge(NOW));
      vi.restoreAllMocks();
      expect(asked).toEqual([
        [5003, 0],
        [5003, 0],
      ]);
      await expectResult({ left: keys, deletes: 0, audits: [auditOf(0, 1)] });
      expectSafe(
        logged.includes('Email file sweep stopped (code=EML_SWEEP_LOCK_TIMEOUT)') &&
          logged.includes('Email retention stopped early (deleted=0, failed=1, orphans=0)'),
        'the log must tell why the sweep ended',
      );
    });

    it('T10-16: the transaction of a file is read committed, whatever the default', async () => {
      await addOrphan('m1');
      const transaction = vi.spyOn(testDb.db, 'transaction');
      expect(await purge()).toEqual({ deleted: 0, failed: 0, orphans: 1 });
      expect(transaction.mock.calls.map(([, config]) => config)).toEqual([
        { isolationLevel: 'read committed' },
      ]);
    });

    it.each([
      ['first', 1],
      ['second', 2],
    ])('T10-18, S3: the %s page of a month names a file of another month', async (_n, badPage) => {
      const october = 'eml/2026/10/';
      const foreign = emlKeyOf(sourceIdOf('foreign'), monthOf('2027-01'));
      const before = emlKeyOf(sourceIdOf('before'), monthOf('2026-10'));
      const next = emlKeyOf(sourceIdOf('next'), LAST_MONTH);
      const pages: Record<string, string> = {
        'eml/': s3Page([], { dirs: ['eml/2026/'] }),
        'eml/2026/': s3Page([], { dirs: [october, LAST_MONTH_PREFIX] }),
        [october]: badPage === 1 ? s3Page([foreign]) : s3Page([before], { next: 'page-2' }),
        [`${october}page-2`]: s3Page([foreign]),
        [LAST_MONTH_PREFIX]: s3Page([next]),
      };
      const touched: string[] = [];
      const respond = ({ method, url }: IncomingMessage, res: ServerResponse) => {
        const { pathname, searchParams } = new URL(url!, 'http://localhost');
        if (method === 'GET') {
          const page = `${searchParams.get('prefix')}${searchParams.get('continuation-token') ?? ''}`;
          res.writeHead(200).end(pages[page]);
          return;
        }
        touched.push(`${method} ${pathname}`);
        res
          .writeHead(method === 'DELETE' ? 204 : 200, { 'last-modified': WRITTEN_AT.toUTCString() })
          .end();
      };
      await withS3(respond, () => expectIncomplete(service.purge(NOW)));
      const swept = badPage === 1 ? [next] : [before, next];
      expectSafe(
        touched.join() ===
          swept
            .flatMap((key) => ['HEAD', 'DELETE'].map((op) => `${op} /vpm-test-bucket/${key}`))
            .join(),
        'T10-18: only the files of the month that was asked for may be touched',
      );
      expect(await newAudits()).toEqual([auditOf(0, 1, { orphans: swept.length })]);
      expect(countOf('Email files not listed (code=EML_LIST_FAILED)')).toBe(1);
    });

    it('T10-18: the store names a file of a later month: it is not deleted', async () => {
      await addOrphan('own');
      const foreign = await addOrphan('foreign', { receivedAt: monthOf('2027-01') });
      const listFiles = memory.listFiles.bind(memory);
      vi.spyOn(memory, 'listFiles').mockImplementation(async (prefix, opts) => {
        const page = await listFiles(prefix, opts);
        return { ...page, files: [...page.files, { key: foreign, modifiedAt: WRITTEN_AT }] };
      });
      const calls = watchCalls();
      expect(await purge()).toEqual({ deleted: 0, failed: 0, orphans: 1 });
      expect(calls()).toMatchObject({ modifiedAt: 1, transaction: 1 });
      await expectResult({ left: [foreign], deletes: 1, audits: [auditOf(0, 0, { orphans: 1 })] });
    });

    it('T10-19: a stop during the wait for the lock: the file is not looked at or deleted', async () => {
      const keys = await addOrphans(3);
      const stop = new AbortController();
      const dialect = new PgDialect();
      let asked = 0;
      // eslint-disable-next-line @typescript-eslint/unbound-method
      const { execute } = PgDatabase.prototype;
      vi.spyOn(PgDatabase.prototype, 'execute').mockImplementation(function (
        this: PgDatabase<never>,
        query: unknown,
      ) {
        const { sql: text } = dialect.sqlToQuery((query as SQLWrapper).getSQL());
        if (text.includes('pg_try_advisory_xact_lock(')) {
          asked += 1;
          if (asked === 2) {
            // The first question for the second file. The next one gets the lock.
            stop.abort();
            return Promise.resolve({ rows: [{ locked: false }] }) as never;
          }
        }
        return execute.call(this, query as never);
      });
      const reads = watchReadsInTransaction();
      const modifiedAt = vi.spyOn(memory, 'modifiedAt');
      await expectIncomplete(service.purge(NOW, stop.signal));
      const counts = [asked, modifiedAt.mock.calls.length, reads()];
      vi.restoreAllMocks();
      expect(counts).toEqual([3, 1, 1]);
      await expectResult({
        left: keys.slice(1),
        deletes: 1,
        audits: [auditOf(0, 0, { orphans: 1 })],
      });
      expect(countOf('Email retention stopped early (deleted=0, failed=0, orphans=1)')).toBe(1);
    });

    it('T10-19: a stop while the store is asked for the file: no more reads, not deleted', async () => {
      const keys = await addOrphans(2);
      const stop = new AbortController();
      const modifiedAt = memory.modifiedAt.bind(memory);
      const asked = vi.spyOn(memory, 'modifiedAt').mockImplementation((key) => {
        stop.abort();
        return modifiedAt(key);
      });
      const reads = watchReadsInTransaction();
      await expectIncomplete(service.purge(NOW, stop.signal));
      expect([asked.mock.calls.length, reads()]).toEqual([1, 0]);
      await expectResult({ left: keys, deletes: 0, audits: [] });
      expect(countOf('Email retention stopped early (deleted=0, failed=0, orphans=0)')).toBe(1);
    });

    // The lock is gone with the connection, so an ingest may have written the row by now.
    it('T10-22: the connection is lost while the store is asked for the file: not deleted', async () => {
      const key = await addOrphan('m1');
      let isLost = false;
      const modifiedAt = memory.modifiedAt.bind(memory);
      vi.spyOn(memory, 'modifiedAt').mockImplementation((asked) => {
        isLost = true;
        return modifiedAt(asked);
      });
      watchReadsInTransaction(() => {
        if (isLost) {
          throw new Error('CONNECTION_LOST');
        }
      });
      const isOriginal = await failsWith(service.purge(NOW), 'CONNECTION_LOST');
      await expectResult({ left: [key], deletes: 0, audits: [] });
      expectSafe(isOriginal, 'T10-22: the error of the database must leave purge');
    });

    // The run may write its row and end between the two, so the rows must be read last.
    it('T10-30: a file that this process is storing: left alone before the rows are read', async () => {
      const key = await addOrphan('m1');
      const { keys } = moduleRef.get(EmlFilesInUse);
      const calls = watchCalls();
      const reads = watchReadsInTransaction();
      keys.add(key);
      try {
        expect(await purge()).toEqual({ deleted: 0, failed: 0, orphans: 0 });
      } finally {
        keys.delete(key);
      }
      expect([calls()['modifiedAt'], reads()]).toEqual([1, 0]);
      await expectResult({ left: [key], deletes: 0, audits: [] });

      expect(await purge()).toEqual({ deleted: 0, failed: 0, orphans: 1 });
      await expectResult({ left: [], deletes: 1, audits: [auditOf(0, 0, { orphans: 1 })] });
    });

    it('R2: a row that is written after the batch was read keeps its file', async () => {
      const key = await addOrphan('m1');
      beforeFirstLock(() =>
        awaitSensitiveDb(
          'insert the mail',
          testDb.db.insert(emailMessages).values({
            gmail_message_id: sourceIdOf('m1'),
            sender: testSender('alerts'),
            subject: 'KPSC',
            received_at: NOW,
            eml_path: key,
          }),
        ),
      );
      expect(await purge()).toEqual({ deleted: 0, failed: 0, orphans: 0 });
      expect(await files()).toEqual([kept('m1')]);
      await expectResult({ left: [key], mails: 1, deletes: 0, audits: [] });
    });

    it('T10-26: the file is newer than the list told: only over 24 hours it is deleted', async () => {
      const key = await addOrphan('m1');
      const becomes = (age: number) =>
        beforeFirstLock(() =>
          Promise.resolve(memory.times.set(key, new Date(NOW.getTime() - age))),
        );
      for (const age of [0, DAY_MS]) {
        memory.times.set(key, WRITTEN_AT);
        becomes(age);
        expect(await purge()).toEqual({ deleted: 0, failed: 0, orphans: 0 });
        await expectResult({ left: [key], deletes: 0, audits: [] });
      }
      memory.times.set(key, WRITTEN_AT);
      becomes(DAY_MS + 1);
      expect(await purge()).toEqual({ deleted: 0, failed: 0, orphans: 1 });
      await expectResult({ left: [], deletes: 1, audits: [auditOf(0, 0, { orphans: 1 })] });
    });

    it('R2: a file that another run deleted after the batch was read is not counted', async () => {
      const key = await addOrphan('m1');
      beforeFirstLock(() => memory.delete(key));
      expect(await purge()).toEqual({ deleted: 0, failed: 0, orphans: 0 });
      await expectResult({ left: [], deletes: 1, audits: [] });
    });

    describe.runIf(HAS_POSTGRES)('PostgreSQL', () => {
      it('T10-09: two runs that have both listed a file: one of them counts it', async () => {
        await addOrphan('m1');
        const bothListed = createDeferred<void>();
        let waiting = 0;
        memory.duringList = (prefix) => {
          if (prefix !== LAST_MONTH_PREFIX) {
            return Promise.resolve();
          }
          waiting += 1;
          if (waiting === 2) {
            bothListed.resolve();
          }
          return bothListed.promise;
        };
        const modifiedAt = vi.spyOn(memory, 'modifiedAt');
        const counts = await Promise.all([purge(), purge()]);
        expect(counts.sort((a, b) => a.orphans - b.orphans)).toEqual([
          { deleted: 0, failed: 0, orphans: 0 },
          { deleted: 0, failed: 0, orphans: 1 },
        ]);
        expect([waiting, modifiedAt.mock.calls.length]).toEqual([2, 2]);
        await expectResult({ left: [], deletes: 1, audits: [auditOf(0, 0, { orphans: 1 })] });
        expect(countOf('Email retention finished (deleted=0, failed=0, orphans=1)')).toBe(1);
        expect(countOf('Email retention finished (deleted=0, failed=0, orphans=0)')).toBe(1);
      });
    });
  });
});
