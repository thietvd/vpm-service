import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';
import { afterEach, beforeEach, describe, it } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { EmlStoreError } from '../../src/storage/eml-store.js';
import { FileBlobStore } from '../../src/storage/file-blob.js';

const KEY = 'eml/2026/12/0123456789abcdef.bin';

let parent: string;
let root: string;

beforeEach(async () => {
  parent = await fs.mkdtemp(path.join(os.tmpdir(), 'vpm-eml-test-'));
  root = path.join(parent, 'store');
});

afterEach(async () => {
  await fs.rm(parent, { recursive: true, force: true });
});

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
  expectSafe(
    !rendered.includes(parent) && !rendered.includes(path.basename(parent)),
    'lỗi chứa đường dẫn kho tệp',
  );
  expectSafe(!rendered.includes(KEY), 'lỗi chứa khóa');
}

describe('FileBlobStore', () => {
  it('ghi rồi đọc đúng byte, ghi đè được và không để lại tệp tạm', async () => {
    const blobs = new FileBlobStore(root);
    await blobs.put(KEY, Buffer.from([1, 2, 3]));
    const body = Buffer.from([0, 255, 128, 13, 10]);
    await blobs.put(KEY, body);

    expectSafe((await blobs.get(KEY)).equals(body), 'đọc sai byte');
    const names = await fs.readdir(path.dirname(path.join(root, KEY)));
    expectSafe(names.length === 1, 'không được để lại tệp tạm');
  });

  it.skipIf(process.platform === 'win32')('thư mục 0700, tệp 0600', async () => {
    await new FileBlobStore(root).put(KEY, Buffer.from('x'));
    const file = path.join(root, KEY);
    expectSafe(((await fs.stat(file)).mode & 0o777) === 0o600, 'tệp phải là 0600');
    for (const dir of [root, path.dirname(file)]) {
      expectSafe(((await fs.stat(dir)).mode & 0o777) === 0o700, 'thư mục phải là 0700');
    }
  });

  it('T03-07 đọc tệp không có hoặc không ghi được thì ném EmlStoreError sạch', async () => {
    await expectCleanStoreError(new FileBlobStore(root).get(KEY), 'get');

    const occupied = path.join(parent, 'occupied');
    await fs.writeFile(occupied, 'x');
    await expectCleanStoreError(new FileBlobStore(occupied).put(KEY, Buffer.from('x')), 'put');
  });

  it('đổi tên thất bại thì xóa tệp tạm', async () => {
    const target = path.join(root, KEY);
    await fs.mkdir(target, { recursive: true });

    await expectCleanStoreError(new FileBlobStore(root).put(KEY, Buffer.from('x')), 'put');

    const names = await fs.readdir(path.dirname(target));
    expectSafe(names.length === 1, 'không được để lại tệp tạm');
  });

  it('T03-08 khóa ra ngoài thư mục gốc bị từ chối, không tạo tệp', async () => {
    const blobs = new FileBlobStore(root);
    const sibling = `${path.basename(root)}-2`;
    const cases: [string, string][] = [
      ['../x', path.join(parent, 'x')],
      // Cùng tiền tố chuỗi với thư mục gốc.
      [`../${sibling}/x`, path.join(parent, sibling, 'x')],
      [path.join(parent, 'abs'), path.join(parent, 'abs')],
    ];
    for (const [key, outside] of cases) {
      await expectCleanStoreError(blobs.put(key, Buffer.from('x')), 'put');
      expectSafe(!existsSync(outside), 'T03-08: đã tạo tệp ngoài thư mục gốc');

      await fs.mkdir(path.dirname(outside), { recursive: true });
      await fs.writeFile(outside, 'ngoai-pham-vi');
      await expectCleanStoreError(blobs.get(key), 'get');
      await fs.rm(outside);
    }
  });
});
