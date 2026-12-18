import { ConsoleLogger } from '@nestjs/common';
import type pg from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDb, type DbHandle } from '../src/db/client.js';

// Pool is created lazily: no connection is opened until the first query, so these tests
// need no PostgreSQL server. Port 1 makes any accidental connection attempt fail fast.
const UNREACHABLE_URL = 'postgres://vpm:unused@127.0.0.1:1/vpm_unused';

function poolOf(handle: DbHandle): pg.Pool {
  return (handle.db as unknown as { $client: pg.Pool }).$client;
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

    const err = Object.assign(
      new Error('terminating connection due to administrator command secret-detail'),
      { code: '57P01' },
    );
    // Without a listener, EventEmitter#emit('error') throws (and crashes the process in production).
    expect(() => pool.emit('error', err)).not.toThrow();

    expect(warn).toHaveBeenCalledTimes(1);
    const logged = warn.mock.calls.map((call) => call.map(String).join(' ')).join('\n');
    expect(logged.includes('57P01')).toBe(true);
    // Only the SQLSTATE code is logged, never the driver message or connection details.
    expect(logged.includes('secret-detail')).toBe(false);
    expect(logged.includes('unused')).toBe(false);
  });

  it('logs UNKNOWN when the pool error has no SQLSTATE code', async () => {
    const warn = vi.spyOn(ConsoleLogger.prototype, 'warn').mockImplementation(() => undefined);
    handle = await createDb({ kind: 'pg', url: UNREACHABLE_URL });

    expect(() => poolOf(handle!).emit('error', new Error('socket hang up'))).not.toThrow();

    const logged = warn.mock.calls.map((call) => call.map(String).join(' ')).join('\n');
    expect(logged.includes('UNKNOWN')).toBe(true);
    expect(logged.includes('socket hang up')).toBe(false);
  });

  it('passes connectionTimeoutMillis to the pool only when given', async () => {
    handle = await createDb({ kind: 'pg', url: UNREACHABLE_URL, connectionTimeoutMillis: 3000 });
    expect(poolOf(handle).options.connectionTimeoutMillis).toBe(3000);
    await handle.close();

    handle = await createDb({ kind: 'pg', url: UNREACHABLE_URL });
    expect(poolOf(handle).options.connectionTimeoutMillis ?? 0).toBe(0);
  });
});
