import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import type { AddressInfo, Socket } from 'node:net';
import { isDeepStrictEqual } from 'node:util';
import { type S3ClientConfig } from '@aws-sdk/client-s3';
import { afterEach, describe, it, vi } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { EmlStoreError } from '../../src/storage/eml-store.js';
import { S3BlobStore } from '../../src/storage/s3-blob.js';
import { allOf, expectCleanStoreError } from './expect-store-error.js';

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
  const sent = { bytes: 0 };
  const server = await startServer((_req, res) => {
    res.writeHead(200, { 'content-length': '100000' });
    const timer = setInterval(() => {
      res.write('a');
      sent.bytes += 1;
    }, 50);
    res.on('close', () => clearInterval(timer));
  });
  return { ...server, sent };
}

/** Ghi lại socket phía client: Node trên Windows đôi khi không báo đóng cho máy chủ. */
function watchClientSockets(): Socket[] {
  const sockets: Socket[] = [];
  const onSocket = (message: unknown) => {
    sockets.push((message as { socket: Socket }).socket);
  };
  subscribe('net.client.socket', onSocket);
  closers.push(() => {
    unsubscribe('net.client.socket', onSocket);
    return Promise.resolve();
  });
  return sockets;
}

const OPS = ['put', 'get', 'delete'] as const;

function run(blobs: S3BlobStore, op: (typeof OPS)[number]): Promise<unknown> {
  return op === 'put' ? blobs.put(KEY, Buffer.from('x')) : blobs[op](KEY);
}

/** Máy chủ luôn trả lỗi S3 với mã `code`. */
function startErrorServer(status: number, code: string) {
  return startServer((_req, res) => {
    res
      .writeHead(status, { 'content-type': 'application/xml' })
      .end(
        `<?xml version="1.0"?><Error><Code>${code}</Code><Message>${BUCKET} ${KEY}</Message></Error>`,
      );
  });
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
      const { endpoint, seen } = await startErrorServer(status, 'NoSuchKey');
      const blobs = new S3BlobStore(configFor(endpoint), { maxAttempts: 1 });

      await expectCleanStoreError(run(blobs, 'put'), 'put', forbiddenFor(endpoint));
      await expectCleanStoreError(run(blobs, 'get'), 'get', forbiddenFor(endpoint), {
        isMissing: status === 404,
      });
      expectSafe(seen.map((req) => req.method).join() === 'PUT,GET', 'sai yêu cầu tới máy chủ');
    },
  );

  it.each([
    [404, 'NoSuchBucket'],
    [403, 'AccessDenied'],
  ] as const)('máy chủ trả %i %s thì get không coi là thiếu tệp', async (status, code) => {
    const { endpoint } = await startErrorServer(status, code);
    const blobs = new S3BlobStore(configFor(endpoint), { maxAttempts: 1 });

    await expectCleanStoreError(blobs.get(KEY), 'get', forbiddenFor(endpoint));
  });

  it('T01-08 delete gửi đúng một DELETE tới đúng khóa', async () => {
    const { endpoint, seen } = await startServer((_req, res) => {
      res.writeHead(204).end();
    });

    await new S3BlobStore(configFor(endpoint)).delete(KEY);

    expectSafe(seen.length === 1 && seen[0]!.method === 'DELETE', 'phải đúng một yêu cầu DELETE');
    expectSafe(
      new URL(seen[0]!.url, endpoint).pathname === `/${BUCKET}/${KEY}`,
      'DELETE sai đường dẫn kiểu path style',
    );
  });

  it('T01-08 kho báo không có khóa thì delete coi là xong', async () => {
    const { endpoint, seen } = await startErrorServer(404, 'NoSuchKey');

    await new S3BlobStore(configFor(endpoint), { maxAttempts: 1 }).delete(KEY);

    expectSafe(seen.length === 1, 'phải đúng một yêu cầu');
  });

  it.each([
    [404, 'NoSuchBucket'],
    [403, 'AccessDenied'],
    [500, 'NoSuchKey'],
  ] as const)(
    'T01-08 máy chủ trả %i %s thì delete ném EmlStoreError sạch',
    async (status, code) => {
      const { endpoint, seen } = await startErrorServer(status, code);
      const blobs = new S3BlobStore(configFor(endpoint), { maxAttempts: 1 });

      await expectCleanStoreError(blobs.delete(KEY), 'delete', forbiddenFor(endpoint));
      expectSafe(seen.length === 1, 'phải đúng một yêu cầu');
    },
  );

  it.each([
    ['202', 202, {}, ''],
    ['200 kèm trang lạ', 200, { 'content-type': 'text/html' }, '<html><body>Sign in</body></html>'],
    ['200 không có thân', 200, {}, ''],
    ['204 kèm dấu xóa', 204, { 'x-amz-delete-marker': 'true', 'x-amz-version-id': 'v2' }, ''],
  ] as const)(
    'máy chủ trả %s thì delete ném EmlStoreError sạch, vì tệp có thể còn',
    async (_name, status, headers, body) => {
      const { endpoint, seen } = await startServer((_req, res) => {
        res.writeHead(status, headers).end(body);
      });
      const blobs = new S3BlobStore(configFor(endpoint), { maxAttempts: 1 });

      await expectCleanStoreError(blobs.delete(KEY), 'delete', forbiddenFor(endpoint));
      expectSafe(seen.length === 1, 'phải đúng một yêu cầu');
    },
  );

  it('T03-11 máy chủ không trả lời thì put, get, delete ném EmlStoreError trong 5 giây', async () => {
    const { endpoint, seen } = await startServer(() => {});
    const blobs = new S3BlobStore(configFor(endpoint), {
      requestTimeoutMs: 200,
      socketTimeoutMs: LONG_MS,
      maxAttempts: 1,
    });

    for (const [index, op] of OPS.entries()) {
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

  it('quá maxBytes thì get ném lỗi ngay khi có header, không đọc thân và đóng kết nối', async () => {
    const { endpoint, seen } = await startTrickleServer();
    const sockets = watchClientSockets();
    const blobs = new S3BlobStore(configFor(endpoint), { maxAttempts: 1 });

    const outcome = await outcomeWithinLimit(blobs.get(KEY, { maxBytes: 99_999 }));

    expectSafe(outcome === 'store-error', 'phải ném EmlStoreError mà không chờ thân');
    expectSafe(seen.length === 1, 'phải đúng một yêu cầu');
    expectSafe(sockets.length === 1 && sockets[0]!.destroyed, 'phải đóng kết nối');
  }, 15_000);

  it('đúng maxBytes thì đọc được; không biết cỡ thì từ chối khi có maxBytes', async () => {
    const body = Buffer.from('0123456789');
    let hasLength = true;
    const { endpoint } = await startServer((_req, res) => {
      res.writeHead(200, hasLength ? { 'content-length': String(body.length) } : {});
      res.write(body);
      res.end();
    });
    const blobs = new S3BlobStore(configFor(endpoint), { maxAttempts: 1 });

    expectSafe((await blobs.get(KEY, { maxBytes: 10 })).equals(body), 'đúng cỡ thì phải đọc được');
    await expectCleanStoreError(blobs.get(KEY, { maxBytes: 9 }), 'get', forbiddenFor(endpoint));
    hasLength = false;
    expectSafe((await blobs.get(KEY)).equals(body), 'không truyền maxBytes thì như cũ');
    await expectCleanStoreError(blobs.get(KEY, { maxBytes: 10 }), 'get', forbiddenFor(endpoint));
  });

  const totalOnly = {
    totalTimeoutMs: 1_000,
    requestTimeoutMs: LONG_MS,
    socketTimeoutMs: LONG_MS,
    maxAttempts: 1,
  };

  it.each(OPS)(
    'T03-13 thân phản hồi nhỏ giọt không dừng thì %s hết hạn tổng và đóng kết nối',
    async (op) => {
      const { endpoint, seen, sent } = await startTrickleServer();
      const sockets = watchClientSockets();
      const blobs = new S3BlobStore(configFor(endpoint), totalOnly);

      const outcome = await outcomeWithinLimit(run(blobs, op));

      expectSafe(outcome === 'store-error', 'T03-13: phải ném EmlStoreError trong 5 giây');
      expectSafe(seen.length === 1, 'T03-13: phải đúng một yêu cầu');
      expectSafe(sent.bytes > 0, 'T03-13: hạn phải nổ khi thân đang nhỏ giọt');
      expectSafe(
        sockets.length === 1 && sockets[0]!.destroyed,
        'T03-13: client phải hủy kết nối khi hết hạn',
      );
    },
    15_000,
  );

  it.each(OPS)(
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

  describe('list', () => {
    const page = (keys: string[], next?: string) =>
      `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>${BUCKET}</Name><Prefix>eml/</Prefix><KeyCount>${keys.length}</KeyCount><MaxKeys>1000</MaxKeys><IsTruncated>${next !== undefined}</IsTruncated>${next === undefined ? '' : `<NextContinuationToken>${next}</NextContinuationToken>`}${keys
        .map(
          (key) =>
            `<Contents><Key>${key}</Key><LastModified>2026-12-20T01:02:03.000Z</LastModified><Size>1</Size></Contents>`,
        )
        .join('')}</ListBucketResult>`;
    const startPages = (...pages: string[]) => {
      const left = [...pages];
      return startServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'application/xml' }).end(left.shift());
      });
    };

    it('đọc đủ hai trang, đúng tiền tố và dấu trang, mỗi trang có hạn 120 giây', async () => {
      const { endpoint, seen } = await startPages(
        page(['eml/2026/11/a.bin', 'eml/2026/11/b.bin'], 'trang-2'),
        page(['eml/2026/12/c.bin']),
      );
      const timeout = vi.spyOn(AbortSignal, 'timeout');

      const files = await allOf(new S3BlobStore(configFor(endpoint)).list('eml/'));

      const modifiedAt = new Date('2026-12-20T01:02:03Z');
      const expected = ['11/a', '11/b', '12/c'].map((name) => ({
        key: `eml/2026/${name}.bin`,
        modifiedAt,
      }));
      expectSafe(isDeepStrictEqual(files, expected), 'sai danh sách');
      const asked = seen.map(({ method, url }) => {
        const { pathname, searchParams: query } = new URL(url, endpoint);
        return [
          method,
          pathname.replace(/\/$/, ''),
          query.get('list-type'),
          query.get('prefix'),
          query.get('continuation-token'),
        ];
      });
      expectSafe(
        isDeepStrictEqual(asked, [
          ['GET', `/${BUCKET}`, '2', 'eml/', null],
          ['GET', `/${BUCKET}`, '2', 'eml/', 'trang-2'],
        ]),
        'sai yêu cầu tới máy chủ',
      );
      expectSafe(
        timeout.mock.calls.map(([ms]) => ms).join() === '120000,120000',
        'mỗi trang phải có hạn tổng 120 giây',
      );
    });

    it('danh sách rỗng thì không trả gì', async () => {
      const { endpoint } = await startPages(page([]));
      expectSafe(
        (await allOf(new S3BlobStore(configFor(endpoint)).list('eml/'))).length === 0,
        'danh sách phải rỗng',
      );
    });

    it.each([
      ['trang lạ', '<html><body>Sign in</body></html>'],
      ['không có thân', ''],
      ['còn trang sau mà không có dấu trang', page([KEY], '')],
      ['thiếu giờ sửa', page([KEY]).replace(/<LastModified>.*<\/LastModified>/, '')],
    ])('200 mà %s thì ném EmlStoreError sạch', async (_name, body) => {
      const { endpoint, seen } = await startPages(body);
      const blobs = new S3BlobStore(configFor(endpoint), { maxAttempts: 1 });
      await expectCleanStoreError(allOf(blobs.list('eml/')), 'list', forbiddenFor(endpoint));
      expectSafe(seen.length === 1, 'phải đúng một yêu cầu');
    });

    it('không có quyền liệt kê thì ném EmlStoreError sạch', async () => {
      const { endpoint } = await startErrorServer(403, 'AccessDenied');
      const blobs = new S3BlobStore(configFor(endpoint), { maxAttempts: 1 });
      await expectCleanStoreError(allOf(blobs.list('eml/')), 'list', forbiddenFor(endpoint));
    });

    it('thân phản hồi nhỏ giọt không dừng thì hết hạn tổng', async () => {
      const { endpoint, sent } = await startTrickleServer();
      const blobs = new S3BlobStore(configFor(endpoint), totalOnly);
      const outcome = await outcomeWithinLimit(allOf(blobs.list('eml/')));
      expectSafe(outcome === 'store-error', 'phải ném EmlStoreError trong 5 giây');
      expectSafe(sent.bytes > 0, 'hạn phải nổ khi thân đang nhỏ giọt');
    }, 15_000);
  });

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
      disableS3ExpressSessionAuth: true,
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

  it('hạn tổng mặc định của mỗi lần put, get, delete là 120 giây', async () => {
    const { endpoint, seen } = await startServer((req, res) => {
      res.writeHead(req.method === 'DELETE' ? 204 : 200, { etag: '"0"' }).end();
    });
    const blobs = new S3BlobStore(configFor(endpoint));
    const timeout = vi.spyOn(AbortSignal, 'timeout');

    await blobs.put(KEY, Buffer.from('x'));
    await blobs.get(KEY);
    await blobs.delete(KEY);

    expectSafe(
      seen.map((req) => req.method).join() === 'PUT,GET,DELETE',
      'sai yêu cầu tới máy chủ',
    );
    expectSafe(
      timeout.mock.calls.map(([ms]) => ms).join() === '120000,120000,120000',
      'hạn tổng mặc định phải là 120 giây',
    );
  });
});
