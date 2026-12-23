import { Badge, Button, Card, Group, SimpleGrid, Stack, Text, Title } from '@mantine/core';
import { IconEdit } from '@tabler/icons-react';
import type { CustomerDto } from '@vpm/shared';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { AdminAlert } from '../../components/admin/AdminAlert';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { translateApiError } from '../../i18n/api-error';
import { customersKeys, useCustomerMutations, useGetCustomer } from '../../queries/customers';
import { useSession } from '../../session/useSession';
import { tokens } from '../../theme/tokens.gen';
import { toSourceState, useDeniedQuery } from '../users/useDeniedQuery';
import { useLatestRecord } from '../users/useLatestRecord';
import { formatUserDateTime } from '../users/user-helpers';
import { BranchesPanel } from './BranchesPanel';
import { ConfigPanel } from './ConfigPanel';
import { ContactsPanel } from './ContactsPanel';
import { CustomerFormModal, type CustomerFormSubmitPayload } from './CustomerFormModal';
import { useRecordModal } from './useRecordModal';
import { SavedNotice } from './WriteFeedback';

/** Đổi khách hàng thì dựng lại cả cây, để hộp, nháp và lỗi của khách hàng trước không còn. */
export function CustomerDetailPage() {
  const { id } = useParams();
  const customerId = Number(id);
  return <CustomerDetail key={customerId} customerId={customerId} />;
}

function CustomerDetail({ customerId }: { customerId: number }) {
  const { t } = useTranslation(['customers', 'common', 'errors']);
  const { me, can } = useSession();
  const canManage = can('customer.manage');
  const mutations = useCustomerMutations();

  const detailKey = customersKeys.getCustomer(me?.id ?? null, customerId);
  const denied = useDeniedQuery(detailKey);
  const isDenied = denied.deniedError !== null;
  const customerQuery = useGetCustomer(customerId, !isDenied);
  const source = toSourceState(customerQuery, denied);
  const customer = source.data;

  const record = useRecordModal<CustomerDto>({
    queryKey: detailKey,
    query: customerQuery,
    isDenied,
    write: mutations,
  });
  const { modal } = record;
  const latest = useLatestRecord<CustomerDto, CustomerDto>({
    queryKey: detailKey,
    query: customerQuery,
    pick: (data) => data,
  });

  const handleSubmit = (payload: CustomerFormSubmitPayload) => {
    if (payload.kind !== 'edit') {
      return;
    }
    void record.submit({ openSeq: payload.openSeq, targetId: payload.id }, (expectedScope) =>
      mutations.update({ id: payload.id, input: payload.input, expectedScope }),
    );
  };

  // Khóa ghi có thể đang chờ từ lần lưu ở màn khác, nên chưa có dữ liệu cũng phải báo.
  const notice = (
    <SavedNotice
      name={record.saved?.name ?? null}
      needsReload={record.needsReload}
      onReload={source.retry}
      onDismiss={record.dismissSaved}
    />
  );

  // Chỉ thay cả trang khi chưa có dữ liệu lần nào. Có rồi thì lỗi nền chỉ thêm dải báo.
  if (customer === undefined) {
    return (
      <Stack gap="lg">
        {notice}
        {source.isFailed ? (
          <ErrorState error={denied.deniedError ?? customerQuery.error} onRetry={source.retry} />
        ) : (
          <LoadingState rows={6} />
        )}
      </Stack>
    );
  }

  const dash = t('customers:customer.emptyValue');
  const facts = [
    ['alias', customer.alias ?? dash],
    ['register_address', customer.register_address],
    ['email', customer.email ?? dash],
    [
      'level',
      customer.level === null
        ? t('customers:customer.levelNone')
        : t(`customers:customer.levels.${customer.level}`),
    ],
    ['updated_at', formatUserDateTime(customer.updated_at, dash)],
  ] as const;

  return (
    <Stack gap="lg">
      <Group gap="sm" wrap="wrap">
        <Title order={1} style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
          {customer.name}
        </Title>
        <Badge
          variant="light"
          color={customer.active ? 'teal' : 'gray'}
          style={{ minWidth: 'max-content' }}
        >
          {t(`customers:customer.status.${customer.active ? 'active' : 'inactive'}`)}
        </Badge>
      </Group>

      {notice}
      {source.isFailed && !record.needsReload ? (
        <AdminAlert
          variant="danger"
          action={
            <Button
              type="button"
              variant="default"
              className="vpm-touch-control"
              onClick={source.retry}
            >
              {t('common:retry')}
            </Button>
          }
        >
          {translateApiError(t, customerQuery.error)}
        </AdminAlert>
      ) : null}

      <Card
        component="section"
        aria-labelledby="customer-info-title"
        data-testid="customer-info"
        style={{ backgroundColor: tokens.colors.surface, borderColor: tokens.colors.border }}
      >
        <Stack gap="md">
          <Group justify="space-between" align="flex-start" wrap="wrap" gap="sm">
            <Title order={2} size="h3" id="customer-info-title">
              {t('customers:detail.info')}
            </Title>
            {canManage ? (
              <Button
                type="button"
                variant="default"
                className="vpm-touch-control"
                disabled={record.isLocked}
                leftSection={<IconEdit size={16} aria-hidden="true" />}
                onClick={() => record.open({ kind: 'edit', base: customer })}
              >
                {t('customers:detail.edit')}
              </Button>
            ) : null}
          </Group>
          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
            {facts.map(([key, value]) => (
              <Stack key={key} gap={2} style={{ minWidth: 0 }}>
                <Text size="sm" c={tokens.colors.muted}>
                  {t(`customers:customer.fields.${key}`)}
                </Text>
                <Text style={{ overflowWrap: 'anywhere' }}>{value}</Text>
              </Stack>
            ))}
          </SimpleGrid>
        </Stack>
      </Card>

      <BranchesPanel key={`branches-${customerId}`} customerId={customerId} />
      <ContactsPanel key={`contacts-${customerId}`} customerId={customerId} />
      {canManage ? <ConfigPanel key={`config-${customerId}`} customerId={customerId} /> : null}

      {modal !== null ? (
        <CustomerFormModal
          key={modal.openSeq}
          target={modal}
          conflict={record.hasConflict ? latest : null}
          isSubmitting={record.isSaving}
          submitError={record.submitError}
          onLatestLoaded={() => record.latestLoaded(modal.openSeq)}
          onClose={() => record.close(modal.openSeq)}
          onSubmit={handleSubmit}
        />
      ) : null}
    </Stack>
  );
}
