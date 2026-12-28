import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { afterEach, describe, it, vi } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { EncryptedEmlStore, emlKeyOf, type BlobStore } from '../../src/storage/eml-store.js';
import { expectCleanStoreError } from './expect-store-error.js';

const SAMPLE_PATH = path.resolve(
  import.meta.dirname,
  '../../../../docs/test-emails/emails/sample-001-vtm-arrived.eml',
);
const KEY = 'eml/2026/12/0123456789abcdef.bin';
const LEAK = '/srv/fake-eml-root/secret-location';

const ring = { keys: new Map([[1, randomBytes(32)]]), currentKeyId: 1 };

function memoryBlobs(): { blobs: BlobStore; stored: Map<string, Buffer> } {
  const stored = new Map<string, Buffer>();
  return {
    stored,
    blobs: {
      put: (key, body) => {
        stored.set(key, body);
        return Promise.resolve();
      },
      get: (key) => Promise.resolve(stored.get(key)!),
      delete: (key) => {
        stored.delete(key);
        return Promise.resolve();
      },
    },
  };
}

describe('EncryptedEmlStore', () => {
  it('T03-05 nơi lưu chỉ nhận bản mã, get trả đúng thư gốc', async () => {
    const eml = await fs.readFile(SAMPLE_PATH);
    expectSafe(eml.includes('Subject:'), 'T03-05: thư mẫu phải có Subject');
    const { blobs, stored } = memoryBlobs();
    const store = new EncryptedEmlStore(blobs, ring);

    await store.put(KEY, eml);
    const payload = stored.get(KEY)!;
    expectSafe(!payload.includes('Subject:'), 'T03-05: nơi lưu nhận thư chưa mã hóa');
    expectSafe((await store.get(KEY)).equals(eml), 'T03-05: get phải trả đúng thư gốc');
  });

  it('chuyển maxBytes xuống nơi lưu; không truyền thì không có giới hạn', async () => {
    const { blobs } = memoryBlobs();
    const limits: (number | undefined)[] = [];
    const store = new EncryptedEmlStore(
      {
        put: (key, body) => blobs.put(key, body),
        get: (key, opts) => {
          limits.push(opts?.maxBytes);
          return blobs.get(key);
        },
        delete: (key) => blobs.delete(key),
      },
      ring,
    );
    await store.put(KEY, Buffer.from('noi dung thu nghiem'));
    await store.get(KEY, { maxBytes: 1_000 });
    await store.get(KEY);
    expectSafe(isDeepStrictEqual(limits, [1_000, undefined]), 'sai giới hạn chuyển xuống nơi lưu');
  });

  it('T03-07 dữ liệu bị sửa thì get ném EmlStoreError sạch', async () => {
    const { blobs, stored } = memoryBlobs();
    const store = new EncryptedEmlStore(blobs, ring);
    await store.put(KEY, Buffer.from('noi dung thu nghiem'));
    const payload = stored.get(KEY)!;
    payload[payload.length - 1]! ^= 0x01;

    await expectCleanStoreError(store.get(KEY), 'get', [LEAK, KEY]);
  });

  it('T01-08 delete xóa đúng khóa, giữ khóa khác', async () => {
    const { blobs, stored } = memoryBlobs();
    const store = new EncryptedEmlStore(blobs, ring);
    const other = `${KEY}.khac`;
    await store.put(KEY, Buffer.from('x'));
    await store.put(other, Buffer.from('y'));

    await store.delete(KEY);

    expectSafe([...stored.keys()].join() === other, 'T01-08: phải xóa đúng một khóa');
  });

  it('T03-07 nơi lưu ném lỗi gốc thì put, get, delete chỉ ném EmlStoreError sạch', async () => {
    const failing: BlobStore = {
      put: () => Promise.reject(new Error(`EACCES: ${LEAK}/${KEY}`)),
      get: () => Promise.reject(new Error(`ENOENT: ${LEAK}/${KEY}`)),
      delete: () => Promise.reject(new Error(`EPERM: ${LEAK}/${KEY}`)),
    };
    const store = new EncryptedEmlStore(failing, ring);

    await expectCleanStoreError(store.put(KEY, Buffer.from('x')), 'put', [LEAK, KEY]);
    await expectCleanStoreError(store.get(KEY), 'get', [LEAK, KEY]);
    await expectCleanStoreError(store.delete(KEY), 'delete', [LEAK, KEY]);
  });
});

describe('emlKeyOf', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('T03-10 cùng đầu vào cho cùng khóa, không chứa sourceId, năm tháng theo UTC', () => {
    // Máy CI chạy UTC: đặt múi giờ khác để phân biệt getter UTC với getter giờ máy.
    vi.stubEnv('TZ', 'Asia/Ho_Chi_Minh');
    const sourceId = 'source-mail-0001';
    const receivedAt = new Date('2026-12-31T23:30:00Z');
    expectSafe(
      receivedAt.getFullYear() === 2027 && receivedAt.getMonth() === 0,
      'T03-10: giờ máy chưa lệch UTC',
    );
    const key = emlKeyOf(sourceId, receivedAt);

    expectSafe(key === emlKeyOf(sourceId, new Date(receivedAt)), 'T03-10: khóa phải ổn định');
    expectSafe(!key.includes(sourceId), 'T03-10: khóa không được chứa sourceId');
    expectSafe(/^eml\/2026\/12\/[0-9a-f]{64}\.bin$/.test(key), 'T03-10: sai dạng khóa');
    expectSafe(key !== emlKeyOf('source-mail-0002', receivedAt), 'T03-10: khóa phải khác nhau');
  });
});
