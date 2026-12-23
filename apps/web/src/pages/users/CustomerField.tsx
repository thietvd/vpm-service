import { Button, Group, Pagination, Select, Stack, Text, TextInput } from '@mantine/core';
import { IconSearch } from '@tabler/icons-react';
import type { ListCustomersQuery } from '@vpm/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { customersKeys, useGetCustomer, useListCustomers } from '../../queries/customers';
import { useSession } from '../../session/useSession';
import { tokens } from '../../theme/tokens.gen';
import { SourceError } from './SourceError';
import { toSourceState, useDeniedQuery } from './useDeniedQuery';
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
  const { me } = useSession();
  const userId = me?.id ?? null;
  const [searchDraft, setSearchDraft] = useState('');
  const [query, setQuery] = useState<Partial<ListCustomersQuery>>({
    page: 1,
    page_size: CUSTOMER_PAGE_SIZE,
  });

  // useListCustomers không tự kiểm quyền.
  const listDenied = useDeniedQuery(customersKeys.listCustomers(userId, query));
  const list = toSourceState(
    useListCustomers(query, sourcesEnabled && canView && listDenied.deniedError === null),
    listDenied,
  );
  const items = list.data?.items ?? [];
  const inPage = items.some((item) => item.id === value);
  const needsSelected = canView && list.isReady && value !== null && !inPage;
  const selectedDenied = useDeniedQuery(customersKeys.getCustomer(userId, value));
  const selected = toSourceState(
    useGetCustomer(value, sourcesEnabled && needsSelected && selectedDenied.deniedError === null),
    selectedDenied,
  );

  const options = items.map((item) => ({ value: String(item.id), label: item.name }));
  if (value !== null && !inPage) {
    options.unshift({
      value: String(value),
      label:
        (needsSelected ? selected.data?.name : undefined) ?? t('users:users.form.customerCurrent'),
    });
  }

  const totalPages = Math.ceil((list.data?.total ?? 0) / CUSTOMER_PAGE_SIZE);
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
            ? list.isPending
              ? t('users:users.form.sourceLoading')
              : undefined
            : missingPermissionText(t, 'customer.view')
        }
        placeholder={t('users:users.form.customerPlaceholder')}
        withAsterisk
        data={options}
        value={value === null ? null : String(value)}
        allowDeselect={false}
        disabled={disabled || !canView || !list.isReady}
        error={error}
        classNames={{ input: 'vpm-touch-input', option: 'vpm-touch-control' }}
        styles={INPUT_STYLES}
        onChange={(next) => {
          if (next !== null) {
            onChange(Number(next));
          }
        }}
      />

      {canView && list.isFailed ? (
        <SourceError testId="source-error-customers" onRetry={list.retry}>
          {t('users:users.form.sourceLoadError')}
        </SourceError>
      ) : null}
      {needsSelected && selected.isFailed ? (
        <SourceError testId="source-error-customer" onRetry={selected.retry}>
          {t('users:users.form.customerLoadError')}
        </SourceError>
      ) : null}
      {list.isReady && items.length === 0 ? (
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
