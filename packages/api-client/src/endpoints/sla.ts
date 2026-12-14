import type { Http } from '../http.js';
import type { SlaLevelItem } from '../tam/sla.js';

export function listSlaLevels(http: Http, signal?: AbortSignal): Promise<SlaLevelItem[]> {
  return http.request<SlaLevelItem[]>('GET', '/sla/levels', signal ? { signal } : undefined);
}
