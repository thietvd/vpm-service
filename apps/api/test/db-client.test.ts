import { ConsoleLogger } from '@nestjs/common';
import pg from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDb, type DbHandle } from '../src/db/client.js';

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

describe('createDb (pg) pool error handling', () => {
  let handle: DbHandle | undefined;

  afterEach(async () => {
    vi.restoreAllMocks();
    await handle?.close();
    handle = undefined;
  });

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

  it('configures pglite bossOptions with backend pglite and adapter db', async () => {
    handle = await createDb({ kind: 'pglite' });
    const opts = handle.bossOptions();
    expect(opts.backend).toBe('pglite');
    expect(typeof opts.db?.executeSql).toBe('function');
  });
});
