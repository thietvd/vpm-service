import {
  EQUIPMENT_SENSITIVE_FIELDS,
  toVnIso,
  type AuditLogDto,
  type ContactDto,
  type EquipmentBranchRef,
  type EquipmentDetailDto,
  type EquipmentListItemDto,
  type EquipmentModuleNodeDto,
  type EquipmentSummaryRef,
  type LookupItem,
} from '@vpm/shared';
import type { equipment, equipmentModules } from './schema.js';

export type EquipmentRow = typeof equipment.$inferSelect;
export type EquipmentModuleRow = typeof equipmentModules.$inferSelect;

export interface EquipmentRefMaps {
  customers: ReadonlyMap<number, EquipmentSummaryRef>;
  branches: ReadonlyMap<number, EquipmentBranchRef>;
  stations: ReadonlyMap<number, EquipmentSummaryRef>;
  slaLevels: ReadonlyMap<number, EquipmentSummaryRef>;
  equipmentLinesByTypeLower?: ReadonlyMap<string, string | null>;
  moduleCounts?: ReadonlyMap<number, number>;
}

const SENSITIVE_FIELD_SET = new Set<string>(EQUIPMENT_SENSITIVE_FIELDS);

function requireRef(
  map: ReadonlyMap<number, EquipmentSummaryRef>,
  id: number,
  label: string,
): EquipmentSummaryRef {
  return map.get(id) ?? { id, name: `${label}#${id}` };
}

export function toEquipmentListItemDto(
  row: EquipmentRow,
  refs: EquipmentRefMaps,
  includeSensitive: boolean,
): EquipmentListItemDto {
  const equipmentLine =
    refs.equipmentLinesByTypeLower?.get(row.equipment_type.toLowerCase()) ?? null;
  const branch = row.branch_id !== null ? (refs.branches.get(row.branch_id) ?? null) : null;
  const slaLevel =
    row.sla_level_id !== null ? (refs.slaLevels.get(row.sla_level_id) ?? null) : null;

  const base: EquipmentListItemDto = {
    id: row.id,
    serial_no: row.serial_no,
    terminal_no: row.terminal_no,
    equipment_type: row.equipment_type,
    equipment_line: equipmentLine,
    model: row.model,
    manufacturer: row.manufacturer,
    distributor: row.distributor,
    customer_id: row.customer_id,
    customer: requireRef(refs.customers, row.customer_id, 'customer'),
    branch_id: row.branch_id,
    branch,
    station_id: row.station_id,
    station: requireRef(refs.stations, row.station_id, 'station'),
    equipment_status: row.equipment_status,
    service_status: row.service_status,
    sla_level_id: row.sla_level_id,
    sla_level: slaLevel,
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
    has_bios_password: row.bios_password_enc !== null,
    module_count: refs.moduleCounts?.get(row.id) ?? 0,
    version: row.version,
    created_at: toVnIso(row.created_at),
    updated_at: toVnIso(row.updated_at),
  };

  if (includeSensitive) {
    base.list_price = row.list_price;
    base.sales_price = row.sales_price;
    base.settlement_price = row.settlement_price;
    base.cost_price = row.cost_price;
  }

  return base;
}

export function toEquipmentDetailDto(
  row: EquipmentRow,
  refs: EquipmentRefMaps,
  contacts: ContactDto[],
  includeSensitive: boolean,
): EquipmentDetailDto {
  return {
    ...toEquipmentListItemDto(row, refs, includeSensitive),
    contacts,
  };
}

/**
 * Spec 5.3.1 rule 3 + Điểm 4: LookupItem returns ONLY the 12 form fields
 * (never prices, never bios_password_enc, never equipment_line).
 */
export function toLookupItem(row: EquipmentRow, refs: EquipmentRefMaps): LookupItem {
  const branch = row.branch_id !== null ? (refs.branches.get(row.branch_id) ?? null) : null;
  const slaLevel =
    row.sla_level_id !== null ? (refs.slaLevels.get(row.sla_level_id) ?? null) : null;

  return {
    equipment_id: row.id,
    serial_no: row.serial_no,
    terminal_no: row.terminal_no,
    customer: requireRef(refs.customers, row.customer_id, 'customer'),
    branch,
    equipment_type: row.equipment_type,
    model: row.model,
    station: requireRef(refs.stations, row.station_id, 'station'),
    equipment_status: row.equipment_status,
    warranty_start: row.warranty_start,
    warranty_end: row.warranty_end,
    sla_level: slaLevel,
  };
}

export function buildModuleTree(rows: readonly EquipmentModuleRow[]): EquipmentModuleNodeDto[] {
  const nodeById = new Map<number, EquipmentModuleNodeDto>();
  for (const row of rows) {
    nodeById.set(row.id, {
      id: row.id,
      equipment_id: row.equipment_id,
      parent_id: row.parent_id,
      sparepart_code: row.sparepart_code,
      description: row.description,
      brand: row.brand,
      model_type: row.model_type,
      serial_no: row.serial_no,
      factory_serial_no: row.factory_serial_no,
      hardware_version: row.hardware_version,
      software_version: row.software_version,
      made_date: row.made_date,
      warranty_start: row.warranty_start,
      warranty_end: row.warranty_end,
      ticket_id: row.ticket_id,
      created_at: toVnIso(row.created_at),
      updated_at: toVnIso(row.updated_at),
      children: [],
    });
  }

  const roots: EquipmentModuleNodeDto[] = [];
  for (const row of rows) {
    const node = nodeById.get(row.id)!;
    if (row.parent_id !== null && row.parent_id !== row.id) {
      const parent = nodeById.get(row.parent_id);
      if (parent) {
        parent.children.push(node);
        continue;
      }
    }
    roots.push(node);
  }

  return roots;
}

export function maskEquipmentAuditLogs(
  items: readonly AuditLogDto[],
  canViewSensitive: boolean,
): AuditLogDto[] {
  return items.map((item) => {
    if (item.entity !== 'equipment' || item.field === null) {
      return item;
    }

    const mustMask =
      item.field === 'bios_password_enc' ||
      (!canViewSensitive && SENSITIVE_FIELD_SET.has(item.field));

    if (!mustMask) {
      return item;
    }

    return {
      ...item,
      old_value: item.old_value !== null ? '***' : null,
      new_value: item.new_value !== null ? '***' : null,
    };
  });
}
