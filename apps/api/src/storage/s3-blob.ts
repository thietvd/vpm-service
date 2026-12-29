import type { Readable } from 'node:stream';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import type { Env } from '../config/env.js';
import {
  EmlStoreError,
  type BlobStore,
  type FilePage,
  type GetOptions,
  type ListOptions,
  type StoredFile,
} from './eml-store.js';

export type S3BlobConfig = NonNullable<Env['s3']>;

export interface S3BlobTuning {
  requestTimeoutMs?: number;
  socketTimeoutMs?: number;
  totalTimeoutMs?: number;
  maxAttempts?: number;
}

const CONNECTION_TIMEOUT_MS = 5_000;
const REQUEST_TIMEOUT_MS = 30_000;
const SOCKET_TIMEOUT_MS = 30_000;
const TOTAL_TIMEOUT_MS = 120_000;
const MAX_ATTEMPTS = 3;

export class S3BlobStore implements BlobStore {
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly totalTimeoutMs: number;

  constructor(config: S3BlobConfig, tuning: S3BlobTuning = {}) {
    this.bucket = config.bucket;
    this.totalTimeoutMs = tuning.totalTimeoutMs ?? TOTAL_TIMEOUT_MS;
    this.client = new S3Client({
      endpoint: config.endpoint,
      region: config.region,
      forcePathStyle: config.forcePathStyle,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
      // Nhiều kho tương thích S3 không nhận kiểu checksum mặc định của SDK.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      // Yêu cầu tạo phiên S3 Express không nhận hạn tổng của từng lệnh; không dùng loại kho này.
      disableS3ExpressSessionAuth: true,
      maxAttempts: tuning.maxAttempts ?? MAX_ATTEMPTS,
      requestHandler: {
        connectionTimeout: CONNECTION_TIMEOUT_MS,
        requestTimeout: tuning.requestTimeoutMs ?? REQUEST_TIMEOUT_MS,
        // Thiếu cờ này, quá requestTimeout chỉ ghi cảnh báo.
        throwOnRequestTimeout: true,
        // requestTimeout ngừng đếm khi nhận header; socketTimeout chặn thân phản hồi bị treo.
        socketTimeout: tuning.socketTimeoutMs ?? SOCKET_TIMEOUT_MS,
      },
    });
  }

  async put(key: string, body: Buffer): Promise<void> {
    try {
      await this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body }), {
        abortSignal: AbortSignal.timeout(this.totalTimeoutMs),
      });
    } catch {
      throw new EmlStoreError('put');
    }
  }

  async get(key: string, { maxBytes }: GetOptions = {}): Promise<Buffer> {
    try {
      const output = await this.client.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: key }),
        // Hạn tổng gồm cả các lần thử lại và việc đọc thân phản hồi.
        { abortSignal: AbortSignal.timeout(this.totalTimeoutMs) },
      );
      // Kho không báo cỡ thì không biết trước, nên cũng từ chối.
      if (maxBytes !== undefined && (output.ContentLength ?? Infinity) > maxBytes) {
        // Không đóng thì kết nối bị giữ tới khi thân được đọc hết.
        (output.Body as Readable).destroy();
        throw new Error('EML_TOO_LARGE');
      }
      return Buffer.from(await output.Body!.transformToByteArray());
    } catch (err) {
      throw new EmlStoreError('get', { isMissing: isMissingKey(err) });
    }
  }

  async delete(key: string): Promise<void> {
    try {
      const output = await this.client.send(
        new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
        { abortSignal: AbortSignal.timeout(this.totalTimeoutMs) },
      );
      // 200, 202 có thể đến từ proxy; dấu xóa nghĩa là bucket lưu phiên bản, bản cũ vẫn còn.
      if (output.$metadata.httpStatusCode !== 204 || output.DeleteMarker) {
        throw new Error('EML_NOT_DELETED');
      }
    } catch (err) {
      if (!isMissingKey(err)) {
        throw new EmlStoreError('delete');
      }
    }
  }

  async listDirs(prefix: string, signal?: AbortSignal): Promise<string[]> {
    try {
      const names: string[] = [];
      let cursor: string | undefined;
      do {
        const { dirs, next } = await this.listPage(prefix, { delimiter: '/', cursor, signal });
        names.push(...dirs.map((dir) => dir.slice(prefix.length, -1)));
        cursor = next ?? undefined;
      } while (cursor !== undefined);
      return names.sort();
    } catch {
      throw new EmlStoreError('list');
    }
  }

  async listFiles(prefix: string, { cursor, signal }: ListOptions = {}): Promise<FilePage> {
    try {
      const { files, next } = await this.listPage(prefix, { cursor, signal });
      return { files, next };
    } catch {
      throw new EmlStoreError('list');
    }
  }

  async modifiedAt(key: string): Promise<Date | null> {
    try {
      const { LastModified: modifiedAt } = await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
        { abortSignal: AbortSignal.timeout(this.totalTimeoutMs) },
      );
      // Trang lạ của proxy cũng là 200, nhưng không có giờ ghi.
      if (modifiedAt === undefined) {
        throw new Error('EML_TIME_MISSING');
      }
      return modifiedAt;
    } catch (err) {
      // Phản hồi của HEAD không có thân, nên không có mã lỗi của S3 mà chỉ còn mã HTTP.
      if (err instanceof S3ServiceException && err.$metadata.httpStatusCode === 404) {
        return null;
      }
      throw new EmlStoreError('exists');
    }
  }

  /**
   * Đúng một lệnh. Trang không nói rõ là đã hết hay còn, thiếu phần nào, hoặc trả thứ ngoài `prefix`
   * thì ném lỗi, không dùng phần còn lại: bên gọi xóa tệp theo danh sách này.
   */
  private async listPage(
    prefix: string,
    { delimiter, cursor, signal }: ListOptions & { delimiter?: string },
  ): Promise<{ files: StoredFile[]; dirs: string[]; next: string | null }> {
    const timeout = AbortSignal.timeout(this.totalTimeoutMs);
    const page = await this.client.send(
      new ListObjectsV2Command({
        Bucket: this.bucket,
        Prefix: prefix,
        Delimiter: delimiter,
        ContinuationToken: cursor,
      }),
      { abortSignal: signal === undefined ? timeout : AbortSignal.any([timeout, signal]) },
    );
    // Trang lạ của proxy cũng là 200, nhưng không có IsTruncated.
    if (page.IsTruncated === undefined) {
      throw new Error('EML_LIST_INCOMPLETE');
    }
    const files = (page.Contents ?? []).map(({ Key: key, LastModified: modifiedAt }) => {
      if (!key?.startsWith(prefix) || modifiedAt === undefined) {
        throw new Error('EML_LIST_INCOMPLETE');
      }
      return { key, modifiedAt };
    });
    const dirs = (page.CommonPrefixes ?? []).map(({ Prefix: dir }) => {
      if (!dir?.startsWith(prefix)) {
        throw new Error('EML_LIST_INCOMPLETE');
      }
      return dir;
    });
    // Không phải kho nào cũng trả KeyCount.
    if (page.KeyCount !== undefined && page.KeyCount !== files.length + dirs.length) {
      throw new Error('EML_LIST_INCOMPLETE');
    }
    if (!page.IsTruncated) {
      return { files, dirs, next: null };
    }
    // Mã trang trùng mã vừa gửi thì đọc mãi một trang.
    if (!page.NextContinuationToken || page.NextContinuationToken === cursor) {
      throw new Error('EML_LIST_INCOMPLETE');
    }
    return { files, dirs, next: page.NextContinuationToken };
  }
}

/** Khi xóa, S3 trả 204 cả khi không có khóa, nhưng một số kho tương thích trả lỗi này. */
function isMissingKey(err: unknown): boolean {
  return (
    err instanceof S3ServiceException &&
    err.name === 'NoSuchKey' &&
    err.$metadata.httpStatusCode === 404
  );
}
