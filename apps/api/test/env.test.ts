import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultMigrationsDir, loadEnv, resolveMigrationsDir } from '../src/config/env.js';

const TEST_KEY_1 = randomBytes(32).toString('base64');
const TEST_KEY_2 = randomBytes(32).toString('base64');

function expectEnvErrorMatches(fn: () => unknown, pattern: RegExp): void {
  let caught: unknown;
  let threw = false;
  try {
    fn();
  } catch (err) {
    threw = true;
    caught = err;
  }
  expect(threw).toBe(true);
  const message = caught instanceof Error ? caught.message : String(caught);
  expect(pattern.test(message)).toBe(true);
}

describe('resolveMigrationsDir', () => {
  it('prefers explicit opts override over MIGRATIONS_DIR and default', () => {
    expect(resolveMigrationsDir('/custom/dir', { MIGRATIONS_DIR: '/env/dir' })).toBe('/custom/dir');
  });

  it('falls back to MIGRATIONS_DIR from env when override is omitted', () => {
    expect(resolveMigrationsDir(undefined, { MIGRATIONS_DIR: '/env/dir' })).toBe('/env/dir');
  });

  it('falls back to default migrations directory when both override and env are unset', () => {
    expect(resolveMigrationsDir(undefined, {})).toBe(defaultMigrationsDir());
  });
});

describe('loadEnv', () => {
  it('loads sensible defaults in development including auto-generated data key ring', () => {
    const env = loadEnv({});
    expect(env.nodeEnv).toBe('development');
    expect(env.port).toBe(3000);
    expect(env.cookieSecure).toBe(false);
    expect(env.trustProxy).toBe(false);
    expect(env.loginRateLimitPerMin).toBe(10);
    expect(env.adminLockTimeoutMs).toBe(5000);
    expect(env.migrationsDir).toBe(path.resolve(import.meta.dirname, '..', 'src', 'migrations'));
    expect(env.dataKeyCurrent).toBe(1);
    expect(env.dataKeys.get(1)?.length).toBe(32);
  });

  it('parses ADMIN_LOCK_TIMEOUT_MS and rejects invalid values', () => {
    expect(loadEnv({ ADMIN_LOCK_TIMEOUT_MS: '200' }).adminLockTimeoutMs).toBe(200);
    expect(() => loadEnv({ ADMIN_LOCK_TIMEOUT_MS: '0' })).toThrow(/ADMIN_LOCK_TIMEOUT_MS/);
    expect(() => loadEnv({ ADMIN_LOCK_TIMEOUT_MS: 'abc' })).toThrow(/ADMIN_LOCK_TIMEOUT_MS/);
  });

  it('throws naming DATABASE_URL when missing in production', () => {
    expectEnvErrorMatches(
      () =>
        loadEnv({
          NODE_ENV: 'production',
          APP_ORIGIN: 'https://vpm.example.com',
          DATA_KEYS: `1:${TEST_KEY_1}`,
          DATA_KEY_CURRENT: '1',
        }),
      /DATABASE_URL/,
    );
  });

  it('throws naming APP_ORIGIN when missing in production', () => {
    expectEnvErrorMatches(
      () =>
        loadEnv({
          NODE_ENV: 'production',
          DATABASE_URL: 'postgres://user:secret@localhost:5432/vpm',
          DATA_KEYS: `1:${TEST_KEY_1}`,
          DATA_KEY_CURRENT: '1',
        }),
      /APP_ORIGIN/,
    );
  });

  it('throws naming DATA_KEYS or DATA_KEY_CURRENT when missing or malformed in production', () => {
    const baseProd = {
      NODE_ENV: 'production',
      DATABASE_URL: 'postgres://user:secret@localhost:5432/vpm',
      APP_ORIGIN: 'https://vpm.example.com',
    };

    expectEnvErrorMatches(() => loadEnv(baseProd), /DATA_KEYS/);
    expectEnvErrorMatches(
      () => loadEnv({ ...baseProd, DATA_KEYS: `1:${TEST_KEY_1}` }),
      /DATA_KEY_CURRENT/,
    );
    expectEnvErrorMatches(
      () => loadEnv({ ...baseProd, DATA_KEYS: `1:${TEST_KEY_1}`, DATA_KEY_CURRENT: '2' }),
      /DATA_KEY_CURRENT/,
    );

    // Wrong key length (16 bytes instead of 32)
    const shortKey = randomBytes(16).toString('base64');
    let caught: Error | undefined;
    try {
      loadEnv({ ...baseProd, DATA_KEYS: `1:${shortKey}`, DATA_KEY_CURRENT: '1' });
    } catch (err) {
      caught = err as Error;
    }
    expect(caught !== undefined && /DATA_KEYS/.test(caught.message)).toBe(true);
    expect(caught?.message.includes(shortKey)).toBe(false);

    // Duplicate key id
    expectEnvErrorMatches(
      () =>
        loadEnv({
          ...baseProd,
          DATA_KEYS: `1:${TEST_KEY_1},1:${TEST_KEY_2}`,
          DATA_KEY_CURRENT: '1',
        }),
      /DATA_KEYS/,
    );

    // Out-of-range key id (> 255)
    expectEnvErrorMatches(
      () =>
        loadEnv({
          ...baseProd,
          DATA_KEYS: `256:${TEST_KEY_1}`,
          DATA_KEY_CURRENT: '256',
        }),
      /DATA_KEYS/,
    );
  });

  it('defaults COOKIE_SECURE to true and parses multiple DATA_KEYS in production', () => {
    const env = loadEnv({
      NODE_ENV: 'production',
      DATABASE_URL: 'postgres://user:secret@localhost:5432/vpm',
      APP_ORIGIN: 'https://vpm.example.com',
      TRUST_PROXY: '1',
      DATA_KEYS: `1:${TEST_KEY_1},2:${TEST_KEY_2}`,
      DATA_KEY_CURRENT: '2',
    });
    expect(env.cookieSecure).toBe(true);
    expect(env.trustProxy).toBe(1);
    expect(env.dataKeyCurrent).toBe(2);
    expect(env.dataKeys.size).toBe(2);
    expect(env.dataKeys.get(1)?.toString('base64') === TEST_KEY_1).toBe(true);
    expect(env.dataKeys.get(2)?.toString('base64') === TEST_KEY_2).toBe(true);
  });

  it('does not leak invalid variable values in error message', () => {
    const secret = 'super-secret-bad-port';
    let caught: Error | undefined;
    try {
      loadEnv({ PORT: secret });
    } catch (err) {
      caught = err as Error;
    }
    expect(caught).toBeDefined();
    expect(caught !== undefined && /PORT/.test(caught.message)).toBe(true);
    expect(caught?.message.includes(secret)).toBe(false);
  });
});
