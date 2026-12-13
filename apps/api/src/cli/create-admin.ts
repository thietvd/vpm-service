import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { eq } from 'drizzle-orm';
import { ApiError } from '../common/errors.js';
import { loadEnv } from '../config/env.js';
import { createDb, type Db } from '../db/client.js';
import { getPgError } from '../db/pg-utils.js';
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

export function parseCreateAdminArgs(argv: string[]): CreateAdminOptions {
  const cleaned = argv[0] === '--' ? argv.slice(1) : argv;
  const { values } = parseArgs({
    args: cleaned,
    options: {
      username: { type: 'string' },
      'full-name': { type: 'string' },
    },
    strict: true,
    allowPositionals: false,
  });

  const rawUsername = values.username?.normalize('NFC').trim();
  const rawFullName = values['full-name']?.normalize('NFC').trim();

  if (!rawUsername || rawUsername.length > 128) {
    throw new Error('Missing or invalid --username (1..128 chars)');
  }
  if (!rawFullName || rawFullName.length > 200) {
    throw new Error('Missing or invalid --full-name (1..200 chars)');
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
    const [adminRole] = await tx.select().from(roles).where(eq(roles.code, 'ADMIN')).limit(1);
    if (!adminRole) {
      throw new Error('Seeded role ADMIN not found; run database migrations first');
    }

    const [existing] = await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.username, username))
      .limit(1);
    if (existing) {
      throw new ApiError(409, 'CONFLICT', `Username "${username}" already exists`, {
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
        throw new ApiError(409, 'CONFLICT', `Username "${username}" already exists`, {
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

async function runCli(): Promise<void> {
  const opts = parseCreateAdminArgs(process.argv.slice(2));
  const env = loadEnv();
  const dbCfg = env.databaseUrl
    ? ({ kind: 'pg', url: env.databaseUrl } as const)
    : ({
        kind: 'pglite',
        ...(env.pgliteDir !== undefined ? { dataDir: env.pgliteDir } : {}),
      } as const);

  const handle = await createDb(dbCfg, { migrationsDir: env.migrationsDir });
  try {
    await handle.migrate();
    const result = await createAdminUser(handle.db, new AuditService(), opts);
    process.stdout.write(
      `Created ADMIN user "${result.username}" (id=${result.userId}).\nTemporary password (shown once): ${result.tempPassword}\n`,
    );
  } finally {
    await handle.close();
  }
}

const invokedPath = process.argv[1];
if (invokedPath !== undefined && import.meta.url === pathToFileURL(invokedPath).href) {
  runCli().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`Error: ${message}\n`);
    process.exitCode = 1;
  });
}
