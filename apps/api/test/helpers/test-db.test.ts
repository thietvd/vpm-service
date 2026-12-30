import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrateDatabase } from '../../src/cli/migrate.js';
import { createDb, type Db, type DbHandle } from '../../src/db/client.js';
import { DB, DB_HANDLE } from '../../src/db/db.module.js';
import { accessListsOf, linesOf } from './app-role.js';
import { pgUrlOf } from './pg-url.js';
import { createTestApp } from './test-app.js';
import { createTestDb, type TestDb, withAdminClient } from './test-db.js';

const CURRENT_USER = sql`SELECT current_user`;

describe.skipIf(!process.env['TEST_APP_ROLE_URL'])(
  'CSDL kiểm thử nối bằng vai trò ứng dụng',
  { timeout: 60_000 },
  () => {
    let testDb: TestDb;

    beforeAll(async () => {
      testDb = await createTestDb();
    }, 60_000);

    afterAll(async () => {
      await testDb?.close();
    }, 60_000);

    it('db, handle và ứng dụng nối bằng vpm_app, owner nối bằng tài khoản khác', async () => {
      expect(await linesOf(testDb.db, CURRENT_USER)).toEqual(['vpm_app']);
      expect(await linesOf(testDb.handle!.db, CURRENT_USER)).toEqual(['vpm_app']);
      expect(await linesOf(testDb.owner!.db, CURRENT_USER)).not.toEqual(['vpm_app']);

      // The helper puts in `DB` and `DB_HANDLE` itself. For the real ones see `db-module.test.ts`.
      const opened = await createTestApp();
      try {
        expect(await linesOf(opened.db, CURRENT_USER)).toEqual(['vpm_app']);
        // What the services of the application get.
        const { app } = opened;
        expect(await linesOf(app.get<Db>(DB, { strict: false }), CURRENT_USER)).toEqual([
          'vpm_app',
        ]);
        const handle = app.get<DbHandle>(DB_HANDLE, { strict: false });
        expect(await linesOf(handle.db, CURRENT_USER)).toEqual(['vpm_app']);
      } finally {
        await opened.close();
      }
    });

    it('CSDL chép từ mẫu có đúng mọi quyền của CSDL chạy lệnh migrate thẳng', async () => {
      const adminUrl = process.env['TEST_DATABASE_URL']!;
      const name = `vpm_test_direct_${randomUUID().replace(/-/g, '')}`;
      const url = pgUrlOf(adminUrl, { database: name });
      await withAdminClient(adminUrl, async (client) => {
        await client.query(`CREATE DATABASE "${name}"`);
      });
      try {
        await migrateDatabase({ url });
        const direct = await createDb({ kind: 'pg', url });
        try {
          // The one line for the database itself starts with its name.
          const listsOf = async (db: TestDb['db']) => {
            const [current] = await linesOf(db, sql`SELECT current_database()`);
            const lines = await accessListsOf(db);
            // The index of a TOAST table has no rights, and its name holds a number of its own.
            return lines
              .filter((line) => !line.startsWith('relation pg_toast.'))
              .map((line) => line.replace(`database ${current!} `, 'database current '));
          };
          const wanted = await listsOf(direct.db);
          expect(wanted.filter((line) => line.startsWith('database current ')).length).toBe(1);
          expect(wanted.filter((line) => line.includes('vpm_app=')).length).toBeGreaterThan(50);
          expect(await listsOf(testDb.owner!.db)).toEqual(wanted);

          const settings = sql`
            SELECT setrole::regrole::text, setconfig::text FROM pg_db_role_setting
            WHERE setdatabase = (SELECT oid FROM pg_database WHERE datname = current_database())
          `;
          expect(await linesOf(testDb.owner!.db, settings)).toEqual(
            await linesOf(direct.db, settings),
          );
        } finally {
          await direct.close();
        }
      } finally {
        await withAdminClient(adminUrl, async (client) => {
          await client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
        });
      }
    });
  },
);

describe('Lượt chạy bằng vai trò ứng dụng ở ci.yml', () => {
  /** These two use the application role, and are left out for the reason given in `ci.yml`. */
  const LEFT_OUT_ON_PURPOSE = ['test/jobs/worker.test.ts', 'test/m1/login-timing.e2e.test.ts'];

  const workflow = readFileSync(
    path.resolve(import.meta.dirname, '../../../../.github/workflows/ci.yml'),
    'utf8',
  );

  it('K8: lượt có TEST_APP_ROLE_URL cũng có TEST_REQUIRE_APP_ROLE', () => {
    const lines = workflow.split(/\r?\n/).map((line) => line.trim());
    const isSet = (name: string) => (line: string) => line.startsWith(`${name}:`);
    expect(lines.filter(isSet('TEST_APP_ROLE_URL')).length).toBe(1);
    expect(lines.filter(isSet('TEST_REQUIRE_APP_ROLE'))).toEqual([`TEST_REQUIRE_APP_ROLE: '1'`]);
    // Next to each other, so in the environment of the same step.
    expect(lines.findIndex(isSet('TEST_REQUIRE_APP_ROLE'))).toBe(
      lines.findIndex(isSet('TEST_APP_ROLE_URL')) + 1,
    );
  });

  it('chỉ bỏ qua tệp không dùng CSDL của vai trò ứng dụng', () => {
    const excluded = [...workflow.matchAll(/--exclude '([^']+)'/g)].map((match) => match[1]!);
    expect(excluded).toEqual(expect.arrayContaining([...LEFT_OUT_ON_PURPOSE, 'test/db/**']));

    const root = path.resolve(import.meta.dirname, '../..');
    const files = readdirSync(path.join(root, 'test'), { recursive: true, encoding: 'utf8' })
      .map((file) => `test/${file.replaceAll('\\', '/')}`)
      .filter((file) => file.endsWith('.test.ts'));
    const wrong: string[] = [];
    for (const pattern of excluded) {
      const matched = files.filter((file) =>
        pattern.endsWith('/**') ? file.startsWith(pattern.slice(0, -2)) : file === pattern,
      );
      if (matched.length === 0) {
        wrong.push(`${pattern}: không có tệp nào`);
      }
      for (const file of matched) {
        const text = readFileSync(path.join(root, file), 'utf8');
        if (/\bcreateTest(Db|App)\b/.test(text) && !LEFT_OUT_ON_PURPOSE.includes(file)) {
          wrong.push(`${file}: dùng createTestDb hoặc createTestApp`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });
});
