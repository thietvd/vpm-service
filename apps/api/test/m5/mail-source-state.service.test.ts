import 'reflect-metadata';
import type { TestingModule } from '@nestjs/testing';
import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TMS_SENDER,
  tmsTemplateDefinition,
} from '../../../../packages/shared/test/fixtures/email-template.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { loadEnv } from '../../src/config/env.js';
import type { Db } from '../../src/db/client.js';
import { extractRows } from '../../src/db/pg-utils.js';
import { BossService } from '../../src/jobs/boss.service.js';
import { QUEUES } from '../../src/jobs/job-queue.js';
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
  type MailOptions,
  MemoryEmlStore,
} from '../helpers/email-pipeline.js';
import { insertTestCustomer } from '../helpers/rbac.js';
import { awaitSensitiveDb } from '../helpers/sensitive-db.js';
import { createTestApp } from '../helpers/test-app.js';
import { createTestDb, type TestDb } from '../helpers/test-db.js';

// The real database, the real `ingest` and the real pg-boss, with the real clock. The timers of the
// sweep are in `mail-sweep.service.test.ts`.

const SOURCE = 'test-box';
/** One mark for each kind of information, so that a leak of any of them shows. */
const MARKS = {
  mailbox: 'leak-box@example.com',
  server: 'imap.leak.example.com',
  password: 'PASSWORD_MARKER',
  cause: 'CAUSE_MARKER',
  subject: 'SUBJECT_MARKER',
  sender: TMS_SENDER,
  body: 'BODY_MARKER',
};
const at = (second: number) => new Date(Date.UTC(2026, 11, 28, 1, 0, second));

describe('mail_source_state and the sweep', { timeout: 60_000 }, () => {
  let testDb: TestDb;
  let boss: BossService;
  let moduleRef: TestingModule;
  let state: MailSourceStateService;
  let logged: string;
  /** What the next scan gives. */
  let list: () => AsyncIterable<SourceMail>;
  /** `a DA_LUU`: the mail and the outcome that the source was told. */
  let settled: string[];
  let settleError: Error | null;
  /** Runs after the job is written, in the transaction that stores the mail. */
  let afterEnqueue: (tx: Db, emailId: number) => Promise<void>;
  let sweep: MailSweepService;

  beforeAll(async () => {
    testDb = await createTestDb();
    boss = new BossService(testDb.handle!);
    await boss.start();
    const store = new MemoryEmlStore();
    const enqueue = async (tx: Db, emailId: number) => {
      await boss.enqueueEmail(tx, emailId);
      await afterEnqueue(tx, emailId);
    };
    moduleRef = await createEmailModule(
      testDb.db,
      loadEnv({ NODE_ENV: 'test' }),
      {
        store: () => store,
        queue: () => ({ enqueueEmail: enqueue, enqueueEmailOnce: enqueue }),
      },
      testDb.owner,
    );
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
    await boss.stop();
    await testDb.close();
  });

  beforeEach(async () => {
    await testDb.db.delete(emailMessages);
    await testDb.db.delete(mailSourceStates);
    await testDb.db.execute(sql`DELETE FROM pgboss.job`);
    settled = [];
    settleError = null;
    afterEnqueue = () => Promise.resolve();
    sweep = new MailSweepService(
      {
        name: SOURCE,
        source: {
          list: () => list(),
          settle: ({ sourceId }, outcome) => {
            settled.push(`${sourceId} ${outcome}`);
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
  });

  /** An error of Drizzle would print the parameters of its query. */
  const scan = () => awaitSensitiveDb('sweepOnce', sweep.sweepOnce());

  /** Gives the mails one by one; an error is thrown at its place. */
  const giving = (steps: (string | Error)[], opts?: MailOptions) =>
    async function* () {
      for (const step of steps) {
        if (step instanceof Error) {
          throw step;
        }
        yield await Promise.resolve(mailOf(step, opts));
      }
    };

  /** The mails with exactly these ids are stored, and each has one job, with only its `email_id`. */
  const expectStored = async (...sourceIds: string[]) => {
    const mails = await awaitSensitiveDb(
      'stored mails',
      testDb.db
        .select({ id: emailMessages.id, sourceId: emailMessages.gmail_message_id })
        .from(emailMessages)
        .orderBy(asc(emailMessages.id)),
    );
    const jobs = extractRows<{ name: string; data: string }>(
      await testDb.db.execute(sql`
        SELECT name, data::text AS data FROM pgboss.job ORDER BY (data->>'email_id')::int
      `),
    ).map(({ name, data }) => `${name} ${JSON.stringify(JSON.parse(data))}`);
    expectSafe(
      mails.map(({ sourceId }) => sourceId).join() === sourceIds.join(),
      'exactly these mails must be stored, once each',
    );
    expectSafe(
      jobs.join() === mails.map(({ id }) => `${QUEUES.EMAIL_PROCESS} {"email_id":${id}}`).join(),
      'each stored mail must have one job, which holds only its email_id',
    );
  };

  /** The mail with this id cannot be stored: its transaction fails after the job is written. */
  const failFor = (sourceId: string, error = new Error('test failure')) => {
    afterEnqueue = async (tx, emailId) => {
      const [mail] = await tx
        .select({ sourceId: emailMessages.gmail_message_id })
        .from(emailMessages)
        .where(eq(emailMessages.id, emailId));
      if (mail?.sourceId === sourceId) {
        throw error;
      }
    };
  };

  it('T02-01: a source that gives the same mails again: three rows and three jobs', async () => {
    list = giving(['a', 'b', 'c']);
    expect(await scan()).toEqual({ seen: 3, saved: 3, failed: 0, error: null });
    await expectStored('a', 'b', 'c');
    expect(await scan()).toEqual({ seen: 3, saved: 0, failed: 0, error: null });
    await expectStored('a', 'b', 'c');
    expect(settled).toEqual(['a DA_LUU', 'b DA_LUU', 'c DA_LUU', 'a DA_CO', 'b DA_CO', 'c DA_CO']);
  });

  it('T02-02: the connection is lost after two mails, and the next scan completes them', async () => {
    list = giving(['a', 'b', new MailSourceError('MAILBOX_UNREACHABLE')]);
    expect((await scan()).error).toBe('MAILBOX_UNREACHABLE');
    await expectStored('a', 'b');
    const failed = await state.get();
    expect([failed?.failure_count, failed?.last_error]).toEqual([1, 'MAILBOX_UNREACHABLE']);
    expect([failed?.last_error_at === null, failed?.last_success_at]).toEqual([false, null]);

    list = giving(['a', 'b', 'c']);
    expect((await scan()).error).toBe(null);
    await expectStored('a', 'b', 'c');
    expect(settled).toEqual(['a DA_LUU', 'b DA_LUU', 'a DA_CO', 'b DA_CO', 'c DA_LUU']);
    const ok = await state.get();
    expect([ok?.failure_count, ok?.last_error, ok?.last_error_at]).toEqual([0, null, null]);
    expect(ok?.last_success_at === null).toBe(false);
  });

  it('T02-03: the second mail cannot be stored: the others are, and the scan is a failure', async () => {
    list = giving([]);
    await scan();
    const before = await state.get();
    expect(before?.last_success_at === null).toBe(false);

    failFor('b');
    list = giving(['a', 'b', 'c']);
    const error = 'MAIL_INGEST_FAILED';
    expect(await scan()).toEqual({ seen: 3, saved: 2, failed: 1, error });
    expect(settled).toEqual(['a DA_LUU', 'b THAT_BAI', 'c DA_LUU']);
    await expectStored('a', 'c');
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

  describe('T02-12: nothing of the mailbox, the mail or the original error gets out', () => {
    const everything = Object.values(MARKS).join(' ');
    const leaking = () =>
      Object.assign(new Error(everything, { cause: new Error(everything) }), {
        code: MARKS.server,
      });
    const isClean = (text: string) =>
      !Object.values(MARKS).some((mark) => text.toLowerCase().includes(mark.toLowerCase()));
    const mail = {
      subject: `TPBank ${MARKS.subject}`,
      body: ['Content-Type: text/plain', '', MARKS.body],
    };

    /** Reads every place that a scan writes to. */
    const expectClean = async (error: string) => {
      const texts = async (query: ReturnType<typeof sql>) =>
        extractRows<{ data: string }>(
          await awaitSensitiveDb('stored data', testDb.db.execute(query)),
        ).map(({ data }) => data);
      const states = await texts(sql`SELECT to_jsonb(s)::text AS data FROM mail_source_state s`);
      expectSafe(
        states.length === 1 && states[0]!.includes(`"last_error": "${error}"`),
        'the state must hold the code',
      );
      expectSafe(states.every(isClean), 'mail_source_state must hold only the code');
      // These two columns are there to hold the sender and the subject.
      const mails = await texts(
        sql`SELECT (to_jsonb(m) - 'sender' - 'subject')::text AS data FROM email_message m`,
      );
      expectSafe(mails.every(isClean), 'email_message must not hold the error or the body');
      const jobs = await texts(sql`SELECT to_jsonb(j)::text AS data FROM pgboss.job j`);
      expectSafe(jobs.every(isClean), 'the job must not hold the mail or the error');
      expectSafe(logged.includes(`error=${error})`), 'the log must hold the code');
      expectSafe(
        isClean(logged) && !/\[email\]|@/.test(logged),
        'the log must hold only codes and counts',
      );
    };

    it('after each scan that fails: the log, the state, the mails and the jobs', async () => {
      settleError = leaking();
      failFor('b', leaking());
      for (const [steps, error, stored] of [
        [[leaking()], 'MAILBOX_LIST_FAILED', []],
        [['a'], 'MAILBOX_SETTLE_FAILED', ['a']],
        [['b'], 'MAIL_INGEST_FAILED', ['a']],
      ] as const) {
        list = giving([...steps], mail);
        logged = '';
        const result = await scan();
        expectSafe(result.error === error, 'the result must hold the code');
        await expectClean(error);
        await expectStored(...stored);
      }
    });

    it('a code that is not in the list is neither logged nor stored', async () => {
      const error = Object.assign(new MailSourceError('MAILBOX_AUTH_FAILED'), {
        code: MARKS.server,
      });
      list = giving([error]);
      const result = await scan();
      expectSafe(result.error === 'MAILBOX_LIST_FAILED', 'the result must hold a code of the list');
      await expectClean('MAILBOX_LIST_FAILED');
    });
  });

  it('the API process has no sweep, and can read mail source state', async () => {
    const testApp = await createTestApp({ testDb: { db: testDb.db, close: async () => {} } });
    try {
      let hasSweep = true;
      try {
        testApp.app.get(MailSweepService, { strict: false });
      } catch {
        hasSweep = false;
      }
      expect(hasSweep).toBe(false);
      expect(testApp.app.get(MailSourceStateService, { strict: false })).toBeInstanceOf(
        MailSourceStateService,
      );
    } finally {
      await testApp.close();
    }
    logged = '';
  });
});
