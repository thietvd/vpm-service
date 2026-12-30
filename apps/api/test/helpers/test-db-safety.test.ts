import { createHash, createHmac } from 'node:crypto';
import net, { type AddressInfo } from 'node:net';
import { inspect } from 'node:util';
import pg from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { createDeferred } from '../../../web/test/helpers/deferred.js';
import { migrateDatabase, runMigrateCli } from '../../src/cli/migrate.js';
import { HelperError, runEveryStep } from './helper-error.js';
import { assertConnectedAs, createAppRoleDb } from './app-role.js';
import setup from './app-template.js';
import { scramVerifier } from './scram.js';
import {
  APP_TEMPLATE_VARIABLE,
  createTestDb,
  newTemplateName,
  withAdminClient,
} from './test-db.js';

/** Stands for everything that must never be printed. */
const HIDDEN = 'an-khong-duoc-in';
const WRONG_URLS = [
  HIDDEN,
  `postgres://vpm:${HIDDEN}@[bad/vpm`,
  `postgres://vpm:${HIDDEN}@127.0.0.1:99999/vpm`,
  `https://vpm:${HIDDEN}@127.0.0.1/vpm`,
  `postgres://vpm:x@127.0.0.1/vpm?sslnegotiation=${HIDDEN}`,
];
const NOT_A_URL = 'The address of the test server is not a PostgreSQL URL';

async function errorOf(run: () => Promise<unknown>): Promise<Error> {
  const result = await run().then(
    () => null,
    (err: unknown) => err,
  );
  expectSafe(result instanceof Error, 'phải ném lỗi');
  return result as Error;
}

/** Everything that Vitest could print of an error: hidden fields and the causes too. */
function expectNothingHidden(err: Error): void {
  const text = inspect(err, { depth: null, showHidden: true });
  expectSafe(!text.includes(HIDDEN), 'lỗi không được chứa phần phải giấu');
}

/** An error of the server, of which only the code may be left. */
function expectOnlyCode(err: Error, code: string): void {
  expectNothingHidden(err);
  expect(Object.getOwnPropertyNames(err).sort()).toEqual(['code', 'message', 'severity', 'stack']);
  expect(err).toMatchObject({
    message: `A step of the test database failed (code=${code})`,
    severity: 'ERROR',
    code,
  });
}

function message(type: string, ...parts: (string | Buffer)[]): Buffer {
  const body = Buffer.concat(parts.map((part) => Buffer.from(part)));
  const head = Buffer.alloc(5);
  head.write(type);
  head.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
}

const READY = message('Z', 'I');
const errorAnswer = (code: string) =>
  message('E', `SERROR\0VERROR\0C${code}\0M${HIDDEN}\0D${HIDDEN}\0\0`);

interface FakeServer {
  url: string;
  connections: number;
  statements: string[];
  /** Those of them that did not fail. */
  succeeded: string[];
  /** The password that each account has logged in with. */
  passwords: Map<string, string>;
}

const closers: (() => Promise<void>)[] = [];

/**
 * Speaks as much of the protocol of PostgreSQL as the helpers need, and keeps what it is sent.
 * `answer` gives the SQLSTATE with which a statement fails; `''` is the login.
 */
async function startServer(
  answer: (statement: string) => string | null = () => null,
  userOf: (account: string) => string = (account) => account,
): Promise<FakeServer> {
  const state: FakeServer = {
    url: '',
    connections: 0,
    statements: [],
    succeeded: [],
    passwords: new Map(),
  };
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    state.connections += 1;
    sockets.add(socket);
    socket.on('error', () => undefined);
    let input = Buffer.alloc(0);
    let account: string | null = null;
    let parsed = '';

    const reply = (statement: string) => {
      state.statements.push(statement);
      const code = answer(statement);
      if (code !== null) {
        socket.write(Buffer.concat([errorAnswer(code), READY]));
        return;
      }
      state.succeeded.push(statement);
      const name = Buffer.from(userOf(account!));
      const size = Buffer.alloc(6);
      size.writeInt16BE(1);
      size.writeInt32BE(name.length, 2);
      // One column of type `text`, as for `SELECT current_user AS name`.
      const column = Buffer.from('000000000000000000190000ffffffff0000', 'hex');
      const row = statement.startsWith('SELECT current_user')
        ? [message('T', Buffer.from([0, 1]), 'name\0', column), message('D', size, name)]
        : [];
      socket.write(Buffer.concat([...row, message('C', 'OK\0'), READY]));
    };

    socket.on('data', (chunk) => {
      input = Buffer.concat([input, chunk]);
      for (;;) {
        // The first message has no type.
        const start = account === null ? 0 : 1;
        if (input.length < start + 4 || input.length < start + input.readInt32BE(start)) {
          return;
        }
        const end = start + input.readInt32BE(start);
        const type = start === 0 ? 'startup' : String.fromCharCode(input[0]!);
        const body = input.subarray(start + 4, end);
        input = input.subarray(end);
        if (type === 'startup') {
          const fields = body.subarray(4).toString().split('\0');
          account = fields[fields.indexOf('user') + 1]!;
          socket.write(message('R', Buffer.from([0, 0, 0, 3])));
        } else if (type === 'p') {
          state.passwords.set(account!, body.subarray(0, -1).toString());
          const code = answer('');
          if (code !== null) {
            // Not closed here: on Windows the client can then miss the answer.
            socket.write(errorAnswer(code));
          } else {
            socket.write(Buffer.concat([message('R', Buffer.alloc(4)), READY]));
          }
        } else if (type === 'Q') {
          reply(body.subarray(0, -1).toString());
        } else if (type === 'P') {
          parsed = body.toString().split('\0')[1]!;
        } else if (type === 'S') {
          reply(parsed);
        } else if (type === 'X') {
          socket.end();
        }
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closers.push(async () => {
    sockets.forEach((socket) => socket.destroy());
    await new Promise((resolve) => server.close(resolve));
  });
  const { port } = server.address() as AddressInfo;
  state.url = `postgres://admin:${HIDDEN}@127.0.0.1:${port}/postgres`;
  return state;
}

/** What the helpers create and must drop again. The name stands in the first group. */
const CREATES = {
  database: /^CREATE DATABASE "([^"]+)"/,
  appRole: /^CREATE ROLE "(vpm_app_test_[^"]+)"/,
  ownerRole: /^CREATE ROLE "(vpm_owner_test_[^"]+)"/,
};

const isDrop = (statement: string) => statement.startsWith('DROP');

type Target = keyof typeof CREATES;

/** Every `DROP` that the server got: of what it has created, in this order, each once. */
function expectDrops(server: FakeServer, ...targets: Target[]): void {
  const expected = targets.map((target) => {
    const names = server.succeeded.flatMap((text) => CREATES[target].exec(text)?.[1] ?? []);
    expectSafe(names.length === 1, 'mỗi thứ phải được tạo thành công đúng một lần');
    return target === 'database'
      ? `DROP DATABASE IF EXISTS "${names[0]}" WITH (FORCE)`
      : `DROP ROLE IF EXISTS "${names[0]}"`;
  });
  expectSafe(
    JSON.stringify(server.statements.filter(isDrop)) === JSON.stringify(expected),
    'phải xóa đúng thứ đã tạo, đúng thứ tự, mỗi thứ một lần',
  );
}

function setEnv(values: {
  database?: string;
  appRole?: string;
  template?: string;
  required?: string;
}): void {
  vi.stubEnv('TEST_DATABASE_URL', values.database);
  vi.stubEnv('TEST_APP_ROLE_URL', values.appRole);
  vi.stubEnv(APP_TEMPLATE_VARIABLE, values.template);
  vi.stubEnv('TEST_REQUIRE_APP_ROLE', values.required);
}

/** An error as the server, the driver or Drizzle gives it: what must be hidden is everywhere in it. */
function serverError(code: string): Error {
  const cause = Object.assign(new Error(HIDDEN), { severity: 'ERROR', code, detail: HIDDEN });
  return Object.assign(new Error(HIDDEN, { cause }), { query: HIDDEN, params: [HIDDEN] });
}

/** Whose connections a pool holds, by the account in its address. */
type PoolName = 'owner' | 'app';

/**
 * From here every pool still closes, and those with a function here then end as it does. Returns the
 * pools in the order in which they were closed, one line for each call, which also tells when a
 * `DROP` came before it. `vi.restoreAllMocks()` ends it.
 */
function watchPoolEnd(
  server: FakeServer,
  ends: Partial<Record<PoolName, () => Promise<void>>>,
): string[] {
  const closed: string[] = [];
  const prototype: { end: (this: pg.Pool) => Promise<void> } = pg.Pool.prototype;
  const { end } = prototype;
  vi.spyOn(prototype, 'end').mockImplementation(function (this: pg.Pool) {
    const account = new URL(this.options.connectionString!).username;
    const name = account.startsWith('vpm_app') ? 'app' : 'owner';
    closed.push(server.statements.some(isDrop) ? `${name} sau DROP` : name);
    const ended = end.call(this);
    return ends[name]?.() ?? ended;
  });
  return closed;
}

const rejectWith = (code: string) => () => Promise.reject(serverError(code));
const throwWith = (code: string) => (): Promise<never> => {
  throw serverError(code);
};

/** Which pool fails to close and how, whether the server refuses to drop, and the code that is left. */
const BROKEN_CLOSES: [
  string,
  { pools: Parameters<typeof watchPoolEnd>[1]; isDropBroken?: true; code: string },
][] = [
  ['chỉ pool chủ', { pools: { owner: rejectWith('08006') }, code: '08006' }],
  ['chỉ pool ứng dụng', { pools: { app: rejectWith('08003') }, code: '08003' }],
  [
    'cả hai pool',
    { pools: { owner: rejectWith('08006'), app: rejectWith('08003') }, code: '08006' },
  ],
  ['pool chủ ném đồng bộ', { pools: { owner: throwWith('08006') }, code: '08006' }],
  ['pool ứng dụng ném đồng bộ', { pools: { app: throwWith('08003') }, code: '08003' }],
  [
    'cả hai pool và câu DROP',
    {
      pools: { owner: rejectWith('08006'), app: rejectWith('08003') },
      isDropBroken: true,
      code: '08006',
    },
  ],
];

/** In place of `createDb`, for the cases that set it. */
const fakeDb = vi.hoisted((): { create: (() => Promise<unknown>) | null } => ({ create: null }));
vi.mock('../../src/db/client.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/db/client.js')>();
  const createDb = (...args: Parameters<typeof real.createDb>) =>
    fakeDb.create === null ? real.createDb(...args) : fakeDb.create();
  return { ...real, createDb };
});

afterEach(async () => {
  fakeDb.create = null;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await Promise.all(closers.splice(0).map((close) => close()));
});

describe('K1: lỗi của helper không lộ địa chỉ hay mật khẩu', () => {
  it('TEST_DATABASE_URL sai: mọi helper chỉ ném câu cố định', async () => {
    for (const database of WRONG_URLS) {
      setEnv({ database, appRole: 'postgres://a:b@127.0.0.1:1/x', template: newTemplateName() });
      for (const run of [createTestDb, createAppRoleDb, setup]) {
        const err = await errorOf(run);
        expectNothingHidden(err);
        expect(err.message).toBe(NOT_A_URL);
      }
    }
  });

  it('TEST_APP_ROLE_URL sai: câu cố định, chưa nối tới máy chủ', async () => {
    const server = await startServer();
    for (const appRole of WRONG_URLS) {
      setEnv({ database: server.url, appRole, template: newTemplateName() });
      const err = await errorOf(createTestDb);
      expectNothingHidden(err);
      expect(err.message).toBe(NOT_A_URL);
    }
    expect(server.connections).toBe(0);
  });

  it('DATABASE_URL sai: lệnh migrate chỉ in và ném tên bước với mã', async () => {
    // `pg` reads the other two as the name of a server, and would look for it.
    for (const url of [...WRONG_URLS.slice(1, 3), WRONG_URLS.at(-1)!]) {
      const err = await errorOf(() => migrateDatabase({ url }));
      expectNothingHidden(err);
      expectSafe(/^ROLE [A-Z0-9_]+$/.test(err.message), 'lỗi chỉ được có tên bước và mã');
      let output = '';
      const print = (chunk: string) => (output += chunk);
      const code = await runMigrateCli({ DATABASE_URL: url }, { stdout: print, stderr: print });
      expectSafe(code === 1 && output === `${err.message}\n`, 'chỉ được in tên bước và mã');
    }
  });

  it('máy chủ từ chối đăng nhập: chỉ giữ SQLSTATE của lỗi', async () => {
    const server = await startServer((statement) => (statement === '' ? '28P01' : null));
    setEnv({ database: server.url });
    for (const run of [createTestDb, () => withAdminClient(server.url, () => Promise.resolve())]) {
      const err = await errorOf(run);
      expectNothingHidden(err);
      expect(err.message).toBe('Cannot connect to the test server (code=28P01)');
      expect(Object.getOwnPropertyNames(err).sort()).toEqual(['message', 'stack']);
    }
    const err = await errorOf(createAppRoleDb);
    expectNothingHidden(err);
    expect(err.message).toBe('Cannot create the roles and the database of the test');
  });

  it('câu quản trị và hàm truyền vào hỏng: chỉ giữ SQLSTATE của lỗi', async () => {
    const server = await startServer((statement) => (statement === 'SELECT 1' ? '42501' : null));
    const run = () =>
      withAdminClient(server.url, async (client) => {
        await client.query('SELECT 1');
      });
    expectOnlyCode(await errorOf(run), '42501');

    // As Drizzle does it: the error of the server is in `cause`.
    const cause = Object.assign(new Error(HIDDEN), { severity: 'ERROR', code: '42P01' });
    const wrapped = Object.assign(new Error(HIDDEN, { cause }), { query: HIDDEN });
    for (const [err, code] of [
      [wrapped, '42P01'],
      [new Error(HIDDEN), 'UNKNOWN'],
      [HIDDEN, 'UNKNOWN'],
    ] as const) {
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
      const fail = () => withAdminClient(server.url, () => Promise.reject(err));
      expectOnlyCode(await errorOf(fail), code);
    }
  });

  it('câu cố định của helper thì giữ nguyên', async () => {
    const server = await startServer();
    const fixed = new HelperError('A fixed sentence');
    expect(await errorOf(() => withAdminClient(server.url, () => Promise.reject(fixed)))).toBe(
      fixed,
    );
  });

  it('createTestDb: tạo CSDL hỏng thì chỉ giữ SQLSTATE của lỗi', async () => {
    const server = await startServer((statement) =>
      statement.startsWith('CREATE DATABASE') ? '42P04' : null,
    );
    setEnv({ database: server.url });
    expectOnlyCode(await errorOf(createTestDb), '42P04');
    expectDrops(server);
  });

  it('createTestDb: dọn dẹp hỏng thì chỉ giữ SQLSTATE của lỗi', async () => {
    const server = await startServer((statement) =>
      statement.startsWith('DROP') ? '55006' : null,
    );
    setEnv({ database: server.url, appRole: server.url, template: newTemplateName() });
    const testDb = await createTestDb();
    expectOnlyCode(await errorOf(() => testDb.close()), '55006');
    expectDrops(server, 'database');
  });

  it('createTestDb: lỗi dọn dẹp không che lỗi đầu', async () => {
    const server = await startServer((statement) =>
      statement.startsWith('DROP')
        ? 'XX000'
        : statement === '' || statement.startsWith('CREATE DATABASE')
          ? null
          : 'P0001',
    );
    setEnv({ database: server.url });
    // The step that fails is the migration.
    expectOnlyCode(await errorOf(createTestDb), 'P0001');
    expectDrops(server, 'database');
  });

  it('H3: runEveryStep: bước đầu ném đồng bộ, bước hai bị từ chối: chạy đủ ba bước, chỉ giữ lỗi đầu', async () => {
    const called: number[] = [];
    const step = (number: number, run: () => Promise<unknown>) => () => {
      called.push(number);
      return run();
    };
    const run = () =>
      runEveryStep(
        step(1, throwWith('08006')),
        step(2, rejectWith('55006')),
        step(3, () => Promise.resolve()),
      );
    expectOnlyCode(await errorOf(run), '08006');
    expect(called).toEqual([1, 2, 3]);
  });

  it.each(BROKEN_CLOSES)(
    'G6: createTestDb trên PostgreSQL, %s đóng hỏng: đóng đủ hai pool, vẫn xóa CSDL, chỉ giữ lỗi đầu',
    async (_name, { pools, isDropBroken, code }) => {
      const server = await startServer((statement) =>
        isDropBroken && statement.startsWith('DROP') ? '55006' : null,
      );
      const appRole = server.url.replace('//admin:', '//vpm_app:');
      setEnv({ database: server.url, appRole, template: newTemplateName() });
      const testDb = await createTestDb();
      const closed = watchPoolEnd(server, pools);
      expectOnlyCode(await errorOf(() => testDb.close()), code);
      expect(closed).toEqual(['owner', 'app']);
      expectDrops(server, 'database');
    },
  );

  it.each(BROKEN_CLOSES)(
    'G6: cleanup của createAppRoleDb, %s đóng hỏng: đóng đủ hai pool, vẫn xóa CSDL và vai trò, chỉ giữ lỗi đầu',
    async (_name, { pools, isDropBroken, code }) => {
      const server = await startServer((statement) =>
        isDropBroken && statement.startsWith('DROP') ? '55006' : null,
      );
      setEnv({ database: server.url });
      const testDb = await createAppRoleDb();
      await testDb.openApp();
      const closed = watchPoolEnd(server, pools);
      expectOnlyCode(await errorOf(() => testDb.cleanup()), code);
      expect(closed).toEqual(['owner', 'app']);
      // The roles go after the database, on the same connection.
      if (isDropBroken) {
        expectDrops(server, 'database');
      } else {
        expectDrops(server, 'database', 'appRole', 'ownerRole');
      }
    },
  );

  describe.each(['app', 'owner'] as const)(
    'J2: chỉ còn pool %s chưa đóng xong thì chưa xóa gì',
    (last) => {
      it.each<[string, () => Promise<() => Promise<void>>, Target[]]>([
        [
          'createTestDb',
          async () => {
            const testDb = await createTestDb();
            return () => testDb.close();
          },
          ['database'],
        ],
        [
          'cleanup của createAppRoleDb',
          async () => {
            const testDb = await createAppRoleDb();
            await testDb.openApp();
            return () => testDb.cleanup();
          },
          ['database', 'appRole', 'ownerRole'],
        ],
      ])('%s', async (_name, open, targets) => {
        const server = await startServer();
        const appRole = server.url.replace('//admin:', '//vpm_app:');
        setEnv({ database: server.url, appRole, template: newTemplateName() });
        const close = await open();
        const [owner, app] = [createDeferred<void>(), createDeferred<void>()];
        const closed = watchPoolEnd(server, { owner: () => owner.promise, app: () => app.promise });
        /** By then the server also has what was sent before this. */
        const roundTrip = () => withAdminClient(server.url, (client) => client.query('SELECT 1'));

        const running = close();
        await roundTrip();
        expectDrops(server);
        const pools = { owner, app };
        pools[last === 'app' ? 'owner' : 'app'].resolve();
        await roundTrip();
        expectDrops(server);
        pools[last].resolve();
        await running;
        expect(closed).toEqual(['owner', 'app']);
        expectDrops(server, ...targets);
      });
    },
  );

  it.each<[string, RegExp, string, Target[]]>([
    ['tạo vai trò chủ', /^CREATE ROLE "vpm_owner_test_/, '42710', []],
    ['tạo vai trò ứng dụng', /^CREATE ROLE "vpm_app_test_/, '42710', ['ownerRole']],
    ['tạo CSDL', /^CREATE DATABASE/, '42P04', ['appRole', 'ownerRole']],
    ['bước sau khi tạo đủ', /^SELECT current_user/, '57P01', ['database', 'appRole', 'ownerRole']],
  ])(
    'J1: createAppRoleDb hỏng ở %s: chỉ xóa thứ lần này đã tạo được',
    async (_name, broken, code, targets) => {
      const server = await startServer((statement) => (broken.test(statement) ? code : null));
      setEnv({ database: server.url });
      expect((await errorOf(createAppRoleDb)).message).toBe(
        'Cannot create the roles and the database of the test',
      );
      expectDrops(server, ...targets);
    },
  );

  it.each<[string, RegExp, string, Target[]]>([
    ['tạo CSDL', /^CREATE DATABASE/, 'CREATE 42P04', []],
    ['bước migrate', /^(?!CREATE DATABASE|DROP|$)/, 'MIGRATE_DATABASE ROLE 42P04', ['database']],
  ])(
    'J1: CSDL mẫu hỏng ở %s: chỉ xóa CSDL lần này đã tạo được',
    async (_name, broken, failure, targets) => {
      const server = await startServer((statement) => (broken.test(statement) ? '42P04' : null));
      setEnv({ database: server.url, appRole: server.url });
      expect((await errorOf(setup)).message).toBe(
        `Cannot prepare the template database: ${failure}`,
      );
      expectDrops(server, ...targets);
    },
  );

  it('G6: createTestDb trên PGlite: hỏng lúc tạo, lúc migrate, lúc đóng thì chỉ giữ SQLSTATE', async () => {
    setEnv({});
    for (const step of ['create', 'migrate', 'close'] as const) {
      const closed: string[] = [];
      const fail = (name: string) => () => {
        closed.push(name);
        return name === step ? Promise.reject(serverError('XX000')) : Promise.resolve();
      };
      fakeDb.create = () =>
        fail('create')().then(() => ({ db: {}, migrate: fail('migrate'), close: fail('close') }));
      const run = async () => (await createTestDb()).close();
      expectOnlyCode(await errorOf(run), 'XX000');
      expect(closed).toEqual(
        {
          create: ['create'],
          migrate: ['create', 'migrate', 'close'],
          close: ['create', 'migrate', 'close'],
        }[step],
      );
    }
  });

  it.each([
    ['migrate hỏng', () => rejectWith('XX000')(), createTestDb],
    ['gọi close', () => Promise.resolve(), async () => (await createTestDb()).close()],
  ])(
    'I2: createTestDb trên PGlite, %s: chưa đóng xong thì chưa trả về',
    async (_name, migrate, run) => {
      setEnv({});
      const closing = createDeferred<void>();
      let closes = 0;
      const close = () => {
        closes += 1;
        return closing.promise;
      };
      fakeDb.create = () => Promise.resolve({ db: {}, migrate, close });
      let isDone = false;
      const running = run()
        .catch(() => undefined)
        .finally(() => (isDone = true));
      // All that is ready to run has run after this.
      await new Promise((resolve) => setImmediate(resolve));
      expect([closes, isDone]).toEqual([1, false]);
      closing.resolve();
      await running;
      expect([closes, isDone]).toEqual([1, true]);
    },
  );

  it('H3: createTestDb trên PGlite: migrate hỏng rồi đóng ném đồng bộ thì vẫn là lỗi đầu', async () => {
    setEnv({});
    let closes = 0;
    const close = () => {
      closes += 1;
      return throwWith('08006')();
    };
    fakeDb.create = () => Promise.resolve({ db: {}, migrate: rejectWith('XX000'), close });
    expectOnlyCode(await errorOf(createTestDb), 'XX000');
    expect(closes).toBe(1);
  });

  it('createAppRoleDb: tạo hỏng và dọn cũng hỏng thì vẫn là câu cố định', async () => {
    const server = await startServer((statement) =>
      /^(DROP|CREATE DATABASE)/.test(statement) ? 'XX000' : null,
    );
    setEnv({ database: server.url });
    const err = await errorOf(createAppRoleDb);
    expectNothingHidden(err);
    expect(err.message).toBe('Cannot create the roles and the database of the test');
    // The database was not created. The first `DROP` fails, and the next one is not sent.
    expectDrops(server, 'appRole');
  });

  it('nối nhầm tài khoản thì dừng: assertConnectedAs, và từng kết nối của createAppRoleDb', async () => {
    const client = { query: () => Promise.resolve({ rows: [{ name: HIDDEN }] }) };
    const asClient = client as unknown as Parameters<typeof assertConnectedAs>[0];
    const err = await errorOf(() => assertConnectedAs(asClient, 'vpm_app'));
    expectNothingHidden(err);
    expect(err.message).toBe('The test is connected as another account');
    await assertConnectedAs(asClient, HIDDEN);

    for (const wrong of ['vpm_owner_test_', 'vpm_app_test_']) {
      const server = await startServer(undefined, (account) =>
        account.startsWith(wrong) ? 'admin' : account,
      );
      setEnv({ database: server.url });
      expect((await errorOf(createAppRoleDb)).message).toBe(
        'Cannot create the roles and the database of the test',
      );
      expectDrops(server, 'database', 'appRole', 'ownerRole');
    }
  });
});

describe('K2: mật khẩu của vai trò thử', () => {
  it('scramVerifier khớp ví dụ của RFC 7677', () => {
    const salt = Buffer.from('W22ZaJ0SNY7soEsUEjb6gQ==', 'base64');
    const parts = /^SCRAM-SHA-256\$4096:([^$]+)\$([^:]+):(.+)$/.exec(
      scramVerifier('pencil', salt),
    )!;
    expect(parts[1]).toBe('W22ZaJ0SNY7soEsUEjb6gQ==');
    const storedKey = Buffer.from(parts[2]!, 'base64');
    const serverKey = Buffer.from(parts[3]!, 'base64');

    // The exchange printed in the RFC. The server proves itself with one key, the client with the other.
    const nonce = 'rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0';
    const exchange = `n=user,r=rOprNGfwEbeRWgbNEkqO,r=${nonce},s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096,c=biws,r=${nonce}`;
    expect(createHmac('sha256', serverKey).update(exchange).digest('base64')).toBe(
      '6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4=',
    );
    const proof = Buffer.from('dHzbZapWIk4jUhN+Ute9ytag9zjfMHgsqmmiz7AndVQ=', 'base64');
    const signature = createHmac('sha256', storedKey).update(exchange).digest();
    const clientKey = proof.map((byte, index) => byte ^ signature[index]!);
    expect(createHash('sha256').update(clientKey).digest('base64')).toBe(parts[2]);
  });

  it('không câu lệnh nào chứa mật khẩu, mật khẩu đăng nhập khớp với chuỗi đã gửi', async () => {
    const server = await startServer();
    setEnv({ database: server.url });
    const testDb = await createAppRoleDb();
    await testDb.cleanup();

    for (const role of [testDb.ownerRole, testDb.role]) {
      const password = server.passwords.get(role) ?? '';
      expectSafe(
        /^[0-9a-f]{36}$/.test(password),
        'vai trò phải đăng nhập bằng mật khẩu ngẫu nhiên',
      );
      expectSafe(
        server.statements.every((text) => !text.includes(password)),
        'không câu lệnh nào được chứa mật khẩu',
      );
      const created = server.statements.filter((text) => text.startsWith(`CREATE ROLE "${role}" `));
      expect(created.length).toBe(1);
      const verifier = / PASSWORD '([^']+)'$/.exec(created[0]!)?.[1] ?? '';
      const salt = Buffer.from(
        /^SCRAM-SHA-256\$4096:([^$]+)\$/.exec(verifier)?.[1] ?? '',
        'base64',
      );
      expectSafe(salt.length === 16, 'phải có muối 16 byte');
      expectSafe(scramVerifier(password, salt) === verifier, 'chuỗi đã gửi phải khớp mật khẩu');
    }
    expect([...server.passwords.keys()].sort()).toEqual(
      ['admin', testDb.role, testDb.ownerRole].sort(),
    );
  });
});

describe('K3: tên CSDL mẫu', () => {
  it('sai dạng thì từ chối, chưa nối tới máy chủ', async () => {
    const server = await startServer();
    const good = newTemplateName();
    for (const template of [
      'postgres',
      good.toUpperCase(),
      good.slice(0, -1),
      `${good}0`,
      `x${good}`,
      `${good}\n`,
      `${good.slice(0, -1)}g`,
      `${good}" OWNER "postgres`,
    ]) {
      setEnv({ database: server.url, appRole: server.url, template });
      expect((await errorOf(createTestDb)).message).toBe(
        'The name of the template database is not one of app-template.ts',
      );
    }
    expect(server.connections).toBe(0);
  });

  it('đúng dạng thì chép từ đúng mẫu đó', async () => {
    const server = await startServer();
    const template = newTemplateName();
    setEnv({ database: server.url, appRole: server.url, template });
    await (await createTestDb()).close();
    const created = server.statements.filter((text) => text.startsWith('CREATE'));
    expect(created.length).toBe(1);
    expect(created[0]).toMatch(
      new RegExp(`^CREATE DATABASE "vpm_test_[0-9a-f]{32}" TEMPLATE "${template}"$`),
    );
  });
});

describe('K8: TEST_REQUIRE_APP_ROLE', () => {
  it('bắt buộc mà thiếu TEST_APP_ROLE_URL thì global setup ném lỗi', async () => {
    for (const appRole of [undefined, '']) {
      setEnv({ required: '1', ...(appRole === undefined ? {} : { appRole }) });
      expect((await errorOf(setup)).message).toBe('TEST_REQUIRE_APP_ROLE needs TEST_APP_ROLE_URL');
    }
  });

  it('không có biến nào thì global setup không làm gì', async () => {
    setEnv({});
    expect(await setup()).toBe(undefined);
  });
});
