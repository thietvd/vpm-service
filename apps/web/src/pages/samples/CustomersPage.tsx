import {
  Badge,
  Card,
  Divider,
  Group,
  Pagination,
  SimpleGrid,
  Stack,
  Table,
  Text,
  Title,
} from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { ApiRequestError } from '@vpm/api-client';
import type { CustomerLevel } from '@vpm/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState } from '../../components/EmptyState';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { MobileField } from '../../components/MobileField';
import { useListCustomers } from '../../queries/customers';
import { tokens } from '../../theme/tokens.gen';

const PAGE_SIZE = 20;

const CUSTOMER_LEVEL_KEYS: Record<
  CustomerLevel,
  | 'samples:customers.levels.VIP'
  | 'samples:customers.levels.MEDIUM'
  | 'samples:customers.levels.NORMAL'
> = {
  VIP: 'samples:customers.levels.VIP',
  MEDIUM: 'samples:customers.levels.MEDIUM',
  NORMAL: 'samples:customers.levels.NORMAL',
};

function isTemporaryReloadError(error: Error): boolean {
  if (error instanceof ApiRequestError) {
    return error.status === 408 || (error.status >= 500 && error.status < 600);
  }
  return error instanceof TypeError || error.name === 'TimeoutError' || error.name === 'AbortError';
}

export function CustomersPage() {
  const { t } = useTranslation(['samples', 'ticket']);
  const [page, setPage] = useState(1);
  const isDesktop = useMediaQuery('(min-width: 48em)', false, {
    getInitialValueInEffect: false,
  });

  const { data, isPending, isError, error, refetch } = useListCustomers({
    page,
    page_size: PAGE_SIZE,
  });

  const dash = t('ticket:emptyValue');
  const keepList = Boolean(data) && isError && isTemporaryReloadError(error);

  if (isPending) {
    return <LoadingState rows={4} />;
  }

  if ((isError && !keepList) || !data) {
    return (
      <Stack gap="md">
        <Group gap="sm" align="center" wrap="wrap">
          <Title order={1}>{t('samples:customers.title')}</Title>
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
          <Title order={1}>{t('samples:customers.title')}</Title>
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
          data-testid="sample-customers-total"
          style={{ fontFeatureSettings: tokens.typography['data-md'].fontFeature }}
        >
          {t('samples:customers.total', { total: data.total })}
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

      {data.items.length === 0 ? (
        <Card style={{ backgroundColor: tokens.colors.surface, borderColor: tokens.colors.border }}>
          <EmptyState message={t('samples:customers.empty')} />
        </Card>
      ) : isDesktop ? (
        <Card style={{ backgroundColor: tokens.colors.surface, borderColor: tokens.colors.border }}>
          <Stack gap="md">
            <Table.ScrollContainer minWidth={600} data-testid="sample-customers-desktop">
              <Table highlightOnHover verticalSpacing="sm">
                <Table.Thead
                  style={{ backgroundColor: tokens.components['table-header'].backgroundColor }}
                >
                  <Table.Tr>
                    <Table.Th>{t('samples:customers.columns.name')}</Table.Th>
                    <Table.Th>{t('samples:customers.columns.alias')}</Table.Th>
                    <Table.Th>{t('samples:customers.columns.level')}</Table.Th>
                    <Table.Th>{t('samples:customers.columns.status')}</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {data.items.map((item) => (
                    <Table.Tr key={item.id} data-testid="sample-customer-row">
                      <Table.Td fw={tokens.typography['label-md'].fontWeight}>{item.name}</Table.Td>
                      <Table.Td style={{ fontFamily: tokens.typography['code-sm'].fontFamily }}>
                        {item.alias ?? dash}
                      </Table.Td>
                      <Table.Td>{item.level ? t(CUSTOMER_LEVEL_KEYS[item.level]) : dash}</Table.Td>
                      <Table.Td>
                        <Badge
                          variant="light"
                          radius="xl"
                          styles={{
                            root: {
                              backgroundColor: item.active
                                ? tokens.colors['success-soft']
                                : tokens.colors['status-discard-bg'],
                              color: item.active
                                ? tokens.colors.success
                                : tokens.colors['status-discard-text'],
                              textTransform: 'none',
                            },
                          }}
                        >
                          {item.active ? t('samples:statusActive') : t('samples:statusInactive')}
                        </Badge>
                      </Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>

            {totalPages > 1 ? (
              <Group justify="flex-end">
                <Pagination
                  total={totalPages}
                  value={page}
                  onChange={setPage}
                  classNames={{ control: 'vpm-touch-control' }}
                  styles={{
                    control: {
                      minWidth: tokens.spacing['touch-target'],
                      minHeight: tokens.spacing['touch-target'],
                    },
                  }}
                  getControlProps={(control) => ({
                    'aria-label': t(`samples:pagination.${control}`),
                  })}
                  getItemProps={(p) => ({
                    'aria-label': t('samples:pagination.page', { page: p }),
                  })}
                />
              </Group>
            ) : null}
          </Stack>
        </Card>
      ) : (
        <Stack gap="sm" data-testid="sample-customers-mobile">
          {data.items.map((item) => (
            <Card
              key={item.id}
              data-testid="sample-customer-card"
              style={{ backgroundColor: tokens.colors.surface, borderColor: tokens.colors.border }}
            >
              <Stack gap="sm">
                <Group justify="space-between" align="flex-start" wrap="wrap" gap="xs">
                  <Text
                    size="sm"
                    fw={tokens.typography['label-md'].fontWeight}
                    style={{ overflowWrap: 'anywhere' }}
                  >
                    {item.name}
                  </Text>
                  <Badge
                    variant="light"
                    radius="xl"
                    styles={{
                      root: {
                        backgroundColor: item.active
                          ? tokens.colors['success-soft']
                          : tokens.colors['status-discard-bg'],
                        color: item.active
                          ? tokens.colors.success
                          : tokens.colors['status-discard-text'],
                        textTransform: 'none',
                      },
                    }}
                  >
                    {item.active ? t('samples:statusActive') : t('samples:statusInactive')}
                  </Badge>
                </Group>

                <Divider color={tokens.colors.border} />

                <SimpleGrid cols={2} spacing="sm">
                  <MobileField
                    label={t('samples:customers.columns.alias')}
                    value={item.alias ?? dash}
                    mono
                  />
                  <MobileField
                    label={t('samples:customers.columns.level')}
                    value={item.level ? t(CUSTOMER_LEVEL_KEYS[item.level]) : dash}
                  />
                </SimpleGrid>
              </Stack>
            </Card>
          ))}

          {totalPages > 1 ? (
            <Group justify="center">
              <Pagination
                total={totalPages}
                value={page}
                onChange={setPage}
                siblings={0}
                classNames={{ control: 'vpm-touch-control' }}
                styles={{
                  control: {
                    minWidth: tokens.spacing['touch-target'],
                    minHeight: tokens.spacing['touch-target'],
                  },
                }}
                getControlProps={(control) => ({
                  'aria-label': t(`samples:pagination.${control}`),
                })}
                getItemProps={(p) => ({
                  'aria-label': t('samples:pagination.page', { page: p }),
                })}
              />
            </Group>
          ) : null}
        </Stack>
      )}
    </Stack>
  );
}
