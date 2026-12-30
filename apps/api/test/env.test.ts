import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { expectSafe } from '../../web/e2e/helpers-core.js';
import { defaultMigrationsDir, loadEnv, resolveMigrationsDir } from '../src/config/env.js';

const TEST_KEY_1 = randomBytes(32).toString('base64');
const TEST_KEY_2 = randomBytes(32).toString('base64');
const FAKE_S3 = {
  S3_ENDPOINT: 'https://s3.example.com',
  S3_BUCKET: 'vpm-test-bucket',
  S3_ACCESS_KEY_ID: 'fake-access-id',
  S3_SECRET_ACCESS_KEY: 'fake-secret-value',
};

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
      ...FAKE_S3,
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
      ...FAKE_S3,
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

const PROD_BASE = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgres://user:secret@localhost:5432/vpm',
  APP_ORIGIN: 'https://vpm.example.com',
  DATA_KEYS: `1:${TEST_KEY_1}`,
  DATA_KEY_CURRENT: '1',
};
const DEV_KEYS = { DATA_KEYS: `1:${TEST_KEY_1}`, DATA_KEY_CURRENT: '1' };

/** So đúng nguyên thông báo: không kèm giá trị biến. */
function expectEnvError(source: NodeJS.ProcessEnv, message: string): void {
  let caught: unknown;
  try {
    loadEnv(source);
  } catch (err) {
    caught = err;
  }
  expectSafe(caught instanceof Error, 'phải ném lỗi');
  expectSafe((caught as Error).message === message, 'sai thông báo lỗi');
}

describe('loadEnv: nơi lưu .eml và địa chỉ hệ thống (T03-09)', () => {
  const required = Object.keys(FAKE_S3) as (keyof typeof FAKE_S3)[];

  it.each(required)('production thiếu %s thì báo đúng tên biến', (name) => {
    const source: NodeJS.ProcessEnv = { ...PROD_BASE, ...FAKE_S3 };
    delete source[name];
    expectEnvError(source, `Missing required environment variable: ${name}`);
  });

  it('production không có biến S3 nào thì báo S3_ENDPOINT', () => {
    expectEnvError(PROD_BASE, 'Missing required environment variable: S3_ENDPOINT');
  });

  it.each(required)('ngoài production có nhóm S3 nhưng thiếu %s thì báo đúng tên', (name) => {
    const source: NodeJS.ProcessEnv = { ...DEV_KEYS, ...FAKE_S3 };
    delete source[name];
    expectEnvError(source, `Missing required environment variable: ${name}`);
  });

  it('production chỉ nhận https, nơi khác nhận cả http, sai dạng thì báo lỗi', () => {
    const plainHttp = { S3_ENDPOINT: 'http://s3.example.com:9000' };
    const invalid = 'Invalid environment variable: S3_ENDPOINT';
    expectEnvError({ ...PROD_BASE, ...FAKE_S3, ...plainHttp }, invalid);
    for (const endpoint of ['abc', 's3.example.com:9000', 'ftp://s3.example.com']) {
      expectEnvError({ ...DEV_KEYS, ...FAKE_S3, S3_ENDPOINT: endpoint }, invalid);
    }
    const dev = loadEnv({ ...DEV_KEYS, ...FAKE_S3, ...plainHttp });
    expectSafe(dev.s3?.endpoint === plainHttp.S3_ENDPOINT, 'ngoài production phải nhận http');
  });

  it.each([
    ['query', 'https://s3.example.com/?x=1'],
    ['hash', 'https://s3.example.com/#x'],
    ['tên người dùng', 'https://user@example.com'],
    ['mật khẩu', 'https://:pw@example.com'],
  ])('S3_ENDPOINT có %s trong URL thì bị từ chối', (_kind, endpoint) => {
    expectEnvError(
      { ...PROD_BASE, ...FAKE_S3, S3_ENDPOINT: endpoint },
      'Invalid environment variable: S3_ENDPOINT',
    );
  });

  it('đọc nhóm S3 với mặc định và giá trị đặt riêng', () => {
    const prod = loadEnv({ ...PROD_BASE, ...FAKE_S3, EML_DIR: '/tmp/eml' });
    expectSafe(
      prod.s3?.endpoint === FAKE_S3.S3_ENDPOINT &&
        prod.s3.bucket === FAKE_S3.S3_BUCKET &&
        prod.s3.accessKeyId === FAKE_S3.S3_ACCESS_KEY_ID &&
        prod.s3.secretAccessKey === FAKE_S3.S3_SECRET_ACCESS_KEY &&
        prod.s3.region === 'us-east-1' &&
        prod.s3.forcePathStyle === true,
      'sai nhóm S3 mặc định',
    );
    expectSafe(prod.emlDir === undefined, 'production không dùng EML_DIR');

    const custom = loadEnv({
      ...DEV_KEYS,
      ...FAKE_S3,
      S3_REGION: 'ap-southeast-1',
      S3_FORCE_PATH_STYLE: 'false',
    });
    expectSafe(
      custom.s3?.region === 'ap-southeast-1' && custom.s3.forcePathStyle === false,
      'sai giá trị đặt riêng',
    );
  });

  it('không có S3 ngoài production thì s3 để trống, EML_DIR được đọc', () => {
    const none = loadEnv({});
    expectSafe(none.s3 === undefined && none.emlDir === undefined, 'mặc định phải để trống');
    const dir = loadEnv({ ...DEV_KEYS, EML_DIR: ' /tmp/eml ' });
    expectSafe(dir.s3 === undefined && dir.emlDir === '/tmp/eml', 'sai EML_DIR');
  });

  it('có EML_DIR hoặc nhóm S3 mà thiếu DATA_KEYS thì báo lỗi ở mọi môi trường', () => {
    const missing = 'Missing required environment variable: DATA_KEYS';
    for (const nodeEnv of ['development', 'test']) {
      expectEnvError({ NODE_ENV: nodeEnv, EML_DIR: '/tmp/eml' }, missing);
      expectEnvError({ NODE_ENV: nodeEnv, ...FAKE_S3 }, missing);
    }
  });

  it('EMAIL_SYSTEM_SENDERS: cắt khoảng trắng, đổi chữ thường, sai dạng thì báo lỗi', () => {
    const env = loadEnv({ EMAIL_SYSTEM_SENDERS: ' A@Example.com, b@example.com ' });
    expectSafe(
      env.emailSystemSenders.join('|') === 'a@example.com|b@example.com',
      'sai danh sách địa chỉ',
    );
    expectSafe(loadEnv({}).emailSystemSenders.length === 0, 'mặc định phải rỗng');
    for (const raw of ['abc', 'a@example.com,abc', 'a@example.com,,b@example.com']) {
      expectEnvError(
        { EMAIL_SYSTEM_SENDERS: raw },
        'Invalid environment variable: EMAIL_SYSTEM_SENDERS',
      );
    }
  });
});

describe('loadEnv: MIGRATE_ON_START', () => {
  it('T12-02: MIGRATE_ON_START bỏ trống là true, false là false, giá trị lạ thì lỗi chỉ nêu tên biến', () => {
    expect(loadEnv({}).migrateOnStart).toBe(true);
    expect(loadEnv({ MIGRATE_ON_START: ' ' }).migrateOnStart).toBe(true);
    expect(loadEnv({ MIGRATE_ON_START: 'true' }).migrateOnStart).toBe(true);
    expect(loadEnv({ MIGRATE_ON_START: 'false' }).migrateOnStart).toBe(false);
    expectEnvError(
      { MIGRATE_ON_START: 'gia-tri-la' },
      'Invalid environment variable: MIGRATE_ON_START',
    );
  });
});
