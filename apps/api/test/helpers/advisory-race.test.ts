import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../../src/db/client.js';
import { acquireAdvisoryXactLock, ADVISORY_LOCKS } from '../../src/db/pg-utils.js';
import {
  raceBlockerThenWaiterOnAdvisoryLock,
  raceWithAdvisoryLockBarrier,
} from './advisory-race.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.each(['symmetric', 'asymmetric'])('%s advisory barrier', (kind) => {
  it.each(['timeout', 'poll error'])(
    'rolls back promptly on %s',
    async (failure) => {
      vi.stubEnv('TEST_DATABASE_URL', 'mock');
      const released = Promise.withResolvers<void>();
      let rolledBack = false;
      let probe = '';
      let params: unknown[] = [];

      // Keep Drizzle's real lazy thenables and transaction handling. Only fake the driver.
      function connection(pid: number): Db {
        const client = {
          async query(query: pg.QueryConfig, values: unknown[]) {
            const text = query.text;
            if (text.includes('pg_backend_pid()')) return { rows: [{ pid }] };
            if (text.includes('pg_locks')) {
              probe = text.replace(/\s+/g, ' ');
              params = values;
              if (failure === 'poll error') throw new Error('poll failed');
              return { rows: [{ waiting: 0 }] };
            }
            if (pid === 22 && text.includes('pg_advisory_xact_lock(')) await released.promise;
            if (pid === 11 && text === 'rollback') {
              rolledBack = true;
              released.resolve();
            }
            return { rows: [] };
          },
        };
        return drizzle(client as unknown as pg.Client) as unknown as Db;
      }

      const lockKey = ADVISORY_LOCKS.RBAC_ADMIN;
      const opts = { db: connection(33), lockKey, checkSqlMarker: 'check_marker', timeoutMs: 100 };
      const run = (pid: number) => () =>
        connection(pid).transaction(async (tx) => {
          await acquireAdvisoryXactLock(tx, lockKey);
          await tx.execute(sql`SELECT 1 AS check_marker`);
        });
      const race =
        kind === 'symmetric'
          ? raceWithAdvisoryLockBarrier(opts, run(11), run(22))
          : raceBlockerThenWaiterOnAdvisoryLock(opts, run(11), run(22));
      try {
        if (failure === 'timeout') {
          await expect(race).rejects.toThrow('Concurrency barrier timed out');
        } else {
          await expect(race).rejects.toMatchObject({ cause: { message: 'poll failed' } });
        }
        expect(rolledBack).toBe(true);
        expect(probe).toContain(
          'database = (SELECT oid FROM pg_database WHERE datname = current_database())',
        );
        expect(probe).toContain('classid = $1');
        expect(probe).toContain('objid = $2');
        expect(probe).toContain('objsubid = 2');
        expect(probe).toContain('pid = $3');
        expect(params).toEqual([...lockKey, 22]);
      } finally {
        released.resolve();
      }
    },
    1000,
  );
});
