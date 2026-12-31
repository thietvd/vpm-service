import { isDeepStrictEqual } from 'node:util';
import { Inject, Injectable } from '@nestjs/common';
import {
  toVnIso,
  type EmailActionResultDto,
  type EmailDetailDto,
  type IgnoreEmailInput,
  type UpdateEmailManualInput,
} from '@vpm/shared';
import { eq } from 'drizzle-orm';
import { ApiError } from '../../../common/errors.js';
import { assertBaseVersion } from '../../../common/record-version.js';
import type { WriteCaller } from '../../../common/request-context.js';
import { Slots, SlotsBusyError, type SlotLimits } from '../../../common/slots.js';
import type { Db } from '../../../db/client.js';
import { DB } from '../../../db/db.module.js';
import { acquireAdvisoryXactLock, ADVISORY_LOCKS } from '../../../db/pg-utils.js';
import { auditDiff } from '../../m1-platform/core/audit-diff.js';
import { AuditService } from '../../m1-platform/core/audit.service.js';
import { CallerVerificationService } from '../../m1-platform/core/caller-verification.service.js';
import { inScope, ScopeService, type UserScope } from '../../m1-platform/core/scope.service.js';
import { EquipmentScopeService } from '../../m3-equipment/equipment-scope.service.js';
import { chainPointOf, EmailChainService } from './email-chain.service.js';
import { EmailFileMissingError, EmailProcessService } from './email-process.service.js';
import { allowedActions, EmailQueryService } from './email-query.service.js';
import { EmailTemplateService, withSafeErrors } from './email-template.service.js';
import { storableDate, storableText } from './mail-source.js';
import { NO_REPEAT } from './parsed-email.js';
import {
  emailMessages,
  type EmailManualEditV1,
  type EmailMessageRow,
  type EmailTemplateRow,
} from './schema.js';

/** A file is held in memory several times over while it is read, decrypted and parsed. */
const REPROCESS_LIMITS: SlotLimits = { running: 2, waiting: 20, perKey: 3, waitMs: 15_000 };

const AUDIT_OPTIONS = {
  secretFields: ['fault_description', 'contact_name', 'contact_phone', 'ignored_note'],
};

/** A mail that waits for a person, read under its lock (see `lockVisible`). */
interface WaitingMail {
  mail: EmailMessageRow;
  scope: UserScope;
}

export const stateNotAllowed = () =>
  new ApiError(422, 'EMAIL_STATE_NOT_ALLOWED', 'Email state does not allow this action');
const templateOff = () => new ApiError(422, 'EMAIL_TEMPLATE_OFF', 'Email template is off');
const processFailed = (details?: { reason: string }) =>
  new ApiError(503, 'EMAIL_PROCESS_FAILED', 'Email could not be processed', details);
const equipmentInvalid = () =>
  new ApiError(422, 'EMAIL_EQUIPMENT_INVALID', 'Equipment cannot be chosen', {
    field: 'equipment_id',
  });
const invalidField = (field: string) =>
  new ApiError(400, 'VALIDATION_FAILED', 'Validation failed', { field });

/** Null when `read` finds no mail in the scope of the caller. */
async function visibleOrNull<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (err) {
    if (err instanceof ApiError && err.status === 404 && err.code === 'NOT_FOUND') {
      return null;
    }
    throw err;
  }
}

/** PostgreSQL cannot store some text that JSON can carry. */
export function assertStorable(texts: Record<string, string | null>): void {
  for (const [field, text] of Object.entries(texts)) {
    if (text !== null && storableText(text) !== text) {
      throw invalidField(field);
    }
  }
}

/** One text for one instant, whatever its time zone was. */
function storableTime(value: string): string {
  const date = storableDate(new Date(value));
  const text = date === null ? null : toVnIso(date);
  // The last hours of the year 9999 in UTC are in the year 10000 here, which nothing can read back.
  if (text === null || Number.isNaN(Date.parse(text))) {
    throw invalidField('fault_start_time');
  }
  return text;
}

/** Null when nothing is corrected. */
function manualEditOf(input: UpdateEmailManualInput): EmailManualEditV1 | null {
  const { reference_no, fault_start_time, fault_description, tower, contact_name, contact_phone } =
    input;
  assertStorable({ reference_no, fault_description, contact_name });
  const values = {
    reference_no,
    fault_start_time: fault_start_time === null ? null : storableTime(fault_start_time),
    fault_description,
    tower,
    contact_name,
    contact_phone,
  };
  return input.equipment_id === null && Object.values(values).every((value) => value === null)
    ? null
    : { v: 1, ...values };
}

function toManualAudit(
  equipmentId: number | null,
  edit: EmailManualEditV1 | null,
): Record<string, unknown> {
  return {
    manual_equipment_id: equipmentId,
    reference_no: edit?.reference_no ?? null,
    fault_start_time: edit?.fault_start_time ?? null,
    fault_description: edit?.fault_description ?? null,
    tower: edit?.tower ?? null,
    contact_name: edit?.contact_name ?? null,
    contact_phone: edit?.contact_phone ?? null,
  };
}

function toIgnoreAudit(
  mail: Pick<EmailMessageRow, 'state' | 'reason' | 'lifecycle' | 'ignored_note'>,
): Record<string, unknown> {
  return {
    state: mail.state,
    reason: mail.reason,
    lifecycle: mail.lifecycle,
    ignored_note: mail.ignored_note,
  };
}

/** What a person may do with one mail. */
@Injectable()
export class EmailActionService {
  /** By the id of the user. */
  private readonly reprocessSlots = new Slots<number>(REPROCESS_LIMITS);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly callerVerification: CallerVerificationService,
    private readonly scopeService: ScopeService,
    private readonly auditService: AuditService,
    private readonly equipmentScope: EquipmentScopeService,
    private readonly templates: EmailTemplateService,
    private readonly emailQuery: EmailQueryService,
    private readonly chain: EmailChainService,
    private readonly emailProcess: EmailProcessService,
  ) {}

  /** Replaces what a person corrected. What the machine read stays as it is. */
  async updateManual(
    id: number,
    input: UpdateEmailManualInput,
    caller: WriteCaller,
  ): Promise<EmailActionResultDto> {
    return withSafeErrors(async () => {
      const edit = manualEditOf(input);
      const equipmentId = input.equipment_id;
      return this.callerVerification.runAdminTx(this.db, async (tx) => {
        const waiting = await this.lockWaiting(id, input.base_version, caller, tx);
        const { mail } = waiting;
        const customerId = mail.customer_id;
        if (customerId === null) {
          throw stateNotAllowed();
        }
        const scope =
          equipmentId === null
            ? waiting.scope
            : await this.lockDevice(equipmentId, customerId, waiting, caller, tx);
        if (mail.manual_equipment_id === equipmentId && isDeepStrictEqual(mail.manual_edit, edit)) {
          return { email: await this.emailQuery.detailInTx(id, scope, tx) };
        }

        const now = new Date();
        await tx
          .update(emailMessages)
          .set({
            manual_equipment_id: equipmentId,
            manual_edit: edit,
            manual_edited_by: edit === null ? null : caller.userId,
            manual_edited_at: edit === null ? null : now,
            version: mail.version + 1,
            updated_at: now,
          })
          .where(eq(emailMessages.id, id));
        await this.auditService.write(
          tx,
          caller.actor,
          auditDiff(
            'email_message',
            id,
            toManualAudit(mail.manual_equipment_id, mail.manual_edit),
            toManualAudit(equipmentId, edit),
            AUDIT_OPTIONS,
          ),
        );
        return { email: await this.detailAfterChange(id, scope, tx) };
      });
    });
  }

  /**
   * Takes the mail out of its incident, as if it had never been received. Also for a mail without a
   * customer, which is in no incident.
   */
  async ignore(
    id: number,
    input: IgnoreEmailInput,
    caller: WriteCaller,
  ): Promise<EmailActionResultDto> {
    return withSafeErrors(async () => {
      assertStorable({ note: input.note });
      try {
        return await this.callerVerification.runAdminTx(this.db, async (tx) => {
          const { mail, scope } = await this.lockWaiting(id, input.base_version, caller, tx);
          const now = new Date();
          const values = {
            state: 'BO_QUA',
            reason: 'TU_CHOI_THU_CONG',
            lifecycle: null,
            head_email_id: null,
            ignored_note: input.note,
            ignored_by: caller.userId,
            ignored_at: now,
            // A mail that was never parsed keeps null: a part of the JSON could not be read back.
            parsed: mail.parsed && { ...mail.parsed, repeat: NO_REPEAT },
            version: mail.version + 1,
            updated_at: now,
          } as const;
          await tx.update(emailMessages).set(values).where(eq(emailMessages.id, id));
          await this.auditService.write(
            tx,
            caller.actor,
            auditDiff('email_message', id, toIgnoreAudit(mail), toIgnoreAudit(values), AUDIT_OPTIONS),
          );
          const customerId = mail.customer_id;
          if (customerId !== null) {
            await this.chain.replay(tx, { customerId, emailId: id, before: chainPointOf(mail), now });
          }
          return { email: await this.detailAfterChange(id, scope, tx) };
        });
      } catch (err) {
        if (err instanceof ApiError && err.code === 'STALE_VERSION') {
          await this.db
            .update(emailMessages)
            .set({ ignored_note: input.note })
            .where(eq(emailMessages.id, id));
        }
        throw err;
      }
    });
  }

  /** Processes the mail now, not through the queue, so that the person sees the result. */
  async reprocess(id: number, caller: WriteCaller): Promise<EmailActionResultDto> {
    return withSafeErrors(async () => {
      try {
        // Waits first: a connection must not wait for a place.
        return await this.reprocessSlots.run(caller.userId, () => this.reprocessNow(id, caller));
      } catch (err) {
        throw err instanceof SlotsBusyError ? processFailed() : err;
      }
    });
  }

  private async reprocessNow(id: number, caller: WriteCaller): Promise<EmailActionResultDto> {
    await this.callerVerification.runAdminTx(this.db, async (tx) => {
      const { mail } = await this.lockVisible(id, caller, tx);
      if (mail.customer_id === null) {
        throw stateNotAllowed();
      }
      const template = await this.templateOf(mail, tx);
      if (template?.mode === 'OFF') {
        throw templateOff();
      }
      if (!allowedActions(mail, template).includes('REPROCESS')) {
        throw stateNotAllowed();
      }
      await this.auditService.write(tx, caller.actor, [
        {
          entity: 'email_message',
          entity_id: String(id),
          field: 'reprocess',
          old_value: null,
          new_value: 'REQUESTED',
        },
      ]);
    });

    // Outside the transaction: `process` opens its own.
    // `process` has logged a failure and stored its code.
    const outcome = await this.emailProcess.process(id).then(
      (isWritten) => (isWritten ? 'WRITTEN' : 'NOTHING_TO_DO'),
      (err: unknown) => (err instanceof EmailFileMissingError ? 'FILE_MISSING' : 'FAILED'),
    );
    const hasFailed = outcome === 'FILE_MISSING' || outcome === 'FAILED';

    return this.emailQuery.inReadTx(caller, async (tx, scope) => {
      // The scope comes first: every other answer is about a mail that the caller may no longer see.
      const read = () => this.emailQuery.requireVisible(id, scope, tx);
      const mail = hasFailed ? await read() : await visibleOrNull(read);
      if (mail === null) {
        return { email: null };
      }
      // What happens to the mail after its result was written does not make the run fail.
      if (outcome !== 'WRITTEN') {
        // Before the failure: the reason of a failed run is not stored in a refused mail.
        if (mail.reason === 'TU_CHOI_THU_CONG' || outcome === 'FILE_MISSING') {
          throw stateNotAllowed();
        }
        if (outcome === 'FAILED') {
          throw processFailed({ reason: mail.last_error ?? 'PROCESS_FAILED' });
        }
        // Nothing to do: the file expired, or the template was turned off.
        if (mail.eml_path === null) {
          throw stateNotAllowed();
        }
        if ((await this.templateOf(mail, tx))?.mode === 'OFF') {
          throw templateOff();
        }
      }
      return { email: await this.emailQuery.detailInTx(id, scope, tx) };
    });
  }

  private async templateOf(mail: EmailMessageRow, tx: Db): Promise<EmailTemplateRow | null> {
    return mail.template_id === null ? null : this.templates.getById(mail.template_id, tx);
  }

  /**
   * Checks the rights, takes the lock of the customer and returns the mail as it is under that lock,
   * or 404, then 409 when the caller names a version. A mail without a customer has no such lock, so
   * its own row is locked instead.
   */
  private async lockVisible(
    id: number,
    caller: WriteCaller,
    tx: Db,
    baseVersion?: number,
  ): Promise<{ mail: EmailMessageRow; scope: UserScope }> {
    const { callerScope } = await this.callerVerification.verifyWriterInTx(
      tx,
      caller,
      'email.handle',
    );
    const found = await this.emailQuery.requireVisible(id, callerScope, tx);
    if (found.customer_id === null) {
      await tx
        .select({ id: emailMessages.id })
        .from(emailMessages)
        .where(eq(emailMessages.id, id))
        .for('update');
    } else {
      await acquireAdvisoryXactLock(tx, [ADVISORY_LOCKS.M5_EMAIL_CUSTOMER_NS, found.customer_id]);
    }
    // The mail, the station of its device and the scope may all have changed during the wait.
    const scope = await this.scopeService.forUser(caller.userId, tx);
    const mail = await this.emailQuery.requireVisible(id, scope, tx);
    if (baseVersion !== undefined) {
      assertBaseVersion('Email', baseVersion, mail.version);
    }
    // The lock is of the wrong customer. Only a mail without a file (`LOI`) can move to another one,
    // and at the first read such a mail allowed no action anyway.
    if (mail.customer_id !== found.customer_id) {
      throw stateNotAllowed();
    }
    return { mail, scope };
  }

  private async lockWaiting(
    id: number,
    baseVersion: number,
    caller: WriteCaller,
    tx: Db,
  ): Promise<WaitingMail> {
    const { mail, scope } = await this.lockVisible(id, caller, tx, baseVersion);
    if (mail.state !== 'HANG_DOI_TAY') {
      throw stateNotAllowed();
    }
    return { mail, scope };
  }

  /**
   * Locks the device that the caller chose and returns the scope of the caller as it is then. There is
   * one answer for every device that cannot be chosen, so that nobody learns about one outside the
   * scope.
   */
  private async lockDevice(
    equipmentId: number,
    customerId: number,
    { mail, scope: scopeBefore }: WaitingMail,
    caller: WriteCaller,
    tx: Db,
  ): Promise<UserScope> {
    const device = await this.equipmentScope.lockPlacement(
      equipmentId,
      customerId,
      scopeBefore,
      tx,
    );
    if (device === null) {
      throw equipmentInvalid();
    }
    // The scope and the device of the mail may have changed during the wait. There must be one moment
    // at which the caller sees the mail and may choose the device.
    const scope = await this.scopeService.forUser(caller.userId, tx);
    await this.emailQuery.requireVisible(mail.id, scope, tx);
    if (!inScope(scope, device.station_id)) {
      throw equipmentInvalid();
    }
    return scope;
  }

  /** Null when the change has just moved the mail out of the scope (K11). The change stays. */
  private async detailAfterChange(
    id: number,
    scope: UserScope,
    tx: Db,
  ): Promise<EmailDetailDto | null> {
    return visibleOrNull(() => this.emailQuery.detailInTx(id, scope, tx));
  }
}
