import { Inject, Injectable } from '@nestjs/common';
import {
  toVnIso,
  type CreateCustomerInput,
  type CustomerDto,
  type CustomerLevel,
  type ListCustomersQuery,
  type Page,
  type UpdateCustomerInput,
} from '@vpm/shared';
import { and, asc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { ApiError } from '../../common/errors.js';
import { assertBaseVersion } from '../../common/record-version.js';
import type { WriteCaller } from '../../common/request-context.js';
import type { Db } from '../../db/client.js';
import { DB } from '../../db/db.module.js';
import { escapeLikePattern } from '../../db/pg-utils.js';
import { auditDiff } from '../m1-platform/core/audit-diff.js';
import { AuditService } from '../m1-platform/core/audit.service.js';
import { CallerVerificationService } from '../m1-platform/core/caller-verification.service.js';
import { customers } from './schema.js';

type CustomerRow = typeof customers.$inferSelect;

function toCustomerDto(row: CustomerRow): CustomerDto {
  return {
    id: row.id,
    name: row.name,
    alias: row.alias,
    register_address: row.register_address,
    email: row.email,
    level: row.level as CustomerLevel | null,
    active: row.active,
    version: row.version,
    created_at: toVnIso(row.created_at),
    updated_at: toVnIso(row.updated_at),
  };
}

@Injectable()
export class CustomersService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly auditService: AuditService,
    private readonly callerVerification: CallerVerificationService,
  ) {}

  async exists(id: number, tx: Db = this.db): Promise<boolean> {
    const [row] = await tx
      .select({ id: customers.id })
      .from(customers)
      .where(eq(customers.id, id))
      .limit(1);
    return row !== undefined;
  }

  async findSummariesByIds(
    ids: readonly number[],
    tx: Db = this.db,
  ): Promise<Array<{ id: number; name: string }>> {
    const uniqueIds = Array.from(new Set(ids));
    if (uniqueIds.length === 0) {
      return [];
    }
    return tx
      .select({ id: customers.id, name: customers.name })
      .from(customers)
      .where(inArray(customers.id, uniqueIds))
      .orderBy(asc(customers.id));
  }

  async findAllSummaries(tx: Db = this.db): Promise<Array<{ id: number; name: string }>> {
    return tx
      .select({ id: customers.id, name: customers.name })
      .from(customers)
      .orderBy(asc(customers.id));
  }

  async list(query: ListCustomersQuery): Promise<Page<CustomerDto>> {
    return this.db.transaction(
      async (tx) => {
        const conditions: SQL[] = [];

        if (query.q !== undefined) {
          const escaped = escapeLikePattern(query.q.normalize('NFC'));
          const pattern = `%${escaped}%`;
          conditions.push(
            sql`(${customers.name} ILIKE ${pattern} ESCAPE '\\' OR COALESCE(${customers.alias}, '') ILIKE ${pattern} ESCAPE '\\')`,
          );
        }

        if (query.active !== undefined) {
          conditions.push(eq(customers.active, query.active));
        }

        const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

        const [countRow] = await tx
          .select({ total: sql<number>`COUNT(*)::int` })
          .from(customers)
          .where(whereClause);

        const total = countRow?.total ?? 0;
        if (total === 0) {
          return { total: 0, items: [] };
        }

        const offset = (query.page - 1) * query.page_size;
        const rows = await tx
          .select()
          .from(customers)
          .where(whereClause)
          .orderBy(asc(customers.id))
          .limit(query.page_size)
          .offset(offset);

        return {
          total,
          items: rows.map(toCustomerDto),
        };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  async getById(id: number): Promise<CustomerDto> {
    const [row] = await this.db.select().from(customers).where(eq(customers.id, id)).limit(1);
    if (!row) {
      throw new ApiError(404, 'NOT_FOUND', 'Customer not found');
    }
    return toCustomerDto(row);
  }

  async create(input: CreateCustomerInput, caller: WriteCaller): Promise<CustomerDto> {
    return this.callerVerification.runAdminTx(this.db, async (tx) => {
      await this.callerVerification.verifyWriterInTx(tx, caller, 'customer.manage');

      const now = new Date();
      const [created] = await tx
        .insert(customers)
        .values({
          name: input.name,
          alias: input.alias,
          register_address: input.register_address,
          email: input.email,
          level: input.level,
          active: input.active,
          created_at: now,
          created_by: caller.userId,
          updated_at: now,
          updated_by: caller.userId,
        })
        .returning();

      if (!created) {
        throw new Error('Failed to insert customer');
      }

      const diff = auditDiff('customer', created.id, null, { ...created });
      await this.auditService.write(tx, caller.actor, diff);

      return toCustomerDto(created);
    });
  }

  async update(id: number, input: UpdateCustomerInput, caller: WriteCaller): Promise<CustomerDto> {
    return this.callerVerification.runAdminTx(this.db, async (tx) => {
      await this.callerVerification.verifyWriterInTx(tx, caller, 'customer.manage');

      const [existing] = await tx
        .select()
        .from(customers)
        .where(eq(customers.id, id))
        .limit(1)
        .for('update');

      if (!existing) {
        throw new ApiError(404, 'NOT_FOUND', 'Customer not found');
      }
      assertBaseVersion('Customer', input.base_version, existing.version);

      const nextActive = input.active ?? existing.active;
      const unchanged =
        existing.name === input.name &&
        existing.alias === input.alias &&
        existing.register_address === input.register_address &&
        existing.email === input.email &&
        existing.level === input.level &&
        existing.active === nextActive;

      if (unchanged) {
        return toCustomerDto(existing);
      }

      const now = new Date();
      const [updated] = await tx
        .update(customers)
        .set({
          name: input.name,
          alias: input.alias,
          register_address: input.register_address,
          email: input.email,
          level: input.level,
          active: nextActive,
          version: existing.version + 1,
          updated_at: now,
          updated_by: caller.userId,
        })
        .where(eq(customers.id, id))
        .returning();

      if (!updated) {
        throw new Error('Failed to update customer');
      }

      const diff = auditDiff('customer', id, { ...existing }, { ...updated });
      await this.auditService.write(tx, caller.actor, diff);

      return toCustomerDto(updated);
    });
  }
}
