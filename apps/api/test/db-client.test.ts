import { isDeepStrictEqual } from 'node:util';
import { ConsoleLogger } from '@nestjs/common';
import pg from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../web/e2e/helpers-core.js';
import { createDb, sqlStateOf, type DbHandle } from '../src/db/client.js';

// Pool is created lazily: no connection is opened until the first query, so these tests
// need no PostgreSQL server. Port 1 makes any accidental connection attempt fail fast.
const UNREACHABLE_URL = 'postgres://vpm:unused@127.0.0.1:1/vpm_unused';

/** Everything the job sender sets itself, as parameters of the URL. */
const LIMITS = [
  'application_name=from-url',
  'statement_timeout=30000',
  'query%5Ftimeout=30000',
  'connect_timeout=30',
  'connectionTimeoutMillis=30000',
  'options=-c%20statement_timeout%3D30000',
].join('&');

function poolOf(handle: DbHandle): pg.Pool {
  return (handle.db as unknown as { $client: pg.Pool }).$client;
}

function doesNotThrow(fn: () => unknown): boolean {
  try {
    fn();
    return true;
  } catch {
    return false;
  }
}

describe('createDb (pg) pool error handling', { timeout: 30_000 }, () => {
  let handle: DbHandle | undefined;

  afterEach(async () => {
    vi.restoreAllMocks();
    await handle?.close();
    handle = undefined;
  }, 30_000);

  it('handles idle-client errors emitted by the pool instead of crashing the process', async () => {
    const warn = vi.spyOn(ConsoleLogger.prototype, 'warn').mockImplementation(() => undefined);
    handle = await createDb({ kind: 'pg', url: UNREACHABLE_URL });
    const pool = poolOf(handle);

    expect(pool.listenerCount('error')).toBeGreaterThan(0);

    const err = new pg.DatabaseError(
      'terminating connection due to administrator command secret-detail',
      116,
      'error',
    );
    err.code = '57P01';
    // Without a listener, EventEmitter#emit('error') throws (and crashes the process in production).
    expect(doesNotThrow(() => pool.emit('error', err))).toBe(true);

    expect(warn.mock.calls.length).toBe(1);
    const logged = warn.mock.calls.map((call) => call.map(String).join(' ')).join('\n');
    expect(logged.includes('57P01')).toBe(true);
    // Only the SQLSTATE code is logged, never the driver message or connection details.
    expect(logged.includes('secret-detail')).toBe(false);
    expect(logged.includes('unused')).toBe(false);
  });

  it('handles client errors across checkouts without duplicating the idle listener', async () => {
    const warn = vi.spyOn(ConsoleLogger.prototype, 'warn').mockImplementation(() => undefined);
    handle = await createDb({ kind: 'pg', url: UNREACHABLE_URL });
    const pool = poolOf(handle);
    const client = new pg.Client({ connectionString: UNREACHABLE_URL });
    const serverError = new pg.DatabaseError('secret-detail', 116, 'error');
    serverError.code = '57P01';
    const socketError = Object.assign(new Error('secret-detail'), { code: 'EPERM' });

    // pg-pool emits connect once but acquire on every checkout, including reuse.
    pool.emit('connect', client);
    pool.emit('acquire', client);
    expect(doesNotThrow(() => client.emit('error', serverError))).toBe(true);
    pool.emit('release', undefined, client);
    expect(client.listenerCount('error')).toBe(0);
    pool.emit('acquire', client);
    expect(doesNotThrow(() => client.emit('error', socketError))).toBe(true);

    expect(warn.mock.calls.length).toBe(2);
    const firstCall = warn.mock.calls[0];
    const secondCall = warn.mock.calls[1];
    expect(
      firstCall?.length === 1 &&
        typeof firstCall[0] === 'string' &&
        firstCall[0].includes('code=57P01'),
    ).toBe(true);
    expect(
      secondCall?.length === 1 &&
        typeof secondCall[0] === 'string' &&
        secondCall[0].includes('code=UNKNOWN'),
    ).toBe(true);
    const logged = warn.mock.calls.map((call) => call.map(String).join(' ')).join('\n');
    expect(/secret-detail|EPERM|unused/.test(logged)).toBe(false);
  });

  it('logs UNKNOWN when the pool error has no SQLSTATE code', async () => {
    const warn = vi.spyOn(ConsoleLogger.prototype, 'warn').mockImplementation(() => undefined);
    handle = await createDb({ kind: 'pg', url: UNREACHABLE_URL });

    expect(doesNotThrow(() => poolOf(handle!).emit('error', new Error('socket hang up')))).toBe(
      true,
    );

    const logged = warn.mock.calls.map((call) => call.map(String).join(' ')).join('\n');
    expect(logged.includes('UNKNOWN')).toBe(true);
    expect(logged.includes('socket hang up')).toBe(false);
  });

  it('does not mistake 5-letter Node error codes (EPIPE) for SQLSTATE', async () => {
    const warn = vi.spyOn(ConsoleLogger.prototype, 'warn').mockImplementation(() => undefined);
    handle = await createDb({ kind: 'pg', url: UNREACHABLE_URL });

    const nodeErr = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
    expect(doesNotThrow(() => poolOf(handle!).emit('error', nodeErr))).toBe(true);

    const logged = warn.mock.calls.map((call) => call.map(String).join(' ')).join('\n');
    expect(logged.includes('code=UNKNOWN')).toBe(true);
    expect(logged.includes('EPIPE')).toBe(false);
  });

  it('sqlStateOf accepts plain objects with severity string and 5-char SQLSTATE, rejects EPIPE', () => {
    expectSafe(
      sqlStateOf({
        severity: 'ERROR',
        code: '42501',
        message: 'permission denied for schema pgboss',
        queue: 'email.process',
        worker: 'w1',
      }) === '42501',
      'sqlStateOf must extract 42501 from pg-boss plain error object',
    );
    expectSafe(
      sqlStateOf({ code: 'EPIPE', message: 'write EPIPE' }) === 'UNKNOWN',
      'sqlStateOf must return UNKNOWN for plain object without severity',
    );
    expectSafe(
      sqlStateOf({ severity: '', code: '42501' }) === 'UNKNOWN',
      'sqlStateOf must return UNKNOWN for empty severity',
    );
    expectSafe(
      sqlStateOf({ severity: 'ERROR', code: 'EPIPE!' }) === 'UNKNOWN',
      'sqlStateOf must reject non-5-char SQLSTATE codes',
    );
  });

  it('passes connectionTimeoutMillis to the pool only when given', async () => {
    handle = await createDb({ kind: 'pg', url: UNREACHABLE_URL, connectionTimeoutMillis: 3000 });
    expect(poolOf(handle).options.connectionTimeoutMillis).toBe(3000);
    await handle.close();

    handle = await createDb({ kind: 'pg', url: UNREACHABLE_URL });
    expect(poolOf(handle).options.connectionTimeoutMillis ?? 0).toBe(0);
  });

  it('passes max to the pool only when given and configures pg bossOptions', async () => {
    handle = await createDb({ kind: 'pg', url: UNREACHABLE_URL, max: 5 });
    expect(poolOf(handle).options.max).toBe(5);
    expect(handle.bossOptions()).toEqual({
      connectionString: UNREACHABLE_URL,
      max: 3,
      application_name: 'vpm-worker-jobs',
    });
    await handle.close();

    handle = await createDb({ kind: 'pg', url: UNREACHABLE_URL });
    expect(poolOf(handle).options.max).toBe(10);
  });

  it('strips application_name from bossOptions URL while preserving other params and invalid URLs', async () => {
    const warn = vi.spyOn(ConsoleLogger.prototype, 'warn').mockImplementation(() => undefined);
    const urlWithAppName = `${UNREACHABLE_URL}?application_name=override-api&sslmode=require&connect_timeout=5`;
    handle = await createDb({ kind: 'pg', url: urlWithAppName });
    const opts = handle.bossOptions();
    expectSafe(
      opts.application_name === 'vpm-worker-jobs',
      'bossOptions must keep application_name=vpm-worker-jobs',
    );
    const stripped =
      typeof opts.connectionString === 'string' ? new URL(opts.connectionString) : null;
    expectSafe(
      stripped !== null &&
        !stripped.searchParams.has('application_name') &&
        stripped.searchParams.get('sslmode') === 'require' &&
        stripped.searchParams.get('connect_timeout') === '5',
      'bossOptions must strip application_name and preserve other query parameters',
    );
    await handle.close();

    const invalidUrl = 'not-a-valid-url-value';
    handle = await createDb({ kind: 'pg', url: invalidUrl });
    const invalidOpts = handle.bossOptions();
    expectSafe(
      invalidOpts.connectionString === invalidUrl,
      'bossOptions must keep unparseable URL verbatim',
    );
    expectSafe(warn.mock.calls.length === 0, 'bossOptions must not log on unparseable URL');
  });

  it('#235: bossSenderOptions only sends: two connections, no upkeep of the schema', async () => {
    const sendOnly = { migrate: false, createSchema: false, supervise: false, schedule: false };
    handle = await createDb({
      kind: 'pg',
      url: `${UNREACHABLE_URL}?${LIMITS}`,
    });
    expectSafe(
      isDeepStrictEqual(handle.bossSenderOptions(), {
        user: 'vpm',
        password: 'unused',
        host: '127.0.0.1',
        port: '1',
        database: 'vpm_unused',
        max: 2,
        application_name: 'vpm-api-jobs',
        connectionTimeoutMillis: 1_500,
        statement_timeout: 1_000,
        query_timeout: 1_500,
        ...sendOnly,
      }),
      'bossSenderOptions must only send, with a limit on every connection and query',
    );
    await handle.close();

    handle = await createDb({ kind: 'pglite' });
    const { db, ...pgliteOptions } = handle.bossSenderOptions();
    expectSafe(
      isDeepStrictEqual(pgliteOptions, { backend: 'pglite', ...sendOnly }),
      'bossSenderOptions must only send on PGlite as well',
    );
    expect(typeof db?.executeSql).toBe('function');
  });

  describe('P2: the URL cannot change the limits of the job sender', () => {
    /** What `pg` makes of the options, as it would connect. */
    const effective = (options: pg.ClientConfig) => {
      const client = new pg.Client(options) as unknown as {
        connectionParameters: Record<string, unknown>;
        _connectionTimeoutMillis: number;
      };
      const { connectionParameters: params } = client;
      return {
        own: [
          params.application_name,
          Number(params.statement_timeout),
          Number(params.query_timeout),
          client._connectionTimeoutMillis,
          params.options || '-',
        ],
        rest: [
          'user',
          'password',
          'host',
          'port',
          'database',
          'ssl',
          'sslnegotiation',
          'client_encoding',
          'replication',
          'fallback_application_name',
          'lock_timeout',
          'idle_in_transaction_session_timeout',
        ].map((name) => params[name]),
      };
    };
    const SENDER_OWN = ['vpm-api-jobs', 1_000, 1_500, 1_500, '-'];

    it.each([
      ['every limit', `postgres://u:unused@h:5433/d?${LIMITS}`],
      // `new URL` refuses this one, and pg accepts it.
      ['no host before the path', `postgres://u:unused@/d?host=/run/unused&${LIMITS}`],
      [
        'a tab and line breaks in the names',
        'postgres://u:unused@h/d?statement_\ttimeout=30000&query_\r\ntimeout=30000&opt\nions=-c%20x%3D1',
      ],
      [
        'a repeated name',
        'postgres://u:unused@h/d?statement_timeout=1&%73tatement_timeout=30000&lock_timeout=700',
      ],
      ['a raw space', 'postgres://u:a%2Fb@h/d?options=-c statement_timeout=30000'],
      ['the password as a parameter', 'postgres://u@h/d?password=a%2Fb&options=-c x=1'],
      [
        'special characters in the password',
        'postgres://u:a%23b%3Fc%40d%25@h/d#statement_timeout=9',
      ],
      [
        'all that is kept',
        `postgres://u:unused@h/d?${LIMITS}&sslmode=disable&client_encoding=LATIN1&replication=database&fallback_application_name=f&lock_timeout=700&idle_in_transaction_session_timeout=800`,
      ],
      ['direct TLS', `postgres://u:unused@h/d?${LIMITS}&sslnegotiation=direct`],
    ])('%s', async (_name, url) => {
      handle = await createDb({ kind: 'pg', url });
      const main = effective(poolOf(handle).options);
      const sender = effective(handle.bossSenderOptions());
      expectSafe(isDeepStrictEqual(sender.own, SENDER_OWN), 'the limits of the sender must win');
      expectSafe(
        isDeepStrictEqual(sender.rest, main.rest),
        'the sender must connect as the main pool does',
      );
    });

    it('a parameter that pg does not know never becomes an option of pg-boss', async () => {
      handle = await createDb({
        kind: 'pg',
        url: `${UNREACHABLE_URL}?schema=public&max=50&migrate=true&connectionString=x`,
      });
      const plain = await createDb({ kind: 'pg', url: UNREACHABLE_URL });
      const expected = plain.bossSenderOptions();
      await plain.close();
      expectSafe(
        isDeepStrictEqual(handle.bossSenderOptions(), expected),
        'only the connection may come from the URL',
      );
    });

    it('the main pool and the worker keep the limits of the URL', async () => {
      handle = await createDb({ kind: 'pg', url: `${UNREACHABLE_URL}?${LIMITS}` });
      const fromUrl = [30_000, 30_000, 0, '-c statement_timeout=30000'];
      expectSafe(
        isDeepStrictEqual(effective(poolOf(handle).options).own, ['from-url', ...fromUrl]),
        'the main pool must keep the whole URL',
      );
      expectSafe(
        isDeepStrictEqual(effective(handle.bossOptions()).own, ['vpm-worker-jobs', ...fromUrl]),
        'the worker must keep the limits of the URL',
      );
    });
  });

  it('configures pglite bossOptions with backend pglite and adapter db', async () => {
    handle = await createDb({ kind: 'pglite' });
    const opts = handle.bossOptions();
    expect(opts.backend).toBe('pglite');
    expect(typeof opts.db?.executeSql).toBe('function');
  });
});
