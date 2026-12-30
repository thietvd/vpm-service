import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hasSafeQueueTables } from '../../src/db/boss-checks.js';
import { createDb, type Db, type DbHandle } from '../../src/db/client.js';

/** 'j' and the SHA-224 of 'part', as `create_queue` of pg-boss makes it. */
const TABLE_OF_PART = 'jf36a574e88c862826101b1b3cc8698ae500c599a88d0478916e8a4fc';

/** Only the tables and columns that the check reads. The real ones are in `migrate-lock.test.ts`. */
describe('G2: hasSafeQueueTables', () => {
  let handle: DbHandle;

  beforeAll(async () => {
    handle = await createDb({ kind: 'pglite' });
  }, 60_000);

  afterAll(async () => {
    await handle?.close();
  });

  class Rollback extends Error {}

  /** The answer after these statements, which are taken back. */
  async function answerAfter(...statements: string[]): Promise<boolean | undefined> {
    let answer: boolean | undefined;
    await handle.db
      .transaction(async (tx) => {
        for (const statement of statements) {
          await tx.execute(sql.raw(statement));
        }
        answer = await hasSafeQueueTables(tx as unknown as Db);
        throw new Rollback();
      })
      .catch((err: unknown) => {
        if (!(err instanceof Rollback)) {
          throw err;
        }
      });
    return answer;
  }

  const INSTALLED = [
    'CREATE SCHEMA pgboss',
    'CREATE TABLE pgboss.queue (name text, partition boolean, table_name text)',
    'CREATE TABLE pgboss.job (name text) PARTITION BY LIST (name)',
    'CREATE TABLE pgboss.job_common PARTITION OF pgboss.job DEFAULT',
    `INSERT INTO pgboss.queue VALUES ('plain', false, 'job_common')`,
  ];
  const PARTITIONED = [
    ...INSTALLED,
    `CREATE TABLE pgboss.${TABLE_OF_PART} PARTITION OF pgboss.job FOR VALUES IN ('part')`,
    `INSERT INTO pgboss.queue VALUES ('part', true, '${TABLE_OF_PART}')`,
  ];

  it.each<[string, boolean, string[]]>([
    ['chưa có schema', true, []],
    ['schema chưa có bảng nào', true, ['CREATE SCHEMA pgboss']],
    [
      'bảng cùng tên ở schema khác, chưa có pgboss',
      true,
      ['CREATE TABLE public.queue (id integer)'],
    ],
    ['đã cài, không có hàng đợi riêng', true, INSTALLED],
    ['đã cài, có hàng đợi riêng', true, PARTITIONED],
    [
      'bảng cùng tên với phân vùng, ở schema khác',
      true,
      [...PARTITIONED, `CREATE TABLE public.${TABLE_OF_PART} (id integer)`],
    ],
    ['mất bảng queue', false, [...PARTITIONED, 'ALTER TABLE pgboss.queue RENAME TO queue_away']],
    [
      'mất bảng queue, chỉ còn một bảng thường',
      false,
      ['CREATE SCHEMA pgboss', 'CREATE TABLE pgboss.version (version integer)'],
    ],
    [
      'mất bảng queue, chỉ còn một bảng phân vùng',
      false,
      ['CREATE SCHEMA pgboss', 'CREATE TABLE pgboss.job (name text) PARTITION BY LIST (name)'],
    ],
    [
      'queue là view, không phải bảng',
      false,
      [
        ...PARTITIONED,
        'ALTER TABLE pgboss.queue RENAME TO queue_away',
        'CREATE VIEW pgboss.queue AS SELECT * FROM pgboss.queue_away',
      ],
    ],
    ['mất dòng của phân vùng', false, [...PARTITIONED, 'DELETE FROM pgboss.queue']],
    ['mất phân vùng', false, [...PARTITIONED, `DROP TABLE pgboss.${TABLE_OF_PART}`]],
  ])('%s: %s', async (_name, expected, statements) => {
    expect(await answerAfter(...statements)).toBe(expected);
  });
});
