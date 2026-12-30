import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule, configureApp } from './app.module.js';
import { AppLogger, sanitizeForLog } from './common/mask-pii.js';
import { ENV, type Env } from './config/env.js';
import type { DbHandle } from './db/client.js';
import { DB_HANDLE } from './db/db.module.js';
import { prepareDb } from './db/prepare-db.js';

async function bootstrap(logger: AppLogger): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger });
  const env = app.get<Env>(ENV);
  configureApp(app, env);
  app.enableShutdownHooks();

  const dbHandle = app.get<DbHandle>(DB_HANDLE);
  await prepareDb(dbHandle, env.migrateOnStart);

  await app.listen(env.port);
  logger.log(`VPM API listening on port ${env.port}`);
}

const logger = new AppLogger('Bootstrap');
bootstrap(logger).catch((err: unknown) => {
  logger.error(sanitizeForLog(err));
  process.exit(1);
});
