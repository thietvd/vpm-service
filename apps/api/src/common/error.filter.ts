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
import { AppLogger, maskPii } from './mask-pii.js';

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
        ...(exception.details !== undefined ? { details: exception.details } : {}),
      };
      response.status(exception.status).json(body);
      return;
    }

    if (exception instanceof ZodError) {
      const body: ApiErrorBody = {
        code: 'VALIDATION_FAILED',
        message: 'Validation failed',
        details: {
          issues: exception.issues.map((issue) => ({
            ...issue,
            message: maskPii(issue.message),
          })),
        },
      };
      response.status(400).json(body);
      return;
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      if (status >= 500) {
        this.logger.error(exception);
        const body: ApiErrorBody = {
          code: 'INTERNAL_ERROR',
          message: 'Internal server error',
        };
        response.status(status).json(body);
        return;
      }
      const body: ApiErrorBody = {
        code: statusToErrorCode(status),
        message: maskPii(extractHttpExceptionMessage(exception)),
      };
      response.status(status).json(body);
      return;
    }

    if (isClientHttpLikeError(exception)) {
      const status = exception.statusCode ?? exception.status ?? 400;
      const body: ApiErrorBody = {
        code: statusToErrorCode(status),
        message: maskPii(exception.message ?? 'Bad request'),
      };
      response.status(status).json(body);
      return;
    }

    this.logger.error(exception);
    const body: ApiErrorBody = {
      code: 'INTERNAL_ERROR',
      message: 'Internal server error',
    };
    response.status(500).json(body);
  }
}
