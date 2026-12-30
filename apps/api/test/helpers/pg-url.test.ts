import { inspect } from 'node:util';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { pgUrlOf } from './pg-url.js';

/** Stands for everything that must never be printed. */
const HIDDEN = 'an-khong-duoc-in';

describe('pgUrlOf', () => {
  it('đổi tài khoản, mật khẩu và CSDL, giữ máy chủ và cổng', () => {
    const changed = pgUrlOf('postgres://a:b@127.0.0.1:6543/c?sslmode=require', {
      user: 'vpm x',
      password: 'p@/:?#',
      database: 'other',
    });
    expectSafe(
      changed === 'postgres://vpm%20x:p%40%2F%3A%3F%23@127.0.0.1:6543/other?sslmode=require',
      'địa chỉ phải đúng từng phần',
    );
  });

  it('bỏ mọi tham số có thể đổi tài khoản, máy chủ hay CSDL', () => {
    for (const name of ['user', 'password', 'host', 'port', 'dbname', 'database', 'options']) {
      const url = pgUrlOf(`postgres://a:b@127.0.0.1/c?${name}=x&ssl=true&${name}=y`);
      expectSafe(
        url === 'postgres://a:b@127.0.0.1/c?ssl=true',
        'phải bỏ mọi tham số đổi được nơi kết nối',
      );
    }
  });

  it('G8: thêm tham số vào địa chỉ đã có sẵn tham số', () => {
    const params = { lock_timeout: '3000' };
    for (const [address, expected] of [
      ['postgres://a:b@127.0.0.1/c', 'postgres://a:b@127.0.0.1/c?lock_timeout=3000'],
      [
        'postgres://a:b@127.0.0.1/c?sslnegotiation=postgres',
        'postgres://a:b@127.0.0.1/c?sslnegotiation=postgres&lock_timeout=3000',
      ],
      ['postgres://a:b@127.0.0.1/c?lock_timeout=1', 'postgres://a:b@127.0.0.1/c?lock_timeout=3000'],
    ] as const) {
      const url = pgUrlOf(address, { params });
      expectSafe(url === expected, 'địa chỉ phải đúng từng tham số');
      // What the driver reads.
      const read = new pg.Client({ connectionString: url }) as unknown as {
        connectionParameters: { lock_timeout?: string; sslnegotiation?: string };
      };
      expect(read.connectionParameters.lock_timeout).toBe('3000');
    }
    const kept = pgUrlOf('postgres://a:b@127.0.0.1/c?ssl=true', { params: { ssl: 'false' } });
    expectSafe(kept === 'postgres://a:b@127.0.0.1/c?ssl=false', 'phải thay, không thêm lần hai');
  });

  it('địa chỉ sai: một câu cố định, không giữ địa chỉ ở bất kỳ đâu trong lỗi', () => {
    for (const address of [
      '',
      HIDDEN,
      `postgres://vpm:${HIDDEN}@[bad/vpm`,
      `postgres://vpm:${HIDDEN}@127.0.0.1:99999/vpm`,
      `https://vpm:${HIDDEN}@127.0.0.1/vpm`,
      `postgres:///vpm?password=${HIDDEN}`,
      // Errors of the driver, which reads these two when the client is made.
      `postgres://vpm:x@127.0.0.1/vpm?sslnegotiation=${HIDDEN}`,
      `postgres://vpm:x@127.0.0.1/vpm?sslrootcert=${HIDDEN}`,
    ]) {
      let failure: unknown;
      try {
        pgUrlOf(address);
      } catch (err) {
        failure = err;
      }
      expectSafe(failure instanceof Error, 'địa chỉ sai phải ném lỗi');
      const error = failure as Error;
      expect(error.message).toBe('The address of the test server is not a PostgreSQL URL');
      expect(Object.getOwnPropertyNames(error).sort()).toEqual(['message', 'stack']);
      expectSafe(
        !inspect(error, { depth: null, showHidden: true }).includes(HIDDEN),
        'lỗi không được chứa địa chỉ',
      );
    }
  });
});
