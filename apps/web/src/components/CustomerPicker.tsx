import { Button, Group, Pagination, Select, Stack, Text, TextInput } from '@mantine/core';
import { IconSearch, IconX } from '@tabler/icons-react';
import type { ListCustomersQuery } from '@vpm/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SourceError } from '../pages/users/SourceError';
import { toSourceState, useDeniedQuery } from '../pages/users/useDeniedQuery';
import { missingPermissionText } from '../pages/users/user-helpers';
import { customersKeys, useGetCustomer, useListCustomers } from '../queries/customers';
import { useSession } from '../session/useSession';
import { tokens } from '../theme/tokens.gen';

const CUSTOMER_PAGE_SIZE = 50;
const INPUT_STYLES = { input: { fontSize: tokens.typography['body-lg'].fontSize } };

export interface CustomerPickerLabels {
  search: string;
  searchPlaceholder: string;
  searchApply: string;
  placeholder: string;
  current: string;
  loading: string;
  loadError: string;
  selectedLoadError: string;
  empty: string;
}

export interface CustomerPickerProps {
  value: number | null;
  onChange: (value: number | null) => void;
  /** Tên đã có sẵn của giá trị đang chọn, vd từ bản ghi đang sửa. Có thì không GET chi tiết. */
  fallbackLabel?: string | null;
  clearable?: boolean;
  required?: boolean;
  disabled?: boolean;
  /** Tắt nguồn khi phiên đang đồng bộ lại. */
  sourcesEnabled?: boolean;
  error?: string | null;
  label?: string;
  labels?: Partial<CustomerPickerLabels>;
}

export function CustomerPicker({
  value,
  onChange,
  fallbackLabel = null,
  clearable = false,
  required = false,
  disabled = false,
  sourcesEnabled = true,
  error = null,
  label,
  labels,
}: CustomerPickerProps) {
  const { t } = useTranslation(['customers', 'users', 'common']);
  const { me, can } = useSession();
  const userId = me?.id ?? null;
  const canView = can('customer.view');
  const active = canView && sourcesEnabled && !disabled;
  const labelOf = (key: keyof CustomerPickerLabels) =>
    labels?.[key] ?? t(`customers:picker.${key}`);

  const [searchDraft, setSearchDraft] = useState('');
  const [query, setQuery] = useState<Partial<ListCustomersQuery>>({
    page: 1,
    page_size: CUSTOMER_PAGE_SIZE,
  });

  // useListCustomers không tự kiểm quyền. Truy vấn bị tắt vẫn trả bản trong cache, nên thiếu
  // quyền thì phải bỏ cả dữ liệu.
  const listDenied = useDeniedQuery(customersKeys.listCustomers(userId, query));
  const list = toSourceState(
    useListCustomers(query, active && listDenied.deniedError === null),
    listDenied,
  );
  const isListReady = canView && list.isReady;
  const items = isListReady ? (list.data?.items ?? []) : [];
  const inPage = items.find((item) => item.id === value);
  const needsSelected =
    isListReady && value !== null && inPage === undefined && fallbackLabel === null;
  const selectedDenied = useDeniedQuery(customersKeys.getCustomer(userId, value));
  const selected = toSourceState(
    useGetCustomer(value, active && needsSelected && selectedDenied.deniedError === null),
    selectedDenied,
  );

  const options = items.map((item) => ({ value: String(item.id), label: item.name }));
  if (value !== null && inPage === undefined) {
    options.unshift({
      value: String(value),
      label:
        fallbackLabel ?? (needsSelected ? selected.data?.name : undefined) ?? labelOf('current'),
    });
  }

  const totalPages = Math.ceil((isListReady ? (list.data?.total ?? 0) : 0) / CUSTOMER_PAGE_SIZE);

  // Mọi đường thao tác đều kiểm lại, vì nút thử lại không bị khóa theo ô chọn.
  const search = () => {
    if (!active) {
      return;
    }
    const q = searchDraft.trim();
    setQuery({ page: 1, page_size: CUSTOMER_PAGE_SIZE, ...(q !== '' ? { q } : {}) });
  };
  const changePage = (page: number) => {
    if (active) {
      setQuery((prev) => ({ ...prev, page }));
    }
  };
  const canClear = clearable && !required;
  const change = (next: number | null) => {
    if (active && (next !== null || canClear)) {
      onChange(next);
    }
  };
  const retry = (source: { retry: () => void }) => () => {
    if (active) {
      source.retry();
    }
  };

  return (
    <Stack gap="xs" style={{ minWidth: 0 }}>
      {canView ? (
        <Group align="flex-end" wrap="wrap" gap="sm">
          <TextInput
            label={labelOf('search')}
            placeholder={labelOf('searchPlaceholder')}
            value={searchDraft}
            maxLength={200}
            disabled={disabled}
            style={{ flex: '1 1 200px', minWidth: 0 }}
            classNames={{ input: 'vpm-touch-input' }}
            styles={INPUT_STYLES}
            onChange={(event) => setSearchDraft(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                // Ô này nằm trong biểu mẫu của màn, Enter không được gửi biểu mẫu đó.
                event.preventDefault();
                search();
              }
            }}
          />
          <Button
            type="button"
            variant="default"
            className="vpm-touch-control"
            disabled={disabled}
            leftSection={<IconSearch size={16} aria-hidden="true" />}
            onClick={search}
          >
            {labelOf('searchApply')}
          </Button>
        </Group>
      ) : null}

      <Select
        label={label ?? t('customers:picker.label')}
        description={
          !canView
            ? missingPermissionText(t, 'customer.view')
            : !disabled && list.isPending
              ? labelOf('loading')
              : undefined
        }
        placeholder={labelOf('placeholder')}
        withAsterisk={required}
        data={options}
        value={value === null ? null : String(value)}
        allowDeselect={false}
        disabled={disabled || !isListReady}
        error={error}
        classNames={{ input: 'vpm-touch-input', option: 'vpm-touch-control' }}
        styles={INPUT_STYLES}
        onChange={(next) => change(next === null ? null : Number(next))}
      />
      {canClear && value !== null ? (
        <Group>
          <Button
            type="button"
            variant="default"
            className="vpm-touch-control"
            disabled={!active}
            leftSection={<IconX size={16} aria-hidden="true" />}
            onClick={() => change(null)}
          >
            {t('customers:picker.clear')}
          </Button>
        </Group>
      ) : null}

      {canView && list.isFailed ? (
        <SourceError testId="source-error-customers" onRetry={retry(list)}>
          {labelOf('loadError')}
        </SourceError>
      ) : null}
      {needsSelected && selected.isFailed ? (
        <SourceError testId="source-error-customer" onRetry={retry(selected)}>
          {labelOf('selectedLoadError')}
        </SourceError>
      ) : null}
      {isListReady && items.length === 0 ? (
        <Text size="sm" c={tokens.colors.muted}>
          {labelOf('empty')}
        </Text>
      ) : null}
      {totalPages > 1 ? (
        <Pagination
          total={totalPages}
          value={query.page ?? 1}
          siblings={0}
          disabled={disabled}
          classNames={{ control: 'vpm-touch-control' }}
          getControlProps={(control) => ({
            type: 'button',
            'aria-label': t(`customers:list.pagination.${control}`),
          })}
          getItemProps={(item) => ({
            type: 'button',
            'aria-label': t('customers:list.pagination.page', { page: item }),
          })}
          onChange={changePage}
        />
      ) : null}
    </Stack>
  );
}
