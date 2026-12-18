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
}

interface RealWorkerFixtures {
  _realServers: RealApiController;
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
    rejectAllPending(new Error(`Real API web-server spawn failed: ${err.message}`));
  });

  child.once('exit', (code, signal) => {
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
      pending.set(id, { resolve, reject });
      child.send({ id, ...payload }, (err) => {
        if (err) {
          pending.delete(id);
          reject(new Error(`Failed to send IPC message to web-server: ${err.message}`));
        }
      });
    });
  };

  try {
    await bootPromise;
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
  };
}

async function startVitePreviewProcess(webRoot: string): Promise<ChildProcess> {
  const viteBin = path.resolve(webRoot, 'node_modules/vite/bin/vite.js');
  const child = spawn(
    process.execPath,
    [viteBin, 'preview', '--host', '127.0.0.1', '--port', String(WEB_PORT), '--strictPort'],
    {
      cwd: webRoot,
      env: buildCleanEnv({
        VPM_API_TARGET: API_ORIGIN,
      }),
      stdio: 'ignore',
    },
  );

  let exited = false;
  let exitReason = '';
  child.once('exit', (code, signal) => {
    exited = true;
    exitReason = `code=${code}, signal=${signal}`;
  });
  child.once('error', (err) => {
    exited = true;
    exitReason = err.message;
  });

  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (exited) {
      throw new Error(`Vite preview exited before ready (${exitReason})`);
    }
    try {
      const res = await fetch(`${WEB_ORIGIN}/`);
      if (res.ok) {
        return child;
      }
    } catch {
      // Server not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  await stopChildProcess(child);
  throw new Error(`Timed out waiting for Vite preview on ${WEB_ORIGIN}`);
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

function sanitizeFetchError(method: string, pathname: string, err: unknown): Error {
  const firstLine =
    err instanceof Error ? (err.message.split(/\r?\n/, 1)[0] ?? 'request error') : 'request error';
  return new Error(`API ${method} ${pathname} failed: ${firstLine}`);
}

async function safeRequestFetch(
  request: APIRequestContext,
  url: string,
  pathname: string,
  options: PlaywrightFetchOptions,
): Promise<APIResponse> {
  try {
    return await request.fetch(url, options);
  } catch (err) {
    throw sanitizeFetchError(options.method ?? 'GET', pathname, err);
  }
}

async function performApiCall(
  session: RealSession,
  method: HttpMethod,
  apiPath: string,
  options?: ApiCallOptions,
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
  };
  if (options?.data !== undefined) {
    fetchOpts.data = options.data;
  }
  if (options?.multipart !== undefined) {
    fetchOpts.multipart = options.multipart;
  }

  return safeRequestFetch(session.context.request, url.toString(), url.pathname, fetchOpts);
}

export const test = base.extend<RealTestFixtures, RealWorkerFixtures>({
  _realServers: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, provide) => {
      const webRoot = path.resolve(import.meta.dirname, '../..');
      const apiRoot = path.resolve(webRoot, '../api');

      const apiController = await startRealApiProcess(apiRoot);
      let previewProc: ChildProcess | null = null;
      try {
        previewProc = await startVitePreviewProcess(webRoot);
        await provide(apiController);
      } finally {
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
      const creds = await _realServers.reset();
      try {
        await provide(creds);
      } finally {
        await _realServers.closeCurrent();
      }
    },
    { auto: true },
  ],

  adminCredentials: async ({ _resetRealApi }, provide) => {
    await provide({
      username: _resetRealApi.username,
      password: _resetRealApi.tempPassword,
    });
  },

  adminSession: async ({ context, _resetRealApi }, provide) => {
    const loginRes = await safeRequestFetch(
      context.request,
      `${WEB_ORIGIN}/api/v1/auth/login`,
      '/api/v1/auth/login',
      {
        method: 'POST',
        headers: {
          Origin: WEB_ORIGIN,
        },
        data: {
          username: _resetRealApi.username,
          password: _resetRealApi.tempPassword,
        },
        failOnStatusCode: false,
      },
    );
    expect(loginRes.status(), 'ADMIN login failed in adminSession fixture').toBe(200);
    const loginBody = (await loginRes.json()) as { user: MeDto };

    const newPassword = `VpmAdmin!${randomBytes(12).toString('hex')}`;
    const changeRes = await safeRequestFetch(
      context.request,
      `${WEB_ORIGIN}/api/v1/auth/password`,
      '/api/v1/auth/password',
      {
        method: 'POST',
        headers: {
          Origin: WEB_ORIGIN,
          'X-CSRF-Token': loginBody.user.csrf_token,
        },
        data: {
          current_password: _resetRealApi.tempPassword,
          new_password: newPassword,
        },
        failOnStatusCode: false,
      },
    );
    expect(changeRes.status(), 'ADMIN password change failed in adminSession fixture').toBe(204);

    const meRes = await safeRequestFetch(context.request, `${WEB_ORIGIN}/api/v1/me`, '/api/v1/me', {
      method: 'GET',
      failOnStatusCode: false,
    });
    expect(meRes.status(), 'GET /me failed after ADMIN password change').toBe(200);
    const me = (await meRes.json()) as MeDto;
    expect(me.must_change_password).toBe(false);
    expect(me.csrf_token.length).toBeGreaterThan(0);

    await provide({ context, me });
  },

  // eslint-disable-next-line no-empty-pattern
  apiCall: async ({}, provide) => {
    await provide(performApiCall);
  },

  setLoginRateLimit: async ({ _realServers }, provide) => {
    await provide((limit: number) => _realServers.setLoginRateLimit(limit));
  },
});

export { expect };
