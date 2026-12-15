import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultMigrationsDir, loadEnv, resolveMigrationsDir } from '../src/config/env.js';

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
  it('loads sensible defaults in development', () => {
    const env = loadEnv({});
    expect(env.nodeEnv).toBe('development');
    expect(env.port).toBe(3000);
    expect(env.cookieSecure).toBe(false);
    expect(env.trustProxy).toBe(false);
    expect(env.loginRateLimitPerMin).toBe(10);
    expect(env.adminLockTimeoutMs).toBe(5000);
    expect(env.migrationsDir).toBe(path.resolve(import.meta.dirname, '..', 'src', 'migrations'));
  });

  it('parses ADMIN_LOCK_TIMEOUT_MS and rejects invalid values', () => {
    expect(loadEnv({ ADMIN_LOCK_TIMEOUT_MS: '200' }).adminLockTimeoutMs).toBe(200);
    expect(() => loadEnv({ ADMIN_LOCK_TIMEOUT_MS: '0' })).toThrow(/ADMIN_LOCK_TIMEOUT_MS/);
    expect(() => loadEnv({ ADMIN_LOCK_TIMEOUT_MS: 'abc' })).toThrow(/ADMIN_LOCK_TIMEOUT_MS/);
  });

  it('throws naming DATABASE_URL when missing in production', () => {
    expect(() =>
      loadEnv({
        NODE_ENV: 'production',
        APP_ORIGIN: 'https://vpm.example.com',
      }),
    ).toThrow(/DATABASE_URL/);
  });

  it('throws naming APP_ORIGIN when missing in production', () => {
    expect(() =>
      loadEnv({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgres://user:secret@localhost:5432/vpm',
      }),
    ).toThrow(/APP_ORIGIN/);
  });

  it('defaults COOKIE_SECURE to true in production', () => {
    const env = loadEnv({
      NODE_ENV: 'production',
      DATABASE_URL: 'postgres://user:secret@localhost:5432/vpm',
      APP_ORIGIN: 'https://vpm.example.com',
      TRUST_PROXY: '1',
    });
    expect(env.cookieSecure).toBe(true);
    expect(env.trustProxy).toBe(1);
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
    expect(caught?.message).toMatch(/PORT/);
    expect(caught?.message).not.toContain(secret);
  });
});
