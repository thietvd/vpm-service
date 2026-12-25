import { Inject, Injectable } from '@nestjs/common';
import {
  CATALOG_GROUPS,
  isCatalogGroup,
  toVnIso,
  type CatalogGroup,
  type CatalogItemDto,
  type UpsertCatalogInput,
} from '@vpm/shared';
import { and, asc, eq, sql } from 'drizzle-orm';
import { ApiError } from '../../../common/errors.js';
import type { WriteCaller } from '../../../common/request-context.js';
import type { Db } from '../../../db/client.js';
import { DB } from '../../../db/db.module.js';
import { getPgError } from '../../../db/pg-utils.js';
import { catalogs } from '../schema.js';
import { auditDiff, type AuditRow } from './audit-diff.js';
import { AuditService } from './audit.service.js';
import { CallerVerificationService } from './caller-verification.service.js';

type CatalogRow = typeof catalogs.$inferSelect;

function toCatalogItemDto(row: CatalogRow): CatalogItemDto {
  return {
    id: row.id,
    group: row.group as CatalogGroup,
    code: row.code,
    parent_code: row.parent_code,
    label_vi: row.label_vi,
    label_en: row.label_en,
    sort: row.sort,
    active: row.active,
    created_at: toVnIso(row.created_at),
    updated_at: toVnIso(row.updated_at),
  };
}

@Injectable()
export class CatalogService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly auditService: AuditService,
    private readonly callerVerification: CallerVerificationService,
  ) {}

  assertCodeFromItems(
    items: readonly CatalogItemDto[],
    group: CatalogGroup,
    code: string,
    opts?: { current?: string | null; field?: string },
  ): string {
    const normalized = code.normalize('NFC').trim();
    const lower = normalized.toLowerCase();
    const details = opts?.field !== undefined ? { field: opts.field } : undefined;

    const row = items.find((item) => item.code.toLowerCase() === lower);
    if (!row) {
      throw new ApiError(422, 'CATALOG_CODE_UNKNOWN', `Unknown catalog code in ${group}`, details);
    }

    if (!row.active) {
      const currentNormalized = opts?.current?.normalize('NFC').trim().toLowerCase();
      if (currentNormalized !== row.code.toLowerCase()) {
        throw new ApiError(
          422,
          'CATALOG_CODE_INACTIVE',
          `Catalog code is inactive in ${group}`,
          details,
        );
      }
    }

    return row.code;
  }

  async assertCode(
    group: CatalogGroup,
    code: string,
    opts?: { current?: string | null; field?: string; tx?: Db },
  ): Promise<string> {
    const db = opts?.tx ?? this.db;
    const normalized = code.normalize('NFC').trim();
    const details = opts?.field !== undefined ? { field: opts.field } : undefined;

    const [row] = await db
      .select({ code: catalogs.code, active: catalogs.active })
      .from(catalogs)
      .where(and(eq(catalogs.group, group), sql`lower(${catalogs.code}) = lower(${normalized})`))
      .limit(1);

    if (!row) {
      throw new ApiError(422, 'CATALOG_CODE_UNKNOWN', `Unknown catalog code in ${group}`, details);
    }

    if (!row.active) {
      const currentNormalized = opts?.current?.normalize('NFC').trim().toLowerCase();
      if (currentNormalized !== row.code.toLowerCase()) {
        throw new ApiError(
          422,
          'CATALOG_CODE_INACTIVE',
          `Catalog code is inactive in ${group}`,
          details,
        );
      }
    }

    return row.code;
  }

  async listInTx(tx: Db, rawGroup: string, includeInactive: boolean): Promise<CatalogItemDto[]> {
    if (!isCatalogGroup(rawGroup)) {
      throw new ApiError(404, 'NOT_FOUND', 'Catalog group not found');
    }

    const whereClause = includeInactive
      ? eq(catalogs.group, rawGroup)
      : and(eq(catalogs.group, rawGroup), eq(catalogs.active, true));

    const rows = await tx
      .select()
      .from(catalogs)
      .where(whereClause)
      .orderBy(asc(catalogs.sort), asc(catalogs.id));

    return rows.map(toCatalogItemDto);
  }

  async list(rawGroup: string, includeInactive: boolean): Promise<CatalogItemDto[]> {
    return this.listInTx(this.db, rawGroup, includeInactive);
  }

  async upsertGroup(
    rawGroup: string,
    input: UpsertCatalogInput,
    caller: WriteCaller,
  ): Promise<CatalogItemDto[]> {
    if (!isCatalogGroup(rawGroup)) {
      throw new ApiError(404, 'NOT_FOUND', 'Catalog group not found');
    }
    const group: CatalogGroup = rawGroup;
    const groupConfig = CATALOG_GROUPS[group];
    const { extensible } = groupConfig;
    const parentGroup: CatalogGroup | undefined =
      'parentGroup' in groupConfig ? groupConfig.parentGroup : undefined;

    // Check case-insensitive duplicate codes within the same request payload first.
    const seenLower = new Set<string>();
    const normalizedItems = input.items.map((item) => {
      const code = item.code.normalize('NFC').trim();
      const lower = code.toLowerCase();
      if (seenLower.has(lower)) {
        throw new ApiError(409, 'CONFLICT', 'Duplicate catalog code in request', { field: 'code' });
      }
      seenLower.add(lower);
      return {
        code,
        lower,
        parent_code: item.parent_code !== null ? item.parent_code.normalize('NFC').trim() : null,
        label_vi: item.label_vi.normalize('NFC').trim(),
        label_en: item.label_en.normalize('NFC').trim(),
        sort: item.sort,
        active: item.active,
      };
    });

    return this.callerVerification.runAdminTx(this.db, async (tx) => {
      await this.callerVerification.verifyWriterInTx(tx, caller, 'catalog.manage');

      let activeParentByLower: Map<string, string> | null = null;
      if (parentGroup !== undefined) {
        const parentRows = await tx
          .select({ code: catalogs.code })
          .from(catalogs)
          .where(and(eq(catalogs.group, parentGroup), eq(catalogs.active, true)));
        activeParentByLower = new Map(parentRows.map((row) => [row.code.toLowerCase(), row.code]));
      }

      const existingRows = await tx
        .select()
        .from(catalogs)
        .where(eq(catalogs.group, group))
        .orderBy(asc(catalogs.id))
        .for('update');

      const byExact = new Map<string, CatalogRow>();
      const byLower = new Map<string, CatalogRow>();
      for (const row of existingRows) {
        byExact.set(row.code, row);
        byLower.set(row.code.toLowerCase(), row);
      }

      const now = new Date();
      const auditRows: AuditRow[] = [];
      const itemsToUpdate: Array<{
        exactMatch: CatalogRow;
        item: (typeof normalizedItems)[number];
        resolvedParentCode: string | null;
      }> = [];
      const itemsToInsert: Array<{
        item: (typeof normalizedItems)[number];
        resolvedParentCode: string | null;
      }> = [];

      for (const item of normalizedItems) {
        let resolvedParentCode = item.parent_code;
        if (activeParentByLower !== null && resolvedParentCode !== null) {
          const canonicalParent = activeParentByLower.get(resolvedParentCode.toLowerCase());
          if (canonicalParent === undefined) {
            throw new ApiError(
              422,
              'CATALOG_PARENT_INVALID',
              `Parent catalog code is invalid or inactive in ${parentGroup}`,
              { field: 'parent_code' },
            );
          }
          resolvedParentCode = canonicalParent;
        }

        const exactMatch = byExact.get(item.code);
        if (exactMatch) {
          itemsToUpdate.push({ exactMatch, item, resolvedParentCode });
          continue;
        }

        // Same code with different casing -> case-insensitive uniqueness conflict (409).
        if (byLower.has(item.lower)) {
          throw new ApiError(409, 'CONFLICT', 'Catalog code already exists (case-insensitive)', {
            field: 'code',
          });
        }

        if (!extensible) {
          throw new ApiError(
            422,
            'CATALOG_NOT_EXTENSIBLE',
            `Catalog group ${group} does not allow adding new codes`,
          );
        }

        itemsToInsert.push({ item, resolvedParentCode });
      }

      for (const { exactMatch, item, resolvedParentCode } of itemsToUpdate) {
        const unchanged =
          exactMatch.parent_code === resolvedParentCode &&
          exactMatch.label_vi === item.label_vi &&
          exactMatch.label_en === item.label_en &&
          exactMatch.sort === item.sort &&
          exactMatch.active === item.active;

        if (!unchanged) {
          const [updated] = await tx
            .update(catalogs)
            .set({
              parent_code: resolvedParentCode,
              label_vi: item.label_vi,
              label_en: item.label_en,
              sort: item.sort,
              active: item.active,
              updated_at: now,
              updated_by: caller.userId,
            })
            .where(eq(catalogs.id, exactMatch.id))
            .returning();

          if (!updated) {
            throw new Error('Failed to update catalog item');
          }

          auditRows.push(...auditDiff('catalog', exactMatch.id, { ...exactMatch }, { ...updated }));
        }
      }

      // Insert new codes in ascending ASCII order of normalized `lower` to prevent deadlocks
      // on the (group, lower(code)) unique index when concurrent writes hit an empty group.
      itemsToInsert.sort((a, b) =>
        a.item.lower < b.item.lower ? -1 : a.item.lower > b.item.lower ? 1 : 0,
      );

      for (const { item, resolvedParentCode } of itemsToInsert) {
        let created: CatalogRow | undefined;
        try {
          [created] = await tx
            .insert(catalogs)
            .values({
              group,
              code: item.code,
              parent_code: resolvedParentCode,
              label_vi: item.label_vi,
              label_en: item.label_en,
              sort: item.sort,
              active: item.active,
              created_at: now,
              created_by: caller.userId,
              updated_at: now,
              updated_by: caller.userId,
            })
            .returning();
        } catch (err: unknown) {
          const pgErr = getPgError(err);
          if (pgErr?.code === '23505') {
            throw new ApiError(409, 'CONFLICT', 'Catalog code already exists', { field: 'code' });
          }
          throw err;
        }

        if (!created) {
          throw new Error('Failed to insert catalog item');
        }

        byExact.set(created.code, created);
        byLower.set(created.code.toLowerCase(), created);
        auditRows.push(...auditDiff('catalog', created.id, null, { ...created }));
      }

      await this.auditService.write(tx, caller.actor, auditRows);

      const finalRows = await tx
        .select()
        .from(catalogs)
        .where(eq(catalogs.group, group))
        .orderBy(asc(catalogs.sort), asc(catalogs.id));

      return finalRows.map(toCatalogItemDto);
    });
  }
}
