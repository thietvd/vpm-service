import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import {
  test as base,
  expect,
  type APIRequestContext,
  type APIResponse,
  type BrowserContext,
} from '@playwright/test';
import type { HttpMethod } from '@vpm/api-client';
import type { LoginInput, MeDto } from '@vpm/shared';

export const WEB_PORT = 4174;
export const API_PORT = 4175;
export const WEB_ORIGIN = `http://127.0.0.1:${WEB_PORT}`;
export const API_ORIGIN = `http://127.0.0.1:${API_PORT}`;

const WRITE_METHODS = new Set<HttpMethod>(['POST', 'PUT', 'PATCH', 'DELETE']);
const ANSI_ESCAPE_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[a-zA-Z]`, 'g');
const API_BOOT_TIMEOUT_MS = 30_000;
const API_IPC_TIMEOUT_MS = 30_000;
const PREVIEW_BIND_TIMEOUT_MS = 20_000;
const PREVIEW_PROBE_TIMEOUT_MS = 3_000;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const VITE_LOCAL_BOUND_LINE_RE = new RegExp(
  `^\\s*➜\\s+Local:\\s+${escapeRegExp(WEB_ORIGIN)}\\/?\\s*$`,
);

type PlaywrightFetchOptions = NonNullable<Parameters<APIRequestContext['fetch']>[1]>;

export interface RealSession {
  context: BrowserContext;
  me: MeDto;
}

export interface ApiCallOptions {
  data?: unknown;
  multipart?: PlaywrightFetchOptions['multipart'];
  origin?: string | null;
  csrf?: string | null;
}

type ServerIpcMessage =
  | { type: 'booted' }
  | { type: 'boot_error'; message: string }
  | { id: number; type: 'ready'; username: string; tempPassword: string }
  | { id: number; type: 'ok' }
  | { id: number; type: 'error'; message: string };

interface ResetResult {
  username: string;
  tempPassword: string;
}

interface RealApiController {
  reset(): Promise<ResetResult>;
  closeCurrent(): Promise<void>;
  setLoginRateLimit(limit: number): Promise<void>;
  shutdown(): Promise<void>;
  isExited(): boolean;
  onUnexpectedExit(cb: () => void): void;
}

interface RealServerRuntime {
  api: RealApiController;
  assertAlive: () => void;
  getUnexpectedExitError: () => Error | null;
}

interface RealWorkerFixtures {
  _realServers: RealServerRuntime;
}

interface RealTestFixtures {
  _resetRealApi: ResetResult;
  adminCredentials: LoginInput;
  adminSession: RealSession;
  apiCall: (
    session: RealSession,
    method: HttpMethod,
    path: string,
    options?: ApiCallOptions,
  ) => Promise<APIResponse>;
  setLoginRateLimit: (limit: number) => Promise<void>;
}

function buildCleanEnv(overrides: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env['TEST_DATABASE_URL'];
  delete env['DATABASE_URL'];
  delete env['PGLITE_DIR'];
  delete env['MIGRATIONS_DIR'];
  delete env['APP_ORIGIN'];
  delete env['VPM_API_TARGET'];
  return { ...env, ...overrides };
}

function isServerIpcMessage(value: unknown): value is ServerIpcMessage {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Record<string, unknown>)['type'] === 'string'
  );
}

async function waitForChildExit(child: ChildProcess, timeoutMs: number): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore already exited child.
      }
      resolve();
    }, timeoutMs);

    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function stopChildProcess(child: ChildProcess, timeoutMs = 5_000): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  try {
    child.kill('SIGTERM');
  } catch {
    return;
  }
  await waitForChildExit(child, timeoutMs);
}

async function startRealApiProcess(apiRoot: string): Promise<RealApiController> {
  const serverEntry = path.resolve(apiRoot, 'dist/web-test/test/helpers/web-server.js');
  const child = spawn(process.execPath, [serverEntry], {
    cwd: apiRoot,
    env: buildCleanEnv({
      NODE_ENV: 'test',
      APP_ORIGIN: WEB_ORIGIN,
    }),
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });

  let nextId = 1;
  let exited = false;
  let unexpectedExitHandler: (() => void) | null = null;
  const pending = new Map<
    number,
    { resolve: (msg: ServerIpcMessage) => void; reject: (err: Error) => void }
  >();

  let bootResolve: (() => void) | null = null;
  let bootReject: ((err: Error) => void) | null = null;
  const bootPromise = new Promise<void>((resolve, reject) => {
    bootResolve = resolve;
    bootReject = reject;
  });

  const rejectAllPending = (err: Error) => {
    if (bootReject) {
      const fn = bootReject;
      bootResolve = null;
      bootReject = null;
      fn(err);
    }
    for (const entry of pending.values()) {
      entry.reject(err);
    }
    pending.clear();
  };

  child.on('message', (raw: unknown) => {
    if (!isServerIpcMessage(raw)) {
      return;
    }
    if (raw.type === 'booted') {
      if (bootResolve) {
        const fn = bootResolve;
        bootResolve = null;
        bootReject = null;
        fn();
      }
      return;
    }
    if (raw.type === 'boot_error') {
      rejectAllPending(new Error(`Real API web-server boot failed: ${raw.message}`));
      return;
    }
    if ('id' in raw) {
      const waiter = pending.get(raw.id);
      if (waiter) {
        pending.delete(raw.id);
        if (raw.type === 'error') {
          waiter.reject(new Error(`Real API web-server error: ${raw.message}`));
        } else {
          waiter.resolve(raw);
        }
      }
    }
  });

  child.once('error', (err) => {
    exited = true;
    unexpectedExitHandler?.();
    rejectAllPending(new Error(`Real API web-server spawn failed: ${err.message}`));
  });

  child.once('exit', (code, signal) => {
    exited = true;
    unexpectedExitHandler?.();
    rejectAllPending(
      new Error(`Real API web-server exited unexpectedly (code=${code}, signal=${signal})`),
    );
  });

  const sendRequest = (payload: Record<string, unknown>): Promise<ServerIpcMessage> => {
    if (!child.connected || child.exitCode !== null) {
      return Promise.reject(new Error('Real API web-server IPC channel is not connected'));
    }
    const id = nextId++;
    return new Promise<ServerIpcMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (pending.delete(id)) {
          reject(
            new Error(`Timed out waiting for web-server IPC reply (${String(payload['type'])})`),
          );
        }
      }, API_IPC_TIMEOUT_MS);

      pending.set(id, {
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      child.send({ id, ...payload }, (err) => {
        if (err) {
          clearTimeout(timer);
          pending.delete(id);
          reject(new Error(`Failed to send IPC message to web-server: ${err.message}`));
        }
      });
    });
  };

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(
          new Error(
            `Timed out waiting for real API web-server boot after ${API_BOOT_TIMEOUT_MS}ms`,
          ),
        );
      }, API_BOOT_TIMEOUT_MS);
      bootPromise.then(
        () => {
          clearTimeout(timer);
          resolve();
        },
        (err: unknown) => {
          clearTimeout(timer);
          reject(err instanceof Error ? err : new Error('Real API web-server boot failed'));
        },
      );
    });
  } catch (err) {
    await stopChildProcess(child);
    throw err;
  }

  return {
    async reset(): Promise<ResetResult> {
      const reply = await sendRequest({
        type: 'reset',
        port: API_PORT,
        webOrigin: WEB_ORIGIN,
      });
      if (reply.type !== 'ready') {
        throw new Error(`Unexpected web-server reply to reset: ${reply.type}`);
      }
      return { username: reply.username, tempPassword: reply.tempPassword };
    },
    async closeCurrent(): Promise<void> {
      if (!child.connected || child.exitCode !== null) {
        return;
      }
      await sendRequest({ type: 'closeCurrent' });
    },
    async setLoginRateLimit(limit: number): Promise<void> {
      const reply = await sendRequest({ type: 'setLoginRateLimit', limit });
      if (reply.type !== 'ok') {
        throw new Error(`Unexpected web-server reply to setLoginRateLimit: ${reply.type}`);
      }
    },
    async shutdown(): Promise<void> {
      if (child.connected && child.exitCode === null) {
        try {
          await Promise.race([
            sendRequest({ type: 'shutdown' }),
            new Promise<void>((resolve) => setTimeout(resolve, 5_000)),
          ]);
        } catch {
          // Process may have already exited during shutdown.
        }
      }
      await stopChildProcess(child, 5_000);
    },
    isExited(): boolean {
      return exited || child.exitCode !== null || child.signalCode !== null;
    },
    onUnexpectedExit(cb: () => void): void {
      unexpectedExitHandler = cb;
      if (exited || child.exitCode !== null || child.signalCode !== null) {
        cb();
      }
    },
  };
}

async function startVitePreviewProcess(webRoot: string): Promise<ChildProcess> {
  const viteBin = path.resolve(webRoot, 'node_modules/vite/bin/vite.js');
  const child = spawn(
    process.execPath,
    [
      viteBin,
      'preview',
      '--mode',
      'e2e-real',
      '--host',
      '127.0.0.1',
      '--port',
      String(WEB_PORT),
      '--strictPort',
    ],
    {
      cwd: webRoot,
      env: buildCleanEnv({
        VPM_API_TARGET: API_ORIGIN,
      }),
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );

  let exited = false;
  let exitReason = '';
  let bound = false;
  let pendingLine = '';

  const expectedBoundUrl = `${WEB_ORIGIN}/`;
  let onBoundResolve: (() => void) | null = null;
  let onBoundReject: ((err: Error) => void) | null = null;
  const boundPromise = new Promise<void>((resolve, reject) => {
    onBoundResolve = resolve;
    onBoundReject = reject;
  });

  const settleBoundReject = (err: Error): void => {
    if (onBoundReject) {
      const fn = onBoundReject;
      onBoundResolve = null;
      onBoundReject = null;
      fn(err);
    }
  };

  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    if (bound) {
      return;
    }
    const cleaned = chunk.replace(ANSI_ESCAPE_RE, '');
    const lines = (pendingLine + cleaned).split(/\r?\n/);
    pendingLine = (lines.pop() ?? '').slice(-4_096);
    for (const line of lines) {
      if (VITE_LOCAL_BOUND_LINE_RE.test(line)) {
        bound = true;
        pendingLine = '';
        if (onBoundResolve) {
          const fn = onBoundResolve;
          onBoundResolve = null;
          onBoundReject = null;
          fn();
        }
        break;
      }
    }
  });
  // Drain stderr continuously so the child never blocks on a full pipe buffer.
  child.stderr?.resume();

  child.once('exit', (code, signal) => {
    exited = true;
    exitReason = `code=${code}, signal=${signal}`;
    settleBoundReject(
      new Error(`Vite preview exited before binding ${WEB_ORIGIN} (${exitReason})`),
    );
  });
  child.once('error', (err) => {
    exited = true;
    exitReason = err.message;
    settleBoundReject(new Error(`Vite preview spawn failed: ${err.message}`));
  });

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for Vite preview to bind ${WEB_ORIGIN}`));
      }, PREVIEW_BIND_TIMEOUT_MS);
      boundPromise.then(
        () => {
          clearTimeout(timer);
          resolve();
        },
        (err: unknown) => {
          clearTimeout(timer);
          reject(
            err instanceof Error ? err : new Error(`Vite preview failed to bind ${WEB_ORIGIN}`),
          );
        },
      );
    });

    const probeDeadline = Date.now() + 5_000;
    while (Date.now() < probeDeadline) {
      if (exited) {
        throw new Error(`Vite preview exited after binding ${WEB_ORIGIN} (${exitReason})`);
      }
      try {
        const res = await fetch(expectedBoundUrl, {
          redirect: 'manual',
          signal: AbortSignal.timeout(PREVIEW_PROBE_TIMEOUT_MS),
        });
        if (res.ok && !exited) {
          return child;
        }
      } catch {
        // Retry briefly until socket accepts connections.
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    throw new Error(`Vite preview bound ${WEB_ORIGIN} but did not answer healthy HTTP probe`);
  } catch (err) {
    await stopChildProcess(child);
    throw err;
  }
}

function resolveApiUrl(apiPath: string): URL {
  if (
    !apiPath.startsWith('/') ||
    apiPath.startsWith('//') ||
    apiPath.includes('://') ||
    apiPath.includes('\\')
  ) {
    throw new Error('apiCall path must be an internal relative path starting with /');
  }
  const url = new URL(`/api/v1${apiPath}`, WEB_ORIGIN);
  if (url.origin !== WEB_ORIGIN || !url.pathname.startsWith('/api/v1/')) {
    throw new Error('apiCall path must stay under /api/v1 on the web origin');
  }
  return url;
}

function safeTransportReason(err: unknown): string {
  if (err instanceof Error) {
    const firstLine = err.message.split(/\r?\n/, 1)[0] ?? '';
    const match =
      /\b(ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|ENOTFOUND|ERR_[A-Z0-9_]+|Timeout \d+ms exceeded)\b/.exec(
        firstLine,
      );
    if (match?.[1]) {
      return match[1];
    }
  }
  return 'network request error';
}

export function sanitizeFetchError(method: string, pathname: string, err: unknown): Error {
  return new Error(`API ${method} ${pathname} failed: ${safeTransportReason(err)}`);
}

export async function safeSessionFetch(
  request: Pick<APIRequestContext, 'fetch'>,
  method: HttpMethod,
  pathname: string,
  url: string,
  options: PlaywrightFetchOptions,
  assertAlive?: () => void,
): Promise<APIResponse> {
  assertAlive?.();
  return base.step(
    `API ${method} ${pathname}`,
    async () => {
      try {
        return await request.fetch(url, {
          ...options,
          method,
          failOnStatusCode: false,
          maxRedirects: 0,
        });
      } catch (err) {
        throw sanitizeFetchError(method, pathname, err);
      }
    },
    { box: true },
  );
}

async function performApiCall(
  session: RealSession,
  method: HttpMethod,
  apiPath: string,
  options?: ApiCallOptions,
  assertAlive?: () => void,
): Promise<APIResponse> {
  if (options?.data !== undefined && options?.multipart !== undefined) {
    throw new Error('apiCall accepts either data or multipart, not both');
  }

  const url = resolveApiUrl(apiPath);
  const isWrite = WRITE_METHODS.has(method);
  const isLogin = method === 'POST' && url.pathname === '/api/v1/auth/login';

  const headers: Record<string, string> = {};

  if (options?.origin === null) {
    // Explicitly omit Origin header.
  } else if (typeof options?.origin === 'string') {
    headers['Origin'] = options.origin;
  } else if (isWrite) {
    headers['Origin'] = WEB_ORIGIN;
  }

  if (options?.csrf === null) {
    // Explicitly omit X-CSRF-Token header.
  } else if (typeof options?.csrf === 'string') {
    headers['X-CSRF-Token'] = options.csrf;
  } else if (isWrite && !isLogin) {
    headers['X-CSRF-Token'] = session.me.csrf_token;
  }

  const fetchOpts: PlaywrightFetchOptions = {
    method,
    headers,
    failOnStatusCode: false,
    maxRedirects: 0,
  };
  if (options?.data !== undefined) {
    fetchOpts.data = options.data;
  }
  if (options?.multipart !== undefined) {
    fetchOpts.multipart = options.multipart;
  }

  return safeSessionFetch(
    session.context.request,
    method,
    url.pathname,
    url.toString(),
    fetchOpts,
    assertAlive,
  );
}

export const test = base.extend<RealTestFixtures, RealWorkerFixtures>({
  _realServers: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, provide) => {
      const webRoot = path.resolve(import.meta.dirname, '../..');
      const apiRoot = path.resolve(webRoot, '../api');

      const apiController = await startRealApiProcess(apiRoot);
      let previewProc: ChildProcess | null = null;
      let expectedShutdown = false;
      let unexpectedExitError: Error | null = null;

      const markUnexpectedExit = (message: string): void => {
        if (!expectedShutdown && unexpectedExitError === null) {
          unexpectedExitError = new Error(message);
        }
      };

      apiController.onUnexpectedExit(() => {
        markUnexpectedExit('Real E2E API server process exited unexpectedly');
      });

      const assertAlive = (): void => {
        if (unexpectedExitError !== null) {
          throw unexpectedExitError;
        }
        if (previewProc && (previewProc.exitCode !== null || previewProc.signalCode !== null)) {
          markUnexpectedExit('Real E2E web preview process exited unexpectedly');
          throw unexpectedExitError!;
        }
        if (apiController.isExited()) {
          markUnexpectedExit('Real E2E API server process exited unexpectedly');
          throw unexpectedExitError!;
        }
      };

      try {
        previewProc = await startVitePreviewProcess(webRoot);
        previewProc.once('exit', () => {
          markUnexpectedExit('Real E2E web preview process exited unexpectedly');
        });
        previewProc.once('error', () => {
          markUnexpectedExit('Real E2E web preview process exited unexpectedly');
        });
        assertAlive();

        await provide({
          api: apiController,
          assertAlive,
          getUnexpectedExitError: () => unexpectedExitError,
        });
      } finally {
        expectedShutdown = true;
        if (previewProc) {
          await stopChildProcess(previewProc);
        }
        await apiController.shutdown();
      }
    },
    { scope: 'worker', auto: true },
  ],

  _resetRealApi: [
    async ({ _realServers }, provide) => {
      _realServers.assertAlive();
      const creds = await _realServers.api.reset();
      _realServers.assertAlive();
      try {
        await provide(creds);
      } finally {
        if (!_realServers.api.isExited()) {
          await _realServers.api.closeCurrent();
        }
      }
      _realServers.assertAlive();
    },
    { auto: true },
  ],

  adminCredentials: async ({ _realServers, _resetRealApi }, provide) => {
    _realServers.assertAlive();
    await provide({
      username: _resetRealApi.username,
      password: _resetRealApi.tempPassword,
    });
  },

  adminSession: async ({ context, _realServers, _resetRealApi }, provide) => {
    const loginRes = await safeSessionFetch(
      context.request,
      'POST',
      '/api/v1/auth/login',
      `${WEB_ORIGIN}/api/v1/auth/login`,
      {
        headers: {
          Origin: WEB_ORIGIN,
        },
        data: {
          username: _resetRealApi.username,
          password: _resetRealApi.tempPassword,
        },
      },
      _realServers.assertAlive,
    );
    expect(loginRes.status(), 'ADMIN login failed in adminSession fixture').toBe(200);
    const loginBody = (await loginRes.json()) as { user: MeDto };

    const newPassword = `VpmAdmin!${randomBytes(12).toString('hex')}`;
    const changeRes = await safeSessionFetch(
      context.request,
      'POST',
      '/api/v1/auth/password',
      `${WEB_ORIGIN}/api/v1/auth/password`,
      {
        headers: {
          Origin: WEB_ORIGIN,
          'X-CSRF-Token': loginBody.user.csrf_token,
        },
        data: {
          current_password: _resetRealApi.tempPassword,
          new_password: newPassword,
        },
      },
      _realServers.assertAlive,
    );
    expect(changeRes.status(), 'ADMIN password change failed in adminSession fixture').toBe(204);

    const meRes = await safeSessionFetch(
      context.request,
      'GET',
      '/api/v1/me',
      `${WEB_ORIGIN}/api/v1/me`,
      {},
      _realServers.assertAlive,
    );
    expect(meRes.status(), 'GET /me failed after ADMIN password change').toBe(200);
    const me = (await meRes.json()) as MeDto;
    expect(me.must_change_password).toBe(false);
    expect(me.csrf_token.length).toBeGreaterThan(0);

    await provide({ context, me });
  },

  apiCall: async ({ _realServers }, provide) => {
    await provide((session, method, apiPath, options) =>
      performApiCall(session, method, apiPath, options, _realServers.assertAlive),
    );
  },

  setLoginRateLimit: async ({ _realServers }, provide) => {
    await provide((limit: number) => {
      _realServers.assertAlive();
      return _realServers.api.setLoginRateLimit(limit);
    });
  },
});

export { expect };
