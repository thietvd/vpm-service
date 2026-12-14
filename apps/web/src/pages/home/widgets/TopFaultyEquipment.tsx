import { BarChart } from '@mantine/charts';
import { Card, Group, Stack, Text, UnstyledButton } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { EmptyState } from '../../../components/EmptyState';
import { ErrorState } from '../../../components/ErrorState';
import { LoadingState } from '../../../components/LoadingState';
import { useGetWidget } from '../../../queries/dashboard';
import { tokens } from '../../../theme/tokens.gen';
import { buildWidgetTargetUrl } from '../../tickets/filters';

const REFRESH_MS = 60_000;

export function TopFaultyEquipment() {
  const { t } = useTranslation('dashboard');
  const { data, isLoading, isError, error, refetch } = useGetWidget('top_faulty_equipment', {
    refetchInterval: REFRESH_MS,
  });

  const chartData =
    data?.items.map((item) => ({
      serial: item.label ?? item.key,
      count: item.count,
    })) ?? [];

  return (
    <Card
      data-testid="widget-top-faulty-equipment"
      h="100%"
      style={{ backgroundColor: tokens.colors.surface, borderColor: tokens.colors.border }}
    >
      <Stack gap="md">
        <Stack gap={0}>
          <Text
            fw={tokens.typography['title-md'].fontWeight}
            fz={tokens.typography['title-md'].fontSize}
            c={tokens.colors.text}
          >
            {t('widgets.topFaulty.title')}
          </Text>
          <Text size="xs" c={tokens.colors.muted}>
            {t('widgets.topFaulty.subtitle')}
          </Text>
        </Stack>

        {isLoading ? (
          <LoadingState rows={3} />
        ) : isError ? (
          <ErrorState error={error} onRetry={() => void refetch()} />
        ) : !data || data.items.length === 0 ? (
          <EmptyState message={t('widgets.topFaulty.empty')} />
        ) : (
          <Stack gap="md">
            <BarChart
              h={180}
              data={chartData}
              dataKey="serial"
              orientation="vertical"
              gridAxis="x"
              gridColor={tokens.colors.border}
              textColor={tokens.colors.muted}
              yAxisProps={{ width: 84 }}
              xAxisProps={{ allowDecimals: false }}
              withTooltip
              withBarValueLabel
              series={[
                {
                  name: 'count',
                  label: t('widgets.topFaulty.seriesLabel'),
                  color: tokens.colors['chart-1'],
                },
              ]}
            />

            <Stack gap="xs">
              {data.items.map((item) => (
                <UnstyledButton
                  key={item.key}
                  component={Link}
                  to={buildWidgetTargetUrl(item.target)}
                  data-testid="widget-top-faulty-item"
                  data-widget-item={`top_faulty_equipment-${item.key}`}
                  style={{
                    display: 'block',
                    width: '100%',
                    padding: `${tokens.spacing.xs} ${tokens.spacing.md}`,
                    borderRadius: tokens.rounded.sm,
                    backgroundColor: tokens.colors.background,
                    border: `${tokens.components.divider.height} solid ${tokens.colors.border}`,
                  }}
                >
                  <Group justify="space-between" align="center" gap="sm" wrap="nowrap">
                    <Text
                      size="sm"
                      fw={tokens.typography['code-sm'].fontWeight}
                      style={{ fontFamily: tokens.typography['code-sm'].fontFamily }}
                      c={tokens.colors.text}
                    >
                      {item.label ?? item.key}
                    </Text>
                    <Group gap="xs" wrap="nowrap">
                      <Text
                        data-testid="widget-count"
                        size="sm"
                        fw={tokens.typography['label-md'].fontWeight}
                        c={tokens.colors['primary-strong']}
                        style={{ fontFeatureSettings: tokens.typography['data-md'].fontFeature }}
                      >
                        {item.count}
                      </Text>
                      <Text size="xs" c={tokens.colors.muted}>
                        {t('widgets.topFaulty.ticketCount')}
                      </Text>
                    </Group>
                  </Group>
                </UnstyledButton>
              ))}
            </Stack>
          </Stack>
        )}
      </Stack>
    </Card>
  );
}
