import type { Page } from '@vpm/shared';
import type { Http, QueryValue } from '../http.js';
import type { EquipmentItem, ListEquipmentQuery } from '../tam/equipment.js';

export function listEquipment(
  http: Http,
  query?: ListEquipmentQuery,
  signal?: AbortSignal,
): Promise<Page<EquipmentItem>> {
  const q: Record<string, QueryValue> | undefined = query
    ? {
        serial_no: query.serial_no,
        terminal_no: query.terminal_no,
        customer_id: query.customer_id,
        station_id: query.station_id,
        page: query.page,
        page_size: query.page_size,
      }
    : undefined;
  return http.request<Page<EquipmentItem>>('GET', '/equipment', {
    ...(q ? { query: q } : {}),
    ...(signal ? { signal } : {}),
  });
}
