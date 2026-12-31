import { Inject, Injectable } from '@nestjs/common';
import { SLA_CONFIG_DEFAULTS, type SlaConfigDto, type UpdateSlaConfigInput } from '@vpm/shared';
import { desc, eq } from 'drizzle-orm';
import { ApiError } from '../../common/errors.js';
import type { WriteCaller } from '../../common/request-context.js';
import type { Db } from '../../db/client.js';
import { DB } from '../../db/db.module.js';
import { ADVISORY_LOCKS, acquireAdvisoryXactLock, getPgError } from '../../db/pg-utils.js';
import { auditDiff } from '../m1-platform/core/audit-diff.js';
import { AuditService } from '../m1-platform/core/audit.service.js';
import { CallerVerificationService } from '../m1-platform/core/caller-verification.service.js';
import { CustomersService } from '../m2-customers/customers.service.js';
import { slaConfigs } from './schema.js';

type SlaConfigRow = typeof slaConfigs.$inferSelect;

function defaultSlaConfig(customerId: number): SlaConfigDto {
  return {
    customer_id: customerId,
    feedback_threshold_minutes: SLA_CONFIG_DEFAULTS.feedback_threshold_minutes,
    early_arrival_warn_minutes: SLA_CONFIG_DEFAULTS.early_arrival_warn_minutes,
    subtract_pause: SLA_CONFIG_DEFAULTS.subtract_pause,
    running_hours_per_day: SLA_CONFIG_DEFAULTS.running_hours_per_day,
    rule_version: null,
    is_default: true,
  };
}

function toSlaConfigDto(row: SlaConfigRow): SlaConfigDto {
  return {
    customer_id: row.customer_id,
    feedback_threshold_minutes: row.feedback_threshold_minutes,
    early_arrival_warn_minutes: row.early_arrival_warn_minutes,
    subtract_pause: row.subtract_pause,
    running_hours_per_day: Number(row.running_hours_per_day),
    rule_version: row.rule_version,
    is_default: false,
  };
}

function toSlaConfigAudit(row: SlaConfigRow): Record<string, unknown> {
  return {
    feedback_threshold_minutes: row.feedback_threshold_minutes,
    early_arrival_warn_minutes: row.early_arrival_warn_minutes,
    subtract_pause: row.subtract_pause,
    running_hours_per_day: Number(row.running_hours_per_day),
    rule_version: row.rule_version,
  };
}

@Injectable()
export class SlaConfigService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly customersService: CustomersService,
    private readonly auditService: AuditService,
    private readonly callerVerification: CallerVerificationService,
  ) {}

  async current(customerId: number, tx: Db = this.db): Promise<SlaConfigDto> {
    const [row] = await tx
      .select()
      .from(slaConfigs)
      .where(eq(slaConfigs.customer_id, customerId))
      .orderBy(desc(slaConfigs.rule_version))
      .limit(1);

    return row ? toSlaConfigDto(row) : defaultSlaConfig(customerId);
  }

  async getByCustomer(customerId: number): Promise<SlaConfigDto> {
    return this.db.transaction(
      async (tx) => {
        if (!(await this.customersService.exists(customerId, tx))) {
          throw new ApiError(404, 'NOT_FOUND', 'Customer not found');
        }
        return this.current(customerId, tx);
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  async update(
    customerId: number,
    input: UpdateSlaConfigInput,
    caller: WriteCaller,
  ): Promise<SlaConfigDto> {
    return this.callerVerification.runAdminTx(this.db, async (tx) => {
      await this.callerVerification.verifyWriterInTx(tx, caller, 'sla.manage');

      if (!(await this.customersService.exists(customerId, tx))) {
        throw new ApiError(404, 'NOT_FOUND', 'Customer not found');
      }

      // Serialize concurrent versioned writes for the same customer.
      await acquireAdvisoryXactLock(tx, [ADVISORY_LOCKS.M4_SLA_CONFIG_NS, customerId]);

      const [latest] = await tx
        .select()
        .from(slaConfigs)
        .where(eq(slaConfigs.customer_id, customerId))
        .orderBy(desc(slaConfigs.rule_version))
        .limit(1);

      const latestVersion = latest ? latest.rule_version : null;
      if (input.base_version !== latestVersion) {
        throw new ApiError(
          409,
          'STALE_VERSION',
          'SLA config version does not match latest version',
          { current_version: latestVersion },
        );
      }

      if (
        latest &&
        latest.feedback_threshold_minutes === input.feedback_threshold_minutes &&
        latest.early_arrival_warn_minutes === input.early_arrival_warn_minutes &&
        latest.subtract_pause === input.subtract_pause &&
        Number(latest.running_hours_per_day) === input.running_hours_per_day
      ) {
        return toSlaConfigDto(latest);
      }

      const now = new Date();
      const nextVersion = (latestVersion ?? 0) + 1;
      let created: SlaConfigRow | undefined;
      try {
        [created] = await tx
          .insert(slaConfigs)
          .values({
            customer_id: customerId,
            feedback_threshold_minutes: input.feedback_threshold_minutes,
            early_arrival_warn_minutes: input.early_arrival_warn_minutes,
            subtract_pause: input.subtract_pause,
            running_hours_per_day: input.running_hours_per_day,
            rule_version: nextVersion,
            created_at: now,
            created_by: caller.userId,
            updated_at: now,
            updated_by: caller.userId,
          })
          .returning();
      } catch (err) {
        const pgErr = getPgError(err);
        if (
          pgErr?.code === '23505' &&
          pgErr.constraint === 'sla_config_customer_id_rule_version_unique'
        ) {
          throw new ApiError(409, 'STALE_VERSION', 'SLA config was modified concurrently');
        }
        throw err;
      }

      if (!created) {
        throw new Error('Failed to insert SLA config');
      }

      const diff = auditDiff(
        'sla_config',
        customerId,
        latest ? toSlaConfigAudit(latest) : null,
        toSlaConfigAudit(created),
      );
      await this.auditService.write(tx, caller.actor, diff);
      await this.auditService.write(tx, caller.actor, diff);

      return toSlaConfigDto(created);
    });
  }
}
