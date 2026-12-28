import { ApiRequestError, type ImportKind } from '@vpm/api-client';
import type { TFunction } from 'i18next';
import { translateApiError } from '../../i18n/api-error';
import { isUnknownImportOutcome } from '../../queries/excel';

/** Máy chủ trả key tiếng Anh. Người dùng cần tên cột in trong tệp. */
export function importColumnLabel(t: TFunction, kind: ImportKind, column: string): string {
  return t(`excel:columns.${kind}.${column}`, { defaultValue: column });
}

/** Máy chủ hết chỗ nhập, khác với chờ khóa quá lâu (`LOCK_TIMEOUT`) đã có câu riêng. */
function isImportSlotBusy(error: ApiRequestError): boolean {
  return error.status === 429 && error.details?.['reason'] !== 'LOCK_TIMEOUT';
}

function readMissingColumns(error: ApiRequestError): string[] | null {
  const columns: unknown = error.details?.['columns'];
  return Array.isArray(columns) &&
    columns.length > 0 &&
    columns.every((item) => typeof item === 'string')
    ? columns
    : null;
}

export function describeImportError(
  t: TFunction,
  error: unknown,
  context: { kind: ImportKind; step: 'check' | 'commit' },
): string {
  const { kind, step } = context;
  if (step === 'commit' && isUnknownImportOutcome(error)) {
    return t('excel:errors.unknownOutcome');
  }
  if (!(error instanceof ApiRequestError)) {
    return translateApiError(t, error);
  }
  if (error.status === 413) {
    return t('excel:errors.tooLarge');
  }
  if (isImportSlotBusy(error)) {
    return t('excel:errors.busy');
  }
  if (error.status === 403 && error.code === 'FORBIDDEN' && kind === 'equipment') {
    return t('excel:errors.forbiddenEquipment');
  }
  if (
    error.status === 409 &&
    error.code === 'CONFLICT' &&
    kind === 'equipment' &&
    error.details?.['field'] === 'serial_no'
  ) {
    return t('excel:errors.serialNoConflict');
  }
  if (error.status === 400) {
    if (error.code === 'MISSING_COLUMN') {
      const columns = readMissingColumns(error);
      if (columns !== null) {
        const labels = columns.map((column) => importColumnLabel(t, kind, column));
        return t('excel:errors.missingColumns', { columns: labels.join(', ') });
      }
    }
    if (error.code === 'DUPLICATE_COLUMN') {
      const column = error.details?.['column'];
      if (typeof column === 'string') {
        return t('excel:errors.duplicateColumn', { column: importColumnLabel(t, kind, column) });
      }
    }
    if (error.code === 'VALIDATION_FAILED') {
      return t('excel:errors.unreadable');
    }
  }
  return translateApiError(t, error);
}

export function describeTemplateError(t: TFunction, error: unknown): string {
  return error instanceof ApiRequestError && isImportSlotBusy(error)
    ? t('excel:errors.busy')
    : translateApiError(t, error);
}
