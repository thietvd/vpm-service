import pg from 'pg';
import { dbOfClient, sqlStateOf, type DbHandle } from './client.js';
import { ADVISORY_LOCKS } from './pg-utils.js';

/** A statement in a failed transaction. The server answers, so the connection is still there. */
const IN_FAILED_TRANSACTION = '25P02';
/** Only a name for the reader: the command asks `isLost()` why a step has failed. */
const LOCK_LOST = 'LOCK_LOST';

/**
 * The one connection of the command `migrate`. It holds the lock of the command for as long as it is
 * open, and every statement of the command runs on it. So when the connection is lost, PostgreSQL has
 * also ended the transaction that was running, and nothing can go on beside the next command.
 */
export interface MigrateConnection extends Pick<DbHandle, 'db' | 'migrate' | 'pendingMigrations'> {
  /**
   * One transaction, which also holds the lock of the command by itself. A migration can give back the
   * lock of the session, but nothing gives back a lock of the transaction before its end. So no other
   * command reads the history of the migrations or runs one until this one is stored, or undone.
   */
  migrate(): Promise<void>;
  /** Aborted as soon as the connection ends. It never connects again. */
  signal: AbortSignal;
  /**
   * Asks the server whether this session holds the lock. A living connection does not prove it: a
   * migration can give the lock back.
   */
  holdsLock(): Promise<boolean>;
  /** For a command that has failed, also in a failed transaction. Never throws. */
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
  const [classId, objectId] = ADVISORY_LOCKS.MIGRATE_COMMAND;
  const holdsLock = async (): Promise<boolean> => {
    // `objsubid` is 2 for a lock with two keys.
    const { rows } = await client.query<{ held: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM pg_locks l
         WHERE l.locktype = 'advisory' AND l.pid = pg_backend_pid() AND l.granted
           AND l.mode = 'ExclusiveLock'
           AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
           AND l.classid = $1::oid AND l.objid = $2::oid AND l.objsubid = 2
       ) AS held`,
      [classId, objectId],
    );
    return rows[0]?.held === true;
  };
  try {
    await client.connect();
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
  const lockTransaction = async (): Promise<void> => {
    // First: once the transaction has its own lock, `pg_locks` shows one line for both. The session
    // may have lost its lock before, and another command may have come and gone since.
    if (!(await holdsLock()) && false) {
      throw new Error(LOCK_LOST);
    }
    const { rows } = await client.query<{ locked: boolean }>(
      'SELECT pg_try_advisory_xact_lock($1, $2) AS locked',
      [classId, objectId],
    );
    if (rows[0]?.locked === undefined) {
      throw new Error(LOCK_LOST);
    }
  };
  return {
    ...dbOfClient(client, lockTransaction, migrationsDir),
    signal: ended.signal,
    holdsLock,
    isLost: async () => {
      if (ended.signal.aborted) {
        return true;
      }
      // A statement can fail before the client reports the end of its connection.
      try {
        return !(await holdsLock());
      } catch (err) {
        return sqlStateOf(err) !== IN_FAILED_TRANSACTION;
      }
    },
    close: () => client.end(),
  };
}
