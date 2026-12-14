import { DonutChart } from '@mantine/charts';
import { Box, Card, Group, Stack, Text, UnstyledButton } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { EmptyState } from '../../../components/EmptyState';
import { ErrorState } from '../../../components/ErrorState';
import { LoadingState } from '../../../components/LoadingState';
import { useGetWidget } from '../../../queries/dashboard';
import { tokens } from '../../../theme/tokens.gen';
import { buildWidgetTargetUrl } from '../../tickets/filters';

const REFRESH_MS = 60_000;

const CHART_COLORS = [
  tokens.colors['chart-1'],
  tokens.colors['chart-2'],
  tokens.colors['chart-3'],
] as const;

export function Today() {
  const { t } = useTranslation('dashboard');
  const { data, isLoading, isError, error, refetch } = useGetWidget('today', {
    refetchInterval: REFRESH_MS,
  });

  const total = data ? data.items.reduce((acc, item) => acc + item.count, 0) : 0;

  const chartData =
    data?.items.map((item, idx) => ({
      name: t(`widgets.today.keys.${item.key}`, { defaultValue: item.key }),
      value: item.count,
      color: CHART_COLORS[idx % CHART_COLORS.length]!,
    })) ?? [];

  return (
    <Card
      data-testid="widget-today"
      h="100%"
      style={{ backgroundColor: tokens.colors.surface, borderColor: tokens.colors.border }}
    >
      <Stack gap="md" justify="space-between" h="100%">
        <Stack gap={0}>
          <Text
            fw={tokens.typography['title-md'].fontWeight}
            fz={tokens.typography['title-md'].fontSize}
            c={tokens.colors.text}
          >
            {t('widgets.today.title')}
          </Text>
          <Text size="xs" c={tokens.colors.muted}>
            {t('widgets.today.subtitle')}
          </Text>
        </Stack>

        {isLoading ? (
          <LoadingState rows={3} />
        ) : isError ? (
          <ErrorState error={error} onRetry={() => void refetch()} />
        ) : !data || data.items.length === 0 ? (
          <EmptyState message={t('widgets.today.emptyChart')} />
        ) : (
          <Group align="center" justify="space-between" gap="lg" wrap="wrap">
            <Stack gap="xs" style={{ flex: '1 1 220px', minWidth: 0 }}>
              {data.items.map((item, idx) => {
                const swatch = CHART_COLORS[idx % CHART_COLORS.length]!;
                const label = t(`widgets.today.keys.${item.key}`, { defaultValue: item.key });
                return (
                  <UnstyledButton
                    key={item.key}
                    component={Link}
                    to={buildWidgetTargetUrl(item.target)}
                    data-widget-item={`today-${item.key}`}
                    style={{
                      display: 'block',
                      width: '100%',
                      padding: tokens.spacing.md,
                      borderRadius: tokens.rounded.md,
                      backgroundColor: tokens.colors.background,
                      border: `${tokens.components.divider.height} solid ${tokens.colors.border}`,
                    }}
                  >
                    <Group justify="space-between" align="center" gap="sm" wrap="nowrap">
                      <Group gap="xs" wrap="nowrap" style={{ minWidth: 0 }}>
                        <Box
                          aria-hidden="true"
                          style={{
                            width: tokens.spacing.sm,
                            height: tokens.spacing.sm,
                            borderRadius: tokens.rounded.full,
                            backgroundColor: swatch,
                            flexShrink: 0,
                          }}
                        />
                        <Text size="sm" c={tokens.colors.text} truncate="end">
                          {label}
                        </Text>
                      </Group>
                      <Text
                        data-testid="widget-count"
                        fw={tokens.typography['label-md'].fontWeight}
                        fz={tokens.typography['title-md'].fontSize}
                        c={tokens.colors.text}
                        style={{ fontFeatureSettings: tokens.typography['data-md'].fontFeature }}
                      >
                        {item.count}
                      </Text>
                    </Group>
                  </UnstyledButton>
                );
              })}
            </Stack>

            <Stack align="center" gap="xs" style={{ flexShrink: 0 }}>
              {total > 0 ? (
                <DonutChart
                  size={150}
                  thickness={20}
                  data={chartData}
                  withTooltip
                  tooltipDataSource="segment"
                  chartLabel={String(total)}
                />
              ) : (
                <Text size="xs" c={tokens.colors.muted}>
                  {t('widgets.today.emptyChart')}
                </Text>
              )}
              <Text size="xs" c={tokens.colors.muted}>
                {t('widgets.today.totalLabel')}
              </Text>
            </Stack>
          </Group>
        )}

        <Text size="xs" c={tokens.colors.muted}>
          {t('widgets.today.filterNote')}
        </Text>
      </Stack>
    </Card>
  );
}
