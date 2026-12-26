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
  M5_EMAIL_ERROR_CODES,
  PASSWORD_POLICY_REASONS,
  type ImportWarningItem,
} from '@vpm/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { extractFieldErrors, translateApiError, translateImportIssue } from './api-error';
import i18next from './index';

const ALL_SHARED_CODES: readonly string[] = [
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
  ...M5_EMAIL_ERROR_CODES,
  ...EXCEL_IMPORT_ERROR_CODES,
  ...EXCEL_IMPORT_WARNING_CODES,
];

const LEGACY_DEMO_CODES = [
  'MOCK_STORAGE_FULL',
  'MISSING_FIELDS',
  'MISSING_SIGNATURES',
  'ASSIGNEE_NOT_ALLOWED',
] as const;

afterEach(async () => {
  await i18next.changeLanguage('vi');
});

describe('translateApiError', () => {
  it.each(['vi', 'en'] as const)(
    'translates every shared and legacy error code cleanly in %s',
    async (lng) => {
      await i18next.changeLanguage(lng);
      const t = i18next.getFixedT(lng);
      const unknownText = t('errors:UNKNOWN');

      for (const code of [...ALL_SHARED_CODES, ...LEGACY_DEMO_CODES]) {
        const err = new ApiRequestError(400, code, 'Raw English backend message');
        const translated = translateApiError(t, err);
        expect(translated.trim().length, `${lng}:${code} must be non-empty`).toBeGreaterThan(0);
        expectSafe(
          translated === t(`errors:${code}`),
          'Translated shared/legacy error must match errors catalog entry',
        );
        expectSafe(
          translated !== unknownText,
          'Translated shared/legacy error must not fall back to UNKNOWN',
        );
        expectSafe(
          !translated.includes('Raw English backend message'),
          'Translated shared/legacy error must not leak raw API message',
        );
      }
    },
  );

  it('handles 422 D45, AUDIT_RANGE_INVALID, PASSWORD_POLICY reasons, and 429 RATE_LIMITED / LOCK_TIMEOUT', async () => {
    for (const lng of ['vi', 'en'] as const) {
      await i18next.changeLanguage(lng);
      const t = i18next.getFixedT(lng);

      // D45: ADMIN_REQUIRES_ALL_STATIONS
      const d45 = new ApiRequestError(422, 'ADMIN_REQUIRES_ALL_STATIONS', 'Admin needs all');
      expectSafe(
        translateApiError(t, d45) === t('errors:ADMIN_REQUIRES_ALL_STATIONS'),
        'ADMIN_REQUIRES_ALL_STATIONS must translate to its catalog entry',
      );

      // #109: WEB_SESSION_REQUIRED & SELF_RESET_FORBIDDEN
      const webOnly = new ApiRequestError(403, 'WEB_SESSION_REQUIRED', 'Web session required');
      expectSafe(
        translateApiError(t, webOnly) === t('errors:WEB_SESSION_REQUIRED'),
        'WEB_SESSION_REQUIRED must translate to its catalog entry',
      );
      expectSafe(
        translateApiError(t, webOnly) !== t('errors:UNKNOWN'),
        'WEB_SESSION_REQUIRED must not fall back to UNKNOWN',
      );

      const selfReset = new ApiRequestError(403, 'SELF_RESET_FORBIDDEN', 'Self reset forbidden');
      expectSafe(
        translateApiError(t, selfReset) === t('errors:SELF_RESET_FORBIDDEN'),
        'SELF_RESET_FORBIDDEN must translate to its catalog entry',
      );
      expectSafe(
        translateApiError(t, selfReset) !== t('errors:UNKNOWN'),
        'SELF_RESET_FORBIDDEN must not fall back to UNKNOWN',
      );

      // AUDIT_RANGE_INVALID
      const auditRange = new ApiRequestError(400, 'AUDIT_RANGE_INVALID', 'Range too large');
      expectSafe(
        translateApiError(t, auditRange) === t('errors:AUDIT_RANGE_INVALID'),
        'AUDIT_RANGE_INVALID must translate to its catalog entry',
      );

      // PASSWORD_POLICY with known reasons and unknown reason
      for (const reason of PASSWORD_POLICY_REASONS) {
        const policyErr = new ApiRequestError(400, 'PASSWORD_POLICY', 'Weak password', { reason });
        expectSafe(
          translateApiError(t, policyErr) === t(`errors:passwordPolicy.${reason}`),
          'PASSWORD_POLICY known reason must translate to its policy entry',
        );
      }
      const unknownReason = new ApiRequestError(400, 'PASSWORD_POLICY', 'Weak password', {
        reason: 'UNKNOWN_REASON',
      });
      expectSafe(
        translateApiError(t, unknownReason) === t('errors:PASSWORD_POLICY'),
        'PASSWORD_POLICY unknown reason must fall back to errors:PASSWORD_POLICY',
      );

      // 429 RATE_LIMITED with and without LOCK_TIMEOUT
      const rateLimit = new ApiRequestError(429, 'RATE_LIMITED', 'Too many requests');
      expectSafe(
        translateApiError(t, rateLimit) === t('errors:RATE_LIMITED'),
        '429 RATE_LIMITED must translate to errors:RATE_LIMITED',
      );

      const lockTimeout = new ApiRequestError(429, 'RATE_LIMITED', 'Busy', {
        reason: 'LOCK_TIMEOUT',
      });
      expectSafe(
        translateApiError(t, lockTimeout) === t('errors:LOCK_TIMEOUT'),
        '429 RATE_LIMITED with LOCK_TIMEOUT must translate to errors:LOCK_TIMEOUT',
      );
      expectSafe(
        translateApiError(t, lockTimeout) !== translateApiError(t, rateLimit),
        '429 LOCK_TIMEOUT message must differ from RATE_LIMITED message',
      );

      // Non-429 status with RATE_LIMITED + LOCK_TIMEOUT must NOT map to LOCK_TIMEOUT
      const non429LockTimeout = new ApiRequestError(400, 'RATE_LIMITED', 'Busy', {
        reason: 'LOCK_TIMEOUT',
      });
      expectSafe(
        translateApiError(t, non429LockTimeout) === t('errors:RATE_LIMITED'),
        'Non-429 RATE_LIMITED with LOCK_TIMEOUT must map to errors:RATE_LIMITED',
      );
    }
  });

  it('handles unknown code, network error, and never leaks sensitive text from error.message', async () => {
    for (const lng of ['vi', 'en'] as const) {
      await i18next.changeLanguage(lng);
      const t = i18next.getFixedT(lng);

      const secret = 'SuperSecretPass! 09xx xxx 999 secret@example.com';
      const unknownCode = new ApiRequestError(400, 'TOTALLY_UNKNOWN_CODE', secret);
      const translatedUnknown = translateApiError(t, unknownCode);
      expectSafe(
        translatedUnknown === t('errors:UNKNOWN'),
        'Unknown API error code must translate to errors:UNKNOWN',
      );
      expectSafe(
        !translatedUnknown.includes(secret),
        'Translated unknown error must not leak raw error message',
      );

      const netErr = new TypeError(`Failed to fetch: ${secret}`);
      const translatedNet = translateApiError(t, netErr);
      expectSafe(
        translatedNet === t('errors:NETWORK'),
        'Network error must translate to errors:NETWORK',
      );
      expectSafe(
        !translatedNet.includes(secret),
        'Translated network error must not leak raw error message',
      );

      const genericErr = new Error(secret);
      expectSafe(
        translateApiError(t, genericErr) === t('errors:UNKNOWN'),
        'Generic Error must translate to errors:UNKNOWN',
      );
    }
  });
});

describe('extractFieldErrors', () => {
  it('extracts details.field and details.issues[].path with array indices and ignores invalid/dangerous paths', async () => {
    await i18next.changeLanguage('en');
    const t = i18next.getFixedT('en');

    const err = new ApiRequestError(400, 'VALIDATION_FAILED', 'Validation failed', {
      field: 'email',
      issues: [
        { path: ['items', 0, 'serial_no'], message: 'raw' },
        { path: ['email'], message: 'duplicate should keep first' },
        { path: [], message: 'empty path ignored' },
        { path: ['items', '', 'code'], message: 'empty segment ignored' },
        { path: ['__proto__', 'polluted'], message: 'proto ignored' },
        { path: ['prototype', 'x'], message: 'prototype ignored' },
        { path: ['constructor', 'y'], message: 'constructor ignored' },
        { path: ['items', -1, 'code'], message: 'negative index ignored' },
        { path: ['items', 1.5, 'code'], message: 'non-integer index ignored' },
        { path: ['items', true], message: 'non-string/number ignored' },
        { path: 'not-an-array', message: 'bad shape ignored' },
      ],
    });

    const fields = extractFieldErrors(t, err);
    expect(fields).toEqual({
      email: t('errors:VALIDATION_FAILED'),
      'items.0.serial_no': t('errors:VALIDATION_FAILED'),
    });
    expect(Object.prototype.hasOwnProperty.call(fields, '__proto__')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(fields, 'prototype')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(fields, 'constructor')).toBe(false);
  });

  it('preserves numeric-looking strings and spaces in details.issues[].path', () => {
    const t = i18next.getFixedT('vi');
    const err = new ApiRequestError(400, 'VALIDATION_FAILED', 'Bad', {
      issues: [
        { path: ['items', '-1', 'code'] },
        { path: ['items', '1.5', 'code'] },
        { path: ['metadata', ' mã '] },
      ],
    });
    expect(extractFieldErrors(t, err)).toEqual({
      'items.-1.code': t('errors:VALIDATION_FAILED'),
      'items.1.5.code': t('errors:VALIDATION_FAILED'),
      'metadata. mã ': t('errors:VALIDATION_FAILED'),
    });
  });

  it('accepts Unicode field names in both details.field string and details.issues[].path array', () => {
    const t = i18next.getFixedT('vi');
    const err = new ApiRequestError(400, 'VALIDATION_FAILED', 'Bad', {
      field: 'metadata.mã',
      issues: [
        { path: ['metadata', 'tên_hiển_thị'], message: 'raw' },
        { path: ['items', 0, 'mã'], message: 'raw' },
      ],
    });
    expect(extractFieldErrors(t, err)).toEqual({
      'metadata.mã': t('errors:VALIDATION_FAILED'),
      'metadata.tên_hiển_thị': t('errors:VALIDATION_FAILED'),
      'items.0.mã': t('errors:VALIDATION_FAILED'),
    });
  });

  it.each(['metadata. mã ', 'items.0.code', 'metadata.-mã'])(
    'preserves details.field %s',
    (field) => {
      const t = i18next.getFixedT('en');
      const err = new ApiRequestError(400, 'VALIDATION_FAILED', 'Bad', { field });
      expect(extractFieldErrors(t, err)).toEqual({ [field]: t('errors:VALIDATION_FAILED') });
    },
  );

  it.each([
    'items.-1.code',
    '-1',
    'items.-1abc.code',
    'items..code',
    'items.__proto__.code',
    'items.prototype.code',
    'items.constructor.code',
  ])('rejects invalid details.field %s', (field) => {
    const t = i18next.getFixedT('en');
    const err = new ApiRequestError(400, 'VALIDATION_FAILED', 'Bad', { field });
    expect(extractFieldErrors(t, err)).toEqual({});
  });

  it('returns empty object for D45 without details.field and for non-API errors', () => {
    const t = i18next.getFixedT('vi');
    const d45 = new ApiRequestError(422, 'ADMIN_REQUIRES_ALL_STATIONS', 'Admin needs all');
    expect(extractFieldErrors(t, d45)).toEqual({});
    expect(extractFieldErrors(t, new Error('oops'))).toEqual({});
  });
});

describe('translateImportIssue', () => {
  it('formats cell error, warning, and row-level error without column, never using raw message', async () => {
    for (const lng of ['vi', 'en'] as const) {
      await i18next.changeLanguage(lng);
      const t = i18next.getFixedT(lng);

      const cellErr = translateImportIssue(t, {
        row: 4,
        column: 'serial_no',
        code: 'DUPLICATE_IN_FILE',
      });
      expect(cellErr).toBe(
        t('errors:importCell', {
          row: 4,
          column: 'serial_no',
          reason: t('errors:DUPLICATE_IN_FILE'),
        }),
      );

      const warning: ImportWarningItem = {
        row: 7,
        column: 'branch_name',
        code: 'BRANCH_VALUE_MISMATCH',
        message: 'Raw cell content secret_value',
      };
      const translatedWarning = translateImportIssue(t, warning);
      expectSafe(
        translatedWarning ===
          t('errors:importCell', {
            row: 7,
            column: 'branch_name',
            reason: t('errors:BRANCH_VALUE_MISMATCH'),
          }),
        'Translated import warning must match errors:importCell format',
      );
      expectSafe(
        !translatedWarning.includes('secret_value'),
        'Translated import warning must not leak raw message',
      );

      const rowErr = translateImportIssue(t, {
        row: 9,
        column: null,
        code: 'EQUIPMENT_HAS_ERRORS',
      });
      expect(rowErr).toBe(
        t('errors:importRow', {
          row: 9,
          reason: t('errors:EQUIPMENT_HAS_ERRORS'),
        }),
      );

      const unknownImport = translateImportIssue(t, {
        row: 12,
        column: null,
        code: 'UNRECOGNIZED_CODE',
      });
      expect(unknownImport).toBe(
        t('errors:importRow', {
          row: 12,
          reason: t('errors:UNKNOWN'),
        }),
      );
    }
  });
});
