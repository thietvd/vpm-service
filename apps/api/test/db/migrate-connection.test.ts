import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb } from '../../src/db/client.js';
import { extractRows } from '../../src/db/pg-utils.js';
import { openMigrateConnection, type MigrateConnection } from '../../src/db/migrate-connection.js';
import { sqlCodeOf } from '../helpers/app-role.js';

const BREAKPOINT = '\n--> statement-breakpoint\n';
const HISTORY = 'SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id';

/**
 * The connection of the command `migrate`, with a PGlite behind the client of `pg`. So these cases run
 * without a server and see every statement. What needs two sessions stands in `migrate-lock.test.ts`.
 */
describe('G1: migrate() của kết nối giữ khóa', () => {
  let database: PGlite;
  let statements: string[];
  let dir: string | undefined;
  let connection: MigrateConnection;
  /** What the client does with a statement. */
  let answer: (text: string, values?: unknown[]) => Promise<unknown>;

  /** The names of the statements that are not a migration. */
  const NAMES: [RegExp, string][] = [
    [/pg_locks/, 'hỏi khóa mức phiên'],
    [/^SELECT pg_try_advisory_xact_lock\(\$1, \$2\)/, 'lấy khóa mức giao dịch'],
    [/^CREATE SCHEMA IF NOT EXISTS "drizzle"/, 'tạo schema lịch sử'],
    [/^CREATE TABLE IF NOT EXISTS "drizzle"/, 'tạo bảng lịch sử'],
    [/^select id, hash, created_at from "drizzle"/, 'đọc lịch sử'],
    [/^insert into "drizzle"/, 'ghi lịch sử'],
  ];
  /** A migration without a quote or a backslash, as it is sent. */
  const WRAPPED = /^DO 'BEGIN EXECUTE ''([^'\\]*)''; END'$/;
  const nameOf = (text: string) =>
    NAMES.find(([pattern]) => pattern.test(text))?.[1] ?? text.replace(WRAPPED, 'migration: $1');

  /** Without a directory: the real migrations. */
  async function connect(migrationsDir?: string): Promise<void> {
    connection = (await openMigrateConnection('postgres://a:b@127.0.0.1:1/x', migrationsDir))!;
    statements = [];
  }

  async function open(...migrations: string[]): Promise<string> {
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
    await connect(dir);
    return dir;
  }

  const rowsOf = async (text: string) => (await database.query(text)).rows;
  const isPresent = async (table: string) =>
    (await rowsOf(`SELECT to_regclass('${table}') IS NOT NULL AS present`))[0];

  /** Nothing of the migrations is stored, and the command still holds its lock. */
  async function expectNothingStored(table = 't12_one'): Promise<void> {
    expect(await isPresent(table)).toEqual({ present: false });
    expect(await isPresent('drizzle.__drizzle_migrations')).toEqual({ present: false });
    expect([await connection.holdsLock(), await connection.isLost()]).toEqual([true, false]);
  }

  beforeEach(async () => {
    dir = undefined;
    database = new PGlite();
    await database.waitReady;
    statements = [];
    answer = async (text, values = []) => {
      statements.push(nameOf(text));
      return values.length > 0 ? database.query(text, values) : (await database.exec(text)).at(-1);
    };
    const done = (() => Promise.resolve()) as never;
    vi.spyOn(pg.Client.prototype, 'connect').mockImplementation(done);
    vi.spyOn(pg.Client.prototype, 'end').mockImplementation(done);
    const query = ((config: string | { text: string }, values?: unknown[]) =>
      answer((typeof config === 'string' ? config : config.text).trim(), values)) as never;
    vi.spyOn(pg.Client.prototype, 'query').mockImplementation(query);
  }, 60_000);

  afterEach(async () => {
    vi.restoreAllMocks();
    await database.close();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
    }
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
      'migration: CREATE TABLE t12_one ()',
      'ghi lịch sử',
      'migration: CREATE TABLE t12_two ()',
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
    expect(await sqlCodeOf(() => connection.migrate())).toBe('22012');
    await expectNothingStored();
  });

  it.each([
    ['false', [{ locked: false }]],
    ['không có dòng nào', []],
  ])(
    'H2: còn khóa mức phiên, xin khóa mức giao dịch trả %s: không đọc lịch sử, không chạy migration',
    async (_name, rows) => {
      await open('CREATE TABLE t12_one ()');
      const real = answer;
      answer = (text, values) => {
        if (nameOf(text) !== 'lấy khóa mức giao dịch') {
          return real(text, values);
        }
        statements.push(nameOf(text));
        return Promise.resolve({ rows });
      };
      await expect(connection.migrate()).rejects.toThrow(/^LOCK_LOST$/);
      expect(statements).toEqual([
        'begin',
        'hỏi khóa mức phiên',
        'lấy khóa mức giao dịch',
        'rollback',
      ]);
      expect(await isPresent('t12_one')).toEqual({ present: false });
      expect(await isPresent('drizzle.__drizzle_migrations')).toEqual({ present: false });
    },
  );

  // PostgreSQL refuses the last two in any transaction. They are here so that it stays so.
  it.each([
    ['COMMIT sau một câu khác', '0A000', 'CREATE TABLE t12_one (); COMMIT'],
    [
      'COMMIT AND CHAIN sau chú thích',
      '0A000',
      `CREATE TABLE t12_one ()${BREAKPOINT}/* x */ CoMMit AND CHAIN`,
    ],
    ['COMMIT trong DO', '2D000', 'CREATE TABLE t12_one (); DO $$ BEGIN COMMIT; END $$'],
    [
      'COMMIT trong thủ tục',
      '2D000',
      `CREATE TABLE t12_one ();
       CREATE PROCEDURE t12_proc() LANGUAGE plpgsql AS $$ BEGIN COMMIT; END $$;
       CALL t12_proc()`,
    ],
  ])('H1-a: migration có %s: %s, không lưu gì, còn khóa', async (_name, code, text) => {
    await open(text);
    expect(await sqlCodeOf(() => connection.migrate())).toBe(code);
    expect(statements.at(-1)).toBe('rollback');
    await expectNothingStored();
  });

  it('H1-b: migration đầu có COMMIT, migration thứ hai hỏng: không lưu gì, còn khóa', async () => {
    await open('CREATE TABLE t12_one (); COMMIT', 'SELECT 1 / 0');
    expect(await sqlCodeOf(() => connection.migrate())).toBe('0A000');
    await expectNothingStored();
  });

  it('I1: SELECT … INTO không được hỗ trợ: 0A000, không lưu gì, còn khóa', async () => {
    await open('SELECT 1 AS id INTO t12_copy');
    expect(await sqlCodeOf(() => connection.migrate())).toBe('0A000');
    await expectNothingStored('t12_copy');
  });

  it('I1: CREATE TABLE … AS thì đạt, cùng kết quả với createDb().migrate', async () => {
    const migrationsDir = await open('CREATE TABLE t12_copy AS SELECT 1 AS id');
    await connection.migrate();
    const other = await createDb({ kind: 'pglite' }, { migrationsDir });
    try {
      await other.migrate();
      for (const [text, expected] of [
        ['SELECT id, pg_typeof(id)::text AS type FROM t12_copy', [{ id: 1, type: 'integer' }]],
        [HISTORY, [{ hash: expect.any(String) as string, created_at: 1 }]],
      ] as const) {
        const rows = extractRows(await other.db.execute(sql.raw(text)));
        expect(rows).toEqual(expected);
        expect(await rowsOf(text)).toEqual(rows);
      }
    } finally {
      await other.close();
    }
  });

  it('H1-c: nháy, gạch chéo ngược, $$, tiếng Việt, nhiều câu trong một mục: lưu đúng từng ký tự', async () => {
    await open(
      String.raw`
        -- it's a comment with \ and $$
        CREATE TABLE t12_text (id integer, note text);
        INSERT INTO t12_text VALUES (1, 'it''s \ $$ ''Đường ưởng''');
        INSERT INTO t12_text VALUES (2, E'a\\b\'c\nd'), (3, $$'\ $1 ''$$);
      `,
    );
    await connection.migrate();
    expect(await rowsOf('SELECT id, note FROM t12_text ORDER BY id')).toEqual([
      { id: 1, note: "it's \\ $$ 'Đường ưởng'" },
      { id: 2, note: "a\\b'c\nd" },
      { id: 3, note: "'\\ $1 ''" },
    ]);
  });

  it('H1-d: mọi migration thật: lịch sử bằng đúng lịch sử của createDb().migrate', async () => {
    await connect();
    await connection.migrate();
    const other = await createDb({ kind: 'pglite' });
    try {
      await other.migrate();
      const expected = extractRows(await other.db.execute(sql.raw(HISTORY)));
      expect(expected.length).toBeGreaterThan(20);
      expect(await rowsOf(HISTORY)).toEqual(expected);
    } finally {
      await other.close();
    }
  }, 60_000);

  it('F6: lệnh hỏng trong giao dịch hỏng thì khóa chưa mất; kết nối hỏng thì đã mất', async () => {
    await open('SELECT 1');
    await database.exec('BEGIN');
    await expect(database.exec('SELECT 1 / 0')).rejects.toThrow();
    expect(await connection.isLost()).toBe(false);
    for (const [code, lost] of [
      ['25P02', false],
      ['57P01', true],
    ] as const) {
      answer = () => Promise.reject(Object.assign(new Error('query'), { severity: 'ERROR', code }));
      expect(await connection.isLost()).toBe(lost);
    }
    await database.exec('ROLLBACK');
  });
});
