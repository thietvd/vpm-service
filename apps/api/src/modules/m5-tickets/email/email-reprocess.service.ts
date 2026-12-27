import { Inject, Injectable } from '@nestjs/common';
import { vnDayRange, type ReprocessEmailsInput } from '@vpm/shared';
import { ApiError } from '../../../common/errors.js';
import type { WriteCaller } from '../../../common/request-context.js';
import type { Db } from '../../../db/client.js';
import { DB } from '../../../db/db.module.js';
import { JobSenderService } from '../../../jobs/job-sender.service.js';
import { AuditService } from '../../m1-platform/core/audit.service.js';
import { CallerVerificationService } from '../../m1-platform/core/caller-verification.service.js';
import { EmailProcessService } from './email-process.service.js';
import { EmailTemplateService, withSafeErrors } from './email-template.service.js';

/**
 * Lets a person process the mails of a template again. It is not part of `EmailTemplateService`,
 * because `EmailProcessService` depends on that one.
 */
@Injectable()
export class EmailReprocessService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly callerVerification: CallerVerificationService,
    private readonly auditService: AuditService,
    private readonly templates: EmailTemplateService,
    private readonly emailProcess: EmailProcessService,
    private readonly jobSender: JobSenderService,
  ) {}

  /** Queues the mails received on the `+07:00` days `from` to `to`. */
  async reprocessTemplate(
    templateId: number,
    days: ReprocessEmailsInput,
    caller: WriteCaller,
  ): Promise<{ queued: number }> {
    await withSafeErrors(() =>
      this.callerVerification.runAdminTx(this.db, async (tx) => {
        await this.callerVerification.verifyWriterInTx(tx, caller, 'email_template.manage');
        const template = await this.templates.lockInTx(tx, templateId);
        if (template.mode === 'OFF') {
          throw new ApiError(422, 'EMAIL_TEMPLATE_OFF', 'Email template is off');
        }
      }),
    );
    await this.jobSender.ensureStarted();

    let queued: number;
    try {
      queued = await this.emailProcess.reprocess({ templateId, ...vnDayRange(days) });
    } catch {
      // Already logged. The batches sent before the failure stay: a mail can be processed again.
      await this.audit(templateId, days, null, caller);
      throw new ApiError(503, 'JOB_QUEUE_UNAVAILABLE', 'Background jobs are not available');
    }
    await this.audit(templateId, days, queued, caller);
    return { queued };
  }

  private async audit(
    templateId: number,
    { from, to }: ReprocessEmailsInput,
    queued: number | null,
    caller: WriteCaller,
  ): Promise<void> {
    await withSafeErrors(() =>
      this.db.transaction((tx) =>
        this.auditService.write(tx, caller.actor, [
          {
            entity: 'email_template',
            entity_id: String(templateId),
            field: 'reprocess',
            old_value: null,
            new_value: JSON.stringify({ from, to, queued }),
          },
        ]),
      ),
    );
  }
}
