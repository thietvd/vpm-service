import { ConsoleLogger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { runCreateAdminCli } from '../../src/cli/create-admin.js';
import { ENV, loadEnv, type Env } from '../../src/config/env.js';
import { createDb, type DbHandle } from '../../src/db/client.js';
import { DB_HANDLE, DbModule } from '../../src/db/db.module.js';
import { MigrationsPendingError, prepareDb } from '../../src/db/prepare-db.js';

// The pool connects on the first query, so nothing here needs a server.
const UNREACHABLE_URL = 'postgres://vpm:unused@127.0.0.1:1/vpm_unused';

function fakeHandle(pending: number): {
  migrate: ReturnType<typeof vi.fn<() => Promise<void>>>;
  pendingMigrations: ReturnType<typeof vi.fn<() => Promise<number>>>;
} {
  return {
    migrate: vi.fn(() => Promise.resolve()),
    pendingMigrations: vi.fn(() => Promise.resolve(pending)),
  };
}

async function errorOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (err) {
    return err;
  }
  return undefined;
}

describe('T12-01: prepareDb', () => {
  it('true: chạy migration đúng một lần', async () => {
    const handle = fakeHandle(1);
    await prepareDb(handle, true);
    expect(handle.migrate.mock.calls.length).toBe(1);
  });

  it('false và không thiếu: không chạy migration', async () => {
    const handle = fakeHandle(0);
    await prepareDb(handle, false);
    expect(handle.pendingMigrations.mock.calls.length).toBe(1);
    expect(handle.migrate.mock.calls.length).toBe(0);
  });

  it('false và thiếu 1: ném MIGRATIONS_PENDING, không chạy migration', async () => {
    const handle = fakeHandle(1);
    const err = await errorOf(() => prepareDb(handle, false));
    expect(err).toBeInstanceOf(MigrationsPendingError);
    expect((err as Error).message).toBe('MIGRATIONS_PENDING');
    expect(handle.migrate.mock.calls.length).toBe(0);
  });

  it('false và không đọc được bảng migration: ném nguyên lỗi, không coi là thiếu 0', async () => {
    const denied = Object.assign(new Error('denied'), { code: '42501' });
    const handle = fakeHandle(0);
    handle.pendingMigrations.mockRejectedValue(denied);
    expect((await errorOf(() => prepareDb(handle, false))) === denied).toBe(true);
    expect(handle.migrate.mock.calls.length).toBe(0);
  });
});

describe('T12-01: nơi gọi prepareDb', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  function fullHandle(pending: number): DbHandle & ReturnType<typeof fakeHandle> {
    const unavailable = () => {
      throw new Error('not available');
    };
    return {
      ...fakeHandle(pending),
      db: {} as DbHandle['db'],
      close: () => Promise.resolve(),
      bossOptions: unavailable,
      bossSenderOptions: unavailable,
    };
  }

  /** Runs `main.ts` with a fake app, up to `listen` or the exit. */
  async function runMain(migrateOnStart: boolean, handle: DbHandle) {
    const listen = vi.fn(() => Promise.resolve());
    const env: Env = { ...loadEnv({ NODE_ENV: 'test' }), migrateOnStart };
    const app = {
      // By name: `resetModules` gives `main.ts` new symbols.
      get: (token: symbol) => (token.description === 'ENV' ? env : handle),
      useLogger: () => undefined,
      disable: () => undefined,
      set: () => undefined,
      use: () => undefined,
      useBodyParser: () => undefined,
      setGlobalPrefix: () => undefined,
      useGlobalFilters: () => undefined,
      useGlobalInterceptors: () => undefined,
      enableShutdownHooks: () => undefined,
      listen,
    };
    const create = vi
      .spyOn(NestFactory, 'create')
      .mockImplementation(() => Promise.resolve(app) as never);
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    const error = vi.spyOn(ConsoleLogger.prototype, 'error').mockImplementation(() => undefined);
    vi.spyOn(ConsoleLogger.prototype, 'log').mockImplementation(() => undefined);
    await import('../../src/main.js');
    await vi.waitFor(() =>
      expectSafe(
        listen.mock.calls.length + exit.mock.calls.length > 0,
        'main.ts phải nghe cổng hoặc thoát',
      ),
    );
    return {
      created: create.mock.calls.length,
      listens: listen.mock.calls.length,
      exits: exit.mock.calls.map(([code]) => code),
      pendingLogged: error.mock.calls.some(([value]) =>
        String(value instanceof Error ? value.message : value).includes('MIGRATIONS_PENDING'),
      ),
    };
  }

  it('main.ts: false và thiếu 1 thì thoát 1, không nghe cổng', async () => {
    const handle = fullHandle(1);
    expect(await runMain(false, handle)).toEqual({
      created: 1,
      listens: 0,
      exits: [1],
      pendingLogged: true,
    });
    expect(handle.migrate.mock.calls.length).toBe(0);
  });

  it('main.ts: true thì migrate một lần rồi nghe cổng', async () => {
    const handle = fullHandle(1);
    expect(await runMain(true, handle)).toEqual({
      created: 1,
      listens: 1,
      exits: [],
      pendingLogged: false,
    });
    expect(handle.migrate.mock.calls.length).toBe(1);
  });

  async function runCreateAdmin(migrateOnStart: string, handle: DbHandle) {
    let stdout = '';
    let stderr = '';
    const createAdmin = vi.fn(() =>
      Promise.resolve({ userId: 1, username: 'cli.t12', fullName: 'CLI T12', tempPassword: 'x' }),
    );
    const code = await runCreateAdminCli(
      ['--username', 'cli.t12', '--full-name', 'CLI T12'],
      { NODE_ENV: 'test', PGLITE_DIR: 'unused', MIGRATE_ON_START: migrateOnStart },
      {
        stdout: (s) => (stdout += s),
        stderr: (s) => (stderr += s),
        createDbFn: () => Promise.resolve(handle),
        createAdminFn: createAdmin,
      },
    );
    return { code, stderr, printed: stdout.length > 0, created: createAdmin.mock.calls.length };
  }

  it('create-admin: false và thiếu 1 thì in MIGRATIONS_PENDING, thoát 1, không tạo người dùng', async () => {
    const handle = fullHandle(1);
    expect(await runCreateAdmin('false', handle)).toEqual({
      code: 1,
      stderr: 'Error: MIGRATIONS_PENDING\n',
      printed: false,
      created: 0,
    });
    expect(handle.migrate.mock.calls.length).toBe(0);
  });

  it('create-admin: true thì migrate một lần rồi tạo người dùng', async () => {
    const handle = fullHandle(1);
    expect(await runCreateAdmin('true', handle)).toEqual({
      code: 0,
      stderr: '',
      printed: true,
      created: 1,
    });
    expect(handle.migrate.mock.calls.length).toBe(1);
  });
});

describe('bossMigrate', { timeout: 30_000 }, () => {
  it('bossOptions chỉ có migrate: false khi bossMigrate là false', async () => {
    for (const cfg of [{ kind: 'pg', url: UNREACHABLE_URL }, { kind: 'pglite' }] as const) {
      for (const [bossMigrate, expected] of [
        [undefined, undefined],
        [true, undefined],
        [false, false],
      ] as const) {
        const handle = await createDb(cfg, bossMigrate === undefined ? {} : { bossMigrate });
        try {
          const options = handle.bossOptions();
          expect([cfg.kind, bossMigrate, options.migrate, 'migrate' in options]).toEqual([
            cfg.kind,
            bossMigrate,
            expected,
            expected !== undefined,
          ]);
        } finally {
          await handle.close();
        }
      }
    }
  });

  it('DbModule và DbModule.forWorker truyền migrateOnStart cho pg-boss', async () => {
    for (const imported of [DbModule, DbModule.forWorker()]) {
      for (const migrateOnStart of [true, false]) {
        const env: Env = {
          ...loadEnv({ NODE_ENV: 'test', DATABASE_URL: UNREACHABLE_URL }),
          migrateOnStart,
        };
        const moduleRef = await Test.createTestingModule({ imports: [imported] })
          .overrideProvider(ENV)
          .useValue(env)
          .compile();
        try {
          const options = moduleRef.get<DbHandle>(DB_HANDLE).bossOptions();
          expect(options.migrate).toBe(migrateOnStart ? undefined : false);
        } finally {
          await moduleRef.close();
        }
      }
    }
  });
});
