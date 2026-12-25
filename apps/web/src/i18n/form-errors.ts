import { ApiRequestError } from '@vpm/api-client';
import type { TFunction } from 'i18next';
import { extractFieldErrors, translateApiError } from './api-error';

export interface MapApiErrorToFormOptions {
  fields: readonly string[];
  codeToField?: Readonly<Record<string, string>>;
}

export interface MappedFormErrors {
  fieldErrors: Record<string, string>;
  general: string | null;
}

export function mapApiErrorToForm(
  t: TFunction,
  error: unknown,
  opts: MapApiErrorToFormOptions,
): MappedFormErrors {
  const fieldSet = new Set(opts.fields);
  const extracted = extractFieldErrors(t, error);
  const fieldErrors: Record<string, string> = {};

  for (const [field, message] of Object.entries(extracted)) {
    if (fieldSet.has(field)) {
      fieldErrors[field] = message;
    }
  }

  if (Object.keys(fieldErrors).length > 0) {
    return { fieldErrors, general: null };
  }

  if (error instanceof ApiRequestError && error.status === 409) {
    return {
      fieldErrors: {},
      general: translateApiError(t, error),
    };
  }

  if (
    error instanceof ApiRequestError &&
    opts.codeToField &&
    Object.prototype.hasOwnProperty.call(opts.codeToField, error.code)
  ) {
    const mappedField = opts.codeToField[error.code];
    if (mappedField !== undefined && fieldSet.has(mappedField)) {
      fieldErrors[mappedField] = translateApiError(t, error);
      return { fieldErrors, general: null };
    }
  }

  return {
    fieldErrors: {},
    general: translateApiError(t, error),
  };
}
