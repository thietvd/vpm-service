import { Anchor, Card, Group, Stack, Text, UnstyledButton } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { EmptyState } from '../../../components/EmptyState';
import { ErrorState } from '../../../components/ErrorState';
import { LoadingState } from '../../../components/LoadingState';
import { useGetWidget } from '../../../queries/dashboard';
import { tokens } from '../../../theme/tokens.gen';
import { buildWidgetTargetUrl } from '../../tickets/filters';

const REFRESH_MS = 60_000;

export function EmailQueue() {
  const { t } = useTranslation('dashboard');
  const { data, isLoading, isError, error, refetch } = useGetWidget('email_queue', {
    refetchInterval: REFRESH_MS,
  });

  const statToken = tokens.components['stat-tile'];

  return (
    <Card
      data-testid="widget-email-queue"
      h="100%"
      style={{ backgroundColor: tokens.colors.surface, borderColor: tokens.colors.border }}
    >
      <Stack gap="md">
        <Group justify="space-between" align="flex-start" gap="xs" wrap="nowrap">
          <Stack gap={0}>
            <Text
              fw={tokens.typography['title-md'].fontWeight}
              fz={tokens.typography['title-md'].fontSize}
              c={tokens.colors.text}
            >
              {t('widgets.emailQueue.title')}
            </Text>
            <Text size="xs" c={tokens.colors.muted}>
              {t('widgets.emailQueue.subtitle')}
            </Text>
          </Stack>
          <Anchor
            component={Link}
            to="/hop-thu"
            size="xs"
            fw={tokens.typography['label-sm'].fontWeight}
          >
            {t('widgets.emailQueue.openInbox')}
          </Anchor>
        </Group>

        {isLoading ? (
          <LoadingState rows={2} />
        ) : isError ? (
          <ErrorState error={error} onRetry={() => void refetch()} />
        ) : !data || data.items.length === 0 ? (
          <EmptyState message={t('widgets.emailQueue.subtitle')} />
        ) : (
          <Stack gap="sm">
            {data.items.map((item) => {
              const label = t(`widgets.emailQueue.keys.${item.key}`, { defaultValue: item.key });
              return (
                <UnstyledButton
                  key={item.key}
                  component={Link}
                  to={buildWidgetTargetUrl(item.target)}
                  data-widget-item={`email_queue-${item.key}`}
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
                    <Text size="sm" c={tokens.colors.text}>
                      {label}
                    </Text>
                    <Text
                      data-testid="widget-count"
                      fz={tokens.typography['headline-md'].fontSize}
                      fw={statToken.typography.fontWeight}
                      c={tokens.colors.text}
                      style={{ fontFeatureSettings: statToken.typography.fontFeature }}
                    >
                      {item.count}
                    </Text>
                  </Group>
                </UnstyledButton>
              );
            })}
          </Stack>
        )}
      </Stack>
    </Card>
  );
}
