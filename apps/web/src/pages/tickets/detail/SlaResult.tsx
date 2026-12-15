import { Stack, Text } from '@mantine/core';
import type { TicketDetail } from '@vpm/api-client';
import { useTranslation } from 'react-i18next';
import { EmptyState } from '../../../components/EmptyState';
import { tokens } from '../../../theme/tokens.gen';
import { formatVnDateTime } from '../format';

export interface TicketDetailBlockProps {
  ticket: TicketDetail;
}

export function SlaResult({ ticket }: TicketDetailBlockProps) {
  const { t } = useTranslation(['coord', 'ticket']);
  const dash = t('ticket:emptyValue');

  return (
    <Stack gap="sm">
      {ticket.due_at ? (
        <Stack gap={0}>
          <Text size="xs" fw={tokens.typography['label-sm'].fontWeight} c={tokens.colors.muted}>
            {t('ticket:fields.due_at')}
          </Text>
          <Text
            size="sm"
            fw={tokens.typography['label-md'].fontWeight}
            c={ticket.is_overtime ? tokens.colors['overtime-text'] : tokens.colors.text}
            style={{ fontFeatureSettings: tokens.typography['data-md'].fontFeature }}
          >
            {formatVnDateTime(ticket.due_at, dash)}
          </Text>
        </Stack>
      ) : null}

      {ticket.sla === null ? <EmptyState message={t('coord:detail.emptySla')} /> : null}
    </Stack>
  );
}
