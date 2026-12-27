import { Module } from '@nestjs/common';
import { StorageModule } from '../../../storage/storage.module.js';
import { M1Module } from '../../m1-platform/m1.module.js';
import { M2Module } from '../../m2-customers/m2.module.js';
import { M3Module } from '../../m3-equipment/m3.module.js';
import { M4Module } from '../../m4-sla-config/m4.module.js';
import { EmailQueryService } from './email-query.service.js';
import { EmailTemplateService } from './email-template.service.js';
import { EmailsController } from './emails.controller.js';
import { M5AuditScopeModule } from './m5-audit-scope.module.js';

/** For the API process. It must not import `EmailModule`, which needs the job queue of the worker. */
@Module({
  imports: [M1Module, M2Module, M3Module, M4Module, StorageModule, M5AuditScopeModule],
  // `EmailsController` stays last: its `:id` route would catch the paths of any controller after it.
  controllers: [EmailsController],
  providers: [EmailTemplateService, EmailQueryService],
})
export class EmailApiModule {}
