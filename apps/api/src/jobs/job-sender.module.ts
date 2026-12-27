import { Module } from '@nestjs/common';
import { JOB_QUEUE } from './job-queue.js';
import { JobSenderService } from './job-sender.service.js';

/** The `JOB_QUEUE` of the API process. The worker uses `JobsModule`. */
@Module({
  providers: [
    JobSenderService,
    {
      provide: JOB_QUEUE,
      useExisting: JobSenderService,
    },
  ],
  exports: [JobSenderService, JOB_QUEUE],
})
export class JobSenderModule {}
