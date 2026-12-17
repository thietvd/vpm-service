import fs from 'node:fs';
import path from 'node:path';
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
  dataKeys: ReadonlyMap<number, Buffer>;
  dataKeyCurrent: number;
}

const VALID_NODE_ENVS = new Set<string>(['development', 'test', 'production']);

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
    dataKeys: dataKeyRing.keys,
    dataKeyCurrent: dataKeyRing.currentKeyId,
  };
}
