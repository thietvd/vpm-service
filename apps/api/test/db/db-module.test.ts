import { Test } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ENV, loadEnv } from '../../src/config/env.js';
import type { Db, DbHandle } from '../../src/db/client.js';
import { DB, DB_HANDLE, DbModule } from '../../src/db/db.module.js';
import { createAppRoleDb, HAS_POSTGRES, linesOf, type AppRoleDb } from '../helpers/app-role.js';

describe.skipIf(!HAS_POSTGRES)('DbModule nối bằng vai trò ứng dụng', { timeout: 60_000 }, () => {
  let testDb: AppRoleDb;

  beforeAll(async () => {
    testDb = await createAppRoleDb();
  }, 60_000);

  afterAll(async () => {
    await testDb?.cleanup();
  }, 60_000);

  // Only `ENV` is replaced: the address goes through the factory that the API and the worker use.
  it.each([
    ['API', () => DbModule],
    ['worker', () => DbModule.forWorker()],
  ])(
    'K3: %s: DB và DB_HANDLE cùng nối bằng vai trò ứng dụng, không tự nâng pg-boss',
    async (_name, load) => {
      const module = await Test.createTestingModule({ imports: [load()] })
        .overrideProvider(ENV)
        .useValue(loadEnv({ DATABASE_URL: testDb.appUrl, MIGRATE_ON_START: 'false' }))
        .compile();
      try {
        const handle = module.get<DbHandle>(DB_HANDLE, { strict: false });
        const currentUser = sql`SELECT current_user, current_database()`;
        const expected = await linesOf(
          testDb.owner.db,
          sql`SELECT ${testDb.role}::text, current_database()`,
        );
        expect(await linesOf(module.get<Db>(DB, { strict: false }), currentUser)).toEqual(expected);
        expect(await linesOf(handle.db, currentUser)).toEqual(expected);
        expect(handle.bossOptions().migrate).toBe(false);
      } finally {
        await module.close();
      }
    },
  );
});
