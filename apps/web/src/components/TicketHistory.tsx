import { Badge, Card, Divider, Group, SimpleGrid, Stack, Table, Text } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import type { TicketHistoryItem } from '@vpm/api-client';
import { useTranslation } from 'react-i18next';
import { tokens } from '../theme/tokens.gen';
import { EmptyState } from './EmptyState';
import { MobileField } from './MobileField';
import { StatusBadge } from './StatusBadge';

const SAFE_CODE_RE = /^[A-Za-z0-9_-]+$/;
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'prototype',
  'constructor',
  'toString',
  'valueOf',
]);

function translateCode(
  t: (key: string, options?: { defaultValue?: string }) => string,
  exists: (key: string) => boolean,
  prefix: 'coord:towers' | 'ticket:faultCauses' | 'ticket:solutionStatuses' | 'ticket:dupFlags',
  code: string | null | undefined,
): string | null {
  if (!code) {
    return null;
  }
  if (!SAFE_CODE_RE.test(code) || FORBIDDEN_KEYS.has(code)) {
    return code;
  }
  const key = `${prefix}.${code}`;
  if (!exists(key)) {
    return code;
  }
  return t(key, { defaultValue: code });
}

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

export interface TicketHistoryProps {
  history: readonly TicketHistoryItem[];
}

function DupFlagBadge({ label }: { label: string }) {
  return (
    <Badge
      variant="light"
      radius="xl"
      styles={{
        root: {
          backgroundColor: tokens.colors['warning-soft'],
          color: tokens.colors.warning,
          textTransform: 'none',
          overflow: 'visible',
          height: 'auto',
          minHeight: 'var(--badge-height)',
          width: 'fit-content',
          maxWidth: '100%',
          paddingBlock: tokens.spacing.xs,
        },
        label: {
          overflow: 'visible',
          textOverflow: 'clip',
          whiteSpace: 'normal',
          textAlign: 'center',
        },
      }}
    >
      {label}
    </Badge>
  );
}

export function TicketHistory({ history }: TicketHistoryProps) {
  const { t, i18n } = useTranslation(['ticket', 'coord']);
  const isDesktop = useMediaQuery('(min-width: 48em)', false, {
    getInitialValueInEffect: false,
  });

  if (history.length === 0) {
    return <EmptyState message={t('ticket:history.empty')} />;
  }

  const dash = t('ticket:emptyValue');
  const exists = (key: string): boolean => i18n.exists(key);
  const formatTower = (tower: TicketHistoryItem['tower']): string =>
    translateCode(t, exists, 'coord:towers', tower) ?? dash;
  const formatCauseAndSolution = (item: TicketHistoryItem): string => {
    const parts = [
      translateCode(t, exists, 'ticket:faultCauses', item.fault_cause),
      translateCode(t, exists, 'ticket:solutionStatuses', item.solution_status),
    ].filter((part): part is string => part !== null);
    return parts.length > 0 ? parts.join(' / ') : dash;
  };
  const formatDupFlag = (flag: string): string =>
    translateCode(t, exists, 'ticket:dupFlags', flag) ?? flag;

  if (!isDesktop) {
    return (
      <Stack gap="sm" data-testid="ticket-history-mobile">
        {history.map((item) => {
          const partsLabel =
            item.parts.length > 0
              ? item.parts.map((p) => `${p.sparepart_code} (${p.qty})`).join(', ')
              : dash;
          const causeLabel = formatCauseAndSolution(item);

          return (
            <Card
              key={item.id}
              padding="md"
              radius="md"
              withBorder
              style={{
                backgroundColor: tokens.colors.surface,
                borderColor: tokens.colors.border,
              }}
            >
              <Stack gap="sm">
                <Group justify="space-between" align="flex-start" wrap="wrap" gap="xs">
                  <Stack gap={0} style={{ minWidth: 0 }}>
                    <Text
                      size="sm"
                      fw={tokens.typography['label-md'].fontWeight}
                      style={{
                        fontFeatureSettings: tokens.typography['data-md'].fontFeature,
                        overflowWrap: 'anywhere',
                      }}
                    >
                      {item.ticket_no}
                    </Text>
                    <Text
                      size="xs"
                      c={tokens.colors.muted}
                      style={{ fontFeatureSettings: tokens.typography['data-md'].fontFeature }}
                    >
                      {formatVnDateTime(item.call_in_time)}
                    </Text>
                  </Stack>
                  <StatusBadge status={item.status} />
                </Group>

                <Divider color={tokens.colors.border} />

                <SimpleGrid cols={2} spacing="sm">
                  <MobileField
                    label={t('history.columns.referenceNo')}
                    value={item.reference_no ?? dash}
                    mono
                  />
                  <MobileField label={t('history.columns.tower')} value={formatTower(item.tower)} />
                  <MobileField label={t('history.columns.causeAndSolution')} value={causeLabel} />
                  <MobileField
                    label={t('history.columns.engineer')}
                    value={item.engineer_name ?? dash}
                  />
                </SimpleGrid>

                <MobileField
                  label={t('history.columns.faultDescription')}
                  value={item.fault_description}
                />

                <MobileField label={t('history.columns.parts')} value={partsLabel} />

                {item.dup_flags.length > 0 ? (
                  <Stack gap="xs">
                    <Text
                      size="xs"
                      fw={tokens.typography['label-sm'].fontWeight}
                      c={tokens.colors.muted}
                    >
                      {t('history.columns.flags')}
                    </Text>
                    <Group gap="xs" wrap="wrap">
                      {item.dup_flags.map((flag) => (
                        <DupFlagBadge key={flag} label={formatDupFlag(flag)} />
                      ))}
                    </Group>
                  </Stack>
                ) : null}
              </Stack>
            </Card>
          );
        })}
      </Stack>
    );
  }

  return (
    <Table.ScrollContainer minWidth={920} data-testid="ticket-history-desktop">
      <Table striped highlightOnHover verticalSpacing="sm" horizontalSpacing="xs">
        <Table.Thead style={{ backgroundColor: tokens.components['table-header'].backgroundColor }}>
          <Table.Tr>
            <Table.Th style={{ whiteSpace: 'nowrap' }}>{t('history.columns.callInTime')}</Table.Th>
            <Table.Th style={{ whiteSpace: 'nowrap' }}>{t('history.columns.ticketNo')}</Table.Th>
            <Table.Th style={{ whiteSpace: 'nowrap' }}>{t('history.columns.referenceNo')}</Table.Th>
            <Table.Th style={{ whiteSpace: 'nowrap' }}>{t('history.columns.tower')}</Table.Th>
            <Table.Th style={{ whiteSpace: 'nowrap' }}>{t('history.columns.status')}</Table.Th>
            <Table.Th style={{ minWidth: '10rem' }}>
              {t('history.columns.faultDescription')}
            </Table.Th>
            <Table.Th style={{ minWidth: '10rem' }}>
              {t('history.columns.causeAndSolution')}
            </Table.Th>
            <Table.Th>{t('history.columns.parts')}</Table.Th>
            <Table.Th style={{ minWidth: '6.5rem' }}>{t('history.columns.engineer')}</Table.Th>
            <Table.Th style={{ minWidth: '6.5rem' }}>{t('history.columns.flags')}</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {history.map((item) => {
            const partsLabel =
              item.parts.length > 0
                ? item.parts.map((p) => `${p.sparepart_code} (${p.qty})`).join(', ')
                : dash;
            const causeLabel = formatCauseAndSolution(item);

            return (
              <Table.Tr key={item.id}>
                <Table.Td
                  style={{
                    whiteSpace: 'nowrap',
                    fontFeatureSettings: tokens.typography['data-md'].fontFeature,
                  }}
                >
                  {formatVnDateTime(item.call_in_time)}
                </Table.Td>
                <Table.Td
                  style={{
                    whiteSpace: 'nowrap',
                    fontFeatureSettings: tokens.typography['data-md'].fontFeature,
                  }}
                >
                  {item.ticket_no}
                </Table.Td>
                <Table.Td
                  style={{
                    whiteSpace: 'nowrap',
                    fontFamily: tokens.typography['code-sm'].fontFamily,
                  }}
                >
                  {item.reference_no ?? dash}
                </Table.Td>
                <Table.Td style={{ whiteSpace: 'nowrap' }}>{formatTower(item.tower)}</Table.Td>
                <Table.Td style={{ whiteSpace: 'nowrap' }}>
                  <StatusBadge status={item.status} />
                </Table.Td>
                <Table.Td style={{ minWidth: '10rem' }}>
                  <Text size="sm">{item.fault_description}</Text>
                </Table.Td>
                <Table.Td style={{ minWidth: '10rem' }}>
                  <Text size="sm">{causeLabel}</Text>
                </Table.Td>
                <Table.Td>{partsLabel}</Table.Td>
                <Table.Td style={{ minWidth: '6.5rem' }}>{item.engineer_name ?? dash}</Table.Td>
                <Table.Td style={{ minWidth: '6.5rem' }}>
                  {item.dup_flags.length > 0 ? (
                    <Group gap="xs" wrap="wrap">
                      {item.dup_flags.map((flag) => (
                        <DupFlagBadge key={flag} label={formatDupFlag(flag)} />
                      ))}
                    </Group>
                  ) : (
                    <Text size="sm" c="dimmed">
                      {dash}
                    </Text>
                  )}
                </Table.Td>
              </Table.Tr>
            );
          })}
        </Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  );
}
