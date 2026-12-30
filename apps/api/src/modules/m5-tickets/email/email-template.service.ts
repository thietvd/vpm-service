import { isDeepStrictEqual } from 'node:util';
import { Inject, Injectable } from '@nestjs/common';
import {
  emailTemplateDefinitionSchema,
  normalizeText,
  toVnIso,
  type EmailMode,
  type EmailTemplateColumnKey,
  type EmailTemplateDefinition,
  type EmailTemplateDto,
  type SetEmailTemplateModeInput,
  type UpdateEmailTemplateInput,
} from '@vpm/shared';
import { and, asc, eq, ne, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { ApiError } from '../../../common/errors.js';
import { assertBaseVersion } from '../../../common/record-version.js';
import type { AuditActor, WriteCaller } from '../../../common/request-context.js';
import { ZodValidationPipe } from '../../../common/zod.pipe.js';
import { sqlStateOf, type Db } from '../../../db/client.js';
import { DB } from '../../../db/db.module.js';
import {
  acquireAdvisoryXactLock,
  ADVISORY_LOCKS,
  getPgError,
  PG_INT_MAX,
} from '../../../db/pg-utils.js';
import { auditDiff } from '../../m1-platform/core/audit-diff.js';
import { AuditService } from '../../m1-platform/core/audit.service.js';
import { CallerVerificationService } from '../../m1-platform/core/caller-verification.service.js';
import { PermissionService } from '../../m1-platform/core/permission.service.js';
import { SessionService } from '../../m1-platform/core/session.service.js';
import { CustomersService } from '../../m2-customers/customers.service.js';
import { emailTemplates, type EmailTemplateRow } from './schema.js';

const createInputPipe = new ZodValidationPipe(
  z.strictObject({
    customerId: z.number().int().min(1).max(PG_INT_MAX),
    code: z.string().regex(/^[a-z0-9][a-z0-9-]{1,48}$/),
    name: z
      .string()
      .transform((val) => normalizeText(val) ?? '')
      .pipe(z.string().min(1)),
    definition: emailTemplateDefinitionSchema,
  }),
);

/** Modes that need the `ticket` table stay closed until phase 3 (GĐ3). */
const AVAILABLE_MODES: ReadonlySet<EmailMode> = new Set<EmailMode>(['OFF', 'CHAY_THU']);

function assertModeAvailable(mode: EmailMode): void {
  if (!AVAILABLE_MODES.has(mode)) {
    throw new ApiError(422, 'EMAIL_MODE_NOT_AVAILABLE', 'Email mode is not available yet');
  }
}

function definitionOf(row: EmailTemplateRow): EmailTemplateDefinition {
  const { condition, fields, options, defaults } = row;
  return { condition, fields, options, defaults };
}

/**
 * Everything that people cannot edit, above all the regular expressions, stays as it is. A stored
 * part that this version does not know is refused by the schema, never dropped.
 */
function withEdits(
  { condition, fields, options, defaults }: EmailTemplateDefinition,
  input: UpdateEmailTemplateInput,
): EmailTemplateDefinition {
  const withColumn = <K extends EmailTemplateColumnKey>(key: K) => ({
    ...fields[key],
    column: input.columns[key],
  });
  return emailTemplateDefinitionSchema.parse({
    condition: { ...condition, sender: input.senders },
    fields: {
      ...fields,
      terminal_no: withColumn('terminal_no'),
      atm_name: withColumn('atm_name'),
      reference_no: withColumn('reference_no'),
      contacts: withColumn('contacts'),
      step: withColumn('step'),
      fault_start_time: withColumn('fault_start_time'),
      fault_description: withColumn('fault_description'),
      tower: withColumn('tower'),
      address: withColumn('address'),
    },
    options: {
      ...options,
      require_dmarc_pass: input.require_dmarc_pass,
      repeat_window_hours: input.repeat_window_hours,
    },
    defaults,
  });
}

/**
 * The old definition, for `auditDiff`. That compares JSON text and `jsonb` does not keep the order of
 * keys, so a part that did not change is taken from `next`.
 */
function definitionBefore(
  stored: EmailTemplateDefinition,
  next: EmailTemplateDefinition,
): EmailTemplateDefinition {
  const pick = <K extends keyof EmailTemplateDefinition>(part: K): EmailTemplateDefinition[K] =>
    isDeepStrictEqual(stored[part], next[part]) ? next[part] : stored[part];
  return {
    condition: pick('condition'),
    fields: pick('fields'),
    options: pick('options'),
    defaults: pick('defaults'),
  };
}

function toTemplateAudit(row: EmailTemplateRow): Record<string, unknown> {
  return {
    customer_id: row.customer_id,
    code: row.code,
    name: row.name,
    version: row.version,
    mode: row.mode,
    condition: row.condition,
    fields: row.fields,
    options: row.options,
    defaults: row.defaults,
  };
}

/**
 * Matches templates that list any of `senders`, which must already be lowercase. A stored row whose
 * `sender` is not a list matches nothing, so it cannot stop the lookup of every other template.
 */
function hasSender(senders: readonly string[]): SQL {
  const values = sql.join(
    senders.map((sender) => sql`${sender}`),
    sql`, `,
  );
  const listed = sql`${emailTemplates.condition} -> 'sender'`;
  return sql`EXISTS (
    SELECT 1 FROM jsonb_array_elements_text(
      CASE WHEN jsonb_typeof(${listed}) = 'array' THEN ${listed} ELSE '[]'::jsonb END
    ) AS s(address)
    WHERE lower(s.address) IN (${values})
  )`;
}

function codeConflict(): ApiError {
  return new ApiError(409, 'CONFLICT', 'Email template code already exists', { field: 'code' });
}

function templateNotFound(): ApiError {
  return new ApiError(404, 'NOT_FOUND', 'Email template not found');
}

/** The SQLSTATE of a PostgreSQL error, also one wrapped by Drizzle; `UNKNOWN` for any other error. */
export function postgresSqlState(err: unknown): string {
  const state = sqlStateOf(err);
  return state === 'UNKNOWN' && err instanceof Error ? sqlStateOf(err.cause) : state;
}

/**
 * A database failure that is safe to log or to store in pg-boss. Drizzle puts the SQL and its
 * parameters (sender addresses, the template) in the original error, so nothing of it is kept
 * except the SQLSTATE and the constraint name. Callers need `code` to detect a lock timeout.
 */
export class EmailTemplateStoreError extends Error {
  /** Always the SQLSTATE of a PostgreSQL error; undefined for any other error, so safe to log. */
  readonly code: string | undefined;
  readonly constraint: string | undefined;

  constructor(original: unknown) {
    super('EMAIL_TEMPLATE_STORE_FAILED');
    this.name = 'EmailTemplateStoreError';
    const state = postgresSqlState(original);
    this.code = state === 'UNKNOWN' ? undefined : state;
    this.constraint = getPgError(original)?.constraint;
  }
}

function toSafeError(err: unknown): ApiError | EmailTemplateStoreError {
  // Already safe. A public method called inside another one lands here with its own error.
  if (err instanceof ApiError || err instanceof EmailTemplateStoreError) {
    return err;
  }
  const pgErr = getPgError(err);
  // `create` checks the code under a lock, so only a writer without that lock can cause this.
  if (pgErr?.code === '23505' && pgErr.constraint === 'email_template_code_unique') {
    return codeConflict();
  }
  return new EmailTemplateStoreError(err);
}

/** Every public method runs inside this, so no database error leaves the service as it is. */
export async function withSafeErrors<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    throw toSafeError(err);
  }
}

@Injectable()
export class EmailTemplateService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly customersService: CustomersService,
    private readonly auditService: AuditService,
    private readonly callerVerification: CallerVerificationService,
    private readonly sessionService: SessionService,
    private readonly permissionService: PermissionService,
  ) {}

  /** The new template is always in `OFF` mode. */
  async create(
    actor: AuditActor,
    input: { customerId: number; code: string; name: string; definition: EmailTemplateDefinition },
  ): Promise<EmailTemplateRow> {
    const { customerId, code, name, definition } = createInputPipe.transform(input);
    return withSafeErrors(() =>
      this.db.transaction(async (tx) => {
        // Same order as `update`, or the two could wait for each other.
        await acquireAdvisoryXactLock(tx, ADVISORY_LOCKS.M5_EMAIL_TEMPLATE_SENDERS);
        await acquireAdvisoryXactLock(tx, [ADVISORY_LOCKS.M5_EMAIL_CUSTOMER_NS, customerId]);

        if (!(await this.customersService.exists(customerId, tx))) {
          throw new ApiError(404, 'NOT_FOUND', 'Customer not found');
        }
        if (await this.findByCode(code, tx)) {
          throw codeConflict();
        }
        const [taken] = await tx
          .select({ id: emailTemplates.id })
          .from(emailTemplates)
          .where(hasSender(definition.condition.sender))
          .limit(1);
        if (taken) {
          throw new ApiError(
            422,
            'EMAIL_SENDER_TAKEN',
            'A sender already belongs to another email template',
          );
        }

        const now = new Date();
        const [created] = await tx
          .insert(emailTemplates)
          .values({
            customer_id: customerId,
            code,
            name,
            mode: 'OFF',
            condition: definition.condition,
            fields: definition.fields,
            options: definition.options,
            defaults: definition.defaults,
            created_at: now,
            created_by: actor.userId,
            updated_at: now,
            updated_by: actor.userId,
          })
          .returning();
        if (!created) {
          throw new Error('Failed to insert email template');
        }
        await this.auditService.write(
          tx,
          actor,
          auditDiff('email_template', created.id, null, toTemplateAudit(created)),
        );
        return created;
      }),
    );
  }

  async setMode(actor: AuditActor, id: number, mode: EmailMode): Promise<EmailTemplateRow> {
    assertModeAvailable(mode);
    return withSafeErrors(() =>
      this.db.transaction(async (tx) =>
        this.setModeInTx(tx, actor, await this.lockInTx(tx, id), mode),
      ),
    );
  }

  /** Like `setMode`, for a person. Mails received while the mode was `OFF` are not processed. */
  async setModeByUser(
    id: number,
    input: SetEmailTemplateModeInput,
    caller: WriteCaller,
  ): Promise<EmailTemplateDto> {
    return withSafeErrors(() =>
      this.callerVerification.runAdminTx(this.db, async (tx) => {
        await this.callerVerification.verifyWriterInTx(tx, caller, 'email_template.manage');
        const current = await this.lockInTx(tx, id);
        assertBaseVersion('Email template', input.base_version, current.version);
        assertModeAvailable(input.mode);
        return this.toDto(await this.setModeInTx(tx, caller.actor, current, input.mode), tx);
      }),
    );
  }

  async list(caller: WriteCaller): Promise<EmailTemplateDto[]> {
    return this.inReadTx(caller, async (tx) =>
      this.toDtos(await tx.select().from(emailTemplates).orderBy(asc(emailTemplates.id)), tx),
    );
  }

  async getDto(id: number, caller: WriteCaller): Promise<EmailTemplateDto> {
    return this.inReadTx(caller, async (tx) => {
      const row = await this.getById(id, tx);
      if (!row) {
        throw templateNotFound();
      }
      return this.toDto(row, tx);
    });
  }

  async update(
    id: number,
    input: UpdateEmailTemplateInput,
    caller: WriteCaller,
  ): Promise<EmailTemplateDto> {
    return withSafeErrors(() =>
      this.callerVerification.runAdminTx(this.db, async (tx) => {
        await this.callerVerification.verifyWriterInTx(tx, caller, 'email_template.manage');
        // Two customers hold different customer locks, so this one keeps a sender in one template.
        await acquireAdvisoryXactLock(tx, ADVISORY_LOCKS.M5_EMAIL_TEMPLATE_SENDERS);
        const current = await this.lockInTx(tx, id);
        assertBaseVersion('Email template', input.base_version, current.version);

        const [taken] = await tx
          .select({ id: emailTemplates.id })
          .from(emailTemplates)
          .where(and(hasSender(input.senders), ne(emailTemplates.id, id)))
          .limit(1);
        if (taken) {
          throw new ApiError(
            422,
            'EMAIL_SENDER_TAKEN',
            'A sender already belongs to another email template',
            { field: 'senders' },
          );
        }

        // A template stored before a rule was added may break that rule. An edit must repair it.
        const stored = emailTemplateDefinitionSchema.safeParse(definitionOf(current));
        const next = withEdits(definitionOf(current), input);
        if (stored.success && current.name === input.name && isDeepStrictEqual(stored.data, next)) {
          return this.toDto(current, tx);
        }

        const [updated] = await tx
          .update(emailTemplates)
          .set({
            name: input.name,
            ...next,
            version: current.version + 1,
            updated_at: new Date(),
            updated_by: caller.userId,
          })
          .where(eq(emailTemplates.id, id))
          .returning();
        if (!updated) {
          throw new Error('Failed to update email template');
        }
        const before = definitionBefore(stored.success ? stored.data : definitionOf(current), next);
        await this.auditService.write(
          tx,
          caller.actor,
          auditDiff(
            'email_template',
            id,
            toTemplateAudit({ ...current, ...before }),
            toTemplateAudit({ ...updated, ...next }),
          ),
        );
        return this.toDto(updated, tx);
      }),
    );
  }

  /** Takes the lock of the customer and returns the template as it is under that lock, or 404. */
  async lockInTx(tx: Db, id: number): Promise<EmailTemplateRow> {
    return withSafeErrors(async () => {
      const found = await this.getById(id, tx);
      if (!found) {
        throw templateNotFound();
      }
      await acquireAdvisoryXactLock(tx, [ADVISORY_LOCKS.M5_EMAIL_CUSTOMER_NS, found.customer_id]);

      // The row read before the lock may be stale: another writer can commit while this one waits.
      const current = await this.getById(id, tx);
      if (!current) {
        throw templateNotFound();
      }
      return current;
    });
  }

  /** Returns the template with the lowest id when several list the same sender. */
  async findBySender(sender: string, tx: Db = this.db): Promise<EmailTemplateRow | null> {
    return withSafeErrors(async () => {
      const [row] = await tx
        .select()
        .from(emailTemplates)
        .where(hasSender([sender.toLowerCase()]))
        .orderBy(asc(emailTemplates.id))
        .limit(1);
      return row ?? null;
    });
  }

  async findByCode(code: string, tx: Db = this.db): Promise<EmailTemplateRow | null> {
    return withSafeErrors(async () => {
      const [row] = await tx
        .select()
        .from(emailTemplates)
        .where(eq(emailTemplates.code, code))
        .limit(1);
      return row ?? null;
    });
  }

  async getById(id: number, tx: Db = this.db): Promise<EmailTemplateRow | null> {
    return withSafeErrors(async () => {
      const [row] = await tx
        .select()
        .from(emailTemplates)
        .where(eq(emailTemplates.id, id))
        .limit(1);
      return row ?? null;
    });
  }

  /** Checks the live session and rights in the same snapshot as the data: 401 -> 403. */
  private async inReadTx<T>(caller: WriteCaller, run: (tx: Db) => Promise<T>): Promise<T> {
    return withSafeErrors(() =>
      this.db.transaction(
        async (tx) => {
          if (!(await this.sessionService.isLiveById(caller.sessionId, caller.userId, tx))) {
            throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
          }
          const permissions = await this.permissionService.permissionsOf(caller.userId, tx);
          if (!permissions.includes('email_template.manage')) {
            throw new ApiError(403, 'FORBIDDEN', 'Insufficient permissions');
          }
          return run(tx);
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      ),
    );
  }

  /** `current` must come from `lockInTx`. */
  private async setModeInTx(
    tx: Db,
    actor: AuditActor,
    current: EmailTemplateRow,
    mode: EmailMode,
  ): Promise<EmailTemplateRow> {
    if (current.mode === mode) {
      return current;
    }
    const [updated] = await tx
      .update(emailTemplates)
      .set({
        mode,
        version: current.version + 1,
        updated_at: new Date(),
        updated_by: actor.userId,
      })
      .where(eq(emailTemplates.id, current.id))
      .returning();
    if (!updated) {
      throw new Error('Failed to update email template mode');
    }
    await this.auditService.write(
      tx,
      actor,
      auditDiff('email_template', current.id, toTemplateAudit(current), toTemplateAudit(updated)),
    );
    return updated;
  }

  private async toDtos(rows: EmailTemplateRow[], tx: Db): Promise<EmailTemplateDto[]> {
    const customers = await this.customersService.findSummariesByIds(
      rows.map((row) => row.customer_id),
      tx,
    );
    const customerById = new Map(customers.map((customer) => [customer.id, customer]));
    return rows.map((row) => {
      const customer = customerById.get(row.customer_id);
      if (!customer) {
        throw new Error('Customer of the email template not found');
      }
      return {
        id: row.id,
        customer,
        code: row.code,
        name: row.name,
        mode: row.mode,
        version: row.version,
        definition: definitionOf(row),
        updated_at: toVnIso(row.updated_at),
      };
    });
  }

  private async toDto(row: EmailTemplateRow, tx: Db): Promise<EmailTemplateDto> {
    const [dto] = await this.toDtos([row], tx);
    return dto!;
  }
}
