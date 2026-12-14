import { listEquipmentQuerySchema } from '@vpm/api-client';
import { http, HttpResponse } from 'msw';
import { errorResponse, parseQueryObject, requireSession, withMockErrorHandling } from './request';
import { hasPermission, inStationScope } from './scope';

export const equipmentHandlers = [
  http.get(
    '*/api/v1/equipment',
    withMockErrorHandling(({ request }) => {
      const auth = requireSession(request, { checkCsrf: false });
      if (!auth.ok) {
        return auth.response;
      }
      const { account, db } = auth.ctx;
      if (!hasPermission(account, 'equipment.view')) {
        return errorResponse(403, 'FORBIDDEN', 'Insufficient permissions');
      }

      const url = new URL(request.url);
      const parsed = parseQueryObject(
        Object.fromEntries(url.searchParams.entries()),
        listEquipmentQuerySchema,
      );
      if (!parsed.ok) {
        return parsed.response;
      }

      const q = parsed.data;
      let list = db.equipment.filter((e) => inStationScope(account, e.station_id));

      if (q.serial_no !== undefined) {
        const needle = q.serial_no.toLowerCase();
        list = list.filter((e) => e.serial_no.toLowerCase().includes(needle));
      }
      if (q.terminal_no !== undefined) {
        const needle = q.terminal_no.toLowerCase();
        list = list.filter((e) => (e.terminal_no ?? '').toLowerCase().includes(needle));
      }
      if (q.customer_id !== undefined) {
        list = list.filter((e) => e.customer_id === q.customer_id);
      }
      if (q.station_id !== undefined) {
        list = list.filter((e) => e.station_id === q.station_id);
      }

      list.sort((a, b) => a.serial_no.localeCompare(b.serial_no));
      const total = list.length;
      const offset = (q.page - 1) * q.page_size;
      const items = list.slice(offset, offset + q.page_size);

      return HttpResponse.json({ total, items }, { status: 200 });
    }),
  ),
];
