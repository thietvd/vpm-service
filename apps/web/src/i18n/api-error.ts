import { ApiRequestError } from '@vpm/api-client';
import {
  API_ERROR_CODES,
  EXCEL_IMPORT_ERROR_CODES,
  EXCEL_IMPORT_WARNING_CODES,
  M1_AUDIT_ERROR_CODES,
  M1_AUTH_ERROR_CODES,
  M1_CATALOG_ERROR_CODES,
  M1_ROLE_ERROR_CODES,
  M1_STATION_ERROR_CODES,
  M1_TEAM_ERROR_CODES,
  M1_USER_ERROR_CODES,
  M2_CUSTOMER_ERROR_CODES,
  M3_EQUIPMENT_ERROR_CODES,
  PASSWORD_POLICY_REASONS,
  type ImportErrorItem,
} from '@vpm/shared';
import type { TFunction } from 'i18next';

const LEGACY_DEMO_ERROR_CODES = [
  'MOCK_STORAGE_FULL',
  'MISSING_FIELDS',
  'MISSING_SIGNATURES',
  'ASSIGNEE_NOT_ALLOWED',
] as const;

const KNOWN_ERROR_CODES: ReadonlySet<string> = new Set<string>([
  ...API_ERROR_CODES,
  ...M1_AUTH_ERROR_CODES,
  ...M1_ROLE_ERROR_CODES,
  ...M1_STATION_ERROR_CODES,
  ...M1_USER_ERROR_CODES,
  ...M1_TEAM_ERROR_CODES,
  ...M1_CATALOG_ERROR_CODES,
  ...M1_AUDIT_ERROR_CODES,
  ...M2_CUSTOMER_ERROR_CODES,
  ...M3_EQUIPMENT_ERROR_CODES,
  ...EXCEL_IMPORT_ERROR_CODES,
  ...EXCEL_IMPORT_WARNING_CODES,
  ...LEGACY_DEMO_ERROR_CODES,
]);

const PASSWORD_POLICY_REASON_SET: ReadonlySet<string> = new Set<string>(PASSWORD_POLICY_REASONS);

const FORBIDDEN_PATH_SEGMENTS: ReadonlySet<string> = new Set([
  '__proto__',
  'prototype',
  'constructor',
]);

const NEGATIVE_INDEX_RE = /^-\d/;
const DECIMAL_INDEX_RE = /^\d+\.\d+$/;

function isSafeSegment(segment: string): boolean {
  if (segment.length === 0 || segment !== segment.trim() || FORBIDDEN_PATH_SEGMENTS.has(segment)) {
    return false;
  }
  if (NEGATIVE_INDEX_RE.test(segment) || DECIMAL_INDEX_RE.test(segment)) {
    return false;
  }
  return true;
}

function normalizeStringFieldPath(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length === 0) {
    return null;
  }
  const parts = raw.split('.');
  if (parts.length === 0 || parts.some((part) => !isSafeSegment(part))) {
    return null;
  }
  return parts.join('.');
}

function normalizeIssuePath(raw: unknown): string | null {
  if (!Array.isArray(raw) || raw.length === 0) {
    return null;
  }
  const segments: string[] = [];
  for (const item of raw) {
    if (typeof item === 'string') {
      if (!isSafeSegment(item)) {
        return null;
      }
      segments.push(item);
    } else if (typeof item === 'number') {
      if (!Number.isInteger(item) || item < 0) {
        return null;
      }
      segments.push(String(item));
    } else {
      return null;
    }
  }
  return segments.join('.');
}

function translateKnownCode(t: TFunction, code: string): string {
  if (KNOWN_ERROR_CODES.has(code)) {
    return t(`errors:${code}`, { defaultValue: t('errors:UNKNOWN') });
  }
  return t('errors:UNKNOWN');
}

function isNetworkError(error: unknown): boolean {
  if (error instanceof TypeError) {
    return true;
  }
  if (error instanceof Error && error.name === 'NetworkError') {
    return true;
  }
  return false;
}

export function translateApiError(t: TFunction, error: unknown): string {
  if (error instanceof ApiRequestError) {
    if (
      error.status === 429 &&
      error.code === 'RATE_LIMITED' &&
      error.details?.['reason'] === 'LOCK_TIMEOUT'
    ) {
      return t('errors:LOCK_TIMEOUT', { defaultValue: t('errors:RATE_LIMITED') });
    }
    if (error.code === 'PASSWORD_POLICY') {
      const reason = error.details?.['reason'];
      if (typeof reason === 'string' && PASSWORD_POLICY_REASON_SET.has(reason)) {
        return t(`errors:passwordPolicy.${reason}`, {
          defaultValue: t('errors:PASSWORD_POLICY'),
        });
      }
      return t('errors:PASSWORD_POLICY', { defaultValue: t('errors:UNKNOWN') });
    }
    return translateKnownCode(t, error.code);
  }

  if (isNetworkError(error)) {
    return t('errors:NETWORK', { defaultValue: t('errors:UNKNOWN') });
  }

  return t('errors:UNKNOWN');
}

export function extractFieldErrors(t: TFunction, error: unknown): Record<string, string> {
  if (!(error instanceof ApiRequestError) || !error.details || typeof error.details !== 'object') {
    return {};
  }

  const message = translateApiError(t, error);
  const result: Record<string, string> = {};

  const directField = normalizeStringFieldPath(error.details['field']);
  if (directField !== null && !Object.prototype.hasOwnProperty.call(result, directField)) {
    result[directField] = message;
  }

  const issues = error.details['issues'];
  if (Array.isArray(issues)) {
    for (const issue of issues) {
      if (typeof issue !== 'object' || issue === null) {
        continue;
      }
      const path = normalizeIssuePath((issue as Record<string, unknown>)['path']);
      if (path !== null && !Object.prototype.hasOwnProperty.call(result, path)) {
        result[path] = message;
      }
    }
  }

  return result;
}

export function translateImportIssue(
  t: TFunction,
  item: Pick<ImportErrorItem, 'row' | 'column' | 'code'>,
): string {
  const reason = translateKnownCode(t, item.code);
  if (item.column === null) {
    return t('errors:importRow', { row: item.row, reason });
  }
  return t('errors:importCell', { row: item.row, column: item.column, reason });
}
