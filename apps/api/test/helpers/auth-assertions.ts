import type request from 'supertest';
import { expect } from 'vitest';

export const UNIFIED_LOGIN_ERROR_MESSAGE = 'Invalid username or password';

export function expectUnifiedInvalidCredentials(res: request.Response): void {
  expect(res.status).toBe(401);
  const body = res.body as Record<string, unknown>;
  expect(body['code']).toBe('INVALID_CREDENTIALS');
  expect(body['message']).toBe(UNIFIED_LOGIN_ERROR_MESSAGE);
  expect('details' in body).toBe(false);
  expect(Object.keys(body).sort()).toEqual(['code', 'message']);
}
