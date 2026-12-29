import { randomBytes } from 'node:crypto';
import type { Dirent } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  EmlStoreError,
  type BlobStore,
  type FilePage,
  type GetOptions,
  type ListOptions,
  type StoredFile,
} from './eml-store.js';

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

/** Đường dẫn không có. Chưa chắc là thiếu tệp, xem `isMissing`; lỗi khác thì không bao giờ là thiếu. */
function isNotFound(err: unknown): boolean {
  return (err as NodeJS.ErrnoException).code === 'ENOENT';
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
    } catch (err) {
      throw new EmlStoreError('get', { isMissing: isNotFound(err) && (await this.isMissing(key)) });
    }
  }

  async delete(key: string): Promise<void> {
    try {
      const relative = path.relative(this.root, this.pathOf(key));
      await fs.unlink(await this.pathWithoutLinks(await fs.realpath(this.root), relative));
    } catch (err) {
      if (!isNotFound(err) || !(await this.isMissing(key))) {
        throw new EmlStoreError('delete');
      }
    }
  }

  async listDirs(prefix: string, signal?: AbortSignal): Promise<string[]> {
    try {
      signal?.throwIfAborted();
      const { entries } = await this.readDir(prefix);
      // Liên kết không phải thư mục cũng không phải tệp, nên bị bỏ ở đây và ở `listFiles`.
      return entries
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort();
    } catch {
      throw new EmlStoreError('list');
    }
  }

  /** Cả thư mục là một trang, gồm cả tệp tạm của `put`. */
  async listFiles(prefix: string, { signal }: ListOptions = {}): Promise<FilePage> {
    try {
      signal?.throwIfAborted();
      const { dir, entries } = await this.readDir(prefix);
      const files: StoredFile[] = [];
      for (const entry of entries.filter((entry) => entry.isFile())) {
        signal?.throwIfAborted();
        // Khóa luôn dùng "/", kể cả trên Windows.
        const key = `${prefix}${entry.name}`;
        try {
          files.push({ key, modifiedAt: (await fs.lstat(path.join(dir, entry.name))).mtime });
        } catch (err) {
          // Tệp vừa bị xóa thì bỏ qua.
          if (!isNotFound(err) || !(await this.isMissing(key))) {
            throw err;
          }
        }
      }
      return { files, next: null };
    } catch {
      throw new EmlStoreError('list');
    }
  }

  async modifiedAt(key: string): Promise<Date | null> {
    try {
      const relative = path.relative(this.root, this.pathOf(key));
      const file = await this.pathWithoutLinks(await fs.realpath(this.root), relative);
      const stats = await fs.lstat(file);
      if (!stats.isFile()) {
        throw new Error('EML_KEY_IS_NOT_FILE');
      }
      return stats.mtime;
    } catch (err) {
      if (isNotFound(err) && (await this.isMissing(key))) {
        return null;
      }
      throw new EmlStoreError('exists');
    }
  }

  /** Rỗng khi gốc còn mà chưa có thư mục này. Mất cả gốc thì ném lỗi: ổ đĩa có thể chưa gắn. */
  private async readDir(prefix: string): Promise<{ dir: string; entries: Dirent[] }> {
    const target = this.pathOf(prefix);
    try {
      const relative = path.relative(this.root, target);
      const dir = await this.pathWithoutLinks(await fs.realpath(this.root), relative);
      return { dir, entries: await fs.readdir(dir, { withFileTypes: true }) };
    } catch (err) {
      if (!isNotFound(err)) {
        throw err;
      }
      await fs.readdir(this.root);
      return { dir: target, entries: [] };
    }
  }

  /**
   * Chắc chắn không có tệp: thư mục chứa nó còn, mà bên trong không có tên đó. `put` luôn tạo thư mục
   * này và không ai xóa, nên thiếu thư mục nghĩa là ổ đĩa chưa gắn: tệp có thể vẫn còn.
   */
  private async isMissing(key: string): Promise<boolean> {
    try {
      const target = this.pathOf(key);
      try {
        await fs.lstat(target);
        return false;
      } catch (err) {
        if (!isNotFound(err)) {
          return false;
        }
      }
      // Xem thư mục sau tệp: ổ đĩa mất trước lúc xem tệp thì thư mục cũng không còn.
      const dir = path.relative(this.root, path.dirname(target));
      await this.pathWithoutLinks(await fs.realpath(this.root), dir);
      return true;
    } catch {
      return false;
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

  /**
   * Đường dẫn của tệp hoặc thư mục đang có dưới `realRoot`. Ném lỗi khi dưới gốc có liên kết ở bất kỳ
   * cấp nào, kể cả liên kết hỏng: xóa qua liên kết là xóa tệp của khóa khác.
   */
  private async pathWithoutLinks(realRoot: string, relative: string): Promise<string> {
    let current = realRoot;
    for (const segment of relative.split(path.sep)) {
      current = path.join(current, segment);
      if ((await fs.lstat(current)).isSymbolicLink()) {
        throw new Error('EML_KEY_IS_LINK');
      }
    }
    if ((await fs.realpath(current)) !== current) {
      throw new Error('EML_KEY_IS_LINK');
    }
    return current;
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
