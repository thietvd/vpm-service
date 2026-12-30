import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import {
  exitOnUncaughtError,
  migrateDatabase,
  MigrateError,
  runMigrateCli,
} from '../../src/cli/migrate.js';
import { AppRoleError } from '../../src/db/app-grants.js';

/** Stands for everything that must never be printed. */
const HIDDEN = 'an-khong-duoc-in';
const URL_WITH_HIDDEN = `postgres://vpm:${HIDDEN}@127.0.0.1:1/vpm`;

interface Fakes {
  calls: string[];
  /** The step that fails, with its error. */
  fail: Record<string, Error | undefined>;
  pending: number;
  /** Another command holds the lock. */
  busy: boolean;
  safeQueues: boolean;
  waitingBuilds: boolean;
  /** The step during which the connection ends. */
  lostAt: string | null;
  /** The step that gives the lock back and leaves the connection open. */
  unlockedAt: string | null;
  ended: AbortController;
  /** How a command of pg-boss ends, when it does not end well. */
  child: Record<string, { code: number | string | null } | undefined>;
  spawned: { file: string; args: string[]; options: Record<string, unknown> }[];
}

const newFakes = vi.hoisted(() => (): Fakes => ({
  calls: [],
  fail: {},
  pending: 0,
  busy: false,
  safeQueues: true,
  waitingBuilds: false,
  lostAt: null,
  unlockedAt: null,
  ended: new AbortController(),
  child: {},
  spawned: [],
}));
const fakes = vi.hoisted((): Fakes => newFakes());

function step(name: string): Promise<void> {
  fakes.calls.push(name);
  if (fakes.ended.signal.aborted && name !== 'close') {
    return Promise.reject(new Error(HIDDEN));
  }
  if (fakes.lostAt === name) {
    // As in `pg`: the statement fails, and only then the client reports the end.
    setImmediate(() => fakes.ended.abort());
    return Promise.reject(serverError('57P01'));
  }
  const err = fakes.fail[name];
  return err === undefined ? Promise.resolve() : Promise.reject(err);
}

vi.mock('node:child_process', () => ({
  execFile: (
    file: string,
    args: string[],
    options: Record<string, unknown>,
    done: (err: unknown, stdout: string, stderr: string) => void,
  ) => {
    const command = args[1]!;
    fakes.calls.push(`pg-boss ${command}`);
    fakes.spawned.push({ file, args, options });
    if (fakes.lostAt === `pg-boss ${command}`) {
      // The real one runs until it is done, unless the signal stops it.
      const signal = options['signal'] as AbortSignal | undefined;
      let stopped = false;
      signal?.addEventListener('abort', () => (stopped = true));
      fakes.ended.abort();
      done(
        stopped ? Object.assign(new Error(HIDDEN), { code: 'ABORT_ERR' }) : null,
        HIDDEN,
        HIDDEN,
      );
      return;
    }
    const end = fakes.child[command];
    done(end ? Object.assign(new Error(HIDDEN), end) : null, HIDDEN, HIDDEN);
  },
}));

vi.mock('../../src/db/migrate-connection.js', () => ({
  openMigrateConnection: () =>
    step('open').then(() =>
      fakes.busy
        ? null
        : {
            db: {},
            signal: fakes.ended.signal,
            holdsLock: () => {
              const previous = fakes.calls.at(-1)!;
              return step(`lock after ${previous}`).then(() => fakes.unlockedAt !== previous);
            },
            isLost: () => Promise.resolve(fakes.ended.signal.aborted || fakes.lostAt !== null),
            migrate: () => step('migrate'),
            pendingMigrations: () => step('pendingMigrations').then(() => fakes.pending),
            close: () => step('close'),
          },
    ),
}));

vi.mock('../../src/db/boss-checks.js', () => ({
  hasSafeQueueTables: () => step('hasSafeQueueTables').then(() => fakes.safeQueues),
  hasWaitingBuilds: () => step('hasWaitingBuilds').then(() => fakes.waitingBuilds),
}));

vi.mock('../../src/db/app-grants.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  assertAppRole: () => step('assertAppRole'),
  markNotReady: () => step('markNotReady'),
  applyAppGrants: async (_db: unknown, _role: unknown, beforeCommit?: () => Promise<void>) => {
    await step('applyAppGrants');
    await beforeCommit?.();
    fakes.calls.push('commit');
  },
}));

const ALL_STEPS = [
  'open',
  'assertAppRole',
  'markNotReady',
  'migrate',
  'lock after migrate',
  'hasSafeQueueTables',
  'lock after hasSafeQueueTables',
  'pg-boss migrate',
  'hasWaitingBuilds',
  'lock after hasWaitingBuilds',
  'pg-boss doctor',
  'applyAppGrants',
  'pendingMigrations',
  'lock after pendingMigrations',
  'commit',
];

/** What the command prints and returns, and the steps that it took. */
async function run(env: NodeJS.ProcessEnv = { DATABASE_URL: URL_WITH_HIDDEN }) {
  let stdout = '';
  let stderr = '';
  // Also what goes around the two functions below.
  let around = '';
  const spies = [process.stdout, process.stderr].map((stream) =>
    vi.spyOn(stream, 'write').mockImplementation((chunk) => {
      around += String(chunk);
      return true;
    }),
  );
  let code: number;
  try {
    code = await runMigrateCli(env, {
      stdout: (s) => (stdout += s),
      stderr: (s) => (stderr += s),
    });
  } finally {
    spies.forEach((spy) => spy.mockRestore());
  }
  expectSafe(around === '', 'không được ghi gì ngoài hai hàm in');
  expectSafe(!`${stdout}${stderr}`.includes(HIDDEN), 'đầu ra không được chứa phần phải giấu');
  return { code, stdout, stderr, calls: fakes.calls };
}

function failedAt(message: string, lastStep: string) {
  const calls = ALL_STEPS.slice(0, ALL_STEPS.indexOf(lastStep) + 1);
  return { code: 1, stdout: '', stderr: `${message}\n`, calls: [...calls, 'close'] };
}

function serverError(code: string): Error {
  return Object.assign(new Error(HIDDEN), { severity: 'ERROR', code });
}

describe('Lệnh migrate', () => {
  beforeEach(() => {
    Object.assign(fakes, newFakes());
  });

  it('chạy đủ sáu bước đúng thứ tự rồi in Database ready', async () => {
    expect(await run()).toEqual({
      code: 0,
      stdout: 'Database ready\n',
      stderr: '',
      calls: [...ALL_STEPS, 'close'],
    });
  });

  it('gọi pg-boss không qua shell, địa chỉ CSDL chỉ nằm trong môi trường của tiến trình con', async () => {
    await run();
    expect(fakes.spawned.length).toBe(2);
    for (const { file, args, options } of fakes.spawned) {
      expectSafe(file === process.execPath, 'phải chạy bằng chính Node đang chạy');
      expectSafe(args.length === 2, 'chỉ có đường dẫn và tên lệnh');
      expectSafe(
        args[0]!.replaceAll('\\', '/').endsWith('/pg-boss/dist/cli.js'),
        'phải gọi lệnh của gói pg-boss',
      );
      expectSafe(!args.join(' ').includes(HIDDEN), 'dòng lệnh không được có địa chỉ CSDL');
      expectSafe(options['shell'] === undefined, 'không được qua shell');
      const env = options['env'] as NodeJS.ProcessEnv;
      expect(Object.keys(env).sort()).toEqual(['PATH', 'PGBOSS_DATABASE_URL']);
      expectSafe(env['PGBOSS_DATABASE_URL'] === URL_WITH_HIDDEN, 'sai địa chỉ CSDL');
      expectSafe(env['PATH'] === process.env['PATH'], 'sai PATH');
    }
  });

  it.each([
    ['assertAppRole', 'ROLE'],
    ['markNotReady', 'ROLE'],
    ['migrate', 'MIGRATE'],
    ['hasSafeQueueTables', 'BOSS_MIGRATE'],
    ['hasWaitingBuilds', 'BOSS_DOCTOR'],
    ['applyAppGrants', 'GRANTS'],
    ['pendingMigrations', 'VERIFY'],
  ])('%s hỏng: dừng ngay, in %s và mã', async (name, label) => {
    const wrapped = new Error(HIDDEN, { cause: serverError('42P01') });
    for (const [err, code] of [
      [serverError('42501'), '42501'],
      [wrapped, '42P01'],
      [new AppRoleError('APP_ROLE_UNSAFE'), 'APP_ROLE_UNSAFE'],
      [new Error(HIDDEN), 'UNKNOWN'],
      [new Error(HIDDEN, { cause: new Error(HIDDEN) }), 'UNKNOWN'],
    ] as const) {
      fakes.calls = [];
      fakes.fail = { [name]: err };
      expect(await run()).toEqual(failedAt(`${label} ${code}`, name));
    }
  });

  it.each([
    [1, 'EXIT_1'],
    [7, 'EXIT_7'],
    [null, 'EXIT_SIGNAL'],
    ['ENOENT', 'EXIT_UNKNOWN'],
  ])('lệnh con thoát %s: migrate là %s, doctor là DRIFT', async (code, expected) => {
    fakes.child = { migrate: { code } };
    expect(await run()).toEqual(failedAt(`BOSS_MIGRATE ${expected}`, 'pg-boss migrate'));

    fakes.calls = [];
    fakes.child = { doctor: { code } };
    expect(await run()).toEqual(failedAt('BOSS_DOCTOR DRIFT', 'pg-boss doctor'));
  });

  it('còn migration chưa chạy ở bước cuối: VERIFY PENDING', async () => {
    fakes.pending = 1;
    expect(await run()).toEqual(failedAt('VERIFY PENDING', 'pendingMigrations'));
  });

  it('lệnh khác đang giữ khóa: ROLE BUSY, không làm bước nào', async () => {
    fakes.busy = true;
    expect(await run()).toEqual({ code: 1, stdout: '', stderr: 'ROLE BUSY\n', calls: ['open'] });
  });

  it('không mở được kết nối: ROLE và mã, không làm bước nào', async () => {
    fakes.fail = { open: serverError('28P01') };
    expect(await run()).toEqual({ code: 1, stdout: '', stderr: 'ROLE 28P01\n', calls: ['open'] });
  });

  it('phân vùng của hàng đợi không an toàn: chưa chạy lệnh con', async () => {
    fakes.safeQueues = false;
    expect(await run()).toEqual(failedAt('BOSS_MIGRATE QUEUE_UNSAFE', 'hasSafeQueueTables'));
  });

  it('còn chỉ mục chờ dựng: BOSS_DOCTOR BUILDING, không cấp quyền', async () => {
    fakes.waitingBuilds = true;
    expect(await run()).toEqual(failedAt('BOSS_DOCTOR BUILDING', 'hasWaitingBuilds'));
  });

  it.each([
    ['assertAppRole', 'ROLE'],
    ['markNotReady', 'ROLE'],
    ['migrate', 'MIGRATE'],
    ['lock after migrate', 'MIGRATE'],
    ['hasSafeQueueTables', 'BOSS_MIGRATE'],
    ['lock after hasSafeQueueTables', 'BOSS_MIGRATE'],
    ['pg-boss migrate', 'BOSS_MIGRATE'],
    ['hasWaitingBuilds', 'BOSS_DOCTOR'],
    ['lock after hasWaitingBuilds', 'BOSS_DOCTOR'],
    ['pg-boss doctor', 'BOSS_DOCTOR'],
    ['applyAppGrants', 'GRANTS'],
    ['pendingMigrations', 'VERIFY'],
    ['lock after pendingMigrations', 'VERIFY'],
  ])('mất kết nối giữ khóa ở %s: dừng ngay với %s LOCK_LOST', async (name, label) => {
    fakes.lostAt = name;
    expect(await run()).toEqual(failedAt(`${label} LOCK_LOST`, name));
  });

  it.each([
    ['migrate', 'MIGRATE'],
    ['hasSafeQueueTables', 'BOSS_MIGRATE'],
    ['hasWaitingBuilds', 'BOSS_DOCTOR'],
    ['pendingMigrations', 'VERIFY'],
  ])('kết nối còn, khóa mất ở %s: dừng ngay với %s LOCK_LOST', async (name, label) => {
    fakes.unlockedAt = name;
    expect(await run()).toEqual(failedAt(`${label} LOCK_LOST`, `lock after ${name}`));
  });

  it('đóng kết nối hỏng: không che kết quả, không in lỗi', async () => {
    fakes.fail = { close: new Error(HIDDEN) };
    expect((await run()).stdout).toBe('Database ready\n');
    fakes.calls = [];
    fakes.fail = { close: new Error(HIDDEN), migrate: serverError('42501') };
    expect(await run()).toEqual(failedAt('MIGRATE 42501', 'migrate'));
  });

  it('lỗi ném ra không giữ lỗi gốc', async () => {
    fakes.fail = { migrate: serverError('42501') };
    const err = await migrateDatabase({ url: URL_WITH_HIDDEN }).then(
      () => null,
      (reason: unknown) => reason,
    );
    expectSafe(err instanceof MigrateError, 'phải ném MigrateError');
    expectSafe((err as Error).cause === undefined, 'không được giữ lỗi gốc');
  });

  it('thiếu DATABASE_URL: in tên biến, thoát 1, không mở kết nối', async () => {
    for (const env of [{}, { DATABASE_URL: ' ' }, { APP_DATABASE_URL: URL_WITH_HIDDEN }]) {
      expect(await run(env)).toEqual({
        code: 1,
        stdout: '',
        stderr: 'Missing required environment variable: DATABASE_URL\n',
        calls: [],
      });
    }
  });

  it('lỗi lạ ngoài các bước: chỉ in UNKNOWN', async () => {
    let stderr = '';
    const code = await runMigrateCli(
      { DATABASE_URL: URL_WITH_HIDDEN },
      {
        stdout: () => undefined,
        stderr: (s) => (stderr += s),
        migrateFn: () => Promise.reject(new Error(HIDDEN)),
      },
    );
    expectSafe(code === 1 && stderr === 'UNKNOWN\n', 'chỉ được in UNKNOWN và thoát 1');
  });

  it('lỗi không ai bắt: chỉ in UNKNOWN rồi thoát 1', () => {
    let stderr = '';
    const exits: unknown[] = [];
    const proc = Object.assign(new EventEmitter(), {
      stderr: { write: (s: string) => (stderr += s) },
      exit: (code: unknown) => exits.push(code),
    });
    exitOnUncaughtError(proc as unknown as NodeJS.Process);
    proc.emit('uncaughtException', new Error(HIDDEN));
    expectSafe(stderr === 'UNKNOWN\n', 'chỉ được in UNKNOWN');
    expect(exits).toEqual([1]);
  });
});
