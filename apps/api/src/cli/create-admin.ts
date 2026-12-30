import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { eq } from 'drizzle-orm';
import { ApiError } from '../common/errors.js';
import { maskPii } from '../common/mask-pii.js';
import { loadEnv } from '../config/env.js';
import { createDb, type Db, type DbConfig, type DbHandle } from '../db/client.js';
import { ADVISORY_LOCKS, acquireAdvisoryXactLock, getPgError } from '../db/pg-utils.js';
import { MigrationsPendingError, prepareDb } from '../db/prepare-db.js';
import { auditDiff } from '../modules/m1-platform/core/audit-diff.js';
import { AuditService } from '../modules/m1-platform/core/audit.service.js';
import { generateTempPassword, hashPassword } from '../modules/m1-platform/core/password.js';
import { roles, userRoles, users } from '../modules/m1-platform/schema.js';

export interface CreateAdminOptions {
  username: string;
  fullName: string;
}

export interface CreatedAdminResult {
  userId: number;
  username: string;
  fullName: string;
  tempPassword: string;
}

export class CliUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CliUsageError';
  }
}

export function parseCreateAdminArgs(argv: string[]): CreateAdminOptions {
  const cleaned = argv[0] === '--' ? argv.slice(1) : argv;
  let values: { username?: string | undefined; 'full-name'?: string | undefined };
  try {
    ({ values } = parseArgs({
      args: cleaned,
      options: {
        username: { type: 'string' },
        'full-name': { type: 'string' },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch {
    throw new CliUsageError('Invalid arguments. Usage: --username <username> --full-name <name>');
  }

  const rawUsername = values.username?.normalize('NFC').trim();
  const rawFullName = values['full-name']?.normalize('NFC').trim();

  if (!rawUsername || rawUsername.length > 128) {
    throw new CliUsageError('Missing or invalid --username (1..128 chars)');
  }
  if (!rawFullName || rawFullName.length > 200) {
    throw new CliUsageError('Missing or invalid --full-name (1..200 chars)');
  }

  return {
    username: rawUsername,
    fullName: rawFullName,
  };
}

export async function createAdminUser(
  db: Db,
  auditService: AuditService,
  opts: CreateAdminOptions,
): Promise<CreatedAdminResult> {
  const username = opts.username.normalize('NFC').trim().toLowerCase();
  const fullName = opts.fullName.normalize('NFC').trim();

  if (username.length === 0 || username.length > 128) {
    throw new ApiError(400, 'VALIDATION_FAILED', 'Invalid username');
  }
  if (fullName.length === 0 || fullName.length > 200) {
    throw new ApiError(400, 'VALIDATION_FAILED', 'Invalid full_name');
  }

  const tempPassword = generateTempPassword();
  const passwordHash = await hashPassword(tempPassword);

  const userId = await db.transaction(async (tx) => {
    // C1: Acquire global RBAC_ADMIN advisory lock first in CLI admin creation too.
    await acquireAdvisoryXactLock(tx, ADVISORY_LOCKS.RBAC_ADMIN);

    const [adminRole] = await tx.select().from(roles).where(eq(roles.code, 'ADMIN')).limit(1);
    if (!adminRole) {
      throw new ApiError(
        500,
        'INTERNAL_ERROR',
        'Seeded role ADMIN not found; run database migrations first',
      );
    }

    const [existing] = await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.username, username))
      .limit(1);
    if (existing) {
      throw new ApiError(409, 'CONFLICT', 'Username already exists', {
        field: 'username',
      });
    }

    const now = new Date();
    let created: typeof users.$inferSelect | undefined;
    try {
      [created] = await tx
        .insert(users)
        .values({
          username,
          full_name: fullName,
          email: null,
          phone: null,
          password_hash: passwordHash,
          must_change_password: true,
          all_stations: true,
          team_id: null,
          customer_id: null,
          locked: false,
          failed_login_count: 0,
          locked_until: null,
          last_login_at: null,
          locale: 'vi',
          created_at: now,
          created_by: null,
          updated_at: now,
          updated_by: null,
        })
        .returning();
    } catch (err: unknown) {
      const pgErr = getPgError(err);
      if (pgErr?.code === '23505') {
        throw new ApiError(409, 'CONFLICT', 'Username already exists', {
          field: 'username',
        });
      }
      throw err;
    }

    if (!created) {
      throw new Error('Failed to create admin user');
    }

    await tx.insert(userRoles).values({
      user_id: created.id,
      role_id: adminRole.id,
      created_at: now,
      created_by: null,
      updated_at: now,
      updated_by: null,
    });

    const diff = auditDiff('user', created.id, null, {
      ...created,
      roles: ['ADMIN'],
    });
    await auditService.write(tx, { userId: null, source: 'SYSTEM' }, diff);

    return created.id;
  });

  return {
    userId,
    username,
    fullName,
    tempPassword,
  };
}

function formatSafeCliError(err: unknown): string {
  if (err instanceof CliUsageError) {
    return maskPii(err.message);
  }
  if (err instanceof ApiError) {
    if (err.code === 'CONFLICT') {
      return 'Username already exists';
    }
    if (err.code === 'VALIDATION_FAILED') {
      return 'Invalid username or full name';
    }
    return maskPii(err.message);
  }
  if (err instanceof MigrationsPendingError) {
    return err.message;
  }
  const pgErr = getPgError(err);
  if (pgErr?.code && /^[0-9A-Z]{5}$/.test(pgErr.code)) {
    return `Database error while creating ADMIN user (PG code: ${pgErr.code})`;
  }
  return 'Failed to create ADMIN user due to an unexpected error';
}

export interface RunCreateAdminCliOptions {
  stdout?: (chunk: string) => void;
  stderr?: (chunk: string) => void;
  createDbFn?: (cfg: DbConfig, opts?: { migrationsDir?: string }) => Promise<DbHandle>;
  createAdminFn?: typeof createAdminUser;
}

export async function runCreateAdminCli(
  argv: string[],
  rawEnv: NodeJS.ProcessEnv = process.env,
  opts?: RunCreateAdminCliOptions,
): Promise<number> {
  const writeOut = opts?.stdout ?? ((s: string) => process.stdout.write(s));
  const writeErr = opts?.stderr ?? ((s: string) => process.stderr.write(s));
  const openDb = opts?.createDbFn ?? createDb;
  const doCreateAdmin = opts?.createAdminFn ?? createAdminUser;

  let parsedArgs: CreateAdminOptions;
  let env: ReturnType<typeof loadEnv>;
  try {
    parsedArgs = parseCreateAdminArgs(argv);
    env = loadEnv(rawEnv);
  } catch (err: unknown) {
    const safeMsg =
      err instanceof CliUsageError
        ? maskPii(err.message)
        : err instanceof Error &&
            (err.message.startsWith('Invalid environment variable:') ||
              err.message.startsWith('Missing required environment variable:'))
          ? maskPii(err.message)
          : formatSafeCliError(err);
    writeErr(`Error: ${safeMsg}\n`);
    return 1;
  }

  // A8: Refuse to run against an ephemeral in-memory database when neither DATABASE_URL nor
  // PGLITE_DIR is configured.
  if (env.databaseUrl === undefined && env.pgliteDir === undefined) {
    writeErr(
      'Error: Either DATABASE_URL or PGLITE_DIR must be configured to persist the ADMIN user.\n',
    );
    return 1;
  }

  const dbCfg: DbConfig =
    env.databaseUrl !== undefined
      ? { kind: 'pg', url: env.databaseUrl }
      : { kind: 'pglite', dataDir: env.pgliteDir! };

  let handle: DbHandle | undefined;
  try {
    handle = await openDb(dbCfg, { migrationsDir: env.migrationsDir });
    await prepareDb(handle, env.migrateOnStart);
    const result = await doCreateAdmin(handle.db, new AuditService(), parsedArgs);
    writeOut(
      `Created ADMIN user "${result.username}" (id=${result.userId}).\nTemporary password (shown once): ${result.tempPassword}\n`,
    );
    return 0;
  } catch (err: unknown) {
    writeErr(`Error: ${formatSafeCliError(err)}\n`);
    return 1;
  } finally {
    if (handle) {
      await handle.close();
    }
  }
}

const invokedPath = process.argv[1];
if (invokedPath !== undefined && import.meta.url === pathToFileURL(invokedPath).href) {
  runCreateAdminCli(process.argv.slice(2), process.env)
    .then((code) => {
      process.exitCode = code;
    })
    .catch(() => {
      process.stderr.write('Error: Failed to create ADMIN user due to an unexpected error\n');
      process.exitCode = 1;
    });
}
