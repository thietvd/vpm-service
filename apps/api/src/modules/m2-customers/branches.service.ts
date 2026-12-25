import { Inject, Injectable } from '@nestjs/common';
import {
  toVnIso,
  type BranchDto,
  type BranchType,
  type CatalogItemDto,
  type CreateBranchInput,
  type UpdateBranchInput,
} from '@vpm/shared';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { ApiError } from '../../common/errors.js';
import { assertBaseVersion } from '../../common/record-version.js';
import type { WriteCaller } from '../../common/request-context.js';
import type { Db } from '../../db/client.js';
import { DB } from '../../db/db.module.js';
import { extractRows } from '../../db/pg-utils.js';
import { auditDiff } from '../m1-platform/core/audit-diff.js';
import { AuditService } from '../m1-platform/core/audit.service.js';
import { CallerVerificationService } from '../m1-platform/core/caller-verification.service.js';
import { CatalogService } from '../m1-platform/core/catalog.service.js';
import { CustomersService } from './customers.service.js';
import { branches } from './schema.js';

type BranchRow = typeof branches.$inferSelect;

function toBranchDto(row: BranchRow): BranchDto {
  return {
    id: row.id,
    customer_id: row.customer_id,
    name: row.name,
    address: row.address,
    type: (row.type as BranchType | null) ?? null,
    cit_company: row.cit_company,
    latitude: row.latitude,
    longitude: row.longitude,
    version: row.version,
    created_at: toVnIso(row.created_at),
    updated_at: toVnIso(row.updated_at),
  };
}

type Coordinates = Pick<BranchRow, 'latitude' | 'longitude'>;

/**
 * The coordinates as `numeric(9,6)` stores them. PostgreSQL does the rounding, because it rounds
 * halves away from zero on the decimal value while JavaScript rounds the binary one.
 */
async function toStoredCoordinates(
  tx: Pick<Db, 'execute'>,
  { latitude, longitude }: Coordinates,
): Promise<Coordinates> {
  const [row] = extractRows<{ latitude: string | null; longitude: string | null }>(
    await tx.execute(sql`
      SELECT ${latitude === null ? null : String(latitude)}::numeric(9,6) AS latitude,
             ${longitude === null ? null : String(longitude)}::numeric(9,6) AS longitude
    `),
  );
  if (!row) {
    throw new Error('Failed to round coordinates');
  }
  return {
    latitude: row.latitude === null ? null : Number(row.latitude),
    longitude: row.longitude === null ? null : Number(row.longitude),
  };
}

@Injectable()
export class BranchesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly customersService: CustomersService,
    private readonly catalogService: CatalogService,
    private readonly auditService: AuditService,
    private readonly callerVerification: CallerVerificationService,
  ) {}

  async belongsTo(branchId: number, customerId: number, tx: Db = this.db): Promise<boolean> {
    const [row] = await tx
      .select({ id: branches.id })
      .from(branches)
      .where(and(eq(branches.id, branchId), eq(branches.customer_id, customerId)))
      .limit(1);
    return row !== undefined;
  }

  async allBelongTo(
    branchIds: readonly number[],
    customerId: number,
    tx: Db = this.db,
  ): Promise<boolean> {
    const unique = Array.from(new Set(branchIds));
    if (unique.length === 0) {
      return true;
    }
    const found = await tx
      .select({ id: branches.id })
      .from(branches)
      .where(and(eq(branches.customer_id, customerId), inArray(branches.id, unique)));
    return found.length === unique.length;
  }

  async findSummariesByIds(
    ids: readonly number[],
    tx: Db = this.db,
  ): Promise<Array<{ id: number; name: string; address: string | null }>> {
    const uniqueIds = Array.from(new Set(ids));
    if (uniqueIds.length === 0) {
      return [];
    }
    return tx
      .select({ id: branches.id, name: branches.name, address: branches.address })
      .from(branches)
      .where(inArray(branches.id, uniqueIds))
      .orderBy(asc(branches.id));
  }

  async findDetailsByIds(
    ids: readonly number[],
    tx: Db = this.db,
  ): Promise<Array<{ id: number; name: string; address: string | null; type: BranchType | null }>> {
    const uniqueIds = Array.from(new Set(ids));
    if (uniqueIds.length === 0) {
      return [];
    }
    const rows = await tx
      .select({
        id: branches.id,
        name: branches.name,
        address: branches.address,
        type: branches.type,
      })
      .from(branches)
      .where(inArray(branches.id, uniqueIds))
      .orderBy(asc(branches.id));
    return rows.map((row) => ({
      ...row,
      type: (row.type as BranchType | null) ?? null,
    }));
  }

  async findAllByCustomerIds(
    customerIds: readonly number[],
    tx: Db = this.db,
  ): Promise<
    Array<{
      id: number;
      customer_id: number;
      name: string;
      address: string | null;
      type: BranchType | null;
    }>
  > {
    const uniqueIds = Array.from(new Set(customerIds));
    if (uniqueIds.length === 0) {
      return [];
    }
    const rows = await tx
      .select({
        id: branches.id,
        customer_id: branches.customer_id,
        name: branches.name,
        address: branches.address,
        type: branches.type,
      })
      .from(branches)
      .where(inArray(branches.customer_id, uniqueIds))
      .orderBy(asc(branches.id));
    return rows.map((row) => ({
      ...row,
      type: (row.type as BranchType | null) ?? null,
    }));
  }

  async listByCustomer(customerId: number): Promise<BranchDto[]> {
    return this.db.transaction(
      async (tx) => {
        if (!(await this.customersService.exists(customerId, tx))) {
          throw new ApiError(404, 'NOT_FOUND', 'Customer not found');
        }
        const rows = await tx
          .select()
          .from(branches)
          .where(eq(branches.customer_id, customerId))
          .orderBy(asc(branches.id));
        return rows.map(toBranchDto);
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  async createInTx(
    tx: Db,
    customerId: number,
    input: CreateBranchInput,
    caller: WriteCaller,
    opts?: { customerVerified?: boolean; branchTypeItems?: readonly CatalogItemDto[] },
  ): Promise<BranchDto> {
    if (!opts?.customerVerified && !(await this.customersService.exists(customerId, tx))) {
      throw new ApiError(404, 'NOT_FOUND', 'Customer not found');
    }

    const canonicalType =
      input.type !== null
        ? opts?.branchTypeItems
          ? this.catalogService.assertCodeFromItems(
              opts.branchTypeItems,
              'BRANCH_TYPE',
              input.type,
              {
                field: 'type',
              },
            )
          : await this.catalogService.assertCode('BRANCH_TYPE', input.type, {
              field: 'type',
              tx,
            })
        : null;

    const now = new Date();
    const [created] = await tx
      .insert(branches)
      .values({
        customer_id: customerId,
        name: input.name,
        address: input.address,
        type: canonicalType,
        cit_company: input.cit_company,
        latitude: input.latitude,
        longitude: input.longitude,
        created_at: now,
        created_by: caller.userId,
        updated_at: now,
        updated_by: caller.userId,
      })
      .returning();

    if (!created) {
      throw new Error('Failed to insert branch');
    }

    const diff = auditDiff('branch', created.id, null, { ...created });
    await this.auditService.write(tx, caller.actor, diff);

    return toBranchDto(created);
  }

  async create(
    customerId: number,
    input: CreateBranchInput,
    caller: WriteCaller,
  ): Promise<BranchDto> {
    return this.callerVerification.runAdminTx(this.db, async (tx) => {
      await this.callerVerification.verifyWriterInTx(tx, caller, 'customer.manage');
      return this.createInTx(tx, customerId, input, caller);
    });
  }

  async update(
    customerId: number,
    branchId: number,
    input: UpdateBranchInput,
    caller: WriteCaller,
  ): Promise<BranchDto> {
    return this.callerVerification.runAdminTx(this.db, async (tx) => {
      await this.callerVerification.verifyWriterInTx(tx, caller, 'customer.manage');

      const [existing] = await tx
        .select()
        .from(branches)
        .where(and(eq(branches.id, branchId), eq(branches.customer_id, customerId)))
        .limit(1)
        .for('update');

      if (!existing) {
        throw new ApiError(404, 'NOT_FOUND', 'Branch not found');
      }
      assertBaseVersion('Branch', input.base_version, existing.version);

      const canonicalType =
        input.type !== null
          ? await this.catalogService.assertCode('BRANCH_TYPE', input.type, {
              current: existing.type,
              field: 'type',
              tx,
            })
          : null;

      const { latitude, longitude } = await toStoredCoordinates(tx, input);
      const unchanged =
        existing.name === input.name &&
        existing.address === input.address &&
        existing.type === canonicalType &&
        existing.cit_company === input.cit_company &&
        existing.latitude === latitude &&
        existing.longitude === longitude;

      if (unchanged) {
        return toBranchDto(existing);
      }

      const now = new Date();
      const [updated] = await tx
        .update(branches)
        .set({
          name: input.name,
          address: input.address,
          type: canonicalType,
          cit_company: input.cit_company,
          latitude,
          longitude,
          version: existing.version + 1,
          updated_at: now,
          updated_by: caller.userId,
        })
        .where(eq(branches.id, branchId))
        .returning();

      if (!updated) {
        throw new Error('Failed to update branch');
      }

      const diff = auditDiff('branch', branchId, { ...existing }, { ...updated });
      await this.auditService.write(tx, caller.actor, diff);

      return toBranchDto(updated);
    });
  }
}
