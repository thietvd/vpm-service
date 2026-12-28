import { describe, expect, it } from 'vitest';
import {
  API_ERROR_CODES,
  M5_EMAIL_ERROR_CODES,
  pageQuerySchema,
  type ApiErrorBody,
  type Page,
} from '../src/index.js';

describe('API shared definitions', () => {
  it('defines standard error codes excluding 422 business rule codes', () => {
    expect(API_ERROR_CODES).toEqual([
      'VALIDATION_FAILED',
      'UNAUTHENTICATED',
      'INVALID_CREDENTIALS',
      'ACCOUNT_LOCKED',
      'ACCOUNT_DISABLED',
      'FORBIDDEN',
      'WEB_SESSION_REQUIRED',
      'CSRF_INVALID',
      'PASSWORD_CHANGE_REQUIRED',
      'NOT_FOUND',
      'CONFLICT',
      'STALE_VERSION',
      'PAYLOAD_TOO_LARGE',
      'RATE_LIMITED',
      'INTERNAL_ERROR',
    ]);

    const body: ApiErrorBody = { code: 'NOT_FOUND', message: 'Not found' };
    const page: Page<string> = { total: 1, items: ['a'] };
    expect(body.code).toBe('NOT_FOUND');
    expect(page.total).toBe(1);
  });

  it('keeps the email rule codes out of API_ERROR_CODES', () => {
    expect(M5_EMAIL_ERROR_CODES).toEqual([
      'EMAIL_MODE_NOT_AVAILABLE',
      'EMAIL_SENDER_TAKEN',
      'EMAIL_STATE_NOT_ALLOWED',
      'EMAIL_EQUIPMENT_INVALID',
      'EMAIL_TEMPLATE_OFF',
      'EMAIL_PROCESS_FAILED',
      'EMAIL_SOURCE_UNAVAILABLE',
      'EMAIL_READING_CHANGED',
      'EMAIL_REVIEW_RANGE_TOO_LARGE',
      'JOB_QUEUE_UNAVAILABLE',
    ]);
    const standard: readonly string[] = API_ERROR_CODES;
    expect(M5_EMAIL_ERROR_CODES.some((code) => standard.includes(code))).toBe(false);
  });

  it('defaults pageQuerySchema to page=1 and page_size=50', () => {
    expect(pageQuerySchema.parse({})).toEqual({ page: 1, page_size: 50 });
  });

  it('coerces string query parameters into integers', () => {
    expect(pageQuerySchema.parse({ page: '2', page_size: '200' })).toEqual({
      page: 2,
      page_size: 200,
    });
  });

  it('rejects page_size > 200 and page < 1', () => {
    expect(() => pageQuerySchema.parse({ page_size: '201' })).toThrow();
    expect(() => pageQuerySchema.parse({ page: '0' })).toThrow();
    expect(() => pageQuerySchema.parse({ page: '1.5' })).toThrow();
    expect(() => pageQuerySchema.parse({ page_size: '0' })).toThrow();
  });
});
