import { Badge, Table } from '@mantine/core';
import type { TicketDetail } from '@vpm/api-client';
import { useTranslation } from 'react-i18next';
import { EmptyState } from '../../../components/EmptyState';
import { tokens } from '../../../theme/tokens.gen';

export interface TicketDetailBlockProps {
  ticket: TicketDetail;
}

export function Parts({ ticket }: TicketDetailBlockProps) {
  const { t } = useTranslation(['coord', 'ticket']);
  const dash = t('ticket:emptyValue');

  if (ticket.parts.length === 0) {
    return <EmptyState message={t('coord:detail.emptyParts')} />;
  }

  return (
    <Table.ScrollContainer minWidth={640}>
      <Table highlightOnHover verticalSpacing="sm">
        <Table.Thead style={{ backgroundColor: tokens.components['table-header'].backgroundColor }}>
          <Table.Tr>
            <Table.Th>{t('coord:detail.partColumns.kind')}</Table.Th>
            <Table.Th>{t('coord:detail.partColumns.code')}</Table.Th>
            <Table.Th>{t('coord:detail.partColumns.description')}</Table.Th>
            <Table.Th>{t('coord:detail.partColumns.serial')}</Table.Th>
            <Table.Th ta="right">{t('coord:detail.partColumns.qty')}</Table.Th>
            <Table.Th>{t('coord:detail.partColumns.module')}</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {ticket.parts.map((part) => (
            <Table.Tr key={part.id}>
              <Table.Td>
                <Badge
                  variant="filled"
                  radius="xl"
                  styles={{
                    root: {
                      backgroundColor:
                        part.kind === 'REPLACE'
                          ? tokens.colors['info-soft']
                          : tokens.colors['warning-soft'],
                      color: part.kind === 'REPLACE' ? tokens.colors.info : tokens.colors.warning,
                      textTransform: 'none',
                    },
                  }}
                >
                  {t(`coord:detail.partKinds.${part.kind}`)}
                </Badge>
              </Table.Td>
              <Table.Td style={{ fontFamily: tokens.typography['code-sm'].fontFamily }}>
                {part.sparepart_code}
              </Table.Td>
              <Table.Td>{part.description}</Table.Td>
              <Table.Td style={{ fontFamily: tokens.typography['code-sm'].fontFamily }}>
                {part.serial_no ?? dash}
              </Table.Td>
              <Table.Td
                ta="right"
                style={{ fontFeatureSettings: tokens.typography['data-md'].fontFeature }}
              >
                {part.qty}
              </Table.Td>
              <Table.Td>{part.module_level ?? dash}</Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  );
}
