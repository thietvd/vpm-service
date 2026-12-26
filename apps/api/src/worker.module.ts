import { Module } from '@nestjs/common';
import { DbModule } from './db/db.module.js';
import { JobsModule } from './jobs/jobs.module.js';
import { CoreModule } from './modules/m1-platform/core/core.module.js';
import { M1Module } from './modules/m1-platform/m1.module.js';
import { M2Module } from './modules/m2-customers/m2.module.js';
import { M3Module } from './modules/m3-equipment/m3.module.js';
import { M4Module } from './modules/m4-sla-config/m4.module.js';
import { EmailModule } from './modules/m5-tickets/email/email.module.js';
import { StorageModule } from './storage/storage.module.js';

@Module({
  imports: [
    DbModule.forWorker(),
    CoreModule,
    M1Module,
    M2Module,
    M3Module,
    M4Module,
    JobsModule,
    StorageModule,
    EmailModule,
  ],
})
export class WorkerModule {}
