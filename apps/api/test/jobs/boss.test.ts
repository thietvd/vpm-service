import { randomUUID } from 'node:crypto';
import { ConsoleLogger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { PgBoss } from 'pg-boss';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { createDeferred } from '../../../web/test/helpers/deferred.js';
import { createDb, type DbHandle } from '../../src/db/client.js';
import { extractRows } from '../../src/db/pg-utils.js';
import { BossService } from '../../src/jobs/boss.service.js';
import { QUEUES, type QueueName } from '../../src/jobs/job-queue.js';

const HAS_POSTGRES = Boolean(process.env['TEST_DATABASE_URL']);

interface IsolatedHandle {
  handle: DbHandle;
  dbName?: string;
  targetUrl?: string;
  cleanup(): Promise<void>;
}

async function createMigratedHandle(urlQuery?: Record<string, string>): Promise<IsolatedHandle> {
  const testDbUrl = process.env['TEST_DATABASE_URL'];
  if (!testDbUrl) {
    const handle = await createDb({ kind: 'pglite' });
    await handle.migrate();
    return {
      handle,
      cleanup: () => handle.close(),
    };
  }

  const dbName = `vpm_boss_${randomUUID().replace(/-/g, '')}`;
  const admin = new pg.Client({ connectionString: testDbUrl });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${dbName}"`);
  } finally {
    await admin.end();
  }

  const targetUrl = new URL(testDbUrl);
  targetUrl.pathname = `/${dbName}`;
  if (urlQuery) {
    for (const [k, v] of Object.entries(urlQuery)) {
      targetUrl.searchParams.set(k, v);
    }
  }
  const urlString = targetUrl.toString();

  const handle = await createDb({
    kind: 'pg',
    url: urlString,
    connectionTimeoutMillis: 3000,
  });
  try {
    await handle.migrate();
  } catch (err) {
    await handle.close();
    const dropAdmin = new pg.Client({ connectionString: testDbUrl });
    await dropAdmin.connect();
    try {
      await dropAdmin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    } finally {
      await dropAdmin.end();
    }
    throw err;
  }

  return {
    handle,
    dbName,
    targetUrl: urlString,
    cleanup: async () => {
      await handle.close();
      const dropAdmin = new pg.Client({ connectionString: testDbUrl });
      await dropAdmin.connect();
      try {
        await dropAdmin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
      } finally {
        await dropAdmin.end();
      }
    },
  };
}

function isExactEmailPayload(value: unknown, expectedEmailId: number): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const keys = Object.keys(value);
  return (
    keys.length === 1 &&
    keys[0] === 'email_id' &&
    (value as { email_id: unknown }).email_id === expectedEmailId
  );
}

/** Lets pending microtasks and unhandled-rejection checks run without relying on timers. */
function flushAsync(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

async function readQueueConfig(
  handle: DbHandle,
  queue: QueueName = QUEUES.EMAIL_PROCESS,
): Promise<{
  retry_limit?: unknown;
  retry_delay?: unknown;
  retry_backoff?: unknown;
  expire_seconds?: unknown;
  dead_letter?: unknown;
}> {
  const queueRes = await handle.db.execute(
    sql`SELECT retry_limit, retry_delay, retry_backoff, expire_seconds, dead_letter
        FROM pgboss.queue
        WHERE name = ${queue}`,
  );
  return (
    extractRows<{
      retry_limit?: unknown;
      retry_delay?: unknown;
      retry_backoff?: unknown;
      expire_seconds?: unknown;
      dead_letter?: unknown;
    }>(queueRes)[0] ?? {}
  );
}

function hasExpectedQueueConfig(row: {
  retry_limit?: unknown;
  retry_delay?: unknown;
  retry_backoff?: unknown;
  expire_seconds?: unknown;
  dead_letter?: unknown;
}): boolean {
  return (
    row.retry_limit === 5 &&
    row.retry_delay === 30 &&
    row.retry_backoff === true &&
    row.expire_seconds === 300 &&
    row.dead_letter === QUEUES.EMAIL_PROCESS_DEAD
  );
}

describe('BossService (T02-01, T02-02, T02-03, T02-06 & review fixes)', { timeout: 30_000 }, () => {
  let isolated: IsolatedHandle | undefined;
  let bossService: BossService | undefined;

  afterEach(async () => {
    // Mocks first: a spy on a fake timer function would otherwise put the fake back.
    vi.restoreAllMocks();
    vi.useRealTimers();
    await bossService?.stop();
    bossService = undefined;
    await isolated?.cleanup();
    isolated = undefined;
  }, 30_000);

  it('T02-01: pg-boss starts on migrated DB, enqueues 1 job and delivers exact { email_id } once', async () => {
    isolated = await createMigratedHandle();
    bossService = new BossService(isolated.handle);
    await bossService.start();

    const received: unknown[] = [];

    await bossService.work(QUEUES.EMAIL_PROCESS, (data) => {
      received.push(data);
      return Promise.resolve();
    });

    await isolated.handle.db.transaction(async (tx) => {
      await bossService!.enqueueEmail(tx, 42);
    });

    const totalRes = await isolated.handle.db.execute(
      sql`SELECT COUNT(*)::int AS count FROM pgboss.job WHERE name = ${QUEUES.EMAIL_PROCESS}`,
    );
    const totalCount = Number(extractRows<{ count?: unknown }>(totalRes)[0]?.count ?? -1);
    expectSafe(totalCount === 1, 'enqueueEmail must insert exactly 1 job row');

    await vi.waitFor(
      async () => {
        const res = await isolated!.handle.db.execute(
          sql`SELECT COUNT(*)::int AS total,
                     COUNT(*) FILTER (WHERE state = 'completed')::int AS completed
              FROM pgboss.job
              WHERE name = ${QUEUES.EMAIL_PROCESS}`,
        );
        const row = extractRows<{ total?: unknown; completed?: unknown }>(res)[0];
        const total = Number(row?.total ?? -1);
        const completed = Number(row?.completed ?? -1);
        expectSafe(
          total === 1 && completed === 1,
          'all created jobs must finish in completed state',
        );
      },
      { timeout: 10_000, interval: 50 },
    );

    expectSafe(
      received.length === 1 && isExactEmailPayload(received[0], 42),
      'handler must receive exact { email_id: 42 } once without extra fields',
    );
  });

  describe('T02-02: transactional enqueueEmail', () => {
    let txIsolated: IsolatedHandle | undefined;
    let txBoss: BossService | undefined;

    beforeEach(async () => {
      txIsolated = await createMigratedHandle();
      txBoss = new BossService(txIsolated.handle);
      await txBoss.start();
    }, 30_000);

    afterEach(async () => {
      await txBoss?.stop();
      txBoss = undefined;
      await txIsolated?.cleanup();
      txIsolated = undefined;
    }, 30_000);

    it('T02-02: enqueueEmail rolls back with aborted tx and delivers exact job once on committed tx', async () => {
      const received: unknown[] = [];

      await txBoss!.work(QUEUES.EMAIL_PROCESS, (data) => {
        received.push(data);
        return Promise.resolve();
      });

      let rolledBack = false;
      try {
        await txIsolated!.handle.db.transaction(async (tx) => {
          await txBoss!.enqueueEmail(tx, 101);
          throw new Error('ABORT_TX');
        });
      } catch (err) {
        rolledBack = err instanceof Error && err.message === 'ABORT_TX';
      }
      expectSafe(rolledBack, 'aborted transaction must throw ABORT_TX');

      const countRes = await txIsolated!.handle.db.execute(
        sql`SELECT COUNT(*)::int AS count FROM pgboss.job WHERE name = ${QUEUES.EMAIL_PROCESS}`,
      );
      const countAfterRollback = Number(extractRows<{ count?: unknown }>(countRes)[0]?.count ?? -1);
      expectSafe(countAfterRollback === 0, 'rolled-back transaction must leave 0 jobs');
      expectSafe(received.length === 0, 'handler must receive 0 jobs after rollback');

      await txIsolated!.handle.db.transaction(async (tx) => {
        await txBoss!.enqueueEmail(tx, 202);
      });

      const totalRes = await txIsolated!.handle.db.execute(
        sql`SELECT COUNT(*)::int AS count FROM pgboss.job WHERE name = ${QUEUES.EMAIL_PROCESS}`,
      );
      const totalCreated = Number(extractRows<{ count?: unknown }>(totalRes)[0]?.count ?? -1);
      expectSafe(totalCreated === 1, 'committed transaction must insert exactly 1 job');

      await vi.waitFor(
        async () => {
          const res = await txIsolated!.handle.db.execute(
            sql`SELECT COUNT(*)::int AS total,
                         COUNT(*) FILTER (WHERE state = 'completed')::int AS completed
                  FROM pgboss.job
                  WHERE name = ${QUEUES.EMAIL_PROCESS}`,
          );
          const row = extractRows<{ total?: unknown; completed?: unknown }>(res)[0];
          expectSafe(
            Number(row?.total ?? -1) === 1 && Number(row?.completed ?? -1) === 1,
            'committed job must finish in completed state',
          );
        },
        { timeout: 4_000, interval: 50 },
      );

      expectSafe(
        received.length === 1 && isExactEmailPayload(received[0], 202),
        'handler must receive exact { email_id: 202 } once without extra fields',
      );
    }, 5_000);
  });

  it('#239: a send that creates no job throws, and the transaction keeps nothing', async () => {
    isolated = await createMigratedHandle();
    bossService = new BossService(isolated.handle);
    await bossService.start();
    const { db } = isolated.handle;
    await db.execute(sql`CREATE TABLE stored_mail (id integer NOT NULL)`);
    // PostgreSQL inserts nothing when a BEFORE trigger returns NULL, as it does on a conflict.
    await db.execute(sql`
      CREATE FUNCTION skip_job() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RETURN CASE WHEN NEW.data ->> 'email_id' = '2' THEN NULL ELSE NEW END;
      END $$
    `);
    await db.execute(sql`
      CREATE TRIGGER skip_job BEFORE INSERT ON pgboss.job
        FOR EACH ROW EXECUTE FUNCTION skip_job()
    `);
    const sent = await db
      .transaction(async (tx) => {
        for (const id of [1, 2]) {
          await tx.execute(sql`INSERT INTO stored_mail (id) VALUES (${id})`);
          await bossService!.enqueueEmail(tx, id);
        }
      })
      .then(
        () => 'sent',
        (err: unknown) => (err instanceof Error ? err.message : 'unknown'),
      );
    const left = extractRows<{ mails: number; jobs: number }>(
      await db.execute(sql`
        SELECT (SELECT count(*)::int FROM stored_mail) AS mails,
               (SELECT count(*)::int FROM pgboss.job WHERE name = ${QUEUES.EMAIL_PROCESS}) AS jobs
      `),
    )[0];
    expectSafe(sent === 'JOB_NOT_CREATED', 'a job that was not created must be an error');
    expectSafe(left?.mails === 0 && left.jobs === 0, 'the transaction must keep nothing');
  });

  it('T02-03 & A: always-failing handler moves job to dead-letter, sanitizes sensitive errors, preserves valid code', async () => {
    isolated = await createMigratedHandle();
    bossService = new BossService(isolated.handle);
    await bossService.start();

    await isolated.handle.db.execute(
      sql`UPDATE pgboss.queue SET retry_limit = 0 WHERE name = ${QUEUES.EMAIL_PROCESS}`,
    );

    const sentinel = 'SENTINEL_SENSITIVE_BODY_991122';
    const attempts: number[] = [];

    await bossService.work(QUEUES.EMAIL_PROCESS, (data) => {
      attempts.push(data.email_id);
      if (data.email_id === 777) {
        const sensitiveErr = Object.assign(new Error(`Sensitive leak: ${sentinel}`), {
          query: `SELECT '${sentinel}'`,
          params: [sentinel],
          cause: new Error(`cause ${sentinel}`),
        });
        return Promise.reject(sensitiveErr);
      }
      const codedErr = Object.assign(new Error('PROCESS_FAILED'), {
        query: `SELECT '${sentinel}'`,
        params: [sentinel],
        cause: new Error(`cause ${sentinel}`),
        customDetail: { note: sentinel },
      });
      return Promise.reject(codedErr);
    });

    await isolated.handle.db.transaction(async (tx) => {
      await bossService!.enqueueEmail(tx, 777);
      await bossService!.enqueueEmail(tx, 778);
    });

    await vi.waitFor(
      async () => {
        const failedRes = await isolated!.handle.db.execute(
          sql`SELECT COUNT(*)::int AS count FROM pgboss.job WHERE name = ${QUEUES.EMAIL_PROCESS} AND state = 'failed'`,
        );
        const failedCount = Number(extractRows<{ count?: unknown }>(failedRes)[0]?.count ?? -1);
        expectSafe(failedCount === 2, 'both jobs must reach failed state');
      },
      { timeout: 10_000, interval: 50 },
    );

    const origRes = await isolated.handle.db.execute(
      sql`SELECT data, output, source_output FROM pgboss.job WHERE name = ${QUEUES.EMAIL_PROCESS}`,
    );
    const deadRes = await isolated.handle.db.execute(
      sql`SELECT data, output, source_output FROM pgboss.job WHERE name = ${QUEUES.EMAIL_PROCESS_DEAD}`,
    );

    const origRows = extractRows<{
      data?: { email_id?: unknown };
      output?: { message?: unknown };
      source_output?: unknown;
    }>(origRes);
    const deadRows = extractRows<{
      data?: { email_id?: unknown };
      output?: unknown;
      source_output?: { message?: unknown };
    }>(deadRes);

    expectSafe(deadRows.length === 2, 'both failed jobs must move to email.process.dead');
    expectSafe(attempts.length === 2, 'each job must be attempted once when retryLimit is 0');

    const serializedAll = JSON.stringify({ origRows, deadRows });
    expectSafe(
      !serializedAll.includes(sentinel),
      'output and source_output in both queues must never contain sentinel text',
    );

    const orig777 = origRows.find((r) => r.data?.email_id === 777);
    const dead777 = deadRows.find((r) => r.data?.email_id === 777);
    expectSafe(
      orig777?.output?.message === 'JOB_FAILED' && dead777?.source_output?.message === 'JOB_FAILED',
      'non-code handler error must be normalized to JOB_FAILED in output and source_output',
    );
    expectSafe(
      isExactEmailPayload(dead777?.data, 777),
      'dead-letter job 777 must preserve exact { email_id: 777 }',
    );

    const orig778 = origRows.find((r) => r.data?.email_id === 778);
    const dead778 = deadRows.find((r) => r.data?.email_id === 778);
    expectSafe(
      orig778?.output?.message === 'PROCESS_FAILED' &&
        dead778?.source_output?.message === 'PROCESS_FAILED',
      'valid error code PROCESS_FAILED must be preserved in output and source_output',
    );
    expectSafe(
      isExactEmailPayload(dead778?.data, 778),
      'dead-letter job 778 must preserve exact { email_id: 778 }',
    );
  });

  it('T02-06: updates skewed email.process config on first start AND again after re-skewing before second start', async () => {
    isolated = await createMigratedHandle();

    const preBoss = new PgBoss(isolated.handle.bossOptions());
    await preBoss.start();
    try {
      await preBoss.createQueue(QUEUES.EMAIL_PROCESS, {
        retryLimit: 1,
        retryDelay: 1,
        retryBackoff: false,
        expireInSeconds: 60,
      });
    } finally {
      await preBoss.stop();
    }

    const firstBoss = new BossService(isolated.handle);
    await firstBoss.start();
    try {
      const afterFirst = await readQueueConfig(isolated.handle);
      expectSafe(
        hasExpectedQueueConfig(afterFirst),
        'first BossService.start() must update email.process queue options',
      );
    } finally {
      await firstBoss.stop();
    }

    await isolated.handle.db.execute(
      sql`UPDATE pgboss.queue
          SET retry_limit = 2,
              retry_delay = 5,
              retry_backoff = false,
              expire_seconds = 120,
              dead_letter = NULL
          WHERE name = ${QUEUES.EMAIL_PROCESS}`,
    );

    bossService = new BossService(isolated.handle);
    await bossService.start();

    const afterSecond = await readQueueConfig(isolated.handle);
    expectSafe(
      hasExpectedQueueConfig(afterSecond),
      'second BossService.start() must re-apply email.process queue options',
    );
  });

  it('rejects malformed job data with JOB_DATA_INVALID without invoking handler', async () => {
    isolated = await createMigratedHandle();
    bossService = new BossService(isolated.handle);
    await bossService.start();

    await isolated.handle.db.execute(
      sql`UPDATE pgboss.queue SET retry_limit = 0 WHERE name = ${QUEUES.EMAIL_PROCESS}`,
    );

    let handlerCalled = false;
    await bossService.work(QUEUES.EMAIL_PROCESS, () => {
      handlerCalled = true;
      return Promise.resolve();
    });

    const internalBoss = (bossService as unknown as { instance: PgBoss }).instance;
    await internalBoss.send(QUEUES.EMAIL_PROCESS, { wrong: true });

    await vi.waitFor(
      async () => {
        const res = await isolated!.handle.db.execute(
          sql`SELECT state, output FROM pgboss.job WHERE name = ${QUEUES.EMAIL_PROCESS}`,
        );
        const rows = extractRows<{ state?: unknown; output?: unknown }>(res);
        expectSafe(rows[0]?.state === 'failed', 'malformed job must fail');
      },
      { timeout: 10_000, interval: 50 },
    );

    const res = await isolated.handle.db.execute(
      sql`SELECT output FROM pgboss.job WHERE name = ${QUEUES.EMAIL_PROCESS}`,
    );
    const output = extractRows<{ output?: unknown }>(res)[0]?.output as
      { message?: unknown } | undefined;
    expectSafe(!handlerCalled, 'handler must not be called for malformed job data');
    expectSafe(
      output?.message === 'JOB_DATA_INVALID',
      'failure output message must be JOB_DATA_INVALID',
    );
  });

  describe('#275: the daily tick of email.retention', () => {
    /** Never called: `tsc` fails here when `work` accepts a queue whose jobs have no `email_id`. */
    const workMustRefuseTheTick = (svc: BossService) =>
      // @ts-expect-error -- `workTick` is the only way to register this queue
      svc.work(QUEUES.EMAIL_RETENTION, () => Promise.resolve());
    void workMustRefuseTheTick;

    const schedules = async (handle: DbHandle) =>
      extractRows<{ name: string; cron: string; timezone: string }>(
        await handle.db.execute(sql`SELECT name, cron, timezone FROM pgboss.schedule`),
      );

    const jobs = async (handle: DbHandle) =>
      extractRows<{ state: string; retry_limit: number; output: { message?: unknown } | null }>(
        await handle.db.execute(
          sql`SELECT state, retry_limit, output FROM pgboss.job
              WHERE name = ${QUEUES.EMAIL_RETENTION} ORDER BY created_on`,
        ),
      );

    const sendByHand = (svc: BossService) =>
      (svc as unknown as { instance: PgBoss }).instance.send(QUEUES.EMAIL_RETENTION);

    it('T01-09: two starts keep one schedule, at the last time given, in Vietnam time', async () => {
      isolated = await createMigratedHandle();
      const first = new BossService(isolated.handle);
      await first.start();
      try {
        await first.scheduleDaily(QUEUES.EMAIL_RETENTION, '0 5 * * *');
      } finally {
        await first.stop();
      }
      await isolated.handle.db.execute(
        sql`UPDATE pgboss.queue SET retry_limit = 9, retry_delay = 1, expire_seconds = 60,
              retry_backoff = true, dead_letter = ${QUEUES.EMAIL_PROCESS_DEAD}
            WHERE name = ${QUEUES.EMAIL_RETENTION}`,
      );

      bossService = new BossService(isolated.handle);
      await bossService.start();
      await bossService.scheduleDaily(QUEUES.EMAIL_RETENTION, '0 2 * * *');

      const saved = await schedules(isolated.handle);
      expectSafe(
        saved.length === 1 &&
          saved[0]!.name === QUEUES.EMAIL_RETENTION &&
          saved[0]!.cron === '0 2 * * *' &&
          saved[0]!.timezone === 'Asia/Ho_Chi_Minh',
        'there must be one schedule, with the last time given',
      );
      const queue = await readQueueConfig(isolated.handle, QUEUES.EMAIL_RETENTION);
      expectSafe(
        queue.retry_limit === 2 &&
          queue.retry_delay === 300 &&
          queue.expire_seconds === 3_600 &&
          queue.retry_backoff === false &&
          queue.dead_letter === null,
        'each start must apply the options of the queue',
      );
    });

    it('T01-09: a job without data runs the handler once and completes', async () => {
      isolated = await createMigratedHandle();
      bossService = new BossService(isolated.handle);
      await bossService.start();
      let calls = 0;
      await bossService.workTick(QUEUES.EMAIL_RETENTION, () => {
        calls += 1;
        return Promise.resolve();
      });
      await sendByHand(bossService);
      await vi.waitFor(
        async () => {
          const states = (await jobs(isolated!.handle)).map((job) => job.state).join();
          expectSafe(states === 'completed', 'the job must complete');
        },
        { timeout: 10_000, interval: 50 },
      );
      expectSafe(calls === 1, 'the handler must run once');
    });

    it.each([
      { name: 'pg-boss gives up on the job', expireSeconds: 1, stops: false },
      { name: 'the service stops', expireSeconds: 3_600, stops: true },
    ])('the signal of the handler: $name', async ({ expireSeconds, stops }) => {
      isolated = await createMigratedHandle();
      bossService = new BossService(isolated.handle);
      await bossService.start();
      await isolated.handle.db.execute(
        sql`UPDATE pgboss.queue SET expire_seconds = ${expireSeconds}
            WHERE name = ${QUEUES.EMAIL_RETENTION}`,
      );
      const given = createDeferred<AbortSignal>();
      const aborted = createDeferred<string>();
      await bossService.workTick(QUEUES.EMAIL_RETENTION, (signal) => {
        given.resolve(signal);
        return new Promise((resolve) => {
          signal.addEventListener('abort', () => {
            aborted.resolve('aborted');
            resolve();
          });
        });
      });
      await sendByHand(bossService);
      const signal = await given.promise;
      expectSafe(
        signal instanceof AbortSignal && !signal.aborted,
        'the handler must start with an open signal',
      );
      if (stops) {
        void bossService.stop();
      }
      const late = new Promise<string>((resolve) => setTimeout(() => resolve('late'), 8_000));
      expectSafe(
        (await Promise.race([aborted.promise, late])) === 'aborted',
        'the handler must learn at once that it has to stop',
      );
    });

    it.each([
      ['a code', 'EMAIL_RETENTION_INCOMPLETE', 'EMAIL_RETENTION_INCOMPLETE'],
      ['any other text', 'cannot delete SENTINEL_FILE', 'JOB_FAILED'],
      ['a text that only looks like a code', 'SENTINEL_NAME_42', 'JOB_FAILED'],
    ])('a handler that fails with %s: pg-boss stores only a code', async (_name, message, code) => {
      isolated = await createMigratedHandle();
      bossService = new BossService(isolated.handle);
      await bossService.start();
      await isolated.handle.db.execute(
        sql`UPDATE pgboss.queue SET retry_limit = 0 WHERE name = ${QUEUES.EMAIL_RETENTION}`,
      );
      await bossService.workTick(QUEUES.EMAIL_RETENTION, () =>
        Promise.reject(Object.assign(new Error(message), { cause: new Error('SENTINEL_CAUSE') })),
      );
      await sendByHand(bossService);
      await vi.waitFor(
        async () => {
          const states = (await jobs(isolated!.handle)).map((job) => job.state).join();
          expectSafe(states === 'failed', 'the job must fail');
        },
        { timeout: 10_000, interval: 50 },
      );
      const [job] = await jobs(isolated.handle);
      expectSafe(job?.output?.message === code, 'wrong code');
      expectSafe(!JSON.stringify(job).includes('SENTINEL'), 'the original error must not be kept');
    });

    it('needs a started service', async () => {
      const svc = new BossService({} as DbHandle);
      const codes: string[] = [];
      for (const call of [
        () => svc.workTick(QUEUES.EMAIL_RETENTION, () => Promise.resolve()),
        () => svc.scheduleDaily(QUEUES.EMAIL_RETENTION, '0 2 * * *'),
      ]) {
        await call().catch((err: unknown) => {
          codes.push(err instanceof Error ? err.message : 'unknown');
        });
      }
      expectSafe(codes.join() === 'BOSS_NOT_STARTED,BOSS_NOT_STARTED', 'wrong errors');
    });

    // A stop request during any step of the start must keep the steps after it from running.
    it('a stop during each queue call of the start ends it there', async () => {
      const steps: string[] = [];
      let stopAt = 0;
      let svc: BossService;
      const step = (name: string) => (queue: string) => {
        steps.push(`${name}:${queue}`);
        if (steps.length === stopAt) {
          void svc.stop();
        }
        return Promise.resolve();
      };
      vi.spyOn(PgBoss.prototype, 'start').mockImplementation(function (this: PgBoss) {
        return Promise.resolve(this);
      });
      vi.spyOn(PgBoss.prototype, 'stop').mockResolvedValue(undefined);
      vi.spyOn(PgBoss.prototype, 'createQueue').mockImplementation(step('create'));
      vi.spyOn(PgBoss.prototype, 'updateQueue').mockImplementation(step('update'));
      const all = [
        'create:email.process.dead',
        'create:email.process',
        'update:email.process',
        'create:email.retention',
        'update:email.retention',
      ];
      for (stopAt = 1; stopAt <= all.length; stopAt += 1) {
        steps.length = 0;
        svc = new BossService({
          bossOptions: () => ({ connectionString: 'postgres://vpm:unused@127.0.0.1:1/vpm_unused' }),
        } as unknown as DbHandle);
        const outcome = await svc.start().then(
          () => 'started',
          (err: unknown) => (err instanceof Error ? err.message : 'unknown'),
        );
        await svc.stop();
        await flushAsync();
        expectSafe(outcome === 'BOSS_STOPPING', 'the start must end with BOSS_STOPPING');
        expectSafe(steps.join() === all.slice(0, stopAt).join(), 'no step may follow the stop');
      }
    });
  });

  it('B: logs pg-boss plain error objects using SQLSTATE and masks non-SQLSTATE / raw messages', async () => {
    const warn = vi.spyOn(ConsoleLogger.prototype, 'warn').mockImplementation(() => undefined);
    isolated = await createMigratedHandle();
    bossService = new BossService(isolated.handle);
    await bossService.start();

    const internalBoss = (bossService as unknown as { instance: PgBoss }).instance;
    const dbErr = new pg.DatabaseError('sensitive-connection-detail', 100, 'error');
    dbErr.code = '57P01';
    internalBoss.emit('error', dbErr);
    // pg-boss wraps DB errors into plain objects: { ...err, message, stack, queue, worker }
    internalBoss.emit('error', {
      severity: 'ERROR',
      code: '42501',
      message: 'permission-denied-secret-detail',
      queue: QUEUES.EMAIL_PROCESS,
      worker: 'worker-1',
    } as unknown as Error);
    internalBoss.emit('error', {
      code: 'EPIPE',
      message: 'write-epipe-secret-detail',
      queue: QUEUES.EMAIL_PROCESS,
    } as unknown as Error);

    const logged = warn.mock.calls.map((call) => call.map(String).join(' ')).join('\n');
    expectSafe(
      logged.includes('code=57P01') &&
        logged.includes('code=42501') &&
        logged.includes('code=UNKNOWN'),
      'pg-boss error listener must log 57P01, 42501 (plain object), and UNKNOWN (EPIPE)',
    );
    expectSafe(
      !logged.includes('sensitive-connection-detail') &&
        !logged.includes('permission-denied-secret-detail') &&
        !logged.includes('write-epipe-secret-detail') &&
        !logged.includes('EPIPE'),
      'pg-boss error listener must never log raw error messages or Node error codes',
    );
  });

  describe('C: BossService start/stop lifecycle matrix', () => {
    const fakeDbHandle = (): DbHandle =>
      ({
        bossOptions: () => ({ connectionString: 'postgres://vpm:unused@127.0.0.1:1/vpm_unused' }),
      }) as unknown as DbHandle;

    it('C-row1: stop() before start() is a no-op and subsequent start() throws BOSS_STOPPING', async () => {
      const startSpy = vi.spyOn(PgBoss.prototype, 'start');
      const stopSpy = vi.spyOn(PgBoss.prototype, 'stop');
      const svc = new BossService(fakeDbHandle());

      await svc.stop();
      expectSafe(startSpy.mock.calls.length === 0, 'PgBoss.start must not be called');
      expectSafe(stopSpy.mock.calls.length === 0, 'PgBoss.stop must not be called');

      let startErr: unknown;
      try {
        await svc.start();
      } catch (err) {
        startErr = err;
      }
      expectSafe(
        startErr instanceof Error && startErr.message === 'BOSS_STOPPING',
        'start() after stop() must reject with BOSS_STOPPING',
      );
    });

    it('C-row3a: stop() during PgBoss.start() stops the SAME instance and waits for it before resolving', async () => {
      const startEntered = createDeferred<void>();
      const startRelease = createDeferred<void>();
      const stopEntered = createDeferred<void>();
      const stopRelease = createDeferred<void>();

      const createQueueSpy = vi.spyOn(PgBoss.prototype, 'createQueue').mockResolvedValue(undefined);

      const startSpy = vi.spyOn(PgBoss.prototype, 'start').mockImplementation(async function (
        this: PgBoss,
      ) {
        startEntered.resolve();
        await startRelease.promise;
        return this;
      });
      const stopSpy = vi.spyOn(PgBoss.prototype, 'stop').mockImplementation(async () => {
        stopEntered.resolve();
        await stopRelease.promise;
      });

      const svc = new BossService(fakeDbHandle());
      const startP = svc.start();
      startP.catch(() => undefined);
      await startEntered.promise;

      // While starting, work/enqueueEmail must still throw BOSS_NOT_STARTED
      let notStartedErr: unknown;
      try {
        await svc.work(QUEUES.EMAIL_PROCESS, () => Promise.resolve());
      } catch (err) {
        notStartedErr = err;
      }
      expectSafe(
        notStartedErr instanceof Error && notStartedErr.message === 'BOSS_NOT_STARTED',
        'work() during start() must reject with BOSS_NOT_STARTED',
      );

      let stopSettled = false;
      const stopP = svc.stop().then(() => {
        stopSettled = true;
      });

      // PgBoss.start() is still pending here: stop() must not wait for it first.
      expectSafe(
        stopSpy.mock.calls.length === 1,
        'PgBoss.stop() must be called while PgBoss.start() is still pending',
      );
      await stopEntered.promise;
      expectSafe(
        stopSpy.mock.instances[0] === startSpy.mock.instances[0] &&
          startSpy.mock.instances[0] !== undefined,
        'stop() must run on the exact same PgBoss instance created by start()',
      );
      expectSafe(
        stopSpy.mock.calls[0]?.[0]?.graceful === false,
        'stop() during PgBoss.start() must use graceful: false',
      );

      startRelease.resolve();
      await flushAsync();
      expectSafe(!stopSettled, 'stop() must wait until PgBoss.stop() finishes');
      expectSafe(
        createQueueSpy.mock.calls.length === 0,
        'createQueue must not run after stop() was requested during PgBoss.start()',
      );

      stopRelease.resolve();
      await stopP;
      expectSafe(stopSettled, 'stop() must resolve once PgBoss.stop() completes');

      let startErr: unknown;
      try {
        await startP;
      } catch (err) {
        startErr = err;
      }
      expectSafe(
        startErr instanceof Error && startErr.message === 'BOSS_STOPPING',
        'in-flight start() aborted by stop() must reject with BOSS_STOPPING',
      );
    });

    it('C-row3b: error during PgBoss.start() stops same instance with graceful:false and rethrows', async () => {
      let stopOpts: unknown;
      const boom = new Error('START_BOOM');

      const startSpy = vi.spyOn(PgBoss.prototype, 'start').mockRejectedValue(boom);
      const stopSpy = vi.spyOn(PgBoss.prototype, 'stop').mockImplementation((opts?: unknown) => {
        stopOpts = opts;
        return Promise.resolve();
      });

      const svc = new BossService(fakeDbHandle());
      let caught: unknown;
      try {
        await svc.start();
      } catch (err) {
        caught = err;
      }

      expectSafe(caught === boom, 'start() must rethrow the original PgBoss.start() error');
      expectSafe(
        stopSpy.mock.instances[0] === startSpy.mock.instances[0] &&
          startSpy.mock.instances[0] !== undefined,
        'failed PgBoss.start() must stop the exact same PgBoss instance',
      );
      expectSafe(
        (stopOpts as { graceful?: unknown } | undefined)?.graceful === false,
        'failed PgBoss.start() must clean up with graceful: false',
      );
    });

    it('C-row4a: stop() during createQueue stops the SAME instance and waits before resolving', async () => {
      const queueEntered = createDeferred<void>();
      const queueRelease = createDeferred<void>();
      const stopEntered = createDeferred<void>();
      const stopRelease = createDeferred<void>();

      const startSpy = vi.spyOn(PgBoss.prototype, 'start').mockImplementation(function (
        this: PgBoss,
      ) {
        return Promise.resolve(this);
      });
      const createQueueSpy = vi
        .spyOn(PgBoss.prototype, 'createQueue')
        .mockImplementation(async () => {
          queueEntered.resolve();
          await queueRelease.promise;
        });
      const updateQueueSpy = vi.spyOn(PgBoss.prototype, 'updateQueue').mockResolvedValue(undefined);
      const stopSpy = vi.spyOn(PgBoss.prototype, 'stop').mockImplementation(async () => {
        stopEntered.resolve();
        await stopRelease.promise;
      });

      const svc = new BossService(fakeDbHandle());
      const startP = svc.start();
      startP.catch(() => undefined);
      await queueEntered.promise;

      let stopSettled = false;
      const stopP = svc.stop().then(() => {
        stopSettled = true;
      });

      // createQueue is still pending here: stop() must not wait for it first.
      expectSafe(
        stopSpy.mock.calls.length === 1,
        'PgBoss.stop() must be called while createQueue is still pending',
      );
      await stopEntered.promise;
      expectSafe(
        stopSpy.mock.instances[0] === startSpy.mock.instances[0] &&
          startSpy.mock.instances[0] !== undefined,
        'stop() during createQueue must stop the exact same PgBoss instance',
      );
      expectSafe(
        stopSpy.mock.calls[0]?.[0]?.graceful === false,
        'stop() during createQueue must use graceful: false',
      );

      stopRelease.resolve();
      await flushAsync();
      expectSafe(!stopSettled, 'stop() must wait until the in-flight createQueue settles');

      queueRelease.resolve();
      await stopP;
      expectSafe(stopSettled, 'stop() must resolve after PgBoss.stop() completes');
      expectSafe(
        createQueueSpy.mock.calls.length === 1 && updateQueueSpy.mock.calls.length === 0,
        'createQueue/updateQueue must not run after stop() was requested during createQueue',
      );
    });

    for (const phase of ['PgBoss.start()', 'createQueue'] as const) {
      for (const lateOutcome of ['resolves', 'rejects'] as const) {
        it(`C-hang: stop() is capped at 5s when ${phase} hangs, and stays stopped when it ${lateOutcome} late`, async () => {
          vi.useFakeTimers();
          const warn = vi
            .spyOn(ConsoleLogger.prototype, 'warn')
            .mockImplementation(() => undefined);
          const unhandled: unknown[] = [];
          const onUnhandled = (reason: unknown): void => {
            unhandled.push(reason);
          };
          process.on('unhandledRejection', onUnhandled);
          try {
            const entered = createDeferred<void>();
            const hung = createDeferred<void>();
            vi.spyOn(PgBoss.prototype, 'start').mockImplementation(async function (this: PgBoss) {
              if (phase === 'PgBoss.start()') {
                entered.resolve();
                await hung.promise;
              }
              return this;
            });
            const createQueueSpy = vi
              .spyOn(PgBoss.prototype, 'createQueue')
              .mockImplementation(async () => {
                entered.resolve();
                await hung.promise;
              });
            const updateQueueSpy = vi
              .spyOn(PgBoss.prototype, 'updateQueue')
              .mockResolvedValue(undefined);
            const stopSpy = vi.spyOn(PgBoss.prototype, 'stop').mockResolvedValue(undefined);

            const svc = new BossService(fakeDbHandle());
            let startOutcome: unknown = 'pending';
            svc.start().then(
              () => {
                startOutcome = 'started';
              },
              (err: unknown) => {
                startOutcome = err;
              },
            );
            await entered.promise;
            const createQueueCalls = createQueueSpy.mock.calls.length;

            let stopSettled = false;
            void svc.stop().then(() => {
              stopSettled = true;
            });
            expectSafe(
              stopSpy.mock.calls.length === 1,
              'PgBoss.stop() must be called while the startup operation is still hung',
            );

            await vi.advanceTimersByTimeAsync(4_999);
            expectSafe(!stopSettled, 'stop() must keep waiting for startup before 5_000ms');
            await vi.advanceTimersByTimeAsync(1);
            expectSafe(stopSettled, 'stop() must resolve at 5_000ms when startup hangs');
            expectSafe(vi.getTimerCount() === 0, 'stop() must clear its startup timer');
            expectSafe(
              startOutcome instanceof Error && startOutcome.message === 'BOSS_STOPPING',
              'start() interrupted by stop() must reject with BOSS_STOPPING even when hung',
            );
            expectSafe(
              warn.mock.calls.length === 1 &&
                String(warn.mock.calls[0]?.[0]).includes('code=BOSS_STARTUP_STOP_TIMEOUT'),
              'capped stop() must log exactly one line with BOSS_STARTUP_STOP_TIMEOUT',
            );

            if (lateOutcome === 'resolves') {
              hung.resolve();
            } else {
              hung.reject(new Error('LATE_STARTUP_ERROR'));
            }
            // A real macrotask is needed for Node to report unhandled rejections.
            vi.useRealTimers();
            await flushAsync();
            expectSafe(
              unhandled.length === 0,
              'late startup outcome must not cause unhandledRejection',
            );
            expectSafe(
              createQueueSpy.mock.calls.length === createQueueCalls &&
                updateQueueSpy.mock.calls.length === 0,
              'no queue call may follow a stop() request',
            );
            expectSafe(stopSpy.mock.calls.length === 1, 'PgBoss.stop() must only be called once');

            let workErr: unknown;
            try {
              await svc.work(QUEUES.EMAIL_PROCESS, () => Promise.resolve());
            } catch (err) {
              workErr = err;
            }
            expectSafe(
              workErr instanceof Error && workErr.message === 'BOSS_NOT_STARTED',
              'service must never become running after stop()',
            );
          } finally {
            process.off('unhandledRejection', onUnhandled);
          }
        });
      }
    }

    it('C-hang: PgBoss.stop() hanging or failing during startup is capped and logged by code only', async () => {
      vi.useFakeTimers();
      const warn = vi.spyOn(ConsoleLogger.prototype, 'warn').mockImplementation(() => undefined);
      vi.spyOn(PgBoss.prototype, 'start').mockImplementation(function (this: PgBoss) {
        return Promise.resolve(this);
      });
      const queue = createDeferred<void>();
      vi.spyOn(PgBoss.prototype, 'createQueue').mockImplementation(() => queue.promise);
      const pgBossStop = createDeferred<void>();
      const stopSpy = vi
        .spyOn(PgBoss.prototype, 'stop')
        .mockImplementation(() => pgBossStop.promise);

      // 1) startup settles but PgBoss.stop() never does -> still capped at 5s
      const hungSvc = new BossService(fakeDbHandle());
      hungSvc.start().catch(() => undefined);
      await vi.advanceTimersByTimeAsync(0);
      let hungSettled = false;
      void hungSvc.stop().then(() => {
        hungSettled = true;
      });
      queue.resolve();
      await vi.advanceTimersByTimeAsync(4_999);
      expectSafe(!hungSettled, 'stop() must wait for PgBoss.stop() before 5_000ms');
      await vi.advanceTimersByTimeAsync(1);
      expectSafe(hungSettled, 'stop() must resolve at 5_000ms when PgBoss.stop() hangs');

      // 2) PgBoss.stop() rejects -> stop() resolves, log has the SQLSTATE but not the message
      const queue2 = createDeferred<void>();
      vi.spyOn(PgBoss.prototype, 'createQueue').mockImplementation(() => queue2.promise);
      const stopErr = new pg.DatabaseError('sensitive-stop-detail', 100, 'error');
      stopErr.code = '57P01';
      stopSpy.mockRejectedValue(stopErr);
      const failingSvc = new BossService(fakeDbHandle());
      failingSvc.start().catch(() => undefined);
      await vi.advanceTimersByTimeAsync(0);
      let failingOutcome = 'pending';
      failingSvc.stop().then(
        () => {
          failingOutcome = 'resolved';
        },
        () => {
          failingOutcome = 'rejected';
        },
      );
      queue2.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expectSafe(
        failingOutcome === 'resolved',
        'failed PgBoss.stop() during startup must not block closing the DB',
      );
      expectSafe(vi.getTimerCount() === 0, 'stop() must clear its timer when it settles early');
      const logged = warn.mock.calls.map((call) => call.map(String).join(' ')).join('\n');
      expectSafe(
        logged.includes('code=57P01') && !logged.includes('sensitive-stop-detail'),
        'failed PgBoss.stop() must be logged by code only',
      );
    });

    it('C-real: stop() right after start() on a real pg-boss instance leaves nothing running', async () => {
      isolated = await createMigratedHandle();
      const svc = new BossService(isolated.handle);
      let startErr: unknown;
      const startP = svc.start().catch((err: unknown) => {
        startErr = err;
      });
      const instance = (svc as unknown as { instance: PgBoss }).instance;
      let stoppedEvents = 0;
      instance.on('stopped', () => {
        stoppedEvents += 1;
      });

      await svc.stop();
      await startP;
      expectSafe(
        startErr instanceof Error && startErr.message === 'BOSS_STOPPING',
        'interrupted start() must reject with BOSS_STOPPING on real pg-boss',
      );
      expectSafe(stoppedEvents === 1, 'real pg-boss instance must be stopped when stop() resolves');
    });

    it('C-row4b: error during createQueue stops same instance with graceful:false and rethrows', async () => {
      let stopOpts: unknown;
      const queueBoom = new Error('QUEUE_BOOM');

      const startSpy = vi.spyOn(PgBoss.prototype, 'start').mockImplementation(function (
        this: PgBoss,
      ) {
        return Promise.resolve(this);
      });
      vi.spyOn(PgBoss.prototype, 'createQueue').mockRejectedValue(queueBoom);
      const stopSpy = vi.spyOn(PgBoss.prototype, 'stop').mockImplementation((opts?: unknown) => {
        stopOpts = opts;
        return Promise.resolve();
      });

      const svc = new BossService(fakeDbHandle());
      let caught: unknown;
      try {
        await svc.start();
      } catch (err) {
        caught = err;
      }

      expectSafe(caught === queueBoom, 'start() must rethrow createQueue error');
      expectSafe(
        stopSpy.mock.instances[0] === startSpy.mock.instances[0] &&
          startSpy.mock.instances[0] !== undefined,
        'failed createQueue must stop the exact same PgBoss instance',
      );
      expectSafe(
        (stopOpts as { graceful?: unknown } | undefined)?.graceful === false,
        'failed createQueue must clean up with graceful: false',
      );
    });

    it('C-row6: concurrent and repeated stop() share one promise; start() while stopping/stopped throws BOSS_STOPPING', async () => {
      const stopEntered = createDeferred<void>();
      const stopRelease = createDeferred<void>();

      vi.spyOn(PgBoss.prototype, 'start').mockImplementation(function (this: PgBoss) {
        return Promise.resolve(this);
      });
      vi.spyOn(PgBoss.prototype, 'createQueue').mockResolvedValue(undefined);
      vi.spyOn(PgBoss.prototype, 'updateQueue').mockResolvedValue(undefined);
      const stopSpy = vi.spyOn(PgBoss.prototype, 'stop').mockImplementation(async () => {
        stopEntered.resolve();
        await stopRelease.promise;
      });

      const svc = new BossService(fakeDbHandle());
      await svc.start();

      const stopP1 = svc.stop();
      const stopP2 = svc.stop();
      expectSafe(stopP1 === stopP2, 'concurrent stop() calls must share the exact same promise');

      await stopEntered.promise;

      let startWhileStoppingErr: unknown;
      try {
        await svc.start();
      } catch (err) {
        startWhileStoppingErr = err;
      }
      expectSafe(
        startWhileStoppingErr instanceof Error && startWhileStoppingErr.message === 'BOSS_STOPPING',
        'start() while stopping must reject with BOSS_STOPPING',
      );

      stopRelease.resolve();
      await stopP1;

      const stopP3 = svc.stop();
      expectSafe(stopP3 === stopP1, 'stop() after stopped must return the same promise');
      expectSafe(stopSpy.mock.calls.length === 1, 'PgBoss.stop() must only be called once');

      let startAfterStoppedErr: unknown;
      try {
        await svc.start();
      } catch (err) {
        startAfterStoppedErr = err;
      }
      expectSafe(
        startAfterStoppedErr instanceof Error && startAfterStoppedErr.message === 'BOSS_STOPPING',
        'start() after stopped must reject with BOSS_STOPPING',
      );
    });
  });

  describe.skipIf(!HAS_POSTGRES)('F (PostgreSQL): application_name override', () => {
    it('pg-boss connects with application_name=vpm-worker-jobs even when DATABASE_URL sets application_name=x', async () => {
      isolated = await createMigratedHandle({ application_name: 'x' });
      bossService = new BossService(isolated.handle);
      await bossService.start();

      const admin = new pg.Client({ connectionString: process.env['TEST_DATABASE_URL']! });
      await admin.connect();
      try {
        await vi.waitFor(
          async () => {
            const res = await admin.query<{ application_name: string; count: number }>(
              `SELECT application_name, COUNT(*)::int AS count
               FROM pg_stat_activity
               WHERE datname = $1 AND pid <> pg_backend_pid()
               GROUP BY application_name`,
              [isolated!.dbName!],
            );
            const hasWorkerJobs = res.rows.some(
              (r) => r.application_name === 'vpm-worker-jobs' && r.count >= 1,
            );
            expectSafe(
              hasWorkerJobs,
              'pg_stat_activity must show pg-boss connection with application_name=vpm-worker-jobs',
            );
          },
          { timeout: 10_000, interval: 100 },
        );
      } finally {
        await admin.end();
      }
    });
  });
});
