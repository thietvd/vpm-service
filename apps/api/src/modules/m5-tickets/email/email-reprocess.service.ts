import { Inject, Injectable } from '@nestjs/common';
import { vnDayRange, type ReprocessEmailsInput } from '@vpm/shared';
import { ApiError } from '../../../common/errors.js';
import { AppLogger } from '../../../common/mask-pii.js';
import type { WriteCaller } from '../../../common/request-context.js';
import type { Db } from '../../../db/client.js';
import { DB } from '../../../db/db.module.js';
import { isLockTimeoutError, toLockTimeoutApiError } from '../../../db/pg-utils.js';
import { JobSenderService } from '../../../jobs/job-sender.service.js';
import { AuditService } from '../../m1-platform/core/audit.service.js';
import { CallerVerificationService } from '../../m1-platform/core/caller-verification.service.js';
import { loggableSqlState } from './email-ingest.service.js';
import { EmailProcessService } from './email-process.service.js';
import { EmailTemplateService, withSafeErrors } from './email-template.service.js';

/**
 * Lets a person process the mails of a template again. It is not part of `EmailTemplateService`,
 * because `EmailProcessService` depends on that one.
 */
@Injectable()
export class EmailReprocessService {
  private readonly logger = new AppLogger('EmailReprocessService');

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

    let batches = 0;
    let queued: number;
    try {
      // The rights may be taken away while the batches run, so each batch checks them again.
      queued = await this.emailProcess.reprocess(
        { templateId, ...vnDayRange(days) },
        async (tx) => {
          batches += 1;
          await this.verifyBatch(tx, caller);
        },
      );
    } catch (err) {
      // Only `verifyBatch` makes `reprocess` throw an `ApiError`. Any other failure is logged already.
      const refusal = err instanceof ApiError ? err : null;
      const failure =
        refusal ?? new ApiError(503, 'JOB_QUEUE_UNAVAILABLE', 'Background jobs are not available');
      // The batches sent before the failure stay: a mail can be processed again. A refused first
      // batch has queued nothing, so it leaves no audit row, like a refusal of the check above.
      if (refusal === null || batches > 1) {
        await this.auditFailure(templateId, days, caller, failure);
      }
      throw failure;
    }
    await this.audit(templateId, days, queued, caller);
    return { queued };
  }

  private async verifyBatch(tx: Db, caller: WriteCaller): Promise<void> {
    try {
      await this.callerVerification.verifyWriterInTx(tx, caller, 'email_template.manage');
    } catch (err) {
      throw isLockTimeoutError(err) ? toLockTimeoutApiError() : err;
    }
  }

  /** The caller must learn why the run stopped, so a failure to write this row is only logged. */
  private async auditFailure(
    templateId: number,
    days: ReprocessEmailsInput,
    caller: WriteCaller,
    failure: ApiError,
  ): Promise<void> {
    try {
      await this.audit(templateId, days, null, caller);
    } catch (err) {
      this.logger.warn(
        `Failed reprocess not audited (code=${failure.code}, sqlstate=${loggableSqlState(err)})`,
      );
    }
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
