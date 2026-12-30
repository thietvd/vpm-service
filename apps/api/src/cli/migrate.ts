import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { AppRoleError, applyAppGrants, assertAppRole, markNotReady } from '../db/app-grants.js';
import { hasSafeQueueTables, hasWaitingBuilds } from '../db/boss-checks.js';
import { sqlStateOf } from '../db/client.js';
import { openMigrateConnection, type MigrateConnection } from '../db/migrate-connection.js';

type MigrateStep = 'ROLE' | 'MIGRATE' | 'BOSS_MIGRATE' | 'BOSS_DOCTOR' | 'GRANTS' | 'VERIFY';

/**
 * Carries a step and a code, never the error behind it: that one can hold the address of the
 * database, a password, a statement or the output of pg-boss.
 */
export class MigrateError extends Error {
  constructor(step: MigrateStep, code: string) {
    super(`${step} ${code}`);
    this.name = 'MigrateError';
  }
}

/** A step found something wrong. The message is the code. */
class StepError extends Error {}

function codeOf(err: unknown): string {
  if (err instanceof AppRoleError || err instanceof StepError) {
    return err.message;
  }
  const code = sqlStateOf(err);
  // Drizzle puts the error of the server in `cause`.
  return code === 'UNKNOWN' && err instanceof Error ? sqlStateOf(err.cause) : code;
}

const PG_BOSS_CLI = 'pg-boss/dist/cli.js';
/** The output is thrown away, but a long one must not end the command. */
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

/**
 * Runs a command of pg-boss, on a connection of its own, until `signal` stops it. Returns `null` when
 * it ends well, otherwise why it did not.
 */
function runPgBoss(
  command: 'migrate' | 'doctor',
  url: string,
  signal: AbortSignal,
): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [createRequire(import.meta.url).resolve(PG_BOSS_CLI), command],
      {
        env: {
          PGBOSS_DATABASE_URL: url,
          ...(process.env['PATH'] !== undefined ? { PATH: process.env['PATH'] } : {}),
        },
        maxBuffer: MAX_OUTPUT_BYTES,
        signal,
      },
      (err) => {
        if (err === null) {
          resolve(null);
        } else if (typeof err.code === 'number') {
          resolve(`EXIT_${err.code}`);
        } else {
          // A signal leaves no exit code. A string is a code of Node: the command never ran.
          resolve(typeof err.code === 'string' ? 'EXIT_UNKNOWN' : 'EXIT_SIGNAL');
        }
      },
    );
  });
}

/**
 * Brings the structure of the database up to date and gives the role of the application its rights.
 * From `markNotReady` until the commit of `applyAppGrants`, the API and the worker do not start, and
 * their role can write nothing.
 *
 * Only one command at a time works on a database. When it no longer holds the lock, it stops with
 * `LOCK_LOST` and gives no rights.
 */
export async function migrateDatabase(opts: {
  url: string;
  migrationsDir?: string;
  /** Only for tests. */
  appRole?: string;
}): Promise<void> {
  const { url, migrationsDir, appRole } = opts;
  let step: MigrateStep = 'ROLE';
  let connection: MigrateConnection | null = null;
  try {
    const opened = await openMigrateConnection(url, migrationsDir);
    if (opened === null) {
      throw new StepError('BUSY');
    }
    connection = opened;
    const { db, signal } = opened;
    const assertLocked = async (): Promise<void> => {
      if (!(await opened.holdsLock())) {
        throw new StepError('LOCK_LOST');
      }
    };
    // First: with the wrong role, nothing changes.
    await assertAppRole(db, appRole);
    await markNotReady(db, appRole);

    step = 'MIGRATE';
    const { createDb } = await import('../db/client.js');
    const other = await createDb({ kind: 'pg', url }, migrationsDir ? { migrationsDir } : {});
    try {
      await other.migrate();
    } finally {
      await other.close();
    }
    await assertLocked();

    step = 'BOSS_MIGRATE';
    if (!(await hasSafeQueueTables(db))) {
      throw new StepError('QUEUE_UNSAFE');
    }
    await assertLocked();
    const failure = await runPgBoss('migrate', url, signal);
    if (failure !== null) {
      throw new StepError(failure);
    }

    // `migrate` stores the new version before it builds the last indexes. When such a build fails,
    // the next `migrate` finds the new version and reports success; only `doctor` sees the gap.
    step = 'BOSS_DOCTOR';
    if (await hasWaitingBuilds(db)) {
      throw new StepError('BUILDING');
    }
    await assertLocked();
    if ((await runPgBoss('doctor', url, signal)) !== null) {
      throw new StepError('DRIFT');
    }

    step = 'GRANTS';
    await applyAppGrants(db, appRole, async () => {
      step = 'VERIFY';
      if ((await opened.pendingMigrations()) !== 0) {
        throw new StepError('PENDING');
      }
      // The last statement before the commit.
      await assertLocked();
    });
  } catch (err) {
    const isLost = connection !== null && (await connection.isLost());
    throw new MigrateError(step, isLost ? 'LOCK_LOST' : codeOf(err));
  } finally {
    // The work is done or has failed already; the reason of a failed close may not be printed.
    await connection?.close().catch(() => undefined);
  }
}

export interface RunMigrateCliOptions {
  stdout?: (chunk: string) => void;
  stderr?: (chunk: string) => void;
  migrateFn?: typeof migrateDatabase;
}

/** Reads `DATABASE_URL` and nothing else: this command gets no key and no other secret. */
export async function runMigrateCli(
  rawEnv: NodeJS.ProcessEnv = process.env,
  opts?: RunMigrateCliOptions,
): Promise<number> {
  const writeOut = opts?.stdout ?? ((s: string) => process.stdout.write(s));
  const writeErr = opts?.stderr ?? ((s: string) => process.stderr.write(s));

  const url = rawEnv['DATABASE_URL']?.trim();
  if (!url) {
    writeErr('Missing required environment variable: DATABASE_URL\n');
    return 1;
  }
  try {
    await (opts?.migrateFn ?? migrateDatabase)({ url });
  } catch (err: unknown) {
    writeErr(`${err instanceof MigrateError ? err.message : 'UNKNOWN'}\n`);
    return 1;
  }
  writeOut('Database ready\n');
  return 0;
}

/** Node prints an error that nobody caught, with its message. This keeps it silent. */
export function exitOnUncaughtError(
  proc: Pick<NodeJS.Process, 'on' | 'exit'> & { stderr: { write(chunk: string): unknown } },
): void {
  // Node also reports a rejection that nobody handled here.
  proc.on('uncaughtException', () => {
    proc.stderr.write('UNKNOWN\n');
    proc.exit(1);
  });
}

const invokedPath = process.argv[1];
if (invokedPath !== undefined && import.meta.url === pathToFileURL(invokedPath).href) {
  // The listener of Node prints every warning. `pg` makes one for some values of `sslmode`.
  process.removeAllListeners('warning');
  exitOnUncaughtError(process);
  process.exitCode = await runMigrateCli();
}
