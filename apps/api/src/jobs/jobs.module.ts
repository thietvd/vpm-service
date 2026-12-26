import { Module } from '@nestjs/common';
import { BossService } from './boss.service.js';
import { JOB_QUEUE } from './job-queue.js';

@Module({
  providers: [
    BossService,
    {
      provide: JOB_QUEUE,
      useExisting: BossService,
    },
  ],
  exports: [BossService, JOB_QUEUE],
})
export class JobsModule {}
