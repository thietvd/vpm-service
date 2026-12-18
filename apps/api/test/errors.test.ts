import {
  BadRequestException,
  HttpException,
  NotFoundException,
  PayloadTooLargeException,
  type ArgumentsHost,
  type LoggerService,
} from '@nestjs/common';
import { DrizzleQueryError } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ApiExceptionFilter } from '../src/common/error.filter.js';
import { ApiError } from '../src/common/errors.js';
import { AppLogger } from '../src/common/mask-pii.js';
import { ZodValidationPipe } from '../src/common/zod.pipe.js';

function invokeFilter(
  exception: unknown,
  logger?: LoggerService,
): { status: number; body: unknown } {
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

  const filter = new ApiExceptionFilter(logger);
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

  it('masks PII in ApiError message and formats Date + masks PII inside details', () => {
    const res = invokeFilter(
      new ApiError(423, 'X', 'Contact a.b@example.com 0900 000 123', {
        locked_until: new Date('2026-12-12T01:30:00Z'),
        note: 'gọi a.b@example.com',
        nested: [{ at: new Date('2026-12-31T17:00:00Z'), tel: '(024) 0000 0123' }],
      }),
    );
    expect(res.status).toBe(423);
    expect(res.body).toEqual({
      code: 'X',
      message: 'Contact [email] [phone]',
      details: {
        locked_until: '2026-12-12T08:30:00+07:00',
        note: 'gọi [email]',
        nested: [{ at: '2027-01-01T00:00:00+07:00', tel: '[phone]' }],
      },
    });
  });

  it('serializes invalid Date in ApiError details as null without throwing', () => {
    const res = invokeFilter(new ApiError(423, 'X', 'm', { locked_until: new Date(NaN) }));
    expect(res.status).toBe(423);
    expect(res.body).toEqual({
      code: 'X',
      message: 'm',
      details: { locked_until: null },
    });
  });

  it('converts unknown errors to 500 INTERNAL_ERROR without stack trace and strips SQL params and cause message from log', () => {
    const lines: string[] = [];
    const logger = new AppLogger('FilterTest', {
      write: (line) => {
        lines.push(line);
      },
    });
    const cause = Object.assign(
      new Error('invalid input syntax for type integer: "s3cr3t-token"'),
      { code: '22P02', constraint: 'audit_log_source_check' },
    );
    const queryErr = new DrizzleQueryError(
      'SELECT * FROM "user" WHERE id = $1',
      ['s3cr3t-token'],
      cause,
    );

    const res = invokeFilter(queryErr, logger);
    expect(res.status).toBe(500);
    const bodyObj = res.body as Record<string, unknown> | null;
    expect(
      bodyObj !== null &&
        typeof bodyObj === 'object' &&
        Object.keys(bodyObj).length === 2 &&
        bodyObj['code'] === 'INTERNAL_ERROR' &&
        bodyObj['message'] === 'Internal server error',
    ).toBe(true);
    expect(bodyObj !== null && typeof bodyObj === 'object' && 'stack' in bodyObj).toBe(false);

    const logged = lines.join('\n');
    expect(logged.includes('s3cr3t-token')).toBe(false);
    expect(logged.includes('params:')).toBe(false);
    expect(logged.includes('invalid input syntax')).toBe(false);
    expect(logged.includes('SELECT * FROM "user" WHERE id = $1')).toBe(true);
    expect(logged.includes('22P02')).toBe(true);
    expect(logged.includes('audit_log_source_check')).toBe(true);
  });

  it('maps Nest HttpExceptions and body-parser errors to fixed safe messages', () => {
    expect(invokeFilter(new NotFoundException('Not found'))).toEqual({
      status: 404,
      body: { code: 'NOT_FOUND', message: 'Not found' },
    });
    expect(invokeFilter(new BadRequestException('Bad input'))).toEqual({
      status: 400,
      body: { code: 'VALIDATION_FAILED', message: 'Bad input' },
    });
    expect(invokeFilter(new PayloadTooLargeException('Too big'))).toEqual({
      status: 413,
      body: { code: 'PAYLOAD_TOO_LARGE', message: 'Too big' },
    });

    const parseCause = Object.assign(new SyntaxError('Unexpected token a in {"password": abc'), {
      status: 400,
      type: 'entity.parse.failed',
    });
    const parseRes = invokeFilter(
      new BadRequestException(parseCause.message, { cause: parseCause }),
    );
    expect(parseRes).toEqual({
      status: 400,
      body: { code: 'VALIDATION_FAILED', message: 'Malformed JSON body' },
    });

    const largeCause = Object.assign(new Error('request entity too large'), {
      status: 413,
      statusCode: 413,
      type: 'entity.too.large',
    });
    const largeRes = invokeFilter(
      new HttpException(largeCause.message, 413, { cause: largeCause }),
    );
    expect(largeRes).toEqual({
      status: 413,
      body: { code: 'PAYLOAD_TOO_LARGE', message: 'Payload too large' },
    });
  });

  it('validates input via ZodValidationPipe and produces VALIDATION_FAILED with sanitized issues', () => {
    const schema = z.strictObject({
      email: z.string().refine((v) => v.length > 50, {
        message: 'rejected a.b@example.com',
      }),
    });
    const pipe = new ZodValidationPipe(schema);

    const validEmail = `${'a'.repeat(45)}@example.com`;
    expect(pipe.transform({ email: validEmail })).toEqual({ email: validEmail });

    let caught: unknown;
    try {
      pipe.transform({ email: 'a.b@example.com', extra: 1 });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ApiError);
    const res = invokeFilter(caught);
    expect(res.status).toBe(400);
    const serialized = JSON.stringify(res.body);
    expect(serialized.includes('a.b@example.com')).toBe(false);
    const body = res.body as { code: string; details?: { issues?: unknown[] } };
    expect(body.code).toBe('VALIDATION_FAILED');
    expect(Array.isArray(body.details?.issues)).toBe(true);
    expect(body.details?.issues?.length).toBeGreaterThan(0);
  });

  it('does not echo unrecognized key names in VALIDATION_FAILED details', () => {
    const schema = z.strictObject({ username: z.string() });
    const pipe = new ZodValidationPipe(schema);
    const hugeUnknownKey = `unknown_${'k'.repeat(500)}`;

    let caught: unknown;
    try {
      pipe.transform({ username: 'alice', [hugeUnknownKey]: 1 });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ApiError);
    const res = invokeFilter(caught);
    expect(res.status).toBe(400);
    const serialized = JSON.stringify(res.body);
    expect(serialized.includes(hugeUnknownKey)).toBe(false);
    const bodyObj = res.body as {
      code?: unknown;
      details?: { issues?: unknown };
    } | null;
    const issues = bodyObj?.details?.issues;
    const firstIssue = Array.isArray(issues) ? (issues[0] as Record<string, unknown>) : undefined;
    expect(
      bodyObj?.code === 'VALIDATION_FAILED' &&
        Array.isArray(issues) &&
        issues.length === 1 &&
        firstIssue?.['code'] === 'unrecognized_keys' &&
        firstIssue?.['unrecognized_key_count'] === 1,
    ).toBe(true);
  });

  it('does not leak partial email or phone straddling the 2000-char truncation point in 404 NotFoundException', () => {
    const prefix = 'Cannot GET /api/v1/';
    const urlWithEmail = `${prefix}${'a'.repeat(2000 - prefix.length - 10)}/user.test@example.com/tail`;
    const resEmail = invokeFilter(new NotFoundException(urlWithEmail));
    expect(resEmail.status).toBe(404);
    const bodyEmail = resEmail.body as { code: string; message: string };
    expect(bodyEmail.code).toBe('NOT_FOUND');
    expect(bodyEmail.message.endsWith('…[truncated]')).toBe(true);
    expect(bodyEmail.message.includes('user.test')).toBe(false);
    expect(bodyEmail.message.includes('example')).toBe(false);
    expect(bodyEmail.message.includes('@')).toBe(false);

    const urlWithPhone = `${prefix}${'a'.repeat(2000 - prefix.length - 6)}/0900001234/tail`;
    const resPhone = invokeFilter(new NotFoundException(urlWithPhone));
    expect(resPhone.status).toBe(404);
    const bodyPhone = resPhone.body as { code: string; message: string };
    expect(bodyPhone.code).toBe('NOT_FOUND');
    expect(bodyPhone.message.endsWith('…[truncated]')).toBe(true);
    expect(bodyPhone.message.includes('0900')).toBe(false);
    expect(bodyPhone.message.includes('9000')).toBe(false);
    expect(bodyPhone.message.includes('0000')).toBe(false);
    expect(bodyPhone.message.includes('1234')).toBe(false);
  });
});
