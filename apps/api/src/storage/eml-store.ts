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

/** Tự mã hóa khi ghi, giải mã khi đọc. */
export interface EmlStore {
  put(key: string, eml: Buffer): Promise<void>;
  get(key: string, opts?: GetOptions): Promise<Buffer>;
  /** Không có tệp thì coi là xong. */
  delete(key: string): Promise<void>;
  /** Các tệp có khóa bắt đầu bằng `prefix`, theo thứ tự khóa. */
  list(prefix: string): AsyncIterable<StoredFile>;
}

export interface BlobStore {
  put(key: string, body: Buffer): Promise<void>;
  get(key: string, opts?: GetOptions): Promise<Buffer>;
  /** Không có tệp thì coi là xong. */
  delete(key: string): Promise<void>;
  /** Các tệp có khóa bắt đầu bằng `prefix`, theo thứ tự khóa. */
  list(prefix: string): AsyncIterable<StoredFile>;
}

const STORE_ERROR_MESSAGES = {
  put: 'EML_STORE_PUT_FAILED',
  get: 'EML_STORE_GET_FAILED',
  delete: 'EML_STORE_DELETE_FAILED',
  list: 'EML_STORE_LIST_FAILED',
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

  async *list(prefix: string): AsyncGenerator<StoredFile> {
    try {
      yield* this.blobs.list(prefix);
    } catch {
      throw new EmlStoreError('list');
    }
  }
}

/** Mọi khóa của hệ thống bắt đầu bằng tiền tố này. */
export const EML_KEY_PREFIX = 'eml/';

/** eml/<yyyy>/<MM>/ theo UTC. So chuỗi hai tiền tố cũng là so thời gian. */
export function emlMonthPrefixOf(date: Date): string {
  const year = String(date.getUTCFullYear()).padStart(4, '0');
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${EML_KEY_PREFIX}${year}/${month}/`;
}

/**
 * eml/<yyyy>/<MM>/<sha256 của sourceId>-<32 ký tự hex ngẫu nhiên>.bin, năm và tháng theo UTC. Mỗi
 * lần gọi ra một khóa khác, để hai lượt tải cùng một thư không ghi đè hay xóa tệp của nhau.
 */
export function emlKeyOf(sourceId: string, receivedAt: Date): string {
  return `${emlMonthPrefixOf(receivedAt)}${digestOf(sourceId)}-${randomBytes(16).toString('hex')}.bin`;
}

const EML_KEY_RE = /^eml\/\d{4}\/(?:0[1-9]|1[0-2])\/([0-9a-f]{64})(?:-[0-9a-f]{32})?\.bin$/;

/** Khóa đúng mẫu mà hệ thống ghi. */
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
