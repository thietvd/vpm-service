import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { mapApiErrorToForm } from '../../i18n/form-errors';

/** Lỗi của từng ô, gộp lỗi kiểm ở biểu mẫu và lỗi máy chủ. Sửa ô nào thì lỗi của ô đó mất. */
export function useFieldErrors<F extends string>(fields: readonly F[], submitError: unknown) {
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
      : mapApiErrorToForm(t, submitError, { fields });

  return {
    general: server.general,
    errorOf: (field: F): string | null => {
      const key: string | undefined = clientErrors[field];
      if (key !== undefined) {
        return t(key);
      }
      return dismissedFields.includes(field) ? null : (server.fieldErrors[field] ?? null);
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
