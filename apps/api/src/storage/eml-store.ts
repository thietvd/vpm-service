import { createHash } from 'node:crypto';
import { decryptBytes, encryptBytes, type DataKeyRing } from '../common/crypto.js';

export const EML_STORE = Symbol('EML_STORE');

export interface GetOptions {
  /** Cỡ tối đa của bản đang lưu (đã mã hóa). Quá cỡ thì ném lỗi trước khi đọc thân. */
  maxBytes?: number;
}

/** Tự mã hóa khi ghi, giải mã khi đọc. */
export interface EmlStore {
  put(key: string, eml: Buffer): Promise<void>;
  get(key: string, opts?: GetOptions): Promise<Buffer>;
}

export interface BlobStore {
  put(key: string, body: Buffer): Promise<void>;
  get(key: string, opts?: GetOptions): Promise<Buffer>;
}

/** Thông báo cố định: không kèm lỗi gốc, đường dẫn, URL, bucket hay khóa. */
export class EmlStoreError extends Error {
  constructor(readonly op: 'put' | 'get') {
    super(op === 'put' ? 'EML_STORE_PUT_FAILED' : 'EML_STORE_GET_FAILED');
    this.name = 'EmlStoreError';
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
    } catch {
      throw new EmlStoreError('get');
    }
  }
}

/** eml/<yyyy>/<MM>/<sha256 của sourceId>.bin, năm và tháng theo UTC. */
export function emlKeyOf(sourceId: string, receivedAt: Date): string {
  const year = String(receivedAt.getUTCFullYear()).padStart(4, '0');
  const month = String(receivedAt.getUTCMonth() + 1).padStart(2, '0');
  const digest = createHash('sha256').update(sourceId, 'utf8').digest('hex');
  return `eml/${year}/${month}/${digest}.bin`;
}
