import { Button, Card, Group, Pagination, Stack, Table, Text, Title } from '@mantine/core';
import { ApiRequestError } from '@vpm/api-client';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { EmptyState } from '../../components/EmptyState';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { OvertimeBadge } from '../../components/OvertimeBadge';
import { StatusBadge } from '../../components/StatusBadge';
import { useListApprovals } from '../../queries/approvals';
import { tokens } from '../../theme/tokens.gen';
import { formatVnDateTime } from '../tickets/format';

const PAGE_SIZE = 20;

function isTemporaryReloadError(error: Error): boolean {
  if (error instanceof ApiRequestError) {
    return error.status === 408 || (error.status >= 500 && error.status < 600);
  }
  return error instanceof TypeError || error.name === 'TimeoutError' || error.name === 'AbortError';
}

export function ApprovalListPage() {
  const { t } = useTranslation(['approval', 'ticket', 'common']);
  const [page, setPage] = useState(1);

  const { data, isPending, isError, error, refetch } = useListApprovals({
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
        <Title order={1}>{t('approval:list.title')}</Title>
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
        <Stack gap={4}>
          <Title order={1}>{t('approval:list.title')}</Title>
          <Text size="sm" c={tokens.colors.muted}>
            {t('approval:list.subtitle')}
          </Text>
        </Stack>
        <Text
          size="sm"
          fw={tokens.typography['label-md'].fontWeight}
          c={tokens.colors.muted}
          data-testid="approval-list-total"
          style={{ fontFeatureSettings: tokens.typography['data-md'].fontFeature }}
        >
          {t('approval:list.total', { total: data.total })}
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
          <EmptyState message={t('approval:list.empty')} />
        ) : (
          <Stack gap="md">
            <Table.ScrollContainer minWidth={860}>
              <Table highlightOnHover verticalSpacing="sm">
                <Table.Thead
                  style={{ backgroundColor: tokens.components['table-header'].backgroundColor }}
                >
                  <Table.Tr>
                    <Table.Th>{t('approval:list.columns.ticketNo')}</Table.Th>
                    <Table.Th>{t('approval:list.columns.status')}</Table.Th>
                    <Table.Th>{t('approval:list.columns.customer')}</Table.Th>
                    <Table.Th>{t('approval:list.columns.branch')}</Table.Th>
                    <Table.Th>{t('approval:list.columns.equipment')}</Table.Th>
                    <Table.Th>{t('approval:list.columns.engineer')}</Table.Th>
                    <Table.Th>{t('approval:list.columns.callInTime')}</Table.Th>
                    <Table.Th>{t('approval:list.columns.actions')}</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {data.items.map((item) => (
                    <Table.Tr
                      key={item.id}
                      data-testid="approval-row"
                      data-approval-ticket={item.ticket_no}
                    >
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
                      <Table.Td>
                        <Stack gap={0}>
                          <Text
                            size="sm"
                            style={{ fontFamily: tokens.typography['code-sm'].fontFamily }}
                          >
                            {item.serial_no}
                          </Text>
                          <Text size="xs" c={tokens.colors.muted}>
                            {[item.equipment_type, item.terminal_no].filter(Boolean).join(' · ')}
                          </Text>
                        </Stack>
                      </Table.Td>
                      <Table.Td>{item.engineer_name ?? dash}</Table.Td>
                      <Table.Td
                        style={{
                          fontFeatureSettings: tokens.typography['data-md'].fontFeature,
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {formatVnDateTime(item.call_in_time, dash)}
                      </Table.Td>
                      <Table.Td>
                        <Button
                          component={Link}
                          to={`/cho-duyet/${item.id}`}
                          size="xs"
                          variant="light"
                          className="vpm-touch-control"
                        >
                          {t('approval:list.viewAction')}
                        </Button>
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
