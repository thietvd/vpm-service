import { Badge, Card, Divider, Group, SimpleGrid, Stack, Table, Text, Title } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { ApiRequestError } from '@vpm/api-client';
import { useTranslation } from 'react-i18next';
import { EmptyState } from '../../components/EmptyState';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { MobileField } from '../../components/MobileField';
import { useListSlaLevels } from '../../queries/sla';
import { tokens } from '../../theme/tokens.gen';

function isTemporaryReloadError(error: Error): boolean {
  if (error instanceof ApiRequestError) {
    return error.status === 408 || (error.status >= 500 && error.status < 600);
  }
  return error instanceof TypeError || error.name === 'TimeoutError' || error.name === 'AbortError';
}

export function SlaPage() {
  const { t } = useTranslation(['samples']);
  const isDesktop = useMediaQuery('(min-width: 48em)', false, {
    getInitialValueInEffect: false,
  });

  const { data, isPending, isError, error, refetch } = useListSlaLevels();
  const keepList = Boolean(data) && isError && isTemporaryReloadError(error);

  if (isPending) {
    return <LoadingState rows={4} />;
  }

  if ((isError && !keepList) || !data) {
    return (
      <Stack gap="md">
        <Group gap="sm" align="center" wrap="wrap">
          <Title order={1}>{t('samples:sla.title')}</Title>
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

  return (
    <Stack gap="lg">
      <Group justify="space-between" align="flex-end" wrap="wrap" gap="sm">
        <Group gap="sm" align="center" wrap="wrap">
          <Title order={1}>{t('samples:sla.title')}</Title>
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
          data-testid="sample-sla-total"
          style={{ fontFeatureSettings: tokens.typography['data-md'].fontFeature }}
        >
          {t('samples:sla.total', { total: data.length })}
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

      {data.length === 0 ? (
        <Card style={{ backgroundColor: tokens.colors.surface, borderColor: tokens.colors.border }}>
          <EmptyState message={t('samples:sla.empty')} />
        </Card>
      ) : isDesktop ? (
        <Card style={{ backgroundColor: tokens.colors.surface, borderColor: tokens.colors.border }}>
          <Table.ScrollContainer minWidth={660} data-testid="sample-sla-desktop">
            <Table highlightOnHover verticalSpacing="sm" horizontalSpacing="lg">
              <Table.Thead
                style={{ backgroundColor: tokens.components['table-header'].backgroundColor }}
              >
                <Table.Tr>
                  <Table.Th>{t('samples:sla.columns.name')}</Table.Th>
                  <Table.Th ta="right" pr="xl" style={{ whiteSpace: 'nowrap', minWidth: 180 }}>
                    {t('samples:sla.columns.withoutPart')}
                  </Table.Th>
                  <Table.Th pl="lg" style={{ whiteSpace: 'nowrap', minWidth: 160 }}>
                    {t('samples:sla.columns.withPart')}
                  </Table.Th>
                  <Table.Th>{t('samples:sla.columns.status')}</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {data.map((item) => (
                  <Table.Tr key={item.id} data-testid="sample-sla-row">
                    <Table.Td fw={tokens.typography['label-md'].fontWeight}>{item.name}</Table.Td>
                    <Table.Td
                      ta="right"
                      pr="xl"
                      style={{
                        fontFeatureSettings: tokens.typography['data-md'].fontFeature,
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {item.commitments.without_part ? (
                        t('samples:sla.tatHours', {
                          hours: item.commitments.without_part.tat_hours,
                        })
                      ) : (
                        <Text size="sm" c={tokens.colors.muted}>
                          {t('samples:sla.notConfigured')}
                        </Text>
                      )}
                    </Table.Td>
                    <Table.Td
                      pl="lg"
                      style={{
                        fontFeatureSettings: tokens.typography['data-md'].fontFeature,
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {item.commitments.with_part ? (
                        t('samples:sla.tatHours', {
                          hours: item.commitments.with_part.tat_hours,
                        })
                      ) : (
                        <Text size="sm" c={tokens.colors.muted}>
                          {t('samples:sla.notConfigured')}
                        </Text>
                      )}
                    </Table.Td>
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
        </Card>
      ) : (
        <Stack gap="sm" data-testid="sample-sla-mobile">
          {data.map((item) => (
            <Card
              key={item.id}
              data-testid="sample-sla-card"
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
                    label={t('samples:sla.columns.withoutPart')}
                    value={
                      item.commitments.without_part
                        ? t('samples:sla.tatHours', {
                            hours: item.commitments.without_part.tat_hours,
                          })
                        : t('samples:sla.notConfigured')
                    }
                    tabular={Boolean(item.commitments.without_part)}
                    muted={!item.commitments.without_part}
                  />
                  <MobileField
                    label={t('samples:sla.columns.withPart')}
                    value={
                      item.commitments.with_part
                        ? t('samples:sla.tatHours', {
                            hours: item.commitments.with_part.tat_hours,
                          })
                        : t('samples:sla.notConfigured')
                    }
                    tabular={Boolean(item.commitments.with_part)}
                    muted={!item.commitments.with_part}
                  />
                </SimpleGrid>
              </Stack>
            </Card>
          ))}
        </Stack>
      )}
    </Stack>
  );
}
