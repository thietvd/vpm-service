import { Inject, Injectable } from '@nestjs/common';
import {
  EQUIPMENT_SENSITIVE_FIELDS,
  type AuditLogDto,
  type BranchType,
  type ContactDto,
  type CreateEquipmentInput,
  type EquipmentBiosPasswordDto,
  type EquipmentDetailDto,
  type EquipmentListItemDto,
  type EquipmentModuleNodeDto,
  type ListEquipmentQuery,
  type Page,
  type PageQuery,
  type UpdateEquipmentContactsInput,
  type UpdateEquipmentInput,
} from '@vpm/shared';
import { and, asc, eq, inArray, isNotNull, isNull, sql, type SQL } from 'drizzle-orm';
import { decryptSecret, encryptSecret, type DataKeyRing } from '../../common/crypto.js';
import { ApiError } from '../../common/errors.js';
import { assertBaseIdSet, assertBaseVersion } from '../../common/record-version.js';
import type { WriteCaller } from '../../common/request-context.js';
import { ENV, type Env } from '../../config/env.js';
import type { Db } from '../../db/client.js';
import { DB } from '../../db/db.module.js';
import { escapeLikePattern, getPgError } from '../../db/pg-utils.js';
import { auditDiff, type AuditRow } from '../m1-platform/core/audit-diff.js';
import { AuditService } from '../m1-platform/core/audit.service.js';
import {
  CallerVerificationService,
  type VerifiedWriterCaller,
} from '../m1-platform/core/caller-verification.service.js';
import { CatalogService } from '../m1-platform/core/catalog.service.js';
import { PermissionService } from '../m1-platform/core/permission.service.js';
import { inScope, ScopeService, type UserScope } from '../m1-platform/core/scope.service.js';
import { StationsService } from '../m1-platform/stations.service.js';
import { BranchesService } from '../m2-customers/branches.service.js';
import { ContactsService } from '../m2-customers/contacts.service.js';
import { CustomersService } from '../m2-customers/customers.service.js';
import { SlaLevelsService } from '../m4-sla-config/sla-levels.service.js';
import {
  buildModuleTree,
  maskEquipmentAuditLogs,
  toEquipmentDetailDto,
  toEquipmentListItemDto,
  type EquipmentRefMaps,
  type EquipmentRow,
} from './equipment-dto.js';
import { equipment, equipmentContacts, equipmentModules } from './schema.js';

const EQUIPMENT_EXPORT_AUDIT_ENTITY = 'equipment_export';

const EQUIPMENT_LOG_ENTITIES = ['equipment', 'equipment_module', 'equipment_contact'] as const;

export type EquipmentFilterQuery = Omit<ListEquipmentQuery, 'page' | 'page_size'>;

export interface EquipmentExportRefMaps {
  customers: ReadonlyMap<number, { id: number; name: string }>;
  branches: ReadonlyMap<
    number,
    { id: number; name: string; address: string | null; type: BranchType | null }
  >;
  stations: ReadonlyMap<number, { id: number; name: string }>;
  slaLevels: ReadonlyMap<number, { id: number; name: string }>;
}

function isSerialNoConflict(err: unknown): boolean {
  const pgErr = getPgError(err);
  if (pgErr?.code !== '23505') {
    return false;
  }
  return pgErr.constraint === undefined || pgErr.constraint === 'equipment_serial_no_unique';
}

function hasAnySensitiveFieldInInput(input: CreateEquipmentInput): boolean {
  if (input.bios_password !== undefined) {
    return true;
  }
  return EQUIPMENT_SENSITIVE_FIELDS.some((field) => input[field] !== undefined);
}

@Injectable()
export class EquipmentService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ENV) private readonly env: Env,
    private readonly scopeService: ScopeService,
    private readonly permissionService: PermissionService,
    private readonly catalogService: CatalogService,
    private readonly auditService: AuditService,
    private readonly callerVerification: CallerVerificationService,
    private readonly stationsService: StationsService,
    private readonly customersService: CustomersService,
    private readonly branchesService: BranchesService,
    private readonly contactsService: ContactsService,
    private readonly slaLevelsService: SlaLevelsService,
  ) {}

  private canViewSensitive(caller: WriteCaller, perms: readonly string[]): boolean {
    return caller.actor.source !== 'APP' && perms.includes('equipment.view_sensitive');
  }

  private getKeyRing(): DataKeyRing {
    return {
      keys: this.env.dataKeys,
      currentKeyId: this.env.dataKeyCurrent,
    };
  }

  private async loadEquipmentLineMap(): Promise<Map<string, string | null>> {
    const types = await this.catalogService.list('EQUIPMENT_TYPE', true);
    return new Map(types.map((t) => [t.code.toLowerCase(), t.parent_code]));
  }

  private async stationExistsInScope(
    stationId: number,
    callerScope: UserScope,
    tx: Db,
  ): Promise<boolean> {
    if (!inScope(callerScope, stationId)) {
      return false;
    }
    const expanded = await this.scopeService.expandStations([stationId], tx);
    return expanded.includes(stationId);
  }

  private async loadRefMaps(
    rows: readonly EquipmentRow[],
    equipmentLinesByTypeLower: ReadonlyMap<string, string | null>,
    tx: Db,
  ): Promise<EquipmentRefMaps> {
    if (rows.length === 0) {
      return {
        customers: new Map(),
        branches: new Map(),
        stations: new Map(),
        slaLevels: new Map(),
        equipmentLinesByTypeLower,
        moduleCounts: new Map(),
      };
    }

    const eqIds = rows.map((r) => r.id);
    const customerIds = rows.map((r) => r.customer_id);
    const branchIds = rows.map((r) => r.branch_id).filter((id): id is number => id !== null);
    const stationIds = rows.map((r) => r.station_id);
    const slaLevelIds = rows.map((r) => r.sla_level_id).filter((id): id is number => id !== null);

    const customerRows = await this.customersService.findSummariesByIds(customerIds, tx);
    const branchRows = await this.branchesService.findSummariesByIds(branchIds, tx);
    const stationRows = await this.stationsService.findSummariesByIds(stationIds, tx);
    const slaRows = await this.slaLevelsService.findSummariesByIds(slaLevelIds, tx);
    const moduleCountRows = await tx
      .select({
        equipment_id: equipmentModules.equipment_id,
        count: sql<number>`COUNT(*)::int`,
      })
      .from(equipmentModules)
      .where(inArray(equipmentModules.equipment_id, eqIds))
      .groupBy(equipmentModules.equipment_id);

    return {
      customers: new Map(customerRows.map((c) => [c.id, c])),
      branches: new Map(branchRows.map((b) => [b.id, b])),
      stations: new Map(stationRows.map((s) => [s.id, s])),
      slaLevels: new Map(slaRows.map((l) => [l.id, { id: l.id, name: l.name }])),
      equipmentLinesByTypeLower,
      moduleCounts: new Map(moduleCountRows.map((m) => [m.equipment_id, m.count])),
    };
  }

  private async loadEquipmentContacts(equipmentId: number, tx: Db): Promise<ContactDto[]> {
    const links = await tx
      .select({ contact_id: equipmentContacts.contact_id })
      .from(equipmentContacts)
      .where(eq(equipmentContacts.equipment_id, equipmentId));
    if (links.length === 0) {
      return [];
    }
    return this.contactsService.findByIds(
      links.map((l) => l.contact_id),
      tx,
    );
  }

  private async requireScopedEquipment(
    id: number,
    callerUserId: number,
    tx: Db,
    forUpdate = false,
    prefetchedScope?: UserScope,
  ): Promise<{ row: EquipmentRow; callerScope: UserScope }> {
    const callerScope = prefetchedScope ?? (await this.scopeService.forUser(callerUserId, tx));
    if (!callerScope.allStations && callerScope.stationIds.length === 0) {
      throw new ApiError(404, 'NOT_FOUND', 'Equipment not found');
    }
    const whereClause = callerScope.allStations
      ? eq(equipment.id, id)
      : and(eq(equipment.id, id), inArray(equipment.station_id, callerScope.stationIds));
    const baseQuery = tx.select().from(equipment).where(whereClause).limit(1);
    const [row] = forUpdate ? await baseQuery.for('update') : await baseQuery;
    if (!row) {
      throw new ApiError(404, 'NOT_FOUND', 'Equipment not found');
    }
    return { row, callerScope };
  }

  /** Station filter expanded to its whole subtree; null = no filter, [] = station does not exist. */
  private async expandStationFilter(query: EquipmentFilterQuery, tx: Db): Promise<number[] | null> {
    return query.station_id === undefined
      ? null
      : this.scopeService.expandStations([query.station_id], tx);
  }

  private buildListConditions(
    query: EquipmentFilterQuery,
    callerScope: UserScope,
    lineMatchingTypes: string[] | null,
    filterStationIds: number[] | null,
  ): SQL[] {
    const conditions: SQL[] = [];
    if (!callerScope.allStations) {
      conditions.push(inArray(equipment.station_id, callerScope.stationIds));
    }

    if (query.serial_no !== undefined) {
      const pattern = `%${escapeLikePattern(query.serial_no.normalize('NFC'))}%`;
      conditions.push(sql`${equipment.serial_no} ILIKE ${pattern} ESCAPE '\\'`);
    }

    if (query.terminal_no !== undefined) {
      const pattern = `%${escapeLikePattern(query.terminal_no.normalize('NFC'))}%`;
      conditions.push(sql`COALESCE(${equipment.terminal_no}, '') ILIKE ${pattern} ESCAPE '\\'`);
    }

    if (query.equipment_type !== undefined) {
      const targetType = query.equipment_type.normalize('NFC');
      conditions.push(sql`lower(${equipment.equipment_type}) = lower(${targetType})`);
    }

    if (lineMatchingTypes !== null) {
      conditions.push(inArray(equipment.equipment_type, lineMatchingTypes));
    }

    // An empty list must still be pushed: inArray(col, []) compiles to `false` (0 rows).
    if (filterStationIds !== null) {
      conditions.push(inArray(equipment.station_id, filterStationIds));
    }

    if (query.customer_id !== undefined) {
      conditions.push(eq(equipment.customer_id, query.customer_id));
    }

    if (query.branch_id !== undefined) {
      conditions.push(eq(equipment.branch_id, query.branch_id));
    }

    if (query.equipment_status !== undefined) {
      const targetStatus = query.equipment_status.normalize('NFC');
      conditions.push(
        sql`${equipment.equipment_status} IS NOT NULL AND lower(${equipment.equipment_status}) = lower(${targetStatus})`,
      );
    }

    if (query.service_status !== undefined) {
      const targetServiceStatus = query.service_status.normalize('NFC');
      conditions.push(
        sql`${equipment.service_status} IS NOT NULL AND lower(${equipment.service_status}) = lower(${targetServiceStatus})`,
      );
    }

    if (query.has_modules === true) {
      conditions.push(
        sql`EXISTS (SELECT 1 FROM "equipment_module" em WHERE em.equipment_id = ${equipment.id})`,
      );
    } else if (query.has_modules === false) {
      conditions.push(
        sql`NOT EXISTS (SELECT 1 FROM "equipment_module" em WHERE em.equipment_id = ${equipment.id})`,
      );
    }

    if (query.sla_level_id !== undefined) {
      conditions.push(eq(equipment.sla_level_id, query.sla_level_id));
    }

    if (query.has_sla === true) {
      conditions.push(isNotNull(equipment.sla_level_id));
    } else if (query.has_sla === false) {
      conditions.push(isNull(equipment.sla_level_id));
    }

    if (query.contract_no !== undefined) {
      const pattern = `%${escapeLikePattern(query.contract_no.normalize('NFC'))}%`;
      conditions.push(sql`COALESCE(${equipment.contract_no}, '') ILIKE ${pattern} ESCAPE '\\'`);
    }

    return conditions;
  }

  async listForExport(
    query: EquipmentFilterQuery,
    caller: WriteCaller,
    maxRows: number,
  ): Promise<{ rows: EquipmentRow[]; refs: EquipmentExportRefMaps; canViewSensitive: boolean }> {
    const equipmentTypes = await this.catalogService.list('EQUIPMENT_TYPE', true);

    let lineMatchingTypes: string[] | null = null;
    if (query.equipment_line !== undefined) {
      const targetLineLower = query.equipment_line.normalize('NFC').toLowerCase();
      lineMatchingTypes = equipmentTypes
        .filter((t) => t.parent_code !== null && t.parent_code.toLowerCase() === targetLineLower)
        .map((t) => t.code);
    }

    return this.db.transaction(
      async (tx) => {
        const callerScope = await this.scopeService.forUser(caller.userId, tx);
        const callerPerms = await this.permissionService.permissionsOf(caller.userId, tx);
        const canViewSensitive = this.canViewSensitive(caller, callerPerms);

        const emptyRefs: EquipmentExportRefMaps = {
          customers: new Map(),
          branches: new Map(),
          stations: new Map(),
          slaLevels: new Map(),
        };

        if (
          (!callerScope.allStations && callerScope.stationIds.length === 0) ||
          (lineMatchingTypes !== null && lineMatchingTypes.length === 0)
        ) {
          return { rows: [], refs: emptyRefs, canViewSensitive };
        }

        const filterStationIds = await this.expandStationFilter(query, tx);
        const conditions = this.buildListConditions(
          query,
          callerScope,
          lineMatchingTypes,
          filterStationIds,
        );
        const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

        const [countRow] = await tx
          .select({ total: sql<number>`COUNT(*)::int` })
          .from(equipment)
          .where(whereClause);

        const total = countRow?.total ?? 0;
        if (total > maxRows) {
          throw new ApiError(
            400,
            'VALIDATION_FAILED',
            `Export result has ${total} rows, exceeding maximum of ${maxRows}; please narrow your filters`,
          );
        }

        if (total === 0) {
          return { rows: [], refs: emptyRefs, canViewSensitive };
        }

        const rows = await tx
          .select()
          .from(equipment)
          .where(whereClause)
          .orderBy(asc(equipment.serial_no), asc(equipment.id));

        const customerIds = rows.map((r) => r.customer_id);
        const branchIds = rows.map((r) => r.branch_id).filter((id): id is number => id !== null);
        const stationIds = rows.map((r) => r.station_id);
        const slaLevelIds = rows
          .map((r) => r.sla_level_id)
          .filter((id): id is number => id !== null);

        const customerRows = await this.customersService.findSummariesByIds(customerIds, tx);
        const branchRows = await this.branchesService.findDetailsByIds(branchIds, tx);
        const stationRows = await this.stationsService.findSummariesByIds(stationIds, tx);
        const slaRows = await this.slaLevelsService.findSummariesByIds(slaLevelIds, tx);

        return {
          rows,
          refs: {
            customers: new Map(customerRows.map((c) => [c.id, c])),
            branches: new Map(branchRows.map((b) => [b.id, b])),
            stations: new Map(stationRows.map((s) => [s.id, s])),
            slaLevels: new Map(slaRows.map((l) => [l.id, { id: l.id, name: l.name }])),
          },
          canViewSensitive,
        };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  async list(query: ListEquipmentQuery, caller: WriteCaller): Promise<Page<EquipmentListItemDto>> {
    // Load EQUIPMENT_TYPE -> parent_code mapping outside transaction (single-connection PGlite safe).
    const equipmentTypes = await this.catalogService.list('EQUIPMENT_TYPE', true);
    const equipmentLinesByTypeLower = new Map(
      equipmentTypes.map((t) => [t.code.toLowerCase(), t.parent_code]),
    );

    let lineMatchingTypes: string[] | null = null;
    if (query.equipment_line !== undefined) {
      const targetLineLower = query.equipment_line.normalize('NFC').toLowerCase();
      lineMatchingTypes = equipmentTypes
        .filter((t) => t.parent_code !== null && t.parent_code.toLowerCase() === targetLineLower)
        .map((t) => t.code);
      if (lineMatchingTypes.length === 0) {
        return { total: 0, items: [] };
      }
    }

    return this.db.transaction(
      async (tx) => {
        const callerScope = await this.scopeService.forUser(caller.userId, tx);
        const callerPerms = await this.permissionService.permissionsOf(caller.userId, tx);

        if (!callerScope.allStations && callerScope.stationIds.length === 0) {
          return { total: 0, items: [] };
        }

        const filterStationIds = await this.expandStationFilter(query, tx);
        const conditions = this.buildListConditions(
          query,
          callerScope,
          lineMatchingTypes,
          filterStationIds,
        );
        const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

        const [countRow] = await tx
          .select({ total: sql<number>`COUNT(*)::int` })
          .from(equipment)
          .where(whereClause);

        const total = countRow?.total ?? 0;
        if (total === 0) {
          return { total: 0, items: [] };
        }

        const offset = (query.page - 1) * query.page_size;
        const rows = await tx
          .select()
          .from(equipment)
          .where(whereClause)
          .orderBy(asc(equipment.serial_no), asc(equipment.id))
          .limit(query.page_size)
          .offset(offset);

        const refs = await this.loadRefMaps(rows, equipmentLinesByTypeLower, tx);
        const canViewSensitive = this.canViewSensitive(caller, callerPerms);

        return {
          total,
          items: rows.map((row) => toEquipmentListItemDto(row, refs, canViewSensitive)),
        };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  async getById(id: number, caller: WriteCaller): Promise<EquipmentDetailDto> {
    const equipmentLinesByTypeLower = await this.loadEquipmentLineMap();

    return this.db.transaction(
      async (tx) => {
        const { row } = await this.requireScopedEquipment(id, caller.userId, tx);
        const callerPerms = await this.permissionService.permissionsOf(caller.userId, tx);
        const refs = await this.loadRefMaps([row], equipmentLinesByTypeLower, tx);
        const eqContacts = await this.loadEquipmentContacts(id, tx);

        const canViewSensitive = this.canViewSensitive(caller, callerPerms);
        return toEquipmentDetailDto(row, refs, eqContacts, canViewSensitive);
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  /**
   * Low-level pre-validated insert for bulk import inside an already-locked transaction.
   * Skips redundant per-row reference/permission queries and avoids building/discarding a response DTO.
   */
  async createRowInTx(
    tx: Db,
    input: CreateEquipmentInput,
    caller: WriteCaller,
    opts: { canViewSensitive: boolean },
  ): Promise<{ row: EquipmentRow; auditRows: AuditRow[] }> {
    const { canViewSensitive } = opts;
    if (!canViewSensitive && hasAnySensitiveFieldInInput(input)) {
      throw new ApiError(
        403,
        'FORBIDDEN',
        'Insufficient permissions to set sensitive equipment fields',
      );
    }

    const biosPasswordEnc =
      canViewSensitive &&
      input.bios_password !== undefined &&
      input.bios_password !== null &&
      input.bios_password.length > 0
        ? encryptSecret(input.bios_password, this.getKeyRing())
        : null;

    const listPrice = canViewSensitive ? (input.list_price ?? null) : null;
    const salesPrice = canViewSensitive ? (input.sales_price ?? null) : null;
    const settlementPrice = canViewSensitive ? (input.settlement_price ?? null) : null;
    const costPrice = canViewSensitive ? (input.cost_price ?? null) : null;

    const now = new Date();
    let created: EquipmentRow | undefined;
    try {
      [created] = await tx
        .insert(equipment)
        .values({
          serial_no: input.serial_no,
          terminal_no: input.terminal_no,
          equipment_type: input.equipment_type,
          model: input.model,
          manufacturer: input.manufacturer,
          distributor: input.distributor,
          customer_id: input.customer_id,
          branch_id: input.branch_id,
          station_id: input.station_id,
          equipment_status: input.equipment_status,
          service_status: input.service_status,
          sla_level_id: input.sla_level_id,
          contract_no: input.contract_no,
          install_date: input.install_date,
          service_date: input.service_date,
          relocation_date: input.relocation_date,
          manufacture_date: input.manufacture_date,
          ship_date: input.ship_date,
          warranty_start: input.warranty_start,
          warranty_end: input.warranty_end,
          software_version: input.software_version,
          firmware_version: input.firmware_version,
          os: input.os,
          os_version: input.os_version,
          note: input.note,
          bios_password_enc: biosPasswordEnc,
          list_price: listPrice,
          sales_price: salesPrice,
          settlement_price: settlementPrice,
          cost_price: costPrice,
          created_at: now,
          created_by: caller.userId,
          updated_at: now,
          updated_by: caller.userId,
        })
        .returning();
    } catch (err: unknown) {
      if (isSerialNoConflict(err)) {
        throw new ApiError(409, 'CONFLICT', 'Equipment serial number already exists', {
          field: 'serial_no',
        });
      }
      throw err;
    }

    if (!created) {
      throw new Error('Failed to create equipment');
    }

    const auditRows = auditDiff('equipment', created.id, null, { ...created });
    return { row: created, auditRows };
  }

  /**
   * Low-level pre-validated update for bulk import inside an already-locked transaction.
   * Caller must hold `FOR UPDATE` on `existing` and have validated scope, refs, and catalog codes.
   * A file has no `base_version` to check, but a real change still bumps `version`.
   */
  async updateRowInTx(
    tx: Db,
    existing: EquipmentRow,
    input: CreateEquipmentInput,
    caller: WriteCaller,
    opts: { canViewSensitive: boolean },
  ): Promise<{ row: EquipmentRow; auditRows: AuditRow[] }> {
    const { canViewSensitive } = opts;
    if (!canViewSensitive && hasAnySensitiveFieldInInput(input)) {
      throw new ApiError(
        403,
        'FORBIDDEN',
        'Insufficient permissions to modify sensitive equipment fields',
      );
    }

    const nextListPrice = canViewSensitive ? (input.list_price ?? null) : existing.list_price;
    const nextSalesPrice = canViewSensitive ? (input.sales_price ?? null) : existing.sales_price;
    const nextSettlementPrice = canViewSensitive
      ? (input.settlement_price ?? null)
      : existing.settlement_price;
    const nextCostPrice = canViewSensitive ? (input.cost_price ?? null) : existing.cost_price;

    let nextBiosPasswordEnc = existing.bios_password_enc;
    let biosChanged = false;
    if (canViewSensitive && input.bios_password !== undefined) {
      if (input.bios_password === null || input.bios_password.length === 0) {
        if (existing.bios_password_enc !== null) {
          nextBiosPasswordEnc = null;
          biosChanged = true;
        }
      } else {
        const ring = this.getKeyRing();
        const currentPlain =
          existing.bios_password_enc !== null
            ? decryptSecret(existing.bios_password_enc, ring)
            : null;
        if (currentPlain !== input.bios_password) {
          nextBiosPasswordEnc = encryptSecret(input.bios_password, ring);
          biosChanged = true;
        }
      }
    }

    const unchanged =
      !biosChanged &&
      existing.serial_no === input.serial_no &&
      existing.terminal_no === input.terminal_no &&
      existing.equipment_type === input.equipment_type &&
      existing.model === input.model &&
      existing.manufacturer === input.manufacturer &&
      existing.distributor === input.distributor &&
      existing.customer_id === input.customer_id &&
      existing.branch_id === input.branch_id &&
      existing.station_id === input.station_id &&
      existing.equipment_status === input.equipment_status &&
      existing.service_status === input.service_status &&
      existing.sla_level_id === input.sla_level_id &&
      existing.contract_no === input.contract_no &&
      existing.install_date === input.install_date &&
      existing.service_date === input.service_date &&
      existing.relocation_date === input.relocation_date &&
      existing.manufacture_date === input.manufacture_date &&
      existing.ship_date === input.ship_date &&
      existing.warranty_start === input.warranty_start &&
      existing.warranty_end === input.warranty_end &&
      existing.software_version === input.software_version &&
      existing.firmware_version === input.firmware_version &&
      existing.os === input.os &&
      existing.os_version === input.os_version &&
      existing.note === input.note &&
      existing.list_price === nextListPrice &&
      existing.sales_price === nextSalesPrice &&
      existing.settlement_price === nextSettlementPrice &&
      existing.cost_price === nextCostPrice;

    if (unchanged) {
      return { row: existing, auditRows: [] };
    }

    const now = new Date();
    let updated: EquipmentRow | undefined;
    try {
      [updated] = await tx
        .update(equipment)
        .set({
          serial_no: input.serial_no,
          terminal_no: input.terminal_no,
          equipment_type: input.equipment_type,
          model: input.model,
          manufacturer: input.manufacturer,
          distributor: input.distributor,
          customer_id: input.customer_id,
          branch_id: input.branch_id,
          station_id: input.station_id,
          equipment_status: input.equipment_status,
          service_status: input.service_status,
          sla_level_id: input.sla_level_id,
          contract_no: input.contract_no,
          install_date: input.install_date,
          service_date: input.service_date,
          relocation_date: input.relocation_date,
          manufacture_date: input.manufacture_date,
          ship_date: input.ship_date,
          warranty_start: input.warranty_start,
          warranty_end: input.warranty_end,
          software_version: input.software_version,
          firmware_version: input.firmware_version,
          os: input.os,
          os_version: input.os_version,
          note: input.note,
          bios_password_enc: nextBiosPasswordEnc,
          list_price: nextListPrice,
          sales_price: nextSalesPrice,
          settlement_price: nextSettlementPrice,
          cost_price: nextCostPrice,
          version: existing.version + 1,
          updated_at: now,
          updated_by: caller.userId,
        })
        .where(eq(equipment.id, existing.id))
        .returning();
    } catch (err: unknown) {
      if (isSerialNoConflict(err)) {
        throw new ApiError(409, 'CONFLICT', 'Equipment serial number already exists', {
          field: 'serial_no',
        });
      }
      throw err;
    }

    if (!updated) {
      throw new Error('Failed to update equipment');
    }

    const auditRows = auditDiff('equipment', existing.id, { ...existing }, { ...updated });
    return { row: updated, auditRows };
  }

  async createInTx(
    tx: Db,
    input: CreateEquipmentInput,
    caller: WriteCaller,
    opts?: {
      equipmentLinesByTypeLower?: ReadonlyMap<string, string | null>;
      verified?: VerifiedWriterCaller;
    },
  ): Promise<EquipmentDetailDto> {
    const equipmentLinesByTypeLower =
      opts?.equipmentLinesByTypeLower ??
      new Map(
        (await this.catalogService.listInTx(tx, 'EQUIPMENT_TYPE', true)).map((t) => [
          t.code.toLowerCase(),
          t.parent_code,
        ]),
      );

    const callerPerms =
      opts?.verified?.callerPermissions ??
      (await this.permissionService.permissionsOf(caller.userId, tx));
    const callerScope =
      opts?.verified?.callerScope ?? (await this.scopeService.forUser(caller.userId, tx));

    const canViewSensitive = this.canViewSensitive(caller, callerPerms);
    if (!canViewSensitive && hasAnySensitiveFieldInInput(input)) {
      throw new ApiError(
        403,
        'FORBIDDEN',
        'Insufficient permissions to set sensitive equipment fields',
      );
    }

    // Check station_id existence + scope BEFORE any other business rules (Task 7).
    if (!(await this.stationExistsInScope(input.station_id, callerScope, tx))) {
      throw new ApiError(404, 'NOT_FOUND', 'Station not found');
    }

    if (!(await this.customersService.exists(input.customer_id, tx))) {
      throw new ApiError(422, 'CUSTOMER_NOT_FOUND', 'Customer not found');
    }

    if (
      input.branch_id !== null &&
      !(await this.branchesService.belongsTo(input.branch_id, input.customer_id, tx))
    ) {
      throw new ApiError(422, 'BRANCH_NOT_OF_CUSTOMER', 'Branch does not belong to customer');
    }

    if (input.sla_level_id !== null) {
      const slaLevel = await this.slaLevelsService.findById(input.sla_level_id, tx);
      if (!slaLevel || !slaLevel.active) {
        throw new ApiError(422, 'SLA_LEVEL_INVALID', 'SLA level does not exist or is inactive');
      }
    }

    const canonicalType = await this.catalogService.assertCode(
      'EQUIPMENT_TYPE',
      input.equipment_type,
      { field: 'equipment_type', tx },
    );
    const canonicalEqStatus =
      input.equipment_status !== null
        ? await this.catalogService.assertCode('EQUIPMENT_STATUS', input.equipment_status, {
            field: 'equipment_status',
            tx,
          })
        : null;
    const canonicalSvcStatus =
      input.service_status !== null
        ? await this.catalogService.assertCode('SERVICE_STATUS', input.service_status, {
            field: 'service_status',
            tx,
          })
        : null;
    const canonicalOs =
      input.os !== null
        ? await this.catalogService.assertCode('OS', input.os, { field: 'os', tx })
        : null;

    const biosPasswordEnc =
      canViewSensitive &&
      input.bios_password !== undefined &&
      input.bios_password !== null &&
      input.bios_password.length > 0
        ? encryptSecret(input.bios_password, this.getKeyRing())
        : null;

    const listPrice = canViewSensitive ? (input.list_price ?? null) : null;
    const salesPrice = canViewSensitive ? (input.sales_price ?? null) : null;
    const settlementPrice = canViewSensitive ? (input.settlement_price ?? null) : null;
    const costPrice = canViewSensitive ? (input.cost_price ?? null) : null;

    const now = new Date();
    let created: EquipmentRow | undefined;
    try {
      [created] = await tx
        .insert(equipment)
        .values({
          serial_no: input.serial_no,
          terminal_no: input.terminal_no,
          equipment_type: canonicalType,
          model: input.model,
          manufacturer: input.manufacturer,
          distributor: input.distributor,
          customer_id: input.customer_id,
          branch_id: input.branch_id,
          station_id: input.station_id,
          equipment_status: canonicalEqStatus,
          service_status: canonicalSvcStatus,
          sla_level_id: input.sla_level_id,
          contract_no: input.contract_no,
          install_date: input.install_date,
          service_date: input.service_date,
          relocation_date: input.relocation_date,
          manufacture_date: input.manufacture_date,
          ship_date: input.ship_date,
          warranty_start: input.warranty_start,
          warranty_end: input.warranty_end,
          software_version: input.software_version,
          firmware_version: input.firmware_version,
          os: canonicalOs,
          os_version: input.os_version,
          note: input.note,
          bios_password_enc: biosPasswordEnc,
          list_price: listPrice,
          sales_price: salesPrice,
          settlement_price: settlementPrice,
          cost_price: costPrice,
          created_at: now,
          created_by: caller.userId,
          updated_at: now,
          updated_by: caller.userId,
        })
        .returning();
    } catch (err: unknown) {
      if (isSerialNoConflict(err)) {
        throw new ApiError(409, 'CONFLICT', 'Equipment serial number already exists', {
          field: 'serial_no',
        });
      }
      throw err;
    }

    if (!created) {
      throw new Error('Failed to create equipment');
    }

    const diff = auditDiff('equipment', created.id, null, { ...created });
    await this.auditService.write(tx, caller.actor, diff);

    const refs = await this.loadRefMaps([created], equipmentLinesByTypeLower, tx);
    return toEquipmentDetailDto(created, refs, [], canViewSensitive);
  }

  async create(input: CreateEquipmentInput, caller: WriteCaller): Promise<EquipmentDetailDto> {
    const equipmentLinesByTypeLower = await this.loadEquipmentLineMap();

    return this.callerVerification.runAdminTx(this.db, async (tx) => {
      const verified = await this.callerVerification.verifyWriterInTx(
        tx,
        caller,
        'equipment.manage',
      );
      return this.createInTx(tx, input, caller, { equipmentLinesByTypeLower, verified });
    });
  }

  async updateInTx(
    tx: Db,
    id: number,
    input: UpdateEquipmentInput,
    caller: WriteCaller,
    opts?: {
      equipmentLinesByTypeLower?: ReadonlyMap<string, string | null>;
      verified?: VerifiedWriterCaller;
    },
  ): Promise<EquipmentDetailDto> {
    const equipmentLinesByTypeLower =
      opts?.equipmentLinesByTypeLower ??
      new Map(
        (await this.catalogService.listInTx(tx, 'EQUIPMENT_TYPE', true)).map((t) => [
          t.code.toLowerCase(),
          t.parent_code,
        ]),
      );

    const callerPerms =
      opts?.verified?.callerPermissions ??
      (await this.permissionService.permissionsOf(caller.userId, tx));
    const canViewSensitive = this.canViewSensitive(caller, callerPerms);

    if (!canViewSensitive && hasAnySensitiveFieldInInput(input)) {
      throw new ApiError(
        403,
        'FORBIDDEN',
        'Insufficient permissions to modify sensitive equipment fields',
      );
    }

    const { row: existing, callerScope } = await this.requireScopedEquipment(
      id,
      caller.userId,
      tx,
      true,
      opts?.verified?.callerScope,
    );
    assertBaseVersion('Equipment', input.base_version, existing.version);

    // Check new station_id existence + scope BEFORE other business rules (Task 7).
    if (input.station_id !== existing.station_id) {
      if (!(await this.stationExistsInScope(input.station_id, callerScope, tx))) {
        throw new ApiError(404, 'NOT_FOUND', 'Station not found');
      }
    }

    if (!(await this.customersService.exists(input.customer_id, tx))) {
      throw new ApiError(422, 'CUSTOMER_NOT_FOUND', 'Customer not found');
    }

    if (input.customer_id !== existing.customer_id) {
      const [linkedContact] = await tx
        .select({ contact_id: equipmentContacts.contact_id })
        .from(equipmentContacts)
        .where(eq(equipmentContacts.equipment_id, id))
        .limit(1);
      if (linkedContact) {
        throw new ApiError(
          422,
          'EQUIPMENT_HAS_CONTACTS',
          'Cannot change customer while contacts are still linked to this equipment',
          { field: 'customer_id' },
        );
      }
    }

    if (
      input.branch_id !== null &&
      !(await this.branchesService.belongsTo(input.branch_id, input.customer_id, tx))
    ) {
      throw new ApiError(422, 'BRANCH_NOT_OF_CUSTOMER', 'Branch does not belong to customer');
    }

    // An inactive level may stay on the machine; it only cannot be newly assigned (#166).
    if (input.sla_level_id !== null && input.sla_level_id !== existing.sla_level_id) {
      const slaLevel = await this.slaLevelsService.findById(input.sla_level_id, tx);
      if (!slaLevel || !slaLevel.active) {
        throw new ApiError(422, 'SLA_LEVEL_INVALID', 'SLA level does not exist or is inactive');
      }
    }

    const canonicalType = await this.catalogService.assertCode(
      'EQUIPMENT_TYPE',
      input.equipment_type,
      { current: existing.equipment_type, field: 'equipment_type', tx },
    );
    const canonicalEqStatus =
      input.equipment_status !== null
        ? await this.catalogService.assertCode('EQUIPMENT_STATUS', input.equipment_status, {
            current: existing.equipment_status,
            field: 'equipment_status',
            tx,
          })
        : null;
    const canonicalSvcStatus =
      input.service_status !== null
        ? await this.catalogService.assertCode('SERVICE_STATUS', input.service_status, {
            current: existing.service_status,
            field: 'service_status',
            tx,
          })
        : null;
    const canonicalOs =
      input.os !== null
        ? await this.catalogService.assertCode('OS', input.os, {
            current: existing.os,
            field: 'os',
            tx,
          })
        : null;

    // Unlike the other optional fields, an omitted price or BIOS password keeps the stored value;
    // only an explicit null clears it (#166).
    const nextPrice = (field: (typeof EQUIPMENT_SENSITIVE_FIELDS)[number]): number | null => {
      const sent = input[field];
      return canViewSensitive && sent !== undefined ? sent : existing[field];
    };
    const nextListPrice = nextPrice('list_price');
    const nextSalesPrice = nextPrice('sales_price');
    const nextSettlementPrice = nextPrice('settlement_price');
    const nextCostPrice = nextPrice('cost_price');

    let nextBiosPasswordEnc = existing.bios_password_enc;
    let biosChanged = false;
    if (canViewSensitive && input.bios_password !== undefined) {
      if (input.bios_password === null || input.bios_password.length === 0) {
        if (existing.bios_password_enc !== null) {
          nextBiosPasswordEnc = null;
          biosChanged = true;
        }
      } else {
        const ring = this.getKeyRing();
        const currentPlain =
          existing.bios_password_enc !== null
            ? decryptSecret(existing.bios_password_enc, ring)
            : null;
        if (currentPlain !== input.bios_password) {
          nextBiosPasswordEnc = encryptSecret(input.bios_password, ring);
          biosChanged = true;
        }
      }
    }

    const unchanged =
      !biosChanged &&
      existing.serial_no === input.serial_no &&
      existing.terminal_no === input.terminal_no &&
      existing.equipment_type === canonicalType &&
      existing.model === input.model &&
      existing.manufacturer === input.manufacturer &&
      existing.distributor === input.distributor &&
      existing.customer_id === input.customer_id &&
      existing.branch_id === input.branch_id &&
      existing.station_id === input.station_id &&
      existing.equipment_status === canonicalEqStatus &&
      existing.service_status === canonicalSvcStatus &&
      existing.sla_level_id === input.sla_level_id &&
      existing.contract_no === input.contract_no &&
      existing.install_date === input.install_date &&
      existing.service_date === input.service_date &&
      existing.relocation_date === input.relocation_date &&
      existing.manufacture_date === input.manufacture_date &&
      existing.ship_date === input.ship_date &&
      existing.warranty_start === input.warranty_start &&
      existing.warranty_end === input.warranty_end &&
      existing.software_version === input.software_version &&
      existing.firmware_version === input.firmware_version &&
      existing.os === canonicalOs &&
      existing.os_version === input.os_version &&
      existing.note === input.note &&
      existing.list_price === nextListPrice &&
      existing.sales_price === nextSalesPrice &&
      existing.settlement_price === nextSettlementPrice &&
      existing.cost_price === nextCostPrice;

    if (unchanged) {
      const refs = await this.loadRefMaps([existing], equipmentLinesByTypeLower, tx);
      const eqContacts = await this.loadEquipmentContacts(id, tx);
      return toEquipmentDetailDto(existing, refs, eqContacts, canViewSensitive);
    }

    const now = new Date();
    let updated: EquipmentRow | undefined;
    try {
      [updated] = await tx
        .update(equipment)
        .set({
          serial_no: input.serial_no,
          terminal_no: input.terminal_no,
          equipment_type: canonicalType,
          model: input.model,
          manufacturer: input.manufacturer,
          distributor: input.distributor,
          customer_id: input.customer_id,
          branch_id: input.branch_id,
          station_id: input.station_id,
          equipment_status: canonicalEqStatus,
          service_status: canonicalSvcStatus,
          sla_level_id: input.sla_level_id,
          contract_no: input.contract_no,
          install_date: input.install_date,
          service_date: input.service_date,
          relocation_date: input.relocation_date,
          manufacture_date: input.manufacture_date,
          ship_date: input.ship_date,
          warranty_start: input.warranty_start,
          warranty_end: input.warranty_end,
          software_version: input.software_version,
          firmware_version: input.firmware_version,
          os: canonicalOs,
          os_version: input.os_version,
          note: input.note,
          bios_password_enc: nextBiosPasswordEnc,
          list_price: nextListPrice,
          sales_price: nextSalesPrice,
          settlement_price: nextSettlementPrice,
          cost_price: nextCostPrice,
          version: existing.version + 1,
          updated_at: now,
          updated_by: caller.userId,
        })
        .where(eq(equipment.id, id))
        .returning();
    } catch (err: unknown) {
      if (isSerialNoConflict(err)) {
        throw new ApiError(409, 'CONFLICT', 'Equipment serial number already exists', {
          field: 'serial_no',
        });
      }
      throw err;
    }

    if (!updated) {
      throw new Error('Failed to update equipment');
    }

    const auditRows: AuditRow[] = auditDiff('equipment', id, { ...existing }, { ...updated });
    await this.auditService.write(tx, caller.actor, auditRows);

    const refs = await this.loadRefMaps([updated], equipmentLinesByTypeLower, tx);
    const eqContacts = await this.loadEquipmentContacts(id, tx);
    return toEquipmentDetailDto(updated, refs, eqContacts, canViewSensitive);
  }

  async update(
    id: number,
    input: UpdateEquipmentInput,
    caller: WriteCaller,
  ): Promise<EquipmentDetailDto> {
    const equipmentLinesByTypeLower = await this.loadEquipmentLineMap();

    return this.callerVerification.runAdminTx(this.db, async (tx) => {
      const verified = await this.callerVerification.verifyWriterInTx(
        tx,
        caller,
        'equipment.manage',
      );
      return this.updateInTx(tx, id, input, caller, { equipmentLinesByTypeLower, verified });
    });
  }

  /**
   * Kiểm lại phiên, quyền và phạm vi trạm sau khi dựng xong tệp xuất, ngay trước khi trả (#183).
   * So theo trạm của từng máy trong tệp (`stationIds`): phạm vi đổi mà mọi máy vẫn thuộc phạm vi thì vẫn trả tệp.
   *
   * Tệp có cột giá thì ghi thêm một dòng nhật ký (#171). Chỉ ghi số dòng và bộ lọc, không ghi giá.
   * `entity` riêng vì một lần xuất gồm nhiều máy, không lọc được theo trạm của từng máy.
   */
  async confirmExport(
    {
      query,
      stationIds,
      rowCount,
      hasPrices,
    }: {
      query: EquipmentFilterQuery;
      stationIds: readonly number[];
      rowCount: number;
      hasPrices: boolean;
    },
    caller: WriteCaller,
  ): Promise<void> {
    await this.callerVerification.runAdminTx(this.db, async (tx) => {
      const { callerPermissions, callerScope } = await this.callerVerification.verifyWriterInTx(
        tx,
        caller,
        'equipment.view',
      );
      if (hasPrices && !this.canViewSensitive(caller, callerPermissions)) {
        throw new ApiError(403, 'FORBIDDEN', 'Insufficient permissions');
      }
      if ([...new Set(stationIds)].some((stationId) => !inScope(callerScope, stationId))) {
        throw new ApiError(
          409,
          'EXPORT_SCOPE_CHANGED',
          'Station scope changed while the export was being generated',
        );
      }
      if (!hasPrices) {
        return;
      }
      await this.auditService.write(tx, caller.actor, [
        {
          entity: EQUIPMENT_EXPORT_AUDIT_ENTITY,
          entity_id: String(caller.userId),
          field: 'PRICE_EXPORTED',
          old_value: null,
          new_value: JSON.stringify({ rows: rowCount, filters: query }),
        },
      ]);
    });
  }

  async getBiosPassword(id: number, caller: WriteCaller): Promise<EquipmentBiosPasswordDto> {
    if (caller.actor.source === 'APP') {
      throw new ApiError(403, 'FORBIDDEN', 'BIOS password is not accessible from the mobile app');
    }

    return this.callerVerification.runAdminTx(this.db, async (tx) => {
      const verified = await this.callerVerification.verifyWriterInTx(
        tx,
        caller,
        'equipment.view_sensitive',
      );
      const { row } = await this.requireScopedEquipment(
        id,
        caller.userId,
        tx,
        false,
        verified.callerScope,
      );

      const biosPassword =
        row.bios_password_enc !== null
          ? decryptSecret(row.bios_password_enc, this.getKeyRing())
          : null;

      await this.auditService.write(tx, caller.actor, [
        {
          entity: 'equipment',
          entity_id: String(id),
          field: 'BIOS_PASSWORD_VIEWED',
          old_value: null,
          new_value: null,
        },
      ]);

      return { bios_password: biosPassword };
    });
  }

  async getModules(id: number, callerUserId: number): Promise<EquipmentModuleNodeDto[]> {
    return this.db.transaction(
      async (tx) => {
        await this.requireScopedEquipment(id, callerUserId, tx);
        const rows = await tx
          .select()
          .from(equipmentModules)
          .where(eq(equipmentModules.equipment_id, id))
          .orderBy(asc(equipmentModules.id));
        return buildModuleTree(rows);
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  async getContacts(id: number, callerUserId: number): Promise<ContactDto[]> {
    return this.db.transaction(
      async (tx) => {
        await this.requireScopedEquipment(id, callerUserId, tx);
        return this.loadEquipmentContacts(id, tx);
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  /**
   * Chỉ dùng cho tiến trình nền (không kiểm người dùng và phạm vi trạm).
   * Trả dòng máy suy từ `equipment_type` và danh sách liên hệ của máy xếp theo `id`.
   */
  async getSystemProfile(
    equipmentId: number,
    tx: Db,
  ): Promise<{ equipment_line: string | null; contacts: ContactDto[] }> {
    const [row] = await tx
      .select({ id: equipment.id, equipment_type: equipment.equipment_type })
      .from(equipment)
      .where(eq(equipment.id, equipmentId))
      .limit(1);
    if (!row) {
      throw new ApiError(404, 'NOT_FOUND', 'Equipment not found');
    }

    const types = await this.catalogService.listInTx(tx, 'EQUIPMENT_TYPE', true);
    const typeLower = row.equipment_type.toLowerCase();
    const matched = types.find((t) => t.code.toLowerCase() === typeLower);
    const equipment_line = matched?.parent_code ?? null;
    const eqContacts = await this.loadEquipmentContacts(equipmentId, tx);
    return { equipment_line, contacts: eqContacts };
  }

  async setContacts(
    id: number,
    input: UpdateEquipmentContactsInput,
    caller: WriteCaller,
  ): Promise<ContactDto[]> {
    const nextIds = Array.from(new Set(input.contact_ids)).sort((a, b) => a - b);

    try {
      return await this.callerVerification.runAdminTx(this.db, async (tx) => {
      const verified = await this.callerVerification.verifyWriterInTx(tx, caller, 'contact.manage');
      const { row: existing } = await this.requireScopedEquipment(
        id,
        caller.userId,
        tx,
        true,
        verified.callerScope,
      );

      const currentRows = await tx
        .select({ contact_id: equipmentContacts.contact_id })
        .from(equipmentContacts)
        .where(eq(equipmentContacts.equipment_id, id))
        .orderBy(asc(equipmentContacts.contact_id));

      const currentIds = currentRows.map((r) => r.contact_id);
      assertBaseIdSet('Equipment contacts', input.base_contact_ids, currentIds);

      if (
        nextIds.length > 0 &&
        !(await this.contactsService.belongTo(nextIds, existing.customer_id, tx))
      ) {
        throw new ApiError(
          422,
          'CONTACT_NOT_OF_CUSTOMER',
          'One or more contacts do not belong to the equipment customer',
        );
      }

      const currentSet = new Set(currentIds);
      const nextSet = new Set(nextIds);

      const removedIds = currentIds.filter((cid) => !nextSet.has(cid));
      const addedIds = nextIds.filter((cid) => !currentSet.has(cid));

      if (removedIds.length === 0 && addedIds.length === 0) {
        return this.contactsService.findByIds(nextIds, tx);
      }

      const now = new Date();
      if (removedIds.length > 0) {
        await tx
          .delete(equipmentContacts)
          .where(
            and(
              eq(equipmentContacts.equipment_id, id),
              inArray(equipmentContacts.contact_id, removedIds),
            ),
          );
      }

      if (addedIds.length > 0) {
        await tx.insert(equipmentContacts).values(
          addedIds.map((contactId) => ({
            equipment_id: id,
            contact_id: contactId,
            created_at: now,
            created_by: caller.userId,
            updated_at: now,
            updated_by: caller.userId,
          })),
        );
      }

      const auditRows: AuditRow[] = [
        ...removedIds.map((cid) => ({
          entity: 'equipment_contact',
          entity_id: String(id),
          field: 'contact_id',
          old_value: String(cid),
          new_value: null,
        })),
        ...addedIds.map((cid) => ({
          entity: 'equipment_contact',
          entity_id: String(id),
          field: 'contact_id',
          old_value: null,
          new_value: String(cid),
        })),
      ];

      await this.auditService.write(tx, caller.actor, auditRows);

      return this.contactsService.findByIds(nextIds, tx);
      });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'STALE_VERSION') {
        await this.db
          .update(equipment)
          .set({ version: sql`${equipment.version} + 1` })
          .where(eq(equipment.id, id));
      }
      throw err;
    }
  }

  async getLog(id: number, page: PageQuery, caller: WriteCaller): Promise<Page<AuditLogDto>> {
    return this.db.transaction(
      async (tx) => {
        await this.requireScopedEquipment(id, caller.userId, tx);
        const callerPerms = await this.permissionService.permissionsOf(caller.userId, tx);

        const result = await this.auditService.listForEntities(
          tx,
          { entities: EQUIPMENT_LOG_ENTITIES, entityId: String(id) },
          page,
        );

        const canViewSensitive = this.canViewSensitive(caller, callerPerms);
        return {
          total: result.total,
          items: maskEquipmentAuditLogs(result.items, canViewSensitive),
        };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  async getTickets(id: number, callerUserId: number): Promise<Page<never>> {
    return this.db.transaction(
      async (tx) => {
        await this.requireScopedEquipment(id, callerUserId, tx);
        return { total: 0, items: [] };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }
}
