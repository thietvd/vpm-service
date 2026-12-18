import 'reflect-metadata';
import type { Server } from 'node:http';
import type {
  CallHandler,
  ExecutionContext,
  INestApplication,
  LoggerService,
  NestInterceptor,
  Type,
} from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { NextFunction, Request, Response } from 'express';
import { finalize, type Observable } from 'rxjs';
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
  drainInFlightTimeoutMs?: number;
}

interface InFlightTracker {
  beginDraining(): void;
  waitForIdle(timeoutMs: number): Promise<void>;
}

function attachInFlightTracker(app: NestExpressApplication): InFlightTracker {
  let activeCount = 0;
  let draining = false;
  const idleWaiters = new Set<() => void>();

  const enter = (): void => {
    activeCount += 1;
  };

  const leave = (): void => {
    if (activeCount > 0) {
      activeCount -= 1;
    }
    if (activeCount === 0 && idleWaiters.size > 0) {
      for (const resolve of [...idleWaiters]) {
        idleWaiters.delete(resolve);
        resolve();
      }
    }
  };

  app.use((_req: Request, res: Response, next: NextFunction) => {
    if (draining) {
      res.status(503).json({
        code: 'INTERNAL_ERROR',
        message: 'Server shutting down',
      });
      return;
    }
    enter();
    let settled = false;
    const onDone = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      leave();
    };
    res.once('finish', onDone);
    res.once('close', onDone);
    next();
  });

  const interceptor: NestInterceptor = {
    intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
      enter();
      return next.handle().pipe(finalize(leave));
    },
  };
  app.useGlobalInterceptors(interceptor);

  return {
    beginDraining(): void {
      draining = true;
    },
    waitForIdle(timeoutMs: number): Promise<void> {
      if (activeCount === 0 || timeoutMs <= 0) {
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => {
        let finished = false;
        const done = (): void => {
          if (finished) {
            return;
          }
          finished = true;
          clearTimeout(timer);
          idleWaiters.delete(done);
          resolve();
        };
        const timer = setTimeout(done, timeoutMs);
        idleWaiters.add(done);
      });
    },
  };
}

export async function createTestApp(options?: CreateTestAppOptions): Promise<TestApp> {
  let testDb: TestDb | undefined = options?.testDb;
  let app: NestExpressApplication | undefined;
  let dbClosed = false;
  const closeDbOnce = async (): Promise<void> => {
    if (dbClosed || !testDb) {
      return;
    }
    dbClosed = true;
    await testDb.close();
  };

  try {
    const env = loadEnv({
      NODE_ENV: 'test',
      LOGIN_RATE_LIMIT_PER_MIN: '0',
      ...options?.env,
    });

    if (!testDb) {
      testDb = await createTestDb();
    }

    const fakeHandle: DbHandle = {
      db: testDb.db,
      migrate: async () => {},
      close: async () => {},
    };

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

    const drainTimeoutMs = options?.drainInFlightTimeoutMs;
    const tracker =
      drainTimeoutMs !== undefined && drainTimeoutMs > 0 ? attachInFlightTracker(app) : null;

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
          const deadline =
            tracker && drainTimeoutMs !== undefined ? Date.now() + drainTimeoutMs : 0;
          if (tracker && drainTimeoutMs !== undefined) {
            tracker.beginDraining();
            await tracker.waitForIdle(drainTimeoutMs);
          }
          await listeningApp.close();
          if (tracker) {
            await tracker.waitForIdle(Math.max(0, deadline - Date.now()));
          }
        } finally {
          await closeDbOnce();
        }
      },
    };
  } catch (err) {
    try {
      if (app) {
        await app.close();
      }
    } finally {
      await closeDbOnce();
    }
    throw err;
  }
}
