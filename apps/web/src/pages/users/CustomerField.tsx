import { Button, Group, Pagination, Select, Stack, Text, TextInput } from '@mantine/core';
import { IconSearch } from '@tabler/icons-react';
import type { ListCustomersQuery } from '@vpm/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AdminAlert } from '../../components/admin/AdminAlert';
import { useGetCustomer, useListCustomers } from '../../queries/customers';
import { tokens } from '../../theme/tokens.gen';
import { missingPermissionText } from './user-helpers';

const CUSTOMER_PAGE_SIZE = 50;
const INPUT_STYLES = { input: { fontSize: tokens.typography['body-lg'].fontSize } };

export interface CustomerFieldProps {
  value: number | null;
  onChange: (customerId: number) => void;
  canView: boolean;
  /** Tắt nguồn khi phiên đang đồng bộ lại. */
  sourcesEnabled: boolean;
  disabled?: boolean;
  error?: string | null;
}

export function CustomerField({
  value,
  onChange,
  canView,
  sourcesEnabled,
  disabled = false,
  error = null,
}: CustomerFieldProps) {
  const { t } = useTranslation(['users', 'common']);
  const [searchDraft, setSearchDraft] = useState('');
  const [query, setQuery] = useState<Partial<ListCustomersQuery>>({
    page: 1,
    page_size: CUSTOMER_PAGE_SIZE,
  });

  // useListCustomers không tự kiểm quyền.
  const listQuery = useListCustomers(query, sourcesEnabled && canView);
  const items = listQuery.data?.items ?? [];
  const inPage = items.some((item) => item.id === value);
  const selectedQuery = useGetCustomer(
    value,
    sourcesEnabled && canView && listQuery.isSuccess && !inPage,
  );

  const options = items.map((item) => ({ value: String(item.id), label: item.name }));
  if (value !== null && !inPage) {
    options.unshift({
      value: String(value),
      label: selectedQuery.data?.name ?? t('users:users.form.customerCurrent'),
    });
  }

  const totalPages = Math.ceil((listQuery.data?.total ?? 0) / CUSTOMER_PAGE_SIZE);
  const search = () => {
    const q = searchDraft.trim();
    setQuery({ page: 1, page_size: CUSTOMER_PAGE_SIZE, ...(q !== '' ? { q } : {}) });
  };

  return (
    <Stack gap="xs" style={{ minWidth: 0 }}>
      {canView ? (
        <Group align="flex-end" wrap="wrap" gap="sm">
          <TextInput
            label={t('users:users.form.customerSearch')}
            placeholder={t('users:users.form.customerSearchPlaceholder')}
            value={searchDraft}
            maxLength={200}
            disabled={disabled}
            style={{ flex: '1 1 200px', minWidth: 0 }}
            classNames={{ input: 'vpm-touch-input' }}
            styles={INPUT_STYLES}
            onChange={(event) => setSearchDraft(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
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
            {t('users:users.form.customerSearchApply')}
          </Button>
        </Group>
      ) : null}

      <Select
        label={t('users:users.form.customer')}
        description={
          canView
            ? listQuery.isPending
              ? t('users:users.form.sourceLoading')
              : undefined
            : missingPermissionText(t, 'customer.view')
        }
        placeholder={t('users:users.form.customerPlaceholder')}
        withAsterisk
        data={options}
        value={value === null ? null : String(value)}
        allowDeselect={false}
        disabled={disabled || !canView || !listQuery.isSuccess}
        error={error}
        classNames={{ input: 'vpm-touch-input', option: 'vpm-touch-control' }}
        styles={INPUT_STYLES}
        onChange={(next) => {
          if (next !== null) {
            onChange(Number(next));
          }
        }}
      />

      {canView && listQuery.isError ? (
        <AdminAlert
          variant="danger"
          action={
            <Button
              type="button"
              variant="default"
              className="vpm-touch-control"
              onClick={() => void listQuery.refetch()}
            >
              {t('common:retry')}
            </Button>
          }
        >
          {t('users:users.form.sourceLoadError')}
        </AdminAlert>
      ) : null}
      {listQuery.isSuccess && items.length === 0 ? (
        <Text size="sm" c={tokens.colors.muted}>
          {t('users:users.form.customerEmpty')}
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
            'aria-label': t(`users:pagination.${control}`),
          })}
          getItemProps={(item) => ({
            type: 'button',
            'aria-label': t('users:pagination.page', { page: item }),
          })}
          onChange={(page) => setQuery((prev) => ({ ...prev, page }))}
        />
      ) : null}
    </Stack>
  );
}
