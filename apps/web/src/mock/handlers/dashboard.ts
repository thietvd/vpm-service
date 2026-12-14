import { WIDGET_NAMES, type WidgetItem, type WidgetName, type WidgetResult } from '@vpm/api-client';
import { TICKET_STATUSES, TICKET_TYPE } from '@vpm/shared';
import { OPEN_STATUSES } from '@vpm/ticket-rules';
import { http, HttpResponse } from 'msw';
import { filterTickets, vn30DayBounds, vnDayBounds } from '../db/selectors';
import { errorResponse, requireSession, withMockErrorHandling } from './request';
import { canReadTicket, hasAnyRole, inStationScope } from './scope';

const WIDGET_NAME_SET: ReadonlySet<string> = new Set(WIDGET_NAMES);

export const dashboardHandlers = [
  http.get(
    '*/api/v1/dashboard/widgets/:name',
    withMockErrorHandling(({ request, params }) => {
      const auth = requireSession(request, { checkCsrf: false });
      if (!auth.ok) {
        return auth.response;
      }
      const { account, db } = auth.ctx;
      if (!hasAnyRole(account, ['ADMIN', 'COORD'])) {
        return errorResponse(
          403,
          'FORBIDDEN',
          'Only coordinators or admins can view dashboard widgets',
        );
      }

      const rawName = typeof params['name'] === 'string' ? params['name'] : '';
      if (!WIDGET_NAME_SET.has(rawName)) {
        return errorResponse(404, 'NOT_FOUND', 'Dashboard widget not found');
      }
      const name = rawName as WidgetName;

      const now = new Date();
      const scopedTickets = db.tickets.filter((t) => canReadTicket(db, t, account));
      const scopedEmails = db.emails.filter((e) => inStationScope(account, e.station_id));
      const scopedStations = db.stations
        .filter((s) => inStationScope(account, s.id))
        .sort((a, b) => a.id - b.id);

      let items: WidgetItem[] = [];

      if (name === 'today') {
        const bounds = vnDayBounds(now);
        const openArr = [...OPEN_STATUSES];
        const successCount = filterTickets(
          scopedTickets,
          { status: ['SUCCESS'], call_in_from: bounds.from, call_in_to: bounds.to },
          now,
        ).length;
        const openOnTimeCount = filterTickets(
          scopedTickets,
          {
            status: openArr,
            overtime: false,
            call_in_from: bounds.from,
            call_in_to: bounds.to,
          },
          now,
        ).length;
        const openOverdueCount = filterTickets(
          scopedTickets,
          {
            status: openArr,
            overtime: true,
            call_in_from: bounds.from,
            call_in_to: bounds.to,
          },
          now,
        ).length;

        items = [
          {
            key: 'SUCCESS',
            label: null,
            count: successCount,
            target: {
              path: '/ticket',
              query: {
                status: ['SUCCESS'],
                call_in_from: bounds.from,
                call_in_to: bounds.to,
              },
            },
          },
          {
            key: 'OPEN_ON_TIME',
            label: null,
            count: openOnTimeCount,
            target: {
              path: '/ticket',
              query: {
                status: openArr,
                overtime: 'false',
                call_in_from: bounds.from,
                call_in_to: bounds.to,
              },
            },
          },
          {
            key: 'OPEN_OVERDUE',
            label: null,
            count: openOverdueCount,
            target: {
              path: '/ticket',
              query: {
                status: openArr,
                overtime: 'true',
                call_in_from: bounds.from,
                call_in_to: bounds.to,
              },
            },
          },
        ];
      } else if (name === 'todo') {
        const newCount = filterTickets(scopedTickets, { status: ['NEW'] }, now).length;
        const approvalCount = filterTickets(scopedTickets, { status: ['APPROVAL'] }, now).length;
        const overdueCount = filterTickets(scopedTickets, { overtime: true }, now).length;

        items = [
          {
            key: 'NEW',
            label: null,
            count: newCount,
            target: { path: '/ticket', query: { status: ['NEW'] } },
          },
          {
            key: 'APPROVAL',
            label: null,
            count: approvalCount,
            target: { path: '/ticket', query: { status: ['APPROVAL'] } },
          },
          {
            key: 'OVERDUE',
            label: null,
            count: overdueCount,
            target: { path: '/ticket', query: { overtime: 'true' } },
          },
        ];
      } else if (name === 'by_station_status') {
        for (const station of scopedStations) {
          for (const status of TICKET_STATUSES) {
            const count = filterTickets(
              scopedTickets,
              { station_id: station.id, status: [status] },
              now,
            ).length;
            items.push({
              key: status,
              label: station.name,
              count,
              target: {
                path: '/ticket',
                query: {
                  station_id: String(station.id),
                  status: [status],
                },
              },
            });
          }
        }
      } else if (name === 'email_queue') {
        const queueStates = ['HANG_DOI_TAY', 'CHO_XAC_NHAN'] as const;
        items = queueStates.map((st) => ({
          key: st,
          label: null,
          count: scopedEmails.filter((e) => e.state === st).length,
          target: {
            path: '/hop-thu',
            query: { state: st },
          },
        }));
      } else if (name === 'top_faulty_equipment') {
        const bounds = vn30DayBounds(now);
        const cmTickets = filterTickets(
          scopedTickets,
          {
            ticket_type: TICKET_TYPE.CORRECTIVE,
            call_in_from: bounds.from,
            call_in_to: bounds.to,
          },
          now,
        );

        const counts = new Map<number, { count: number; serial_no: string }>();
        for (const t of cmTickets) {
          const entry = counts.get(t.equipment_id);
          if (entry) {
            entry.count += 1;
          } else {
            counts.set(t.equipment_id, { count: 1, serial_no: t.serial_no });
          }
        }

        items = Array.from(counts.entries())
          .sort((a, b) => (b[1].count !== a[1].count ? b[1].count - a[1].count : a[0] - b[0]))
          .slice(0, 5)
          .map(([eqId, info]) => ({
            key: String(eqId),
            label: info.serial_no,
            count: info.count,
            target: {
              path: '/ticket',
              query: {
                equipment_id: String(eqId),
                ticket_type: String(TICKET_TYPE.CORRECTIVE),
                call_in_from: bounds.from,
                call_in_to: bounds.to,
              },
            },
          }));
      }

      const result: WidgetResult = { name, items };
      return HttpResponse.json(result, { status: 200 });
    }),
  ),
];
