import 'reflect-metadata';
import { PGlite } from '@electric-sql/pglite';
import type { LoggerService } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { createAdminUser } from '../../src/cli/create-admin.js';
import { defaultMigrationsDir, ENV, type Env } from '../../src/config/env.js';
import type { Db } from '../../src/db/client.js';
import * as schema from '../../src/db/schema.js';
import { AuditService } from '../../src/modules/m1-platform/core/audit.service.js';
import { auditLog } from '../../src/modules/m1-platform/schema.js';
import { equipmentModules } from '../../src/modules/m3-equipment/schema.js';
import {
  createEmailSeeder,
  type EmailSeeder,
  type SeedEmailsInput,
  type SeedEmailsResult,
} from './seed-emails.js';
import { createTestApp, type TestApp } from './test-app.js';
import type { TestDb } from './test-db.js';
import { makeWorkbookBuffer, readWorkbookRows, type ExcelCell } from './web-excel.js';

const DEFAULT_API_PORT = 4175;
const DEFAULT_WEB_ORIGIN = 'http://127.0.0.1:4174';
const DEFAULT_ADMIN_USERNAME = 'admin';
const DEFAULT_ADMIN_FULL_NAME = 'Quản trị hệ thống';
const DRAIN_IN_FLIGHT_TIMEOUT_MS = 5_000;

const SILENT_LOGGER: LoggerService = {
  log: () => undefined,
  error: () => undefined,
  warn: () => undefined,
  debug: () => undefined,
  verbose: () => undefined,
  fatal: () => undefined,
};

type IpcExcelRequest =
  | { id: number; type: 'makeWorkbook'; rows: ExcelCell[][] }
  | { id: number; type: 'readWorkbook'; file: Uint8Array };

type IpcExcelResponse =
  | { id: number; type: 'workbook'; file: Uint8Array }
  | { id: number; type: 'rows'; rows: ExcelCell[][] };

type IpcRequest =
  | IpcExcelRequest
  | ({ id: number; type: 'seedEmails' } & SeedEmailsInput)
  | { id: number; type: 'setModuleParents'; modules: { id: number; parent_id: number }[] }
  | {
      id: number;
      type: 'reset';
      port?: number;
      webOrigin?: string;
      adminUsername?: string;
      adminFullName?: string;
    }
  | {
      id: number;
      type: 'setLoginRateLimit';
      limit: number;
    }
  | {
      id: number;
      type: 'closeCurrent';
    }
  | {
      id: number;
      type: 'shutdown';
    };

type IpcResponse =
  | IpcExcelResponse
  | ({ id: number; type: 'seededEmails' } & SeedEmailsResult)
  | { type: 'booted' }
  | { type: 'boot_error'; message: string }
  | { id: number; type: 'ready'; username: string; tempPassword: string }
  | { id: number; type: 'ok' }
  | { id: number; type: 'error'; message: string };

function sendIpc(message: IpcResponse): void {
  if (typeof process.send === 'function' && process.connected) {
    process.send(message);
  }
}

function safeErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    return `${err.name}: ${err.message.slice(0, 200)}`;
  }
  return 'Unexpected error in web-server';
}

function isIpcRequest(value: unknown): value is IpcRequest {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return typeof record['id'] === 'number' && typeof record['type'] === 'string';
}

async function createBaseDump(): Promise<File | Blob> {
  const basePglite = new PGlite();
  try {
    await basePglite.waitReady;
    const db = drizzle(basePglite, { schema });
    await migrate(db, { migrationsFolder: defaultMigrationsDir() });

    const [countRow] = await db.select({ total: sql<number>`COUNT(*)::int` }).from(auditLog);
    const total = countRow?.total ?? 0;
    if (total !== 0) {
      throw new Error(`Expected empty audit_log after migrations, found ${total}`);
    }

    return await basePglite.dumpDataDir('none');
  } finally {
    await basePglite.close();
  }
}

async function openSnapshotDb(baseDump: File | Blob): Promise<TestDb> {
  const client = new PGlite({ loadDataDir: baseDump });
  let closed = false;
  const closeOnce = async (): Promise<void> => {
    if (closed) {
      return;
    }
    closed = true;
    await client.close();
  };

  try {
    await client.waitReady;
    const db = drizzle(client, { schema }) as unknown as Db;
    return {
      db,
      close: closeOnce,
    };
  } catch (err) {
    await closeOnce().catch(() => undefined);
    throw err;
  }
}

let currentApp: TestApp | null = null;
/** Belongs to `currentApp`; created by its first `seedEmails`. */
let currentSeeder: EmailSeeder | null = null;
let baseDump: File | Blob | null = null;
let commandQueue: Promise<void> = Promise.resolve();
let shuttingDown = false;

async function closeCurrentApp(): Promise<void> {
  const active = currentApp;
  const seeder = currentSeeder;
  currentApp = null;
  currentSeeder = null;
  try {
    await seeder?.close();
  } finally {
    await active?.close();
  }
}

async function handleMessage(msg: IpcRequest): Promise<void> {
  if (shuttingDown && msg.type !== 'shutdown') {
    sendIpc({ id: msg.id, type: 'error', message: 'Server is shutting down' });
    return;
  }

  switch (msg.type) {
    case 'reset': {
      await closeCurrentApp();
      if (!baseDump) {
        sendIpc({ id: msg.id, type: 'error', message: 'Base database snapshot not initialized' });
        return;
      }

      const port = msg.port ?? DEFAULT_API_PORT;
      const webOrigin = msg.webOrigin ?? DEFAULT_WEB_ORIGIN;
      const username = msg.adminUsername ?? DEFAULT_ADMIN_USERNAME;
      const fullName = msg.adminFullName ?? DEFAULT_ADMIN_FULL_NAME;

      let testDb: TestDb | undefined;
      let testApp: TestApp | undefined;
      try {
        testDb = await openSnapshotDb(baseDump);
        testApp = await createTestApp({
          port,
          testDb,
          drainInFlightTimeoutMs: DRAIN_IN_FLIGHT_TIMEOUT_MS,
          env: {
            APP_ORIGIN: webOrigin,
            LOGIN_RATE_LIMIT_PER_MIN: '0',
          },
          logger: SILENT_LOGGER,
        });

        const address = testApp.app.getHttpServer().address();
        if (!address || typeof address === 'string' || address.port !== port) {
          throw new Error(`API server bound to unexpected port (expected ${port})`);
        }

        const created = await createAdminUser(testApp.db, testApp.app.get(AuditService), {
          username,
          fullName,
        });
        currentApp = testApp;
        sendIpc({
          id: msg.id,
          type: 'ready',
          username: created.username,
          tempPassword: created.tempPassword,
        });
      } catch (err) {
        if (testApp) {
          await testApp.close().catch(() => undefined);
        } else if (testDb) {
          await testDb.close().catch(() => undefined);
        }
        throw err;
      }
      return;
    }

    case 'setLoginRateLimit': {
      if (!currentApp) {
        sendIpc({ id: msg.id, type: 'error', message: 'No active TestApp instance' });
        return;
      }
      if (!Number.isSafeInteger(msg.limit) || msg.limit < 0 || msg.limit > 10_000) {
        sendIpc({ id: msg.id, type: 'error', message: 'Invalid login rate limit value' });
        return;
      }
      const env = currentApp.app.get<Env>(ENV);
      env.loginRateLimitPerMin = msg.limit;
      sendIpc({ id: msg.id, type: 'ok' });
      return;
    }

    // Lỗi của thư viện Excel có thể kèm nội dung ô, nên hai nhánh này chỉ trả câu cố định.
    case 'makeWorkbook': {
      try {
        sendIpc({ id: msg.id, type: 'workbook', file: await makeWorkbookBuffer(msg.rows) });
      } catch {
        sendIpc({ id: msg.id, type: 'error', message: 'makeWorkbook failed' });
      }
      return;
    }

    case 'readWorkbook': {
      try {
        sendIpc({ id: msg.id, type: 'rows', rows: await readWorkbookRows(msg.file) });
      } catch {
        sendIpc({ id: msg.id, type: 'error', message: 'readWorkbook failed' });
      }
      return;
    }

    // Lỗi có thể kèm nội dung thư hay tham số SQL, nên chỉ trả câu cố định.
    case 'seedEmails': {
      if (!currentApp) {
        sendIpc({ id: msg.id, type: 'error', message: 'No active TestApp instance' });
        return;
      }
      try {
        currentSeeder ??= await createEmailSeeder(currentApp);
        const { files, equipment, received_at, template } = msg;
        const seeded = await currentSeeder.seed({ files, equipment, received_at, template });
        sendIpc({ id: msg.id, type: 'seededEmails', ...seeded });
      } catch {
        sendIpc({ id: msg.id, type: 'error', message: 'seedEmails failed' });
      }
      return;
    }

    // Chưa API nào tạo được module con: nhập Excel chỉ tạo một tầng.
    case 'setModuleParents': {
      if (!currentApp) {
        sendIpc({ id: msg.id, type: 'error', message: 'No active TestApp instance' });
        return;
      }
      try {
        for (const { id, parent_id } of msg.modules) {
          const updated = await currentApp.db
            .update(equipmentModules)
            .set({ parent_id })
            .where(eq(equipmentModules.id, id))
            .returning({ id: equipmentModules.id });
          if (updated.length !== 1) {
            throw new Error('MODULE_NOT_FOUND');
          }
        }
        sendIpc({ id: msg.id, type: 'ok' });
      } catch {
        sendIpc({ id: msg.id, type: 'error', message: 'setModuleParents failed' });
      }
      return;
    }

    case 'closeCurrent': {
      await closeCurrentApp();
      sendIpc({ id: msg.id, type: 'ok' });
      return;
    }

    case 'shutdown': {
      shuttingDown = true;
      await closeCurrentApp();
      sendIpc({ id: msg.id, type: 'ok' });
      if (process.connected && typeof process.disconnect === 'function') {
        process.disconnect();
      }
      process.exit(0);
      return;
    }
  }
}

function enqueue(raw: unknown): void {
  if (!isIpcRequest(raw)) {
    return;
  }
  commandQueue = commandQueue
    .then(() => handleMessage(raw))
    .catch((err: unknown) => {
      sendIpc({ id: raw.id, type: 'error', message: safeErrorMessage(err) });
    });
}

async function shutdownFromSignal(): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  commandQueue = commandQueue
    .then(() => closeCurrentApp())
    .catch(() => undefined)
    .finally(() => {
      process.exit(0);
    });
  await commandQueue;
}

async function main(): Promise<void> {
  try {
    baseDump = await createBaseDump();
  } catch (err) {
    sendIpc({ type: 'boot_error', message: safeErrorMessage(err) });
    process.exit(1);
    return;
  }

  process.on('message', enqueue);
  process.on('disconnect', () => {
    void shutdownFromSignal();
  });
  process.on('SIGINT', () => {
    void shutdownFromSignal();
  });
  process.on('SIGTERM', () => {
    void shutdownFromSignal();
  });

  sendIpc({ type: 'booted' });
}

void main();
