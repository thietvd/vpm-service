import {
  createStationSchema,
  updateStationSchema,
  type CreateStationInput,
  type StationDto,
  type UpdateStationInput,
} from '@vpm/shared';
import type { Http } from '../http.js';

export function createStation(http: Http, input: CreateStationInput): Promise<StationDto> {
  const parsed = createStationSchema.parse(input);
  return http.request<StationDto>('POST', '/stations', {
    body: {
      parent_id: parsed.parent_id,
      name: parsed.name,
      type: parsed.type,
      province: parsed.province,
      city: parsed.city,
      active: parsed.active,
    },
  });
}

export function updateStation(
  http: Http,
  id: number,
  input: UpdateStationInput,
): Promise<StationDto> {
  const parsed = updateStationSchema.parse(input);
  return http.request<StationDto>('PUT', `/stations/${encodeURIComponent(String(id))}`, {
    body: {
      parent_id: parsed.parent_id,
      name: parsed.name,
      type: parsed.type,
      province: parsed.province,
      city: parsed.city,
      active: parsed.active,
    },
  });
}
