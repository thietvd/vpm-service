import { addAbortSignal, type Readable } from 'node:stream';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { Env } from '../config/env.js';
import { EmlStoreError, type BlobStore } from './eml-store.js';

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
// Hạn trên thân là lớp dự phòng, nổ sau hạn của send. Nếu nổ cùng lúc, res.destroy() chen vào
// req.destroy() và (Node 24 trên Windows) thường không đóng được kết nối phía máy chủ.
const BODY_DEADLINE_GRACE_MS = 1_000;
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

  async get(key: string): Promise<Buffer> {
    try {
      // Một hạn tổng cho cả các lần thử lại và việc đọc thân phản hồi.
      const abortSignal = AbortSignal.timeout(this.totalTimeoutMs);
      const bodySignal = AbortSignal.timeout(this.totalTimeoutMs + BODY_DEADLINE_GRACE_MS);
      const output = await this.client.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: key }),
        { abortSignal },
      );
      const body = output.Body!;
      addAbortSignal(bodySignal, body as Readable);
      return Buffer.from(await body.transformToByteArray());
    } catch {
      throw new EmlStoreError('get');
    }
  }
}
