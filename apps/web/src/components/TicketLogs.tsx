import { Badge, Group, Stack, Tabs, Text, Timeline } from '@mantine/core';
import type { TicketLogEntry, TicketStep } from '@vpm/api-client';
import { useTranslation } from 'react-i18next';
import { tokens } from '../theme/tokens.gen';
import { EmptyState } from './EmptyState';
import { StatusBadge } from './StatusBadge';

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

function formatVnDateTime(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) {
    return iso;
  }
  const shifted = new Date(ms + VN_OFFSET_MS);
  const dd = String(shifted.getUTCDate()).padStart(2, '0');
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = String(shifted.getUTCFullYear()).padStart(4, '0');
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const min = String(shifted.getUTCMinutes()).padStart(2, '0');
  return `${dd}/${mm}/${yyyy} ${hh}:${min}`;
}

export interface TicketLogsProps {
  steps: readonly TicketStep[];
  log: readonly TicketLogEntry[];
  appointments: readonly unknown[];
  notes: readonly unknown[];
}

export function TicketLogs({ steps, log, appointments, notes }: TicketLogsProps) {
  const { t } = useTranslation('ticket');

  return (
    <Tabs defaultValue="steps" keepMounted>
      <Tabs.List mb="md">
        <Tabs.Tab value="steps">{t('logs.tabs.steps')}</Tabs.Tab>
        <Tabs.Tab value="operations">{t('logs.tabs.operations')}</Tabs.Tab>
        <Tabs.Tab value="appointments">{t('logs.tabs.appointments')}</Tabs.Tab>
        <Tabs.Tab value="notes">{t('logs.tabs.notes')}</Tabs.Tab>
      </Tabs.List>

      <Tabs.Panel value="steps">
        {steps.length === 0 ? (
          <EmptyState message={t('logs.emptySteps')} />
        ) : (
          <Timeline active={steps.length - 1} bulletSize={16} lineWidth={2}>
            {steps.map((step, idx) => (
              <Timeline.Item
                key={`${step.status}-${step.at}-${idx}`}
                title={
                  <Group gap="xs" wrap="wrap">
                    <StatusBadge status={step.status} />
                    <Text
                      size="xs"
                      c="dimmed"
                      style={{ fontFeatureSettings: tokens.typography['data-md'].fontFeature }}
                    >
                      {formatVnDateTime(step.at)}
                    </Text>
                  </Group>
                }
              >
                <Group gap="xs" mt="xs" wrap="wrap">
                  <Text size="sm">{step.user_name ?? t('logs.systemUser')}</Text>
                  <Badge
                    variant="light"
                    size="xs"
                    styles={{
                      root: {
                        backgroundColor: tokens.colors['info-soft'],
                        color: tokens.colors.info,
                        textTransform: 'none',
                      },
                    }}
                  >
                    {t(`stepSources.${step.source}`)}
                  </Badge>
                </Group>
                {step.note ? (
                  <Text size="sm" c="dimmed" mt="xs">
                    {step.note}
                  </Text>
                ) : null}
              </Timeline.Item>
            ))}
          </Timeline>
        )}
      </Tabs.Panel>

      <Tabs.Panel value="operations">
        {log.length === 0 ? (
          <EmptyState message={t('logs.emptyOperations')} />
        ) : (
          <Stack gap="sm">
            {log.map((entry, idx) => (
              <Stack
                key={`${entry.field}-${entry.at}-${idx}`}
                gap="xs"
                p="sm"
                style={{
                  backgroundColor: tokens.colors.surface,
                  borderColor: tokens.colors.border,
                  borderWidth: tokens.components.divider.height,
                  borderStyle: 'solid',
                  borderRadius: tokens.rounded.md,
                }}
              >
                <Group justify="space-between" wrap="wrap" gap="xs">
                  <Text size="sm" fw={500}>
                    {entry.user_name ?? t('logs.systemUser')}
                  </Text>
                  <Group gap="xs">
                    <Badge
                      variant="light"
                      size="xs"
                      styles={{
                        root: {
                          backgroundColor: tokens.colors['info-soft'],
                          color: tokens.colors.info,
                          textTransform: 'none',
                        },
                      }}
                    >
                      {t(`stepSources.${entry.source}`)}
                    </Badge>
                    <Text
                      size="xs"
                      c="dimmed"
                      style={{ fontFeatureSettings: tokens.typography['data-md'].fontFeature }}
                    >
                      {formatVnDateTime(entry.at)}
                    </Text>
                  </Group>
                </Group>
                <Text size="sm" style={{ fontFamily: tokens.typography['code-sm'].fontFamily }}>
                  {t('logs.changeFormat', {
                    field: entry.field,
                    oldValue: entry.old_value ?? '',
                    newValue: entry.new_value ?? '',
                  })}
                </Text>
              </Stack>
            ))}
          </Stack>
        )}
      </Tabs.Panel>

      <Tabs.Panel value="appointments">
        {appointments.length === 0 ? <EmptyState message={t('logs.emptyAppointments')} /> : null}
      </Tabs.Panel>

      <Tabs.Panel value="notes">
        {notes.length === 0 ? <EmptyState message={t('logs.emptyNotes')} /> : null}
      </Tabs.Panel>
    </Tabs>
  );
}
