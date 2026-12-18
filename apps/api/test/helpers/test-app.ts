import 'reflect-metadata';
import type { Server } from 'node:http';
import type { INestApplication, LoggerService, Type } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { AppModule, configureApp } from '../../src/app.module.js';
import { ENV, loadEnv } from '../../src/config/env.js';
import type { Db, DbHandle } from '../../src/db/client.js';
import { DB_HANDLE } from '../../src/db/db.module.js';
import { createTestDb, type TestDb } from './test-db.js';

export interface TestApp {
  app: INestApplication<Server>;
  db: Db;
  close(): Promise<void>;
}

export interface CreateTestAppOptions {
  controllers?: Type[];
  env?: Partial<NodeJS.ProcessEnv>;
  logger?: LoggerService;
  port?: number;
  testDb?: TestDb;
}

export async function createTestApp(options?: CreateTestAppOptions): Promise<TestApp> {
  const env = loadEnv({
    NODE_ENV: 'test',
    LOGIN_RATE_LIMIT_PER_MIN: '0',
    ...options?.env,
  });

  const testDb = options?.testDb ?? (await createTestDb());

  const fakeHandle: DbHandle = {
    db: testDb.db,
    migrate: async () => {},
    close: async () => {},
  };

  let app: NestExpressApplication | undefined;
  try {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
      controllers: options?.controllers ?? [],
    })
      .overrideProvider(ENV)
      .useValue(env)
      .overrideProvider(DB_HANDLE)
      .useValue(fakeHandle)
      .compile();

    app = moduleRef.createNestApplication<NestExpressApplication>(
      options?.logger !== undefined ? { logger: options.logger } : undefined,
    );
    configureApp(app, env, options?.logger);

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

    await app.listen(options?.port ?? 0, '127.0.0.1');

    const listeningApp = app;
    let closed = false;
    return {
      app: listeningApp,
      db: testDb.db,
      close: async () => {
        if (closed) {
          return;
        }
        closed = true;
        closing = true;
        try {
          await listeningApp.close();
        } finally {
          await testDb.close();
        }
      },
    };
  } catch (err) {
    try {
      if (app) {
        await app.close();
      }
    } finally {
      await testDb.close();
    }
    throw err;
  }
}
