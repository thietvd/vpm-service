import { Module } from '@nestjs/common';
import { JobsModule } from '../../../jobs/jobs.module.js';
import { StorageModule } from '../../../storage/storage.module.js';
import { M2Module } from '../../m2-customers/m2.module.js';
import { M3Module } from '../../m3-equipment/m3.module.js';
import { EmailChainService } from './email-chain.service.js';
import { EmailIngestService } from './email-ingest.service.js';
import { EmailMatchService } from './email-match.service.js';
import { EmailProcessService } from './email-process.service.js';
import { EmailRetentionService } from './email-retention.service.js';
import { EmailTemplateService } from './email-template.service.js';
import { EmlFilesInUse } from './eml-files-in-use.js';
import { MAIL_SOURCE } from './mail-source.js';
import { MailSourceStateService } from './mail-source-state.service.js';
import { MailSweepService } from './mail-sweep.service.js';

@Module({
  imports: [M2Module, M3Module, JobsModule, StorageModule],
  providers: [
    EmailTemplateService,
    EmlFilesInUse,
    EmailIngestService,
    EmailMatchService,
    EmailChainService,
    EmailProcessService,
    EmailRetentionService,
    // Null until a mailbox is connected; the sweep does nothing then.
    { provide: MAIL_SOURCE, useValue: null },
    MailSourceStateService,
    MailSweepService,
  ],
  exports: [EmailTemplateService, EmailIngestService, EmailProcessService, EmailRetentionService],
})
export class EmailModule {}
