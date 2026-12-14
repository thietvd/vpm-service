import type { TicketDetail } from '@vpm/api-client';
import { useTranslation } from 'react-i18next';
import { EmptyState } from '../../../components/EmptyState';

export interface TicketDetailBlockProps {
  ticket: TicketDetail;
}

export function Pauses({ ticket }: TicketDetailBlockProps) {
  const { t } = useTranslation('coord');

  if (ticket.pauses.length === 0) {
    return <EmptyState message={t('detail.emptyPauses')} />;
  }

  return null;
}
