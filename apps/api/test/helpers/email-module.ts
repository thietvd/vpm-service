import { Test, type TestingModule } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import { ENV, type Env } from '../../src/config/env.js';
import { APP_ROLE } from '../../src/db/app-grants.js';
import type { Db, DbHandle } from '../../src/db/client.js';
import { DB_HANDLE, DbModule } from '../../src/db/db.module.js';
import { JOB_QUEUE, type JobQueue } from '../../src/jobs/job-queue.js';
import { CoreModule } from '../../src/modules/m1-platform/core/core.module.js';
import { EmailModule } from '../../src/modules/m5-tickets/email/email.module.js';
import { EML_STORE, type EmlStore } from '../../src/storage/eml-store.js';

// The real-server build compiles this file, so it must not import `vitest` or anything outside
// `apps/api`.

/** Writes one `test_job` row through the `tx` it is given, so a job shares the fate of that `tx`. */
export class MemoryQueue implements JobQueue {
  readonly ids: number[] = [];
  error: Error | null = null;
  duringEnqueue: ((tx: Db) => Promise<unknown>) | null = null;

  constructor(private readonly baseDb: Db) {}

  async enqueueEmail(tx: Db, emailId: number): Promise<void> {
    if (tx === this.baseDb) {
      // On PGlite a write outside the open transaction would wait for it forever.
      throw new Error('enqueued outside the transaction');
    }
    await tx.execute(sql`INSERT INTO test_job (email_id) VALUES (${emailId})`);
    await this.duringEnqueue?.(tx);
    if (this.error) {
      throw this.error;
    }
    this.ids.push(emailId);
  }

  /** Nothing takes a job out of this queue, so it cannot tell a waiting job from a finished one. */
  enqueueEmailOnce(tx: Db, emailId: number): Promise<void> {
    return this.enqueueEmail(tx, emailId);
  }
}

/**
 * Creates the `test_job` table and the module. Both fakes are read on each call. `owner` is
 * `TestDb.owner`: the application may not create a table.
 */
export async function createEmailModule(
  db: Db,
  env: Env,
  fakes: { store: () => EmlStore; queue: () => JobQueue },
  owner: DbHandle | undefined,
): Promise<TestingModule> {
  const ownerDb = owner?.db ?? db;
  await ownerDb.execute(sql`CREATE TABLE test_job (email_id integer NOT NULL)`);
  if (ownerDb !== db) {
    await ownerDb.execute(
      sql`GRANT SELECT, INSERT, UPDATE, DELETE ON test_job TO ${sql.identifier(APP_ROLE)}`,
    );
  }
  const handle: DbHandle = {
    db,
    migrate: async () => {},
    close: async () => {},
    pendingMigrations: () => Promise.resolve(0),
    bossOptions: () => {
      throw new Error('bossOptions is not available on fakeHandle');
    },
    bossSenderOptions: () => {
      throw new Error('bossSenderOptions is not available on fakeHandle');
    },
  };
  return Test.createTestingModule({ imports: [DbModule, CoreModule, EmailModule] })
    .overrideProvider(ENV)
    .useValue(env)
    .overrideProvider(DB_HANDLE)
    .useValue(handle)
    .overrideProvider(EML_STORE)
    .useFactory({
      factory: (): EmlStore => ({
        put: (key, eml) => fakes.store().put(key, eml),
        get: (key, opts) => fakes.store().get(key, opts),
        delete: (key) => fakes.store().delete(key),
        listDirs: (prefix, signal) => fakes.store().listDirs(prefix, signal),
        listFiles: (prefix, opts) => fakes.store().listFiles(prefix, opts),
        modifiedAt: (key) => fakes.store().modifiedAt(key),
      }),
    })
    .overrideProvider(JOB_QUEUE)
    .useFactory({
      factory: (): JobQueue => ({
        enqueueEmail: (tx, id) => fakes.queue().enqueueEmail(tx, id),
        enqueueEmailOnce: (tx, id) => fakes.queue().enqueueEmailOnce(tx, id),
      }),
    })
    .compile();
}
