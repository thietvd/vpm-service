import type { EquipmentListItemDto, ListEquipmentQuery, Page } from '@vpm/shared';
import type { Http, QueryValue } from '../http.js';

export function listEquipment(
  http: Http,
  query?: Partial<ListEquipmentQuery>,
  signal?: AbortSignal,
): Promise<Page<EquipmentListItemDto>> {
  const q: Record<string, QueryValue> | undefined = query
    ? {
        serial_no: query.serial_no,
        terminal_no: query.terminal_no,
        equipment_type: query.equipment_type,
        equipment_line: query.equipment_line,
        station_id: query.station_id,
        customer_id: query.customer_id,
        branch_id: query.branch_id,
        equipment_status: query.equipment_status,
        service_status: query.service_status,
        has_modules: query.has_modules,
        sla_level_id: query.sla_level_id,
        has_sla: query.has_sla,
        contract_no: query.contract_no,
        page: query.page,
        page_size: query.page_size,
      }
    : undefined;
  return http.request<Page<EquipmentListItemDto>>('GET', '/equipment', {
    ...(q ? { query: q } : {}),
    ...(signal ? { signal } : {}),
  });
}
