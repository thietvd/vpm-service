import 'reflect-metadata';
import { ConsoleLogger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { PgBoss } from 'pg-boss';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { createDeferred } from '../../../web/test/helpers/deferred.js';
import { ApiError } from '../../src/common/errors.js';
import { ENV, loadEnv } from '../../src/config/env.js';
import type { DbHandle } from '../../src/db/client.js';
import { DB_HANDLE, DbModule } from '../../src/db/db.module.js';
import { extractRows } from '../../src/db/pg-utils.js';
import { BossService } from '../../src/jobs/boss.service.js';
import { JOB_QUEUE, QUEUES } from '../../src/jobs/job-queue.js';
import { JobSenderModule } from '../../src/jobs/job-sender.module.js';
import { JobSenderService } from '../../src/jobs/job-sender.service.js';
import { createTestDb, type TestDb } from '../helpers/test-db.js';
import { HAS_POSTGRES } from '../helpers/writer-verification.js';

const UNAVAILABLE = '503 JOB_QUEUE_UNAVAILABLE';

async function outcomeOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return 'ok';
  } catch (err) {
    return err instanceof ApiError ? `${err.status} ${err.code}` : 'not an ApiError';
  }
}

/** Lets every callback that is ready run. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('JobSenderService', { timeout: 30_000 }, () => {
  let testDb: TestDb;
  let handle: DbHandle;
  let sender: JobSenderService;
  let boss: BossService;

  beforeEach(async () => {
    testDb = await createTestDb();
    handle = testDb.handle!;
    sender = new JobSenderService(handle);
    boss = new BossService(handle);
  }, 30_000);

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    await sender.onModuleDestroy();
    await boss.stop();
    await testDb.close();
  }, 30_000);

  const countJobs = async () => {
    const result = await handle.db.execute(
      sql`SELECT COUNT(*)::int AS count FROM pgboss.job WHERE name = ${QUEUES.EMAIL_PROCESS}`,
    );
    return extractRows<{ count: number }>(result)[0]?.count;
  };

  /** Connections of the sender to this database. PostgreSQL only. */
  const countConnections = async () => {
    const result = await handle.db.execute(sql`
      SELECT COUNT(*)::int AS count FROM pg_stat_activity
      WHERE datname = current_database() AND application_name = 'vpm-api-jobs'
    `);
    return extractRows<{ count: number }>(result)[0]?.count;
  };

  it('T04-01: 503 before the worker has created the schema, then sends in the transaction of the caller', async () => {
    expect(await outcomeOf(() => sender.ensureStarted())).toBe(UNAVAILABLE);
    const early = handle.db.transaction((tx) => sender.enqueueEmail(tx, 1));
    expect(await outcomeOf(() => early)).toBe(UNAVAILABLE);

    await boss.start();
    expect(await outcomeOf(() => sender.ensureStarted())).toBe('ok');

    await expect(
      handle.db.transaction(async (tx) => {
        await sender.enqueueEmail(tx, 101);
        throw new Error('ABORT_TX');
      }),
    ).rejects.toThrow('ABORT_TX');
    expect(await countJobs()).toBe(0);

    await handle.db.transaction((tx) => sender.enqueueEmail(tx, 202));
    expect(await countJobs()).toBe(1);

    const received: unknown[] = [];
    await boss.work(QUEUES.EMAIL_PROCESS, (data) => {
      received.push(data);
      return Promise.resolve();
    });
    await vi.waitFor(() => expect(received).toEqual([{ email_id: 202 }]), { timeout: 10_000 });
  });

  it('T04-01: 503 while the schema is there and the queue is not', async () => {
    const schemaOnly = new PgBoss(handle.bossOptions());
    await schemaOnly.start();
    await schemaOnly.stop({ graceful: false });
    expect(await outcomeOf(() => sender.ensureStarted())).toBe(UNAVAILABLE);

    await boss.start();
    expect(await outcomeOf(() => sender.ensureStarted())).toBe('ok');
  });

  it('T04-03: ten calls at the same time start pg-boss once', async () => {
    await boss.start();
    const start = vi.spyOn(PgBoss.prototype, 'start');
    await Promise.all(Array.from({ length: 10 }, () => sender.ensureStarted()));
    await sender.ensureStarted();
    expect(start.mock.calls.length).toBe(1);
  });

  it('a failed start stops its own instance before the next one is made', async () => {
    const stop = vi.spyOn(PgBoss.prototype, 'stop');
    const start = vi.spyOn(PgBoss.prototype, 'start');
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      expect(await outcomeOf(() => sender.ensureStarted())).toBe(UNAVAILABLE);
      expect([start.mock.calls.length, stop.mock.calls.length]).toEqual([attempt, attempt]);
      expectSafe(
        stop.mock.instances[attempt - 1] === start.mock.instances[attempt - 1],
        'the stopped instance must be the one that failed',
      );
    }
    expectSafe(
      stop.mock.calls.every(([options]) => options?.graceful === false),
      'a failed instance must not wait for jobs',
    );
  });

  it('a constructor that throws gives 503 as well, and the next call tries again', async () => {
    const options = vi.spyOn(handle, 'bossSenderOptions').mockImplementation(() => {
      throw new Error('no options');
    });
    expect(await outcomeOf(() => sender.ensureStarted())).toBe(UNAVAILABLE);
    options.mockRestore();
    await boss.start();
    expect(await outcomeOf(() => sender.ensureStarted())).toBe('ok');
  });

  it('a job that cannot be sent gives 503 and aborts the transaction; the log holds only the code', async () => {
    await boss.start();
    await sender.ensureStarted();
    const warn = vi.spyOn(ConsoleLogger.prototype, 'warn').mockImplementation(() => undefined);
    await handle.db.execute(sql`
      CREATE FUNCTION refuse_job() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.data ->> 'email_id' = '987654' THEN
          RAISE EXCEPTION 'refused job' USING ERRCODE = '42501';
        END IF;
        RETURN NEW;
      END $$
    `);
    await handle.db.execute(sql`
      CREATE TRIGGER refuse_job BEFORE INSERT ON pgboss.job
        FOR EACH ROW EXECUTE FUNCTION refuse_job()
    `);
    const sent = await outcomeOf(() =>
      handle.db.transaction(async (tx) => {
        await sender.enqueueEmail(tx, 1);
        await sender.enqueueEmail(tx, 987_654);
      }),
    );

    expect(sent).toBe(UNAVAILABLE);
    expect(await countJobs()).toBe(0);
    const logged = warn.mock.calls.map((call) => call.map(String).join(' ')).join('\n');
    expectSafe(logged.includes('Job not sent (code=42501)'), 'the failure must be logged');
    expectSafe(!/987654|insert|refused job/i.test(logged), 'the log must not hold the query');
  });

  it('an error in the background is logged by its code and does not end the process', async () => {
    await boss.start();
    const start = vi.spyOn(PgBoss.prototype, 'start');
    await sender.ensureStarted();
    const warn = vi.spyOn(ConsoleLogger.prototype, 'warn').mockImplementation(() => undefined);
    const lost = new pg.DatabaseError('sensitive-connection-detail', 100, 'error');
    lost.code = '57P01';
    // `emit` throws when nobody listens to `error`.
    (start.mock.instances[0] as PgBoss).emit('error', lost);
    const logged = warn.mock.calls.map((call) => call.map(String).join(' ')).join('\n');
    expectSafe(
      logged.includes('code=57P01') && !logged.includes('sensitive-connection-detail'),
      'the error must be logged by its code only',
    );
  });

  describe('T04-13: shutdown', () => {
    it('stops an instance that is still starting, and nothing starts or is sent after it', async () => {
      await boss.start();
      const start = vi.spyOn(PgBoss.prototype, 'start');
      const starting = outcomeOf(() => sender.ensureStarted());
      const instance = start.mock.instances[0] as PgBoss;
      let stopped = 0;
      instance.on('stopped', () => {
        stopped += 1;
      });

      await sender.onModuleDestroy();
      expect(stopped).toBe(1);
      expect(await starting).toBe(UNAVAILABLE);
      expect(await outcomeOf(() => sender.ensureStarted())).toBe(UNAVAILABLE);
      expect(await outcomeOf(() => handle.db.transaction((tx) => sender.enqueueEmail(tx, 1)))).toBe(
        UNAVAILABLE,
      );
      expect(start.mock.calls.length).toBe(1);
    });

    it('does nothing when the sender was never started', async () => {
      const options = vi.spyOn(handle, 'bossSenderOptions');
      const stop = vi.spyOn(PgBoss.prototype, 'stop');
      await sender.onModuleDestroy();
      expect([options.mock.calls.length, stop.mock.calls.length]).toEqual([0, 0]);
    });

    it('stops pg-boss before the module closes the database', async () => {
      await boss.start();
      const events: string[] = [];
      const moduleRef = await Test.createTestingModule({ imports: [DbModule, JobSenderModule] })
        .overrideProvider(ENV)
        .useValue(loadEnv({ NODE_ENV: 'test' }))
        .overrideProvider(DB_HANDLE)
        .useValue({
          ...handle,
          close: () => {
            events.push('database closed');
            return Promise.resolve();
          },
        } satisfies DbHandle)
        .compile();
      const start = vi.spyOn(PgBoss.prototype, 'start');
      const service = moduleRef.get(JobSenderService);
      expectSafe(moduleRef.get(JOB_QUEUE) === service, 'JOB_QUEUE must be the same instance');
      await service.ensureStarted();
      (start.mock.instances[0] as PgBoss).on('stopped', () => {
        events.push('pg-boss stopped');
      });
      await moduleRef.close();
      expect(events).toEqual(['pg-boss stopped', 'database closed']);
    });

    it('waits 5 seconds at most for a start that hangs', async () => {
      const warn = vi.spyOn(ConsoleLogger.prototype, 'warn').mockImplementation(() => undefined);
      const hung = createDeferred<PgBoss>();
      vi.spyOn(PgBoss.prototype, 'start').mockImplementation(() => hung.promise);
      const stop = vi
        .spyOn(PgBoss.prototype, 'stop')
        .mockImplementation(() => hung.promise.then(() => undefined));
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

      const starting = outcomeOf(() => sender.ensureStarted());
      let isDone = false;
      void sender.onModuleDestroy().then(() => {
        isDone = true;
      });
      await vi.advanceTimersByTimeAsync(4_999);
      expect(isDone).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(isDone).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      expectSafe(
        String(warn.mock.calls[0]?.[0]).includes('code=JOB_SENDER_STOP_TIMEOUT'),
        'the timeout must be logged',
      );

      // A late start must still end as "not available".
      stop.mockResolvedValue(undefined);
      vi.spyOn(PgBoss.prototype, 'getQueue').mockResolvedValue(null);
      hung.reject(new Error('late'));
      expect(await starting).toBe(UNAVAILABLE);
      await settle();
    });
  });

  // Only the api-postgres job runs these: PGlite has no connections to count.
  describe.skipIf(!HAS_POSTGRES)('PostgreSQL connections', () => {
    it('T04-14: three failed starts and a good one leave two connections at most', async () => {
      expect(await countConnections()).toBe(0);
      for (let attempt = 0; attempt < 3; attempt += 1) {
        expect(await outcomeOf(() => sender.ensureStarted())).toBe(UNAVAILABLE);
      }
      await boss.start();
      await sender.ensureStarted();
      await handle.db.transaction((tx) => sender.enqueueEmail(tx, 1));
      await vi.waitFor(
        async () => {
          const connections = await countConnections();
          expect(connections).toBeGreaterThanOrEqual(1);
          expect(connections).toBeLessThanOrEqual(2);
        },
        { timeout: 5_000, interval: 100 },
      );
    });

    it.each(['starting', 'started'])(
      'T04-13: no connection is left when the API stops while the sender is %s',
      async (phase) => {
        await boss.start();
        const starting = outcomeOf(() => sender.ensureStarted());
        if (phase === 'started') {
          expect(await starting).toBe('ok');
        }
        await sender.onModuleDestroy();
        await starting;
        await vi.waitFor(async () => expect(await countConnections()).toBe(0), {
          timeout: 5_000,
          interval: 100,
        });
      },
    );
  });
});
