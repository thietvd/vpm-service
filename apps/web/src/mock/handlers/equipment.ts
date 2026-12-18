import { listEquipmentQuerySchema } from '@vpm/shared';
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
        const needle = q.serial_no.normalize('NFC').toLowerCase();
        list = list.filter((e) => e.serial_no.normalize('NFC').toLowerCase().includes(needle));
      }
      if (q.terminal_no !== undefined) {
        const needle = q.terminal_no.normalize('NFC').toLowerCase();
        list = list.filter((e) =>
          (e.terminal_no ?? '').normalize('NFC').toLowerCase().includes(needle),
        );
      }
      if (q.equipment_type !== undefined) {
        const target = q.equipment_type.normalize('NFC').toLowerCase();
        list = list.filter((e) => e.equipment_type.normalize('NFC').toLowerCase() === target);
      }
      if (q.equipment_line !== undefined) {
        const target = q.equipment_line.normalize('NFC').toLowerCase();
        list = list.filter(
          (e) =>
            e.equipment_line !== null && e.equipment_line.normalize('NFC').toLowerCase() === target,
        );
      }
      if (q.station_id !== undefined) {
        list = list.filter((e) => e.station_id === q.station_id);
      }
      if (q.customer_id !== undefined) {
        list = list.filter((e) => e.customer_id === q.customer_id);
      }
      if (q.branch_id !== undefined) {
        list = list.filter((e) => e.branch_id === q.branch_id);
      }
      if (q.equipment_status !== undefined) {
        const target = q.equipment_status.normalize('NFC').toLowerCase();
        list = list.filter(
          (e) =>
            e.equipment_status !== null &&
            e.equipment_status.normalize('NFC').toLowerCase() === target,
        );
      }
      if (q.service_status !== undefined) {
        const target = q.service_status.normalize('NFC').toLowerCase();
        list = list.filter(
          (e) =>
            e.service_status !== null && e.service_status.normalize('NFC').toLowerCase() === target,
        );
      }
      if (q.has_modules !== undefined) {
        list = list.filter((e) => (q.has_modules ? e.module_count > 0 : e.module_count === 0));
      }
      if (q.sla_level_id !== undefined) {
        list = list.filter((e) => e.sla_level_id === q.sla_level_id);
      }
      if (q.has_sla !== undefined) {
        list = list.filter((e) => (q.has_sla ? e.sla_level_id !== null : e.sla_level_id === null));
      }
      if (q.contract_no !== undefined) {
        const needle = q.contract_no.normalize('NFC').toLowerCase();
        list = list.filter((e) =>
          (e.contract_no ?? '').normalize('NFC').toLowerCase().includes(needle),
        );
      }

      list.sort((a, b) => a.serial_no.localeCompare(b.serial_no) || a.id - b.id);
      const total = list.length;
      const offset = (q.page - 1) * q.page_size;
      const items = list.slice(offset, offset + q.page_size);

      return HttpResponse.json({ total, items }, { status: 200 });
    }),
  ),
];
