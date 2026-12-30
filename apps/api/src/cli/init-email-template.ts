import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { TPBANK_TMS_TEMPLATE } from '@vpm/email-parser';
import { ApiError } from '../common/errors.js';
import { maskPii } from '../common/mask-pii.js';
import { loadEnv, type Env } from '../config/env.js';
import { createDb, type Db, type DbConfig, type DbHandle } from '../db/client.js';
import { getPgError, idParamSchema } from '../db/pg-utils.js';
import { AuditService } from '../modules/m1-platform/core/audit.service.js';
import { CallerVerificationService } from '../modules/m1-platform/core/caller-verification.service.js';
import { PermissionService } from '../modules/m1-platform/core/permission.service.js';
import { ScopeService } from '../modules/m1-platform/core/scope.service.js';
import { SessionService } from '../modules/m1-platform/core/session.service.js';
import { SettingsService } from '../modules/m1-platform/core/settings.service.js';
import { CustomersService } from '../modules/m2-customers/customers.service.js';
import { EmailTemplateService } from '../modules/m5-tickets/email/email-template.service.js';
import { CliUsageError } from './create-admin.js';

const TEMPLATE_CODE = 'tpbank-tms';
const TEMPLATE_NAME = 'TPBank TMS';

export function parseInitEmailTemplateArgs(argv: string[]): { customerId: number } {
  const cleaned = argv[0] === '--' ? argv.slice(1) : argv;
  let raw: string | undefined;
  try {
    raw = parseArgs({
      args: cleaned,
      options: { 'customer-id': { type: 'string' } },
      strict: true,
      allowPositionals: false,
    }).values['customer-id'];
  } catch {
    throw new CliUsageError('Invalid arguments. Usage: --customer-id <id>');
  }
  const parsed = idParamSchema.safeParse(raw?.trim());
  if (!parsed.success) {
    throw new CliUsageError('Missing or invalid --customer-id (positive integer)');
  }
  return { customerId: parsed.data };
}

function createTemplateService(db: Db, env: Env): EmailTemplateService {
  const audit = new AuditService();
  const sessions = new SessionService(db, new SettingsService(db, audit));
  const permissions = new PermissionService(db);
  const callers = new CallerVerificationService(env, sessions, permissions, new ScopeService(db));
  const customers = new CustomersService(db, audit, callers);
  return new EmailTemplateService(db, customers, audit, callers, sessions, permissions);
}

/** Returns the line to print. Throws when the template cannot belong to this customer. */
async function initTemplate(service: EmailTemplateService, customerId: number): Promise<string> {
  const existing = await service.findByCode(TEMPLATE_CODE);
  if (existing) {
    if (existing.customer_id !== customerId) {
      throw new ApiError(409, 'CONFLICT', 'Email template belongs to another customer');
    }
    return `Template "${TEMPLATE_CODE}" already exists (id=${existing.id}, mode=${existing.mode}). Nothing changed.`;
  }
  const created = await service.create(
    { userId: null, source: 'SYSTEM' },
    { customerId, code: TEMPLATE_CODE, name: TEMPLATE_NAME, definition: TPBANK_TMS_TEMPLATE },
  );
  return `Created template "${created.code}" (id=${created.id}, mode=${created.mode}).`;
}

function formatSafeCliError(err: unknown): string {
  if (err instanceof CliUsageError || err instanceof ApiError) {
    return maskPii(err.message);
  }
  const code = getPgError(err)?.code;
  if (code !== undefined && /^[0-9A-Z]{5}$/.test(code)) {
    return `Database error while creating the email template (PG code: ${code})`;
  }
  return 'Failed to create the email template due to an unexpected error';
}

export interface RunInitEmailTemplateCliOptions {
  stdout?: (chunk: string) => void;
  stderr?: (chunk: string) => void;
  createDbFn?: (cfg: DbConfig, opts?: { migrationsDir?: string }) => Promise<DbHandle>;
}

export async function runInitEmailTemplateCli(
  argv: string[],
  rawEnv: NodeJS.ProcessEnv = process.env,
  opts?: RunInitEmailTemplateCliOptions,
): Promise<number> {
  const writeOut = opts?.stdout ?? ((s: string) => process.stdout.write(s));
  const writeErr = opts?.stderr ?? ((s: string) => process.stderr.write(s));
  const openDb = opts?.createDbFn ?? createDb;

  let customerId: number;
  let env: Env;
  try {
    ({ customerId } = parseInitEmailTemplateArgs(argv));
    env = loadEnv(rawEnv);
  } catch (err: unknown) {
    const isEnvError =
      err instanceof Error &&
      (err.message.startsWith('Invalid environment variable:') ||
        err.message.startsWith('Missing required environment variable:'));
    writeErr(`Error: ${isEnvError ? maskPii(err.message) : formatSafeCliError(err)}\n`);
    return 1;
  }

  if (env.databaseUrl === undefined && env.pgliteDir === undefined) {
    writeErr(
      'Error: Either DATABASE_URL or PGLITE_DIR must be configured to persist the email template.\n',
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
    // Only the API runs migrations.
    if ((await handle.pendingMigrations()) !== 0) {
      writeErr('Error: The database has pending migrations. Start the API first.\n');
      return 1;
    }
    writeOut(`${await initTemplate(createTemplateService(handle.db, env), customerId)}\n`);
    return 0;
  } catch (err: unknown) {
    writeErr(`Error: ${formatSafeCliError(err)}\n`);
    return 1;
  } finally {
    await handle?.close();
  }
}

const invokedPath = process.argv[1];
if (invokedPath !== undefined && import.meta.url === pathToFileURL(invokedPath).href) {
  runInitEmailTemplateCli(process.argv.slice(2), process.env)
    .then((code) => {
      process.exitCode = code;
    })
    .catch(() => {
      process.stderr.write(
        'Error: Failed to create the email template due to an unexpected error\n',
      );
      process.exitCode = 1;
    });
}
