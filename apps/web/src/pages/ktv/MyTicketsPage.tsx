import { Badge, Button, Card, Group, Stack, Text, Title } from '@mantine/core';
import { IconArrowRight, IconClock, IconPhoneCall } from '@tabler/icons-react';
import type { TicketListItem } from '@vpm/api-client';
import type { Page } from '@vpm/shared';
import { buttonsFor, type RuleActor, type RuleTicket, type TicketButton } from '@vpm/ticket-rules';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { EmptyState } from '../../components/EmptyState';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { OvertimeBadge } from '../../components/OvertimeBadge';
import { StatusBadge } from '../../components/StatusBadge';
import { useListMyTickets } from '../../queries/tickets';
import { useSession } from '../../session/useSession';
import { tokens } from '../../theme/tokens.gen';

const PAGE_SIZE = 50;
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

const PRIMARY_ACTION_BUTTONS: ReadonlySet<TicketButton> = new Set([
  'RECEIVE',
  'SET_OFF',
  'ARRIVE',
  'START',
  'COMPLETE',
  'SUBMIT',
  'RECOMPLETE',
]);

function toListRuleTicket(ticket: TicketListItem): RuleTicket {
  return {
    status: ticket.status,
    signature_stage: 'BEFORE_SUBMIT',
    engineer_id: ticket.engineer_id,
    station_id: ticket.station_id,
    customer_id: ticket.customer_id,
    branch_id: ticket.branch_id,
    submission_no: 0,
    signs: [],
    tms_closed_at: ticket.tms_closed_at,
    missing_fields: [],
  };
}

interface TicketCardProps {
  ticket: TicketListItem;
  ruleActor: RuleActor;
}

function TicketJobCard({ ticket, ruleActor }: TicketCardProps) {
  const { t } = useTranslation(['ktv', 'ticket']);
  const availableButtons = buttonsFor(toListRuleTicket(ticket), ruleActor);
  const nextButton = availableButtons.find((b) => PRIMARY_ACTION_BUTTONS.has(b)) ?? null;
  const showCloseReminder = availableButtons.includes('CALL_BRANCH');

  return (
    <Card
      component={Link}
      to={`/viec-cua-toi/${ticket.id}`}
      data-ticket-no={ticket.ticket_no}
      aria-label={t('ktv:list.openDetail', { ticketNo: ticket.ticket_no })}
      style={{
        backgroundColor: tokens.colors.surface,
        borderColor: tokens.colors.border,
        textDecoration: 'none',
        color: tokens.colors.text,
        display: 'block',
      }}
    >
      <Stack gap="sm">
        <Group justify="space-between" align="center" wrap="wrap" gap="xs">
          <Text
            fw={tokens.typography['title-md'].fontWeight}
            style={{
              fontSize: tokens.typography['title-md'].fontSize,
              fontFeatureSettings: tokens.typography['data-md'].fontFeature,
              color: tokens.colors.text,
            }}
          >
            {ticket.ticket_no}
          </Text>

          <Group gap="xs" wrap="wrap">
            <StatusBadge status={ticket.status} />
            <OvertimeBadge is_overtime={ticket.is_overtime} />
          </Group>
        </Group>

        <Stack gap="xs">
          <Text
            fw={tokens.typography['title-md'].fontWeight}
            style={{
              fontSize: tokens.typography['body-lg'].fontSize,
              color: tokens.colors.text,
            }}
          >
            {ticket.branch_name}
          </Text>
          <Text
            style={{
              fontSize: tokens.typography['body-lg'].fontSize,
              color: tokens.colors.muted,
            }}
          >
            {[ticket.customer_name, ticket.equipment_type, ticket.terminal_no, ticket.serial_no]
              .filter(Boolean)
              .join(' · ')}
          </Text>
        </Stack>

        <Stack gap="xs">
          <Group gap="xs" wrap="nowrap">
            <IconClock size={18} color={tokens.colors.muted} aria-hidden="true" />
            <Text
              style={{
                fontSize: tokens.typography['body-lg'].fontSize,
                color: tokens.colors.muted,
                fontFeatureSettings: tokens.typography['data-md'].fontFeature,
              }}
            >
              {ticket.slm_appointment_time
                ? `${t('ktv:list.appointment')}: ${formatVnDateTime(ticket.slm_appointment_time)}`
                : t('ktv:list.noAppointment')}
            </Text>
          </Group>

          <Text
            style={{
              fontSize: tokens.typography['body-lg'].fontSize,
              color: tokens.colors.muted,
              fontFeatureSettings: tokens.typography['data-md'].fontFeature,
            }}
          >
            {`${t('ktv:list.callIn')}: ${formatVnDateTime(ticket.call_in_time)}`}
          </Text>
        </Stack>

        {showCloseReminder ? (
          <Badge
            variant="filled"
            leftSection={<IconPhoneCall size={14} aria-hidden="true" />}
            styles={{
              root: {
                backgroundColor: tokens.colors['warning-soft'],
                color: tokens.colors.warning,
                borderRadius: tokens.rounded.full,
                textTransform: 'none',
                alignSelf: 'flex-start',
              },
            }}
          >
            {t('ktv:list.tmsClosedReminder')}
          </Badge>
        ) : null}

        {nextButton ? (
          <Group
            justify="space-between"
            align="center"
            pt="xs"
            style={{
              borderTop: `${tokens.components.divider.height} solid ${tokens.colors.border}`,
            }}
          >
            <Text
              style={{
                fontSize: tokens.typography['body-lg'].fontSize,
                color: tokens.colors.muted,
              }}
            >
              {t('ktv:list.nextStep')}
            </Text>
            <Group gap="xs" wrap="nowrap">
              <Text
                fw={tokens.typography['title-md'].fontWeight}
                style={{
                  fontSize: tokens.typography['body-lg'].fontSize,
                  color: tokens.colors.primary,
                }}
              >
                {t(`ticket:buttons.${nextButton}`)}
              </Text>
              <IconArrowRight size={18} color={tokens.colors.primary} aria-hidden="true" />
            </Group>
          </Group>
        ) : null}
      </Stack>
    </Card>
  );
}

interface PageSnapshot {
  page: number;
  data: Page<TicketListItem> | undefined;
  dataUpdatedAt: number;
  isFetching: boolean;
  error: Error | null;
}

interface PageSlotProps {
  page: number;
  onSnapshot: (snap: PageSnapshot) => void;
}

function MyTicketsPageSlot({ page, onSnapshot }: PageSlotProps) {
  const { data, dataUpdatedAt, isPending, isFetching, isPaused, error } = useListMyTickets({
    page,
    page_size: PAGE_SIZE,
  });

  useEffect(() => {
    onSnapshot({
      page,
      data,
      dataUpdatedAt,
      isFetching: isPending || isFetching || isPaused,
      error,
    });
  }, [page, data, dataUpdatedAt, isPending, isFetching, isPaused, error, onSnapshot]);

  return null;
}

interface ListState {
  round: number;
  pageCount: number;
  snapshots: Record<number, PageSnapshot>;
  visible: Page<TicketListItem> | null;
}

function receivePage(state: ListState, snap: PageSnapshot): ListState {
  const snapshots = { ...state.snapshots, [snap.page]: snap };
  const next = { ...state, snapshots };
  if (state.round === 0 && !state.visible && snap.data && (snap.isFetching || snap.error)) {
    return { ...next, visible: snap.data };
  }

  // Chỉ thay danh sách khi tất cả các trang của lượt đọc này đều thành công.
  if (!snap.data || Object.keys(snapshots).length < state.pageCount) {
    return next;
  }
  const seen = new Set<number>();
  const items: TicketListItem[] = [];
  let latestTotal = snap.data.total;
  let latestAt = snap.dataUpdatedAt;
  for (let page = 1; page <= state.pageCount; page += 1) {
    const current = snapshots[page];
    if (!current?.data || current.isFetching || current.error) {
      return next;
    }
    if (current.dataUpdatedAt > latestAt) {
      latestAt = current.dataUpdatedAt;
      latestTotal = current.data.total;
    }
    for (const item of current.data.items) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        items.push(item);
      }
    }
  }
  return { ...next, visible: { items, total: latestTotal } };
}

interface MyTicketsListContentProps {
  ruleActor: RuleActor;
}

function MyTicketsListContent({ ruleActor }: MyTicketsListContentProps) {
  const { t } = useTranslation('ktv');
  const [list, setList] = useState<ListState>({
    round: 0,
    pageCount: 1,
    snapshots: {},
    visible: null,
  });
  const { round, pageCount, snapshots, visible } = list;
  const handleSnapshot = useCallback(
    (snap: PageSnapshot) => {
      setList((prev) => (prev.round === round ? receivePage(prev, snap) : prev));
    },
    [round],
  );

  // Đổi key để useListMyTickets tải lại cả các trang cũ khi tải thêm hoặc thử lại.
  const loadPages = (count: number) => {
    setList((prev) => ({ ...prev, round: prev.round + 1, pageCount: count, snapshots: {} }));
  };

  const pages = Object.values(snapshots);
  const anyFetching = pages.length < pageCount || pages.some((page) => page.isFetching);
  const failingSnap = pages.find((page) => !page.isFetching && page.error);
  const latestTotal = visible?.total ?? null;
  const mergedItems = visible?.items ?? [];
  const hasMore = latestTotal !== null && mergedItems.length < latestTotal;

  return (
    <Stack gap="md">
      {Array.from({ length: pageCount }, (_, index) => (
        <MyTicketsPageSlot key={`${round}-${index}`} page={index + 1} onSnapshot={handleSnapshot} />
      ))}

      <Group justify="space-between" align="baseline" wrap="wrap" gap="xs">
        <Title
          order={1}
          style={{
            fontSize: tokens.typography['headline-lg'].fontSize,
            lineHeight: tokens.typography['headline-lg'].lineHeight,
            color: tokens.colors.text,
          }}
        >
          {t('list.title')}
        </Title>
        {latestTotal !== null ? (
          <Text
            style={{
              fontSize: tokens.typography['body-sm'].fontSize,
              color: tokens.colors.muted,
              fontFeatureSettings: tokens.typography['data-md'].fontFeature,
            }}
          >
            {t('list.count', { count: latestTotal })}
          </Text>
        ) : null}
      </Group>

      {failingSnap ? (
        <ErrorState error={failingSnap.error} onRetry={() => loadPages(pageCount)} />
      ) : null}

      {!visible ? (
        failingSnap ? null : (
          <LoadingState rows={4} />
        )
      ) : mergedItems.length === 0 ? (
        <EmptyState message={t('list.empty')} />
      ) : (
        <Stack gap="md">
          {mergedItems.map((ticket) => (
            <TicketJobCard key={ticket.id} ticket={ticket} ruleActor={ruleActor} />
          ))}

          {hasMore ? (
            <Button
              type="button"
              variant="outline"
              fullWidth
              loading={anyFetching}
              className="vpm-touch-control"
              data-testid="ktv-load-more"
              onClick={() => loadPages(failingSnap ? pageCount : pageCount + 1)}
            >
              {t('list.loadMore')}
            </Button>
          ) : null}
        </Stack>
      )}
    </Stack>
  );
}

export function MyTicketsPage() {
  const { me, roles } = useSession();

  const ruleActor: RuleActor = {
    user_id: me?.id ?? -1,
    roles,
    station_ids: me ? (me.stations.all ? 'ALL' : me.stations.ids) : [],
    led_team_engineer_ids: [],
    customer_id: null,
    branch_ids: [],
  };

  return <MyTicketsListContent key={me?.id ?? 0} ruleActor={ruleActor} />;
}
