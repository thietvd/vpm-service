import { Badge, Group, Stack, Text } from '@mantine/core';
import type { TicketDetail } from '@vpm/api-client';
import { useTranslation } from 'react-i18next';
import { OvertimeBadge } from '../../../components/OvertimeBadge';
import { StatusBadge } from '../../../components/StatusBadge';
import { tokens } from '../../../theme/tokens.gen';
import { formatVnDateTime } from '../format';

export interface TicketDetailBlockProps {
  ticket: TicketDetail;
}

export function Header({ ticket }: TicketDetailBlockProps) {
  const { t } = useTranslation(['coord', 'ticket']);

  return (
    <Stack gap="sm" data-testid="ticket-detail-header">
      <Group gap="sm" align="center" wrap="wrap">
        <Text
          fz={tokens.typography['headline-md'].fontSize}
          fw={tokens.typography['headline-md'].fontWeight}
          c={tokens.colors.text}
          style={{ fontFeatureSettings: tokens.typography['data-md'].fontFeature }}
        >
          {ticket.ticket_no}
        </Text>
        <StatusBadge status={ticket.status} />
        <OvertimeBadge is_overtime={ticket.is_overtime} />
        {ticket.tms_closed_at ? (
          <Badge
            variant="light"
            radius="xl"
            styles={{
              root: {
                backgroundColor: tokens.colors['warning-soft'],
                color: tokens.colors.warning,
                textTransform: 'none',
              },
            }}
          >
            {t('coord:detail.tmsClosed', {
              time: formatVnDateTime(ticket.tms_closed_at, t('ticket:emptyValue')),
            })}
          </Badge>
        ) : null}
      </Group>

      <Group gap="lg" wrap="wrap">
        <Text size="sm" c={tokens.colors.muted}>
          {t('coord:detail.signatureStage')}
          {': '}
          <Text span c={tokens.colors.text} fw={tokens.typography['label-md'].fontWeight}>
            {t(`coord:signatureStages.${ticket.signature_stage}`)}
          </Text>
        </Text>
        <Text size="sm" c={tokens.colors.muted}>
          {t('coord:detail.submissionNo', { count: ticket.submission_no })}
        </Text>
      </Group>
    </Stack>
  );
}
