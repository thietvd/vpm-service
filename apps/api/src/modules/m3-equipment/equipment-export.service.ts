import { Inject, Injectable } from '@nestjs/common';
import { listEquipmentQuerySchema } from '@vpm/shared';
import { z } from 'zod';
import { ApiError } from '../../common/errors.js';
import { writeSheet } from '../../common/excel/excel-export.js';
import type { WriteCaller } from '../../common/request-context.js';
import { PermissionService } from '../m1-platform/core/permission.service.js';
import { EquipmentService, type EquipmentFilterQuery } from './equipment.service.js';
import {
  CONTACT_IMPORT_COLUMNS,
  getEquipmentExportColumns,
  getEquipmentTemplateColumns,
  MODULE_IMPORT_COLUMNS,
} from './import-columns.js';

export const EXPORT_MAX_ROWS = 50_000;
export const EQUIPMENT_EXPORT_MAX_ROWS = Symbol('EQUIPMENT_EXPORT_MAX_ROWS');

export const EXCEL_EXPORT_MAX_CONCURRENT = 2;
export const EQUIPMENT_EXPORT_MAX_CONCURRENT = Symbol('EQUIPMENT_EXPORT_MAX_CONCURRENT');

export const exportEquipmentQuerySchema = listEquipmentQuerySchema.omit({
  page: true,
  page_size: true,
});

export type ExportEquipmentQuery = EquipmentFilterQuery;

export const templateKindQuerySchema = z.object({
  kind: z.enum(['equipment', 'modules', 'contacts']),
});

export type TemplateKindQuery = z.infer<typeof templateKindQuerySchema>;
export type ImportTemplateKind = TemplateKindQuery['kind'];

@Injectable()
export class EquipmentExportService {
  private activeExports = 0;

  constructor(
    @Inject(EQUIPMENT_EXPORT_MAX_ROWS) private readonly maxRows: number,
    @Inject(EQUIPMENT_EXPORT_MAX_CONCURRENT) private readonly maxConcurrentExports: number,
    private readonly equipmentService: EquipmentService,
    private readonly permissionService: PermissionService,
  ) {}

  async generateTemplate(kind: ImportTemplateKind, caller: WriteCaller): Promise<Buffer> {
    if (kind === 'modules') {
      return writeSheet(MODULE_IMPORT_COLUMNS, []);
    }
    if (kind === 'contacts') {
      return writeSheet(CONTACT_IMPORT_COLUMNS, []);
    }

    const perms = await this.permissionService.permissionsOf(caller.userId);
    const canViewSensitive =
      caller.actor.source !== 'APP' && perms.includes('equipment.view_sensitive');
    return writeSheet(getEquipmentTemplateColumns(canViewSensitive), []);
  }

  async exportEquipment(query: ExportEquipmentQuery, caller: WriteCaller): Promise<Buffer> {
    if (this.activeExports >= this.maxConcurrentExports) {
      throw new ApiError(429, 'RATE_LIMITED', 'Too many concurrent export operations');
    }
    this.activeExports += 1;
    try {
      const { rows, refs, canViewSensitive } = await this.equipmentService.listForExport(
        query,
        caller,
        this.maxRows,
      );

      const columns = getEquipmentExportColumns(canViewSensitive);
      const exportRows: Record<string, string | null>[] = rows.map((row) => {
        const customer = refs.customers.get(row.customer_id);
        const branch = row.branch_id !== null ? refs.branches.get(row.branch_id) : undefined;
        const station = refs.stations.get(row.station_id);
        const slaLevel =
          row.sla_level_id !== null ? refs.slaLevels.get(row.sla_level_id) : undefined;

        const record: Record<string, string | null> = {
          serial_no: row.serial_no,
          terminal_no: row.terminal_no,
          equipment_type: row.equipment_type,
          model: row.model,
          manufacturer: row.manufacturer,
          distributor: row.distributor,
          customer_name: customer?.name ?? null,
          branch_name: branch?.name ?? null,
          branch_address: branch?.address ?? null,
          branch_type: branch?.type ?? null,
          station_name: station?.name ?? null,
          equipment_status: row.equipment_status,
          service_status: row.service_status,
          sla_level_name: slaLevel?.name ?? null,
          contract_no: row.contract_no,
          install_date: row.install_date,
          service_date: row.service_date,
          relocation_date: row.relocation_date,
          manufacture_date: row.manufacture_date,
          ship_date: row.ship_date,
          warranty_start: row.warranty_start,
          warranty_end: row.warranty_end,
          software_version: row.software_version,
          firmware_version: row.firmware_version,
          os: row.os,
          os_version: row.os_version,
          note: row.note,
        };

        if (canViewSensitive) {
          record['list_price'] = row.list_price !== null ? String(row.list_price) : null;
          record['sales_price'] = row.sales_price !== null ? String(row.sales_price) : null;
          record['settlement_price'] =
            row.settlement_price !== null ? String(row.settlement_price) : null;
          record['cost_price'] = row.cost_price !== null ? String(row.cost_price) : null;
        }

        return record;
      });

      const file = await writeSheet(columns, exportRows);
      // Sau khi dựng xong tệp, trước khi trả về: kiểm lại không đạt hoặc không ghi được nhật ký thì không trả tệp.
      await this.equipmentService.confirmExport(
        {
          query,
          stationIds: rows.map((row) => row.station_id),
          rowCount: rows.length,
          hasPrices: canViewSensitive,
        },
        caller,
      );
      return file;
    } finally {
      this.activeExports -= 1;
    }
  }
}
