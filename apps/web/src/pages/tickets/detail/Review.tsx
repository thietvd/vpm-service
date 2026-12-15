import { SimpleGrid, Stack, Text } from '@mantine/core';
import type { TicketDetail } from '@vpm/api-client';
import { useTranslation } from 'react-i18next';
import { EmptyState } from '../../../components/EmptyState';
import { tokens } from '../../../theme/tokens.gen';

export interface TicketDetailBlockProps {
  ticket: TicketDetail;
}

export function Review({ ticket }: TicketDetailBlockProps) {
  const { t } = useTranslation(['coord', 'ticket']);
  const dash = t('ticket:emptyValue');

  if (
    ticket.satisfaction === null &&
    ticket.customer_review_comment === null &&
    ticket.review_comment === null
  ) {
    return <EmptyState message={t('coord:detail.emptyReview')} />;
  }

  return (
    <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="md">
      <Stack gap={0}>
        <Text size="xs" fw={tokens.typography['label-sm'].fontWeight} c={tokens.colors.muted}>
          {t('ticket:fields.satisfaction')}
        </Text>
        <Text size="sm" fw={tokens.typography['label-md'].fontWeight} c={tokens.colors.text}>
          {ticket.satisfaction !== null
            ? t(`coord:satisfactionLabels.${ticket.satisfaction}`, {
                defaultValue: String(ticket.satisfaction),
              })
            : dash}
        </Text>
      </Stack>

      <Stack gap={0}>
        <Text size="xs" fw={tokens.typography['label-sm'].fontWeight} c={tokens.colors.muted}>
          {t('ticket:fields.customer_review_comment')}
        </Text>
        <Text size="sm" c={tokens.colors.text}>
          {ticket.customer_review_comment ?? dash}
        </Text>
      </Stack>

      <Stack gap={0}>
        <Text size="xs" fw={tokens.typography['label-sm'].fontWeight} c={tokens.colors.muted}>
          {t('ticket:fields.review_comment')}
        </Text>
        <Text size="sm" c={tokens.colors.text}>
          {ticket.review_comment ?? dash}
        </Text>
      </Stack>
    </SimpleGrid>
  );
}
