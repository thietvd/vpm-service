import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import {
  test as base,
  expect,
  type APIRequestContext,
  type APIResponse,
  type Browser,
  type BrowserContext,
  type Locator,
} from '@playwright/test';
import type { HttpMethod } from '@vpm/api-client';
import type { CreateUserResponse, LoginInput, MeDto, Permission, RoleDto } from '@vpm/shared';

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

export interface LoginOptions {
  permissions: readonly Permission[];
  stationIds?: readonly number[];
  allStations?: boolean;
  context?: BrowserContext;
  clientType?: 'WEB' | 'APP';
}

export async function fillSecret(
  locator: Locator,
  value: string,
  fieldLabel: string,
): Promise<void> {
  try {
    await locator.fill(value);
  } catch {
    throw new Error(`Failed to fill secret input: ${fieldLabel}`);
  }
}

/**
 * Đọc thân phản hồi. Lỗi giải mã kèm một đoạn nội dung thô (có thể là mật khẩu tạm, mã CSRF), nên
 * thay bằng câu cố định, không giữ lỗi gốc trong `cause`. Chỉ truyền câu cố định vào `label`.
 */
export async function readJson<T>(res: Pick<APIResponse, 'json'>, label: string): Promise<T> {
  try {
    return (await res.json()) as T;
  } catch {
    throw new Error(`Không đọc được phản hồi: ${label}`);
  }
}

/** Giá trị một ô của sổ Excel. Khai lại kiểu của `apps/api/test/helpers/web-excel.ts`. */
export type ExcelCell = string | number | boolean | Date | null;

/** Khai lại hai kiểu của `apps/api/test/helpers/seed-emails.ts`. `files`: tên tệp ở `docs/test-emails/emails`. */
export interface SeedEmailsInput {
  files: string[];
  equipment: { terminal_no: string; station_id: number }[];
  /** Giờ nhận (ISO) thay cho giờ trong tệp, để có thư trong 24 giờ gần nhất. */
  received_at?: string;
  /** Mã mẫu đọc các thư này, lần đầu dùng thì tạo. Bỏ trống là `tpbank-tms`. */
  template?: string;
}
export interface SeedEmailsResult {
  customer_id: number;
  emails: { file: string; id: number }[];
}

/** Đặt cha cho module đã có của cùng một máy. */
export type ModuleParent = { id: number; parent_id: number };

type ServerIpcMessage =
  | { type: 'booted' }
  | { type: 'boot_error'; message: string }
  | { id: number; type: 'ready'; username: string; tempPassword: string }
  | { id: number; type: 'ok' }
  | { id: number; type: 'workbook'; file: Uint8Array }
  | { id: number; type: 'rows'; rows: ExcelCell[][] }
  | ({ id: number; type: 'seededEmails' } & SeedEmailsResult)
  | { id: number; type: 'error'; message: string };

interface ResetResult {
  username: string;
  tempPassword: string;
}

interface RealApiController {
  reset(): Promise<ResetResult>;
  closeCurrent(): Promise<void>;
  setLoginRateLimit(limit: number): Promise<void>;
  makeWorkbook(rows: ExcelCell[][]): Promise<Buffer>;
  readWorkbook(file: Buffer): Promise<ExcelCell[][]>;
  seedEmails(input: SeedEmailsInput): Promise<SeedEmailsResult>;
  setModuleParents(modules: ModuleParent[]): Promise<void>;
  shutdown(): Promise<void>;
  isExited(): boolean;
  onUnexpectedExit(cb: () => void): void;
}

export type SessionFetch = (
  request: Pick<APIRequestContext, 'fetch'>,
  method: HttpMethod,
  apiPath: string,
  options?: PlaywrightFetchOptions,
) => Promise<APIResponse>;

interface RealServerRuntime {
  api: RealApiController;
  assertAlive: () => void;
  sessionFetch: SessionFetch;
  waitForContexts: () => Promise<void>;
}

interface RealWorkerFixtures {
  _realServers: RealServerRuntime;
}

interface RealTestFixtures {
  _resetRealApi: ResetResult;
  sessionFetch: SessionFetch;
  withLiveServers: <T>(action: () => Promise<T>) => Promise<T>;
  adminCredentials: LoginInput;
  adminSession: RealSession;
  loginSession: (
    context: BrowserContext,
    input: LoginInput,
    clientType?: 'WEB' | 'APP',
  ) => Promise<RealSession>;
  loginWithPermissions: (options: LoginOptions) => Promise<RealSession>;
  apiCall: (
    session: RealSession,
    method: HttpMethod,
    path: string,
    options?: ApiCallOptions,
  ) => Promise<APIResponse>;
  setLoginRateLimit: (limit: number) => Promise<void>;
  makeWorkbook: (rows: ExcelCell[][]) => Promise<Buffer>;
  readWorkbook: (file: Buffer) => Promise<ExcelCell[][]>;
  /** Đưa thư mẫu qua bộ đọc thư thật. Gửi lại tệp đã có thì trả `id` cũ. */
  seedEmails: (input: SeedEmailsInput) => Promise<SeedEmailsResult>;
  /** Ghi thẳng vào CSDL, vì chưa API nào tạo được module con. */
  setModuleParents: (modules: ModuleParent[]) => Promise<void>;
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
    // Mặc định là JSON: ngày thành chuỗi, tệp thành đối tượng.
    serialization: 'advanced',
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
    async makeWorkbook(rows: ExcelCell[][]): Promise<Buffer> {
      const reply = await sendRequest({ type: 'makeWorkbook', rows });
      if (reply.type !== 'workbook') {
        throw new Error(`Unexpected web-server reply to makeWorkbook: ${reply.type}`);
      }
      return Buffer.from(reply.file);
    },
    async readWorkbook(file: Buffer): Promise<ExcelCell[][]> {
      const reply = await sendRequest({ type: 'readWorkbook', file });
      if (reply.type !== 'rows') {
        throw new Error(`Unexpected web-server reply to readWorkbook: ${reply.type}`);
      }
      return reply.rows;
    },
    async seedEmails({
      files,
      equipment,
      received_at,
      template,
    }: SeedEmailsInput): Promise<SeedEmailsResult> {
      const reply = await sendRequest({
        type: 'seedEmails',
        files,
        equipment,
        received_at,
        template,
      });
      if (reply.type !== 'seededEmails') {
        throw new Error(`Unexpected web-server reply to seedEmails: ${reply.type}`);
      }
      return { customer_id: reply.customer_id, emails: reply.emails };
    },
    async setModuleParents(modules: ModuleParent[]): Promise<void> {
      const reply = await sendRequest({ type: 'setModuleParents', modules });
      if (reply.type !== 'ok') {
        throw new Error(`Unexpected web-server reply to setModuleParents: ${reply.type}`);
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

export function createPreviewLineMatcher(): (chunk: string) => boolean {
  let pendingLine = '';
  return (chunk) => {
    const lines = (pendingLine + chunk).split(/\r?\n/);
    pendingLine = (lines.pop() ?? '').slice(-4_096);
    return lines.some((line) => VITE_LOCAL_BOUND_LINE_RE.test(line.replace(ANSI_ESCAPE_RE, '')));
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
  const matchesLocalLine = createPreviewLineMatcher();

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
    if (bound || !matchesLocalLine(chunk)) {
      return;
    }
    bound = true;
    if (onBoundResolve) {
      const fn = onBoundResolve;
      onBoundResolve = null;
      onBoundReject = null;
      fn();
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

async function safeSessionFetch(
  request: Pick<APIRequestContext, 'fetch'>,
  method: HttpMethod,
  url: URL,
  options: PlaywrightFetchOptions,
  assertAlive: () => void,
): Promise<APIResponse> {
  assertAlive();
  return base.step(
    `API ${method} ${url.pathname}`,
    async () => {
      assertAlive();
      try {
        return await request.fetch(url.toString(), {
          ...options,
          method,
          failOnStatusCode: false,
          maxRedirects: 0,
        });
      } catch (err) {
        assertAlive();
        throw sanitizeFetchError(method, url.pathname, err);
      }
    },
    { box: true },
  );
}

async function performApiCall(
  session: RealSession,
  method: HttpMethod,
  apiPath: string,
  options: ApiCallOptions | undefined,
  assertAlive: () => void,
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

  const fetchOpts: PlaywrightFetchOptions = { headers };
  if (options?.data !== undefined) {
    fetchOpts.data = options.data;
  }
  if (options?.multipart !== undefined) {
    fetchOpts.multipart = options.multipart;
  }

  return safeSessionFetch(session.context.request, method, url, fetchOpts, assertAlive);
}

/**
 * Đưa mọi trang về trống rồi mới đóng context, để cây ARIA Playwright chụp lúc đóng
 * (vào error-context.md) không còn dữ liệu của trang, kể cả hộp mật khẩu tạm.
 */
async function blankThenClose(context: BrowserContext, reason: string): Promise<void> {
  await Promise.all(
    context.pages().map(async (page) => {
      try {
        await page.goto('about:blank', { timeout: 5_000 });
      } catch {
        await page.close().catch(() => {});
      }
    }),
  );
  await context.close({ reason });
}

export function createServerGuard(
  api: Pick<RealApiController, 'isExited' | 'onUnexpectedExit'>,
  preview: Pick<ChildProcess, 'exitCode' | 'signalCode'> & {
    once(event: 'exit' | 'error', listener: () => void): void;
  },
  browser: Browser,
) {
  let expectedShutdown = false;
  let failure: Error | null = null;
  const closing: Promise<void>[] = [];

  const closeIfFailed = (context: BrowserContext): void => {
    if (failure) {
      // Context có thể đang được Playwright đóng khi ca kết thúc.
      closing.push(blankThenClose(context, failure.message).catch(() => {}));
    }
  };
  const fail = (message: string): void => {
    if (!expectedShutdown && !failure) {
      failure = new Error(message);
      // Kể cả context đang được tạo khi nhận sự kiện thoát.
      browser.on('context', closeIfFailed);
      browser.contexts().forEach(closeIfFailed);
    }
  };
  const previewExited = () => fail('Real E2E web preview process exited unexpectedly');
  const apiExited = () => fail('Real E2E API server process exited unexpectedly');
  preview.once('exit', previewExited);
  preview.once('error', previewExited);
  api.onUnexpectedExit(apiExited);

  const assertAlive = (): void => {
    if (preview.exitCode !== null || preview.signalCode !== null) {
      previewExited();
    }
    if (api.isExited()) {
      apiExited();
    }
    if (failure) {
      throw failure;
    }
  };
  const sessionFetch: SessionFetch = (request, method, apiPath, options = {}) =>
    safeSessionFetch(request, method, resolveApiUrl(apiPath), options, assertAlive);

  return {
    assertAlive,
    sessionFetch,
    async waitForContexts(): Promise<void> {
      await Promise.all(closing);
    },
    dispose(): void {
      expectedShutdown = true;
      browser.off('context', closeIfFailed);
    },
  };
}

export const test = base.extend<RealTestFixtures, RealWorkerFixtures>({
  _realServers: [
    async ({ browser }, provide) => {
      const webRoot = path.resolve(import.meta.dirname, '../..');
      const apiRoot = path.resolve(webRoot, '../api');

      const apiController = await startRealApiProcess(apiRoot);
      try {
        const preview = await startVitePreviewProcess(webRoot);
        const guard = createServerGuard(apiController, preview, browser);
        try {
          guard.assertAlive();
          await provide({ api: apiController, ...guard });
        } finally {
          guard.dispose();
          await guard.waitForContexts();
          await stopChildProcess(preview);
        }
      } finally {
        await apiController.shutdown();
      }
    },
    { scope: 'worker', auto: true },
  ],

  _resetRealApi: [
    async ({ _realServers }, provide) => {
      _realServers.assertAlive();
      try {
        const creds = await _realServers.api.reset();
        _realServers.assertAlive();
        await provide(creds);
      } finally {
        await _realServers.waitForContexts();
        if (!_realServers.api.isExited()) {
          await _realServers.api.closeCurrent();
        }
        _realServers.assertAlive();
      }
    },
    { auto: true },
  ],

  context: async ({ context, _realServers }, provide) => {
    _realServers.assertAlive();
    // Kiểm cả điều hướng, tải lại và fetch do trang tự gửi kèm cookie.
    await context.route('**/*', (route) => {
      try {
        _realServers.assertAlive();
      } catch {
        return route.abort();
      }
      return route.fallback();
    });
    _realServers.assertAlive();
    await provide(context);
  },

  sessionFetch: async ({ _realServers }, provide) => {
    await provide(_realServers.sessionFetch);
  },

  withLiveServers: async ({ _realServers }, provide) => {
    await provide(async (action) => {
      _realServers.assertAlive();
      try {
        return await action();
      } catch (err) {
        // Nếu context bị đóng giữa lúc điều hướng, báo đúng tiến trình đã thoát.
        _realServers.assertAlive();
        throw err;
      }
    });
  },

  adminCredentials: async ({ _realServers, _resetRealApi }, provide) => {
    _realServers.assertAlive();
    await provide({
      username: _resetRealApi.username,
      password: _resetRealApi.tempPassword,
    });
  },

  adminSession: async ({ context, sessionFetch, adminCredentials }, provide) => {
    const loginRes = await sessionFetch(context.request, 'POST', '/auth/login', {
      headers: { Origin: WEB_ORIGIN },
      data: adminCredentials,
    });
    expect(loginRes.status(), 'ADMIN login failed in adminSession fixture').toBe(200);
    const loginBody = await readJson<{ user: MeDto }>(loginRes, 'POST /auth/login');

    const newPassword = `VpmAdmin!${randomBytes(12).toString('hex')}`;
    const changeRes = await sessionFetch(context.request, 'POST', '/auth/password', {
      headers: { Origin: WEB_ORIGIN, 'X-CSRF-Token': loginBody.user.csrf_token },
      data: {
        current_password: adminCredentials.password,
        new_password: newPassword,
      },
    });
    expect(changeRes.status(), 'ADMIN password change failed in adminSession fixture').toBe(204);

    const meRes = await sessionFetch(context.request, 'GET', '/me');
    expect(meRes.status(), 'GET /me failed after ADMIN password change').toBe(200);
    const me = await readJson<MeDto>(meRes, 'GET /me');
    expect(me.must_change_password).toBe(false);
    expect(me.csrf_token.length).toBeGreaterThan(0);

    await provide({ context, me });
  },

  loginSession: async ({ sessionFetch }, provide) => {
    await provide(async (targetContext, input, clientType) => {
      const headers: Record<string, string> = { Origin: WEB_ORIGIN };
      if (clientType === 'APP') {
        headers['X-VPM-Client'] = 'app';
      } else if (clientType === 'WEB') {
        headers['X-VPM-Client'] = 'web';
      }

      const loginRes = await sessionFetch(targetContext.request, 'POST', '/auth/login', {
        headers,
        data: input,
      });
      expect(loginRes.status(), 'loginSession POST /auth/login failed').toBe(200);
      const loginBody = await readJson<{ user: MeDto }>(loginRes, 'POST /auth/login');
      expect(loginBody.user.csrf_token.length).toBeGreaterThan(0);

      return { context: targetContext, me: loginBody.user };
    });
  },

  loginWithPermissions: async (
    { browser, _realServers, adminSession, apiCall, loginSession, sessionFetch },
    provide,
  ) => {
    const createdContexts: BrowserContext[] = [];
    try {
      await provide(async (options) => {
        _realServers.assertAlive();
        if (options.context === adminSession.context) {
          throw new Error(
            'loginWithPermissions must not reuse adminSession.context; pass a separate context or omit context',
          );
        }

        const stationIdsProvided = options.stationIds !== undefined;
        const stationIds = stationIdsProvided ? [...options.stationIds!] : [];
        const allStations = options.allStations ?? !stationIdsProvided;
        if (!allStations && stationIds.length === 0) {
          throw new Error(
            'loginWithPermissions: stationIds cannot be empty when allStations is false',
          );
        }

        const suffix = randomBytes(4).toString('hex');
        const roleCode = `E2E_ROLE_${suffix.toUpperCase()}`;
        const uniquePermissions = [...new Set(options.permissions)];

        const roleRes = await apiCall(adminSession, 'POST', '/roles', {
          data: {
            code: roleCode,
            name_vi: `Vai tro E2E ${suffix}`,
            name_en: `E2E Role ${suffix}`,
            permissions: uniquePermissions,
          },
        });
        expect(roleRes.status(), 'loginWithPermissions POST /roles failed').toBe(201);
        const createdRole = await readJson<RoleDto>(roleRes, 'POST /roles');
        expect(createdRole.code).toBe(roleCode);

        const userRes = await apiCall(adminSession, 'POST', '/users', {
          data: {
            username: `e2e.user.${suffix}`,
            full_name: `E2E User ${suffix}`,
            email: null,
            phone: null,
            locale: 'vi',
            role_codes: [roleCode],
            station_ids: stationIds,
            all_stations: allStations,
          },
        });
        expect(userRes.status(), 'loginWithPermissions POST /users failed').toBe(201);
        const createdUser = await readJson<CreateUserResponse>(userRes, 'POST /users');

        let targetContext = options.context;
        if (!targetContext) {
          targetContext = await browser.newContext({ baseURL: WEB_ORIGIN });
          await targetContext.route('**/*', (route) => {
            try {
              _realServers.assertAlive();
            } catch {
              return route.abort();
            }
            return route.fallback();
          });
          createdContexts.push(targetContext);
        }

        const loggedIn = await loginSession(
          targetContext,
          {
            username: createdUser.user.username,
            password: createdUser.temp_password,
          },
          options.clientType,
        );

        const nextPassword = `VpmUser!${randomBytes(12).toString('hex')}`;
        const changeRes = await sessionFetch(targetContext.request, 'POST', '/auth/password', {
          headers: {
            Origin: WEB_ORIGIN,
            'X-CSRF-Token': loggedIn.me.csrf_token,
          },
          data: {
            current_password: createdUser.temp_password,
            new_password: nextPassword,
          },
        });
        expect(changeRes.status(), 'loginWithPermissions POST /auth/password failed').toBe(204);

        const meRes = await sessionFetch(targetContext.request, 'GET', '/me');
        expect(meRes.status(), 'loginWithPermissions GET /me failed').toBe(200);
        const me = await readJson<MeDto>(meRes, 'GET /me');
        expect(me.must_change_password).toBe(false);
        expect(me.csrf_token.length).toBeGreaterThan(0);

        return { context: targetContext, me };
      });
    } finally {
      await Promise.all(createdContexts.map((ctx) => ctx.close().catch(() => {})));
    }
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

  makeWorkbook: async ({ _realServers }, provide) => {
    await provide((rows) => {
      _realServers.assertAlive();
      return _realServers.api.makeWorkbook(rows);
    });
  },

  readWorkbook: async ({ _realServers }, provide) => {
    await provide((file) => {
      _realServers.assertAlive();
      return _realServers.api.readWorkbook(file);
    });
  },

  seedEmails: async ({ _realServers }, provide) => {
    await provide((input) => {
      _realServers.assertAlive();
      return _realServers.api.seedEmails(input);
    });
  },

  setModuleParents: async ({ _realServers }, provide) => {
    await provide((modules) => {
      _realServers.assertAlive();
      return _realServers.api.setModuleParents(modules);
    });
  },
});

export { expect };
