import { Inject, Injectable } from '@nestjs/common';
import { DEFAULT_REVIEW_RULES, type ReviewRule } from '@vpm/email-parser';
import type {
  BankNotifyConfig,
  CustomerConfigDto,
  D10ReviewRule,
  UpdateCustomerConfigInput,
} from '@vpm/shared';
import { eq } from 'drizzle-orm';
import { ApiError } from '../../common/errors.js';
import { assertBaseVersion } from '../../common/record-version.js';
import type { WriteCaller } from '../../common/request-context.js';
import type { Db } from '../../db/client.js';
import { DB } from '../../db/db.module.js';
import { auditDiff } from '../m1-platform/core/audit-diff.js';
import { AuditService } from '../m1-platform/core/audit.service.js';
import { CallerVerificationService } from '../m1-platform/core/caller-verification.service.js';
import { CustomersService } from './customers.service.js';
import { customerConfigs, customers } from './schema.js';

function defaultBankNotifyConfig(): BankNotifyConfig {
  return {
    to: [],
    cc: [],
    events: {
      NEW: false,
      ASSIGN: false,
      PAUSE: false,
      ARRIVED: false,
      SOLVING: false,
      SOLVED: false,
      APPROVAL: false,
    },
  };
}

function defaultReviewRules(): D10ReviewRule[] {
  return DEFAULT_REVIEW_RULES.map((rule) => ({
    match: rule.match,
    pattern: rule.pattern,
  }));
}

function canonicalBankNotifyConfig(cfg: BankNotifyConfig): BankNotifyConfig {
  return {
    to: [...cfg.to],
    cc: [...cfg.cc],
    events: {
      NEW: cfg.events.NEW,
      ASSIGN: cfg.events.ASSIGN,
      PAUSE: cfg.events.PAUSE,
      ARRIVED: cfg.events.ARRIVED,
      SOLVING: cfg.events.SOLVING,
      SOLVED: cfg.events.SOLVED,
      APPROVAL: cfg.events.APPROVAL,
    },
  };
}

function canonicalReviewRules(rules: D10ReviewRule[]): D10ReviewRule[] {
  return rules.map((rule) => ({
    match: rule.match,
    pattern: rule.pattern,
  }));
}

@Injectable()
export class CustomerConfigService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly customersService: CustomersService,
    private readonly auditService: AuditService,
    private readonly callerVerification: CallerVerificationService,
  ) {}

  async getReviewRulesInTx(customerId: number, tx: Db): Promise<ReviewRule[]> {
    if (!(await this.customersService.exists(customerId, tx))) {
      throw new ApiError(404, 'NOT_FOUND', 'Customer not found');
    }

    const [row] = await tx
      .select({ d10_review_rules: customerConfigs.d10_review_rules })
      .from(customerConfigs)
      .where(eq(customerConfigs.customer_id, customerId))
      .limit(1);

    if (!row) {
      return defaultReviewRules();
    }

    return canonicalReviewRules(row.d10_review_rules);
  }

  async getByCustomer(customerId: number): Promise<CustomerConfigDto> {
    return this.db.transaction(
      async (tx) => {
        if (!(await this.customersService.exists(customerId, tx))) {
          throw new ApiError(404, 'NOT_FOUND', 'Customer not found');
        }

        const [row] = await tx
          .select()
          .from(customerConfigs)
          .where(eq(customerConfigs.customer_id, customerId))
          .limit(1);

        if (!row) {
          return {
            bank_notify_config: defaultBankNotifyConfig(),
            d10_review_rules: defaultReviewRules(),
            is_default: true,
            version: null,
          };
        }

        return {
          bank_notify_config: row.bank_notify_config,
          d10_review_rules: row.d10_review_rules,
          is_default: false,
          version: row.version,
        };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  async upsert(
    customerId: number,
    input: UpdateCustomerConfigInput,
    caller: WriteCaller,
  ): Promise<CustomerConfigDto> {
    return this.callerVerification.runAdminTx(this.db, async (tx) => {
      await this.callerVerification.verifyWriterInTx(tx, caller, 'customer.manage');

      // Lock parent customer row to serialize concurrent first-time config writes.
      const [customer] = await tx
        .select({ id: customers.id })
        .from(customers)
        .where(eq(customers.id, customerId))
        .limit(1)
        .for('update');

      if (!customer) {
        throw new ApiError(404, 'NOT_FOUND', 'Customer not found');
      }

      const [existing] = await tx
        .select()
        .from(customerConfigs)
        .where(eq(customerConfigs.customer_id, customerId))
        .limit(1)
        .for('update');
      assertBaseVersion('Customer config', input.base_version, existing?.version ?? null);

      const nextNotify = canonicalBankNotifyConfig(input.bank_notify_config);
      const nextRules = canonicalReviewRules(input.d10_review_rules);
      const now = new Date();

      if (!existing) {
        const [created] = await tx
          .insert(customerConfigs)
          .values({
            customer_id: customerId,
            bank_notify_config: nextNotify,
            d10_review_rules: nextRules,
            created_at: now,
            created_by: caller.userId,
            updated_at: now,
            updated_by: caller.userId,
          })
          .returning();

        if (!created) {
          throw new Error('Failed to insert customer config');
        }

        const diff = auditDiff('customer_config', customerId, null, {
          bank_notify_config: canonicalBankNotifyConfig(created.bank_notify_config),
          d10_review_rules: canonicalReviewRules(created.d10_review_rules),
        });
        await this.auditService.write(tx, caller.actor, diff);

        return {
          bank_notify_config: created.bank_notify_config,
          d10_review_rules: created.d10_review_rules,
          is_default: false,
          version: created.version,
        };
      }

      const beforeAudit = {
        bank_notify_config: canonicalBankNotifyConfig(existing.bank_notify_config),
        d10_review_rules: canonicalReviewRules(existing.d10_review_rules),
      };
      const afterAudit = {
        bank_notify_config: nextNotify,
        d10_review_rules: nextRules,
      };
      const diff = auditDiff('customer_config', customerId, beforeAudit, afterAudit);

      if (diff.length === 0) {
        return {
          bank_notify_config: existing.bank_notify_config,
          d10_review_rules: existing.d10_review_rules,
          is_default: false,
          version: existing.version,
        };
      }

      const [updated] = await tx
        .update(customerConfigs)
        .set({
          bank_notify_config: nextNotify,
          d10_review_rules: nextRules,
          version: existing.version + 1,
          updated_at: now,
          updated_by: caller.userId,
        })
        .where(eq(customerConfigs.customer_id, customerId))
        .returning();

      if (!updated) {
        throw new Error('Failed to update customer config');
      }

      await this.auditService.write(tx, caller.actor, diff);

      return {
        bank_notify_config: updated.bank_notify_config,
        d10_review_rules: updated.d10_review_rules,
        is_default: false,
        version: updated.version,
      };
    });
  }
}
