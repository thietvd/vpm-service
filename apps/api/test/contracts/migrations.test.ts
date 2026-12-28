import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { integer, pgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import * as schema from '../../src/db/schema.js';

interface Snapshot {
  id: string;
}

// The CommonJS build: the ES module of `drizzle-kit/api` calls `require`.
const { generateDrizzleJson, generateMigration } = createRequire(import.meta.url)(
  'drizzle-kit/api',
) as {
  generateDrizzleJson: (tables: Record<string, unknown>, prevId: string) => Snapshot;
  generateMigration: (from: Snapshot, to: Snapshot) => Promise<string[]>;
};

const DIR = path.resolve(import.meta.dirname, '../../src/migrations');
const readJson = <T>(file: string) => JSON.parse(readFileSync(file, 'utf8')) as T;
const { entries } = readJson<{ entries: { idx: number; tag: string }[] }>(
  path.join(DIR, 'meta/_journal.json'),
);

/** Hash of every migration. A migration that is on `dev` never changes: write a new one instead. */
type Lock = Readonly<Record<string, string>>;

function findLockProblems(files: Lock, lock: Lock): string[] {
  return [...new Set([...Object.keys(files), ...Object.keys(lock)])].sort().flatMap((tag) => {
    if (lock[tag] === undefined) return [`${tag}: add ${files[tag]} to migrations.lock.json`];
    if (files[tag] === undefined) return [`${tag}: the file is gone`];
    return files[tag] === lock[tag] ? [] : [`${tag}: changed after it was locked`];
  });
}

describe('migrations', () => {
  it('no migration of the lock has changed, and every new one is added to it', () => {
    const files = Object.fromEntries(
      readdirSync(DIR)
        .filter((name) => name.endsWith('.sql'))
        .map((name) => [
          name.replace(/\.sql$/, ''),
          createHash('sha256')
            .update(readFileSync(path.join(DIR, name)))
            .digest('hex'),
        ]),
    );
    const lock = readJson<Lock>(path.join(import.meta.dirname, 'migrations.lock.json'));
    expect(findLockProblems(files, lock)).toEqual([]);
    expect(entries.map(({ tag }) => tag)).toEqual(Object.keys(files).sort());
  });

  it('names a migration that is new, gone, or changed', () => {
    expect(findLockProblems({ a: '1', b: '2', d: '4' }, { a: '1', b: 'x', c: '3' })).toEqual([
      'b: changed after it was locked',
      'c: the file is gone',
      'd: add 4 to migrations.lock.json',
    ]);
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
});
