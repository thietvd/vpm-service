import { Anchor, Card, Stack, Table, Text } from '@mantine/core';
import type { WidgetItem } from '@vpm/api-client';
import { TICKET_STATUSES, type TicketStatus } from '@vpm/shared';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { EmptyState } from '../../../components/EmptyState';
import { ErrorState } from '../../../components/ErrorState';
import { LoadingState } from '../../../components/LoadingState';
import { useGetWidget } from '../../../queries/dashboard';
import { tokens } from '../../../theme/tokens.gen';
import { buildWidgetTargetUrl } from '../../tickets/filters';

const REFRESH_MS = 60_000;

interface StationRow {
  stationId: string;
  stationName: string;
  byStatus: Partial<Record<TicketStatus, WidgetItem>>;
}

function groupByStation(items: readonly WidgetItem[]): StationRow[] {
  const map = new Map<string, StationRow>();
  for (const item of items) {
    const rawStationId = item.target.query['station_id'];
    const stationId = Array.isArray(rawStationId)
      ? (rawStationId[0] ?? '')
      : (rawStationId ?? item.label ?? '');
    const stationName = item.label ?? stationId;
    let row = map.get(stationId);
    if (!row) {
      row = { stationId, stationName, byStatus: {} };
      map.set(stationId, row);
    }
    row.byStatus[item.key as TicketStatus] = item;
  }
  return Array.from(map.values());
}

export function ByStationStatus() {
  const { t } = useTranslation(['dashboard', 'ticket']);
  const { data, isLoading, isError, error, refetch } = useGetWidget('by_station_status', {
    refetchInterval: REFRESH_MS,
  });

  const rows = data ? groupByStation(data.items) : [];

  return (
    <Card
      data-testid="widget-by-station-status"
      style={{ backgroundColor: tokens.colors.surface, borderColor: tokens.colors.border }}
    >
      <Stack gap="md">
        <Stack gap={0}>
          <Text
            fw={tokens.typography['title-md'].fontWeight}
            fz={tokens.typography['title-md'].fontSize}
            c={tokens.colors.text}
          >
            {t('dashboard:widgets.byStationStatus.title')}
          </Text>
          <Text size="xs" c={tokens.colors.muted}>
            {t('dashboard:widgets.byStationStatus.subtitle')}
          </Text>
        </Stack>

        {isLoading ? (
          <LoadingState rows={3} />
        ) : isError ? (
          <ErrorState error={error} onRetry={() => void refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState message={t('dashboard:widgets.byStationStatus.empty')} />
        ) : (
          <Table.ScrollContainer minWidth={880}>
            <Table withTableBorder withColumnBorders verticalSpacing="sm">
              <Table.Thead
                style={{ backgroundColor: tokens.components['table-header'].backgroundColor }}
              >
                <Table.Tr>
                  <Table.Th style={{ color: tokens.components['table-header'].textColor }}>
                    {t('dashboard:widgets.byStationStatus.stationColumn')}
                  </Table.Th>
                  {TICKET_STATUSES.map((status) => (
                    <Table.Th
                      key={status}
                      ta="right"
                      style={{
                        color: tokens.components['table-header'].textColor,
                        fontSize: tokens.components['table-header'].typography.fontSize,
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {t(`ticket:status.${status}`)}
                    </Table.Th>
                  ))}
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {rows.map((row) => (
                  <Table.Tr key={row.stationId}>
                    <Table.Td
                      fw={tokens.typography['label-md'].fontWeight}
                      style={{ whiteSpace: 'nowrap' }}
                    >
                      {row.stationName}
                    </Table.Td>
                    {TICKET_STATUSES.map((status) => {
                      const cell = row.byStatus[status];
                      const count = cell?.count ?? 0;
                      const statusLabel = t(`ticket:status.${status}`);
                      return (
                        <Table.Td
                          key={status}
                          ta="right"
                          style={{
                            backgroundColor: count > 0 ? tokens.colors['primary-soft'] : undefined,
                            fontFeatureSettings: tokens.typography['data-md'].fontFeature,
                          }}
                        >
                          {cell ? (
                            <Anchor
                              component={Link}
                              to={buildWidgetTargetUrl(cell.target)}
                              data-widget-item={`by_station_status-${row.stationId}-${status}`}
                              aria-label={t('dashboard:widgets.byStationStatus.cellAria', {
                                station: row.stationName,
                                status: statusLabel,
                                count,
                              })}
                              c={count > 0 ? tokens.colors['primary-strong'] : tokens.colors.muted}
                              fw={
                                count > 0
                                  ? tokens.typography['label-md'].fontWeight
                                  : tokens.typography['body-md'].fontWeight
                              }
                            >
                              {count}
                            </Anchor>
                          ) : (
                            <Text size="sm" c={tokens.colors.muted}>
                              {count}
                            </Text>
                          )}
                        </Table.Td>
                      );
                    })}
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        )}
      </Stack>
    </Card>
  );
}
