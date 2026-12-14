import { ticketReportQuerySchema } from '@vpm/api-client';
import { http, HttpResponse } from 'msw';
import { filterTickets, sortTicketsDesc, toTicketReportRow } from '../db/selectors';
import { errorResponse, parseQueryObject, requireSession, withMockErrorHandling } from './request';
import { canReadTicket, hasAnyRole } from './scope';

export const reportHandlers = [
  http.get(
    '*/api/v1/reports/tickets',
    withMockErrorHandling(({ request }) => {
      const auth = requireSession(request, { checkCsrf: false });
      if (!auth.ok) {
        return auth.response;
      }
      const { account, db } = auth.ctx;
      if (!hasAnyRole(account, ['ADMIN', 'COORD'])) {
        return errorResponse(
          403,
          'FORBIDDEN',
          'Only coordinators or admins can view ticket reports',
        );
      }

      const url = new URL(request.url);
      const parsed = parseQueryObject(
        Object.fromEntries(url.searchParams.entries()),
        ticketReportQuerySchema,
      );
      if (!parsed.ok) {
        return parsed.response;
      }

      const now = new Date();
      const q = parsed.data;
      const scoped = db.tickets.filter((t) => canReadTicket(db, t, account));
      const filtered = filterTickets(scoped, q, now).sort(sortTicketsDesc);
      const total = filtered.length;
      const offset = (q.page - 1) * q.page_size;
      const items = filtered
        .slice(offset, offset + q.page_size)
        .map((t) => toTicketReportRow(t, now));

      return HttpResponse.json({ total, items }, { status: 200 });
    }),
  ),
];
