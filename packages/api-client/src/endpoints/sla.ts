import type { SlaLevelDto } from '@vpm/shared';
import type { Http } from '../http.js';

export function listSlaLevels(http: Http, signal?: AbortSignal): Promise<SlaLevelDto[]> {
  return http.request<SlaLevelDto[]>('GET', '/sla/levels', signal ? { signal } : undefined);
}
