import type { MeDto } from '@vpm/shared';
import type { Http } from './http.js';

export interface SimulateEmailResponse {
  email_id: number;
  ticket_id: number;
  ticket_no: string;
}

export function reset(http: Http): Promise<{ user: MeDto }> {
  return http.request<{ user: MeDto }>('POST', '/__mock/reset');
}

export function switchRole(http: Http, username: string): Promise<{ user: MeDto }> {
  return http.request<{ user: MeDto }>('POST', '/__mock/switch-role', {
    body: { username },
  });
}

export function simulateEmail(http: Http): Promise<SimulateEmailResponse> {
  return http.request<SimulateEmailResponse>('POST', '/__mock/emails/simulate');
}
