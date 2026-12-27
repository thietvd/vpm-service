import { Injectable } from '@nestjs/common';
import type { EmailEquipmentDto } from '@vpm/shared';
import { and, asc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Db } from '../../db/client.js';
import { ScopeService, type UserScope } from '../m1-platform/core/scope.service.js';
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

  /**
   * Locks a device of this customer in `scope`, so that neither its station nor its customer changes
   * before `tx` ends. Null for any other device, which is not locked and not waited for: a wait or a
   * timeout would tell the caller that it exists.
   *
   * The caller has to check the scope again: it may have changed during the wait.
   *
   * M5 calls this while it holds the lock of the customer (`M5_EMAIL_CUSTOMER_NS`). M3 never takes
   * that lock, so there is no deadlock through it. The two still wait for each other on the device.
   */
  async lockPlacement(
    id: number,
    customerId: number,
    scope: Pick<UserScope, 'allStations' | 'stationIds'>,
    tx: Db,
  ): Promise<{ station_id: number } | null> {
    if (!scope.allStations && scope.stationIds.length === 0) {
      return null;
    }
    const [row] = await tx
      .select({ station_id: equipment.station_id })
      .from(equipment)
      .where(
        and(
          eq(equipment.id, id),
          eq(equipment.customer_id, customerId),
          scope.allStations ? undefined : inArray(equipment.station_id, scope.stationIds),
        ),
      )
      .for('share');
    return row ?? null;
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
