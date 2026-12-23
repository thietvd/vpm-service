import { useTranslation } from 'react-i18next';
import { CustomerPicker } from '../../components/CustomerPicker';

export interface CustomerFieldProps {
  value: number | null;
  onChange: (customerId: number) => void;
  canView: boolean;
  /** Tắt nguồn khi phiên đang đồng bộ lại. */
  sourcesEnabled: boolean;
  disabled?: boolean;
  error?: string | null;
}

/** Ô khách hàng của người ký: bắt buộc chọn, giữ nhãn riêng của màn Người dùng. */
export function CustomerField({
  value,
  onChange,
  canView,
  sourcesEnabled,
  disabled = false,
  error = null,
}: CustomerFieldProps) {
  const { t } = useTranslation('users');

  return (
    <CustomerPicker
      value={value}
      onChange={(next) => {
        if (next !== null) {
          onChange(next);
        }
      }}
      required
      disabled={disabled || !canView}
      sourcesEnabled={sourcesEnabled}
      error={error}
      label={t('users.form.customer')}
      labels={{
        search: t('users.form.customerSearch'),
        searchPlaceholder: t('users.form.customerSearchPlaceholder'),
        searchApply: t('users.form.customerSearchApply'),
        placeholder: t('users.form.customerPlaceholder'),
        current: t('users.form.customerCurrent'),
        loading: t('users.form.sourceLoading'),
        loadError: t('users.form.sourceLoadError'),
        selectedLoadError: t('users.form.customerLoadError'),
        empty: t('users.form.customerEmpty'),
      }}
    />
  );
}
