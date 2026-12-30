import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { loadDataKeyRing } from '../common/crypto.js';

export const ENV = Symbol('ENV');

export type NodeEnv = 'development' | 'test' | 'production';

export interface Env {
  nodeEnv: NodeEnv;
  port: number;
  databaseUrl: string | undefined;
  pgliteDir: string | undefined;
  appOrigin: string | undefined;
  cookieSecure: boolean;
  trustProxy: boolean | number | string;
  loginRateLimitPerMin: number;
  adminLockTimeoutMs: number;
  migrationsDir: string;
  /** `false`: the process never changes the database structure, also not the one of pg-boss. */
  migrateOnStart: boolean;
  dataKeys: ReadonlyMap<number, Buffer>;
  dataKeyCurrent: number;
  s3:
    | {
        endpoint: string;
        region: string;
        bucket: string;
        accessKeyId: string;
        secretAccessKey: string;
        forcePathStyle: boolean;
      }
    | undefined;
  emlDir: string | undefined;
  emailSystemSenders: readonly string[];
}

const VALID_NODE_ENVS = new Set<string>(['development', 'test', 'production']);
const S3_REQUIRED_KEYS = [
  'S3_ENDPOINT',
  'S3_BUCKET',
  'S3_ACCESS_KEY_ID',
  'S3_SECRET_ACCESS_KEY',
] as const;
const emailValidator = z.email().max(254);

function findApiPackageRoot(): string {
  let dir = import.meta.dirname;
  for (let i = 0; i < 5; i += 1) {
    if (fs.existsSync(path.join(dir, 'package.json'))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }
  return path.resolve(import.meta.dirname, '..', '..');
}

export function defaultMigrationsDir(): string {
  return path.resolve(findApiPackageRoot(), 'src', 'migrations');
}

function readOptional(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const raw = env[key];
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function resolveMigrationsDir(
  override?: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const trimmedOverride = override?.trim();
  if (trimmedOverride && trimmedOverride.length > 0) {
    return trimmedOverride;
  }
  return readOptional(env, 'MIGRATIONS_DIR') ?? defaultMigrationsDir();
}

function parseInteger(
  env: NodeJS.ProcessEnv,
  key: string,
  defaultValue: number,
  min: number,
  max: number,
): number {
  const raw = readOptional(env, key);
  if (raw === undefined) {
    return defaultValue;
  }
  if (!/^\d+$/.test(raw)) {
    throw new Error(`Invalid environment variable: ${key}`);
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`Invalid environment variable: ${key}`);
  }
  return parsed;
}

function parseBoolean(env: NodeJS.ProcessEnv, key: string, defaultValue: boolean): boolean {
  const raw = readOptional(env, key);
  if (raw === undefined) {
    return defaultValue;
  }
  const lower = raw.toLowerCase();
  if (lower === 'true' || lower === '1') {
    return true;
  }
  if (lower === 'false' || lower === '0') {
    return false;
  }
  throw new Error(`Invalid environment variable: ${key}`);
}

function parseTrustProxy(env: NodeJS.ProcessEnv): boolean | number | string {
  const raw = readOptional(env, 'TRUST_PROXY');
  if (raw === undefined) {
    return false;
  }
  const lower = raw.toLowerCase();
  if (lower === 'false' || lower === '0') {
    return false;
  }
  if (lower === 'true') {
    return true;
  }
  if (/^\d+$/.test(raw)) {
    return Number(raw);
  }
  return raw;
}

function readRequired(env: NodeJS.ProcessEnv, key: string): string {
  const value = readOptional(env, key);
  if (value === undefined) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value;
}

/** https (ngoài production cả http); không kèm query, hash, tên hay mật khẩu. */
function isValidS3Endpoint(endpoint: string, isProd: boolean): boolean {
  if (!URL.canParse(endpoint)) {
    return false;
  }
  const url = new URL(endpoint);
  return (
    (url.protocol === 'https:' || (!isProd && url.protocol === 'http:')) &&
    url.search === '' &&
    url.hash === '' &&
    url.username === '' &&
    url.password === ''
  );
}

function parseS3(env: NodeJS.ProcessEnv, isProd: boolean): Env['s3'] {
  const forcePathStyle = parseBoolean(env, 'S3_FORCE_PATH_STYLE', true);
  if (!isProd && S3_REQUIRED_KEYS.every((key) => readOptional(env, key) === undefined)) {
    return undefined;
  }
  const endpoint = readRequired(env, 'S3_ENDPOINT');
  const bucket = readRequired(env, 'S3_BUCKET');
  const accessKeyId = readRequired(env, 'S3_ACCESS_KEY_ID');
  const secretAccessKey = readRequired(env, 'S3_SECRET_ACCESS_KEY');

  if (!isValidS3Endpoint(endpoint, isProd)) {
    throw new Error('Invalid environment variable: S3_ENDPOINT');
  }

  return {
    endpoint,
    region: readOptional(env, 'S3_REGION') ?? 'us-east-1',
    bucket,
    accessKeyId,
    secretAccessKey,
    forcePathStyle,
  };
}

function parseEmailList(env: NodeJS.ProcessEnv, key: string): string[] {
  const raw = readOptional(env, key);
  if (raw === undefined) {
    return [];
  }
  return raw.split(',').map((entry) => {
    const parsed = emailValidator.safeParse(entry.trim().toLowerCase());
    if (!parsed.success) {
      throw new Error(`Invalid environment variable: ${key}`);
    }
    return parsed.data;
  });
}

export function loadEnv(env: NodeJS.ProcessEnv = process.env): Env {
  const rawNodeEnv = readOptional(env, 'NODE_ENV') ?? 'development';
  if (!VALID_NODE_ENVS.has(rawNodeEnv)) {
    throw new Error('Invalid environment variable: NODE_ENV');
  }
  const nodeEnv = rawNodeEnv as NodeEnv;
  const isProd = nodeEnv === 'production';

  const port = parseInteger(env, 'PORT', 3000, 0, 65535);
  const databaseUrl = readOptional(env, 'DATABASE_URL');
  const pgliteDir = databaseUrl === undefined ? readOptional(env, 'PGLITE_DIR') : undefined;
  const appOrigin = readOptional(env, 'APP_ORIGIN');

  if (isProd && databaseUrl === undefined) {
    throw new Error('Missing required environment variable: DATABASE_URL');
  }
  if (isProd && appOrigin === undefined) {
    throw new Error('Missing required environment variable: APP_ORIGIN');
  }

  const cookieSecure = parseBoolean(env, 'COOKIE_SECURE', isProd);
  const trustProxy = parseTrustProxy(env);
  const loginRateLimitPerMin = parseInteger(env, 'LOGIN_RATE_LIMIT_PER_MIN', 10, 0, 10000);
  const adminLockTimeoutMs = parseInteger(env, 'ADMIN_LOCK_TIMEOUT_MS', 5000, 1, 300000);
  const migrationsDir = resolveMigrationsDir(undefined, env);
  const migrateOnStart = parseBoolean(env, 'MIGRATE_ON_START', true);
  const s3 = parseS3(env, isProd);
  const emlDir = isProd ? undefined : readOptional(env, 'EML_DIR');
  const emailSystemSenders = parseEmailList(env, 'EMAIL_SYSTEM_SENDERS');
  // Thư đã lưu phải đọc lại được sau khi khởi động lại: không dùng bộ khóa tạm.
  if ((s3 !== undefined || emlDir !== undefined) && readOptional(env, 'DATA_KEYS') === undefined) {
    throw new Error('Missing required environment variable: DATA_KEYS');
  }
  const dataKeyRing = loadDataKeyRing(env, isProd);

  return {
    nodeEnv,
    port,
    databaseUrl,
    pgliteDir,
    appOrigin,
    cookieSecure,
    trustProxy,
    loginRateLimitPerMin,
    adminLockTimeoutMs,
    migrationsDir,
    migrateOnStart,
    dataKeys: dataKeyRing.keys,
    dataKeyCurrent: dataKeyRing.currentKeyId,
    s3,
    emlDir,
    emailSystemSenders,
  };
}
