import { Inject, Injectable } from '@nestjs/common';
import {
  toVnIso,
  type CreateSlaLevelInput,
  type SlaCommitmentDto,
  type SlaLevelDto,
  type UpdateSlaLevelInput,
} from '@vpm/shared';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { ApiError } from '../../common/errors.js';
import type { WriteCaller } from '../../common/request-context.js';
import type { Db } from '../../db/client.js';
import { DB } from '../../db/db.module.js';
import { extractRows, getPgError } from '../../db/pg-utils.js';
import { auditDiff } from '../m1-platform/core/audit-diff.js';
import { AuditService } from '../m1-platform/core/audit.service.js';
import { CallerVerificationService } from '../m1-platform/core/caller-verification.service.js';
import { slaCommitments, slaLevels } from './schema.js';

type SlaLevelRow = typeof slaLevels.$inferSelect;
type SlaCommitmentRow = typeof slaCommitments.$inferSelect;

interface RawCommitmentRow {
  id: number | string;
  sla_level_id: number | string;
  with_part: boolean;
  response_hours: number | string;
  handling_hours: number | string;
  tat_hours: number | string;
  early_arrival_warn_minutes: number | string | null;
  version: number | string;
  created_at: Date | string;
  updated_at: Date | string;
}

function toDate(v: Date | string): Date {
  return v instanceof Date ? v : new Date(v);
}

function toCommitmentDto(row: SlaCommitmentRow | RawCommitmentRow): SlaCommitmentDto {
  return {
    id: Number(row.id),
    sla_level_id: Number(row.sla_level_id),
    with_part: Boolean(row.with_part),
    response_hours: Number(row.response_hours),
    handling_hours: Number(row.handling_hours),
    tat_hours: Number(row.tat_hours),
    early_arrival_warn_minutes:
      row.early_arrival_warn_minutes === null ? null : Number(row.early_arrival_warn_minutes),
    version: Number(row.version),
    created_at: toVnIso(toDate(row.created_at)),
    updated_at: toVnIso(toDate(row.updated_at)),
  };
}

function toCommitmentAudit(row: SlaCommitmentRow): Record<string, unknown> {
  return {
    sla_level_id: row.sla_level_id,
    with_part: row.with_part,
    response_hours: Number(row.response_hours),
    handling_hours: Number(row.handling_hours),
    tat_hours: Number(row.tat_hours),
    early_arrival_warn_minutes: row.early_arrival_warn_minutes,
    version: row.version,
  };
}

function toLevelDto(
  level: SlaLevelRow,
  withoutPart: SlaCommitmentDto | null,
  withPart: SlaCommitmentDto | null,
): SlaLevelDto {
  return {
    id: level.id,
    name: level.name,
    active: level.active,
    commitments: {
      without_part: withoutPart,
      with_part: withPart,
    },
    created_at: toVnIso(level.created_at),
    updated_at: toVnIso(level.updated_at),
  };
}

function isUniqueViolation(err: unknown, constraint?: string): boolean {
  const pgErr = getPgError(err);
  if (pgErr?.code !== '23505') {
    return false;
  }
  if (constraint !== undefined) {
    return pgErr.constraint === constraint;
  }
  return true;
}

@Injectable()
export class SlaLevelsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly auditService: AuditService,
    private readonly callerVerification: CallerVerificationService,
  ) {}

  async findById(
    levelId: number,
    tx: Db = this.db,
  ): Promise<{ id: number; name: string; active: boolean } | null> {
    const [row] = await tx
      .select({
        id: slaLevels.id,
        name: slaLevels.name,
        active: slaLevels.active,
      })
      .from(slaLevels)
      .where(eq(slaLevels.id, levelId))
      .limit(1);
    return row ?? null;
  }

  async findSummariesByIds(
    ids: readonly number[],
    tx: Db = this.db,
  ): Promise<Array<{ id: number; name: string; active: boolean }>> {
    const uniqueIds = Array.from(new Set(ids));
    if (uniqueIds.length === 0) {
      return [];
    }
    return tx
      .select({ id: slaLevels.id, name: slaLevels.name, active: slaLevels.active })
      .from(slaLevels)
      .where(inArray(slaLevels.id, uniqueIds))
      .orderBy(asc(slaLevels.id));
  }

  async findAllSummaries(
    tx: Db = this.db,
  ): Promise<Array<{ id: number; name: string; active: boolean }>> {
    return tx
      .select({ id: slaLevels.id, name: slaLevels.name, active: slaLevels.active })
      .from(slaLevels)
      .orderBy(asc(slaLevels.id));
  }

  async currentCommitment(
    levelId: number,
    withPart: boolean,
    tx: Db = this.db,
  ): Promise<SlaCommitmentDto | null> {
    const [row] = await tx
      .select()
      .from(slaCommitments)
      .where(and(eq(slaCommitments.sla_level_id, levelId), eq(slaCommitments.with_part, withPart)))
      .orderBy(desc(slaCommitments.version))
      .limit(1);
    return row ? toCommitmentDto(row) : null;
  }

  async list(): Promise<SlaLevelDto[]> {
    return this.db.transaction(
      async (tx) => {
        const levels = await tx.select().from(slaLevels).orderBy(asc(slaLevels.id));
        if (levels.length === 0) {
          return [];
        }

        const latestRes = await tx.execute<RawCommitmentRow & Record<string, unknown>>(sql`
          SELECT DISTINCT ON ("sla_level_id", "with_part")
            "id",
            "sla_level_id",
            "with_part",
            "response_hours",
            "handling_hours",
            "tat_hours",
            "early_arrival_warn_minutes",
            "version",
            "created_at",
            "updated_at"
          FROM "sla_commitment"
          ORDER BY "sla_level_id" ASC, "with_part" ASC, "version" DESC
        `);

        const byKey = new Map<string, SlaCommitmentDto>();
        for (const row of extractRows<RawCommitmentRow & Record<string, unknown>>(latestRes)) {
          const dto = toCommitmentDto(row);
          byKey.set(`${dto.sla_level_id}:${dto.with_part ? '1' : '0'}`, dto);
        }

        return levels.map((lvl) =>
          toLevelDto(lvl, byKey.get(`${lvl.id}:0`) ?? null, byKey.get(`${lvl.id}:1`) ?? null),
        );
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  async create(input: CreateSlaLevelInput, caller: WriteCaller): Promise<SlaLevelDto> {
    return this.callerVerification.runAdminTx(this.db, async (tx) => {
      await this.callerVerification.verifyWriterInTx(tx, caller, 'sla.manage');

      const now = new Date();
      let created: SlaLevelRow | undefined;
      try {
        [created] = await tx
          .insert(slaLevels)
          .values({
            name: input.name,
            active: input.active,
            created_at: now,
            created_by: caller.userId,
            updated_at: now,
            updated_by: caller.userId,
          })
          .returning();
      } catch (err) {
        if (isUniqueViolation(err, 'sla_level_name_lower_idx')) {
          throw new ApiError(409, 'CONFLICT', 'SLA level name already exists', { field: 'name' });
        }
        throw err;
      }

      if (!created) {
        throw new Error('Failed to create SLA level');
      }

      const diff = auditDiff('sla_level', created.id, null, { ...created });
      await this.auditService.write(tx, caller.actor, diff);

      return toLevelDto(created, null, null);
    });
  }

  async update(id: number, input: UpdateSlaLevelInput, caller: WriteCaller): Promise<SlaLevelDto> {
    return this.callerVerification.runAdminTx(this.db, async (tx) => {
      await this.callerVerification.verifyWriterInTx(tx, caller, 'sla.manage');

      // Lock parent sla_level row to serialize concurrent commitment & metadata updates.
      const [existing] = await tx
        .select()
        .from(slaLevels)
        .where(eq(slaLevels.id, id))
        .limit(1)
        .for('update');

      if (!existing) {
        throw new ApiError(404, 'NOT_FOUND', 'SLA level not found');
      }

      const now = new Date();
      let currentLevel = existing;

      const nextName = input.name !== undefined ? input.name : existing.name;
      const nextActive = input.active !== undefined ? input.active : existing.active;

      if (nextName !== existing.name || nextActive !== existing.active) {
        let updated: SlaLevelRow | undefined;
        try {
          [updated] = await tx
            .update(slaLevels)
            .set({
              name: nextName,
              active: nextActive,
              updated_at: now,
              updated_by: caller.userId,
            })
            .where(eq(slaLevels.id, id))
            .returning();
        } catch (err) {
          if (isUniqueViolation(err, 'sla_level_name_lower_idx')) {
            throw new ApiError(409, 'CONFLICT', 'SLA level name already exists', { field: 'name' });
          }
          throw err;
        }

        if (!updated) {
          throw new Error('Failed to update SLA level');
        }

        const diff = auditDiff('sla_level', id, { ...existing }, { ...updated });
        await this.auditService.write(tx, caller.actor, diff);
        currentLevel = updated;
      }

      if (input.commitments !== undefined) {
        for (const item of input.commitments) {
          const [latest] = await tx
            .select()
            .from(slaCommitments)
            .where(
              and(
                eq(slaCommitments.sla_level_id, id),
                eq(slaCommitments.with_part, item.with_part),
              ),
            )
            .orderBy(desc(slaCommitments.version))
            .limit(1);

          const latestVersion = latest ? latest.version : null;
          if (item.base_version !== latestVersion) {
            throw new ApiError(
              409,
              'STALE_VERSION',
              'SLA commitment version does not match latest version',
              { current_version: latestVersion },
            );
          }

          if (
            latest &&
            Number(latest.response_hours) === item.response_hours &&
            Number(latest.handling_hours) === item.handling_hours &&
            Number(latest.tat_hours) === item.tat_hours &&
            latest.early_arrival_warn_minutes === item.early_arrival_warn_minutes
          ) {
            continue;
          }

          const nextVersion = (latestVersion ?? 0) + 1;
          let inserted: SlaCommitmentRow | undefined;
          try {
            [inserted] = await tx
              .insert(slaCommitments)
              .values({
                sla_level_id: id,
                with_part: item.with_part,
                response_hours: item.response_hours,
                handling_hours: item.handling_hours,
                tat_hours: item.tat_hours,
                early_arrival_warn_minutes: item.early_arrival_warn_minutes,
                version: nextVersion,
                created_at: now,
                created_by: caller.userId,
                updated_at: now,
                updated_by: caller.userId,
              })
              .returning();
          } catch (err) {
            if (isUniqueViolation(err, 'sla_commitment_level_with_part_version_unique')) {
              throw new ApiError(409, 'STALE_VERSION', 'SLA commitment was modified concurrently');
            }
            throw err;
          }

          if (!inserted) {
            throw new Error('Failed to insert SLA commitment');
          }

          const diff = auditDiff(
            'sla_commitment',
            inserted.id,
            latest ? toCommitmentAudit(latest) : null,
            toCommitmentAudit(inserted),
          );
          await this.auditService.write(tx, caller.actor, diff);
          await this.auditService.write(tx, caller.actor, diff);
        }
      }

      const withoutPart = await this.currentCommitment(id, false, tx);
      const withPart = await this.currentCommitment(id, true, tx);

      return toLevelDto(currentLevel, withoutPart, withPart);
    });
  }
}
