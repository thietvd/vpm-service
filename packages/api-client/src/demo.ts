import type { MeDto } from '@vpm/shared';
import type { Http } from './http.js';

export function reset(http: Http): Promise<{ user: MeDto }> {
  return http.request<{ user: MeDto }>('POST', '/__mock/reset');
}

export function switchRole(http: Http, username: string): Promise<{ user: MeDto }> {
  return http.request<{ user: MeDto }>('POST', '/__mock/switch-role', {
    body: { username },
  });
}
