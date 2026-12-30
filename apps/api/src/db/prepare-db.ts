import type { DbHandle } from './client.js';

export class MigrationsPendingError extends Error {
  constructor() {
    super('MIGRATIONS_PENDING');
    this.name = 'MigrationsPendingError';
  }
}

/**
 * `true`: runs the migrations. `false`: only checks, and throws `MigrationsPendingError` when one is
 * missing. The error of a failed check is passed on: without the right to read the migration table,
 * nobody knows whether one is missing.
 */
export async function prepareDb(
  handle: Pick<DbHandle, 'migrate' | 'pendingMigrations'>,
  migrateOnStart: boolean,
): Promise<void> {
  if (migrateOnStart) {
    await handle.migrate();
    return;
  }
  if ((await handle.pendingMigrations()) !== 0) {
    throw new MigrationsPendingError();
  }
}
