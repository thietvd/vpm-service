import { createHash, randomBytes } from 'node:crypto';
import { decryptBytes, encryptBytes, type DataKeyRing } from '../common/crypto.js';

export const EML_STORE = Symbol('EML_STORE');

export interface GetOptions {
  /** Cỡ tối đa của bản đang lưu (đã mã hóa). Quá cỡ thì ném lỗi trước khi đọc thân. */
  maxBytes?: number;
}

export interface StoredFile {
  key: string;
  modifiedAt: Date;
}

export interface FilePage {
  files: StoredFile[];
  /** `cursor` của trang sau; null là hết. */
  next: string | null;
}

export interface ListOptions {
  cursor?: string;
  signal?: AbortSignal;
}

/** Phần liệt kê và kiểm tệp, giống nhau ở `EmlStore` và `BlobStore`. */
interface FileLister {
  /** Tên thư mục con trực tiếp, không kèm dấu "/", tăng dần. `prefix` kết thúc bằng "/". */
  listDirs(prefix: string, signal?: AbortSignal): Promise<string[]>;
  /** Một trang tệp dưới `prefix`. Mỗi lần gọi đọc kho đúng một trang. */
  listFiles(prefix: string, opts?: ListOptions): Promise<FilePage>;
  /** Giờ ghi tệp theo đồng hồ của kho. Null chỉ khi kho trả lời là không có tệp; không chắc thì ném lỗi. */
  modifiedAt(key: string): Promise<Date | null>;
}

/** Tự mã hóa khi ghi, giải mã khi đọc. */
export interface EmlStore extends FileLister {
  put(key: string, eml: Buffer): Promise<void>;
  get(key: string, opts?: GetOptions): Promise<Buffer>;
  /** Không có tệp thì coi là xong. */
  delete(key: string): Promise<void>;
}

export interface BlobStore extends FileLister {
  put(key: string, body: Buffer): Promise<void>;
  get(key: string, opts?: GetOptions): Promise<Buffer>;
  /** Không có tệp thì coi là xong. */
  delete(key: string): Promise<void>;
}

const STORE_ERROR_MESSAGES = {
  put: 'EML_STORE_PUT_FAILED',
  get: 'EML_STORE_GET_FAILED',
  delete: 'EML_STORE_DELETE_FAILED',
  list: 'EML_STORE_LIST_FAILED',
  exists: 'EML_STORE_EXISTS_FAILED',
} as const;

/** Thông báo cố định: không kèm lỗi gốc, đường dẫn, URL, bucket hay khóa. */
export class EmlStoreError extends Error {
  /** Kho xác nhận không có tệp, khác với không đọc được hay không chắc. */
  readonly isMissing: boolean;

  constructor(
    readonly op: keyof typeof STORE_ERROR_MESSAGES,
    { isMissing = false }: { isMissing?: boolean } = {},
  ) {
    super(STORE_ERROR_MESSAGES[op]);
    this.name = 'EmlStoreError';
    this.isMissing = isMissing;
  }
}

export class EncryptedEmlStore implements EmlStore {
  constructor(
    private readonly blobs: BlobStore,
    private readonly ring?: DataKeyRing,
  ) {}

  async put(key: string, eml: Buffer): Promise<void> {
    try {
      await this.blobs.put(key, encryptBytes(eml, this.ring));
    } catch {
      throw new EmlStoreError('put');
    }
  }

  async get(key: string, opts?: GetOptions): Promise<Buffer> {
    try {
      return decryptBytes(await this.blobs.get(key, opts), this.ring);
    } catch (err) {
      throw new EmlStoreError('get', {
        isMissing: err instanceof EmlStoreError && err.isMissing,
      });
    }
  }

  async delete(key: string): Promise<void> {
    try {
      await this.blobs.delete(key);
    } catch {
      throw new EmlStoreError('delete');
    }
  }

  async listDirs(prefix: string, signal?: AbortSignal): Promise<string[]> {
    try {
      return await this.blobs.listDirs(prefix, signal);
    } catch {
      throw new EmlStoreError('list');
    }
  }

  async listFiles(prefix: string, opts?: ListOptions): Promise<FilePage> {
    try {
      return await this.blobs.listFiles(prefix, opts);
    } catch {
      throw new EmlStoreError('list');
    }
  }

  async modifiedAt(key: string): Promise<Date | null> {
    try {
      return await this.blobs.modifiedAt(key);
    } catch {
      throw new EmlStoreError('exists');
    }
  }
}

/** Mọi khóa của hệ thống nằm dưới thư mục này. */
export const EML_ROOT_PREFIX = 'eml/';

/** eml/<yyyy>/<MM>/ theo UTC. So chuỗi hai tiền tố cũng là so thời gian. */
export function emlMonthPrefixOf(date: Date): string {
  const year = String(date.getUTCFullYear()).padStart(4, '0');
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${EML_ROOT_PREFIX}${year}/${month}/`;
}

/**
 * eml/<yyyy>/<MM>/<sha256 của sourceId>-<32 ký tự hex ngẫu nhiên>.bin, năm và tháng theo UTC. Mỗi
 * lần gọi ra một khóa khác, để hai lượt tải cùng một thư không ghi đè hay xóa tệp của nhau.
 */
export function emlKeyOf(sourceId: string, receivedAt: Date): string {
  return `${emlMonthPrefixOf(receivedAt)}${digestOf(sourceId)}-${randomBytes(16).toString('hex')}.bin`;
}

const EML_KEY_RE = /^eml\/\d{4}\/(?:0[1-9]|1[0-2])\/([0-9a-f]{64})(?:-[0-9a-f]{32})?\.bin$/;

/** Đúng mẫu khóa mà hệ thống ghi, gồm cả mẫu cũ không có đuôi ngẫu nhiên. */
export function isEmlKey(key: string): boolean {
  return EML_KEY_RE.test(key);
}

/** Khóa là của đúng nguồn này. Khóa lưu theo mẫu cũ không có đuôi ngẫu nhiên. */
export function isEmlKeyOf(key: string, sourceId: string): boolean {
  return EML_KEY_RE.exec(key)?.[1] === digestOf(sourceId);
}

function digestOf(sourceId: string): string {
  return createHash('sha256').update(sourceId, 'utf8').digest('hex');
}
