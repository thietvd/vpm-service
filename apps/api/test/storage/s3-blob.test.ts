import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { isDeepStrictEqual } from 'node:util';
import { S3Client, type S3ClientConfig } from '@aws-sdk/client-s3';
import { afterEach, describe, it, vi } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { EmlStoreError } from '../../src/storage/eml-store.js';
import { S3BlobStore } from '../../src/storage/s3-blob.js';
import { expectCleanStoreError } from './expect-store-error.js';

const BUCKET = 'vpm-test-bucket';
const KEY = 'eml/2026/12/0123456789abcdef.bin';
const ACCESS_ID = 'fake-access-id';
const SECRET_VALUE = 'fake-secret-value';
const HANG_LIMIT_MS = 5_000;
const LONG_MS = 60_000;

/** Cấu hình được truyền cho S3Client; client vẫn là bản thật. */
const clientConfigs = vi.hoisted(() => [] as unknown[]);

vi.mock('@aws-sdk/client-s3', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@aws-sdk/client-s3')>();
  class ObservedS3Client extends actual.S3Client {
    constructor(config: S3ClientConfig) {
      // Chép trước khi SDK ghi thêm giá trị đã phân giải vào object.
      const passed = { ...config, requestHandler: { ...config.requestHandler } };
      super(config);
      clientConfigs.push(passed);
    }
  }
  return { ...actual, S3Client: ObservedS3Client };
});

interface SeenRequest {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

type Responder = (req: SeenRequest, res: ServerResponse) => void;

const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of closers.splice(0)) {
    await close();
  }
});

async function startServer(respond: Responder): Promise<{ endpoint: string; seen: SeenRequest[] }> {
  const seen: SeenRequest[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const request: SeenRequest = {
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        body: Buffer.concat(chunks),
      };
      seen.push(request);
      respond(request, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return { endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

function configFor(endpoint: string) {
  return {
    endpoint,
    region: 'us-east-1',
    bucket: BUCKET,
    accessKeyId: ACCESS_ID,
    secretAccessKey: SECRET_VALUE,
    forcePathStyle: true,
  };
}

async function outcomeWithinLimit(action: Promise<unknown>): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const outcome = await Promise.race([
    action.then(
      () => 'resolved',
      (err: unknown) => (err instanceof EmlStoreError ? 'store-error' : 'other'),
    ),
    new Promise<string>((resolve) => {
      timer = setTimeout(() => resolve('hung'), HANG_LIMIT_MS);
    }),
  ]);
  clearTimeout(timer);
  return outcome;
}

function forbiddenFor(endpoint: string): string[] {
  return [endpoint, new URL(endpoint).host, BUCKET, KEY, ACCESS_ID, SECRET_VALUE];
}

/** Máy chủ gửi header rồi nhỏ giọt một byte mỗi 50 ms, không bao giờ kết thúc. */
async function startTrickleServer() {
  let markClosed = () => {};
  const closed = new Promise<string>((resolve) => {
    markClosed = () => resolve('closed');
  });
  const server = await startServer((_req, res) => {
    res.writeHead(200, { 'content-length': '100000' });
    const timer = setInterval(() => res.write('a'), 50);
    res.on('close', () => {
      clearInterval(timer);
      markClosed();
    });
  });
  return { ...server, closed };
}

async function expectConnectionClosed(closed: Promise<string>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const outcome = await Promise.race([
    closed,
    new Promise<string>((resolve) => {
      timer = setTimeout(() => resolve('open'), HANG_LIMIT_MS);
    }),
  ]);
  clearTimeout(timer);
  expectSafe(outcome === 'closed', 'máy chủ phải thấy kết nối bị đóng');
}

function run(blobs: S3BlobStore, op: 'put' | 'get'): Promise<unknown> {
  return op === 'put' ? blobs.put(KEY, Buffer.from('x')) : blobs.get(KEY);
}

describe('S3BlobStore', () => {
  it('T03-06 PUT gửi đúng byte, không kèm checksum hay aws-chunked, GET trả đúng byte', async () => {
    const objects = new Map<string, Buffer>();
    const { endpoint, seen } = await startServer((req, res) => {
      const path = new URL(req.url, 'http://localhost').pathname;
      if (req.method === 'PUT') {
        objects.set(path, req.body);
        res.writeHead(200, { etag: '"0"' }).end();
        return;
      }
      const stored = objects.get(path) ?? Buffer.alloc(0);
      res.writeHead(200, { 'content-length': String(stored.length) }).end(stored);
    });
    const blobs = new S3BlobStore(configFor(endpoint));
    const body = Buffer.from([0, 255, 128, 13, 10, 65]);

    await blobs.put(KEY, body);
    const read = await blobs.get(KEY);

    expectSafe(seen.length === 2, 'phải có đúng một PUT và một GET');
    const put = seen[0]!;
    expectSafe(put.method === 'PUT', 'yêu cầu đầu phải là PUT');
    expectSafe(
      new URL(put.url, endpoint).pathname === `/${BUCKET}/${KEY}`,
      'PUT sai đường dẫn kiểu path style',
    );
    expectSafe(put.body.equals(body), 'PUT phải gửi đúng byte');
    const names = Object.keys(put.headers);
    expectSafe(
      !names.some((name) => name.startsWith('x-amz-checksum-')),
      'PUT không được có header x-amz-checksum-*',
    );
    expectSafe(
      !names.includes('x-amz-trailer') &&
        !names.includes('x-amz-sdk-checksum-algorithm') &&
        !String(put.headers['content-encoding'] ?? '').includes('aws-chunked') &&
        !String(put.headers['x-amz-content-sha256'] ?? '').startsWith('STREAMING-'),
      'PUT không được dùng aws-chunked',
    );
    expectSafe(seen[1]!.method === 'GET', 'yêu cầu sau phải là GET');
    expectSafe(
      seen[1]!.headers['x-amz-checksum-mode'] === undefined,
      'GET không được đòi kiểm checksum',
    );
    expectSafe(read.equals(body), 'GET phải trả đúng byte');
  });

  it.each([404, 500])(
    'T03-07 máy chủ trả %i thì put, get ném EmlStoreError sạch',
    async (status) => {
      const { endpoint, seen } = await startServer((_req, res) => {
        res
          .writeHead(status, { 'content-type': 'application/xml' })
          .end(
            `<?xml version="1.0"?><Error><Code>NoSuchKey</Code><Message>${BUCKET} ${KEY}</Message></Error>`,
          );
      });
      const blobs = new S3BlobStore(configFor(endpoint), { maxAttempts: 1 });

      await expectCleanStoreError(run(blobs, 'put'), 'put', forbiddenFor(endpoint));
      await expectCleanStoreError(run(blobs, 'get'), 'get', forbiddenFor(endpoint));
      expectSafe(seen.map((req) => req.method).join() === 'PUT,GET', 'sai yêu cầu tới máy chủ');
    },
  );

  it('T03-11 máy chủ không trả lời thì put, get ném EmlStoreError trong 5 giây', async () => {
    const { endpoint, seen } = await startServer(() => {});
    const blobs = new S3BlobStore(configFor(endpoint), {
      requestTimeoutMs: 200,
      socketTimeoutMs: LONG_MS,
      maxAttempts: 1,
    });

    for (const [index, op] of (['put', 'get'] as const).entries()) {
      const outcome = await outcomeWithinLimit(run(blobs, op));
      expectSafe(outcome === 'store-error', 'T03-11: phải ném EmlStoreError trong 5 giây');
      expectSafe(
        seen.length === index + 1 && seen[index]!.method === op.toUpperCase(),
        'T03-11: phải đúng một yêu cầu đúng thao tác mỗi lần gọi',
      );
    }
  }, 15_000);

  it('T03-12 thân phản hồi dừng giữa chừng thì get ném EmlStoreError trong 5 giây', async () => {
    const { endpoint, seen } = await startServer((_req, res) => {
      res.writeHead(200, { 'content-length': '10' });
      res.write('abc');
    });
    const blobs = new S3BlobStore(configFor(endpoint), {
      requestTimeoutMs: LONG_MS,
      socketTimeoutMs: 200,
      maxAttempts: 1,
    });

    const outcome = await outcomeWithinLimit(blobs.get(KEY));

    expectSafe(outcome === 'store-error', 'T03-12: phải ném EmlStoreError trong 5 giây');
    expectSafe(seen.length === 1 && seen[0]!.method === 'GET', 'T03-12: phải đúng một yêu cầu GET');
  }, 15_000);

  const totalOnly = {
    totalTimeoutMs: 300,
    requestTimeoutMs: LONG_MS,
    socketTimeoutMs: LONG_MS,
    maxAttempts: 1,
  };

  it.each(['put', 'get'] as const)(
    'T03-13 thân phản hồi nhỏ giọt không dừng thì %s hết hạn tổng và đóng kết nối',
    // Node trên Windows đôi khi (đo 2/60) không báo FIN cho máy chủ dù client đã hủy socket.
    // Mã không đóng kết nối thì cả ba lần đều đỏ.
    { retry: 2, timeout: 15_000 },
    async (op) => {
      const { endpoint, seen, closed } = await startTrickleServer();
      const blobs = new S3BlobStore(configFor(endpoint), totalOnly);

      const outcome = await outcomeWithinLimit(run(blobs, op));

      expectSafe(outcome === 'store-error', 'T03-13: phải ném EmlStoreError trong 5 giây');
      expectSafe(seen.length === 1, 'T03-13: phải đúng một yêu cầu');
      await expectConnectionClosed(closed);
    },
  );

  // Chỉ kiểm get kết thúc: đường này chỉ còn res.destroy(), Node trên Windows không đảm bảo
  // phía máy chủ thấy đóng kết nối.
  it('T03-13 hạn gắn trên thân của get tự dừng được thân, không nhờ hạn của send', async () => {
    // Kiểu thuộc tính hàm để gọi lại bản gốc với đúng `this`.
    const prototype = S3Client.prototype as unknown as {
      send: (this: S3Client, command: unknown) => Promise<unknown>;
    };
    const send = prototype.send;
    vi.spyOn(S3Client.prototype, 'send').mockImplementation(function (
      this: S3Client,
      command: unknown,
    ) {
      return send.call(this, command);
    } as never);
    const { endpoint } = await startTrickleServer();
    const blobs = new S3BlobStore(configFor(endpoint), totalOnly);

    const outcome = await outcomeWithinLimit(blobs.get(KEY));

    expectSafe(outcome === 'store-error', 'T03-13: hạn trên thân phải dừng được get');
  }, 15_000);

  it.each(['put', 'get'] as const)(
    'T03-13 hạn tổng của %s gồm cả các lần thử lại',
    async (op) => {
      const { endpoint, seen } = await startServer(() => {});
      const blobs = new S3BlobStore(configFor(endpoint), {
        totalTimeoutMs: 1_500,
        requestTimeoutMs: 100,
        socketTimeoutMs: LONG_MS,
        maxAttempts: 50,
      });

      const outcome = await outcomeWithinLimit(run(blobs, op));

      expectSafe(outcome === 'store-error', 'T03-13: thử lại phải dừng khi hết hạn tổng');
      expectSafe(seen.length >= 2, 'T03-13: ca này phải có thử lại');
    },
    15_000,
  );

  it('cấu hình mặc định: 5.000/30.000/30.000 ms, ném khi quá hạn, 3 lần thử', () => {
    clientConfigs.length = 0;
    const config = configFor('https://s3.example.com');

    new S3BlobStore(config);

    const expected = {
      endpoint: config.endpoint,
      region: config.region,
      forcePathStyle: true,
      credentials: { accessKeyId: ACCESS_ID, secretAccessKey: SECRET_VALUE },
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      maxAttempts: 3,
      requestHandler: {
        connectionTimeout: 5_000,
        requestTimeout: 30_000,
        throwOnRequestTimeout: true,
        socketTimeout: 30_000,
      },
    };
    expectSafe(
      clientConfigs.length === 1 && isDeepStrictEqual(clientConfigs[0], expected),
      'cấu hình mặc định truyền cho S3Client bị đổi',
    );
  });

  it('hạn tổng mặc định của mỗi lần put, get là 120 giây', async () => {
    const { endpoint, seen } = await startServer((_req, res) => {
      res.writeHead(200, { etag: '"0"' }).end();
    });
    const blobs = new S3BlobStore(configFor(endpoint));
    const timeout = vi.spyOn(AbortSignal, 'timeout');

    await blobs.put(KEY, Buffer.from('x'));
    await blobs.get(KEY);

    expectSafe(seen.map((req) => req.method).join() === 'PUT,GET', 'sai yêu cầu tới máy chủ');
    expectSafe(
      timeout.mock.calls.map(([ms]) => ms).join() === '120000,120000,121000',
      'hạn tổng mặc định phải là 120 giây, lớp dự phòng trên thân của get là 121 giây',
    );
  });
});
