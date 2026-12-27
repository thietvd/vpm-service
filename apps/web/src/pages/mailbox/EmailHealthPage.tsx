import { Badge, Button, Card, Group, SimpleGrid, Stack, Text, Title } from '@mantine/core';
import { IconAlertTriangle, IconChevronRight, IconRefresh } from '@tabler/icons-react';
import type { EmailHealthDto } from '@vpm/shared';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { AdminAlert } from '../../components/admin/AdminAlert';
import {
  ResponsiveRecords,
  type ResponsiveRecordColumn,
} from '../../components/admin/ResponsiveRecords';
import { EmptyState } from '../../components/EmptyState';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { translateApiError } from '../../i18n/api-error';
import { mailboxKeys, useEmailHealth } from '../../queries/mailbox';
import { useSession } from '../../session/useSession';
import { tokens } from '../../theme/tokens.gen';
import { EmailModeBadge } from '../email-templates/EmailModeBadge';
import { EquipmentPanelCard } from '../equipment/EquipmentInfoPanels';
import { toSourceState, useDeniedQuery } from '../users/useDeniedQuery';
import { formatUserDateTime } from '../users/user-helpers';
import { formatDuration, formatRate, isDelayTooLong } from './health-format';

type TemplateHealth = EmailHealthDto['templates'][number];

export function EmailHealthPage() {
  const { t } = useTranslation(['mailbox', 'common', 'errors']);
  const { me } = useSession();

  const denied = useDeniedQuery(mailboxKeys.health(me?.id ?? null));
  const healthQuery = useEmailHealth(denied.deniedError === null);
  const source = toSourceState(healthQuery, denied);
  const health = source.data;

  // Chỉ khóa nút khi người dùng tự bấm. Lần tự tải lại mỗi phút không làm nút nháy.
  const [isReloading, setIsReloading] = useState(false);
  const reload = async () => {
    setIsReloading(true);
    // Lượt tự tải đang chờ thì chờ chung lượt đó, không hủy để gọi lại.
    await healthQuery.refetch({ cancelRefetch: false });
    setIsReloading(false);
  };

  if (health === undefined) {
    return (
      <Stack gap="lg">
        <PageTitle />
        {source.isFailed ? (
          <ErrorState error={denied.deniedError ?? healthQuery.error} onRetry={source.retry} />
        ) : (
          <LoadingState rows={6} />
        )}
      </Stack>
    );
  }

  return (
    <Stack gap="lg">
      <Group justify="space-between" align="flex-end" gap="md" wrap="wrap">
        <PageTitle />
        <Group gap="sm" wrap="wrap">
          <Text size="sm" c={tokens.colors.muted} data-testid="email-health-updated">
            {t('mailbox:health.updatedAt', {
              time: formatUserDateTime(health.generated_at, t('mailbox:emptyValue')),
            })}
          </Text>
          <Button
            type="button"
            variant="default"
            className="vpm-touch-control"
            leftSection={<IconRefresh size={16} aria-hidden="true" />}
            loading={isReloading}
            onClick={() => void reload()}
          >
            {t('mailbox:health.reload')}
          </Button>
        </Group>
      </Group>

      {source.isFailed ? (
        <AdminAlert
          variant="danger"
          action={
            <Button
              type="button"
              variant="default"
              className="vpm-touch-control"
              onClick={() => void reload()}
            >
              {t('common:retry')}
            </Button>
          }
        >
          {translateApiError(t, healthQuery.error)}
        </AdminAlert>
      ) : null}

      <HealthTiles health={health} />

      <EquipmentPanelCard
        testId="email-health-connection"
        title={t('mailbox:health.connection.title')}
      >
        <Text>{t('mailbox:health.connection.none')}</Text>
      </EquipmentPanelCard>

      <TemplateTable templates={health.templates} />
    </Stack>
  );
}

function PageTitle() {
  const { t } = useTranslation('mailbox');
  return (
    <Stack gap={4} style={{ minWidth: 0 }}>
      <Title order={1}>{t('health.title')}</Title>
      <Text size="sm" c={tokens.colors.muted}>
        {t('health.subtitle')}
      </Text>
    </Stack>
  );
}

function HealthTiles({ health }: { health: EmailHealthDto }) {
  const { t, i18n } = useTranslation('mailbox');
  const { can } = useSession();
  const canOpenMails = can('email.handle');
  const { queue, pending, last_24h: lastDay } = health;
  const delay = lastDay.delay_ms;

  const time = (iso: string) => formatUserDateTime(iso, t('emptyValue'));
  const duration = (ms: number | null) =>
    ms === null ? t('emptyValue') : formatDuration(t, i18n.language, ms);

  return (
    <SimpleGrid cols={{ base: 1, sm: 2, lg: 4 }} spacing="md">
      <StatTile
        testId="email-health-waiting"
        label={t('health.waiting.label')}
        value={String(queue.waiting)}
        lines={[
          queue.oldest_received_at === null
            ? t('health.waiting.none')
            : t('health.waiting.oldest', { time: time(queue.oldest_received_at) }),
          t('health.waiting.edited', { value: queue.edited }),
        ]}
        warning={queue.over_limit ? t('health.waiting.warning') : null}
        to={canOpenMails ? '/hang-doi-thu' : null}
      />
      <StatTile
        testId="email-health-failed"
        label={t('health.failed.label')}
        value={String(pending.error_count)}
        lines={[
          t('health.failed.new', { value: pending.new_count }),
          t('health.failed.system', { value: pending.system_error_count }),
        ]}
        warning={
          pending.error_count > 0 || pending.system_error_count > 0
            ? t('health.failed.warning')
            : null
        }
        to={canOpenMails ? '/hop-thu?state=LOI' : null}
      />
      <StatTile
        testId="email-health-delay"
        label={t('health.delay.label')}
        value={delay.sample === 0 ? null : duration(delay.p99)}
        lines={
          delay.sample === 0
            ? []
            : [
                t('health.delay.median', { value: duration(delay.p50) }),
                t('health.delay.max', { value: duration(delay.max) }),
                t('health.delay.sample', { value: delay.sample }),
              ]
        }
        warning={isDelayTooLong(delay) ? t('health.delay.warning') : null}
        to={null}
      />
      <StatTile
        testId="email-health-received"
        label={t('health.received.label')}
        value={String(lastDay.received)}
        lines={[
          t('health.received.skipped', { value: lastDay.skipped }),
          health.last_received_at === null
            ? t('health.received.never')
            : t('health.received.last', { time: time(health.last_received_at) }),
        ]}
        warning={null}
        to={null}
      />
    </SimpleGrid>
  );
}

interface StatTileProps {
  testId: string;
  label: string;
  /** `null` là chưa có số nào để tính. */
  value: string | null;
  lines: readonly string[];
  /** Lời cảnh báo, `null` là bình thường. */
  warning: string | null;
  /** Nơi mở khi bấm cả ô, `null` thì ô chỉ là chữ. */
  to: string | null;
}

function StatTile({ testId, label, value, lines, warning, to }: StatTileProps) {
  const { t } = useTranslation('mailbox');
  const { colors, components, typography } = tokens;
  const tile = components['stat-tile'];

  const style = {
    backgroundColor: tile.backgroundColor,
    borderColor: warning === null ? colors.border : colors.warning,
    color: tile.textColor,
  };
  const content: ReactNode = (
    <Stack gap="xs">
      <Group justify="space-between" gap="xs" wrap="nowrap">
        <Text size="sm" c={colors.muted}>
          {label}
        </Text>
        {to === null ? null : (
          <IconChevronRight size={16} aria-hidden="true" color={colors.muted} />
        )}
      </Group>
      <Text
        data-testid={`${testId}-value`}
        fz={value === null ? typography['title-md'].fontSize : tile.typography.fontSize}
        fw={tile.typography.fontWeight}
        lh={tile.typography.lineHeight}
        style={{ fontFeatureSettings: tile.typography.fontFeature, overflowWrap: 'anywhere' }}
      >
        {value ?? t('health.noData')}
      </Text>
      {warning === null ? null : (
        <WarningBadge testId={`${testId}-warning`} icon>
          {warning}
        </WarningBadge>
      )}
      {lines.map((line) => (
        <Text key={line} size="sm" c={colors.muted}>
          {line}
        </Text>
      ))}
    </Stack>
  );

  return to === null ? (
    <Card data-testid={testId} style={style}>
      {content}
    </Card>
  ) : (
    <Card component={Link} to={to} data-testid={testId} style={style}>
      {content}
    </Card>
  );
}

function WarningBadge({
  testId,
  icon = false,
  children,
}: {
  testId: string;
  icon?: boolean;
  children: ReactNode;
}) {
  const { colors } = tokens;
  return (
    <Badge
      component="span"
      variant="light"
      data-testid={testId}
      leftSection={icon ? <IconAlertTriangle size={12} aria-hidden="true" /> : undefined}
      styles={{
        root: {
          backgroundColor: colors['warning-soft'],
          color: colors.warning,
          textTransform: 'none',
          minWidth: 'max-content',
        },
      }}
    >
      {children}
    </Badge>
  );
}

function TemplateTable({ templates }: { templates: readonly TemplateHealth[] }) {
  const { t, i18n } = useTranslation('mailbox');

  const columns: ResponsiveRecordColumn<TemplateHealth>[] = [
    {
      key: 'name',
      header: t('templates.fields.name'),
      mobile: 'title',
      render: (template) => template.name,
    },
    {
      key: 'mode',
      header: t('templates.fields.mode'),
      mobile: 'meta',
      render: (template) => <EmailModeBadge mode={template.mode} />,
    },
    {
      key: 'processed',
      header: t('health.templates.processed'),
      mobile: 'meta',
      render: (template) => template.processed_24h,
    },
    {
      key: 'queued',
      header: t('health.templates.queued'),
      mobile: 'meta',
      render: (template) => template.queued_24h,
    },
    {
      key: 'rate',
      header: t('health.templates.rate'),
      mobile: 'meta',
      render: ({ id, queue_rate: rate, over_rate: isOver }) => (
        <>
          {rate === null ? t('emptyValue') : formatRate(i18n.language, rate)}
          {isOver ? (
            <>
              {' '}
              <WarningBadge testId={`email-health-over-rate-${id}`}>
                {t('health.templates.overRate')}
              </WarningBadge>
            </>
          ) : null}
        </>
      ),
    },
  ];

  return (
    <Stack gap="sm">
      <Title order={2} size="h3">
        {t('health.templates.title')}
      </Title>
      {templates.length === 0 ? (
        <EmptyState message={t('templates.list.empty')} />
      ) : (
        <ResponsiveRecords
          records={templates}
          getKey={(template) => template.id}
          getTestId={(template) => `email-health-template-${template.id}`}
          columns={columns}
          minTableWidth={720}
        />
      )}
    </Stack>
  );
}
