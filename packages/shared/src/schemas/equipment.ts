import { z } from 'zod';
import { pageQuerySchema } from '../api.js';
import type { EquipmentLookupResult, EquipmentNoType } from '../equipment.js';
import { normalizeText } from '../text.js';
import { baseVersionSchema } from './base-version.js';
import type { ContactDto } from './customers.js';

const PG_INT_MAX = 2_147_483_647;
const YMD_REGEX = /^\d{4}-\d{2}-\d{2}$/;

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

function isAtMostTwoDecimals(value: number): boolean {
  return Math.round(value * 100) / 100 === value;
}

const positiveIntId = z.number().int().min(1).max(PG_INT_MAX);

const requiredNormalizedText = (maxLen: number) =>
  z
    .string()
    .transform((val) => normalizeText(val) ?? '')
    .pipe(z.string().min(1).max(maxLen));

const optionalNullableNormalizedText = (maxLen: number) =>
  z
    .union([z.string(), z.null()])
    .optional()
    .transform((val) => normalizeText(val))
    .pipe(z.union([z.string().max(maxLen), z.null()]));

const isoDateField = z
  .string()
  .regex(YMD_REGEX, 'Date must be in YYYY-MM-DD format')
  .refine(isValidYmd, 'Date must be a valid calendar date');

const optionalNullableDateField = isoDateField.nullable().optional().default(null);

// Keep `undefined` distinct from `null` so the service can enforce Điểm 2 (403 if non-view_sensitive
// sends any price field). On PUT an omitted price keeps the stored one, only `null` clears it (#166).
const sensitivePriceField = z
  .number()
  .finite()
  .min(0, 'Price must be non-negative')
  .max(999_999_999_999.99, 'Price exceeds numeric(14,2) range')
  .refine(isAtMostTwoDecimals, 'Price must have at most 2 decimal places')
  .nullable()
  .optional();

// Verbatim string (never normalizeText/trim); `undefined` = omitted (preserve on PUT), `null`/'' = clear.
const biosPasswordField = z.string().max(256).nullable().optional();

const optionalQueryText = z
  .string()
  .transform((val) => val.normalize('NFC').trim())
  .pipe(z.string().max(200))
  .transform((val) => (val.length === 0 ? undefined : val))
  .optional();

const optionalQueryPositiveInt = z.preprocess(
  (val) => (val === '' || val === undefined ? undefined : val),
  z
    .string()
    .regex(/^[1-9]\d*$/, 'Must be a positive integer')
    .transform((val) => Number(val))
    .refine((num) => Number.isSafeInteger(num) && num >= 1 && num <= PG_INT_MAX, {
      message: 'Must be a valid 32-bit positive integer',
    })
    .optional(),
);

const optionalQueryBool = z
  .enum(['true', 'false'])
  .transform((val) => val === 'true')
  .optional();

// --- Equipment Query & Lookup ---

export const listEquipmentQuerySchema = pageQuerySchema.extend({
  serial_no: optionalQueryText,
  terminal_no: optionalQueryText,
  equipment_type: optionalQueryText,
  equipment_line: optionalQueryText,
  station_id: optionalQueryPositiveInt,
  customer_id: optionalQueryPositiveInt,
  branch_id: optionalQueryPositiveInt,
  equipment_status: optionalQueryText,
  service_status: optionalQueryText,
  has_modules: optionalQueryBool,
  sla_level_id: optionalQueryPositiveInt,
  has_sla: optionalQueryBool,
  contract_no: optionalQueryText,
});

export type ListEquipmentQuery = z.infer<typeof listEquipmentQuerySchema>;

export const lookupEquipmentQuerySchema = z.object({
  no_type: z.preprocess(
    (val) => (typeof val === 'string' ? val.trim() : val),
    z
      .union([z.literal('1'), z.literal('2'), z.literal(1), z.literal(2)])
      .transform((val): EquipmentNoType => (Number(val) === 1 ? 1 : 2)),
  ),
  // Validate the normalized code but pass the original to EquipmentLookupService.lookup.
  // Empty code is allowed and resolves to KHONG_TIM_THAY (spec 5.3.1).
  code: z
    .string()
    .optional()
    .default('')
    .refine((val) => (normalizeText(val) ?? '').length <= 200),
});

export type LookupEquipmentQuery = z.infer<typeof lookupEquipmentQuerySchema>;

// --- Equipment Create & Update (full replacement per Điểm 3) ---

export const createEquipmentSchema = z.strictObject({
  serial_no: requiredNormalizedText(100),
  terminal_no: optionalNullableNormalizedText(100),
  equipment_type: requiredNormalizedText(40),
  model: optionalNullableNormalizedText(200),
  manufacturer: optionalNullableNormalizedText(200),
  distributor: optionalNullableNormalizedText(200),
  customer_id: positiveIntId,
  branch_id: positiveIntId.nullable().optional().default(null),
  station_id: positiveIntId,
  equipment_status: optionalNullableNormalizedText(40),
  service_status: optionalNullableNormalizedText(40),
  sla_level_id: positiveIntId.nullable().optional().default(null),
  contract_no: optionalNullableNormalizedText(100),
  install_date: optionalNullableDateField,
  service_date: optionalNullableDateField,
  relocation_date: optionalNullableDateField,
  manufacture_date: optionalNullableDateField,
  ship_date: optionalNullableDateField,
  warranty_start: optionalNullableDateField,
  warranty_end: optionalNullableDateField,
  software_version: optionalNullableNormalizedText(200),
  firmware_version: optionalNullableNormalizedText(200),
  os: optionalNullableNormalizedText(40),
  os_version: optionalNullableNormalizedText(200),
  note: optionalNullableNormalizedText(2000),
  bios_password: biosPasswordField,
  list_price: sensitivePriceField,
  sales_price: sensitivePriceField,
  settlement_price: sensitivePriceField,
  cost_price: sensitivePriceField,
});

export type CreateEquipmentInput = z.infer<typeof createEquipmentSchema>;

export const updateEquipmentSchema = createEquipmentSchema.extend({
  base_version: baseVersionSchema,
});

export type UpdateEquipmentInput = z.infer<typeof updateEquipmentSchema>;

// --- Equipment Contacts ---

export const updateEquipmentContactsSchema = z.strictObject({
  contact_ids: z.array(positiveIntId).max(200),
  /** Contacts linked when the client loaded the list; order and duplicates do not matter (#166). */
  base_contact_ids: z.array(positiveIntId).max(1000),
});

export type UpdateEquipmentContactsInput = z.infer<typeof updateEquipmentContactsSchema>;

// --- DTOs ---

export interface EquipmentSummaryRef {
  id: number;
  name: string;
}

export interface EquipmentBranchRef {
  id: number;
  name: string;
  address: string | null;
}

export interface EquipmentListItemDto {
  id: number;
  serial_no: string;
  terminal_no: string | null;
  equipment_type: string;
  equipment_line: string | null;
  model: string | null;
  manufacturer: string | null;
  distributor: string | null;
  customer_id: number;
  customer: EquipmentSummaryRef;
  branch_id: number | null;
  branch: EquipmentBranchRef | null;
  station_id: number;
  station: EquipmentSummaryRef;
  equipment_status: string | null;
  service_status: string | null;
  sla_level_id: number | null;
  sla_level: EquipmentSummaryRef | null;
  contract_no: string | null;
  install_date: string | null;
  service_date: string | null;
  relocation_date: string | null;
  manufacture_date: string | null;
  ship_date: string | null;
  warranty_start: string | null;
  warranty_end: string | null;
  software_version: string | null;
  firmware_version: string | null;
  os: string | null;
  os_version: string | null;
  note: string | null;
  has_bios_password: boolean;
  module_count: number;
  version: number;
  list_price?: number | null;
  sales_price?: number | null;
  settlement_price?: number | null;
  cost_price?: number | null;
  created_at: string;
  updated_at: string;
}

export interface EquipmentDetailDto extends EquipmentListItemDto {
  contacts: ContactDto[];
}

export interface EquipmentModuleNodeDto {
  id: number;
  equipment_id: number;
  parent_id: number | null;
  sparepart_code: string;
  description: string | null;
  brand: string | null;
  model_type: string | null;
  serial_no: string | null;
  factory_serial_no: string | null;
  hardware_version: string | null;
  software_version: string | null;
  made_date: string | null;
  warranty_start: string | null;
  warranty_end: string | null;
  ticket_id: number | null;
  created_at: string;
  updated_at: string;
  children: EquipmentModuleNodeDto[];
}

export interface LookupItem {
  equipment_id: number;
  serial_no: string;
  terminal_no: string | null;
  customer: EquipmentSummaryRef;
  branch: EquipmentBranchRef | null;
  equipment_type: string;
  model: string | null;
  station: EquipmentSummaryRef;
  equipment_status: string | null;
  warranty_start: string | null;
  warranty_end: string | null;
  sla_level: EquipmentSummaryRef | null;
}

export interface EquipmentLookupResponse {
  result: EquipmentLookupResult;
  items: LookupItem[];
}

export interface EquipmentBiosPasswordDto {
  bios_password: string | null;
}
