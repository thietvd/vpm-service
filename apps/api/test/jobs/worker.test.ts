import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Test } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterEach, describe, it, vi } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { createDeferred } from '../../../web/test/helpers/deferred.js';
import { ENV, loadEnv, resolveMigrationsDir } from '../../src/config/env.js';
import { createDb, type Db, type DbHandle } from '../../src/db/client.js';
import { DB, DB_HANDLE } from '../../src/db/db.module.js';
import { extractRows } from '../../src/db/pg-utils.js';
import { BossService } from '../../src/jobs/boss.service.js';
import { JOB_QUEUE, QUEUES, type JobQueue } from '../../src/jobs/job-queue.js';
import { WorkerModule } from '../../src/worker.module.js';
import { waitForMigrations } from '../../src/worker.js';
import { createIsolatedDb, type RawTestDb } from '../helpers/migration-db.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';

const UNREACHABLE_URL = 'postgres://vpm:unused@127.0.0.1:1/vpm_unused';

describe('Worker lifecycle & migrations (T02-04, T02-05, T02-07, T02-08)', () => {
  let rawDb: RawTestDb | undefined;
  let testApp: TestApp | undefined;

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    await testApp?.close();
    testApp = undefined;
    await rawDb?.cleanup();
    rawDb = undefined;
  });

  it('T02-04: waitForMigrations polls 2 -> 1 -> 0 in three checks and throws on timeout', async () => {
    vi.useFakeTimers();

    const seq = [2, 1, 0];
    let idx = 0;
    const pendingOk = vi.fn(() => Promise.resolve(seq[idx++] ?? 0));
    const waitOk = waitForMigrations({ pendingMigrations: pendingOk });

    await vi.advanceTimersByTimeAsync(2_000);
    await vi.advanceTimersByTimeAsync(2_000);
    await waitOk;
    expectSafe(pendingOk.mock.calls.length === 3, 'waitForMigrations must resolve after 3 checks');

    const pendingStuck = vi.fn(() => Promise.resolve(1));
    let caught: unknown;
    const waitFail = waitForMigrations({ pendingMigrations: pendingStuck }).catch(
      (err: unknown) => {
        caught = err;
      },
    );

    await vi.advanceTimersByTimeAsync(60_000);
    await waitFail;
    expectSafe(
      caught instanceof Error && caught.message === 'MIGRATIONS_PENDING_TIMEOUT',
      'waitForMigrations must throw MIGRATIONS_PENDING_TIMEOUT when still pending after timeout',
    );
    expectSafe(
      pendingStuck.mock.calls.length > 1,
      'waitForMigrations must poll multiple times before timing out',
    );
  });

  it('T02-05: pendingMigrations equals journal entries on empty DB and 0 after migrate()', async () => {
    const migrationsDir = resolveMigrationsDir();
    const journalRaw = await readFile(join(migrationsDir, 'meta', '_journal.json'), 'utf8');
    const journal = JSON.parse(journalRaw) as { entries: unknown[] };
    const totalEntries = journal.entries.length;
    expectSafe(totalEntries > 0, 'migration journal must contain entries');

    rawDb = await createIsolatedDb(migrationsDir);
    const before = await rawDb.handle.pendingMigrations();
    expectSafe(
      before === totalEntries,
      'pendingMigrations on empty DB must equal journal entries count',
    );

    await rawDb.handle.migrate();
    const after = await rawDb.handle.pendingMigrations();
    expectSafe(after === 0, 'pendingMigrations after migrate() must be 0');
  });

  it('T02-05 (extra): pendingMigrations rethrows non-42P01/3F000 database errors', async () => {
    const handle = await createDb({ kind: 'pglite' });
    await handle.close();

    let threw = false;
    try {
      await handle.pendingMigrations();
    } catch {
      threw = true;
    }
    expectSafe(threw, 'pendingMigrations must rethrow unexpected errors');
  });

  it('T02-07: shutdown waits for in-flight handler SELECT 1 before closing DB pool', async () => {
    const migrationsDir = resolveMigrationsDir();
    rawDb = await createIsolatedDb(migrationsDir);
    await rawDb.handle.migrate();

    const events: string[] = [];
    const handlerStarted = createDeferred<void>();
    const shutdownEntered = createDeferred<void>();

    const baseHandle = rawDb.handle;
    let dbClosed = false;
    const trackedHandle: DbHandle = {
      db: baseHandle.db,
      migrate: () => baseHandle.migrate(),
      pendingMigrations: () => baseHandle.pendingMigrations(),
      bossOptions: () => baseHandle.bossOptions(),
      close: async () => {
        events.push('db:close');
        dbClosed = true;
        await baseHandle.close();
        shutdownEntered.resolve();
      },
    };

    const env = loadEnv({ NODE_ENV: 'test', LOGIN_RATE_LIMIT_PER_MIN: '0' });
    const moduleRef = await Test.createTestingModule({
      imports: [WorkerModule],
    })
      .overrideProvider(ENV)
      .useValue(env)
      .overrideProvider(DB_HANDLE)
      .useValue(trackedHandle)
      .compile();

    const boss = moduleRef.get(BossService);
    const jobQueue = moduleRef.get<JobQueue>(JOB_QUEUE);
    expectSafe(jobQueue === boss, 'JOB_QUEUE token must resolve to BossService instance');

    await boss.start();

    const origStop = boss.stop.bind(boss);
    boss.stop = () => {
      shutdownEntered.resolve();
      return origStop();
    };

    const db = moduleRef.get<Db>(DB);
    let selectSucceeded = false;

    await boss.work(QUEUES.EMAIL_PROCESS, async () => {
      events.push('handler:start');
      handlerStarted.resolve();
      await shutdownEntered.promise;
      const res = await db.execute(sql`SELECT 1 AS ok`);
      const ok = Number(extractRows<{ ok?: unknown }>(res)[0]?.ok ?? 0);
      if (ok === 1) {
        selectSucceeded = true;
        events.push('handler:select-ok');
      }
      events.push('handler:end');
    });

    await db.transaction(async (tx) => {
      await boss.enqueueEmail(tx, 99);
    });

    await handlerStarted.promise;
    events.push('shutdown:start');
    await moduleRef.close();

    // Prevent afterEach from double-closing already closed handle cleanly.
    if (dbClosed) {
      const prevRawDb = rawDb;
      rawDb = {
        ...prevRawDb,
        cleanup: async () => {
          await prevRawDb.cleanup().catch(() => undefined);
        },
      };
    }

    expectSafe(selectSucceeded, 'handler SELECT 1 must succeed after shutdown starts');
    expectSafe(
      events.join(',') === 'handler:start,shutdown:start,handler:select-ok,handler:end,db:close',
      'handler must complete SELECT 1 and finish before DB pool closes',
    );
  });

  it('T02-08: [Hồi quy] AppModule starts without BossService and WorkerModule configures pool max=5', async () => {
    testApp = await createTestApp();

    let hasBoss = true;
    try {
      testApp.app.get(BossService, { strict: false });
    } catch {
      hasBoss = false;
    }
    expectSafe(!hasBoss, 'AppModule must not instantiate BossService');

    let hasJobQueue = true;
    try {
      testApp.app.get(JOB_QUEUE, { strict: false });
    } catch {
      hasJobQueue = false;
    }
    expectSafe(!hasJobQueue, 'AppModule must not register JOB_QUEUE');

    const workerEnv = loadEnv({
      NODE_ENV: 'test',
      DATABASE_URL: UNREACHABLE_URL,
      LOGIN_RATE_LIMIT_PER_MIN: '0',
    });
    const workerRef = await Test.createTestingModule({
      imports: [WorkerModule],
    })
      .overrideProvider(ENV)
      .useValue(workerEnv)
      .compile();

    try {
      const handle = workerRef.get<DbHandle>(DB_HANDLE);
      const pool = (handle.db as unknown as { $client: pg.Pool }).$client;
      expectSafe(pool.options.max === 5, 'DbModule.forWorker() must set pg pool max to 5');
    } finally {
      await workerRef.close();
    }
  });
});
