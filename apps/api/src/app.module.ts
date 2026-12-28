import { Module, type LoggerService } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import type { NextFunction, Request, Response } from 'express';
import { ApiExceptionFilter } from './common/error.filter.js';
import { AppLogger } from './common/mask-pii.js';
import { SerializeInterceptor } from './common/serialize.interceptor.js';
import type { Env } from './config/env.js';
import { DbModule } from './db/db.module.js';
import { HealthController } from './modules/health/health.controller.js';
import { CoreModule } from './modules/m1-platform/core/core.module.js';
import { M1Module } from './modules/m1-platform/m1.module.js';
import { M2Module } from './modules/m2-customers/m2.module.js';
import { M3Module } from './modules/m3-equipment/m3.module.js';
import { M4Module } from './modules/m4-sla-config/m4.module.js';
import { EmailApiModule } from './modules/m5-tickets/email/email-api.module.js';

@Module({
  imports: [DbModule, CoreModule, M1Module, M2Module, M3Module, M4Module, EmailApiModule],
  controllers: [HealthController],
})
export class AppModule {}

export function configureApp(
  app: NestExpressApplication,
  env: Env,
  logger: LoggerService = new AppLogger('VPM'),
): void {
  app.useLogger(logger);
  app.setGlobalPrefix('api/v1');
  app.disable('x-powered-by');
  app.set('trust proxy', env.trustProxy);
  app.use('/api', (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.useBodyParser('json', { limit: '1mb' });
  app.use(cookieParser());
  app.useGlobalFilters(new ApiExceptionFilter(logger));
  app.useGlobalInterceptors(new SerializeInterceptor());
}
