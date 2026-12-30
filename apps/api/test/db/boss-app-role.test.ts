import { ConsoleLogger, type INestApplicationContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import { getRollbackPlans, PgBoss } from 'pg-boss';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { migrateDatabase } from '../../src/cli/migrate.js';
import { AppLogger } from '../../src/common/mask-pii.js';
import { ENV, loadEnv } from '../../src/config/env.js';
import { sqlStateOf } from '../../src/db/client.js';
import { BossService } from '../../src/jobs/boss.service.js';
import { JobSenderService } from '../../src/jobs/job-sender.service.js';
import { EmailProcessService } from '../../src/modules/m5-tickets/email/email-process.service.js';
import { EML_STORE } from '../../src/storage/eml-store.js';
import { bootstrapWorker } from '../../src/worker.js';
import { WorkerModule } from '../../src/worker.module.js';
import { createAppRoleDb, HAS_POSTGRES, linesOf, type AppRoleDb } from '../helpers/app-role.js';
import { MemoryEmlStore } from '../helpers/memory-eml-store.js';

const WAIT = { timeout: 30_000, interval: 100 } as const;

const BOSS_VERSION = sql`SELECT version FROM pgboss.version`;
const HAS_BOSS_SCHEMA = sql`SELECT to_regnamespace('pgboss') IS NOT NULL AS present`;

describe.skipIf(!HAS_POSTGRES)('pg-boss nối bằng vai trò ứng dụng', { timeout: 90_000 }, () => {
  let testDb: AppRoleDb;

  beforeAll(async () => {
    testDb = await createAppRoleDb();
    await migrateDatabase({ url: testDb.ownerUrl, appRole: testDb.role });
  }, 60_000);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await testDb?.cleanup();
  }, 60_000);

  it('T12-08: worker thật khởi động, nhận thư do API và worker gửi, giữ lịch, không có lỗi quyền', async () => {
    const warn = vi.spyOn(ConsoleLogger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(ConsoleLogger.prototype, 'log').mockImplementation(() => undefined);
    const error = vi.spyOn(ConsoleLogger.prototype, 'error').mockImplementation(() => undefined);
    const received: number[] = [];
    vi.spyOn(EmailProcessService.prototype, 'process').mockImplementation((emailId) => {
      received.push(emailId);
      return Promise.resolve(true);
    });

    const api = await testDb.openApp({ bossMigrate: false });
    const sender = new JobSenderService(api);
    let worker: INestApplicationContext | null = null;
    try {
      worker = await bootstrapWorker({
        logger: new AppLogger('T12', { write: () => undefined }),
        createContext: () =>
          Test.createTestingModule({ imports: [WorkerModule] })
            .overrideProvider(ENV)
            .useValue(
              loadEnv({
                NODE_ENV: 'test',
                DATABASE_URL: testDb.appUrl,
                MIGRATE_ON_START: 'false',
              }),
            )
            .overrideProvider(EML_STORE)
            .useValue(new MemoryEmlStore())
            .compile(),
      });
      if (worker === null) {
        throw new Error('worker phải khởi động được');
      }
      const boss = worker.get(BossService);

      await api.db.transaction((tx) => boss.enqueueEmail(tx, 11));
      await sender.ensureStarted();
      await api.db.transaction((tx) => sender.enqueueEmail(tx, 12));
      await vi.waitFor(async () => {
        expect(
          await linesOf(
            api.db,
            sql`SELECT data->>'email_id' AS id, state::text FROM pgboss.job WHERE name = 'email.process'`,
          ),
        ).toEqual(['11 completed', '12 completed']);
      }, WAIT);
      expect(received.sort()).toEqual([11, 12]);
      expect(await linesOf(api.db, sql`SELECT name, cron FROM pgboss.schedule`)).toEqual([
        'email.retention 0 2 * * *',
      ]);
    } finally {
      await sender.onModuleDestroy();
      await worker?.close();
    }
    expect(warn.mock.calls.length + error.mock.calls.length).toBe(0);
  });

  it('T12-08: pg-boss tự gửi theo lịch và tự dọn việc cũ, không có lỗi quyền', async () => {
    const handle = await testDb.openApp({ bossMigrate: false });
    const boss = new PgBoss({
      ...handle.bossOptions(),
      // The shortest times, so that every upkeep of pg-boss runs within the test.
      superviseIntervalSeconds: 1,
      maintenanceIntervalSeconds: 1,
      monitorIntervalSeconds: 1,
      reindexIntervalSeconds: 1,
      cronMonitorIntervalSeconds: 1,
      clockMonitorIntervalSeconds: 1,
    });
    const errors: string[] = [];
    boss.on('error', (err) => errors.push(sqlStateOf(err)));
    const delivered: string[] = [];
    await boss.start();
    try {
      await boss.createQueue('t12.tick', { deleteAfterSeconds: 1 });
      await boss.work('t12.tick', { pollingIntervalSeconds: 0.5 }, (jobs) => {
        delivered.push(...jobs.map((job) => JSON.stringify(job.data)));
        return Promise.resolve();
      });
      await boss.schedule('t12.tick', '* * * * *', { from: 'cron' });
      // A new schedule waits for the next full minute. This makes the last one due.
      await testDb.owner.db.execute(
        sql`UPDATE pgboss.schedule SET sent_on = sent_on - interval '2 minutes' WHERE name = 't12.tick'`,
      );
      await vi.waitFor(() => expect(delivered[0]).toBe('{"from":"cron"}'), WAIT);
      await boss.unschedule('t12.tick');

      const id = await boss.send('t12.tick', { from: 'send' });
      await vi.waitFor(() => expect(delivered).toContain('{"from":"send"}'), WAIT);
      await vi.waitFor(async () => {
        expect(
          await linesOf(
            handle.db,
            sql`SELECT count(*)::int FROM pgboss.job WHERE id = ${id}::uuid`,
          ),
        ).toEqual(['0']);
      }, WAIT);
      await boss.supervise();
    } finally {
      await boss.stop({ graceful: true, timeout: 5_000 });
    }
    expect(errors).toEqual([]);
  });
});

// The owner may do everything, so only `bossMigrate: false` can stop these two.
describe.skipIf(!HAS_POSTGRES)('bossMigrate: false với chủ CSDL', { timeout: 90_000 }, () => {
  let testDb: AppRoleDb;

  beforeEach(async () => {
    testDb = await createAppRoleDb();
  }, 60_000);

  afterEach(async () => {
    vi.restoreAllMocks();
    await testDb?.cleanup();
  }, 60_000);

  async function startWorkerQueue(): Promise<string> {
    const service = new BossService(await testDb.openOwner({ bossMigrate: false }));
    try {
      await service.start();
      return 'started';
    } catch (err) {
      return (err as Error).message;
    } finally {
      await service.stop();
    }
  }

  it('T12-09: chưa có pgboss thì dừng, không tạo schema', async () => {
    expect(await startWorkerQueue()).toBe('pg-boss is not installed');
    expect(await linesOf(testDb.owner.db, HAS_BOSS_SCHEMA)).toEqual(['false']);
  });

  it('T12-09: pgboss ở phiên bản 48 thì dừng, không tự nâng', async () => {
    const { db } = testDb.owner;
    await migrateDatabase({ url: testDb.ownerUrl, appRole: testDb.role });
    await db.execute(sql.raw(getRollbackPlans('pgboss', 49)));
    expect(await linesOf(db, BOSS_VERSION)).toEqual(['48']);
    expect(await startWorkerQueue()).toBe('pg-boss database requires migrations');
    expect(await linesOf(db, BOSS_VERSION)).toEqual(['48']);
  });
});
