import { Badge, Card, Group, Pagination, Stack, Table, Text, Title } from '@mantine/core';
import { ApiRequestError } from '@vpm/api-client';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState } from '../../components/EmptyState';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { OvertimeBadge } from '../../components/OvertimeBadge';
import { StatusBadge } from '../../components/StatusBadge';
import { useListTicketReports } from '../../queries/reports';
import { tokens } from '../../theme/tokens.gen';
import { formatVnDateTime } from '../tickets/format';

const PAGE_SIZE = 20;

function isTemporaryReloadError(error: Error): boolean {
  if (error instanceof ApiRequestError) {
    return error.status === 408 || (error.status >= 500 && error.status < 600);
  }
  return error instanceof TypeError || error.name === 'TimeoutError' || error.name === 'AbortError';
}

export function ReportsPage() {
  const { t } = useTranslation(['samples', 'ticket']);
  const [page, setPage] = useState(1);

  const { data, isPending, isError, error, refetch } = useListTicketReports({
    page,
    page_size: PAGE_SIZE,
  });

  const dash = t('ticket:emptyValue');
  const keepList = Boolean(data) && isError && isTemporaryReloadError(error);

  if (isPending) {
    return <LoadingState rows={6} />;
  }

  if ((isError && !keepList) || !data) {
    return (
      <Stack gap="md">
        <Group gap="sm" align="center" wrap="wrap">
          <Title order={1}>{t('samples:reports.title')}</Title>
          <Badge
            variant="light"
            radius="xl"
            styles={{
              root: {
                backgroundColor: tokens.colors['info-soft'],
                color: tokens.colors.info,
                textTransform: 'none',
              },
            }}
          >
            {t('samples:readOnlyBadge')}
          </Badge>
        </Group>
        <ErrorState
          error={error}
          onRetry={() => {
            void refetch();
          }}
        />
      </Stack>
    );
  }

  const totalPages = Math.max(1, Math.ceil(data.total / PAGE_SIZE));

  return (
    <Stack gap="lg">
      <Group justify="space-between" align="flex-end" wrap="wrap" gap="sm">
        <Group gap="sm" align="center" wrap="wrap">
          <Title order={1}>{t('samples:reports.title')}</Title>
          <Badge
            variant="light"
            radius="xl"
            styles={{
              root: {
                backgroundColor: tokens.colors['info-soft'],
                color: tokens.colors.info,
                textTransform: 'none',
              },
            }}
          >
            {t('samples:readOnlyBadge')}
          </Badge>
        </Group>
        <Text
          size="sm"
          fw={tokens.typography['label-md'].fontWeight}
          c={tokens.colors.muted}
          data-testid="sample-reports-total"
          style={{ fontFeatureSettings: tokens.typography['data-md'].fontFeature }}
        >
          {t('samples:reports.total', { total: data.total })}
        </Text>
      </Group>

      {keepList ? (
        <ErrorState
          error={error}
          onRetry={() => {
            void refetch();
          }}
        />
      ) : null}

      <Card style={{ backgroundColor: tokens.colors.surface, borderColor: tokens.colors.border }}>
        {data.items.length === 0 ? (
          <EmptyState message={t('samples:reports.empty')} />
        ) : (
          <Stack gap="md">
            <Table.ScrollContainer minWidth={980}>
              <Table highlightOnHover verticalSpacing="sm" horizontalSpacing="md">
                <Table.Thead
                  style={{ backgroundColor: tokens.components['table-header'].backgroundColor }}
                >
                  <Table.Tr>
                    <Table.Th>{t('samples:reports.columns.ticketNo')}</Table.Th>
                    <Table.Th>{t('samples:reports.columns.status')}</Table.Th>
                    <Table.Th>{t('samples:reports.columns.customer')}</Table.Th>
                    <Table.Th>{t('samples:reports.columns.branch')}</Table.Th>
                    <Table.Th>{t('samples:reports.columns.equipment')}</Table.Th>
                    <Table.Th>{t('samples:reports.columns.callInTime')}</Table.Th>
                    <Table.Th ta="right" pr="xl" style={{ whiteSpace: 'nowrap', minWidth: 130 }}>
                      {t('samples:reports.columns.commitTat')}
                    </Table.Th>
                    <Table.Th pl="md" style={{ whiteSpace: 'nowrap', minWidth: 120 }}>
                      {t('samples:reports.columns.qualified')}
                    </Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {data.items.map((item) => (
                    <Table.Tr key={item.id} data-testid="sample-report-row">
                      <Table.Td
                        style={{
                          fontWeight: tokens.typography['label-md'].fontWeight,
                          fontFeatureSettings: tokens.typography['data-md'].fontFeature,
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {item.ticket_no}
                      </Table.Td>
                      <Table.Td>
                        <Group gap="xs" wrap="nowrap">
                          <StatusBadge status={item.status} />
                          <OvertimeBadge is_overtime={item.is_overtime} />
                        </Group>
                      </Table.Td>
                      <Table.Td>{item.customer_name}</Table.Td>
                      <Table.Td>{item.branch_name}</Table.Td>
                      <Table.Td style={{ fontFamily: tokens.typography['code-sm'].fontFamily }}>
                        {item.serial_no}
                      </Table.Td>
                      <Table.Td
                        style={{
                          fontFeatureSettings: tokens.typography['data-md'].fontFeature,
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {formatVnDateTime(item.call_in_time, dash)}
                      </Table.Td>
                      <Table.Td
                        ta="right"
                        pr="xl"
                        style={{
                          fontFeatureSettings: tokens.typography['data-md'].fontFeature,
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {item.commit_tat_hours !== null
                          ? t('samples:reports.tatHours', { hours: item.commit_tat_hours })
                          : dash}
                      </Table.Td>
                      <Table.Td pl="md" style={{ whiteSpace: 'nowrap' }}>
                        <Text size="sm" c={tokens.colors.muted}>
                          {t('samples:reports.notCalculated')}
                        </Text>
                      </Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>

            {totalPages > 1 ? (
              <Group justify="flex-end">
                <Pagination total={totalPages} value={page} onChange={setPage} />
              </Group>
            ) : null}
          </Stack>
        )}
      </Card>
    </Stack>
  );
}
