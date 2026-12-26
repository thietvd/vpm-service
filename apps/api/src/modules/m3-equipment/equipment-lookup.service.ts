import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  isInUseStatus,
  LOOKUP_MAX_ITEMS,
  normalizeText,
  type EquipmentLookupResponse,
  type EquipmentLookupResult,
  type EquipmentNoType,
} from '@vpm/shared';
import { and, asc, eq, inArray, type SQL } from 'drizzle-orm';
import { ApiError } from '../../common/errors.js';
import type { Db } from '../../db/client.js';
import { DB } from '../../db/db.module.js';
import type { UserScope } from '../m1-platform/core/scope.service.js';
import { StationsService } from '../m1-platform/stations.service.js';
import { BranchesService } from '../m2-customers/branches.service.js';
import { CustomersService } from '../m2-customers/customers.service.js';
import { SlaLevelsService } from '../m4-sla-config/sla-levels.service.js';
import { toLookupItem } from './equipment-dto.js';
import { equipment } from './schema.js';

export const EQUIPMENT_LOOKUP_MAX_ITEMS = Symbol('EQUIPMENT_LOOKUP_MAX_ITEMS');

@Injectable()
export class EquipmentLookupService {
  private readonly maxItems: number;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly customersService: CustomersService,
    private readonly branchesService: BranchesService,
    private readonly stationsService: StationsService,
    private readonly slaLevelsService: SlaLevelsService,
    @Optional() @Inject(EQUIPMENT_LOOKUP_MAX_ITEMS) maxItems: number = LOOKUP_MAX_ITEMS,
  ) {
    const safe = Number.isInteger(maxItems) && maxItems >= 1 ? maxItems : LOOKUP_MAX_ITEMS;
    this.maxItems = Math.min(safe, LOOKUP_MAX_ITEMS);
  }

  async lookup(
    noType: EquipmentNoType,
    code: string,
    scope?: UserScope,
    tx?: Db,
  ): Promise<EquipmentLookupResponse> {
    if (noType !== 1 && noType !== 2) {
      throw new ApiError(400, 'VALIDATION_FAILED', 'no_type must be 1 (S/N) or 2 (Terminal No.)');
    }

    const normalized = normalizeText(code);
    if (normalized === null) {
      return { result: 'KHONG_TIM_THAY', items: [] };
    }

    if (scope !== undefined && !scope.allStations && scope.stationIds.length === 0) {
      return { result: 'KHONG_TIM_THAY', items: [] };
    }

    const run = async (dbTx: Db): Promise<EquipmentLookupResponse> => {
      const limit = this.maxItems;
      const conditions: SQL[] = [
        noType === 1 ? eq(equipment.serial_no, normalized) : eq(equipment.terminal_no, normalized),
      ];

      if (scope !== undefined && !scope.allStations) {
        conditions.push(inArray(equipment.station_id, scope.stationIds));
      }

      // Fetch limit + 1 rows sorted by serial_no so we cap returned items at maxItems (<= 50)
      // without loading an unbounded result set.
      const rows = await dbTx
        .select()
        .from(equipment)
        .where(and(...conditions))
        .orderBy(asc(equipment.serial_no), asc(equipment.id))
        .limit(limit + 1);

      if (rows.length === 0) {
        return { result: 'KHONG_TIM_THAY', items: [] };
      }

      const limitedRows = rows.slice(0, limit);
      const customerIds = limitedRows.map((r) => r.customer_id);
      const branchIds = limitedRows
        .map((r) => r.branch_id)
        .filter((id): id is number => id !== null);
      const stationIds = limitedRows.map((r) => r.station_id);
      const slaLevelIds = limitedRows
        .map((r) => r.sla_level_id)
        .filter((id): id is number => id !== null);

      const customerRows = await this.customersService.findSummariesByIds(customerIds, dbTx);
      const branchRows = await this.branchesService.findSummariesByIds(branchIds, dbTx);
      const stationRows = await this.stationsService.findSummariesByIds(stationIds, dbTx);
      const slaRows = await this.slaLevelsService.findSummariesByIds(slaLevelIds, dbTx);

      const refs = {
        customers: new Map(customerRows.map((c) => [c.id, c])),
        branches: new Map(branchRows.map((b) => [b.id, b])),
        stations: new Map(stationRows.map((s) => [s.id, s])),
        slaLevels: new Map(slaRows.map((l) => [l.id, { id: l.id, name: l.name }])),
      };

      const items = limitedRows.map((row) => toLookupItem(row, refs));

      let result: EquipmentLookupResult;
      if (rows.length >= 2) {
        result = 'NHIEU_KET_QUA';
      } else if (isInUseStatus(limitedRows[0]!.equipment_status)) {
        result = 'TIM_THAY';
      } else {
        result = 'KHONG_CON_SU_DUNG';
      }

      return { result, items };
    };

    if (tx !== undefined) {
      return run(tx);
    }

    return this.db.transaction(run, {
      isolationLevel: 'repeatable read',
      accessMode: 'read only',
    });
  }
}
