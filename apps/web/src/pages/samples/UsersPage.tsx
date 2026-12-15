import { Badge, Card, Group, Pagination, Stack, Table, Text, Title } from '@mantine/core';
import { ApiRequestError } from '@vpm/api-client';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState } from '../../components/EmptyState';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { useListUsers } from '../../queries/org';
import { tokens } from '../../theme/tokens.gen';

const PAGE_SIZE = 20;

function isTemporaryReloadError(error: Error): boolean {
  if (error instanceof ApiRequestError) {
    return error.status === 408 || (error.status >= 500 && error.status < 600);
  }
  return error instanceof TypeError || error.name === 'TimeoutError' || error.name === 'AbortError';
}

export function UsersPage() {
  const { t } = useTranslation(['samples', 'common', 'ticket']);
  const [page, setPage] = useState(1);

  const { data, isPending, isError, error, refetch } = useListUsers({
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
          <Title order={1}>{t('samples:users.title')}</Title>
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
          <Title order={1}>{t('samples:users.title')}</Title>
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
          data-testid="sample-users-total"
          style={{ fontFeatureSettings: tokens.typography['data-md'].fontFeature }}
        >
          {t('samples:users.total', { total: data.total })}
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
          <EmptyState message={t('samples:users.empty')} />
        ) : (
          <Stack gap="md">
            <Table.ScrollContainer minWidth={780}>
              <Table highlightOnHover verticalSpacing="sm">
                <Table.Thead
                  style={{ backgroundColor: tokens.components['table-header'].backgroundColor }}
                >
                  <Table.Tr>
                    <Table.Th>{t('samples:users.columns.username')}</Table.Th>
                    <Table.Th>{t('samples:users.columns.fullName')}</Table.Th>
                    <Table.Th>{t('samples:users.columns.email')}</Table.Th>
                    <Table.Th>{t('samples:users.columns.roles')}</Table.Th>
                    <Table.Th>{t('samples:users.columns.stations')}</Table.Th>
                    <Table.Th>{t('samples:users.columns.status')}</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {data.items.map((item) => (
                    <Table.Tr key={item.id} data-testid="sample-user-row">
                      <Table.Td style={{ fontFamily: tokens.typography['code-sm'].fontFamily }}>
                        {item.username}
                      </Table.Td>
                      <Table.Td fw={tokens.typography['label-md'].fontWeight}>
                        {item.full_name}
                      </Table.Td>
                      <Table.Td>{item.email ?? dash}</Table.Td>
                      <Table.Td>
                        <Group gap={4} wrap="wrap">
                          {item.roles.map((role) => (
                            <Badge
                              key={role}
                              variant="light"
                              radius="xl"
                              styles={{
                                root: {
                                  backgroundColor: tokens.colors['primary-soft'],
                                  color: tokens.colors['primary-strong'],
                                  textTransform: 'none',
                                },
                              }}
                            >
                              {t(`common:account.roleLabels.${role}`, { defaultValue: role })}
                            </Badge>
                          ))}
                        </Group>
                      </Table.Td>
                      <Table.Td>
                        {item.all_stations
                          ? t('common:account.allStations')
                          : item.station_ids.length > 0
                            ? t('common:account.stationCount', { count: item.station_ids.length })
                            : t('common:account.noStations')}
                      </Table.Td>
                      <Table.Td>
                        <Badge
                          variant="light"
                          radius="xl"
                          styles={{
                            root: {
                              backgroundColor: item.locked
                                ? tokens.colors['danger-soft']
                                : tokens.colors['success-soft'],
                              color: item.locked ? tokens.colors.danger : tokens.colors.success,
                              textTransform: 'none',
                            },
                          }}
                        >
                          {item.locked ? t('samples:statusLocked') : t('samples:statusActive')}
                        </Badge>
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
