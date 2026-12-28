import { z } from 'zod';

export const API_ERROR_CODES = [
  'VALIDATION_FAILED',
  'UNAUTHENTICATED',
  'INVALID_CREDENTIALS',
  'ACCOUNT_LOCKED',
  'ACCOUNT_DISABLED',
  'FORBIDDEN',
  'WEB_SESSION_REQUIRED',
  'CSRF_INVALID',
  'PASSWORD_CHANGE_REQUIRED',
  'NOT_FOUND',
  'CONFLICT',
  'STALE_VERSION',
  'PAYLOAD_TOO_LARGE',
  'RATE_LIMITED',
  'INTERNAL_ERROR',
] as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

export const M1_AUTH_ERROR_CODES = [
  'CURRENT_PASSWORD_INVALID',
  'PASSWORD_POLICY',
  'PASSWORD_REUSED',
] as const;

export type M1AuthErrorCode = (typeof M1_AUTH_ERROR_CODES)[number];

export const M1_ROLE_ERROR_CODES = ['ROLE_PROTECTED', 'ROLE_NOT_FOUND'] as const;
export type M1RoleErrorCode = (typeof M1_ROLE_ERROR_CODES)[number];

export const M1_STATION_ERROR_CODES = ['STATION_CYCLE'] as const;
export type M1StationErrorCode = (typeof M1_STATION_ERROR_CODES)[number];

export const M1_USER_ERROR_CODES = [
  'SIGNER_CUSTOMER_REQUIRED',
  'SIGNER_NO_STATIONS',
  'SIGNER_ROLE_EXCLUSIVE',
  'CUSTOMER_ONLY_FOR_SIGNER',
  'LAST_ADMIN',
  'ADMIN_REQUIRES_ALL_STATIONS',
  'SELF_RESET_FORBIDDEN',
] as const;
export type M1UserErrorCode = (typeof M1_USER_ERROR_CODES)[number];

export const M1_TEAM_ERROR_CODES = [
  'TEAM_LEAD_NOT_ELIGIBLE',
  'TEAM_LEAD_OUT_OF_SCOPE',
  'TEAM_MEMBER_OUT_OF_SCOPE',
] as const;
export type M1TeamErrorCode = (typeof M1_TEAM_ERROR_CODES)[number];

export const M1_CATALOG_ERROR_CODES = [
  'CATALOG_CODE_UNKNOWN',
  'CATALOG_CODE_INACTIVE',
  'CATALOG_NOT_EXTENSIBLE',
] as const;
export type M1CatalogErrorCode = (typeof M1_CATALOG_ERROR_CODES)[number];

export const M1_AUDIT_ERROR_CODES = ['AUDIT_RANGE_INVALID'] as const;
export type M1AuditErrorCode = (typeof M1_AUDIT_ERROR_CODES)[number];

export const M2_CUSTOMER_ERROR_CODES = ['CUSTOMER_NOT_FOUND', 'BRANCH_NOT_OF_CUSTOMER'] as const;
export type M2CustomerErrorCode = (typeof M2_CUSTOMER_ERROR_CODES)[number];

export const M3_EQUIPMENT_ERROR_CODES = [
  'CATALOG_PARENT_INVALID',
  'SLA_LEVEL_INVALID',
  'CONTACT_NOT_OF_CUSTOMER',
  'EQUIPMENT_HAS_CONTACTS',
  'EXPORT_SCOPE_CHANGED',
] as const;
export type M3EquipmentErrorCode = (typeof M3_EQUIPMENT_ERROR_CODES)[number];

export const M5_EMAIL_ERROR_CODES = [
  'EMAIL_MODE_NOT_AVAILABLE',
  'EMAIL_SENDER_TAKEN',
  'EMAIL_STATE_NOT_ALLOWED',
  'EMAIL_EQUIPMENT_INVALID',
  'EMAIL_TEMPLATE_OFF',
  'EMAIL_PROCESS_FAILED',
  'EMAIL_SOURCE_UNAVAILABLE',
  'EMAIL_READING_CHANGED',
  'EMAIL_REVIEW_RANGE_TOO_LARGE',
  'JOB_QUEUE_UNAVAILABLE',
] as const;
export type M5EmailErrorCode = (typeof M5_EMAIL_ERROR_CODES)[number];

export const EXCEL_IMPORT_ERROR_CODES = [
  'MISSING_COLUMN',
  'DUPLICATE_COLUMN',
  'CELL_MUST_BE_TEXT',
  'DUPLICATE_IN_FILE',
  'REF_NOT_FOUND',
  'REF_AMBIGUOUS',
  'OUT_OF_SCOPE',
  'EQUIPMENT_HAS_ERRORS',
] as const;
export type ExcelImportErrorCode = (typeof EXCEL_IMPORT_ERROR_CODES)[number];

export const EXCEL_IMPORT_WARNING_CODES = ['BRANCH_VALUE_MISMATCH'] as const;
export type ExcelImportWarningCode = (typeof EXCEL_IMPORT_WARNING_CODES)[number];

export const EXCEL_IMPORT_MODES = ['VALID_ONLY', 'ALL_OR_NOTHING'] as const;
export type ExcelImportMode = (typeof EXCEL_IMPORT_MODES)[number];

export interface ImportErrorItem {
  row: number;
  column: string | null;
  code: string;
  message: string;
}

export interface ImportWarningItem {
  row: number;
  column: string;
  code: ExcelImportWarningCode;
  message: string;
}

export interface ImportCreatedBranch {
  customer_name: string;
  branch_name: string;
}

export interface ImportResult {
  total_rows: number;
  valid_rows: number;
  imported_rows: number;
  created: number;
  updated: number;
  branches_created: ImportCreatedBranch[];
  errors: ImportErrorItem[];
  warnings: ImportWarningItem[];
}

export interface ApiErrorBody {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export const pageQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  page_size: z.coerce.number().int().min(1).max(200).default(50),
});

export type PageQuery = z.infer<typeof pageQuerySchema>;

export interface Page<T> {
  total: number;
  items: T[];
}
