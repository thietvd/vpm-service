import { Badge, Button, Card, Group, SimpleGrid, Stack, Text, Title } from '@mantine/core';
import {
  IconAlertCircle,
  IconAlertTriangle,
  IconCheck,
  IconChevronRight,
  IconRefresh,
} from '@tabler/icons-react';
import type { EmailHealthDto, MailConnectionDto } from '@vpm/shared';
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
type Severity = 'warning' | 'danger' | 'success';

const KNOWN_CONNECTION_ERRORS = new Set([
  'MAILBOX_AUTH_FAILED',
  'MAILBOX_UNREACHABLE',
  'MAILBOX_LIST_FAILED',
  'MAILBOX_SETTLE_FAILED',
  'MAIL_INGEST_FAILED',
]);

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

      <ConnectionPanel connection={health.connection} />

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
  const { queue, queue_alert: queueAlert, silence, pending, last_24h: lastDay } = health;
  const delay = lastDay.delay_ms;

  const time = (iso: string) => formatUserDateTime(iso, t('emptyValue'));
  const duration = (ms: number | null) =>
    ms === null ? t('emptyValue') : formatDuration(t, i18n.language, ms);

  const waitingWarning = (() => {
    if (queueAlert.over_count && queueAlert.over_wait) {
      return t('health.waiting.overBoth', {
        limit: queueAlert.max_waiting,
        minutes: queueAlert.wait_minutes,
      });
    }
    if (queueAlert.over_count) {
      return t('health.waiting.overCount', { limit: queueAlert.max_waiting });
    }
    if (queueAlert.over_wait) {
      return t('health.waiting.overWait', { minutes: queueAlert.wait_minutes });
    }
    return null;
  })();

  const silenceWarning =
    silence.level === 'CRITICAL'
      ? t('health.received.silenceCritical')
      : silence.level === 'WARNING'
        ? t('health.received.silenceWarning')
        : null;
  const silenceSeverity: 'warning' | 'danger' = silence.level === 'CRITICAL' ? 'danger' : 'warning';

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
        warning={waitingWarning}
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
        warning={silenceWarning}
        warningSeverity={silenceSeverity}
        to={null}
      />
    </SimpleGrid>
  );
}

function ConnectionPanel({ connection }: { connection: MailConnectionDto }) {
  const { t } = useTranslation('mailbox');
  const time = (iso: string) => formatUserDateTime(iso, t('emptyValue'));

  if (connection.status === 'NOT_CONFIGURED') {
    return (
      <EquipmentPanelCard testId="email-health-connection" title={t('health.connection.title')}>
        <Text>{t('health.connection.status.NOT_CONFIGURED')}</Text>
      </EquipmentPanelCard>
    );
  }

  const severity: Severity =
    connection.status === 'STALE'
      ? 'danger'
      : connection.status === 'ERROR'
        ? 'warning'
        : 'success';

  const errorText =
    connection.last_error === null
      ? null
      : KNOWN_CONNECTION_ERRORS.has(connection.last_error)
        ? t(`health.connection.errors.${connection.last_error}`)
        : t('health.connection.errors.unknown');

  const lines: string[] = [];
  if (errorText !== null) {
    lines.push(errorText);
  }
  if (connection.failure_count > 0) {
    lines.push(t('health.connection.failureCount', { count: connection.failure_count }));
  }
  if (connection.last_error_at !== null) {
    lines.push(t('health.connection.lastErrorAt', { time: time(connection.last_error_at) }));
  }
  if (connection.last_success_at !== null) {
    lines.push(t('health.connection.lastSuccess', { time: time(connection.last_success_at) }));
  } else if (connection.status === 'OK') {
    lines.push(t('health.connection.noSuccessYet'));
  }

  return (
    <EquipmentPanelCard
      testId="email-health-connection"
      title={t('health.connection.title')}
      actions={
        <StatusBadge testId="email-health-connection-status" severity={severity} icon>
          {t(`health.connection.status.${connection.status}`)}
        </StatusBadge>
      }
    >
      {lines.length > 0 ? (
        <Stack gap={4}>
          {lines.map((line) => (
            <Text key={line} size="sm" c={tokens.colors.muted}>
              {line}
            </Text>
          ))}
        </Stack>
      ) : null}
    </EquipmentPanelCard>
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
  warningSeverity?: 'warning' | 'danger';
  /** Nơi mở khi bấm cả ô, `null` thì ô chỉ là chữ. */
  to: string | null;
}

function StatTile({
  testId,
  label,
  value,
  lines,
  warning,
  warningSeverity = 'warning',
  to,
}: StatTileProps) {
  const { t } = useTranslation('mailbox');
  const { colors, components, typography } = tokens;
  const tile = components['stat-tile'];

  const borderColor =
    warning === null
      ? colors.border
      : warningSeverity === 'danger'
        ? colors.danger
        : colors.warning;

  const style = {
    backgroundColor: tile.backgroundColor,
    borderColor,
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
        <StatusBadge testId={`${testId}-warning`} severity={warningSeverity} icon>
          {warning}
        </StatusBadge>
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

function StatusBadge({
  testId,
  severity = 'warning',
  icon = false,
  children,
}: {
  testId: string;
  severity?: Severity;
  icon?: boolean;
  children: ReactNode;
}) {
  const { colors } = tokens;
  const palette = {
    warning: { bg: colors['warning-soft'], fg: colors.warning },
    danger: { bg: colors['danger-soft'], fg: colors.danger },
    success: { bg: colors['success-soft'], fg: colors.success },
  }[severity];
  const iconNode = !icon ? undefined : severity === 'danger' ? (
    <IconAlertCircle size={12} aria-hidden="true" />
  ) : severity === 'success' ? (
    <IconCheck size={12} aria-hidden="true" />
  ) : (
    <IconAlertTriangle size={12} aria-hidden="true" />
  );
  return (
    <Badge
      component="span"
      variant="light"
      data-testid={testId}
      data-severity={severity}
      leftSection={iconNode}
      styles={{
        root: {
          backgroundColor: palette.bg,
          color: palette.fg,
          textTransform: 'none',
          height: 'auto',
          paddingBlock: 3,
          maxWidth: '100%',
        },
        label: {
          whiteSpace: 'normal',
          overflowWrap: 'anywhere',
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
      render: (template) =>
        (templates.find(({ id }) => id !== template.id) ?? template).queued_24h,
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
              <StatusBadge testId={`email-health-over-rate-${id}`}>
                {t('health.templates.overRate')}
              </StatusBadge>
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
