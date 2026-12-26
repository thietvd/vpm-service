import { Module } from '@nestjs/common';
import { JobsModule } from '../../../jobs/jobs.module.js';
import { StorageModule } from '../../../storage/storage.module.js';
import { M2Module } from '../../m2-customers/m2.module.js';
import { EmailIngestService } from './email-ingest.service.js';
import { EmailTemplateService } from './email-template.service.js';

@Module({
  imports: [M2Module, JobsModule, StorageModule],
  providers: [EmailTemplateService, EmailIngestService],
  exports: [EmailTemplateService, EmailIngestService],
})
export class EmailModule {}
