import { Badge, Card, Group, SimpleGrid, Stack, Text, UnstyledButton } from '@mantine/core';
import { IconClock } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { EmptyState } from '../../../components/EmptyState';
import { ErrorState } from '../../../components/ErrorState';
import { LoadingState } from '../../../components/LoadingState';
import { useGetWidget } from '../../../queries/dashboard';
import { tokens } from '../../../theme/tokens.gen';
import { buildWidgetTargetUrl } from '../../tickets/filters';

const REFRESH_MS = 60_000;

export function Todo() {
  const { t } = useTranslation('dashboard');
  const { data, isLoading, isError, error, refetch } = useGetWidget('todo', {
    refetchInterval: REFRESH_MS,
  });

  const statToken = tokens.components['stat-tile'];
  const overtimeToken = tokens.components['badge-overtime'];

  return (
    <Card
      data-testid="widget-todo"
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
            {t('widgets.todo.title')}
          </Text>
          <Text size="xs" c={tokens.colors.muted}>
            {t('widgets.todo.subtitle')}
          </Text>
        </Stack>

        {isLoading ? (
          <LoadingState rows={2} />
        ) : isError ? (
          <ErrorState error={error} onRetry={() => void refetch()} />
        ) : !data || data.items.length === 0 ? (
          <EmptyState message={t('widgets.todo.subtitle')} />
        ) : (
          <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="md">
            {data.items.map((item) => {
              const isOverdue = item.key === 'OVERDUE';
              const label = t(`widgets.todo.keys.${item.key}`, { defaultValue: item.key });
              return (
                <UnstyledButton
                  key={item.key}
                  component={Link}
                  to={buildWidgetTargetUrl(item.target)}
                  data-widget-item={`todo-${item.key}`}
                  style={{
                    display: 'block',
                    padding: statToken.padding,
                    borderRadius: statToken.rounded,
                    backgroundColor: tokens.colors.background,
                    border: `${tokens.components.divider.height} solid ${tokens.colors.border}`,
                    transition: `background-color ${tokens.motion.fast.duration} ${tokens.motion.fast.timingFunction}`,
                  }}
                >
                  <Stack gap="xs">
                    <Group justify="space-between" align="center" gap="xs" wrap="nowrap">
                      <Text
                        size="xs"
                        fw={tokens.typography['label-sm'].fontWeight}
                        c={tokens.colors.muted}
                      >
                        {label}
                      </Text>
                      {isOverdue ? (
                        <Badge
                          size="xs"
                          variant="filled"
                          leftSection={<IconClock size={12} stroke={2} aria-hidden="true" />}
                          styles={{
                            root: {
                              backgroundColor: overtimeToken.backgroundColor,
                              color: overtimeToken.textColor,
                              borderRadius: overtimeToken.rounded,
                              textTransform: 'none',
                            },
                          }}
                        >
                          {label}
                        </Badge>
                      ) : null}
                    </Group>
                    <Text
                      data-testid="widget-count"
                      fz={statToken.typography.fontSize}
                      fw={statToken.typography.fontWeight}
                      lh={statToken.typography.lineHeight}
                      c={
                        isOverdue && item.count > 0
                          ? tokens.colors['overtime-text']
                          : tokens.colors.text
                      }
                      style={{ fontFeatureSettings: statToken.typography.fontFeature }}
                    >
                      {item.count}
                    </Text>
                  </Stack>
                </UnstyledButton>
              );
            })}
          </SimpleGrid>
        )}
      </Stack>
    </Card>
  );
}
