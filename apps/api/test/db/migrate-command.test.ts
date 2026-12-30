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
  /** How a command of pg-boss ends, when it does not end well. */
  child: Record<string, { code: number | string | null } | undefined>;
  spawned: { file: string; args: string[]; options: Record<string, unknown> }[];
}

const fakes = vi.hoisted((): Fakes => ({
  calls: [],
  fail: {},
  pending: 0,
  child: {},
  spawned: [],
}));

function step(name: string): Promise<void> {
  fakes.calls.push(name);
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
    const end = fakes.child[command];
    done(end ? Object.assign(new Error(HIDDEN), end) : null, HIDDEN, HIDDEN);
  },
}));

vi.mock('../../src/db/client.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createDb: () =>
    Promise.resolve({
      db: {},
      migrate: () => step('migrate'),
      pendingMigrations: () => step('pendingMigrations').then(() => fakes.pending),
      close: () => step('close'),
    }),
}));

vi.mock('../../src/db/app-grants.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  assertAppRole: () => step('assertAppRole'),
  markNotReady: () => step('markNotReady'),
  applyAppGrants: () => step('applyAppGrants'),
}));

const ALL_STEPS = [
  'assertAppRole',
  'markNotReady',
  'migrate',
  'pg-boss migrate',
  'pg-boss doctor',
  'applyAppGrants',
  'pendingMigrations',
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
    fakes.calls = [];
    fakes.fail = {};
    fakes.pending = 0;
    fakes.child = {};
    fakes.spawned = [];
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
