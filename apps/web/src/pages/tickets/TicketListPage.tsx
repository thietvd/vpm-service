import {
  Anchor,
  Badge,
  Box,
  Button,
  Card,
  Checkbox,
  Group,
  MultiSelect,
  Pagination,
  Paper,
  Popover,
  Select,
  Stack,
  Switch,
  Table,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { IconColumns3, IconPlus, IconSearch, IconUserPlus } from '@tabler/icons-react';
import type { TicketQuery } from '@vpm/api-client';
import { TICKET_STATUSES } from '@vpm/shared';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Link,
  NavigationType,
  useLocation,
  useNavigationType,
  useSearchParams,
} from 'react-router';
import { EmptyState } from '../../components/EmptyState';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { OvertimeBadge } from '../../components/OvertimeBadge';
import { StatusBadge } from '../../components/StatusBadge';
import { useListCustomers } from '../../queries/customers';
import { useListStations } from '../../queries/org';
import { useListTickets } from '../../queries/tickets';
import { useSession } from '../../session/useSession';
import { tokens } from '../../theme/tokens.gen';
import { getTicketCoordinatorActions } from './actions';
import { AssignDialog, type AssignDialogTicket } from './AssignDialog';
import { parseTicketQuery, toSearchParams } from './filters';
import { formatVnDateTime } from './format';

const PAGE_SIZE_OPTIONS = [5, 20, 50, 100, 200] as const;
const DEFAULT_PAGE_SIZE = 50;

type ColumnKey =
  | 'ticket_no'
  | 'status'
  | 'equipment'
  | 'branch_name'
  | 'engineer_name'
  | 'call_in_time'
  | 'due_at'
  | 'actions'
  | 'customer_name'
  | 'ticket_type'
  | 'source'
  | 'slm_appointment_time';

const DEFAULT_COLUMNS: readonly ColumnKey[] = [
  'ticket_no',
  'status',
  'equipment',
  'branch_name',
  'engineer_name',
  'call_in_time',
  'due_at',
  'actions',
];

const ALL_COLUMNS: readonly ColumnKey[] = [
  'ticket_no',
  'status',
  'equipment',
  'customer_name',
  'branch_name',
  'engineer_name',
  'ticket_type',
  'source',
  'call_in_time',
  'slm_appointment_time',
  'due_at',
  'actions',
];

const SCROLL_STORAGE_PREFIX = 'vpm-ticket-list-scroll:';

function scrollStorageKey(search: string): string {
  return `${SCROLL_STORAGE_PREFIX}${search}`;
}

export function TicketListPage() {
  const { t } = useTranslation(['coord', 'ticket', 'common']);
  const { me } = useSession();
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const navigationType = useNavigationType();

  const query = useMemo(() => parseTicketQuery(searchParams), [searchParams]);
  const page = query.page ?? 1;
  const pageSize = query.page_size ?? DEFAULT_PAGE_SIZE;

  const [searchInput, setSearchInput] = useState(query.q ?? '');
  const [prevUrlQ, setPrevUrlQ] = useState(query.q ?? '');
  if ((query.q ?? '') !== prevUrlQ) {
    setPrevUrlQ(query.q ?? '');
    setSearchInput(query.q ?? '');
  }

  const [visibleCols, setVisibleCols] = useState<ColumnKey[]>([...DEFAULT_COLUMNS]);
  const [assignTarget, setAssignTarget] = useState<AssignDialogTicket | null>(null);

  const ticketsQuery = useListTickets(query);
  const stationsQuery = useListStations();
  const customersQuery = useListCustomers({ page_size: 200 });

  const restoredRef = useRef<string | null>(null);

  useEffect(() => {
    if (navigationType !== NavigationType.Pop || ticketsQuery.isLoading || !ticketsQuery.data) {
      return;
    }
    const key = scrollStorageKey(location.search);
    if (restoredRef.current === key) {
      return;
    }
    restoredRef.current = key;
    const raw = sessionStorage.getItem(key);
    if (!raw) {
      return;
    }
    const savedY = Number(raw);
    if (Number.isFinite(savedY) && savedY > 0) {
      requestAnimationFrame(() => {
        window.scrollTo({ top: savedY, behavior: 'instant' });
      });
    }
  }, [navigationType, ticketsQuery.isLoading, ticketsQuery.data, location.search]);

  const saveScrollPosition = () => {
    try {
      sessionStorage.setItem(scrollStorageKey(location.search), String(window.scrollY));
    } catch {
      // Ignore storage quota issues for scroll position cache
    }
  };

  const applyFilterUpdate = (patch: Partial<TicketQuery>, resetPage = true) => {
    const next: TicketQuery = {
      ...query,
      ...patch,
    };
    if (resetPage) {
      delete next.page;
    }
    setSearchParams(toSearchParams(next));
  };

  const clearAllFilters = () => {
    setSearchInput('');
    const next: TicketQuery = {};
    if (query.page_size !== undefined) {
      next.page_size = query.page_size;
    }
    setSearchParams(toSearchParams(next));
  };

  const hasAnyFilter =
    Boolean(query.status && query.status.length > 0) ||
    query.station_id !== undefined ||
    query.customer_id !== undefined ||
    query.equipment_id !== undefined ||
    query.engineer_id !== undefined ||
    query.ticket_type !== undefined ||
    query.q !== undefined ||
    query.overtime !== undefined ||
    query.call_in_from !== undefined ||
    query.call_in_to !== undefined;

  const statusOptions = useMemo(
    () =>
      TICKET_STATUSES.map((code) => ({
        value: code,
        label: t(`ticket:status.${code}`),
      })),
    [t],
  );

  const stationOptions = useMemo(
    () =>
      (stationsQuery.data ?? []).map((st) => ({
        value: String(st.id),
        label: st.name,
      })),
    [stationsQuery.data],
  );

  const customerOptions = useMemo(
    () =>
      (customersQuery.data?.items ?? []).map((c) => ({
        value: String(c.id),
        label: c.name,
      })),
    [customersQuery.data?.items],
  );

  const pageSizeOptions = PAGE_SIZE_OPTIONS.map((n) => ({
    value: String(n),
    label: t('coord:tickets.pageSizeOption', { count: n }),
  }));

  const toggleColumn = (col: ColumnKey) => {
    setVisibleCols((prev) => {
      if (prev.includes(col)) {
        if (prev.length <= 1) {
          return prev;
        }
        return prev.filter((c) => c !== col);
      }
      return ALL_COLUMNS.filter((c) => c === col || prev.includes(c));
    });
  };

  const total = ticketsQuery.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const dash = t('ticket:emptyValue');
  const showCol = (col: ColumnKey) => visibleCols.includes(col);

  useEffect(() => {
    if (!ticketsQuery.data || page <= totalPages) {
      return;
    }
    const next: TicketQuery = { ...query, page: totalPages };
    if (totalPages <= 1) {
      delete next.page;
    }
    setSearchParams(toSearchParams(next), { replace: true });
  }, [ticketsQuery.data, page, totalPages, query, setSearchParams]);

  return (
    <Stack gap="lg">
      <Group justify="space-between" align="flex-start" wrap="wrap" gap="md">
        <Group gap="sm" align="center" wrap="wrap">
          <Title order={1}>{t('coord:tickets.title')}</Title>
          {ticketsQuery.data ? (
            <Badge
              variant="light"
              data-testid="ticket-list-total"
              styles={{
                root: {
                  backgroundColor: tokens.colors['primary-soft'],
                  color: tokens.colors['primary-strong'],
                  textTransform: 'none',
                },
              }}
            >
              {t('coord:tickets.total', { total: ticketsQuery.data.total })}
            </Badge>
          ) : null}
        </Group>

        <Group gap="sm" wrap="wrap">
          <Popover width={240} position="bottom-end" shadow="md">
            <Popover.Target>
              <Button
                variant="default"
                leftSection={<IconColumns3 size={16} aria-hidden="true" />}
                className="vpm-touch-control"
              >
                {t('coord:tickets.columnsButton')}
              </Button>
            </Popover.Target>
            <Popover.Dropdown>
              <Stack gap="xs">
                <Text
                  size="xs"
                  fw={tokens.typography['label-sm'].fontWeight}
                  c={tokens.colors.muted}
                >
                  {t('coord:tickets.columnsTitle')}
                </Text>
                {ALL_COLUMNS.map((col) => (
                  <Checkbox
                    key={col}
                    label={t(`coord:tickets.columns.${col}`)}
                    checked={showCol(col)}
                    onChange={() => toggleColumn(col)}
                  />
                ))}
              </Stack>
            </Popover.Dropdown>
          </Popover>

          <Button
            component={Link}
            to="/ticket/moi"
            leftSection={<IconPlus size={16} aria-hidden="true" />}
            className="vpm-touch-control"
          >
            {t('coord:tickets.createButton')}
          </Button>
        </Group>
      </Group>

      <Card style={{ backgroundColor: tokens.colors.surface, borderColor: tokens.colors.border }}>
        <Stack gap="md">
          <Group align="flex-end" gap="sm" wrap="wrap">
            <TextInput
              label={t('coord:tickets.searchLabel')}
              placeholder={t('coord:tickets.searchPlaceholder')}
              leftSection={<IconSearch size={16} aria-hidden="true" />}
              value={searchInput}
              w={220}
              onChange={(e) => {
                const val = e.currentTarget.value;
                setSearchInput(val);
                if (val.trim().length === 0 && query.q !== undefined) {
                  applyFilterUpdate({ q: undefined });
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  const trimmed = searchInput.trim();
                  applyFilterUpdate({ q: trimmed.length > 0 ? trimmed : undefined });
                }
              }}
              onBlur={() => {
                const trimmed = searchInput.trim();
                const normalized = trimmed.length > 0 ? trimmed : undefined;
                if (normalized !== query.q) {
                  applyFilterUpdate({ q: normalized });
                }
              }}
            />

            <MultiSelect
              label={t('coord:tickets.statusLabel')}
              placeholder={t('coord:tickets.statusPlaceholder')}
              data={statusOptions}
              value={query.status ?? []}
              clearable
              searchable
              w={260}
              onChange={(vals) => {
                applyFilterUpdate({
                  status: vals.length > 0 ? vals : undefined,
                });
              }}
            />

            <Select
              label={t('coord:tickets.stationLabel')}
              placeholder={t('coord:tickets.stationPlaceholder')}
              data={stationOptions}
              value={query.station_id !== undefined ? String(query.station_id) : null}
              clearable
              w={180}
              onChange={(val) => {
                applyFilterUpdate({
                  station_id: val ? Number(val) : undefined,
                });
              }}
            />

            <Select
              label={t('coord:tickets.customerLabel')}
              placeholder={t('coord:tickets.customerPlaceholder')}
              data={customerOptions}
              value={query.customer_id !== undefined ? String(query.customer_id) : null}
              clearable
              w={180}
              onChange={(val) => {
                applyFilterUpdate({
                  customer_id: val ? Number(val) : undefined,
                });
              }}
            />

            <Switch
              label={t('coord:tickets.overtimeOnly')}
              checked={query.overtime === true}
              pb="xs"
              onChange={(e) => {
                const checked = e.currentTarget.checked;
                applyFilterUpdate({
                  overtime: checked ? true : undefined,
                });
              }}
            />

            {hasAnyFilter ? (
              <Button variant="default" className="vpm-touch-control" onClick={clearAllFilters}>
                {t('common:clearFilters')}
              </Button>
            ) : null}
          </Group>

          {query.overtime === false ||
          query.equipment_id !== undefined ||
          query.engineer_id !== undefined ||
          query.ticket_type !== undefined ||
          query.call_in_from !== undefined ||
          query.call_in_to !== undefined ? (
            <Group gap="xs" wrap="wrap">
              {query.overtime === false ? (
                <Badge
                  variant="light"
                  styles={{
                    root: {
                      backgroundColor: tokens.colors['info-soft'],
                      color: tokens.colors.info,
                      textTransform: 'none',
                    },
                  }}
                >
                  {t('coord:tickets.activeFilters.notOvertime')}
                </Badge>
              ) : null}
              {query.equipment_id !== undefined ? (
                <Badge
                  variant="light"
                  styles={{
                    root: {
                      backgroundColor: tokens.colors['info-soft'],
                      color: tokens.colors.info,
                      textTransform: 'none',
                    },
                  }}
                >
                  {t('coord:tickets.activeFilters.equipment', { id: query.equipment_id })}
                </Badge>
              ) : null}
              {query.engineer_id !== undefined ? (
                <Badge
                  variant="light"
                  styles={{
                    root: {
                      backgroundColor: tokens.colors['info-soft'],
                      color: tokens.colors.info,
                      textTransform: 'none',
                    },
                  }}
                >
                  {t('coord:tickets.activeFilters.engineer', { id: query.engineer_id })}
                </Badge>
              ) : null}
              {query.ticket_type !== undefined ? (
                <Badge
                  variant="light"
                  styles={{
                    root: {
                      backgroundColor: tokens.colors['info-soft'],
                      color: tokens.colors.info,
                      textTransform: 'none',
                    },
                  }}
                >
                  {t('coord:tickets.activeFilters.ticketType', {
                    type: t(`coord:ticketTypes.${query.ticket_type}`),
                  })}
                </Badge>
              ) : null}
              {query.call_in_from !== undefined || query.call_in_to !== undefined ? (
                <Badge
                  variant="light"
                  styles={{
                    root: {
                      backgroundColor: tokens.colors['info-soft'],
                      color: tokens.colors.info,
                      textTransform: 'none',
                    },
                  }}
                >
                  {t('coord:tickets.activeFilters.dateRange', {
                    from: formatVnDateTime(query.call_in_from, dash),
                    to: formatVnDateTime(query.call_in_to, dash),
                  })}
                </Badge>
              ) : null}
            </Group>
          ) : null}
        </Stack>
      </Card>

      {ticketsQuery.isLoading ? (
        <LoadingState rows={8} />
      ) : ticketsQuery.isError ? (
        <ErrorState error={ticketsQuery.error} onRetry={() => void ticketsQuery.refetch()} />
      ) : !ticketsQuery.data || ticketsQuery.data.items.length === 0 ? (
        <EmptyState
          message={hasAnyFilter ? t('coord:tickets.emptyFiltered') : t('coord:tickets.empty')}
          onClear={hasAnyFilter ? clearAllFilters : undefined}
        />
      ) : (
        <Paper
          withBorder
          radius="lg"
          p={0}
          style={{
            backgroundColor: tokens.colors.surface,
            borderColor: tokens.colors.border,
          }}
        >
          <Box style={{ overflowX: visibleCols.length > 8 ? 'auto' : 'visible' }}>
            <Table
              stickyHeader
              stickyHeaderOffset={visibleCols.length > 8 ? 0 : 56}
              highlightOnHover
              verticalSpacing="xs"
              horizontalSpacing="xs"
            >
              <Table.Thead
                style={{
                  backgroundColor: tokens.components['table-header'].backgroundColor,
                  zIndex: 2,
                }}
              >
                <Table.Tr>
                  {showCol('ticket_no') ? (
                    <Table.Th style={{ color: tokens.components['table-header'].textColor }}>
                      {t('coord:tickets.columns.ticket_no')}
                    </Table.Th>
                  ) : null}
                  {showCol('status') ? (
                    <Table.Th style={{ color: tokens.components['table-header'].textColor }}>
                      {t('coord:tickets.columns.status')}
                    </Table.Th>
                  ) : null}
                  {showCol('equipment') ? (
                    <Table.Th style={{ color: tokens.components['table-header'].textColor }}>
                      {t('coord:tickets.columns.equipment')}
                    </Table.Th>
                  ) : null}
                  {showCol('customer_name') ? (
                    <Table.Th style={{ color: tokens.components['table-header'].textColor }}>
                      {t('coord:tickets.columns.customer_name')}
                    </Table.Th>
                  ) : null}
                  {showCol('branch_name') ? (
                    <Table.Th style={{ color: tokens.components['table-header'].textColor }}>
                      {t('coord:tickets.columns.branch_name')}
                    </Table.Th>
                  ) : null}
                  {showCol('engineer_name') ? (
                    <Table.Th style={{ color: tokens.components['table-header'].textColor }}>
                      {t('coord:tickets.columns.engineer_name')}
                    </Table.Th>
                  ) : null}
                  {showCol('ticket_type') ? (
                    <Table.Th style={{ color: tokens.components['table-header'].textColor }}>
                      {t('coord:tickets.columns.ticket_type')}
                    </Table.Th>
                  ) : null}
                  {showCol('source') ? (
                    <Table.Th style={{ color: tokens.components['table-header'].textColor }}>
                      {t('coord:tickets.columns.source')}
                    </Table.Th>
                  ) : null}
                  {showCol('call_in_time') ? (
                    <Table.Th style={{ color: tokens.components['table-header'].textColor }}>
                      {t('coord:tickets.columns.call_in_time')}
                    </Table.Th>
                  ) : null}
                  {showCol('slm_appointment_time') ? (
                    <Table.Th style={{ color: tokens.components['table-header'].textColor }}>
                      {t('coord:tickets.columns.slm_appointment_time')}
                    </Table.Th>
                  ) : null}
                  {showCol('due_at') ? (
                    <Table.Th style={{ color: tokens.components['table-header'].textColor }}>
                      {t('coord:tickets.columns.due_at')}
                    </Table.Th>
                  ) : null}
                  {showCol('actions') ? (
                    <Table.Th style={{ color: tokens.components['table-header'].textColor }}>
                      {t('coord:tickets.columns.actions')}
                    </Table.Th>
                  ) : null}
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {ticketsQuery.data.items.map((item) => (
                  <Table.Tr
                    key={item.id}
                    data-testid="ticket-row"
                    data-ticket-id={item.id}
                    style={{
                      scrollMarginTop: `calc(${tokens.components.header.height} + ${tokens.components['table-header'].height} + ${tokens.spacing.lg})`,
                    }}
                  >
                    {showCol('ticket_no') ? (
                      <Table.Td
                        style={{
                          whiteSpace: 'nowrap',
                          fontFeatureSettings: tokens.typography['data-md'].fontFeature,
                        }}
                      >
                        <Anchor
                          component={Link}
                          to={`/ticket/${item.id}`}
                          fw={tokens.typography['label-md'].fontWeight}
                          onClick={saveScrollPosition}
                        >
                          {item.ticket_no}
                        </Anchor>
                      </Table.Td>
                    ) : null}

                    {showCol('status') ? (
                      <Table.Td style={{ whiteSpace: 'nowrap' }}>
                        <StatusBadge status={item.status} />
                      </Table.Td>
                    ) : null}

                    {showCol('equipment') ? (
                      <Table.Td>
                        <Stack gap={0}>
                          <Text
                            size="sm"
                            fw={tokens.typography['label-md'].fontWeight}
                            style={{ fontFamily: tokens.typography['code-sm'].fontFamily }}
                          >
                            {item.serial_no}
                          </Text>
                          <Text size="xs" c={tokens.colors.muted}>
                            {[item.equipment_type, item.terminal_no].filter(Boolean).join(' · ')}
                          </Text>
                        </Stack>
                      </Table.Td>
                    ) : null}

                    {showCol('customer_name') ? (
                      <Table.Td>
                        <Text size="sm">{item.customer_name}</Text>
                      </Table.Td>
                    ) : null}

                    {showCol('branch_name') ? (
                      <Table.Td>
                        <Text size="sm">{item.branch_name}</Text>
                      </Table.Td>
                    ) : null}

                    {showCol('engineer_name') ? (
                      <Table.Td>
                        <Text
                          size="sm"
                          c={item.engineer_name ? tokens.colors.text : tokens.colors.muted}
                        >
                          {item.engineer_name ?? dash}
                        </Text>
                      </Table.Td>
                    ) : null}

                    {showCol('ticket_type') ? (
                      <Table.Td style={{ whiteSpace: 'nowrap' }}>
                        <Text size="sm">{t(`coord:ticketTypes.${item.ticket_type}`)}</Text>
                      </Table.Td>
                    ) : null}

                    {showCol('source') ? (
                      <Table.Td style={{ whiteSpace: 'nowrap' }}>
                        <Text size="sm">{t(`coord:sources.${item.source}`)}</Text>
                      </Table.Td>
                    ) : null}

                    {showCol('call_in_time') ? (
                      <Table.Td
                        style={{
                          whiteSpace: 'nowrap',
                          fontFeatureSettings: tokens.typography['data-md'].fontFeature,
                        }}
                      >
                        <Text size="sm">{formatVnDateTime(item.call_in_time, dash)}</Text>
                      </Table.Td>
                    ) : null}

                    {showCol('slm_appointment_time') ? (
                      <Table.Td
                        style={{
                          whiteSpace: 'nowrap',
                          fontFeatureSettings: tokens.typography['data-md'].fontFeature,
                        }}
                      >
                        <Text size="sm">{formatVnDateTime(item.slm_appointment_time, dash)}</Text>
                      </Table.Td>
                    ) : null}

                    {showCol('due_at') ? (
                      <Table.Td>
                        <Stack gap={0}>
                          <Text
                            size="sm"
                            style={{
                              whiteSpace: 'nowrap',
                              fontFeatureSettings: tokens.typography['data-md'].fontFeature,
                            }}
                          >
                            {formatVnDateTime(item.due_at, dash)}
                          </Text>
                          <OvertimeBadge is_overtime={item.is_overtime} />
                        </Stack>
                      </Table.Td>
                    ) : null}

                    {showCol('actions') ? (
                      <Table.Td style={{ whiteSpace: 'nowrap' }}>
                        <Group gap="xs" wrap="nowrap">
                          <Button
                            component={Link}
                            to={`/ticket/${item.id}`}
                            size="xs"
                            variant="subtle"
                            onClick={saveScrollPosition}
                          >
                            {t('coord:tickets.actions.view')}
                          </Button>
                          {getTicketCoordinatorActions(item, me).canAssign ? (
                            <Button
                              size="xs"
                              variant="light"
                              leftSection={<IconUserPlus size={14} aria-hidden="true" />}
                              onClick={() => {
                                setAssignTarget({
                                  id: item.id,
                                  ticket_no: item.ticket_no,
                                  station_id: item.station_id,
                                });
                              }}
                            >
                              {t('coord:tickets.actions.assign')}
                            </Button>
                          ) : null}
                        </Group>
                      </Table.Td>
                    ) : null}
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Box>

          <Group
            justify="space-between"
            align="center"
            p="md"
            wrap="wrap"
            gap="sm"
            style={{
              borderTop: `${tokens.components.divider.height} solid ${tokens.colors.border}`,
            }}
          >
            <Select
              aria-label={t('coord:tickets.pageSizeLabel')}
              data={pageSizeOptions}
              value={String(pageSize)}
              allowDeselect={false}
              w={140}
              onChange={(val) => {
                if (!val) {
                  return;
                }
                const nextSize = Number(val);
                if (Number.isInteger(nextSize) && nextSize >= 1) {
                  applyFilterUpdate({ page_size: nextSize }, true);
                }
              }}
            />

            <Pagination
              total={totalPages}
              value={Math.min(page, totalPages)}
              onChange={(nextPage) => {
                applyFilterUpdate({ page: nextPage }, false);
                window.scrollTo({ top: 0, behavior: 'instant' });
              }}
            />
          </Group>
        </Paper>
      )}

      <AssignDialog
        opened={assignTarget !== null}
        onClose={() => setAssignTarget(null)}
        ticket={assignTarget}
      />
    </Stack>
  );
}
