import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { integer, pgTable } from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../../src/db/client.js';
import { extractRows } from '../../src/db/pg-utils.js';
import * as schema from '../../src/db/schema.js';
import { createIsolatedDb, type RawTestDb } from '../helpers/migration-db.js';

interface Snapshot {
  id: string;
}

// The CommonJS build: the ES module of `drizzle-kit/api` calls `require`.
const { generateDrizzleJson, generateMigration } = createRequire(import.meta.url)(
  'drizzle-kit/api',
) as {
  generateDrizzleJson: (tables: Record<string, unknown>, prevId?: string) => Snapshot;
  generateMigration: (from: Snapshot, to: Snapshot) => Promise<string[]>;
};

const DIR = path.resolve(import.meta.dirname, '../../src/migrations');
const readJson = <T>(file: string) => JSON.parse(readFileSync(file, 'utf8')) as T;
const { entries } = readJson<{ entries: { idx: number; when: number; tag: string }[] }>(
  path.join(DIR, 'meta/_journal.json'),
);

/**
 * `<when of the journal> <SHA-256 of the file>` of every migration. A migration that is on `dev`
 * never changes: write a new one instead.
 */
type Lock = Readonly<Record<string, string>>;

function findLockProblems(files: Lock, lock: Lock): string[] {
  return [...new Set([...Object.keys(files), ...Object.keys(lock)])].sort().flatMap((tag) => {
    if (lock[tag] === undefined) return [`${tag}: add "${files[tag]}" to migrations.lock.json`];
    if (files[tag] === undefined) return [`${tag}: the file is gone`];
    return files[tag] === lock[tag] ? [] : [`${tag}: changed after it was locked`];
  });
}

/** Everything of `public` that the schema of the code can describe, one line for each. */
async function describeDb(db: Db): Promise<string[]> {
  const result = await db.execute(sql`
    SELECT 'column ' || c.relname || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod)
           || CASE WHEN a.attnotnull THEN ' not null' ELSE '' END
           || a.attidentity::text || a.attgenerated::text
           || coalesce(' default ' || pg_get_expr(d.adbin, d.adrelid), '') AS line
      FROM pg_attribute a
      JOIN pg_class c ON c.oid = a.attrelid AND c.relkind IN ('r', 'p', 'v', 'm')
      LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
     WHERE c.relnamespace = 'public'::regnamespace AND a.attnum > 0 AND NOT a.attisdropped
    UNION ALL
    SELECT 'constraint ' || conrelid::regclass::text || ' ' || conname || ' '
           || pg_get_constraintdef(oid)
      FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND contype <> 'n'
    UNION ALL
    SELECT 'index ' || indexdef FROM pg_indexes WHERE schemaname = 'public'
    UNION ALL
    SELECT 'enum ' || t.typname || ' ' || json_agg(e.enumlabel ORDER BY e.enumsortorder)::text
      FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
     WHERE t.typnamespace = 'public'::regnamespace GROUP BY t.typname
  `);
  return extractRows<{ line: string }>(result)
    .map(({ line }) => line)
    .sort();
}

const difference = (migrated: readonly string[], fromCode: readonly string[]) => [
  ...fromCode.filter((line) => !migrated.includes(line)).map((line) => `missing: ${line}`),
  ...migrated.filter((line) => !fromCode.includes(line)).map((line) => `not in the code: ${line}`),
];

describe('migrations', () => {
  it('no migration of the lock has changed, and every new one is added to it', () => {
    const whenOf = new Map(entries.map(({ tag, when }) => [tag, when]));
    const files = Object.fromEntries(
      readdirSync(DIR)
        .filter((name) => name.endsWith('.sql'))
        .map((name) => {
          const tag = name.replace(/\.sql$/, '');
          const hash = createHash('sha256').update(readFileSync(path.join(DIR, name)));
          return [tag, `${whenOf.get(tag)} ${hash.digest('hex')}`];
        }),
    );
    const lock = readJson<Lock>(path.join(import.meta.dirname, 'migrations.lock.json'));
    expect(findLockProblems(files, lock)).toEqual([]);
    expect(entries.map(({ tag }) => tag)).toEqual(Object.keys(files).sort());
  });

  it('names a migration that is new, gone, or changed', () => {
    expect(findLockProblems({ a: '1', b: '2', d: '4' }, { a: '1', b: 'x', c: '3' })).toEqual([
      'b: changed after it was locked',
      'c: the file is gone',
      'd: add "4" to migrations.lock.json',
    ]);
  });

  it('every migration is later than the one before: an upgrade skips an earlier one', () => {
    expect(entries.map(({ idx }) => idx)).toEqual(entries.map((_, index) => index));
    const early = entries.filter(
      ({ when }, index) => index > 0 && when <= entries[index - 1]!.when,
    );
    expect(early.map(({ tag }) => tag)).toEqual([]);
  });

  it('the schema of the code needs no further migration', async () => {
    const last = String(entries.at(-1)!.idx).padStart(4, '0');
    const saved = readJson<Snapshot>(path.join(DIR, `meta/${last}_snapshot.json`));
    const statementsFor = (tables: Record<string, unknown>) =>
      generateMigration(saved, generateDrizzleJson(tables, saved.id));
    expect(await statementsFor(schema)).toEqual([]);
    // The same comparison finds a table that has no migration.
    const probe = { ...schema, probe: pgTable('probe', { id: integer('id') }) };
    expect((await statementsFor(probe)).length).toBeGreaterThan(0);
  });

  describe('the database', () => {
    const open: RawTestDb[] = [];
    let migrated: Db;
    let fromCode: string[];

    beforeAll(async () => {
      for (let i = 0; i < 2; i += 1) open.push(await createIsolatedDb(DIR));
      await open[0]!.handle.migrate();
      migrated = open[0]!.handle.db;
      const { db } = open[1]!.handle;
      for (const statement of await generateMigration(
        generateDrizzleJson({}),
        generateDrizzleJson(schema),
      )) {
        await db.execute(sql.raw(statement));
      }
      fromCode = await describeDb(db);
    }, 60_000);

    afterAll(async () => {
      const results = await Promise.allSettled(open.map((db) => db.cleanup()));
      const failed = results.filter((result) => result.status === 'rejected');
      if (failed.length > 0)
        throw new AggregateError(failed.map(({ reason }) => reason as unknown));
    });

    it('is after all migrations what the schema of the code describes', async () => {
      expect(fromCode.length).toBeGreaterThan(300);
      expect(difference(await describeDb(migrated), fromCode)).toEqual([]);
    });

    it('is told apart by an index, by NOT NULL and by a column', async () => {
      // One line more each time: the index, the column in both forms, the new column.
      const undo = new Error('undo');
      const run = migrated.transaction(async (tx) => {
        for (const [statement, count] of [
          ['DROP INDEX contact_customer_id_idx', 1],
          ['ALTER TABLE contact ALTER COLUMN name DROP NOT NULL', 3],
          ['ALTER TABLE contact ADD COLUMN probe integer', 4],
        ] as const) {
          await tx.execute(sql.raw(statement));
          expect(difference(await describeDb(tx), fromCode)).toHaveLength(count);
        }
        throw undo;
      });
      await expect(run).rejects.toBe(undo);
    });
  });
});
