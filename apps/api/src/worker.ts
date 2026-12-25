import 'reflect-metadata';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { NestFactory } from '@nestjs/core';
import { AppLogger, sanitizeForLog } from './common/mask-pii.js';
import type { DbHandle } from './db/client.js';
import { DB_HANDLE } from './db/db.module.js';
import { BossService } from './jobs/boss.service.js';
import { WorkerModule } from './worker.module.js';

const DEFAULT_MIGRATION_TIMEOUT_MS = 60_000;
const DEFAULT_MIGRATION_INTERVAL_MS = 2_000;

export async function waitForMigrations(
  h: Pick<DbHandle, 'pendingMigrations'>,
  opts?: { timeoutMs?: number; intervalMs?: number },
): Promise<void> {
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_MIGRATION_TIMEOUT_MS;
  const intervalMs = opts?.intervalMs ?? DEFAULT_MIGRATION_INTERVAL_MS;
  const deadline = Date.now() + timeoutMs;

  while (true) {
    const pending = await h.pendingMigrations();
    if (pending === 0) {
      return;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new Error('MIGRATIONS_PENDING_TIMEOUT');
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, Math.min(intervalMs, remaining));
    });
  }
}

async function bootstrap(logger: AppLogger): Promise<void> {
  const app = await NestFactory.createApplicationContext(WorkerModule, { logger });
  app.enableShutdownHooks();

  try {
    const dbHandle = app.get<DbHandle>(DB_HANDLE);
    await waitForMigrations(dbHandle);

    const boss = app.get(BossService);
    await boss.start();

    logger.log('VPM worker started');
  } catch (err) {
    await app.close().catch(() => undefined);
    throw err;
  }
}

const invokedPath = process.argv[1];
if (
  invokedPath !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(invokedPath)).href
) {
  const logger = new AppLogger('WorkerBootstrap');
  bootstrap(logger).catch((err: unknown) => {
    logger.error(sanitizeForLog(err));
    process.exit(1);
  });
}
