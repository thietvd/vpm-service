import { timingSafeEqual } from 'node:crypto';
import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { ApiError } from '../../../common/errors.js';
import { ENV, type Env } from '../../../config/env.js';
import { IS_PUBLIC_KEY, type AuthenticatedRequest } from './auth.guard.js';

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function isWriteMethod(method: string): boolean {
  return WRITE_METHODS.has(method.toUpperCase());
}

export function assertValidOrigin(req: Request, env: Env): void {
  if (!isWriteMethod(req.method)) {
    return;
  }
  const rawOrigin = req.headers.origin;
  if (rawOrigin === undefined) {
    return;
  }
  if (typeof rawOrigin !== 'string' || env.appOrigin === undefined || rawOrigin !== env.appOrigin) {
    throw new ApiError(403, 'CSRF_INVALID', 'Invalid request origin');
  }
}

function safeTokenEquals(provided: string, expected: string): boolean {
  const bufA = Buffer.from(provided, 'utf8');
  const bufB = Buffer.from(expected, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

/**
 * Step (1) of K4: checks `Origin` header on all write requests (`POST/PUT/PATCH/DELETE`),
 * including `@Public()` endpoints such as `POST /auth/login`, before session authentication.
 */
@Injectable()
export class OriginCsrfGuard implements CanActivate {
  constructor(@Inject(ENV) private readonly env: Env) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    assertValidOrigin(req, this.env);
    return true;
  }
}

/**
 * Step (3) of K4: checks `X-CSRF-Token` header on write requests for non-`@Public()` routes
 * against the authenticated session's `csrf_token`.
 */
@Injectable()
export class CsrfGuard implements CanActivate {
  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly reflector: Reflector,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    assertValidOrigin(req, this.env);

    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic || !isWriteMethod(req.method)) {
      return true;
    }

    const rawHeader = req.headers['x-csrf-token'];
    if (typeof rawHeader !== 'string' || rawHeader.length === 0) {
      throw new ApiError(403, 'CSRF_INVALID', 'Invalid or missing CSRF token');
    }

    const expectedToken = req.authSession?.csrfToken;
    if (!expectedToken || !safeTokenEquals(rawHeader, expectedToken)) {
      throw new ApiError(403, 'CSRF_INVALID', 'Invalid or missing CSRF token');
    }

    return true;
  }
}
