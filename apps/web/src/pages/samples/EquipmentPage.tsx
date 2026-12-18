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
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState } from '../../components/EmptyState';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { MobileField } from '../../components/MobileField';
import { useListEquipment } from '../../queries/equipment';
import { tokens } from '../../theme/tokens.gen';
import { formatVnDate } from '../tickets/format';

const PAGE_SIZE = 20;

function isTemporaryReloadError(error: Error): boolean {
  if (error instanceof ApiRequestError) {
    return error.status === 408 || (error.status >= 500 && error.status < 600);
  }
  return error instanceof TypeError || error.name === 'TimeoutError' || error.name === 'AbortError';
}

export function EquipmentPage() {
  const { t } = useTranslation(['samples', 'ticket']);
  const [page, setPage] = useState(1);
  const isDesktop = useMediaQuery('(min-width: 48em)', false, {
    getInitialValueInEffect: false,
  });

  const { data, isPending, isError, error, refetch } = useListEquipment({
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
          <Title order={1}>{t('samples:equipment.title')}</Title>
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
          <Title order={1}>{t('samples:equipment.title')}</Title>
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
          data-testid="sample-equipment-total"
          style={{ fontFeatureSettings: tokens.typography['data-md'].fontFeature }}
        >
          {t('samples:equipment.total', { total: data.total })}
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
          <EmptyState message={t('samples:equipment.empty')} />
        </Card>
      ) : isDesktop ? (
        <Card style={{ backgroundColor: tokens.colors.surface, borderColor: tokens.colors.border }}>
          <Stack gap="md">
            <Table.ScrollContainer minWidth={880} data-testid="sample-equipment-desktop">
              <Table highlightOnHover verticalSpacing="sm">
                <Table.Thead
                  style={{ backgroundColor: tokens.components['table-header'].backgroundColor }}
                >
                  <Table.Tr>
                    <Table.Th>{t('samples:equipment.columns.serialNo')}</Table.Th>
                    <Table.Th>{t('samples:equipment.columns.terminalNo')}</Table.Th>
                    <Table.Th>{t('samples:equipment.columns.equipmentType')}</Table.Th>
                    <Table.Th>{t('samples:equipment.columns.model')}</Table.Th>
                    <Table.Th>{t('samples:equipment.columns.customer')}</Table.Th>
                    <Table.Th>{t('samples:equipment.columns.branch')}</Table.Th>
                    <Table.Th>{t('samples:equipment.columns.station')}</Table.Th>
                    <Table.Th>{t('samples:equipment.columns.warrantyEnd')}</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {data.items.map((item) => (
                    <Table.Tr key={item.id} data-testid="sample-equipment-row">
                      <Table.Td style={{ fontFamily: tokens.typography['code-sm'].fontFamily }}>
                        {item.serial_no}
                      </Table.Td>
                      <Table.Td style={{ fontFamily: tokens.typography['code-sm'].fontFamily }}>
                        {item.terminal_no ?? dash}
                      </Table.Td>
                      <Table.Td>{item.equipment_type}</Table.Td>
                      <Table.Td>{item.model ?? dash}</Table.Td>
                      <Table.Td>{item.customer.name}</Table.Td>
                      <Table.Td>{item.branch?.name ?? dash}</Table.Td>
                      <Table.Td>{item.station.name}</Table.Td>
                      <Table.Td
                        style={{
                          fontFeatureSettings: tokens.typography['data-md'].fontFeature,
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {formatVnDate(item.warranty_end, dash)}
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
        <Stack gap="sm" data-testid="sample-equipment-mobile">
          {data.items.map((item) => (
            <Card
              key={item.id}
              data-testid="sample-equipment-card"
              style={{ backgroundColor: tokens.colors.surface, borderColor: tokens.colors.border }}
            >
              <Stack gap="sm">
                <Group justify="space-between" align="flex-start" wrap="wrap" gap="xs">
                  <Stack gap={0} style={{ minWidth: 0 }}>
                    <Text
                      size="sm"
                      fw={tokens.typography['label-md'].fontWeight}
                      style={{
                        fontFamily: tokens.typography['code-sm'].fontFamily,
                        overflowWrap: 'anywhere',
                      }}
                    >
                      {item.serial_no}
                    </Text>
                    <Text size="xs" c={tokens.colors.muted} style={{ overflowWrap: 'anywhere' }}>
                      {item.customer.name}
                    </Text>
                  </Stack>
                  <Badge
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
                    {item.equipment_type}
                  </Badge>
                </Group>

                <Divider color={tokens.colors.border} />

                <SimpleGrid cols={2} spacing="sm">
                  <MobileField
                    label={t('samples:equipment.columns.terminalNo')}
                    value={item.terminal_no ?? dash}
                    mono
                  />
                  <MobileField
                    label={t('samples:equipment.columns.model')}
                    value={item.model ?? dash}
                  />
                  <MobileField
                    label={t('samples:equipment.columns.branch')}
                    value={item.branch?.name ?? dash}
                  />
                  <MobileField
                    label={t('samples:equipment.columns.station')}
                    value={item.station.name}
                  />
                  <MobileField
                    label={t('samples:equipment.columns.warrantyEnd')}
                    value={formatVnDate(item.warranty_end, dash)}
                    tabular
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
