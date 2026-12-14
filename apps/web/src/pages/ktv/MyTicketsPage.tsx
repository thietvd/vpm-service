import { Badge, Card, Group, Stack, Text, Title } from '@mantine/core';
import { IconArrowRight, IconClock, IconPhoneCall } from '@tabler/icons-react';
import type { TicketStatus } from '@vpm/shared';
import type { TicketButton } from '@vpm/ticket-rules';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { EmptyState } from '../../components/EmptyState';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { OvertimeBadge } from '../../components/OvertimeBadge';
import { StatusBadge } from '../../components/StatusBadge';
import { useListMyTickets } from '../../queries/tickets';
import { tokens } from '../../theme/tokens.gen';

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

const PRIMARY_BUTTON_BY_STATUS: Partial<Record<TicketStatus, TicketButton>> = {
  ASSIGN: 'RECEIVE',
  RECEIVING: 'SET_OFF',
  STARTOFF: 'ARRIVE',
  ARRIVED: 'START',
  SOLVING: 'COMPLETE',
  SOLVED: 'SUBMIT',
  REJECTED: 'RECOMPLETE',
};

const CALL_BRANCH_STATUSES: ReadonlySet<TicketStatus> = new Set([
  'ASSIGN',
  'RECEIVING',
  'STARTOFF',
]);

export function MyTicketsPage() {
  const { t } = useTranslation(['ktv', 'ticket']);
  const { data, isPending, isError, error, refetch } = useListMyTickets();

  return (
    <Stack gap="md">
      <Group justify="space-between" align="baseline" wrap="wrap" gap="xs">
        <Title
          order={1}
          style={{
            fontSize: tokens.typography['headline-lg'].fontSize,
            lineHeight: tokens.typography['headline-lg'].lineHeight,
            color: tokens.colors.text,
          }}
        >
          {t('ktv:list.title')}
        </Title>
        {data ? (
          <Text
            style={{
              fontSize: tokens.typography['body-sm'].fontSize,
              color: tokens.colors.muted,
              fontFeatureSettings: tokens.typography['data-md'].fontFeature,
            }}
          >
            {t('ktv:list.count', { count: data.total })}
          </Text>
        ) : null}
      </Group>

      {isPending ? (
        <LoadingState rows={4} />
      ) : isError ? (
        <ErrorState
          error={error}
          onRetry={() => {
            void refetch();
          }}
        />
      ) : data.items.length === 0 ? (
        <EmptyState message={t('ktv:list.empty')} />
      ) : (
        <Stack gap="md">
          {data.items.map((ticket) => {
            const nextButton = PRIMARY_BUTTON_BY_STATUS[ticket.status];
            const showCloseReminder =
              ticket.tms_closed_at !== null && CALL_BRANCH_STATUSES.has(ticket.status);

            return (
              <Card
                key={ticket.id}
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
                      fw={tokens.typography['label-md'].fontWeight}
                      style={{
                        fontSize: tokens.typography['body-lg'].fontSize,
                        color: tokens.colors.text,
                      }}
                    >
                      {ticket.branch_name}
                    </Text>
                    <Text
                      style={{
                        fontSize: tokens.typography['body-sm'].fontSize,
                        color: tokens.colors.muted,
                      }}
                    >
                      {[
                        ticket.customer_name,
                        ticket.equipment_type,
                        ticket.terminal_no,
                        ticket.serial_no,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </Text>
                  </Stack>

                  <Group gap="md" wrap="wrap">
                    <Group gap="xs" wrap="nowrap">
                      <IconClock size={16} color={tokens.colors.muted} aria-hidden="true" />
                      <Text
                        style={{
                          fontSize: tokens.typography['body-sm'].fontSize,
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
                        fontSize: tokens.typography['body-sm'].fontSize,
                        color: tokens.colors.muted,
                        fontFeatureSettings: tokens.typography['data-md'].fontFeature,
                      }}
                    >
                      {`${t('ktv:list.callIn')}: ${formatVnDateTime(ticket.call_in_time)}`}
                    </Text>
                  </Group>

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
                          fontSize: tokens.typography['body-sm'].fontSize,
                          color: tokens.colors.muted,
                        }}
                      >
                        {t('ktv:list.nextStep')}
                      </Text>
                      <Group gap="xs" wrap="nowrap">
                        <Text
                          fw={tokens.typography['label-md'].fontWeight}
                          style={{
                            fontSize: tokens.typography['label-md'].fontSize,
                            color: tokens.colors.primary,
                          }}
                        >
                          {t(`ticket:buttons.${nextButton}`)}
                        </Text>
                        <IconArrowRight
                          size={16}
                          color={tokens.colors.primary}
                          aria-hidden="true"
                        />
                      </Group>
                    </Group>
                  ) : null}
                </Stack>
              </Card>
            );
          })}
        </Stack>
      )}
    </Stack>
  );
}
