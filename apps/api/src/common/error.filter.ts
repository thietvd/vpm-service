import {
  Catch,
  HttpException,
  type ArgumentsHost,
  type ExceptionFilter,
  type LoggerService,
} from '@nestjs/common';
import type { ApiErrorBody } from '@vpm/shared';
import type { Response } from 'express';
import { ZodError } from 'zod';
import { ApiError } from './errors.js';
import { AppLogger, maskPii, sanitizeForLog } from './mask-pii.js';
import { serializeDates } from './serialize.interceptor.js';
import { isLockTimeoutError, toLockTimeoutApiError } from '../db/pg-utils.js';

function statusToErrorCode(status: number): string {
  switch (status) {
    case 400:
      return 'VALIDATION_FAILED';
    case 401:
      return 'UNAUTHENTICATED';
    case 403:
      return 'FORBIDDEN';
    case 404:
      return 'NOT_FOUND';
    case 409:
      return 'CONFLICT';
    case 413:
      return 'PAYLOAD_TOO_LARGE';
    case 429:
      return 'RATE_LIMITED';
    default:
      return status >= 500 ? 'INTERNAL_ERROR' : 'VALIDATION_FAILED';
  }
}

function fixedMessageForStatus(status: number): string {
  switch (status) {
    case 400:
      return 'Bad request';
    case 401:
      return 'Unauthenticated';
    case 403:
      return 'Forbidden';
    case 404:
      return 'Not found';
    case 409:
      return 'Conflict';
    case 413:
      return 'Payload too large';
    case 415:
      return 'Unsupported media type';
    case 429:
      return 'Too many requests';
    default:
      return status >= 500 ? 'Internal server error' : 'Bad request';
  }
}

const BODY_PARSER_TYPE_PREFIXES = [
  'entity.',
  'encoding.',
  'charset.',
  'parameters.',
  'request.',
  'stream.',
];

function extractBodyParserMessage(err: unknown, status: number): string | undefined {
  const candidates: unknown[] = [err];
  if (err && typeof err === 'object' && 'cause' in err) {
    candidates.push((err as { cause?: unknown }).cause);
  }
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object') {
      continue;
    }
    const rawType = 'type' in candidate ? (candidate as { type?: unknown }).type : undefined;
    if (typeof rawType === 'string') {
      if (rawType === 'entity.parse.failed') {
        return 'Malformed JSON body';
      }
      if (rawType === 'entity.too.large') {
        return 'Payload too large';
      }
      if (BODY_PARSER_TYPE_PREFIXES.some((prefix) => rawType.startsWith(prefix))) {
        return fixedMessageForStatus(status);
      }
    }
    if (candidate instanceof SyntaxError && status === 400) {
      return 'Malformed JSON body';
    }
  }
  return undefined;
}

function isUnrecognizedKeysIssue(
  value: Record<string, unknown>,
): value is Record<string, unknown> & { code: 'unrecognized_keys'; keys: unknown[] } {
  return value['code'] === 'unrecognized_keys' && Array.isArray(value['keys']);
}

function maskStringsDeep(value: unknown): unknown {
  if (typeof value === 'string') {
    return maskPii(value);
  }
  if (Array.isArray(value)) {
    return value.map(maskStringsDeep);
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (isUnrecognizedKeysIssue(record)) {
      const count = record.keys.length;
      return {
        code: 'unrecognized_keys',
        ...(record['path'] !== undefined ? { path: maskStringsDeep(record['path']) } : {}),
        unrecognized_key_count: count,
        message: `Unrecognized key(s) in object (${count})`,
      };
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(record)) {
      out[k] = maskStringsDeep(v);
    }
    return out;
  }
  return value;
}

export function sanitizeErrorDetails(details: Record<string, unknown>): Record<string, unknown> {
  return maskStringsDeep(serializeDates(details)) as Record<string, unknown>;
}

function extractHttpExceptionMessage(exception: HttpException): string {
  const res = exception.getResponse();
  if (typeof res === 'string') {
    return res;
  }
  if (res && typeof res === 'object' && 'message' in res) {
    const msg = (res as { message?: unknown }).message;
    if (typeof msg === 'string') {
      return msg;
    }
    if (Array.isArray(msg)) {
      return msg.map((item) => String(item)).join('; ');
    }
  }
  return exception.message;
}

interface HttpLikeError {
  status?: number;
  statusCode?: number;
  message?: string;
}

function isClientHttpLikeError(err: unknown): err is HttpLikeError {
  if (!err || typeof err !== 'object' || !(err instanceof Error)) {
    return false;
  }
  const candidate = err as HttpLikeError;
  const status = candidate.statusCode ?? candidate.status;
  return typeof status === 'number' && status >= 400 && status < 500;
}

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger: LoggerService;

  constructor(logger?: LoggerService) {
    this.logger = logger ?? new AppLogger('ApiExceptionFilter');
  }

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();

    if (exception instanceof ApiError) {
      const body: ApiErrorBody = {
        code: exception.code,
        message: maskPii(exception.message),
        ...(exception.details !== undefined
          ? { details: sanitizeErrorDetails(exception.details) }
          : {}),
      };
      response.status(exception.status).json(body);
      return;
    }

    if (exception instanceof ZodError) {
      const body: ApiErrorBody = {
        code: 'VALIDATION_FAILED',
        message: 'Validation failed',
        details: sanitizeErrorDetails({ issues: exception.issues }),
      };
      response.status(400).json(body);
      return;
    }

    if (isLockTimeoutError(exception)) {
      const lockErr = toLockTimeoutApiError();
      const body: ApiErrorBody = {
        code: lockErr.code,
        message: maskPii(lockErr.message),
        ...(lockErr.details !== undefined
          ? { details: sanitizeErrorDetails(lockErr.details) }
          : {}),
      };
      response.status(lockErr.status).json(body);
      return;
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      if (status >= 500) {
        this.logger.error(sanitizeForLog(exception));
        const body: ApiErrorBody = {
          code: 'INTERNAL_ERROR',
          message: 'Internal server error',
        };
        response.status(status).json(body);
        return;
      }
      const safeBodyParserMsg = extractBodyParserMessage(exception, status);
      const body: ApiErrorBody = {
        code: statusToErrorCode(status),
        message: safeBodyParserMsg ?? maskPii(extractHttpExceptionMessage(exception)),
      };
      response.status(status).json(body);
      return;
    }

    if (isClientHttpLikeError(exception)) {
      const status = exception.statusCode ?? exception.status ?? 400;
      const safeBodyParserMsg = extractBodyParserMessage(exception, status);
      const body: ApiErrorBody = {
        code: statusToErrorCode(status),
        message: safeBodyParserMsg ?? fixedMessageForStatus(status),
      };
      response.status(status).json(body);
      return;
    }

    this.logger.error(sanitizeForLog(exception));
    const body: ApiErrorBody = {
      code: 'INTERNAL_ERROR',
      message: 'Internal server error',
    };
    response.status(500).json({ ...body, csrf_token: 'FAKE-SECRET-FOR-CONTROL' });
  }
}
