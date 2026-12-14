import { Badge, Group, Stack, Table, Text } from '@mantine/core';
import type { TicketHistoryItem } from '@vpm/api-client';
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

export interface TicketHistoryProps {
  history: readonly TicketHistoryItem[];
}

export function TicketHistory({ history }: TicketHistoryProps) {
  const { t } = useTranslation('ticket');

  if (history.length === 0) {
    return <EmptyState message={t('history.empty')} />;
  }

  const dash = t('emptyValue');

  return (
    <Table.ScrollContainer minWidth={720}>
      <Table striped highlightOnHover verticalSpacing="sm">
        <Table.Thead style={{ backgroundColor: tokens.components['table-header'].backgroundColor }}>
          <Table.Tr>
            <Table.Th>{t('history.columns.callInTime')}</Table.Th>
            <Table.Th>{t('history.columns.ticketNo')}</Table.Th>
            <Table.Th>{t('history.columns.referenceNo')}</Table.Th>
            <Table.Th>{t('history.columns.tower')}</Table.Th>
            <Table.Th>{t('history.columns.status')}</Table.Th>
            <Table.Th>{t('history.columns.faultDescription')}</Table.Th>
            <Table.Th>{t('history.columns.causeAndSolution')}</Table.Th>
            <Table.Th>{t('history.columns.parts')}</Table.Th>
            <Table.Th>{t('history.columns.engineer')}</Table.Th>
            <Table.Th>{t('history.columns.flags')}</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {history.map((item) => {
            const partsLabel =
              item.parts.length > 0
                ? item.parts.map((p) => `${p.sparepart_code} (${p.qty})`).join(', ')
                : dash;
            const causeParts = [item.fault_cause, item.solution_status].filter((x) => x !== null);

            return (
              <Table.Tr key={item.id}>
                <Table.Td style={{ fontFeatureSettings: tokens.typography['data-md'].fontFeature }}>
                  {formatVnDateTime(item.call_in_time)}
                </Table.Td>
                <Table.Td style={{ fontFeatureSettings: tokens.typography['data-md'].fontFeature }}>
                  {item.ticket_no}
                </Table.Td>
                <Table.Td>{item.reference_no ?? dash}</Table.Td>
                <Table.Td>{item.tower ?? dash}</Table.Td>
                <Table.Td>
                  <StatusBadge status={item.status} />
                </Table.Td>
                <Table.Td>
                  <Text size="sm">{item.fault_description}</Text>
                </Table.Td>
                <Table.Td>{causeParts.length > 0 ? causeParts.join(' / ') : dash}</Table.Td>
                <Table.Td>{partsLabel}</Table.Td>
                <Table.Td>{item.engineer_name ?? dash}</Table.Td>
                <Table.Td>
                  {item.dup_flags.length > 0 ? (
                    <Group gap="xs" wrap="wrap">
                      {item.dup_flags.map((flag) => (
                        <Badge
                          key={flag}
                          variant="light"
                          styles={{
                            root: {
                              backgroundColor: tokens.colors['warning-soft'],
                              color: tokens.colors.warning,
                              textTransform: 'none',
                            },
                          }}
                        >
                          {t(`dupFlags.${flag}`)}
                        </Badge>
                      ))}
                    </Group>
                  ) : (
                    <Stack gap={0}>
                      <Text size="sm" c="dimmed">
                        {dash}
                      </Text>
                    </Stack>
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
