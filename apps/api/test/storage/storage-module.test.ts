import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Global, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { decryptBytes } from '../../src/common/crypto.js';
import { ENV, loadEnv, type Env } from '../../src/config/env.js';
import { EML_STORE, type EmlStore } from '../../src/storage/eml-store.js';
import { StorageModule } from '../../src/storage/storage.module.js';
import { WorkerModule } from '../../src/worker.module.js';

const KEY = 'eml/2026/12/0123456789abcdef.bin';
const BODY = Buffer.from('noi dung thu nghiem');

const dataKey = randomBytes(32);
const keyVars = { DATA_KEYS: `1:${dataKey.toString('base64')}`, DATA_KEY_CURRENT: '1' };
const ring = { keys: new Map([[1, dataKey]]), currentKeyId: 1 };

let dir: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vpm-eml-module-'));
  // Bộ khóa trong process.env khác bộ khóa trong ENV: nơi lưu chỉ được dùng ENV.
  vi.stubEnv('DATA_KEYS', `1:${randomBytes(32).toString('base64')}`);
  vi.stubEnv('DATA_KEY_CURRENT', '1');
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(dir, { recursive: true, force: true });
});

async function withStore(env: Env, use: (store: EmlStore) => Promise<void>): Promise<void> {
  @Global()
  @Module({ providers: [{ provide: ENV, useValue: env }], exports: [ENV] })
  class TestEnvModule {}

  const moduleRef = await Test.createTestingModule({
    imports: [TestEnvModule, StorageModule],
  }).compile();
  try {
    await use(moduleRef.get<EmlStore>(EML_STORE));
  } finally {
    await moduleRef.close();
  }
}

async function expectEncryptedFile(file: string): Promise<void> {
  expectSafe(existsSync(file), 'không ghi đúng thư mục');
  const payload = await fs.readFile(file);
  expectSafe(!payload.includes(BODY), 'tệp chưa mã hóa');
  expectSafe(decryptBytes(payload, ring).equals(BODY), 'không dùng bộ khóa của ENV');
}

describe('StorageModule', () => {
  it('có EML_DIR thì ghi vào đó, mã hóa bằng bộ khóa của ENV', async () => {
    await withStore(loadEnv({ ...keyVars, EML_DIR: dir }), async (store) => {
      await store.put(KEY, BODY);
      await expectEncryptedFile(path.join(dir, KEY));
      expectSafe((await store.get(KEY)).equals(BODY), 'get sai');
    });
  });

  it('không có S3 và EML_DIR thì ghi vào vpm-eml trong thư mục tạm của máy', async () => {
    for (const name of ['TMPDIR', 'TMP', 'TEMP']) {
      vi.stubEnv(name, dir);
    }
    await withStore(loadEnv(keyVars), async (store) => {
      await store.put(KEY, BODY);
      await expectEncryptedFile(path.join(dir, 'vpm-eml', KEY));
    });
  });

  it('có nhóm S3 thì dùng S3, không dùng EML_DIR', async () => {
    const seen: string[] = [];
    const server = createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        seen.push(req.method ?? '');
        res.writeHead(200, { etag: '"0"' }).end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const env = loadEnv({
      ...keyVars,
      EML_DIR: dir,
      S3_ENDPOINT: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      S3_BUCKET: 'vpm-test-bucket',
      S3_ACCESS_KEY_ID: 'fake-access-id',
      S3_SECRET_ACCESS_KEY: 'fake-secret-value',
    });
    try {
      await withStore(env, async (store) => {
        await store.put(KEY, BODY);
      });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    expectSafe(seen.join() === 'PUT', 'phải ghi qua S3');
    expectSafe((await fs.readdir(dir)).length === 0, 'không được ghi vào EML_DIR');
  });

  it('WorkerModule nhập StorageModule', () => {
    const imports = Reflect.getMetadata('imports', WorkerModule) as unknown[];
    expectSafe(imports.includes(StorageModule), 'WorkerModule thiếu StorageModule');
  });
});
