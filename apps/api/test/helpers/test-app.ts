import 'reflect-metadata';
import type { Server } from 'node:http';
import type { INestApplication, LoggerService, Type } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { NextFunction, Request, Response } from 'express';
import { AppModule, configureApp } from '../../src/app.module.js';
import { ENV, loadEnv } from '../../src/config/env.js';
import type { Db, DbHandle } from '../../src/db/client.js';
import { DB_HANDLE } from '../../src/db/db.module.js';
import { LOGIN_TIMING, type LoginTiming } from '../../src/modules/m1-platform/core/login-timing.js';
import { EML_STORE, type EmlStore } from '../../src/storage/eml-store.js';
import { MemoryEmlStore } from './memory-eml-store.js';
import { createTestDb, type TestDb } from './test-db.js';

export interface TestApp {
  app: INestApplication<Server>;
  db: Db;
  /** See `TestDb.owner`. */
  owner?: DbHandle;
  close(): Promise<void>;
}

export interface CreateTestAppOptions {
  controllers?: Type[];
  env?: Partial<NodeJS.ProcessEnv>;
  logger?: LoggerService;
  port?: number;
  testDb?: TestDb;
  drainInFlightTimeoutMs?: number;
  /** Mail files stay in memory by default, never on disk. */
  emlStore?: EmlStore;
  /** Lets the app connect pg-boss to `testDb.handle`. By default that throws. */
  useRealHandle?: boolean;
  /**
   * Overrides `LOGIN_TIMING` for AuthService; defaults to `{ stepMs: 1 }` in tests.
   * `'module-default'` overrides nothing: AuthService gets what `M1Module` provides in production.
   */
  loginTiming?: Partial<LoginTiming> | 'module-default';
}

interface InFlightTracker {
  beginDraining(): void;
  activeCount(): number;
  waitForIdle(timeoutMs: number): Promise<boolean>;
}

const TRACKED_ROUTE_METHODS = [
  'get',
  'post',
  'put',
  'patch',
  'delete',
  'options',
  'head',
  'all',
] as const;

type ExpressMethodRecord = Record<
  (typeof TRACKED_ROUTE_METHODS)[number],
  (...args: unknown[]) => unknown
>;

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

interface RequestTrackState {
  routePending: boolean;
  responseDone: boolean;
  released: boolean;
}

const REQUEST_TRACK_STATE = Symbol('vpmRequestTrackState');

type TrackedRequest = Request & {
  [REQUEST_TRACK_STATE]?: RequestTrackState;
};

function attachInFlightTracker(app: NestExpressApplication): InFlightTracker {
  let activeRequests = 0;
  let draining = false;
  const idleWaiters = new Set<() => void>();

  const notifyIfIdle = (): void => {
    if (activeRequests === 0 && idleWaiters.size > 0) {
      for (const resolve of [...idleWaiters]) {
        idleWaiters.delete(resolve);
        resolve();
      }
    }
  };

  const tryRelease = (state: RequestTrackState): void => {
    if (state.released || state.routePending || !state.responseDone) {
      return;
    }
    state.released = true;
    if (activeRequests > 0) {
      activeRequests -= 1;
    }
    notifyIfIdle();
  };

  // Track every HTTP request from entry and reject new requests once draining begins.
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (draining) {
      res.status(503).json({
        code: 'INTERNAL_ERROR',
        message: 'Server shutting down',
      });
      return;
    }
    const state: RequestTrackState = {
      routePending: false,
      responseDone: false,
      released: false,
    };
    (req as TrackedRequest)[REQUEST_TRACK_STATE] = state;
    activeRequests += 1;

    const onResponseDone = (): void => {
      state.responseDone = true;
      tryRelease(state);
    };
    res.once('finish', onResponseDone);
    res.once('close', onResponseDone);
    next();
  });

  // Wrap Nest route handlers registered onto the underlying Express instance so `routePending`
  // stays true across the full async pipeline (Guards -> Pipes -> Interceptors -> Controller
  // -> ExceptionFilter) even if the client aborts the TCP socket and emits `res` 'close' early.
  const expressInstance = app.getHttpAdapter().getInstance() as unknown as ExpressMethodRecord;
  for (const method of TRACKED_ROUTE_METHODS) {
    const orig = expressInstance[method].bind(expressInstance);
    expressInstance[method] = (...args: unknown[]): unknown => {
      // `express.get('trust proxy')` has 1 arg and reads a setting rather than registering a route.
      if (args.length < 2) {
        return orig(...args);
      }
      const wrappedArgs = args.map((arg) => {
        if (typeof arg !== 'function') {
          return arg;
        }
        const handlerFn = arg as (...handlerArgs: unknown[]) => unknown;
        return function wrappedRouteHandler(this: unknown, ...handlerArgs: unknown[]): unknown {
          const req = handlerArgs[0] as TrackedRequest | undefined;
          const res = handlerArgs[1] as Response | undefined;
          const state = req?.[REQUEST_TRACK_STATE];
          let standaloneEntered = false;
          if (state) {
            state.routePending = true;
          } else {
            activeRequests += 1;
            standaloneEntered = true;
          }

          let settled = false;
          const finishRoute = (): void => {
            if (settled) {
              return;
            }
            settled = true;
            if (state) {
              state.routePending = false;
              if (
                !res ||
                res.writableEnded ||
                res.writableFinished ||
                res.destroyed ||
                res.closed ||
                req?.destroyed
              ) {
                state.responseDone = true;
              }
              tryRelease(state);
            } else if (standaloneEntered) {
              if (activeRequests > 0) {
                activeRequests -= 1;
              }
              notifyIfIdle();
            }
          };

          try {
            const result = handlerFn.apply(this, handlerArgs);
            if (isPromiseLike(result)) {
              return Promise.resolve(result).finally(finishRoute);
            }
            finishRoute();
            return result;
          } catch (err) {
            finishRoute();
            throw err;
          }
        };
      });
      return orig(...wrappedArgs);
    };
  }

  return {
    beginDraining(): void {
      draining = true;
    },
    activeCount: () => activeRequests,
    waitForIdle(timeoutMs: number): Promise<boolean> {
      if (activeRequests === 0) {
        return Promise.resolve(true);
      }
      if (timeoutMs <= 0) {
        return Promise.resolve(false);
      }
      return new Promise<boolean>((resolve) => {
        let finished = false;
        const done = (drained: boolean): void => {
          if (finished) {
            return;
          }
          finished = true;
          clearTimeout(timer);
          idleWaiters.delete(onIdle);
          resolve(drained);
        };
        const onIdle = (): void => done(true);
        const timer = setTimeout(() => done(false), timeoutMs);
        idleWaiters.add(onIdle);
      });
    },
  };
}

async function runWithTimeout(
  promise: Promise<void>,
  timeoutMs: number,
  onTimeout: () => void,
): Promise<{ timedOut: boolean; error: Error | undefined }> {
  if (timeoutMs <= 0) {
    onTimeout();
    void promise.catch(() => undefined);
    return { timedOut: true, error: undefined };
  }
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      onTimeout();
      void promise.catch(() => undefined);
      resolve({ timedOut: true, error: undefined });
    }, timeoutMs);

    promise.then(
      () => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve({ timedOut: false, error: undefined });
      },
      (err: unknown) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve({
          timedOut: false,
          error: err instanceof Error ? err : new Error(String(err)),
        });
      },
    );
  });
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

    const realHandle = options?.useRealHandle ? testDb.handle : undefined;
    if (options?.useRealHandle && !realHandle) {
      throw new Error('useRealHandle needs a testDb with a handle');
    }
    const fakeHandle: DbHandle = {
      db: testDb.db,
      migrate: async () => {},
      // `closeDbOnce` closes the database, also with the real handle.
      close: async () => {},
      pendingMigrations: () => Promise.resolve(0),
      bossOptions: () => {
        throw new Error('bossOptions is not available on fakeHandle');
      },
      bossSenderOptions: () => {
        if (!realHandle) {
          throw new Error('bossSenderOptions is not available on fakeHandle');
        }
        return realHandle.bossSenderOptions();
      },
    };

    let moduleBuilder = Test.createTestingModule({
      imports: [AppModule],
      controllers: options?.controllers ?? [],
    })
      .overrideProvider(ENV)
      .useValue(env)
      .overrideProvider(DB_HANDLE)
      .useValue(fakeHandle)
      .overrideProvider(EML_STORE)
      .useValue(options?.emlStore ?? new MemoryEmlStore());
    if (options?.loginTiming !== 'module-default') {
      moduleBuilder = moduleBuilder
        .overrideProvider(LOGIN_TIMING)
        .useValue(options?.loginTiming ?? { stepMs: 1 });
    }
    const moduleRef = await moduleBuilder.compile();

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
      ...(testDb.owner ? { owner: testDb.owner } : {}),
      close: async () => {
        if (closed) {
          return;
        }
        closed = true;
        closing = true;

        if (!tracker || drainTimeoutMs === undefined) {
          try {
            await listeningApp.close();
          } finally {
            await closeDbOnce();
          }
          return;
        }

        const deadline = Date.now() + drainTimeoutMs;
        const server = listeningApp.getHttpServer();
        let drainedBeforeClose: boolean;
        let drainedAfterClose = true;
        let closeResult: { timedOut: boolean; error: Error | undefined };

        try {
          tracker.beginDraining();
          drainedBeforeClose = await tracker.waitForIdle(Math.max(0, deadline - Date.now()));
          if (drainedBeforeClose) {
            server.closeIdleConnections?.();
          } else {
            server.closeAllConnections?.();
          }
          closeResult = await runWithTimeout(
            listeningApp.close(),
            Math.max(0, deadline - Date.now()),
            () => {
              server.closeAllConnections?.();
            },
          );
          if (!closeResult.timedOut && tracker.activeCount() > 0) {
            drainedAfterClose = await tracker.waitForIdle(Math.max(0, deadline - Date.now()));
          }
        } finally {
          await closeDbOnce();
        }

        if (closeResult.error !== undefined) {
          throw closeResult.error;
        }
        if (
          !drainedBeforeClose ||
          closeResult.timedOut ||
          !drainedAfterClose ||
          tracker.activeCount() > 0
        ) {
          throw new Error(
            `TestApp shutdown timed out after ${drainTimeoutMs}ms (inFlight=${tracker.activeCount()})`,
          );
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
