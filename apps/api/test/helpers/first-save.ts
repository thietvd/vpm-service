import { PgSelectBase, PgSelectQueryBuilderBase } from 'drizzle-orm/pg-core';
import { expect, vi } from 'vitest';

// Only intercept SELECT ... FOR UPDATE for the contested screen code or setting key.
export async function raceFirstSaves<T>(
  key: string,
  first: () => PromiseLike<T>,
  second: () => PromiseLike<T>,
): Promise<[T, T]> {
  const postgres = Boolean(process.env['TEST_DATABASE_URL']);
  const bothRead = Promise.withResolvers<void>();
  const rowCounts: number[] = [];
  const spy = vi.spyOn(PgSelectBase.prototype, 'for').mockImplementation(function (
    this: typeof PgSelectBase.prototype,
    strength,
    config,
  ) {
    PgSelectQueryBuilderBase.prototype.for.call(this, strength, config);
    if (strength !== 'update' || !this.toSQL().params.includes(key)) {
      return this;
    }
    const execute = this.execute.bind(this);
    this.execute = async (...args) => {
      const rows = (await execute(...args)) as unknown[];
      rowCounts.push(rows.length);
      if (postgres && rowCounts.length === 1) {
        // api-postgres: hold the first transaction after its empty read, before either INSERT.
        const timer = setTimeout(() => bothRead.reject(new Error('Second read timed out')), 3000);
        try {
          await bothRead.promise;
        } finally {
          clearTimeout(timer);
        }
      } else if (rowCounts.length === 2) {
        bothRead.resolve();
        // PGlite serializes transactions. Replay the initial miss for the second writer only.
        // INSERT, ON CONFLICT, the third SELECT and both audit writes still use the real DB.
        if (!postgres) return [];
      }
      return rows;
    };
    return this;
  });

  try {
    const results = await Promise.all([first(), second()]);
    expect(rowCounts).toEqual(postgres ? [0, 0, 1] : [0, 1, 1]);
    return results;
  } finally {
    bothRead.resolve();
    spy.mockRestore();
  }
}
