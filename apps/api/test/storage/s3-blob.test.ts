import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import type { AddressInfo, Socket } from 'node:net';
import { isDeepStrictEqual } from 'node:util';
import { type S3ClientConfig } from '@aws-sdk/client-s3';
import { afterEach, describe, it, vi } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { EmlStoreError } from '../../src/storage/eml-store.js';
import { S3BlobStore } from '../../src/storage/s3-blob.js';
import { expectCleanStoreError } from './expect-store-error.js';
import { S3_MODIFIED_AT, s3Page } from './s3-page.js';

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

  describe('T10-12: liệt kê và kiểm tệp', () => {
    /** Trả lần lượt từng trang cho mỗi yêu cầu. */
    const startPages = (...pages: string[]) => {
      const left = [...pages];
      return startServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'application/xml' }).end(left.shift());
      });
    };
    const askedOf = (endpoint: string, seen: SeenRequest[]) =>
      seen.map(({ method, url }) => {
        const { pathname, searchParams: query } = new URL(url, endpoint);
        return [
          method,
          pathname.replace(/\/$/, ''),
          query.get('list-type'),
          query.get('prefix'),
          query.get('delimiter'),
          query.get('continuation-token'),
        ];
      });
    const MONTH = 'eml/2026/11/';
    const filesOf = (...names: string[]) =>
      names.map((name) => ({ key: `${MONTH}${name}`, modifiedAt: new Date(S3_MODIFIED_AT) }));

    it('listFiles: mỗi lần gọi đúng một trang, trang sau theo mã trang, đủ tệp của hai trang', async () => {
      const { endpoint, seen } = await startPages(
        s3Page([`${MONTH}a.bin`, `${MONTH}b.bin`], { next: 'trang-2' }),
        s3Page([`${MONTH}c.bin`]),
      );
      const blobs = new S3BlobStore(configFor(endpoint));

      const first = await blobs.listFiles(MONTH);
      expectSafe(
        isDeepStrictEqual(first, { files: filesOf('a.bin', 'b.bin'), next: 'trang-2' }),
        'T10-12: sai trang đầu',
      );
      expectSafe(seen.length === 1, 'T10-12: mỗi lần gọi đúng một yêu cầu');
      const second = await blobs.listFiles(MONTH, { cursor: first.next! });
      expectSafe(
        isDeepStrictEqual(second, { files: filesOf('c.bin'), next: null }),
        'T10-12: sai trang cuối',
      );
      expectSafe(
        isDeepStrictEqual(askedOf(endpoint, seen), [
          ['GET', `/${BUCKET}`, '2', MONTH, null, null],
          ['GET', `/${BUCKET}`, '2', MONTH, null, 'trang-2'],
        ]),
        'T10-12: sai yêu cầu tới máy chủ',
      );
    });

    it('listDirs: đủ thư mục của hai trang, chỉ còn tên, tăng dần', async () => {
      const { endpoint, seen } = await startPages(
        s3Page([], { dirs: ['eml/2026/', 'eml/2024/'], next: 'trang-2' }),
        s3Page([], { dirs: ['eml/2025/'] }),
      );

      const dirs = await new S3BlobStore(configFor(endpoint)).listDirs('eml/');

      expectSafe(isDeepStrictEqual(dirs, ['2024', '2025', '2026']), 'T10-12: sai thư mục');
      expectSafe(
        isDeepStrictEqual(askedOf(endpoint, seen), [
          ['GET', `/${BUCKET}`, '2', 'eml/', '/', null],
          ['GET', `/${BUCKET}`, '2', 'eml/', '/', 'trang-2'],
        ]),
        'T10-12: sai yêu cầu tới máy chủ',
      );
    });

    it('không có gì thì cả hai trả rỗng', async () => {
      const { endpoint } = await startPages(s3Page([]), s3Page([]));
      const blobs = new S3BlobStore(configFor(endpoint));
      expectSafe(
        isDeepStrictEqual(await blobs.listFiles(MONTH), { files: [], next: null }),
        'T10-12: danh sách tệp phải rỗng',
      );
      expectSafe((await blobs.listDirs('eml/')).length === 0, 'T10-12: phải không có thư mục');
    });

    const withoutTag = (page: string, tag: string) =>
      page.replace(new RegExp(`<${tag}>.*?</${tag}>`), '');
    const withKeyCount = (page: string, count: number) =>
      page.replace(/<KeyCount>\d+</, `<KeyCount>${count}<`);
    const filePage = s3Page([`${MONTH}a.bin`]);
    const dirPage = s3Page([], { dirs: ['eml/2026/'] });
    it.each([
      ['listFiles', 'trang lạ của proxy', '<html><body>Sign in</body></html>'],
      ['listFiles', 'thiếu IsTruncated', withoutTag(filePage, 'IsTruncated')],
      ['listFiles', 'còn trang mà thiếu mã trang', s3Page([`${MONTH}a.bin`], { next: '' })],
      ['listFiles', 'tệp thiếu giờ ghi', withoutTag(filePage, 'LastModified')],
      ['listFiles', 'tệp thiếu khóa', withoutTag(filePage, 'Key')],
      ['listDirs', 'trang lạ của proxy', '<html><body>Sign in</body></html>'],
      ['listDirs', 'thiếu IsTruncated', withoutTag(dirPage, 'IsTruncated')],
      ['listDirs', 'thư mục thiếu tên', dirPage.replace('<Prefix>eml/2026/</Prefix>', '<A>1</A>')],
      ['listDirs', 'còn trang mà thiếu mã trang', s3Page([], { dirs: ['eml/2026/'], next: '' })],
      ['listFiles', 'có tệp ngoài thư mục đã hỏi', s3Page([`${MONTH}a.bin`, 'khac/a.bin'])],
      ['listDirs', 'có thư mục ngoài nơi đã hỏi', s3Page([], { dirs: ['eml/2026/', 'khac/2/'] })],
      ['listFiles', 'KeyCount lớn hơn số tệp', withKeyCount(filePage, 2)],
      ['listFiles', 'KeyCount nhỏ hơn số tệp', withKeyCount(filePage, 0)],
      ['listDirs', 'KeyCount lớn hơn số thư mục', withKeyCount(dirPage, 2)],
      ['listDirs', 'KeyCount nhỏ hơn số thư mục', withKeyCount(dirPage, 0)],
    ] as const)('%s: 200 mà %s thì ném EmlStoreError sạch', async (op, _name, body) => {
      const { endpoint, seen } = await startPages(body);
      const blobs = new S3BlobStore(configFor(endpoint), { maxAttempts: 1 });
      await expectCleanStoreError(blobs[op]('eml/'), 'list', forbiddenFor(endpoint));
      expectSafe(seen.length === 1, 'phải đúng một yêu cầu');
    });

    it('T10-20: không có KeyCount thì vẫn nhận; KeyCount đếm cả tệp lẫn thư mục', async () => {
      const both = s3Page(['eml/a.bin'], { dirs: ['eml/2026/'] });
      const { endpoint } = await startPages(
        withoutTag(filePage, 'KeyCount'),
        withoutTag(dirPage, 'KeyCount'),
        both,
      );
      const blobs = new S3BlobStore(configFor(endpoint));
      expectSafe(
        isDeepStrictEqual(await blobs.listFiles('eml/'), { files: filesOf('a.bin'), next: null }),
        'T10-20: sai danh sách tệp',
      );
      const withoutCount = await blobs.listDirs('eml/');
      expectSafe(isDeepStrictEqual(withoutCount, ['2026']), 'T10-20: sai khi thiếu KeyCount');
      const withFile = await blobs.listDirs('eml/');
      expectSafe(isDeepStrictEqual(withFile, ['2026']), 'T10-20: sai khi có cả tệp');
    });

    it('T10-20 listFiles: mã trang mới trùng mã vừa gửi thì ném EmlStoreError sạch', async () => {
      const { endpoint, seen } = await startPages(s3Page([`${MONTH}a.bin`], { next: 'trang-2' }));
      const blobs = new S3BlobStore(configFor(endpoint), { maxAttempts: 1 });
      const run = blobs.listFiles(MONTH, { cursor: 'trang-2' });
      await expectCleanStoreError(run, 'list', forbiddenFor(endpoint));
      expectSafe(seen.length === 1, 'phải đúng một yêu cầu');
    });

    it('T10-20 listDirs: mã trang mới trùng mã vừa gửi thì ném EmlStoreError sạch', async () => {
      const page = s3Page([], { dirs: ['eml/2026/'], next: 'trang-2' });
      const { endpoint, seen } = await startPages(page, page, dirPage);
      const blobs = new S3BlobStore(configFor(endpoint), { maxAttempts: 1 });
      await expectCleanStoreError(blobs.listDirs('eml/'), 'list', forbiddenFor(endpoint));
      expectSafe(seen.length === 2, 'phải dừng ở trang lặp lại');
    });

    it.each(['listFiles', 'listDirs'] as const)(
      '%s: không có quyền liệt kê, hoặc trang thứ hai hỏng, thì ném EmlStoreError sạch',
      async (op) => {
        const denied = await startErrorServer(403, 'AccessDenied');
        const blobs = new S3BlobStore(configFor(denied.endpoint), { maxAttempts: 1 });
        await expectCleanStoreError(blobs[op]('eml/'), 'list', forbiddenFor(denied.endpoint));

        const broken = await startPages(s3Page([], { dirs: ['eml/2026/'], next: 'trang-2' }), '');
        const second = new S3BlobStore(configFor(broken.endpoint), { maxAttempts: 1 });
        const run =
          op === 'listDirs'
            ? second.listDirs('eml/')
            : second
                .listFiles('eml/')
                .then(({ next }) => second.listFiles('eml/', { cursor: next! }));
        await expectCleanStoreError(run, 'list', forbiddenFor(broken.endpoint));
        expectSafe(broken.seen.length === 2, 'phải đọc tới trang thứ hai');
      },
    );

    const HEAD_TIME = { 'last-modified': 'Sun, 20 Dec 2026 01:02:03 GMT' };
    it.each([
      ['200 có giờ ghi', 200, HEAD_TIME, Date.parse('2026-12-20T01:02:03Z')],
      ['404', 404, {}, null],
      ['200 thiếu giờ ghi', 200, {}, 'lỗi'],
      ['200 mà giờ ghi không đọc được', 200, { 'last-modified': 'hom qua' }, 'lỗi'],
      ['403', 403, {}, 'lỗi'],
      ['500', 500, {}, 'lỗi'],
    ] as const)('modifiedAt: máy chủ trả %s cho HEAD', async (_n, status, headers, expected) => {
      const { endpoint, seen } = await startServer((_req, res) => {
        res.writeHead(status, headers).end();
      });
      const blobs = new S3BlobStore(configFor(endpoint), { maxAttempts: 1 });
      if (expected === 'lỗi') {
        await expectCleanStoreError(blobs.modifiedAt(KEY), 'exists', forbiddenFor(endpoint));
      } else {
        const modifiedAt = await blobs.modifiedAt(KEY);
        expectSafe((modifiedAt?.getTime() ?? null) === expected, 'T10-12: sai giờ ghi');
      }
      expectSafe(
        seen.length === 1 &&
          seen[0]!.method === 'HEAD' &&
          new URL(seen[0]!.url, endpoint).pathname === `/${BUCKET}/${KEY}`,
        'phải đúng một yêu cầu HEAD tới đúng khóa',
      );
    });

    const LIST_OPS = [
      ['listDirs', (blobs: S3BlobStore, signal?: AbortSignal) => blobs.listDirs('eml/', signal)],
      [
        'listFiles',
        (blobs: S3BlobStore, signal?: AbortSignal) => blobs.listFiles('eml/', { signal }),
      ],
    ] as const;

    it.each([...LIST_OPS, ['modifiedAt', (blobs: S3BlobStore) => blobs.modifiedAt(KEY)] as const])(
      '%s: máy chủ không trả lời thì hết hạn tổng',
      async (_op, start) => {
        const { endpoint, seen } = await startServer(() => {});
        const blobs = new S3BlobStore(configFor(endpoint), totalOnly);
        expectSafe(
          (await outcomeWithinLimit(start(blobs))) === 'store-error',
          'phải ném EmlStoreError trong 5 giây',
        );
        expectSafe(seen.length === 1, 'phải đúng một yêu cầu');
      },
      15_000,
    );

    it.each(LIST_OPS)(
      'T10-06 %s: signal cắt lệnh đang chờ, không đợi hết hạn tổng',
      async (_op, start) => {
        const stop = new AbortController();
        const { endpoint, seen } = await startServer(() => stop.abort());
        const blobs = new S3BlobStore(configFor(endpoint), {
          totalTimeoutMs: LONG_MS,
          requestTimeoutMs: LONG_MS,
          socketTimeoutMs: LONG_MS,
        });
        expectSafe(
          (await outcomeWithinLimit(start(blobs, stop.signal))) === 'store-error',
          'T10-06: phải dừng ngay khi có signal',
        );
        expectSafe(seen.length === 1, 'T10-06: không được thử lại sau khi dừng');
      },
      15_000,
    );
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

  it('hạn tổng mặc định của mỗi lệnh là 120 giây', async () => {
    const { endpoint, seen } = await startServer((req, res) => {
      const body = req.url.includes('list-type=2') ? s3Page([]) : '';
      const headers = { etag: '"0"', 'last-modified': 'Sun, 20 Dec 2026 01:02:03 GMT' };
      res.writeHead(req.method === 'DELETE' ? 204 : 200, headers).end(body);
    });
    const blobs = new S3BlobStore(configFor(endpoint));
    const timeout = vi.spyOn(AbortSignal, 'timeout');

    await blobs.put(KEY, Buffer.from('x'));
    await blobs.get(KEY);
    await blobs.delete(KEY);
    await blobs.modifiedAt(KEY);
    await blobs.listDirs('eml/');
    await blobs.listFiles('eml/');

    expectSafe(
      seen.map((req) => req.method).join() === 'PUT,GET,DELETE,HEAD,GET,GET',
      'sai yêu cầu tới máy chủ',
    );
    expectSafe(
      timeout.mock.calls.map(([ms]) => ms).join() === Array(6).fill('120000').join(),
      'hạn tổng mặc định phải là 120 giây',
    );
  });
});
