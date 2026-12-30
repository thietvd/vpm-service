import type { ApiErrorCode, M1AuthErrorCode } from '@vpm/shared';
import type request from 'supertest';
import { expect } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';

export const UNIFIED_LOGIN_ERROR_MESSAGE = 'Invalid username or password';

/**
 * Checks the error code (and `details.reason`) of a response that could carry a session cookie,
 * CSRF token or password if the server is wrong. A failure prints only the expected code.
 */
export function expectSafeErrorCode(
  body: unknown,
  code: ApiErrorCode | M1AuthErrorCode,
  reason?: string,
): void {
  const rec = body as { code?: unknown; details?: { reason?: unknown } | null } | null;
  expectSafe(rec?.code === code, `response must carry error code ${code} (body withheld)`);
  if (reason !== undefined) {
    expectSafe(
      rec?.details?.reason === reason,
      `${code} response must carry the expected details.reason (body withheld)`,
    );
  }
}

/** True only for the exact body `{ code, message }`, with no other field. */
export function isExactErrorBody(body: unknown, code: ApiErrorCode, message: string): boolean {
  if (body === null || typeof body !== 'object') {
    return false;
  }
  const rec = body as Record<string, unknown>;
  return Object.keys(rec).length === 2 && rec['code'] === code && rec['message'] === message;
}

export function expectUnifiedInvalidCredentials(res: request.Response): void {
  expect(res.status).toBe(401);
  expectSafe(
    isExactErrorBody(res.body, 'INVALID_CREDENTIALS', UNIFIED_LOGIN_ERROR_MESSAGE),
    'login failure must return exactly the unified INVALID_CREDENTIALS body (body withheld)',
  );
}

/** `toMatchObject` on a response body. A failure prints only `fixedMessage`, never the body. */
export function expectSafeMatch(actual: unknown, shape: object, fixedMessage: string): void {
  try {
    expect(actual).toMatchObject(shape);
  } catch {
    throw new Error(fixedMessage);
  }
}
