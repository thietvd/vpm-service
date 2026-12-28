import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { EmlStoreError, type BlobStore, type GetOptions } from './eml-store.js';

/**
 * `target` là `root` hoặc nằm trong `root`; so bằng path.relative, không so tiền tố chuỗi.
 * Trên Windows path.relative bỏ qua hoa thường, nên phải ghép lại đúng `target` mới nhận.
 */
export function isInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return (
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative) &&
    path.join(root, relative) === target
  );
}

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
      await this.makeDirInside(dir);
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

  async get(key: string, { maxBytes }: GetOptions = {}): Promise<Buffer> {
    try {
      const file = await this.realPathInside(this.pathOf(key));
      if (maxBytes !== undefined && (await fs.stat(file)).size > maxBytes) {
        throw new Error('EML_TOO_LARGE');
      }
      return await fs.readFile(file);
    } catch {
      throw new EmlStoreError('get');
    }
  }

  async delete(key: string): Promise<void> {
    try {
      await fs.unlink(await this.realPathInside(this.pathOf(key)));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new EmlStoreError('delete');
      }
    }
  }

  private pathOf(key: string): string {
    const target = path.resolve(this.root, key);
    if (target === this.root || !isInside(this.root, target)) {
      throw new Error('EML_KEY_OUTSIDE_ROOT');
    }
    return target;
  }

  /** Tạo từng cấp và kiểm đường dẫn thật, để liên kết không dẫn việc tạo ra ngoài gốc. */
  private async makeDirInside(dir: string): Promise<void> {
    // Chính thư mục gốc được phép là liên kết (EML_DIR do người vận hành đặt).
    await fs.mkdir(this.root, { recursive: true, mode: 0o700 });
    let current = this.root;
    for (const segment of path.relative(this.root, dir).split(path.sep)) {
      current = path.join(current, segment);
      await fs.mkdir(current, { recursive: true, mode: 0o700 });
      await this.realPathInside(current);
    }
  }

  /** Đường dẫn thật của `target`; ném lỗi nếu liên kết dẫn nó ra ngoài thư mục gốc. */
  private async realPathInside(target: string): Promise<string> {
    const [realRoot, realTarget] = await Promise.all([fs.realpath(this.root), fs.realpath(target)]);
    if (!isInside(realRoot, realTarget)) {
      throw new Error('EML_KEY_OUTSIDE_ROOT');
    }
    return realTarget;
  }
}
