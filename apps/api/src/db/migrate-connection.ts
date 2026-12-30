import pg from 'pg';
import { dbOfClient, sqlStateOf, type DbHandle } from './client.js';
import { ADVISORY_LOCKS } from './pg-utils.js';

/** A statement in a failed transaction. The server answers, so the connection is still there. */
const IN_FAILED_TRANSACTION = '25P02';

/**
 * The one connection of the command `migrate`. It holds the lock of the command for as long as it is
 * open, and every statement of the command runs on it. So when the lock is lost, PostgreSQL has also
 * ended the transaction that was running, and nothing can go on beside the next command.
 */
export interface MigrateConnection extends Pick<DbHandle, 'db' | 'migrate' | 'pendingMigrations'> {
  /** Aborted as soon as the connection ends. It never connects again. */
  signal: AbortSignal;
  isLost(): Promise<boolean>;
  /** Gives the lock back. */
  close(): Promise<void>;
}

/** Returns `null` when another command holds the lock of this database. */
export async function openMigrateConnection(
  url: string,
  migrationsDir?: string,
): Promise<MigrateConnection | null> {
  const client = new pg.Client({ connectionString: url, keepAlive: true });
  const ended = new AbortController();
  // Without a listener for `error`, Node ends the process and prints the message of the driver.
  client.on('error', () => ended.abort());
  client.on('end', () => ended.abort());
  try {
    await client.connect();
    const [classId, objectId] = ADVISORY_LOCKS.MIGRATE_COMMAND;
    const { rows } = await client.query<{ locked: boolean }>(
      'SELECT pg_try_advisory_lock($1, $2) AS locked',
      [classId, objectId],
    );
    if (rows[0]?.locked !== true) {
      await client.end();
      return null;
    }
  } catch (err) {
    await client.end().catch(() => undefined);
    throw err;
  }
  return {
    ...dbOfClient(client, migrationsDir),
    signal: ended.signal,
    isLost: async () => {
      if (ended.signal.aborted) {
        return true;
      }
      // A statement can fail before the client reports the end of its connection.
      try {
        await client.query('SELECT 1');
        return false;
      } catch (err) {
        return sqlStateOf(err) !== IN_FAILED_TRANSACTION;
      }
    },
    close: () => client.end(),
  };
}
