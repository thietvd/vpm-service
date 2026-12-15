import { useQuery } from '@tanstack/react-query';
import { listTicketReports, type TicketReportQuery, type TicketReportRow } from '@vpm/api-client';
import type { Page } from '@vpm/shared';
import { http } from '../api/http';
import { useSession } from '../session/useSession';

export function useListTicketReports(query?: TicketReportQuery, enabled = true) {
  const { me } = useSession();
  const userId = me?.id ?? null;
  return useQuery<Page<TicketReportRow>>({
    queryKey: ['reports', 'listTicketReports', userId, query ?? null],
    queryFn: ({ signal }) => listTicketReports(http, query, signal),
    enabled: enabled && userId !== null,
  });
}
