import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { afterEach, describe, it, vi } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import {
  EmlStoreError,
  EncryptedEmlStore,
  emlKeyOf,
  emlMonthPrefixOf,
  isEmlKey,
  isEmlKeyOf,
  type BlobStore,
} from '../../src/storage/eml-store.js';
import { expectCleanStoreError } from './expect-store-error.js';

const SAMPLE_PATH = path.resolve(
  import.meta.dirname,
  '../../../../docs/test-emails/emails/sample-001-vtm-arrived.eml',
);
const KEY = 'eml/2026/12/0123456789abcdef.bin';
const LEAK = '/srv/fake-eml-root/secret-location';

const ring = { keys: new Map([[1, randomBytes(32)]]), currentKeyId: 1 };

const WRITTEN_AT = new Date('2026-12-20T01:02:03Z');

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
      listDirs: () => Promise.resolve([]),
      listFiles: () => Promise.resolve({ files: [], next: null }),
      modifiedAt: (key) => Promise.resolve(stored.has(key) ? WRITTEN_AT : null),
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
        ...blobs,
        get: (key, opts) => {
          limits.push(opts?.maxBytes);
          return blobs.get(key);
        },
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

  it('#286 chuyển nguyên tham số và kết quả của listDirs, listFiles, modifiedAt', async () => {
    const { blobs } = memoryBlobs();
    const asked: unknown[] = [];
    const page = {
      files: [{ key: KEY, modifiedAt: WRITTEN_AT }],
      next: 'trang-3',
    };
    const store = new EncryptedEmlStore(
      {
        ...blobs,
        listDirs: (...args) => {
          asked.push(['listDirs', ...args]);
          return Promise.resolve(['2025', '2026']);
        },
        listFiles: (...args) => {
          asked.push(['listFiles', ...args]);
          return Promise.resolve(page);
        },
      },
      ring,
    );
    const { signal } = new AbortController();
    const opts = { cursor: 'trang-2', signal };
    expectSafe((await store.listDirs('eml/', signal)).join() === '2025,2026', 'sai thư mục');
    expectSafe(isDeepStrictEqual(await store.listFiles('eml/2026/12/', opts), page), 'sai trang');
    expectSafe(
      isDeepStrictEqual(asked, [
        ['listDirs', 'eml/', signal],
        ['listFiles', 'eml/2026/12/', opts],
      ]),
      'sai tham số chuyển xuống nơi lưu',
    );
    expectSafe((await store.modifiedAt(KEY)) === null, 'chưa có tệp');
    await store.put(KEY, Buffer.from('x'));
    expectSafe((await store.modifiedAt(KEY)) === WRITTEN_AT, 'phải trả giờ ghi của nơi lưu');
  });

  it('T03-07 nơi lưu ném lỗi gốc thì mọi thao tác chỉ ném EmlStoreError sạch', async () => {
    const failing: BlobStore = {
      put: () => Promise.reject(new Error(`EACCES: ${LEAK}/${KEY}`)),
      get: () => Promise.reject(new Error(`ENOENT: ${LEAK}/${KEY}`)),
      delete: () => Promise.reject(new Error(`EPERM: ${LEAK}/${KEY}`)),
      listDirs: () => Promise.reject(new Error(`EIO: ${LEAK}/${KEY}`)),
      listFiles: () => Promise.reject(new Error(`EIO: ${LEAK}/${KEY}`)),
      modifiedAt: () => Promise.reject(new Error(`EIO: ${LEAK}/${KEY}`)),
    };
    const store = new EncryptedEmlStore(failing, ring);

    await expectCleanStoreError(store.put(KEY, Buffer.from('x')), 'put', [LEAK, KEY]);
    await expectCleanStoreError(store.get(KEY), 'get', [LEAK, KEY]);
    await expectCleanStoreError(store.delete(KEY), 'delete', [LEAK, KEY]);
    await expectCleanStoreError(store.listDirs('eml/'), 'list', [LEAK, KEY]);
    await expectCleanStoreError(store.listFiles('eml/'), 'list', [LEAK, KEY]);
    await expectCleanStoreError(store.modifiedAt(KEY), 'exists', [LEAK, KEY]);
  });

  it('chuyển tiếp isMissing của nơi lưu; giải mã hỏng không phải là thiếu tệp', async () => {
    const { blobs, stored } = memoryBlobs();
    const gone = new EmlStoreError('get', { isMissing: true });
    const store = new EncryptedEmlStore({ ...blobs, get: () => Promise.reject(gone) }, ring);
    await expectCleanStoreError(store.get(KEY), 'get', [KEY], { isMissing: true });

    stored.set(KEY, Buffer.from('khong-phai-ban-ma'));
    await expectCleanStoreError(new EncryptedEmlStore(blobs, ring).get(KEY), 'get', [KEY]);
  });
});

describe('emlKeyOf', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('T03-10 mỗi lần gọi một khóa riêng, cùng nguồn thì cùng phần băm, năm tháng theo UTC', () => {
    // Máy CI chạy UTC: đặt múi giờ khác để phân biệt getter UTC với getter giờ máy.
    vi.stubEnv('TZ', 'Asia/Ho_Chi_Minh');
    const sourceId = 'source-mail-0001';
    const receivedAt = new Date('2026-12-31T23:30:00Z');
    expectSafe(
      receivedAt.getFullYear() === 2027 && receivedAt.getMonth() === 0,
      'T03-10: giờ máy chưa lệch UTC',
    );
    const digestOf = (key: string) =>
      /^eml\/2026\/12\/([0-9a-f]{64})-[0-9a-f]{32}\.bin$/.exec(key)?.[1];
    const [first, second] = [emlKeyOf(sourceId, receivedAt), emlKeyOf(sourceId, receivedAt)];

    expectSafe(digestOf(first) !== undefined, 'T03-10: sai dạng khóa');
    expectSafe(first !== second, 'T03-10: hai lần gọi phải khác khóa');
    expectSafe(digestOf(first) === digestOf(second), 'T03-10: cùng nguồn phải cùng phần băm');
    expectSafe(!first.includes(sourceId), 'T03-10: khóa không được chứa sourceId');
    expectSafe(
      digestOf(first) !== digestOf(emlKeyOf('source-mail-0002', receivedAt)),
      'T03-10: khác nguồn phải khác phần băm',
    );
  });

  it('#286 emlMonthPrefixOf theo UTC, và là phần đầu của khóa', () => {
    vi.stubEnv('TZ', 'Asia/Ho_Chi_Minh');
    const lastHour = new Date('2026-12-31T23:30:00Z');
    expectSafe(emlMonthPrefixOf(lastHour) === 'eml/2026/12/', 'tháng phải theo UTC');
    expectSafe(
      emlMonthPrefixOf(new Date('2027-01-01T00:00:00Z')) === 'eml/2027/01/',
      'tháng phải đủ hai chữ số',
    );
    expectSafe(emlKeyOf('x', lastHour).startsWith(emlMonthPrefixOf(lastHour)), 'sai phần đầu');
  });

  it('isEmlKeyOf nhận khóa mới và khóa mẫu cũ của đúng nguồn, từ chối mọi khóa khác', () => {
    const sourceId = 'source-mail-0001';
    const digest = createHash('sha256').update(sourceId, 'utf8').digest('hex');
    const tail = 'a1'.repeat(16);
    const accepted = [
      emlKeyOf(sourceId, new Date('2026-12-31T23:30:00Z')),
      `eml/2026/12/${digest}-${tail}.bin`,
      `eml/2026/12/${digest}.bin`,
    ];
    const refused = [
      emlKeyOf('source-mail-0002', new Date('2026-12-31T23:30:00Z')),
      `eml/2026/12/${digest}-${tail.slice(1)}.bin`,
      `eml/2026/12/${digest}-${tail}-${tail}.bin`,
      `eml/2026/12/${digest}-.bin`,
      `eml/2026/12/${digest.toUpperCase()}.bin`,
      `eml/2026/12/${digest}.bin\n`,
      `eml/2026/12/${digest}.bin.bak`,
      `eml/2026/12/x/${digest}.bin`,
      `eml/2026/13/${digest}.bin`,
      `eml/../12/${digest}.bin`,
      `../eml/2026/12/${digest}.bin`,
      `eml/2026/12/.bin`,
      '',
    ];
    expectSafe(
      accepted.every((key) => isEmlKeyOf(key, sourceId)),
      'phải nhận khóa của đúng nguồn',
    );
    expectSafe(!refused.some((key) => isEmlKeyOf(key, sourceId)), 'phải từ chối khóa khác');

    // Khóa đầu của `refused` đúng mẫu, chỉ là của nguồn khác.
    const [ofOther, ...malformed] = refused;
    expectSafe([...accepted, ofOther!].every(isEmlKey), '#286: phải nhận mọi khóa đúng mẫu');
    expectSafe(
      ![...malformed, `eml/2026/12/.${tail}.tmp`].some(isEmlKey),
      '#286: phải từ chối khóa sai mẫu',
    );
  });
});
