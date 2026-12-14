import { Divider, SimpleGrid, Stack, Text } from '@mantine/core';
import type { TicketDetail } from '@vpm/api-client';
import { useTranslation } from 'react-i18next';
import { EmptyState } from '../../../components/EmptyState';
import { tokens } from '../../../theme/tokens.gen';
import { formatVnDateTime } from '../format';

export interface TicketDetailBlockProps {
  ticket: TicketDetail;
}

const TIMESTAMP_KEYS = [
  'assigned_at',
  'receiving_time',
  'setoff_time',
  'arrive_time',
  'start_time',
  'completion_time',
  'submitted_at',
  'approved_at',
] as const;

export function Processing({ ticket }: TicketDetailBlockProps) {
  const { t } = useTranslation(['coord', 'ticket']);
  const dash = t('ticket:emptyValue');

  const hasAnyData =
    ticket.engineer_name !== null ||
    ticket.problem_description !== null ||
    ticket.service_details !== null ||
    ticket.fault_cause !== null ||
    ticket.solution_status !== null ||
    TIMESTAMP_KEYS.some((k) => ticket[k] !== null);

  if (!hasAnyData) {
    return <EmptyState message={t('coord:detail.emptyProcessing')} />;
  }

  return (
    <Stack gap="md">
      <SimpleGrid cols={{ base: 1, sm: 2, md: 3 }} spacing="md">
        <Stack gap={0}>
          <Text size="xs" fw={tokens.typography['label-sm'].fontWeight} c={tokens.colors.muted}>
            {t('ticket:fields.engineer_name')}
          </Text>
          <Text size="sm" fw={tokens.typography['label-md'].fontWeight} c={tokens.colors.text}>
            {ticket.engineer_name ?? dash}
          </Text>
        </Stack>

        <Stack gap={0}>
          <Text size="xs" fw={tokens.typography['label-sm'].fontWeight} c={tokens.colors.muted}>
            {t('ticket:fields.fault_cause')}
          </Text>
          <Text size="sm" c={tokens.colors.text}>
            {ticket.fault_cause ? t(`ticket:faultCauses.${ticket.fault_cause}`) : dash}
          </Text>
        </Stack>

        <Stack gap={0}>
          <Text size="xs" fw={tokens.typography['label-sm'].fontWeight} c={tokens.colors.muted}>
            {t('ticket:fields.solution_status')}
          </Text>
          <Text size="sm" c={tokens.colors.text}>
            {ticket.solution_status ? t(`ticket:solutionStatuses.${ticket.solution_status}`) : dash}
          </Text>
        </Stack>
      </SimpleGrid>

      <Divider color={tokens.colors.border} />

      <SimpleGrid cols={{ base: 2, sm: 4 }} spacing="md">
        {TIMESTAMP_KEYS.map((key) => (
          <Stack key={key} gap={0}>
            <Text size="xs" fw={tokens.typography['label-sm'].fontWeight} c={tokens.colors.muted}>
              {t(`coord:detail.timestamps.${key}`)}
            </Text>
            <Text
              size="sm"
              c={tokens.colors.text}
              style={{ fontFeatureSettings: tokens.typography['data-md'].fontFeature }}
            >
              {formatVnDateTime(ticket[key], dash)}
            </Text>
          </Stack>
        ))}
      </SimpleGrid>

      <Divider color={tokens.colors.border} />

      <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
        <Stack gap={0}>
          <Text size="xs" fw={tokens.typography['label-sm'].fontWeight} c={tokens.colors.muted}>
            {t('ticket:fields.problem_description')}
          </Text>
          <Text size="sm" c={tokens.colors.text}>
            {ticket.problem_description ?? dash}
          </Text>
        </Stack>

        <Stack gap={0}>
          <Text size="xs" fw={tokens.typography['label-sm'].fontWeight} c={tokens.colors.muted}>
            {t('ticket:fields.service_details')}
          </Text>
          <Text size="sm" c={tokens.colors.text}>
            {ticket.service_details ?? dash}
          </Text>
        </Stack>
      </SimpleGrid>
    </Stack>
  );
}
