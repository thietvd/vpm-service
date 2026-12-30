import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openMigrateConnection, type MigrateConnection } from '../../src/db/migrate-connection.js';

/**
 * The connection of the command `migrate`, with a PGlite behind the client of `pg`. So these cases run
 * without a server and see every statement. What needs two sessions stands in `migrate-lock.test.ts`.
 */
describe('G1: migrate() của kết nối giữ khóa', () => {
  let database: PGlite;
  let statements: string[];
  let dir: string;
  let connection: MigrateConnection;

  /** The names of the statements that are not a migration. */
  const NAMES: [RegExp, string][] = [
    [/pg_locks/, 'hỏi khóa mức phiên'],
    [/^SELECT pg_try_advisory_xact_lock\(\$1, \$2\)/, 'lấy khóa mức giao dịch'],
    [/^CREATE SCHEMA IF NOT EXISTS "drizzle"/, 'tạo schema lịch sử'],
    [/^CREATE TABLE IF NOT EXISTS "drizzle"/, 'tạo bảng lịch sử'],
    [/^select id, hash, created_at from "drizzle"/, 'đọc lịch sử'],
    [/^insert into "drizzle"/, 'ghi lịch sử'],
  ];
  const nameOf = (text: string) => NAMES.find(([pattern]) => pattern.test(text))?.[1] ?? text;

  async function open(...migrations: string[]): Promise<void> {
    dir = await mkdtemp(join(tmpdir(), 'vpm-mig-conn-'));
    await mkdir(join(dir, 'meta'));
    const entries = migrations.map((_, idx) => ({
      idx,
      version: '7',
      when: idx + 1,
      tag: `000${idx}_t12`,
      breakpoints: true,
    }));
    await writeFile(join(dir, 'meta', '_journal.json'), JSON.stringify({ entries }), 'utf8');
    for (const [idx, text] of migrations.entries()) {
      await writeFile(join(dir, `000${idx}_t12.sql`), text, 'utf8');
    }
    connection = (await openMigrateConnection('postgres://a:b@127.0.0.1:1/x', dir))!;
    statements = [];
  }

  const rowsOf = async (text: string) => (await database.query(text)).rows;
  const isPresent = async (table: string) =>
    (await rowsOf(`SELECT to_regclass('${table}') IS NOT NULL AS present`))[0];

  beforeEach(async () => {
    database = new PGlite();
    await database.waitReady;
    statements = [];
    vi.spyOn(pg.Client.prototype, 'connect').mockImplementation(() => Promise.resolve());
    vi.spyOn(pg.Client.prototype, 'end').mockImplementation(() => Promise.resolve());
    const query = async (config: string | { text: string }, values?: unknown[]) => {
      const text = (typeof config === 'string' ? config : config.text).trim();
      statements.push(nameOf(text));
      if (values !== undefined && values.length > 0) {
        return database.query(text, values);
      }
      return (await database.exec(text)).at(-1) ?? { rows: [] };
    };
    vi.spyOn(pg.Client.prototype, 'query').mockImplementation(query as never);
  }, 60_000);

  afterEach(async () => {
    vi.restoreAllMocks();
    await database.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('G1: một giao dịch, hai khóa trước khi đọc lịch sử, giao dịch của Drizzle là savepoint', async () => {
    await open('CREATE TABLE t12_one ()', 'CREATE TABLE t12_two ()');
    await connection.migrate();
    expect(statements).toEqual([
      'begin',
      'hỏi khóa mức phiên',
      'lấy khóa mức giao dịch',
      'tạo schema lịch sử',
      'tạo bảng lịch sử',
      'đọc lịch sử',
      'savepoint sp1',
      'CREATE TABLE t12_one ()',
      'ghi lịch sử',
      'CREATE TABLE t12_two ()',
      'ghi lịch sử',
      'release savepoint sp1',
      'commit',
    ]);
    expect(await rowsOf('SELECT id, created_at FROM drizzle.__drizzle_migrations')).toEqual([
      { id: 1, created_at: 1 },
      { id: 2, created_at: 2 },
    ]);
    expect(await connection.holdsLock()).toBe(true);
  });

  it('G1: migration trả hết khóa của phiên: khóa vẫn còn cho tới khi lưu xong', async () => {
    await open(`
      SELECT pg_advisory_unlock_all();
      CREATE TABLE t12_seen AS
        SELECT mode, granted FROM pg_locks WHERE locktype = 'advisory' AND classid = 9001 AND objid = 0
    `);
    await connection.migrate();
    expect(await rowsOf('SELECT mode, granted FROM t12_seen')).toEqual([
      { mode: 'ExclusiveLock', granted: true },
    ]);
    expect([await connection.holdsLock(), await connection.isLost()]).toEqual([false, true]);
  });

  it('G1: khóa mức phiên đã mất: không làm gì, báo mất', async () => {
    await open('CREATE TABLE t12_one ()');
    await database.exec('SELECT pg_advisory_unlock_all()');
    await expect(connection.migrate()).rejects.toThrow(/^LOCK_LOST$/);
    expect(statements).toEqual(['begin', 'hỏi khóa mức phiên', 'rollback']);
    expect(await isPresent('drizzle.__drizzle_migrations')).toEqual({ present: false });
    expect(await connection.isLost()).toBe(true);
  });

  it('G1: migration thứ hai hỏng: cả hai migration và lịch sử đều không lưu', async () => {
    await open('CREATE TABLE t12_one ()', 'SELECT 1 / 0');
    await expect(connection.migrate()).rejects.toThrow();
    expect(await isPresent('t12_one')).toEqual({ present: false });
    expect(await isPresent('drizzle.__drizzle_migrations')).toEqual({ present: false });
    expect([await connection.holdsLock(), await connection.isLost()]).toEqual([true, false]);
  });

  it('F6: lệnh hỏng trong giao dịch hỏng thì khóa chưa mất; kết nối hỏng thì đã mất', async () => {
    await open('SELECT 1');
    await database.exec('BEGIN');
    await expect(database.exec('SELECT 1 / 0')).rejects.toThrow();
    const query = vi.mocked(pg.Client.prototype.query).getMockImplementation()!;
    // As `pg` gives it: an error of PGlite is of another class, with the same two fields.
    const failWith = (code: string) =>
      vi
        .mocked(pg.Client.prototype.query)
        .mockImplementation(
          () =>
            Promise.reject(Object.assign(new Error('query'), { severity: 'ERROR', code })) as never,
        );
    expect(await connection.isLost()).toBe(false);
    for (const [code, lost] of [
      ['25P02', false],
      ['57P01', true],
    ] as const) {
      failWith(code);
      expect(await connection.isLost()).toBe(lost);
    }
    vi.mocked(pg.Client.prototype.query).mockImplementation(query);
    await database.exec('ROLLBACK');
  });
});
