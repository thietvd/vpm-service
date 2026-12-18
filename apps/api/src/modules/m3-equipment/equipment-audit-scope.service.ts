import { Injectable } from '@nestjs/common';
import { notInArray, sql, type AnyColumn, type SQL } from 'drizzle-orm';
import type { UserScope } from '../m1-platform/core/scope.service.js';
import { equipment } from './schema.js';

export const EQUIPMENT_AUDIT_ENTITIES = [
  'equipment',
  'equipment_module',
  'equipment_contact',
] as const;

@Injectable()
export class EquipmentAuditScopeService {
  buildAuditScopeCondition(
    scope: Pick<UserScope, 'allStations' | 'stationIds'>,
    columns: { entity: AnyColumn; entityId: AnyColumn },
  ): SQL | undefined {
    if (scope.allStations) {
      return undefined;
    }

    const nonEquipmentCondition = notInArray(columns.entity, [...EQUIPMENT_AUDIT_ENTITIES]);
    const uniqueStationIds = Array.from(new Set(scope.stationIds));
    if (uniqueStationIds.length === 0) {
      return nonEquipmentCondition;
    }

    const stationIdList = sql.join(
      uniqueStationIds.map((id) => sql`${id}`),
      sql`, `,
    );

    return sql`(${nonEquipmentCondition} OR EXISTS (SELECT 1 FROM ${equipment} WHERE ${equipment.id}::text = ${columns.entityId} AND ${equipment.station_id} IN (${stationIdList})))`;
  }
}
