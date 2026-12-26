import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { inspect } from 'node:util';
import { afterEach, describe, it } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { EmlStoreError } from '../../src/storage/eml-store.js';
import { S3BlobStore } from '../../src/storage/s3-blob.js';

const BUCKET = 'vpm-test-bucket';
const KEY = 'eml/2026/12/0123456789abcdef.bin';
const ACCESS_ID = 'fake-access-id';
const SECRET_VALUE = 'fake-secret-value';
const HANG_LIMIT_MS = 5_000;

interface SeenRequest {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

type Responder = (req: SeenRequest, res: ServerResponse) => void;

const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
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

/** Lỗi phải là EmlStoreError đúng thao tác, không mang theo lỗi gốc hay chi tiết kho lưu. */
async function expectCleanStoreError(
  action: Promise<unknown>,
  op: 'put' | 'get',
  endpoint: string,
): Promise<void> {
  let caught: unknown;
  try {
    await action;
  } catch (err) {
    caught = err;
  }
  expectSafe(caught instanceof EmlStoreError, 'phải ném EmlStoreError');
  const error = caught as EmlStoreError;
  expectSafe(error.op === op, 'sai op');
  expectSafe(error.cause === undefined, 'không được có cause');
  const rendered = `${error.message}\n${error.stack ?? ''}\n${inspect(error, { depth: 5 })}`;
  const forbidden = [endpoint, new URL(endpoint).host, BUCKET, KEY, ACCESS_ID, SECRET_VALUE];
  expectSafe(
    forbidden.every((value) => !rendered.includes(value)),
    'lỗi chứa URL, bucket hoặc khóa',
  );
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
      const { endpoint } = await startServer((_req, res) => {
        res
          .writeHead(status, { 'content-type': 'application/xml' })
          .end(
            `<?xml version="1.0"?><Error><Code>NoSuchKey</Code><Message>${BUCKET} ${KEY}</Message></Error>`,
          );
      });
      const blobs = new S3BlobStore(configFor(endpoint), { maxAttempts: 1 });

      await expectCleanStoreError(blobs.put(KEY, Buffer.from('x')), 'put', endpoint);
      await expectCleanStoreError(blobs.get(KEY), 'get', endpoint);
    },
  );

  it('T03-11 máy chủ không trả lời thì put, get ném EmlStoreError trong 5 giây', async () => {
    const { endpoint } = await startServer(() => {});
    const blobs = new S3BlobStore(configFor(endpoint), { requestTimeoutMs: 200, maxAttempts: 1 });

    for (const op of ['put', 'get'] as const) {
      const action = op === 'put' ? blobs.put(KEY, Buffer.from('x')) : blobs.get(KEY);
      const outcome = await outcomeWithinLimit(action);
      expectSafe(outcome === 'store-error', 'T03-11: phải ném EmlStoreError trong 5 giây');
    }
  }, 15_000);

  it('T03-12 thân phản hồi dừng giữa chừng thì get ném EmlStoreError trong 5 giây', async () => {
    const { endpoint } = await startServer((_req, res) => {
      res.writeHead(200, { 'content-length': '10' });
      res.write('abc');
    });
    const blobs = new S3BlobStore(configFor(endpoint), { requestTimeoutMs: 200, maxAttempts: 1 });

    const outcome = await outcomeWithinLimit(blobs.get(KEY));

    expectSafe(outcome === 'store-error', 'T03-12: phải ném EmlStoreError trong 5 giây');
  }, 15_000);
});
