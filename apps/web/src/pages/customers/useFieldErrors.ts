import { ApiRequestError } from '@vpm/api-client';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { mapApiErrorToForm } from '../../i18n/form-errors';

export interface UseFieldErrorsOptions {
  /** Mã lỗi → ô, cho lỗi máy chủ không nêu `details.field`. Không áp dụng cho 409. */
  codeToField?: Readonly<Record<string, string>>;
  /** Mã lỗi → khóa i18n, thay câu mặc định tại ô đã có lỗi. Lỗi chung không đổi. */
  textByCode?: Readonly<Record<string, string>>;
}

/** Lỗi của từng ô, gộp lỗi kiểm ở biểu mẫu và lỗi máy chủ. Sửa ô nào thì lỗi của ô đó mất. */
export function useFieldErrors<F extends string>(
  fields: readonly F[],
  submitError: unknown,
  { codeToField, textByCode = {} }: UseFieldErrorsOptions = {},
) {
  const { t } = useTranslation(['customers', 'errors']);
  const [clientErrors, setClientErrors] = useState<Partial<Record<F, string>>>({});
  const [dismissed, setDismissed] = useState<{ error: unknown; fields: readonly F[] }>({
    error: null,
    fields: [],
  });

  // Lần gửi sau có đối tượng lỗi mới, nên lỗi đã bỏ qua của lần trước không còn tác dụng.
  const dismissedFields = dismissed.error === submitError ? dismissed.fields : [];
  const server =
    submitError === null
      ? { fieldErrors: {} as Record<string, string>, general: null }
      : mapApiErrorToForm(t, submitError, { fields, codeToField });
  const ownTextKey =
    submitError instanceof ApiRequestError && Object.hasOwn(textByCode, submitError.code)
      ? textByCode[submitError.code]
      : undefined;

  return {
    general: server.general,
    errorOf: (field: F): string | null => {
      const key: string | undefined = clientErrors[field];
      if (key !== undefined) {
        return t(key);
      }
      const serverText = server.fieldErrors[field];
      if (serverText === undefined || dismissedFields.includes(field)) {
        return null;
      }
      return ownTextKey === undefined ? serverText : t(ownTextKey);
    },
    /** Bỏ lỗi của mọi ô được nêu trong một lần gọi. */
    clear: (...cleared: F[]) => {
      setClientErrors((prev) => {
        const next = { ...prev };
        for (const field of cleared) {
          delete next[field];
        }
        return next;
      });
      if (submitError !== null) {
        setDismissed({ error: submitError, fields: [...dismissedFields, ...cleared] });
      }
    },
    setClientErrors,
  };
}
