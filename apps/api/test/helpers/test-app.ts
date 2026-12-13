import 'reflect-metadata';
import type { Server } from 'node:http';
import type { INestApplication, Type } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { AppModule, configureApp } from '../../src/app.module.js';
import { loadEnv } from '../../src/config/env.js';
import type { Db, DbHandle } from '../../src/db/client.js';
import { DB_HANDLE } from '../../src/db/db.module.js';
import { createTestDb } from './test-db.js';

export interface TestApp {
  app: INestApplication<Server>;
  db: Db;
  close(): Promise<void>;
}

export interface CreateTestAppOptions {
  controllers?: Type[];
  env?: Partial<NodeJS.ProcessEnv>;
}

export async function createTestApp(options?: CreateTestAppOptions): Promise<TestApp> {
  const testDb = await createTestDb();
  const env = loadEnv({
    NODE_ENV: 'test',
    LOGIN_RATE_LIMIT_PER_MIN: '0',
    ...options?.env,
  });

  const fakeHandle: DbHandle = {
    db: testDb.db,
    migrate: async () => {},
    close: async () => {},
  };

  try {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
      controllers: options?.controllers ?? [],
    })
      .overrideProvider(DB_HANDLE)
      .useValue(fakeHandle)
      .compile();

    const app = moduleRef.createNestApplication<NestExpressApplication>();
    configureApp(app, env);

    // Node 24 on Windows can emit TCP RST (ECONNRESET) when supertest sends
    // `Connection: close` and the server destroys the socket before the client
    // drains the response buffer. Using graceful FIN (`sock.end()`) while the
    // test server is running prevents flaky ECONNRESET in e2e tests.
    let closing = false;
    if (process.platform === 'win32') {
      const server = app.getHttpServer();
      server.on('connection', (sock) => {
        const origDestroy = sock.destroy.bind(sock);
        sock.destroy = (...args: Parameters<typeof sock.destroy>) => {
          if (!closing && args.length === 0 && !sock.destroyed) {
            sock.end();
            return sock;
          }
          return origDestroy(...args);
        };
      });
    }

    await app.listen(0, '127.0.0.1');

    return {
      app,
      db: testDb.db,
      close: async () => {
        closing = true;
        await app.close();
        await testDb.close();
      },
    };
  } catch (err) {
    await testDb.close();
    throw err;
  }
}
