import { Injectable } from '@nestjs/common';
import type { EmailEquipmentDto } from '@vpm/shared';
import { asc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Db } from '../../db/client.js';
import { ScopeService } from '../m1-platform/core/scope.service.js';
import { equipment } from './schema.js';

/** Has its own name, so that `equipmentId` may come from a query that already reads `equipment`. */
const scoped = alias(equipment, 'scoped_equipment');

@Injectable()
export class EquipmentScopeService {
  constructor(private readonly scopeService: ScopeService) {}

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

  /** Null when the device does not exist. Does not check the scope of the reader. */
  async customerIdOf(id: number, tx: Db): Promise<number | null> {
    const [row] = await tx
      .select({ customer_id: equipment.customer_id })
      .from(equipment)
      .where(eq(equipment.id, id))
      .limit(1);
    return row?.customer_id ?? null;
  }

  /** With the station where each device is now. Does not check the scope of the reader. */
  async findSummariesByIds(ids: readonly number[], tx: Db): Promise<EmailEquipmentDto[]> {
    const uniqueIds = Array.from(new Set(ids));
    if (uniqueIds.length === 0) {
      return [];
    }
    const rows = await tx
      .select({
        id: equipment.id,
        serial_no: equipment.serial_no,
        terminal_no: equipment.terminal_no,
        equipment_type: equipment.equipment_type,
        station_id: equipment.station_id,
      })
      .from(equipment)
      .where(inArray(equipment.id, uniqueIds))
      .orderBy(asc(equipment.id));
    // `StationsService` is in `M1Module`, which imports the module of this service.
    const stations = await this.scopeService.listAllStationSummaries(tx);
    const stationById = new Map(stations.map((station) => [station.id, station]));
    return rows.map(({ station_id: stationId, ...row }) => {
      const station = stationById.get(stationId);
      if (!station) {
        throw new Error(`Station ${stationId} not found`);
      }
      return { ...row, station };
    });
  }
}
