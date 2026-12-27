import { isDeepStrictEqual } from 'node:util';
import { ConsoleLogger } from '@nestjs/common';
import pg from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../web/e2e/helpers-core.js';
import { createDb, sqlStateOf, type DbHandle } from '../src/db/client.js';

// Pool is created lazily: no connection is opened until the first query, so these tests
// need no PostgreSQL server. Port 1 makes any accidental connection attempt fail fast.
const UNREACHABLE_URL = 'postgres://vpm:unused@127.0.0.1:1/vpm_unused';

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
      url: `${UNREACHABLE_URL}?application_name=override-api`,
    });
    const { connectionString, ...options } = handle.bossSenderOptions();
    expectSafe(
      isDeepStrictEqual(options, {
        max: 2,
        application_name: 'vpm-api-jobs',
        connectionTimeoutMillis: 1_500,
        statement_timeout: 1_000,
        query_timeout: 1_500,
        ...sendOnly,
      }),
      'bossSenderOptions must only send, with a limit on every connection and query',
    );
    expectSafe(
      connectionString === UNREACHABLE_URL,
      'bossSenderOptions must strip application_name from the URL',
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

  it.each([
    ['postgres://vpm:unused@127.0.0.1:1/vpm_unused', '127.0.0.1'],
    // `new URL` refuses this one, and pg accepts it.
    ['postgres://vpm:unused@/vpm_unused?host=/run/unused', '/run/unused'],
  ])('P2: the URL cannot change the limits of the job sender (%#)', async (base, host) => {
    const own = [
      'application_name=from-url',
      'statement_timeout=30000',
      'query%5Ftimeout=30000',
      'connect_timeout=30',
      'connectionTimeoutMillis=30000',
      'options=-c%20statement_timeout%3D30000',
    ].join('&');
    const url = `${base}${base.includes('?') ? '&' : '?'}${own}&lock_timeout=700`;
    handle = await createDb({ kind: 'pg', url });

    const effective = (options: pg.ClientConfig) => {
      const { connectionParameters } = new pg.Client(options) as unknown as {
        connectionParameters: Record<string, string | number | false | undefined>;
      };
      return [
        'host',
        'application_name',
        'statement_timeout',
        'query_timeout',
        'connect_timeout',
        'options',
        'lock_timeout',
      ].map((key) => String(connectionParameters[key] || '-'));
    };
    const sender = handle.bossSenderOptions();
    expectSafe(
      isDeepStrictEqual(effective(sender), [
        host,
        'vpm-api-jobs',
        '1000',
        '1500',
        '1', // In seconds, rounded down by pg.
        '-',
        '700',
      ]) && sender.connectionTimeoutMillis === 1_500,
      'the limits of the sender must win, and the rest of the URL must stay',
    );

    const fromUrl = ['30000', '30000', '30', '-c statement_timeout=30000', '700'];
    expectSafe(
      isDeepStrictEqual(effective(poolOf(handle).options), [host, 'from-url', ...fromUrl]),
      'the main pool must keep the whole URL',
    );
    const worker = effective(handle.bossOptions());
    expectSafe(
      isDeepStrictEqual([worker[0], ...worker.slice(2)], [host, ...fromUrl]),
      'the worker must keep the limits of the URL',
    );
  });

  it('configures pglite bossOptions with backend pglite and adapter db', async () => {
    handle = await createDb({ kind: 'pglite' });
    const opts = handle.bossOptions();
    expect(opts.backend).toBe('pglite');
    expect(typeof opts.db?.executeSql).toBe('function');
  });
});
