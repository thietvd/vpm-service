import 'reflect-metadata';
import type { TestingModule } from '@nestjs/testing';
import { asc, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TMS_SENDER,
  tmsTemplateDefinition,
} from '../../../../packages/shared/test/fixtures/email-template.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { loadEnv } from '../../src/config/env.js';
import { extractRows } from '../../src/db/pg-utils.js';
import { EmailIngestService } from '../../src/modules/m5-tickets/email/email-ingest.service.js';
import { EmailTemplateService } from '../../src/modules/m5-tickets/email/email-template.service.js';
import {
  MailSourceError,
  type SourceMail,
} from '../../src/modules/m5-tickets/email/mail-source.js';
import { MailSourceStateService } from '../../src/modules/m5-tickets/email/mail-source-state.service.js';
import { MailSweepService } from '../../src/modules/m5-tickets/email/mail-sweep.service.js';
import { emailMessages, mailSourceStates } from '../../src/modules/m5-tickets/email/schema.js';
import { unexpectedLogLines } from '../helpers/email-log.js';
import {
  createEmailModule,
  mailOf,
  MemoryEmlStore,
  MemoryQueue,
} from '../helpers/email-pipeline.js';
import { insertTestCustomer } from '../helpers/rbac.js';
import { createTestApp } from '../helpers/test-app.js';
import { createTestDb, type TestDb } from '../helpers/test-db.js';

// The real database and the real `ingest`, with the real clock. The timers of the sweep are in
// `mail-sweep.service.test.ts`.

const SOURCE = 'test-box';
const LEAK = `SECRET_MARKER for ${TMS_SENDER}`;
const at = (second: number) => new Date(Date.UTC(2026, 11, 28, 1, 0, second));

describe('mail_source_state and the sweep', { timeout: 60_000 }, () => {
  let testDb: TestDb;
  let moduleRef: TestingModule;
  let state: MailSourceStateService;
  let store: MemoryEmlStore;
  let queue: MemoryQueue;
  let logged: string;
  /** What the next scan gives. */
  let list: () => AsyncIterable<SourceMail>;
  let settled: string[];
  let settleError: Error | null;
  let sweep: MailSweepService;

  beforeAll(async () => {
    testDb = await createTestDb();
    moduleRef = await createEmailModule(testDb.db, loadEnv({ NODE_ENV: 'test' }), {
      store: () => store,
      queue: () => queue,
    });
    state = moduleRef.get(MailSourceStateService);
    const templates = moduleRef.get(EmailTemplateService);
    const actor = { userId: null, source: 'SYSTEM' } as const;
    const { id } = await templates.create(actor, {
      customerId: (await insertTestCustomer(testDb.db, { name: 'Sweep Bank' })).id,
      code: 'tms',
      name: 'Template',
      definition: tmsTemplateDefinition([TMS_SENDER]),
    });
    await templates.setMode(actor, id, 'CHAY_THU');
  });

  afterAll(async () => {
    await moduleRef.close();
    await testDb.close();
  });

  beforeEach(async () => {
    await testDb.db.delete(emailMessages);
    await testDb.db.delete(mailSourceStates);
    await testDb.db.execute(sql`DELETE FROM test_job`);
    store = new MemoryEmlStore();
    queue = new MemoryQueue(testDb.db);
    settled = [];
    settleError = null;
    sweep = new MailSweepService(
      {
        name: SOURCE,
        source: {
          list: () => list(),
          settle: (_mail, outcome) => {
            settled.push(outcome);
            return settleError ? Promise.reject(settleError) : Promise.resolve();
          },
        },
      },
      moduleRef.get(EmailIngestService),
      state,
    );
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
    expectSafe(unexpectedLogLines(logged) === 0, 'the log may hold only ids, counts and codes');
    expectSafe(!logged.includes('SECRET_MARKER'), 'the log must not hold the original error');
  });

  /** Gives the mails one by one; an error is thrown at its place. */
  const giving = (...steps: (string | Error)[]) =>
    async function* () {
      for (const step of steps) {
        if (step instanceof Error) {
          throw step;
        }
        yield await Promise.resolve(mailOf(step));
      }
    };

  const storedIds = async () =>
    (
      await testDb.db
        .select({ id: emailMessages.gmail_message_id })
        .from(emailMessages)
        .orderBy(asc(emailMessages.id))
    ).map((row) => row.id);
  const jobCount = async () =>
    extractRows(await testDb.db.execute(sql`SELECT email_id FROM test_job`)).length;

  /** The mail with this id cannot be stored, because its job cannot be sent. */
  const failFor = (sourceId: string) => {
    queue.duringEnqueue = async (tx) => {
      const [last] = await tx
        .select({ id: emailMessages.gmail_message_id })
        .from(emailMessages)
        .orderBy(sql`${emailMessages.id} DESC`)
        .limit(1);
      if (last?.id === sourceId) {
        throw new Error(LEAK);
      }
    };
  };

  it('T02-01: a source that gives the same mails again: three rows and three jobs', async () => {
    list = giving('a', 'b', 'c');
    expect(await sweep.sweepOnce()).toEqual({ seen: 3, saved: 3, failed: 0, error: null });
    expect(await sweep.sweepOnce()).toEqual({ seen: 3, saved: 0, failed: 0, error: null });
    expect(settled).toEqual(['DA_LUU', 'DA_LUU', 'DA_LUU', 'DA_CO', 'DA_CO', 'DA_CO']);
    expect(await storedIds()).toEqual(['a', 'b', 'c']);
    expect(await jobCount()).toBe(3);
  });

  it('T02-02: the connection is lost after two mails, and the next scan completes them', async () => {
    list = giving('a', 'b', new MailSourceError('MAILBOX_UNREACHABLE'));
    expect((await sweep.sweepOnce()).error).toBe('MAILBOX_UNREACHABLE');
    expect(await storedIds()).toEqual(['a', 'b']);
    const failed = await state.get();
    expect([failed?.failure_count, failed?.last_error]).toEqual([1, 'MAILBOX_UNREACHABLE']);
    expect([failed?.last_error_at === null, failed?.last_success_at]).toEqual([false, null]);

    list = giving('a', 'b', 'c');
    expect((await sweep.sweepOnce()).error).toBe(null);
    expect(await storedIds()).toEqual(['a', 'b', 'c']);
    expect(await jobCount()).toBe(3);
    const ok = await state.get();
    expect([ok?.failure_count, ok?.last_error, ok?.last_error_at]).toEqual([0, null, null]);
    expect(ok?.last_success_at === null).toBe(false);
  });

  it('T02-03: the second mail cannot be stored: the others are, and the scan is a failure', async () => {
    list = giving();
    await sweep.sweepOnce();
    const before = await state.get();
    expect(before?.last_success_at === null).toBe(false);

    failFor('b');
    list = giving('a', 'b', 'c');
    const error = 'MAIL_INGEST_FAILED';
    expect(await sweep.sweepOnce()).toEqual({ seen: 3, saved: 2, failed: 1, error });
    expect(settled).toEqual(['DA_LUU', 'THAT_BAI', 'DA_LUU']);
    expect(await storedIds()).toEqual(['a', 'c']);
    const after = await state.get();
    expect([after?.failure_count, after?.last_error]).toEqual([1, error]);
    expect(after?.last_success_at).toEqual(before?.last_success_at);
  });

  describe('T02-07: the rows', () => {
    const empty = {
      source: SOURCE,
      first_started_at: at(0),
      last_started_at: at(0),
      last_success_at: null,
      last_error: null,
      last_error_at: null,
      failure_count: 0,
    };

    it('first_started_at stays, also after a restart', async () => {
      expect(await state.get()).toBe(null);
      await state.markStarted(SOURCE, at(0));
      expect(await state.get()).toEqual(empty);
      await state.markStarted(SOURCE, at(60));
      await new MailSourceStateService(testDb.db).markStarted(SOURCE, at(120));
      expect(await state.get()).toEqual({ ...empty, last_started_at: at(120) });
    });

    it('counts the failures in a row, and a success clears them', async () => {
      await state.markStarted(SOURCE, at(0));
      await state.markFailure(SOURCE, 'MAILBOX_AUTH_FAILED', at(1));
      // Another instance: the count is the one of the database.
      const other = new MailSourceStateService(testDb.db);
      await other.markFailure(SOURCE, 'MAILBOX_UNREACHABLE', at(2));
      const failed = {
        ...empty,
        last_error: 'MAILBOX_UNREACHABLE',
        last_error_at: at(2),
        failure_count: 2,
      };
      expect(await state.get()).toEqual(failed);
      await state.markSuccess(SOURCE, at(3));
      expect(await state.get()).toEqual({ ...empty, last_success_at: at(3) });
      await state.markFailure(SOURCE, 'MAILBOX_LIST_FAILED', at(4));
      expect(await state.get()).toEqual({
        ...empty,
        last_success_at: at(3),
        last_error: 'MAILBOX_LIST_FAILED',
        last_error_at: at(4),
        failure_count: 1,
      });
    });

    it('a renewal that arrives late keeps the result and the later time', async () => {
      await state.markStarted(SOURCE, at(60));
      await state.markFailure(SOURCE, 'MAILBOX_UNREACHABLE', at(61));
      const before = await state.get();
      await state.markStarted(SOURCE, at(30));
      expect(await state.get()).toEqual(before);
    });

    it('each source has its own row, and `get` reads the one that was scanned last', async () => {
      await state.markStarted('old-box', at(0));
      await state.markStarted('new-box', at(60));
      await state.markStarted('mid-box', at(30));
      await state.markFailure('old-box', 'MAILBOX_UNREACHABLE', at(61));
      await state.markSuccess('mid-box', at(62));
      expect(await state.get()).toEqual({
        ...empty,
        source: 'new-box',
        first_started_at: at(60),
        last_started_at: at(60),
      });
      const inTransaction = await testDb.db.transaction(async (tx) => {
        await new MailSourceStateService(tx).markStarted('tx-box', at(90));
        return state.get(tx);
      });
      expect(inTransaction?.source).toBe('tx-box');
    });
  });

  it('T02-11: without a mailbox nothing starts and nothing is written', async () => {
    const idle = moduleRef.get(MailSweepService);
    idle.start();
    expect(await idle.sweepOnce()).toEqual({ seen: 0, saved: 0, failed: 0, error: null });
    await idle.stop();
    expect(await state.get()).toBe(null);
    expectSafe(logged === '', 'nothing may be logged');
  });

  it('T02-12: the original errors reach neither the log nor the database', async () => {
    const secret = new Error(LEAK, { cause: new Error(LEAK) });
    failFor('b');
    settleError = secret;
    const errors: (string | null)[] = [];
    for (const steps of [[secret], ['a'], ['b']]) {
      list = giving(...steps);
      errors.push((await sweep.sweepOnce()).error);
    }
    expect(errors).toEqual(['MAILBOX_LIST_FAILED', 'MAILBOX_SETTLE_FAILED', 'MAIL_INGEST_FAILED']);
    const rows = extractRows<{ data: string }>(
      await testDb.db.execute(sql`
        SELECT to_jsonb(s)::text AS data FROM mail_source_state s
        UNION ALL SELECT to_jsonb(m)::text FROM email_message m
      `),
    );
    expect(rows.length).toBe(2);
    expectSafe(
      rows.every(({ data }) => !data.includes('SECRET_MARKER')),
      'the database must not hold the original error',
    );
    expectSafe(
      logged.includes('error=MAILBOX_LIST_FAILED)') && !/SECRET_MARKER|\[email\]|@/.test(logged),
      'the log must hold only the codes',
    );
  });

  it('the API process has no sweep', async () => {
    const testApp = await createTestApp({ testDb: { db: testDb.db, close: async () => {} } });
    try {
      for (const provider of [MailSweepService, MailSourceStateService]) {
        let isFound = true;
        try {
          testApp.app.get(provider, { strict: false });
        } catch {
          isFound = false;
        }
        expect(isFound).toBe(false);
      }
    } finally {
      await testApp.close();
    }
    logged = '';
  });
});
