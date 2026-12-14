import type { Page } from '@vpm/shared';
import type { Http, QueryValue } from '../http.js';
import type { TicketReportQuery, TicketReportRow } from '../tam/report.js';

export function listTicketReports(
  http: Http,
  query?: TicketReportQuery,
  signal?: AbortSignal,
): Promise<Page<TicketReportRow>> {
  const q: Record<string, QueryValue> | undefined = query
    ? {
        call_in_from: query.call_in_from,
        call_in_to: query.call_in_to,
        station_id: query.station_id,
        page: query.page,
        page_size: query.page_size,
      }
    : undefined;
  return http.request<Page<TicketReportRow>>('GET', '/reports/tickets', {
    ...(q ? { query: q } : {}),
    ...(signal ? { signal } : {}),
  });
}
