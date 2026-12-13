import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule, configureApp } from './app.module.js';
import { AppLogger } from './common/mask-pii.js';
import { loadEnv } from './config/env.js';
import type { DbHandle } from './db/client.js';
import { DB_HANDLE } from './db/db.module.js';

async function bootstrap(): Promise<void> {
  const env = loadEnv(process.env);
  const logger = new AppLogger('Bootstrap');
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger });
  configureApp(app, env);
  app.enableShutdownHooks();

  const dbHandle = app.get<DbHandle>(DB_HANDLE);
  await dbHandle.migrate();

  await app.listen(env.port);
  logger.log(`VPM API listening on port ${env.port}`);
}

await bootstrap();
