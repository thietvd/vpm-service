import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { FileBlobStore, isInside } from '../../src/storage/file-blob.js';
import { allOf, expectCleanStoreError } from './expect-store-error.js';

const KEY = 'eml/2026/12/0123456789abcdef.bin';

let parent: string;
let root: string;

beforeEach(async () => {
  parent = await fs.mkdtemp(path.join(os.tmpdir(), 'vpm-eml-test-'));
  root = path.join(parent, 'store');
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(parent, { recursive: true, force: true });
});

/** Chuỗi không được xuất hiện trong lỗi: đường dẫn kho tệp và khóa. */
function storeDetails(): string[] {
  return [parent, path.basename(parent), KEY];
}

/** Liên kết tới thư mục; trên Windows dùng junction nên không cần quyền quản trị. */
async function linkDir(target: string, link: string): Promise<void> {
  await fs.mkdir(path.dirname(link), { recursive: true });
  await fs.symlink(target, link, 'junction');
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

  it('quá maxBytes thì get ném lỗi trước khi đọc tệp', async () => {
    const blobs = new FileBlobStore(root);
    const body = Buffer.from('0123456789');
    await blobs.put(KEY, body);
    expectSafe((await blobs.get(KEY, { maxBytes: 10 })).equals(body), 'đúng cỡ thì phải đọc được');

    const reads = [vi.spyOn(fs, 'readFile'), vi.spyOn(fs, 'open')];
    await expectCleanStoreError(blobs.get(KEY, { maxBytes: 9 }), 'get', storeDetails());
    expectSafe(
      reads.every((spy) => spy.mock.calls.length === 0),
      'không được đọc tệp quá cỡ',
    );
    expectSafe((await blobs.get(KEY)).equals(body), 'không truyền maxBytes thì như cũ');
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
    await expectCleanStoreError(new FileBlobStore(root).get(KEY), 'get', storeDetails());

    const occupied = path.join(parent, 'occupied');
    await fs.writeFile(occupied, 'x');
    await expectCleanStoreError(
      new FileBlobStore(occupied).put(KEY, Buffer.from('x')),
      'put',
      storeDetails(),
    );
  });

  it('T01-08 delete xóa đúng tệp, giữ tệp bên cạnh; không có tệp thì coi là xong', async () => {
    const blobs = new FileBlobStore(root);
    const sibling = 'eml/2026/12/fedcba9876543210.bin';
    await blobs.put(KEY, Buffer.from('x'));
    await blobs.put(sibling, Buffer.from('y'));

    await blobs.delete(KEY);
    expectSafe(!existsSync(path.join(root, KEY)), 'T01-08: tệp phải mất');
    await blobs.delete(KEY);

    expectSafe((await blobs.get(sibling)).equals(Buffer.from('y')), 'T01-08: tệp khác phải còn');
  });

  it('gốc còn mà thiếu thư mục chứa tệp thì chưa chắc là không có tệp: get, delete ném lỗi', async () => {
    await fs.mkdir(root);
    const blobs = new FileBlobStore(root);
    await expectCleanStoreError(blobs.delete(KEY), 'delete', storeDetails());
    await expectCleanStoreError(blobs.get(KEY), 'get', storeDetails());
    expectSafe((await fs.readdir(root)).length === 0, 'delete không được tạo gì');
  });

  it('isMissing của get chỉ đúng khi thư mục chứa tệp còn mà không có tệp', async () => {
    const blobs = new FileBlobStore(root);
    await expectCleanStoreError(blobs.get(KEY), 'get', storeDetails());

    await blobs.put(KEY, Buffer.from('0123456789'));
    await expectCleanStoreError(blobs.get(KEY, { maxBytes: 9 }), 'get', storeDetails());
    await blobs.delete(KEY);
    await expectCleanStoreError(blobs.get(KEY), 'get', storeDetails(), { isMissing: true });

    // Có một thư mục đúng tên khóa: có thứ gì đó ở đó, nhưng không đọc được.
    await fs.mkdir(path.join(root, KEY));
    await expectCleanStoreError(blobs.get(KEY), 'get', storeDetails());
  });

  it('mất cả thư mục gốc thì delete ném lỗi, không coi là đã xóa', async () => {
    const blobs = new FileBlobStore(root);
    await blobs.put(KEY, Buffer.from('x'));
    const away = path.join(parent, 'away');
    await fs.rename(root, away);

    await expectCleanStoreError(blobs.delete(KEY), 'delete', storeDetails());
    expectSafe(existsSync(path.join(away, KEY)), 'tệp ở ổ đĩa cũ phải còn');
  });

  it('mất gốc trong lúc đang xóa thì delete cũng ném lỗi', async () => {
    const blobs = new FileBlobStore(root);
    await blobs.put(KEY, Buffer.from('x'));
    const { realpath } = fs;
    vi.spyOn(fs, 'realpath').mockImplementationOnce(async (target) => {
      const real = await realpath(target);
      await fs.rename(root, path.join(parent, 'away'));
      return real;
    });

    await expectCleanStoreError(blobs.delete(KEY), 'delete', storeDetails());
  });

  it('thư mục con là liên kết trong gốc thì delete ném lỗi, tệp đích còn', async () => {
    const blobs = new FileBlobStore(root);
    const other = 'other/12/0123456789abcdef.bin';
    await blobs.put(other, Buffer.from('y'));
    await linkDir(path.join(root, 'other'), path.join(root, 'eml', '2026'));

    await expectCleanStoreError(blobs.delete(KEY), 'delete', storeDetails());
    expectSafe(existsSync(path.join(root, other)), 'đã xóa tệp của khóa khác');
  });

  it('liên kết hỏng không phải là thiếu tệp: delete ném lỗi', async () => {
    await linkDir(path.join(parent, 'nowhere'), path.join(root, 'eml'));

    await expectCleanStoreError(new FileBlobStore(root).delete(KEY), 'delete', storeDetails());
    await expectCleanStoreError(new FileBlobStore(root).get(KEY), 'get', storeDetails());
  });

  it('chính thư mục gốc là liên kết thì vẫn xóa được', async () => {
    const real = path.join(parent, 'real-store');
    await fs.mkdir(real);
    await linkDir(real, root);
    const blobs = new FileBlobStore(root);
    await blobs.put(KEY, Buffer.from('x'));

    await blobs.delete(KEY);
    expectSafe(!existsSync(path.join(real, KEY)), 'tệp phải mất');
  });

  // Liên kết tới tệp trên Windows cần quyền quản trị.
  it.skipIf(process.platform === 'win32')(
    'tệp là liên kết tới tệp khác trong gốc thì delete ném lỗi, cả hai còn',
    async () => {
      const blobs = new FileBlobStore(root);
      const other = 'eml/2026/12/fedcba9876543210.bin';
      await blobs.put(other, Buffer.from('y'));
      await fs.symlink(path.join(root, other), path.join(root, KEY));

      await expectCleanStoreError(blobs.delete(KEY), 'delete', storeDetails());
      expectSafe(existsSync(path.join(root, KEY)), 'liên kết và tệp đích phải còn');
    },
  );

  it('T01-08 lỗi khác "không có tệp" thì delete ném EmlStoreError sạch', async () => {
    const target = path.join(root, KEY);
    await fs.mkdir(target, { recursive: true });

    await expectCleanStoreError(new FileBlobStore(root).delete(KEY), 'delete', storeDetails());
    expectSafe(existsSync(target), 'T01-08: không được xóa thư mục');
  });

  it('đổi tên thất bại thì xóa tệp tạm', async () => {
    const target = path.join(root, KEY);
    await fs.mkdir(target, { recursive: true });

    await expectCleanStoreError(
      new FileBlobStore(root).put(KEY, Buffer.from('x')),
      'put',
      storeDetails(),
    );

    const names = await fs.readdir(path.dirname(target));
    expectSafe(names.length === 1, 'không được để lại tệp tạm');
  });

  describe('list', () => {
    const keysOf = async (prefix: string) =>
      (await allOf(new FileBlobStore(root).list(prefix))).map(({ key }) => key);
    const putAll = async (...keys: string[]) => {
      for (const key of keys) {
        await new FileBlobStore(root).put(key, Buffer.from('x'));
      }
    };

    it('trả đủ tệp trong tiền tố theo thứ tự khóa, đúng giờ sửa, bỏ tệp tạm', async () => {
      // Theo thứ tự khóa thì "." < "/" < "0", nên thư mục "a" đứng giữa hai tệp.
      const keys = ['eml/a.bin', 'eml/a/z.bin', 'eml/a0.bin', 'eml/b/1/x.bin', 'eml/b/1/y.bin'];
      await putAll('other/x.bin', 'eml-2/x.bin', ...[...keys].reverse());
      const modifiedAt = new Date('2026-12-20T01:02:03Z');
      await fs.utimes(path.join(root, 'eml/a/z.bin'), new Date(), modifiedAt);
      await fs.writeFile(path.join(root, `eml/a/.${'0a'.repeat(16)}.tmp`), 'x');

      expectSafe((await keysOf('eml/')).join() === keys.join(), 'sai tập hoặc sai thứ tự khóa');
      const [file, ...others] = await allOf(new FileBlobStore(root).list('eml/a/'));
      expectSafe(
        others.length === 0 && file?.modifiedAt.getTime() === modifiedAt.getTime(),
        'sai giờ sửa',
      );
    });

    it('không đi qua liên kết tới thư mục', async () => {
      await putAll('eml/2026/12/x.bin', 'other/y.bin');
      await linkDir(path.join(root, 'other'), path.join(root, 'eml', '2025'));

      expectSafe((await keysOf('eml/')).join() === 'eml/2026/12/x.bin', 'đã đi qua liên kết');
    });

    it('thiếu gốc thì ném lỗi; gốc rỗng thì danh sách rỗng', async () => {
      await expectCleanStoreError(keysOf('eml/'), 'list', storeDetails());
      await fs.mkdir(root);
      expectSafe((await keysOf('eml/')).length === 0, 'danh sách phải rỗng');
    });

    it('tệp vừa bị xóa thì bỏ qua; mất ổ đĩa giữa chừng thì ném lỗi', async () => {
      await putAll('eml/a/1.bin', 'eml/a/2.bin', 'eml/a/3.bin');
      const { readdir } = fs;
      const afterRead = (change: () => Promise<unknown>) => {
        let reads = 0;
        vi.spyOn(fs, 'readdir').mockImplementation(async (...args: Parameters<typeof readdir>) => {
          const entries = await readdir(...args);
          reads += 1;
          // Gốc, "eml", rồi "a".
          if (reads === 3) {
            await change();
          }
          return entries;
        });
      };
      afterRead(() => fs.rm(path.join(root, 'eml/a/2.bin')));
      expectSafe((await keysOf('eml/')).join() === 'eml/a/1.bin,eml/a/3.bin', 'sai danh sách');

      vi.restoreAllMocks();
      afterRead(() => fs.rename(root, path.join(parent, 'away')));
      await expectCleanStoreError(keysOf('eml/'), 'list', storeDetails());
    });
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
    // Khóa ra ngoài phải bị từ chối từ chuỗi đường dẫn, trước mọi thao tác đĩa.
    const spyDisk = () => [
      vi.spyOn(fs, 'mkdir'),
      vi.spyOn(fs, 'realpath'),
      vi.spyOn(fs, 'readFile'),
      vi.spyOn(fs, 'writeFile'),
      vi.spyOn(fs, 'unlink'),
      vi.spyOn(fs, 'rm'),
    ];
    for (const [key] of cases) {
      const disk = spyDisk();
      await expectCleanStoreError(blobs.put(key, Buffer.from('x')), 'put', storeDetails());
      await expectCleanStoreError(blobs.get(key), 'get', storeDetails());
      await expectCleanStoreError(blobs.delete(key), 'delete', storeDetails());
      expectSafe(
        disk.every((spy) => spy.mock.calls.length === 0),
        'T03-08: khóa ra ngoài phải bị từ chối trước khi chạm đĩa',
      );
      vi.restoreAllMocks();
    }
    for (const [key, outside] of cases) {
      await expectCleanStoreError(blobs.put(key, Buffer.from('x')), 'put', storeDetails());
      expectSafe(!existsSync(outside), 'T03-08: đã tạo tệp ngoài thư mục gốc');

      await fs.mkdir(path.dirname(outside), { recursive: true });
      await fs.writeFile(outside, 'ngoai-pham-vi');
      await expectCleanStoreError(blobs.get(key), 'get', storeDetails());
      await expectCleanStoreError(blobs.delete(key), 'delete', storeDetails());
      expectSafe(existsSync(outside), 'T01-08: đã xóa tệp ngoài thư mục gốc');
      await fs.rm(outside);
    }
  });

  it('thư mục con là liên kết ra ngoài thì put bị từ chối, không tạo gì bên ngoài', async () => {
    const outside = path.join(parent, 'outside');
    await fs.mkdir(outside);
    await linkDir(outside, path.join(root, 'eml'));

    await expectCleanStoreError(
      new FileBlobStore(root).put(KEY, Buffer.from('x')),
      'put',
      storeDetails(),
    );
    expectSafe((await fs.readdir(outside)).length === 0, 'đã ghi ra ngoài thư mục gốc');
  });

  it('thư mục con là liên kết ra ngoài thì get, delete bị từ chối, không chạm tệp bên ngoài', async () => {
    const outside = path.join(parent, 'outside');
    const outsideFile = path.join(outside, path.relative('eml', KEY));
    await fs.mkdir(path.dirname(outsideFile), { recursive: true });
    await fs.writeFile(outsideFile, 'ngoai-pham-vi');
    await linkDir(outside, path.join(root, 'eml'));

    await expectCleanStoreError(new FileBlobStore(root).get(KEY), 'get', storeDetails());
    await expectCleanStoreError(new FileBlobStore(root).delete(KEY), 'delete', storeDetails());
    expectSafe(existsSync(outsideFile), 'T01-08: đã xóa tệp ngoài thư mục gốc');
  });

  it('chỉ nhận đường dẫn trong gốc, thư mục chỉ khác hoa thường là thư mục khác', () => {
    const base = path.resolve('/data/store');
    const cases: [string, boolean][] = [
      ['/data/store', true],
      ['/data/store/2026/x.bin', true],
      ['/data/STORE', false],
      ['/data/STORE/2026/x.bin', false],
      ['/data/store-2/x.bin', false],
      ['/data', false],
    ];
    for (const [target, inside] of cases) {
      expectSafe(isInside(base, path.resolve(target)) === inside, 'phân loại sai đường dẫn');
    }
  });

  // Liên kết tới tệp trên Windows cần quyền quản trị.
  it.skipIf(process.platform === 'win32')(
    'tệp đích là liên kết ra ngoài thì get, delete bị từ chối',
    async () => {
      const outsideFile = path.join(parent, 'outside.bin');
      await fs.writeFile(outsideFile, 'ngoai-pham-vi');
      await fs.mkdir(path.dirname(path.join(root, KEY)), { recursive: true });
      await fs.symlink(outsideFile, path.join(root, KEY));

      await expectCleanStoreError(new FileBlobStore(root).get(KEY), 'get', storeDetails());
      await expectCleanStoreError(new FileBlobStore(root).delete(KEY), 'delete', storeDetails());
      expectSafe(existsSync(outsideFile), 'T01-08: đã xóa tệp ngoài thư mục gốc');
    },
  );

  it('chính thư mục gốc là liên kết thì vẫn ghi và đọc được', async () => {
    const real = path.join(parent, 'real-store');
    await fs.mkdir(real);
    await linkDir(real, root);
    const blobs = new FileBlobStore(root);

    await blobs.put(KEY, Buffer.from('x'));

    expectSafe((await blobs.get(KEY)).equals(Buffer.from('x')), 'đọc sai byte');
    expectSafe(existsSync(path.join(real, KEY)), 'phải ghi vào thư mục thật');
  });
});
