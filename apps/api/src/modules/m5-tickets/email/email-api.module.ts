import { Module } from '@nestjs/common';
import { JobSenderModule } from '../../../jobs/job-sender.module.js';
import { StorageModule } from '../../../storage/storage.module.js';
import { M1Module } from '../../m1-platform/m1.module.js';
import { M2Module } from '../../m2-customers/m2.module.js';
import { M3Module } from '../../m3-equipment/m3.module.js';
import { M4Module } from '../../m4-sla-config/m4.module.js';
import { EmailActionService } from './email-action.service.js';
import { EmailAlertService } from './email-alert.service.js';
import { EmailChainService } from './email-chain.service.js';
import { EmailHealthController } from './email-health.controller.js';
import { EmailHealthService } from './email-health.service.js';
import { EmailMatchService } from './email-match.service.js';
import { EmailProcessService } from './email-process.service.js';
import { EmailQueryService } from './email-query.service.js';
import { EmailReprocessService } from './email-reprocess.service.js';
import { EmailReviewService } from './email-review.service.js';
import { EmailReviewsController } from './email-reviews.controller.js';
import { EmailTemplateService } from './email-template.service.js';
import { EmailTemplatesController } from './email-templates.controller.js';
import { EmailsController } from './emails.controller.js';
import { M5AuditScopeModule } from './m5-audit-scope.module.js';
import { MailSourceStateService } from './mail-source-state.service.js';

/**
 * For the API process. It must not import `EmailModule` or `JobsModule`: those run jobs, and here
 * jobs are only sent.
 */
@Module({
  imports: [
    M1Module,
    M2Module,
    M3Module,
    M4Module,
    StorageModule,
    JobSenderModule,
    M5AuditScopeModule,
  ],
  // `EmailsController` stays last: its `:id` route would catch the paths of any controller after it.
  controllers: [
    EmailTemplatesController,
    EmailHealthController,
    EmailReviewsController,
    EmailsController,
  ],
  providers: [
    EmailTemplateService,
    EmailQueryService,
    EmailMatchService,
    EmailChainService,
    EmailProcessService,
    EmailReprocessService,
    EmailActionService,
    EmailAlertService,
    EmailHealthService,
    EmailReviewService,
    MailSourceStateService,
  ],
})
export class EmailApiModule {}
