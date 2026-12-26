import { Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { equipment } from './schema.js';

/** Has its own name, so that `equipmentId` may come from a query that already reads `equipment`. */
const scoped = alias(equipment, 'scoped_equipment');

@Injectable()
export class EquipmentScopeService {
  /** Condition: the device `equipmentId` is now at one of the stations. No station: always false. */
  inStations(equipmentId: SQL, stationIds: readonly number[]): SQL {
    const uniqueStationIds = Array.from(new Set(stationIds));
    if (uniqueStationIds.length === 0) {
      return sql`false`;
    }
    const stationIdList = sql.join(
      uniqueStationIds.map((id) => sql`${id}`),
      sql`, `,
    );
    return sql`EXISTS (SELECT 1 FROM ${equipment} ${scoped} WHERE ${scoped.id} = ${equipmentId} AND ${scoped.station_id} IN (${stationIdList}))`;
  }
}
