import { Inject, Injectable } from '@nestjs/common';
import {
  CATALOG_LEGACY_CODES,
  digitsOnly,
  normalizeText,
  type BranchType,
  type CatalogGroup,
  type CatalogItemDto,
  type ContactGender,
  type CreateEquipmentInput,
  type ImportCreatedBranch,
  type ImportErrorItem,
  type ImportResult,
  type ImportWarningItem,
} from '@vpm/shared';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { ApiError } from '../../common/errors.js';
import { parseSheetDetailed, type ParsedRow } from '../../common/excel/excel-import.js';
import {
  assertValidXlsxFile,
  type BaseImportForm,
  type EquipmentImportForm,
} from '../../common/excel/upload.js';
import type { WriteCaller } from '../../common/request-context.js';
import type { Db } from '../../db/client.js';
import { DB } from '../../db/db.module.js';
import { acquireAdvisoryXactLock, ADVISORY_LOCKS } from '../../db/pg-utils.js';
import type { AuditRow } from '../m1-platform/core/audit-diff.js';
import { AuditService } from '../m1-platform/core/audit.service.js';
import {
  CallerVerificationService,
  type VerifiedWriterCaller,
} from '../m1-platform/core/caller-verification.service.js';
import { CatalogService } from '../m1-platform/core/catalog.service.js';
import { PermissionService } from '../m1-platform/core/permission.service.js';
import { inScope, ScopeService, type UserScope } from '../m1-platform/core/scope.service.js';
import { BranchesService } from '../m2-customers/branches.service.js';
import { ContactsService } from '../m2-customers/contacts.service.js';
import { CustomersService } from '../m2-customers/customers.service.js';
import { SlaLevelsService } from '../m4-sla-config/sla-levels.service.js';
import type { EquipmentModuleRow, EquipmentRow } from './equipment-dto.js';
import { EquipmentService } from './equipment.service.js';
import {
  CONTACT_IMPORT_COLUMNS,
  EQUIPMENT_IMPORT_COLUMNS,
  EQUIPMENT_SENSITIVE_IMPORT_KEYS,
  MODULE_IMPORT_COLUMNS,
} from './import-columns.js';
import { equipment, equipmentContacts, equipmentModules } from './schema.js';

export const EXCEL_IMPORT_MAX_CONCURRENT = 2;
export const EQUIPMENT_IMPORT_MAX_CONCURRENT = Symbol('EQUIPMENT_IMPORT_MAX_CONCURRENT');
export const MODULE_TEXT_MAX_LENGTH = 1_000;

const MAX_CONTACTS_PER_EQUIPMENT = 200;
const MODULE_INSERT_BATCH_SIZE = 500;
const CONTACT_LINK_INSERT_BATCH_SIZE = 1_000;
const AUDIT_WRITE_BATCH_SIZE = 1_000;
const YMD_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const DECIMAL_REGEX = /^-?\d+(\.\d+)?$/;
const emailValidator = z.email().max(254);

const EQUIPMENT_DATE_FIELDS = [
  'install_date',
  'service_date',
  'relocation_date',
  'manufacture_date',
  'ship_date',
  'warranty_start',
  'warranty_end',
] as const;

const EQUIPMENT_TEXT_MAX_LENGTHS: ReadonlyArray<readonly [string, number]> = [
  ['terminal_no', 100],
  ['model', 200],
  ['manufacturer', 200],
  ['distributor', 200],
  ['contract_no', 100],
  ['software_version', 200],
  ['firmware_version', 200],
  ['os_version', 200],
  ['note', 2000],
];

const EQUIPMENT_PRICE_FIELDS = [
  'list_price',
  'sales_price',
  'settlement_price',
  'cost_price',
] as const;

function isValidYmd(value: string): boolean {
  if (!YMD_REGEX.test(value)) {
    return false;
  }
  const [yStr, mStr, dStr] = value.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() + 1 === m && dt.getUTCDate() === d;
}

function parseNonNegativePrice(raw: string): number | null {
  if (!DECIMAL_REGEX.test(raw)) {
    return null;
  }
  const num = Number(raw);
  if (
    !Number.isFinite(num) ||
    num < 0 ||
    num > 999_999_999_999.99 ||
    Math.round(num * 100) / 100 !== num
  ) {
    return null;
  }
  return num;
}

export function normalizeLookupKey(name: string): string {
  return name
    .normalize('NFC')
    .replace(/^[\s']+/, '')
    .trimEnd()
    .toLowerCase();
}

function lookupNameCell(cell: string | null | undefined): string | null {
  if (cell === null || cell === undefined || normalizeLookupKey(cell) === '') {
    return null;
  }
  return cell;
}

function isSerialNoConflictApiError(err: unknown): err is ApiError {
  return (
    err instanceof ApiError &&
    err.status === 409 &&
    err.code === 'CONFLICT' &&
    err.details?.['field'] === 'serial_no'
  );
}

function pushToMapArray<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const existing = map.get(key);
  if (existing) {
    existing.push(value);
  } else {
    map.set(key, [value]);
  }
}

function resolveCatalogCandidate(
  group: CatalogGroup,
  items: readonly CatalogItemDto[],
  rawValue: string,
): string {
  const lower = rawValue.toLowerCase();
  const byCode = items.find((item) => item.code.toLowerCase() === lower);
  if (byCode) {
    return byCode.code;
  }

  const legacyMap = CATALOG_LEGACY_CODES[group];
  if (legacyMap) {
    const legacyTarget = legacyMap[rawValue.toUpperCase()];
    if (legacyTarget !== undefined) {
      return legacyTarget;
    }
  }

  const byLabelEn = items.find(
    (item) => item.label_en.normalize('NFC').trim().toLowerCase() === lower,
  );
  if (byLabelEn) {
    return byLabelEn.code;
  }

  // Chỉ mở cho giới tính. Nhãn tiếng Việt của nhóm khác quản trị sửa được và có thể trùng nhau.
  if (group === 'GENDER') {
    const normalizedRaw = (normalizeText(rawValue) ?? '').toLowerCase();
    const byLabelVi = items.find(
      (item) => (normalizeText(item.label_vi) ?? '').toLowerCase() === normalizedRaw,
    );
    if (byLabelVi) {
      return byLabelVi.code;
    }
  }

  return rawValue;
}

function toModuleAuditPayload(mod: EquipmentModuleRow): Record<string, unknown> {
  return {
    parent_id: mod.parent_id,
    sparepart_code: mod.sparepart_code,
    description: mod.description,
    brand: mod.brand,
    model_type: mod.model_type,
    serial_no: mod.serial_no,
    factory_serial_no: mod.factory_serial_no,
    hardware_version: mod.hardware_version,
    software_version: mod.software_version,
    made_date: mod.made_date,
    warranty_start: mod.warranty_start,
    warranty_end: mod.warranty_end,
    ticket_id: mod.ticket_id,
  };
}

interface ValidatedEquipmentRow {
  excelRow: number;
  serialNo: string;
  existingEquipment: EquipmentRow | null;
  customerId: number;
  customerName: string;
  stationId: number;
  existingBranchId: number | null;
  missingBranchKey: string | null;
  branchName: string | null;
  branchAddress: string | null;
  branchTypeRaw: string | null;
  branchTypeCanonical: BranchType | null;
  slaLevelId: number | null;
  equipmentType: string;
  equipmentStatus: string | null;
  serviceStatus: string | null;
  os: string | null;
  terminalNo: string | null;
  model: string | null;
  manufacturer: string | null;
  distributor: string | null;
  contractNo: string | null;
  dates: Record<(typeof EQUIPMENT_DATE_FIELDS)[number], string | null>;
  softwareVersion: string | null;
  firmwareVersion: string | null;
  osVersion: string | null;
  note: string | null;
  biosPassword: string | null;
  prices: Record<(typeof EQUIPMENT_PRICE_FIELDS)[number], number | null>;
}

interface MissingBranchGroup {
  key: string;
  customerId: number;
  customerName: string;
  branchName: string;
  address: string | null;
  addressNormLower: string | null;
  typeCanonical: BranchType | null;
  typeRawNormLower: string | null;
}

interface ParsedModuleCandidate {
  excelRow: number;
  equipmentId: number | null;
  sparepartCode: string | null;
  serialNo: string | null;
  description: string | null;
  brand: string | null;
  modelType: string | null;
  factorySerialNo: string | null;
  hardwareVersion: string | null;
  softwareVersion: string | null;
  madeDate: string | null;
  warrantyStart: string | null;
  warrantyEnd: string | null;
  errors: ImportErrorItem[];
}

interface ValidatedContactRow {
  excelRow: number;
  equipmentId: number;
  customerId: number;
  existingContactId: number | null;
  contactKey: string;
  name: string;
  gender: ContactGender;
  title: string | null;
  duty: string | null;
  officePhone: string | null;
  mobilePhone: string;
  homePhone: string | null;
  email: string | null;
}

@Injectable()
export class EquipmentImportService {
  private activeImports = 0;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(EQUIPMENT_IMPORT_MAX_CONCURRENT) private readonly maxConcurrentImports: number,
    private readonly scopeService: ScopeService,
    private readonly permissionService: PermissionService,
    private readonly catalogService: CatalogService,
    private readonly auditService: AuditService,
    private readonly callerVerification: CallerVerificationService,
    private readonly customersService: CustomersService,
    private readonly branchesService: BranchesService,
    private readonly contactsService: ContactsService,
    private readonly slaLevelsService: SlaLevelsService,
    private readonly equipmentService: EquipmentService,
  ) {}

  private async withImportSlot<T>(fn: () => Promise<T>): Promise<T> {
    if (this.activeImports >= this.maxConcurrentImports) {
      throw new ApiError(429, 'RATE_LIMITED', 'Too many concurrent import operations');
    }
    this.activeImports += 1;
    try {
      return await fn();
    } finally {
      this.activeImports -= 1;
    }
  }

  private canViewSensitive(caller: WriteCaller, perms: readonly string[]): boolean {
    return caller.actor.source !== 'APP' && perms.includes('equipment.view_sensitive');
  }

  private resolveAndAssertCatalog(
    group: CatalogGroup,
    items: readonly CatalogItemDto[],
    rawValue: string,
    opts: { current?: string | null; field: string },
  ): { ok: true; code: string } | { ok: false; code: string; message: string } {
    const candidate = resolveCatalogCandidate(group, items, rawValue);
    try {
      const canonical = this.catalogService.assertCodeFromItems(items, group, candidate, opts);
      return { ok: true, code: canonical };
    } catch (err: unknown) {
      if (err instanceof ApiError) {
        return { ok: false, code: err.code, message: err.message };
      }
      throw err;
    }
  }

  private async runTx<T>(
    dryRun: boolean,
    caller: WriteCaller,
    fn: (tx: Db, verified: VerifiedWriterCaller | null) => Promise<T>,
  ): Promise<T> {
    if (dryRun) {
      return this.db.transaction(
        async (tx) => {
          await tx.execute(sql`SET LOCAL statement_timeout = '120s'`);
          return fn(tx, null);
        },
        {
          isolationLevel: 'repeatable read',
          accessMode: 'read only',
        },
      );
    }
    return this.callerVerification.runAdminTx(this.db, async (tx) => {
      const verified = await this.callerVerification.verifyWriterInTx(
        tx,
        caller,
        'equipment.manage',
      );
      await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);
      await tx.execute(sql`SET LOCAL statement_timeout = '120s'`);
      return fn(tx, verified);
    });
  }

  private async loadEquipmentBySerials(
    tx: Db,
    serialNos: readonly string[],
    lockForUpdate: boolean,
  ): Promise<EquipmentRow[]> {
    const unique = Array.from(new Set(serialNos));
    if (unique.length === 0) {
      return [];
    }
    const baseQuery = tx
      .select()
      .from(equipment)
      .where(inArray(equipment.serial_no, unique))
      .orderBy(asc(equipment.id));
    return lockForUpdate ? baseQuery.for('update') : baseQuery;
  }

  private async loadScopedEquipmentBySerials(
    tx: Db,
    serialNos: readonly string[],
    callerScope: UserScope,
    lockForUpdate: boolean,
  ): Promise<EquipmentRow[]> {
    const unique = Array.from(new Set(serialNos));
    if (unique.length === 0 || (!callerScope.allStations && callerScope.stationIds.length === 0)) {
      return [];
    }
    const whereClause = callerScope.allStations
      ? inArray(equipment.serial_no, unique)
      : and(
          inArray(equipment.serial_no, unique),
          inArray(equipment.station_id, callerScope.stationIds),
        );
    const baseQuery = tx.select().from(equipment).where(whereClause).orderBy(asc(equipment.id));
    return lockForUpdate ? baseQuery.for('update') : baseQuery;
  }

  /**
   * Makes imports for the same customer take turns from "is it there?" to the commit, so that two of
   * them cannot both create the same contact or branch (#277). Call it right before that read, and
   * never for a dry run.
   *
   * Lock order: existing `equipment` rows first (by ascending id), then these locks by ascending
   * customer id, and only then the writes — with new `equipment` inserts sorted by ascending
   * `serial_no` (`<`/`>`) so concurrent files creating overlapping serial numbers cannot deadlock
   * (#284). Whoever holds one of these locks must not lock another existing `equipment` row.
   */
  private async lockCustomersForImport(tx: Db, customerIds: Iterable<number>): Promise<void> {
    for (const customerId of [...new Set(customerIds)].sort((a, b) => a - b)) {
      await acquireAdvisoryXactLock(tx, [ADVISORY_LOCKS.M2_IMPORT_CUSTOMER_NS, customerId]);
    }
  }

  private async writeAuditBatched(
    tx: Db,
    actor: WriteCaller['actor'],
    rows: readonly AuditRow[],
  ): Promise<void> {
    for (let i = 0; i < rows.length; i += AUDIT_WRITE_BATCH_SIZE) {
      const chunk = rows.slice(i, i + AUDIT_WRITE_BATCH_SIZE);
      await this.auditService.write(tx, actor, chunk);
    }
  }

  private rethrowWriteError(err: unknown): never {
    if (err instanceof ApiError) {
      throw new Error(`Unexpected error during import write: ${err.code}`, { cause: err });
    }
    throw err;
  }

  async importEquipment(
    file: Express.Multer.File | undefined,
    form: EquipmentImportForm,
    caller: WriteCaller,
  ): Promise<ImportResult> {
    return this.withImportSlot(async () => {
      const validFile = assertValidXlsxFile(file);

      // Pre-check create_missing_branches permission before parsing rows (Plan line 393).
      const prePerms = await this.permissionService.permissionsOf(caller.userId);
      if (form.create_missing_branches && !prePerms.includes('customer.manage')) {
        throw new ApiError(
          403,
          'FORBIDDEN',
          'Permission customer.manage is required when create_missing_branches is enabled',
        );
      }

      const preCanViewSensitive = this.canViewSensitive(caller, prePerms);
      let hasSensitiveColumn = false;

      const parsed = await parseSheetDetailed(validFile.buffer, EQUIPMENT_IMPORT_COLUMNS, {
        onHeadersParsed: (presentColumns) => {
          // Pre-check sensitive columns BEFORE row checks & BEFORE the 20,000-row limit (Astra 3).
          hasSensitiveColumn = Array.from(presentColumns).some((col) =>
            EQUIPMENT_SENSITIVE_IMPORT_KEYS.has(col),
          );
          if (hasSensitiveColumn && !preCanViewSensitive) {
            throw new ApiError(
              403,
              'FORBIDDEN',
              'Insufficient permissions to import sensitive equipment fields',
            );
          }
        },
      });

      // Count serial_no occurrences in file (exact case-sensitive after single normalizeText).
      const serialCounts = new Map<string, number>();
      for (const row of parsed.rows) {
        const sn = row.cells['serial_no'];
        if (sn !== null && sn !== undefined && !sn.startsWith("'")) {
          serialCounts.set(sn, (serialCounts.get(sn) ?? 0) + 1);
        }
      }
      const uniqueSerials = Array.from(serialCounts.keys());

      return this.runTx(form.dry_run, caller, async (tx, verified) => {
        const callerPerms =
          verified !== null
            ? verified.callerPermissions
            : await this.permissionService.permissionsOf(caller.userId, tx);
        const callerScope =
          verified !== null
            ? verified.callerScope
            : await this.scopeService.forUser(caller.userId, tx);

        if (form.create_missing_branches && !callerPerms.includes('customer.manage')) {
          throw new ApiError(
            403,
            'FORBIDDEN',
            'Permission customer.manage is required when create_missing_branches is enabled',
          );
        }

        const canViewSensitive = this.canViewSensitive(caller, callerPerms);
        if (hasSensitiveColumn && !canViewSensitive) {
          throw new ApiError(
            403,
            'FORBIDDEN',
            'Insufficient permissions to import sensitive equipment fields',
          );
        }

        // Lock all targeted existing equipment rows in ascending id order AFTER caller verification.
        const existingEqRows = await this.loadEquipmentBySerials(tx, uniqueSerials, !form.dry_run);
        const existingBySerial = new Map<string, EquipmentRow>(
          existingEqRows.map((r) => [r.serial_no, r]),
        );

        // Load reference lookups via module services in the same locked transaction.
        const [
          allCustomers,
          allStations,
          allSlaLevels,
          eqTypeCatalog,
          eqStatusCatalog,
          svcStatusCatalog,
          osCatalog,
          branchTypeCatalog,
        ] = await Promise.all([
          this.customersService.findAllSummaries(tx),
          this.scopeService.listAllStationSummaries(tx),
          this.slaLevelsService.findAllSummaries(tx),
          this.catalogService.listInTx(tx, 'EQUIPMENT_TYPE', true),
          this.catalogService.listInTx(tx, 'EQUIPMENT_STATUS', true),
          this.catalogService.listInTx(tx, 'SERVICE_STATUS', true),
          this.catalogService.listInTx(tx, 'OS', true),
          this.catalogService.listInTx(tx, 'BRANCH_TYPE', true),
        ]);

        const customersByLower = new Map<string, Array<{ id: number; name: string }>>();
        for (const c of allCustomers) {
          pushToMapArray(customersByLower, normalizeLookupKey(c.name), c);
        }

        const stationsByLower = new Map<string, Array<{ id: number; name: string }>>();
        for (const s of allStations) {
          pushToMapArray(stationsByLower, normalizeLookupKey(s.name), s);
        }

        const slaByLower = new Map<string, Array<{ id: number; name: string; active: boolean }>>();
        for (const l of allSlaLevels) {
          pushToMapArray(slaByLower, normalizeLookupKey(l.name), l);
        }

        // Load which existing equipment have linked contacts (for EQUIPMENT_HAS_CONTACTS check).
        const existingEqIds = existingEqRows.map((r) => r.id);
        const linkedContactEqRows =
          existingEqIds.length > 0
            ? await tx
                .select({ equipment_id: equipmentContacts.equipment_id })
                .from(equipmentContacts)
                .where(inArray(equipmentContacts.equipment_id, existingEqIds))
            : [];
        const existingEqWithContacts = new Set(linkedContactEqRows.map((r) => r.equipment_id));

        // Load branches for all customers referenced in the file.
        const referencedCustomerIds = new Set<number>();
        for (const row of parsed.rows) {
          const custName = lookupNameCell(row.cells['customer_name']);
          if (custName !== null) {
            const matches = customersByLower.get(normalizeLookupKey(custName));
            if (matches && matches.length === 1) {
              referencedCustomerIds.add(matches[0]!.id);
            }
          }
        }
        if (!form.dry_run && form.create_missing_branches) {
          await this.lockCustomersForImport(tx, referencedCustomerIds);
        }
        const existingBranches = await this.branchesService.findAllByCustomerIds(
          Array.from(referencedCustomerIds),
          tx,
        );
        const branchesByCustomerAndLower = new Map<
          string,
          Array<{ id: number; customer_id: number; name: string }>
        >();
        for (const b of existingBranches) {
          pushToMapArray(
            branchesByCustomerAndLower,
            `${b.customer_id}:${normalizeLookupKey(b.name)}`,
            b,
          );
        }

        const allErrors: ImportErrorItem[] = [];
        const validRows: ValidatedEquipmentRow[] = [];

        for (const parsedRow of parsed.rows) {
          const rowErrors: ImportErrorItem[] = [...parsedRow.errors];
          const parseErrCols = new Set(parsedRow.errors.map((e) => e.column));
          const cells = parsedRow.cells;
          const excelRow = parsedRow.row;

          const serialNo = cells['serial_no'] ?? null;
          const customerNameCell = lookupNameCell(cells['customer_name']);
          const stationNameCell = lookupNameCell(cells['station_name']);

          let serialValid = false;
          if (!parseErrCols.has('serial_no')) {
            if (serialNo === null) {
              rowErrors.push({
                row: excelRow,
                column: 'serial_no',
                code: 'VALIDATION_FAILED',
                message: 'serial_no is required',
              });
            } else if (serialNo.startsWith("'")) {
              rowErrors.push({
                row: excelRow,
                column: 'serial_no',
                code: 'VALIDATION_FAILED',
                message: 'serial_no must not start with a leading apostrophe after normalization',
              });
            } else if (serialNo.length > 100) {
              rowErrors.push({
                row: excelRow,
                column: 'serial_no',
                code: 'VALIDATION_FAILED',
                message: 'serial_no must not exceed 100 characters',
              });
            } else if ((serialCounts.get(serialNo) ?? 0) > 1) {
              rowErrors.push({
                row: excelRow,
                column: 'serial_no',
                code: 'DUPLICATE_IN_FILE',
                message: 'Duplicate serial_no in file',
              });
            } else {
              serialValid = true;
            }
          }

          const existingEq =
            serialValid && serialNo !== null ? (existingBySerial.get(serialNo) ?? null) : null;
          if (existingEq !== null && !inScope(callerScope, existingEq.station_id)) {
            rowErrors.push({
              row: excelRow,
              column: 'serial_no',
              code: 'OUT_OF_SCOPE',
              message: 'Existing equipment is outside caller station scope',
            });
            // Stop evaluating immediately so no fields/links of out-of-scope equipment leak (Item 2).
            allErrors.push(...rowErrors);
            continue;
          }

          // Resolve station & check scope BEFORE inspecting cross-entity fields of existingEq.
          let stationId: number | null = null;
          if (stationNameCell === null) {
            rowErrors.push({
              row: excelRow,
              column: 'station_name',
              code: 'VALIDATION_FAILED',
              message: 'station_name is required',
            });
          } else {
            const matches = stationsByLower.get(normalizeLookupKey(stationNameCell)) ?? [];
            if (matches.length === 0) {
              rowErrors.push({
                row: excelRow,
                column: 'station_name',
                code: 'REF_NOT_FOUND',
                message: 'Station not found',
              });
            } else if (matches.length > 1) {
              rowErrors.push({
                row: excelRow,
                column: 'station_name',
                code: 'REF_AMBIGUOUS',
                message: 'Multiple stations match the given name',
              });
            } else if (!inScope(callerScope, matches[0]!.id)) {
              rowErrors.push({
                row: excelRow,
                column: 'station_name',
                code: 'OUT_OF_SCOPE',
                message: 'Station is outside caller station scope',
              });
              // Stop evaluating immediately after OUT_OF_SCOPE (Item 2).
              allErrors.push(...rowErrors);
              continue;
            } else {
              stationId = matches[0]!.id;
            }
          }

          // Resolve customer
          let customer: { id: number; name: string } | null = null;
          if (customerNameCell === null) {
            rowErrors.push({
              row: excelRow,
              column: 'customer_name',
              code: 'VALIDATION_FAILED',
              message: 'customer_name is required',
            });
          } else {
            const matches = customersByLower.get(normalizeLookupKey(customerNameCell)) ?? [];
            if (matches.length === 0) {
              rowErrors.push({
                row: excelRow,
                column: 'customer_name',
                code: 'REF_NOT_FOUND',
                message: 'Customer not found',
              });
            } else if (matches.length > 1) {
              rowErrors.push({
                row: excelRow,
                column: 'customer_name',
                code: 'REF_AMBIGUOUS',
                message: 'Multiple customers match the given name',
              });
            } else {
              customer = matches[0]!;
            }
          }

          // Task 7 cross-entity checks on update (changing customer with linked contacts or mismatched preserved branch)
          const branchNameCell = lookupNameCell(cells['branch_name']);
          if (existingEq !== null && customer !== null && customer.id !== existingEq.customer_id) {
            if (existingEqWithContacts.has(existingEq.id)) {
              rowErrors.push({
                row: excelRow,
                column: 'customer_name',
                code: 'EQUIPMENT_HAS_CONTACTS',
                message: 'Cannot change customer while contacts are still linked to this equipment',
              });
            }
            if (branchNameCell === null && existingEq.branch_id !== null) {
              rowErrors.push({
                row: excelRow,
                column: 'branch_name',
                code: 'BRANCH_NOT_OF_CUSTOMER',
                message: 'Existing branch does not belong to the new customer',
              });
            }
          }

          // Resolve SLA level
          const slaNameCell = lookupNameCell(cells['sla_level_name']);
          let slaLevelId: number | null = null;
          if (slaNameCell !== null) {
            const matches = slaByLower.get(normalizeLookupKey(slaNameCell)) ?? [];
            if (matches.length === 0) {
              rowErrors.push({
                row: excelRow,
                column: 'sla_level_name',
                code: 'REF_NOT_FOUND',
                message: 'SLA level not found',
              });
            } else if (matches.length > 1) {
              rowErrors.push({
                row: excelRow,
                column: 'sla_level_name',
                code: 'REF_AMBIGUOUS',
                message: 'Multiple SLA levels match the given name',
              });
            } else if (!matches[0]!.active && matches[0]!.id !== existingEq?.sla_level_id) {
              // Chỉ cấm gán mới mức đã ngừng; tệp xuất ghi sẵn tên mức máy đang gắn.
              rowErrors.push({
                row: excelRow,
                column: 'sla_level_name',
                code: 'SLA_LEVEL_INVALID',
                message: 'SLA level is inactive',
              });
            } else {
              slaLevelId = matches[0]!.id;
            }
          } else if (existingEq !== null) {
            // Ô trống giữ mức đang gắn, kể cả đã ngừng (#166).
            slaLevelId = existingEq.sla_level_id;
          }

          // Resolve Branch (D52, D54)
          let existingBranchId: number | null = null;
          let missingBranchKey: string | null = null;
          let branchAddress: string | null = null;
          let branchTypeRaw: string | null = null;
          let branchTypeCanonical: BranchType | null = null;

          if (branchNameCell !== null && customer !== null) {
            const branchLookupKey = `${customer.id}:${normalizeLookupKey(branchNameCell)}`;
            const matches = branchesByCustomerAndLower.get(branchLookupKey) ?? [];
            if (matches.length === 1) {
              existingBranchId = matches[0]!.id;
            } else if (matches.length > 1) {
              rowErrors.push({
                row: excelRow,
                column: 'branch_name',
                code: 'REF_AMBIGUOUS',
                message: 'Multiple branches match the given name for this customer',
              });
            } else if (!form.create_missing_branches) {
              rowErrors.push({
                row: excelRow,
                column: 'branch_name',
                code: 'REF_NOT_FOUND',
                message: 'Branch not found for this customer',
              });
            } else {
              missingBranchKey = branchLookupKey;
              if (branchNameCell.length > 200) {
                rowErrors.push({
                  row: excelRow,
                  column: 'branch_name',
                  code: 'VALIDATION_FAILED',
                  message: 'branch_name must not exceed 200 characters',
                });
              }
              const rawAddr = cells['branch_address'] ?? null;
              if (rawAddr !== null && rawAddr.length > 500) {
                rowErrors.push({
                  row: excelRow,
                  column: 'branch_address',
                  code: 'VALIDATION_FAILED',
                  message: 'branch_address must not exceed 500 characters',
                });
              } else {
                branchAddress = rawAddr;
              }
              const rawBrType = cells['branch_type'] ?? null;
              if (rawBrType !== null) {
                branchTypeRaw = rawBrType;
                const check = this.resolveAndAssertCatalog(
                  'BRANCH_TYPE',
                  branchTypeCatalog,
                  rawBrType,
                  { field: 'branch_type' },
                );
                if (!check.ok) {
                  rowErrors.push({
                    row: excelRow,
                    column: 'branch_type',
                    code: check.code,
                    message: check.message,
                  });
                } else {
                  branchTypeCanonical = check.code as BranchType;
                }
              }
            }
          }

          // Validate equipment_type (resolve label_en / legacy code BEFORE checking code length, Astra 6).
          const eqTypeCell = cells['equipment_type'] ?? null;
          let canonicalEqType: string | null = null;
          if (eqTypeCell === null) {
            if (existingEq === null) {
              rowErrors.push({
                row: excelRow,
                column: 'equipment_type',
                code: 'VALIDATION_FAILED',
                message: 'equipment_type is required when creating equipment',
              });
            } else {
              canonicalEqType = existingEq.equipment_type;
            }
          } else {
            const check = this.resolveAndAssertCatalog(
              'EQUIPMENT_TYPE',
              eqTypeCatalog,
              eqTypeCell,
              {
                current: existingEq?.equipment_type ?? null,
                field: 'equipment_type',
              },
            );
            if (!check.ok) {
              rowErrors.push({
                row: excelRow,
                column: 'equipment_type',
                code: check.code,
                message: check.message,
              });
            } else if (check.code.length > 40) {
              rowErrors.push({
                row: excelRow,
                column: 'equipment_type',
                code: 'VALIDATION_FAILED',
                message: 'equipment_type must not exceed 40 characters',
              });
            } else {
              canonicalEqType = check.code;
            }
          }

          // Validate equipment_status
          const eqStatusCell = cells['equipment_status'] ?? null;
          let canonicalEqStatus: string | null = existingEq?.equipment_status ?? null;
          if (eqStatusCell !== null) {
            const check = this.resolveAndAssertCatalog(
              'EQUIPMENT_STATUS',
              eqStatusCatalog,
              eqStatusCell,
              { current: existingEq?.equipment_status ?? null, field: 'equipment_status' },
            );
            if (!check.ok) {
              rowErrors.push({
                row: excelRow,
                column: 'equipment_status',
                code: check.code,
                message: check.message,
              });
            } else {
              canonicalEqStatus = check.code;
            }
          }

          // Validate service_status
          const svcStatusCell = cells['service_status'] ?? null;
          let canonicalSvcStatus: string | null = existingEq?.service_status ?? null;
          if (svcStatusCell !== null) {
            const check = this.resolveAndAssertCatalog(
              'SERVICE_STATUS',
              svcStatusCatalog,
              svcStatusCell,
              { current: existingEq?.service_status ?? null, field: 'service_status' },
            );
            if (!check.ok) {
              rowErrors.push({
                row: excelRow,
                column: 'service_status',
                code: check.code,
                message: check.message,
              });
            } else {
              canonicalSvcStatus = check.code;
            }
          }

          // Validate os
          const osCell = cells['os'] ?? null;
          let canonicalOs: string | null = existingEq?.os ?? null;
          if (osCell !== null) {
            const check = this.resolveAndAssertCatalog('OS', osCatalog, osCell, {
              current: existingEq?.os ?? null,
              field: 'os',
            });
            if (!check.ok) {
              rowErrors.push({
                row: excelRow,
                column: 'os',
                code: check.code,
                message: check.message,
              });
            } else {
              canonicalOs = check.code;
            }
          }

          // Validate text field lengths (skip columns that already failed CELL_MUST_BE_TEXT)
          for (const [field, maxLen] of EQUIPMENT_TEXT_MAX_LENGTHS) {
            if (parseErrCols.has(field)) {
              continue;
            }
            const val = cells[field] ?? null;
            if (val !== null && val.length > maxLen) {
              rowErrors.push({
                row: excelRow,
                column: field,
                code: 'VALIDATION_FAILED',
                message: `${field} must not exceed ${maxLen} characters`,
              });
            }
          }

          // Validate dates
          const parsedDates = {} as Record<(typeof EQUIPMENT_DATE_FIELDS)[number], string | null>;
          for (const field of EQUIPMENT_DATE_FIELDS) {
            const val = cells[field] ?? null;
            if (val !== null) {
              if (!isValidYmd(val)) {
                rowErrors.push({
                  row: excelRow,
                  column: field,
                  code: 'VALIDATION_FAILED',
                  message: `${field} must be a valid YYYY-MM-DD date`,
                });
                parsedDates[field] = null;
              } else {
                parsedDates[field] = val;
              }
            } else {
              parsedDates[field] = null;
            }
          }

          // Validate bios_password (NEVER include value in error message!)
          const biosCell = cells['bios_password'] ?? null;
          if (biosCell !== null && biosCell.length > 256) {
            rowErrors.push({
              row: excelRow,
              column: 'bios_password',
              code: 'VALIDATION_FAILED',
              message: 'bios_password must not exceed 256 characters',
            });
          }

          // Validate price fields
          const parsedPrices = {} as Record<(typeof EQUIPMENT_PRICE_FIELDS)[number], number | null>;
          for (const field of EQUIPMENT_PRICE_FIELDS) {
            const raw = cells[field] ?? null;
            if (raw !== null) {
              const num = parseNonNegativePrice(raw);
              if (num === null) {
                rowErrors.push({
                  row: excelRow,
                  column: field,
                  code: 'VALIDATION_FAILED',
                  message: `${field} must be a non-negative number with at most 2 decimal places`,
                });
                parsedPrices[field] = null;
              } else {
                parsedPrices[field] = num;
              }
            } else {
              parsedPrices[field] = null;
            }
          }

          if (rowErrors.length > 0) {
            allErrors.push(...rowErrors);
            continue;
          }

          validRows.push({
            excelRow,
            serialNo: serialNo!,
            existingEquipment: existingEq,
            customerId: customer!.id,
            customerName: customer!.name,
            stationId: stationId!,
            existingBranchId,
            missingBranchKey,
            branchName: branchNameCell,
            branchAddress,
            branchTypeRaw,
            branchTypeCanonical,
            slaLevelId,
            equipmentType: canonicalEqType!,
            equipmentStatus: canonicalEqStatus,
            serviceStatus: canonicalSvcStatus,
            os: canonicalOs,
            terminalNo: cells['terminal_no'] ?? null,
            model: cells['model'] ?? null,
            manufacturer: cells['manufacturer'] ?? null,
            distributor: cells['distributor'] ?? null,
            contractNo: cells['contract_no'] ?? null,
            dates: parsedDates,
            softwareVersion: cells['software_version'] ?? null,
            firmwareVersion: cells['firmware_version'] ?? null,
            osVersion: cells['os_version'] ?? null,
            note: cells['note'] ?? null,
            biosPassword: biosCell,
            prices: parsedPrices,
          });
        }

        const selectedRows =
          form.mode === 'ALL_OR_NOTHING' && allErrors.length > 0 ? [] : validRows;

        // D52 branch grouping & warnings from selectedRows in ascending Excel row order.
        const missingBranchGroups: MissingBranchGroup[] = [];
        const groupByKey = new Map<string, MissingBranchGroup>();
        const warnings: ImportWarningItem[] = [];

        for (const row of selectedRows) {
          if (row.missingBranchKey === null || row.branchName === null) {
            continue;
          }
          const existingGroup = groupByKey.get(row.missingBranchKey);
          if (!existingGroup) {
            const group: MissingBranchGroup = {
              key: row.missingBranchKey,
              customerId: row.customerId,
              customerName: row.customerName,
              branchName: row.branchName,
              address: row.branchAddress,
              addressNormLower: row.branchAddress !== null ? row.branchAddress.toLowerCase() : null,
              typeCanonical: row.branchTypeCanonical,
              typeRawNormLower: row.branchTypeRaw !== null ? row.branchTypeRaw.toLowerCase() : null,
            };
            groupByKey.set(row.missingBranchKey, group);
            missingBranchGroups.push(group);
          } else {
            if (row.branchAddress !== null) {
              const addrLower = row.branchAddress.toLowerCase();
              if (existingGroup.address === null) {
                existingGroup.address = row.branchAddress;
                existingGroup.addressNormLower = addrLower;
              } else if (addrLower !== existingGroup.addressNormLower) {
                warnings.push({
                  row: row.excelRow,
                  column: 'branch_address',
                  code: 'BRANCH_VALUE_MISMATCH',
                  message: 'branch_address differs from the first non-empty value for this branch',
                });
              }
            }

            if (row.branchTypeRaw !== null) {
              const typeLower = row.branchTypeRaw.toLowerCase();
              if (existingGroup.typeRawNormLower === null) {
                existingGroup.typeRawNormLower = typeLower;
                existingGroup.typeCanonical = row.branchTypeCanonical;
              } else if (typeLower !== existingGroup.typeRawNormLower) {
                warnings.push({
                  row: row.excelRow,
                  column: 'branch_type',
                  code: 'BRANCH_VALUE_MISMATCH',
                  message: 'branch_type differs from the first non-empty value for this branch',
                });
              }
            }
          }
        }

        const branchesCreated: ImportCreatedBranch[] = missingBranchGroups.map((g) => ({
          customer_name: g.customerName,
          branch_name: g.branchName,
        }));

        let importedRows = 0;
        let created = 0;
        let updated = 0;

        if (!form.dry_run && selectedRows.length > 0) {
          try {
            const createdBranchIdByKey = new Map<string, number>();
            for (const group of missingBranchGroups) {
              const createdBranch = await this.branchesService.createInTx(
                tx,
                group.customerId,
                {
                  name: group.branchName,
                  address: group.address,
                  type: group.typeCanonical,
                  cit_company: null,
                  latitude: null,
                  longitude: null,
                },
                caller,
                { customerVerified: true, branchTypeItems: branchTypeCatalog },
              );
              createdBranchIdByKey.set(group.key, createdBranch.id);
            }

            const sortedCreates = selectedRows
              .filter((row) => row.existingEquipment === null)
              .sort((a, b) => (a.serialNo < b.serialNo ? -1 : a.serialNo > b.serialNo ? 1 : 0));
            let nextCreateIndex = 0;
            const rowsToWrite = selectedRows.map((row) =>
              row.existingEquipment === null ? sortedCreates[nextCreateIndex++]! : row,
            );

            const equipmentAuditRows: AuditRow[] = [];

            for (const row of rowsToWrite) {
              const ex = row.existingEquipment;
              const resolvedBranchId =
                row.missingBranchKey !== null
                  ? createdBranchIdByKey.get(row.missingBranchKey)!
                  : row.existingBranchId !== null
                    ? row.existingBranchId
                    : (ex?.branch_id ?? null);

              if (ex === null) {
                const createInput: CreateEquipmentInput = {
                  serial_no: row.serialNo,
                  terminal_no: row.terminalNo,
                  equipment_type: row.equipmentType,
                  model: row.model,
                  manufacturer: row.manufacturer,
                  distributor: row.distributor,
                  customer_id: row.customerId,
                  branch_id: resolvedBranchId,
                  station_id: row.stationId,
                  equipment_status: row.equipmentStatus,
                  service_status: row.serviceStatus,
                  sla_level_id: row.slaLevelId,
                  contract_no: row.contractNo,
                  install_date: row.dates.install_date,
                  service_date: row.dates.service_date,
                  relocation_date: row.dates.relocation_date,
                  manufacture_date: row.dates.manufacture_date,
                  ship_date: row.dates.ship_date,
                  warranty_start: row.dates.warranty_start,
                  warranty_end: row.dates.warranty_end,
                  software_version: row.softwareVersion,
                  firmware_version: row.firmwareVersion,
                  os: row.os,
                  os_version: row.osVersion,
                  note: row.note,
                  ...(canViewSensitive
                    ? {
                        bios_password: row.biosPassword ?? undefined,
                        list_price: row.prices.list_price,
                        sales_price: row.prices.sales_price,
                        settlement_price: row.prices.settlement_price,
                        cost_price: row.prices.cost_price,
                      }
                    : {}),
                };
                const { auditRows } = await this.equipmentService.createRowInTx(
                  tx,
                  createInput,
                  caller,
                  { canViewSensitive },
                );
                equipmentAuditRows.push(...auditRows);
                created += 1;
                importedRows += 1;
              } else {
                const updateInput: CreateEquipmentInput = {
                  serial_no: row.serialNo,
                  terminal_no: row.terminalNo ?? ex.terminal_no,
                  equipment_type: row.equipmentType,
                  model: row.model ?? ex.model,
                  manufacturer: row.manufacturer ?? ex.manufacturer,
                  distributor: row.distributor ?? ex.distributor,
                  customer_id: row.customerId,
                  branch_id: resolvedBranchId,
                  station_id: row.stationId,
                  equipment_status: row.equipmentStatus,
                  service_status: row.serviceStatus,
                  sla_level_id: row.slaLevelId,
                  contract_no: row.contractNo ?? ex.contract_no,
                  install_date: row.dates.install_date ?? ex.install_date,
                  service_date: row.dates.service_date ?? ex.service_date,
                  relocation_date: row.dates.relocation_date ?? ex.relocation_date,
                  manufacture_date: row.dates.manufacture_date ?? ex.manufacture_date,
                  ship_date: row.dates.ship_date ?? ex.ship_date,
                  warranty_start: row.dates.warranty_start ?? ex.warranty_start,
                  warranty_end: row.dates.warranty_end ?? ex.warranty_end,
                  software_version: row.softwareVersion ?? ex.software_version,
                  firmware_version: row.firmwareVersion ?? ex.firmware_version,
                  os: row.os,
                  os_version: row.osVersion ?? ex.os_version,
                  note: row.note ?? ex.note,
                  ...(canViewSensitive
                    ? {
                        bios_password: row.biosPassword ?? undefined,
                        list_price: row.prices.list_price ?? ex.list_price,
                        sales_price: row.prices.sales_price ?? ex.sales_price,
                        settlement_price: row.prices.settlement_price ?? ex.settlement_price,
                        cost_price: row.prices.cost_price ?? ex.cost_price,
                      }
                    : {}),
                };
                const { auditRows } = await this.equipmentService.updateRowInTx(
                  tx,
                  ex,
                  updateInput,
                  caller,
                  { canViewSensitive },
                );
                equipmentAuditRows.push(...auditRows);
                updated += 1;
                importedRows += 1;
              }
            }

            await this.writeAuditBatched(tx, caller.actor, equipmentAuditRows);
          } catch (err: unknown) {
            if (isSerialNoConflictApiError(err)) {
              throw err;
            }
            this.rethrowWriteError(err);
          }
        }

        return {
          total_rows: parsed.rows.length,
          valid_rows: validRows.length,
          imported_rows: importedRows,
          created,
          updated,
          branches_created: branchesCreated,
          errors: allErrors,
          warnings,
        };
      });
    });
  }

  async importModules(
    file: Express.Multer.File | undefined,
    form: BaseImportForm,
    caller: WriteCaller,
  ): Promise<ImportResult> {
    return this.withImportSlot(async () => {
      const validFile = assertValidXlsxFile(file);
      const parsed = await parseSheetDetailed(validFile.buffer, MODULE_IMPORT_COLUMNS);

      const serialNos: string[] = [];
      for (const row of parsed.rows) {
        const sn = row.cells['equipment_serial_no'];
        if (sn !== null && sn !== undefined && !sn.startsWith("'")) {
          serialNos.push(sn);
        }
      }

      return this.runTx(form.dry_run, caller, async (tx, verified) => {
        // Filter station scope inside the FOR UPDATE query (same pattern as PUT /equipment/{id})
        // so out-of-scope rows are never locked or waited on, ordered by id asc.
        const callerScope =
          verified !== null
            ? verified.callerScope
            : await this.scopeService.forUser(caller.userId, tx);
        const matchedEqRows = await this.loadScopedEquipmentBySerials(
          tx,
          serialNos,
          callerScope,
          !form.dry_run,
        );
        const scopedEqBySerial = new Map<string, EquipmentRow>();
        for (const row of matchedEqRows) {
          if (inScope(callerScope, row.station_id)) {
            scopedEqBySerial.set(row.serial_no, row);
          }
        }

        const candidates: ParsedModuleCandidate[] = [];
        const groupByEquipmentId = new Map<number, ParsedModuleCandidate[]>();
        const orderedEquipmentIds: number[] = [];

        for (const parsedRow of parsed.rows) {
          const rowErrors: ImportErrorItem[] = [...parsedRow.errors];
          const parseErrCols = new Set(parsedRow.errors.map((e) => e.column));
          const cells = parsedRow.cells;
          const excelRow = parsedRow.row;

          let equipmentId: number | null = null;
          const eqSn = cells['equipment_serial_no'] ?? null;
          if (!parseErrCols.has('equipment_serial_no')) {
            if (eqSn === null) {
              rowErrors.push({
                row: excelRow,
                column: 'equipment_serial_no',
                code: 'VALIDATION_FAILED',
                message: 'equipment_serial_no is required',
              });
            } else if (eqSn.startsWith("'")) {
              rowErrors.push({
                row: excelRow,
                column: 'equipment_serial_no',
                code: 'VALIDATION_FAILED',
                message:
                  'equipment_serial_no must not start with a leading apostrophe after normalization',
              });
            } else {
              const matchedEq = scopedEqBySerial.get(eqSn);
              if (!matchedEq) {
                rowErrors.push({
                  row: excelRow,
                  column: 'equipment_serial_no',
                  code: 'REF_NOT_FOUND',
                  message: 'Equipment not found',
                });
              } else {
                equipmentId = matchedEq.id;
              }
            }
          }

          const sparepartCode = cells['sparepart_code'] ?? null;
          if (!parseErrCols.has('sparepart_code')) {
            if (sparepartCode === null) {
              rowErrors.push({
                row: excelRow,
                column: 'sparepart_code',
                code: 'VALIDATION_FAILED',
                message: 'sparepart_code is required',
              });
            } else if (sparepartCode.length > MODULE_TEXT_MAX_LENGTH) {
              rowErrors.push({
                row: excelRow,
                column: 'sparepart_code',
                code: 'VALIDATION_FAILED',
                message: `sparepart_code must not exceed ${MODULE_TEXT_MAX_LENGTH} characters`,
              });
            }
          }

          const serialNo = cells['serial_no'] ?? null;
          if (
            !parseErrCols.has('serial_no') &&
            serialNo !== null &&
            serialNo.length > MODULE_TEXT_MAX_LENGTH
          ) {
            rowErrors.push({
              row: excelRow,
              column: 'serial_no',
              code: 'VALIDATION_FAILED',
              message: `serial_no must not exceed ${MODULE_TEXT_MAX_LENGTH} characters`,
            });
          }

          const moduleTextFields = [
            'description',
            'brand',
            'model_type',
            'factory_serial_no',
            'hardware_version',
            'software_version',
          ] as const;
          for (const field of moduleTextFields) {
            const val = cells[field] ?? null;
            if (val !== null && val.length > MODULE_TEXT_MAX_LENGTH) {
              rowErrors.push({
                row: excelRow,
                column: field,
                code: 'VALIDATION_FAILED',
                message: `${field} must not exceed ${MODULE_TEXT_MAX_LENGTH} characters`,
              });
            }
          }

          const moduleDates = ['made_date', 'warranty_start', 'warranty_end'] as const;
          for (const field of moduleDates) {
            const val = cells[field] ?? null;
            if (val !== null && !isValidYmd(val)) {
              rowErrors.push({
                row: excelRow,
                column: field,
                code: 'VALIDATION_FAILED',
                message: `${field} must be a valid YYYY-MM-DD date`,
              });
            }
          }

          const candidate: ParsedModuleCandidate = {
            excelRow,
            equipmentId,
            sparepartCode,
            serialNo,
            description: cells['description'] ?? null,
            brand: cells['brand'] ?? null,
            modelType: cells['model_type'] ?? null,
            factorySerialNo: cells['factory_serial_no'] ?? null,
            hardwareVersion: cells['hardware_version'] ?? null,
            softwareVersion: cells['software_version'] ?? null,
            madeDate: cells['made_date'] ?? null,
            warrantyStart: cells['warranty_start'] ?? null,
            warrantyEnd: cells['warranty_end'] ?? null,
            errors: rowErrors,
          };
          candidates.push(candidate);

          if (equipmentId !== null) {
            if (!groupByEquipmentId.has(equipmentId)) {
              orderedEquipmentIds.push(equipmentId);
            }
            pushToMapArray(groupByEquipmentId, equipmentId, candidate);
          }
        }

        // In VALID_ONLY mode, if an equipment has ANY error row AND any error-free row,
        // reject the whole equipment and attach EQUIPMENT_HAS_ERRORS to its error-free rows.
        if (form.mode === 'VALID_ONLY') {
          for (const eqId of orderedEquipmentIds) {
            const group = groupByEquipmentId.get(eqId) ?? [];
            const hasInvalid = group.some((c) => c.errors.length > 0);
            const hasValid = group.some((c) => c.errors.length === 0);
            if (hasInvalid && hasValid) {
              for (const item of group) {
                if (item.errors.length === 0) {
                  item.errors.push({
                    row: item.excelRow,
                    column: null,
                    code: 'EQUIPMENT_HAS_ERRORS',
                    message: 'Equipment skipped because another module row has errors',
                  });
                }
              }
            }
          }
        }

        const allErrors: ImportErrorItem[] = [];
        let validRowsCount = 0;
        for (const candidate of candidates) {
          if (candidate.errors.length > 0) {
            allErrors.push(...candidate.errors);
          } else {
            validRowsCount += 1;
          }
        }

        const selectedEquipmentIds =
          form.mode === 'ALL_OR_NOTHING' && allErrors.length > 0
            ? []
            : orderedEquipmentIds.filter((eqId) => {
                const group = groupByEquipmentId.get(eqId) ?? [];
                return group.length > 0 && group.every((c) => c.errors.length === 0);
              });

        let importedRows = 0;
        let created = 0;

        if (!form.dry_run && selectedEquipmentIds.length > 0) {
          try {
            const now = new Date();
            for (const eqId of selectedEquipmentIds) {
              const group = groupByEquipmentId.get(eqId)!;

              const existingMods = await tx
                .select()
                .from(equipmentModules)
                .where(eq(equipmentModules.equipment_id, eqId))
                .orderBy(asc(equipmentModules.id));

              if (existingMods.length > 0) {
                await tx.delete(equipmentModules).where(eq(equipmentModules.equipment_id, eqId));
              }

              const rowsToInsert = group.map((item) => ({
                equipment_id: eqId,
                parent_id: null,
                sparepart_code: item.sparepartCode!,
                description: item.description,
                brand: item.brand,
                model_type: item.modelType,
                serial_no: item.serialNo,
                factory_serial_no: item.factorySerialNo,
                hardware_version: item.hardwareVersion,
                software_version: item.softwareVersion,
                made_date: item.madeDate,
                warranty_start: item.warrantyStart,
                warranty_end: item.warrantyEnd,
                ticket_id: null,
                created_at: now,
                created_by: caller.userId,
                updated_at: now,
                updated_by: caller.userId,
              }));

              const insertedMods: EquipmentModuleRow[] = [];
              for (let i = 0; i < rowsToInsert.length; i += MODULE_INSERT_BATCH_SIZE) {
                const chunk = rowsToInsert.slice(i, i + MODULE_INSERT_BATCH_SIZE);
                const chunkInserted = await tx.insert(equipmentModules).values(chunk).returning();
                insertedMods.push(...chunkInserted);
              }

              const auditRows: AuditRow[] = [
                ...existingMods.map((mod) => ({
                  entity: 'equipment_module',
                  entity_id: String(eqId),
                  field: 'module',
                  old_value: JSON.stringify(toModuleAuditPayload(mod)),
                  new_value: null,
                })),
                ...insertedMods.map((mod) => ({
                  entity: 'equipment_module',
                  entity_id: String(eqId),
                  field: 'module',
                  old_value: null,
                  new_value: JSON.stringify(toModuleAuditPayload(mod)),
                })),
              ];
              await this.writeAuditBatched(tx, caller.actor, auditRows);

              importedRows += group.length;
              created += insertedMods.length;
            }
          } catch (err: unknown) {
            this.rethrowWriteError(err);
          }
        }

        return {
          total_rows: parsed.rows.length,
          valid_rows: validRowsCount,
          imported_rows: importedRows,
          created,
          updated: 0,
          branches_created: [],
          errors: allErrors,
          warnings: [],
        };
      });
    });
  }

  async importContacts(
    file: Express.Multer.File | undefined,
    form: BaseImportForm,
    caller: WriteCaller,
  ): Promise<ImportResult> {
    return this.withImportSlot(async () => {
      const validFile = assertValidXlsxFile(file);
      const parsed = await parseSheetDetailed(validFile.buffer, CONTACT_IMPORT_COLUMNS);

      const serialNos: string[] = [];
      for (const row of parsed.rows) {
        const sn = row.cells['equipment_serial_no'];
        if (sn !== null && sn !== undefined && !sn.startsWith("'")) {
          serialNos.push(sn);
        }
      }

      return this.runTx(form.dry_run, caller, async (tx, verified) => {
        // Filter station scope inside the FOR UPDATE query (same pattern as PUT /equipment/{id})
        // so out-of-scope rows are never locked or waited on, ordered by id asc.
        const callerScope =
          verified !== null
            ? verified.callerScope
            : await this.scopeService.forUser(caller.userId, tx);
        const matchedEqRows = await this.loadScopedEquipmentBySerials(
          tx,
          serialNos,
          callerScope,
          !form.dry_run,
        );
        const genderCatalog = await this.catalogService.listInTx(tx, 'GENDER', true);

        const scopedEqBySerial = new Map<string, EquipmentRow>();
        for (const row of matchedEqRows) {
          if (inScope(callerScope, row.station_id)) {
            scopedEqBySerial.set(row.serial_no, row);
          }
        }

        const matchedEqs = Array.from(scopedEqBySerial.values());
        const customerIds = Array.from(new Set(matchedEqs.map((e) => e.customer_id)));
        const equipmentIds = matchedEqs.map((e) => e.id);

        if (!form.dry_run) {
          await this.lockCustomersForImport(tx, customerIds);
        }
        const existingContacts = await this.contactsService.findAllByCustomerIds(customerIds, tx);
        const contactsByKey = new Map<string, Array<{ id: number }>>();
        for (const c of existingContacts) {
          const key = `${c.customer_id}:${normalizeLookupKey(c.name)}:${digitsOnly(c.mobile_phone)}`;
          pushToMapArray(contactsByKey, key, { id: c.id });
        }

        const existingLinks =
          equipmentIds.length > 0
            ? await tx
                .select({
                  equipment_id: equipmentContacts.equipment_id,
                  contact_id: equipmentContacts.contact_id,
                })
                .from(equipmentContacts)
                .where(inArray(equipmentContacts.equipment_id, equipmentIds))
            : [];

        const existingLinkedIdsByEq = new Map<number, Set<number>>();
        const projectedKeysByEq = new Map<number, Set<string>>();
        for (const eqId of equipmentIds) {
          existingLinkedIdsByEq.set(eqId, new Set());
          projectedKeysByEq.set(eqId, new Set());
        }
        for (const link of existingLinks) {
          existingLinkedIdsByEq.get(link.equipment_id)?.add(link.contact_id);
          projectedKeysByEq.get(link.equipment_id)?.add(`id:${link.contact_id}`);
        }

        const allErrors: ImportErrorItem[] = [];
        const validRows: ValidatedContactRow[] = [];

        for (const parsedRow of parsed.rows) {
          const rowErrors: ImportErrorItem[] = [...parsedRow.errors];
          const parseErrCols = new Set(parsedRow.errors.map((e) => e.column));
          const cells = parsedRow.cells;
          const excelRow = parsedRow.row;

          let matchedEq: EquipmentRow | null = null;
          const eqSn = cells['equipment_serial_no'] ?? null;
          if (!parseErrCols.has('equipment_serial_no')) {
            if (eqSn === null) {
              rowErrors.push({
                row: excelRow,
                column: 'equipment_serial_no',
                code: 'VALIDATION_FAILED',
                message: 'equipment_serial_no is required',
              });
            } else if (eqSn.startsWith("'")) {
              rowErrors.push({
                row: excelRow,
                column: 'equipment_serial_no',
                code: 'VALIDATION_FAILED',
                message:
                  'equipment_serial_no must not start with a leading apostrophe after normalization',
              });
            } else {
              const eqRow = scopedEqBySerial.get(eqSn);
              if (!eqRow) {
                rowErrors.push({
                  row: excelRow,
                  column: 'equipment_serial_no',
                  code: 'REF_NOT_FOUND',
                  message: 'Equipment not found',
                });
              } else {
                matchedEq = eqRow;
              }
            }
          }

          const name = lookupNameCell(cells['name']);
          if (name === null || name.length > 200) {
            rowErrors.push({
              row: excelRow,
              column: 'name',
              code: 'VALIDATION_FAILED',
              message: name === null ? 'name is required' : 'name must not exceed 200 characters',
            });
          }

          const rawGender = cells['gender'] ?? null;
          let canonicalGender: ContactGender | null = null;
          if (rawGender === null) {
            rowErrors.push({
              row: excelRow,
              column: 'gender',
              code: 'VALIDATION_FAILED',
              message: 'gender is required',
            });
          } else {
            const check = this.resolveAndAssertCatalog('GENDER', genderCatalog, rawGender, {
              field: 'gender',
            });
            if (!check.ok) {
              rowErrors.push({
                row: excelRow,
                column: 'gender',
                code: check.code,
                message: check.message,
              });
            } else {
              canonicalGender = check.code as ContactGender;
            }
          }

          const mobilePhone = cells['mobile_phone'] ?? null;
          if (mobilePhone === null || mobilePhone.length > 30) {
            rowErrors.push({
              row: excelRow,
              column: 'mobile_phone',
              code: 'VALIDATION_FAILED',
              message:
                mobilePhone === null
                  ? 'mobile_phone is required'
                  : 'mobile_phone must not exceed 30 characters',
            });
          }

          const optionalContactLimits: ReadonlyArray<readonly [string, number]> = [
            ['title', 200],
            ['duty', 200],
            ['office_phone', 30],
            ['home_phone', 30],
          ];
          for (const [field, maxLen] of optionalContactLimits) {
            const val = cells[field] ?? null;
            if (val !== null && val.length > maxLen) {
              rowErrors.push({
                row: excelRow,
                column: field,
                code: 'VALIDATION_FAILED',
                message: `${field} must not exceed ${maxLen} characters`,
              });
            }
          }

          const email = cells['email'] ?? null;
          if (email !== null && !emailValidator.safeParse(email).success) {
            rowErrors.push({
              row: excelRow,
              column: 'email',
              code: 'VALIDATION_FAILED',
              message: 'email must be a valid email address',
            });
          }

          let existingContactId: number | null = null;
          let contactKey = '';

          if (matchedEq !== null && name !== null && mobilePhone !== null) {
            const lookupKey = `${matchedEq.customer_id}:${normalizeLookupKey(name)}:${digitsOnly(mobilePhone)}`;
            const matches = contactsByKey.get(lookupKey) ?? [];
            if (matches.length > 1) {
              rowErrors.push({
                row: excelRow,
                column: 'name',
                code: 'REF_AMBIGUOUS',
                message:
                  'Multiple contacts match the given name and mobile_phone for this customer',
              });
            } else if (matches.length === 1) {
              existingContactId = matches[0]!.id;
              contactKey = `id:${existingContactId}`;
            } else {
              contactKey = `new:${lookupKey}`;
            }
          }

          // Enforce Task 7 max 200 contacts per equipment limit on otherwise-valid rows.
          if (rowErrors.length === 0 && matchedEq !== null) {
            const projected = projectedKeysByEq.get(matchedEq.id)!;
            if (!projected.has(contactKey)) {
              if (projected.size >= MAX_CONTACTS_PER_EQUIPMENT) {
                rowErrors.push({
                  row: excelRow,
                  column: null,
                  code: 'VALIDATION_FAILED',
                  message: `Equipment cannot exceed ${MAX_CONTACTS_PER_EQUIPMENT} linked contacts`,
                });
              } else {
                projected.add(contactKey);
              }
            }
          }

          if (rowErrors.length > 0) {
            allErrors.push(...rowErrors);
            continue;
          }

          validRows.push({
            excelRow,
            equipmentId: matchedEq!.id,
            customerId: matchedEq!.customer_id,
            existingContactId,
            contactKey,
            name: name!,
            gender: canonicalGender!,
            title: cells['title'] ?? null,
            duty: cells['duty'] ?? null,
            officePhone: cells['office_phone'] ?? null,
            mobilePhone: mobilePhone!,
            homePhone: cells['home_phone'] ?? null,
            email,
          });
        }

        const selectedRows =
          form.mode === 'ALL_OR_NOTHING' && allErrors.length > 0 ? [] : validRows;

        let importedRows = 0;
        let created = 0;

        if (!form.dry_run && selectedRows.length > 0) {
          try {
            const now = new Date();
            const createdContactIdByKey = new Map<string, number>();
            const linksToInsert: Array<{
              equipment_id: number;
              contact_id: number;
              created_at: Date;
              created_by: number;
              updated_at: Date;
              updated_by: number;
            }> = [];
            const linkAuditRows: AuditRow[] = [];

            for (const row of selectedRows) {
              let contactId = row.existingContactId;
              if (contactId === null) {
                const cachedId = createdContactIdByKey.get(row.contactKey);
                if (cachedId !== undefined) {
                  contactId = cachedId;
                } else {
                  const createdContact = await this.contactsService.createInTx(
                    tx,
                    row.customerId,
                    {
                      name: row.name,
                      gender: row.gender,
                      title: row.title,
                      duty: row.duty,
                      office_phone: row.officePhone,
                      mobile_phone: row.mobilePhone,
                      home_phone: row.homePhone,
                      email: row.email,
                    },
                    caller,
                    { customerVerified: true, genderItems: genderCatalog },
                  );
                  contactId = createdContact.id;
                  createdContactIdByKey.set(row.contactKey, contactId);
                  created += 1;
                }
              }

              const linkedSet = existingLinkedIdsByEq.get(row.equipmentId)!;
              if (!linkedSet.has(contactId)) {
                linksToInsert.push({
                  equipment_id: row.equipmentId,
                  contact_id: contactId,
                  created_at: now,
                  created_by: caller.userId,
                  updated_at: now,
                  updated_by: caller.userId,
                });
                linkAuditRows.push({
                  entity: 'equipment_contact',
                  entity_id: String(row.equipmentId),
                  field: 'contact_id',
                  old_value: null,
                  new_value: String(contactId),
                });
                linkedSet.add(contactId);
              }

              importedRows += 1;
            }

            for (let i = 0; i < linksToInsert.length; i += CONTACT_LINK_INSERT_BATCH_SIZE) {
              const chunk = linksToInsert.slice(i, i + CONTACT_LINK_INSERT_BATCH_SIZE);
              await tx.insert(equipmentContacts).values(chunk);
            }
            await this.writeAuditBatched(tx, caller.actor, linkAuditRows);
          } catch (err: unknown) {
            this.rethrowWriteError(err);
          }
        }

        return {
          total_rows: parsed.rows.length,
          valid_rows: validRows.length,
          imported_rows: importedRows,
          created,
          updated: 0,
          branches_created: [],
          errors: allErrors,
          warnings: [],
        };
      });
    });
  }
}

export type { ParsedRow };
