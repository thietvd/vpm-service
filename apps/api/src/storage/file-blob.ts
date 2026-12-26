import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { EmlStoreError, type BlobStore } from './eml-store.js';

/** Nơi lưu trên đĩa khi không có S3, chỉ dùng ngoài production. */
export class FileBlobStore implements BlobStore {
  private readonly root: string;

  constructor(rootDir: string) {
    this.root = path.resolve(rootDir);
  }

  async put(key: string, body: Buffer): Promise<void> {
    try {
      const target = this.pathOf(key);
      const dir = path.dirname(target);
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      // Ghi tệp tạm rồi đổi tên để không bao giờ có tệp ghi dở ở đúng khóa.
      const temp = path.join(dir, `.${randomBytes(16).toString('hex')}.tmp`);
      try {
        await fs.writeFile(temp, body, { mode: 0o600, flag: 'wx' });
        await fs.rename(temp, target);
      } catch (err) {
        await fs.rm(temp, { force: true });
        throw err;
      }
    } catch {
      throw new EmlStoreError('put');
    }
  }

  async get(key: string): Promise<Buffer> {
    try {
      return await fs.readFile(this.pathOf(key));
    } catch {
      throw new EmlStoreError('get');
    }
  }

  private pathOf(key: string): string {
    const target = path.resolve(this.root, key);
    const relative = path.relative(this.root, target);
    if (
      relative === '' ||
      relative === '..' ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    ) {
      throw new Error('EML_KEY_OUTSIDE_ROOT');
    }
    return target;
  }
}
