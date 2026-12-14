import { SimpleGrid, Stack, Text } from '@mantine/core';
import type { TicketDetail } from '@vpm/api-client';
import { useTranslation } from 'react-i18next';
import { tokens } from '../../../theme/tokens.gen';
import { formatVnDate, formatVnDateTime } from '../format';

export interface TicketDetailBlockProps {
  ticket: TicketDetail;
}

function InfoRow({
  label,
  value,
  mono = false,
  tabular = false,
}: {
  label: string;
  value: string;
  mono?: boolean;
  tabular?: boolean;
}) {
  return (
    <Stack gap={0}>
      <Text size="xs" fw={tokens.typography['label-sm'].fontWeight} c={tokens.colors.muted}>
        {label}
      </Text>
      <Text
        size="sm"
        c={tokens.colors.text}
        style={{
          fontFamily: mono ? tokens.typography['code-sm'].fontFamily : undefined,
          fontFeatureSettings: tabular ? tokens.typography['data-md'].fontFeature : undefined,
        }}
      >
        {value}
      </Text>
    </Stack>
  );
}

export function BasicInfo({ ticket }: TicketDetailBlockProps) {
  const { t } = useTranslation(['coord', 'ticket']);
  const dash = t('ticket:emptyValue');

  const sourceText =
    ticket.email_message_id !== null
      ? `${t(`coord:sources.${ticket.source}`)} (${t('coord:detail.emailRef', { id: ticket.email_message_id })})`
      : t(`coord:sources.${ticket.source}`);

  const faultLevelText =
    ticket.fault_level !== null
      ? t(`coord:detail.faultLevels.${ticket.fault_level}`, {
          defaultValue: String(ticket.fault_level),
        })
      : dash;

  return (
    <Stack gap="md">
      <SimpleGrid cols={{ base: 1, sm: 2, md: 3 }} spacing="md">
        <InfoRow label={t('ticket:fields.reference_no')} value={ticket.reference_no ?? dash} mono />
        <InfoRow label={t('ticket:fields.source')} value={sourceText} />
        <InfoRow
          label={t('ticket:fields.ticket_type')}
          value={t(`coord:ticketTypes.${ticket.ticket_type}`)}
        />
        <InfoRow label={t('ticket:fields.customer_name')} value={ticket.customer_name} />
        <InfoRow label={t('ticket:fields.branch_name')} value={ticket.branch_name} />
        <InfoRow label={t('ticket:fields.branch_address')} value={ticket.branch_address} />
        <InfoRow label={t('ticket:fields.contact_name')} value={ticket.contact_name ?? dash} />
        <InfoRow
          label={t('ticket:fields.contact_phone')}
          value={ticket.contact_phone ?? dash}
          tabular
        />
        <InfoRow label={t('ticket:fields.equipment_type')} value={ticket.equipment_type} />
        <InfoRow label={t('ticket:fields.serial_no')} value={ticket.serial_no} mono />
        <InfoRow label={t('ticket:fields.terminal_no')} value={ticket.terminal_no ?? dash} mono />
        <InfoRow
          label={t('ticket:fields.tower')}
          value={ticket.tower ? t(`coord:towers.${ticket.tower}`) : dash}
        />
        <InfoRow
          label={t('ticket:fields.warranty_end')}
          value={formatVnDate(ticket.warranty_end, dash)}
          tabular
        />
        <InfoRow label={t('ticket:fields.fault_level')} value={faultLevelText} />
        <InfoRow
          label={t('ticket:fields.call_in_time')}
          value={formatVnDateTime(ticket.call_in_time, dash)}
          tabular
        />
        <InfoRow
          label={t('ticket:fields.slm_appointment_time')}
          value={formatVnDateTime(ticket.slm_appointment_time, dash)}
          tabular
        />
        <InfoRow
          label={t('ticket:fields.cit_appointment_time')}
          value={formatVnDateTime(ticket.cit_appointment_time, dash)}
          tabular
        />
      </SimpleGrid>

      <Stack gap={0}>
        <Text size="xs" fw={tokens.typography['label-sm'].fontWeight} c={tokens.colors.muted}>
          {t('ticket:fields.fault_description')}
        </Text>
        <Text size="sm" c={tokens.colors.text}>
          {ticket.fault_description}
        </Text>
      </Stack>
    </Stack>
  );
}
