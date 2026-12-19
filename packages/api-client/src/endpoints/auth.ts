import type { ChangePasswordInput, LoginInput, MeDto } from '@vpm/shared';
import type { Http } from '../http.js';

export function login(http: Http, input: LoginInput): Promise<{ user: MeDto }> {
  return http.request<{ user: MeDto }>('POST', '/auth/login', {
    body: input,
    authProbe: true,
  });
}

export function logout(http: Http): Promise<void> {
  return http.request<void>('POST', '/auth/logout', {
    authProbe: true,
  });
}

export function changePassword(http: Http, input: ChangePasswordInput): Promise<void> {
  return http.request<void>('POST', '/auth/password', {
    body: input,
  });
}
