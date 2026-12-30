import { Inject, Injectable } from '@nestjs/common';
import {
  toVnIso,
  type CreateStationInput,
  type StationDto,
  type StationType,
  type UpdateStationInput,
} from '@vpm/shared';
import { asc, eq, inArray, sql } from 'drizzle-orm';
import { ApiError } from '../../common/errors.js';
import { assertBaseVersion } from '../../common/record-version.js';
import type { WriteCaller } from '../../common/request-context.js';
import type { Db } from '../../db/client.js';
import { DB } from '../../db/db.module.js';
import { extractRows } from '../../db/pg-utils.js';
import { auditDiff } from './core/audit-diff.js';
import { AuditService } from './core/audit.service.js';
import { CallerVerificationService } from './core/caller-verification.service.js';
import { PermissionService } from './core/permission.service.js';
import { inScope } from './core/scope.service.js';
import { stations, users } from './schema.js';

interface StationRow {
  id: number;
  parent_id: number | null;
  name: string;
  type: string;
  province: string | null;
  city: string | null;
  active: boolean;
  version: number;
  created_at: Date | string;
  updated_at: Date | string;
}

function toStationDto(row: StationRow): StationDto {
  const type: StationType = row.type === 'BRANCH' ? 'BRANCH' : 'OPT';
  const createdAt = row.created_at instanceof Date ? row.created_at : new Date(row.created_at);
  const updatedAt = row.updated_at instanceof Date ? row.updated_at : new Date(row.updated_at);
  return {
    id: Number(row.id),
    parent_id: row.parent_id === null ? null : Number(row.parent_id),
    name: row.name,
    type,
    province: row.province,
    city: row.city,
    active: Boolean(row.active),
    version: Number(row.version),
    created_at: toVnIso(createdAt),
    updated_at: toVnIso(updatedAt),
  };
}

@Injectable()
export class StationsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly auditService: AuditService,
    private readonly permissionService: PermissionService,
    private readonly callerVerification: CallerVerificationService,
  ) {}

  async listForUser(userId: number): Promise<StationDto[]> {
    const isInternal = await this.permissionService.isInternalUser(userId);
    if (!isInternal) {
      throw new ApiError(403, 'FORBIDDEN', 'Only internal users can list stations');
    }

    const [user] = await this.db
      .select({ all_stations: users.all_stations })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    if (!user) {
      throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    }

    if (user.all_stations) {
      const rows = await this.db.select().from(stations).orderBy(asc(stations.id));
      return rows.map(toStationDto);
    }

    const res = await this.db.execute<StationRow & Record<string, unknown>>(sql`
      WITH RECURSIVE scoped_stations AS (
        SELECT us.station_id AS id
        FROM "user_station" us
        INNER JOIN "station" s ON s.id = us.station_id
        WHERE us.user_id = ${userId}
        UNION
        SELECT child.id
        FROM "station" child
        INNER JOIN scoped_stations parent ON child.parent_id = parent.id
      )
      SELECT s.id, s.parent_id, s.name, s.type, s.province, s.city, s.active, s.version, s.created_at, s.updated_at
      FROM "station" s
      INNER JOIN scoped_stations ss ON ss.id = s.id
      ORDER BY s.id ASC
    `);

    return extractRows<StationRow & Record<string, unknown>>(res).map(toStationDto);
  }

  async create(input: CreateStationInput, caller: WriteCaller): Promise<StationDto> {
    const name = input.name.normalize('NFC').trim();
    const province = input.province !== null ? input.province.normalize('NFC').trim() : null;
    const city = input.city !== null ? input.city.normalize('NFC').trim() : null;

    return this.callerVerification.runAdminTx(this.db, async (tx) => {
      // Acquires global RBAC_ADMIN advisory lock, then verifies caller auth/permissions/scope.
      const { callerScope } = await this.callerVerification.verifyInTx(tx, caller, [
        'station.manage',
      ]);

      if (input.parent_id === null) {
        if (!callerScope.allStations) {
          throw new ApiError(
            403,
            'FORBIDDEN',
            'Cannot create root station without all-station scope',
          );
        }
      } else {
        const [parent] = await tx
          .select({ id: stations.id })
          .from(stations)
          .where(eq(stations.id, input.parent_id))
          .limit(1);

        if (!parent || !inScope(callerScope, parent.id)) {
          throw new ApiError(404, 'NOT_FOUND', 'Parent station not found');
        }
      }

      await this.callerVerification.lockStationTree(tx);
      const now = new Date();
      const [created] = await tx
        .insert(stations)
        .values({
          parent_id: input.parent_id,
          name,
          type: input.type,
          province,
          city,
          active: input.active,
          created_at: now,
          created_by: caller.userId,
          updated_at: now,
          updated_by: caller.userId,
        })
        .returning();

      if (!created) {
        throw new Error('Failed to create station');
      }

      const diff = auditDiff('station', created.id, null, { ...created });
      await this.auditService.write(tx, caller.actor, diff);

      return toStationDto(created);
    });
  }

  async update(id: number, input: UpdateStationInput, caller: WriteCaller): Promise<StationDto> {
    const name = input.name.normalize('NFC').trim();
    const province = input.province !== null ? input.province.normalize('NFC').trim() : null;
    const city = input.city !== null ? input.city.normalize('NFC').trim() : null;

    return this.callerVerification.runAdminTx(this.db, async (tx) => {
      // Acquires global RBAC_ADMIN advisory lock, then verifies caller auth/permissions/scope.
      const { callerScope } = await this.callerVerification.verifyInTx(tx, caller, [
        'station.manage',
      ]);

      const [existing] = await tx.select().from(stations).where(eq(stations.id, id)).limit(1);
      if (!existing || !inScope(callerScope, existing.id)) {
        throw new ApiError(404, 'NOT_FOUND', 'Station not found');
      }

      assertBaseVersion('Station', input.base_version, existing.version);

      const parentChanged = input.parent_id !== existing.parent_id;

      // A11: Only check parent scope & hierarchy rules when parent_id actually changes, so a
      // narrow-scope manager can still update name/type/status of their own root-of-scope station.
      if (parentChanged) {
        if (input.parent_id !== null) {
          if (input.parent_id === id) {
            throw new ApiError(422, 'STATION_CYCLE', 'Station cannot be its own parent');
          }

          const [parent] = await tx
            .select({ id: stations.id })
            .from(stations)
            .where(eq(stations.id, input.parent_id))
            .limit(1);

          if (!parent || !inScope(callerScope, parent.id)) {
            throw new ApiError(404, 'NOT_FOUND', 'Parent station not found');
          }

          // Walk ancestors starting from the proposed parent; if `id` is encountered, assigning
          // `id.parent_id = input.parent_id` would form a cycle.
          const cycleRes = await tx.execute<{ found: number }>(sql`
            WITH RECURSIVE ancestors AS (
              SELECT id, parent_id
              FROM "station"
              WHERE id = ${input.parent_id}
              UNION
              SELECT s.id, s.parent_id
              FROM "station" s
              INNER JOIN ancestors a ON s.id = a.parent_id
            )
            SELECT 1 AS found FROM ancestors WHERE id = ${id} LIMIT 1
          `);

          if (extractRows<{ found: number }>(cycleRes).length > 0) {
            throw new ApiError(
              422,
              'STATION_CYCLE',
              'Setting this parent would create a cycle in the station hierarchy',
            );
          }
        } else if (!callerScope.allStations) {
          throw new ApiError(
            403,
            'FORBIDDEN',
            'Cannot move station to root without all-station scope',
          );
        }
      }

      const unchanged =
        existing.parent_id === input.parent_id &&
        existing.name === name &&
        existing.type === input.type &&
        existing.province === province &&
        existing.city === city &&
        existing.active === input.active;

      if (unchanged) {
        return toStationDto(existing);
      }

      if (parentChanged) {
        await this.callerVerification.lockStationTree(tx);
      }
      const now = new Date();
      const [updated] = await tx
        .update(stations)
        .set({
          parent_id: input.parent_id,
          name,
          type: input.type,
          province,
          city,
          active: input.active,
          version: sql`${stations.version} + 1`,
          updated_at: now,
          updated_by: caller.userId,
        })
        .where(eq(stations.id, id))
        .returning();

      if (!updated) {
        throw new Error('Failed to update station');
      }

      const diff = auditDiff('station', id, { ...existing }, { ...updated });
      await this.auditService.write(tx, caller.actor, diff);

      return toStationDto(updated);
    });
  }

  async ancestorIds(stationId: number, tx: Db = this.db): Promise<number[]> {
    const res = await tx.execute<{ id: number }>(sql`
      WITH RECURSIVE ancestors AS (
        SELECT parent.id, parent.parent_id, 1 AS depth, ARRAY[child.id, parent.id] AS visited
        FROM "station" child
        INNER JOIN "station" parent ON parent.id = child.parent_id
        WHERE child.id = ${stationId}
          AND parent.id <> child.id
        UNION ALL
        SELECT parent.id, parent.parent_id, a.depth + 1 AS depth, a.visited || parent.id AS visited
        FROM ancestors a
        INNER JOIN "station" parent ON parent.id = a.parent_id
        WHERE a.depth < 50
          AND NOT (parent.id = ANY(a.visited))
      )
      SELECT id FROM ancestors ORDER BY depth ASC
    `);

    return extractRows<{ id: number | string }>(res).map((row) => Number(row.id));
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
      .select({ id: stations.id, name: stations.name })
      .from(stations)
      .where(inArray(stations.id, uniqueIds))
      .orderBy(asc(stations.id));
  }
}
