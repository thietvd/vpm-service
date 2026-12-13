import {
  BadRequestException,
  NotFoundException,
  PayloadTooLargeException,
  type ArgumentsHost,
} from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ApiExceptionFilter } from '../src/common/error.filter.js';
import { ApiError } from '../src/common/errors.js';
import { ZodValidationPipe } from '../src/common/zod.pipe.js';

function invokeFilter(exception: unknown): { status: number; body: unknown } {
  let capturedStatus = 0;
  let capturedBody: unknown;
  const response = {
    status(code: number) {
      capturedStatus = code;
      return this;
    },
    json(body: unknown) {
      capturedBody = body;
      return this;
    },
  };
  const host = {
    switchToHttp: () => ({
      getResponse: () => response,
      getRequest: () => ({ method: 'GET', url: '/api/v1/test' }),
    }),
  } as unknown as ArgumentsHost;

  const filter = new ApiExceptionFilter();
  filter.catch(exception, host);
  return { status: capturedStatus, body: capturedBody };
}

describe('ApiExceptionFilter and ZodValidationPipe', () => {
  it('formats ApiError with status, code, message and details', () => {
    const res = invokeFilter(
      new ApiError(422, 'STATION_CYCLE', 'Station cannot be its own ancestor', { station_id: 5 }),
    );
    expect(res.status).toBe(422);
    expect(res.body).toEqual({
      code: 'STATION_CYCLE',
      message: 'Station cannot be its own ancestor',
      details: { station_id: 5 },
    });
  });

  it('masks PII in ApiError message', () => {
    const res = invokeFilter(
      new ApiError(400, 'VALIDATION_FAILED', 'Invalid contact a.b@example.com 0900 000 123'),
    );
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      code: 'VALIDATION_FAILED',
      message: 'Invalid contact [email] [phone]',
    });
  });

  it('converts unknown errors to 500 INTERNAL_ERROR without stack trace', () => {
    const res = invokeFilter(new Error('sensitive boom a.b@example.com'));
    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'Internal server error',
    });
    expect(res.body).not.toHaveProperty('stack');
  });

  it('maps Nest HttpExceptions to standard error codes', () => {
    expect(invokeFilter(new NotFoundException('Not found'))).toEqual({
      status: 404,
      body: { code: 'NOT_FOUND', message: 'Not found' },
    });
    expect(invokeFilter(new BadRequestException('Bad JSON'))).toEqual({
      status: 400,
      body: { code: 'VALIDATION_FAILED', message: 'Bad JSON' },
    });
    expect(invokeFilter(new PayloadTooLargeException('Too big'))).toEqual({
      status: 413,
      body: { code: 'PAYLOAD_TOO_LARGE', message: 'Too big' },
    });
  });

  it('validates input via ZodValidationPipe and produces VALIDATION_FAILED with issues', () => {
    const schema = z.strictObject({ name: z.string().min(1) });
    const pipe = new ZodValidationPipe(schema);

    expect(pipe.transform({ name: 'HN' })).toEqual({ name: 'HN' });

    let caught: unknown;
    try {
      pipe.transform({ name: '', extra: 1 });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ApiError);
    const res = invokeFilter(caught);
    expect(res.status).toBe(400);
    const body = res.body as { code: string; details?: { issues?: unknown[] } };
    expect(body.code).toBe('VALIDATION_FAILED');
    expect(Array.isArray(body.details?.issues)).toBe(true);
    expect(body.details?.issues?.length).toBeGreaterThan(0);
  });
});
