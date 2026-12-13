import path from 'node:path';
import { processBatch } from '@vpm/email-parser';
import { toVnIso } from '@vpm/shared';
import { describe, expect, it } from 'vitest';
import { loadEnv } from '../src/config/env.js';

describe('workspace source resolution in Vitest', () => {
  it('resolves @vpm/shared and @vpm/email-parser from src without requiring dist/', () => {
    expect(typeof toVnIso).toBe('function');
    expect(typeof processBatch).toBe('function');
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
    expect(env.migrationsDir).toBe(path.resolve(import.meta.dirname, '..', 'src', 'migrations'));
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
