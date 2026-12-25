import { randomUUID } from 'node:crypto';
import { ConsoleLogger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { PgBoss } from 'pg-boss';
import { afterAll, afterEach, beforeAll, describe, it, vi } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { createDeferred } from '../../../web/test/helpers/deferred.js';
import { createDb, type DbHandle } from '../../src/db/client.js';
import { extractRows } from '../../src/db/pg-utils.js';
import { BossService } from '../../src/jobs/boss.service.js';
import { QUEUES } from '../../src/jobs/job-queue.js';

interface IsolatedHandle {
  handle: DbHandle;
  cleanup(): Promise<void>;
}

async function createMigratedHandle(): Promise<IsolatedHandle> {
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
  const handle = await createDb({
    kind: 'pg',
    url: targetUrl.toString(),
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

describe('BossService (T02-01, T02-02, T02-03, T02-06)', () => {
  let isolated: IsolatedHandle | undefined;
  let bossService: BossService | undefined;

  afterEach(async () => {
    vi.restoreAllMocks();
    await bossService?.stop();
    bossService = undefined;
    await isolated?.cleanup();
    isolated = undefined;
  });

  it('T02-01: pg-boss starts on migrated DB, enqueues and delivers one job with { email_id }', async () => {
    isolated = await createMigratedHandle();
    bossService = new BossService(isolated.handle);
    await bossService.start();

    const received: Array<{ email_id: number }> = [];
    const done = createDeferred<void>();

    await bossService.work(QUEUES.EMAIL_PROCESS, (data) => {
      received.push(data);
      done.resolve();
      return Promise.resolve();
    });

    await isolated.handle.db.transaction(async (tx) => {
      await bossService!.enqueueEmail(tx, 42);
    });

    await done.promise;
    expectSafe(
      received.length === 1 && received[0]?.email_id === 42,
      'handler must receive { email_id: 42 } exactly once',
    );
  });

  describe('T02-02: transactional enqueueEmail', () => {
    let txIsolated: IsolatedHandle | undefined;
    let txBoss: BossService | undefined;

    beforeAll(async () => {
      txIsolated = await createMigratedHandle();
      txBoss = new BossService(txIsolated.handle);
      await txBoss.start();
    });

    afterAll(async () => {
      await txBoss?.stop();
      txBoss = undefined;
      await txIsolated?.cleanup();
      txIsolated = undefined;
    });

    it('T02-02: enqueueEmail rolls back with aborted tx and delivers once on committed tx', async () => {
      const received: number[] = [];
      const committedReceived = createDeferred<void>();

      await txBoss!.work(QUEUES.EMAIL_PROCESS, (data) => {
        received.push(data.email_id);
        if (data.email_id === 202) {
          committedReceived.resolve();
        }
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

      await committedReceived.promise;
      expectSafe(
        received.length === 1 && received[0] === 202,
        'handler must receive only the committed job { email_id: 202 }',
      );
    }, 5_000);
  });

  it('T02-03: always-failing handler moves job to email.process.dead preserving email_id', async () => {
    isolated = await createMigratedHandle();
    bossService = new BossService(isolated.handle);
    await bossService.start();

    await isolated.handle.db.execute(
      sql`UPDATE pgboss.queue SET retry_limit = 0 WHERE name = ${QUEUES.EMAIL_PROCESS}`,
    );

    const attempts: number[] = [];
    await bossService.work(QUEUES.EMAIL_PROCESS, (data) => {
      attempts.push(data.email_id);
      return Promise.reject(new Error('PROCESS_FAILED'));
    });

    await isolated.handle.db.transaction(async (tx) => {
      await bossService!.enqueueEmail(tx, 777);
    });

    await vi.waitFor(
      async () => {
        const failedRes = await isolated!.handle.db.execute(
          sql`SELECT state FROM pgboss.job WHERE name = ${QUEUES.EMAIL_PROCESS}`,
        );
        const states = extractRows<{ state?: unknown }>(failedRes).map((r) => r.state);
        expectSafe(states.includes('failed'), 'original email.process job must reach failed state');
      },
      { timeout: 5_000, interval: 50 },
    );

    const deadRes = await isolated.handle.db.execute(
      sql`SELECT data FROM pgboss.job WHERE name = ${QUEUES.EMAIL_PROCESS_DEAD}`,
    );
    const deadRows = extractRows<{ data?: unknown }>(deadRes);
    const deadData = deadRows[0]?.data as { email_id?: unknown } | undefined;
    expectSafe(
      deadRows.length === 1 && deadData?.email_id === 777,
      'failed job must be moved to email.process.dead with { email_id: 777 }',
    );
    expectSafe(attempts.length === 1, 'handler must be attempted once when retryLimit is 0');
  });

  it('T02-06: pre-existing email.process with retryLimit 1 is updated across two BossService starts', async () => {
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
    await firstBoss.stop();

    bossService = new BossService(isolated.handle);
    await bossService.start();

    const queueRes = await isolated.handle.db.execute(
      sql`SELECT retry_limit, retry_delay, retry_backoff, expire_seconds, dead_letter
          FROM pgboss.queue
          WHERE name = ${QUEUES.EMAIL_PROCESS}`,
    );
    const row = extractRows<{
      retry_limit?: unknown;
      retry_delay?: unknown;
      retry_backoff?: unknown;
      expire_seconds?: unknown;
      dead_letter?: unknown;
    }>(queueRes)[0];

    expectSafe(
      row?.retry_limit === 5 &&
        row?.retry_delay === 30 &&
        row?.retry_backoff === true &&
        row?.expire_seconds === 300 &&
        row?.dead_letter === QUEUES.EMAIL_PROCESS_DEAD,
      'email.process queue must be updated to retryLimit=5, retryDelay=30, retryBackoff=true, expireInSeconds=300, deadLetter=email.process.dead',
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

    const internalBoss = (bossService as unknown as { boss: PgBoss }).boss;
    await internalBoss.send(QUEUES.EMAIL_PROCESS, { wrong: true });

    await vi.waitFor(
      async () => {
        const res = await isolated!.handle.db.execute(
          sql`SELECT state, output FROM pgboss.job WHERE name = ${QUEUES.EMAIL_PROCESS}`,
        );
        const rows = extractRows<{ state?: unknown; output?: unknown }>(res);
        expectSafe(rows[0]?.state === 'failed', 'malformed job must fail');
      },
      { timeout: 5_000, interval: 50 },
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

  it('logs pg-boss error events using only sqlStateOf without crashing', async () => {
    const warn = vi.spyOn(ConsoleLogger.prototype, 'warn').mockImplementation(() => undefined);
    isolated = await createMigratedHandle();
    bossService = new BossService(isolated.handle);
    await bossService.start();

    const internalBoss = (bossService as unknown as { boss: PgBoss }).boss;
    const dbErr = new pg.DatabaseError('sensitive-connection-detail', 100, 'error');
    dbErr.code = '57P01';
    internalBoss.emit('error', dbErr);
    internalBoss.emit('error', new Error('raw-socket-detail'));

    const logged = warn.mock.calls.map((call) => call.map(String).join(' ')).join('\n');
    expectSafe(
      logged.includes('code=57P01') && logged.includes('code=UNKNOWN'),
      'pg-boss error listener must log SQLSTATE and UNKNOWN',
    );
    expectSafe(
      !logged.includes('sensitive-connection-detail') && !logged.includes('raw-socket-detail'),
      'pg-boss error listener must never log raw error messages',
    );
  });
});
