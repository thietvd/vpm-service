import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { inspect } from 'node:util';
import { describe, it } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import {
  EmlStoreError,
  EncryptedEmlStore,
  emlKeyOf,
  type BlobStore,
} from '../../src/storage/eml-store.js';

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
    },
  };
}

async function expectCleanStoreError(action: Promise<unknown>, op: 'put' | 'get'): Promise<void> {
  let caught: unknown;
  try {
    await action;
  } catch (err) {
    caught = err;
  }
  expectSafe(caught instanceof EmlStoreError, 'phải ném EmlStoreError');
  const error = caught as EmlStoreError;
  expectSafe(error.op === op, 'sai op');
  expectSafe(error.cause === undefined, 'không được có cause');
  const rendered = `${error.message}\n${error.stack ?? ''}\n${inspect(error, { depth: 5 })}`;
  expectSafe(!rendered.includes(LEAK) && !rendered.includes(KEY), 'lỗi chứa đường dẫn hoặc khóa');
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

  it('T03-07 dữ liệu bị sửa thì get ném EmlStoreError sạch', async () => {
    const { blobs, stored } = memoryBlobs();
    const store = new EncryptedEmlStore(blobs, ring);
    await store.put(KEY, Buffer.from('noi dung thu nghiem'));
    const payload = stored.get(KEY)!;
    payload[payload.length - 1]! ^= 0x01;

    await expectCleanStoreError(store.get(KEY), 'get');
  });

  it('T03-07 nơi lưu ném lỗi gốc thì put, get chỉ ném EmlStoreError sạch', async () => {
    const failing: BlobStore = {
      put: () => Promise.reject(new Error(`EACCES: ${LEAK}/${KEY}`)),
      get: () => Promise.reject(new Error(`ENOENT: ${LEAK}/${KEY}`)),
    };
    const store = new EncryptedEmlStore(failing, ring);

    await expectCleanStoreError(store.put(KEY, Buffer.from('x')), 'put');
    await expectCleanStoreError(store.get(KEY), 'get');
  });
});

describe('emlKeyOf', () => {
  it('T03-10 cùng đầu vào cho cùng khóa, không chứa sourceId, năm tháng theo UTC', () => {
    const sourceId = 'source-mail-0001';
    const receivedAt = new Date('2026-12-31T23:30:00Z');
    const key = emlKeyOf(sourceId, receivedAt);

    expectSafe(key === emlKeyOf(sourceId, new Date(receivedAt)), 'T03-10: khóa phải ổn định');
    expectSafe(!key.includes(sourceId), 'T03-10: khóa không được chứa sourceId');
    expectSafe(/^eml\/2026\/12\/[0-9a-f]{64}\.bin$/.test(key), 'T03-10: sai dạng khóa');
    expectSafe(key !== emlKeyOf('source-mail-0002', receivedAt), 'T03-10: khóa phải khác nhau');
    expectSafe(
      emlKeyOf(sourceId, new Date('2027-01-01T06:30:00+07:00')).startsWith('eml/2026/12/'),
      'T03-10: phải tính theo UTC',
    );
  });
});
