import {
  Injectable,
  SetMetadata,
  type CanActivate,
  type CustomDecorator,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { ApiError } from '../../../common/errors.js';
import type { AuthenticatedUser, AuthSessionContext } from '../../../common/request-context.js';
import { SESSION_COOKIE_NAME, SessionService } from './session.service.js';

export const IS_PUBLIC_KEY = 'vpm:isPublic';
export const Public = (): CustomDecorator<string> => SetMetadata(IS_PUBLIC_KEY, true);

export const ALLOW_PASSWORD_CHANGE_KEY = 'vpm:allowPasswordChange';
export const AllowWhenPasswordChangeRequired = (): CustomDecorator<string> =>
  SetMetadata(ALLOW_PASSWORD_CHANGE_KEY, true);

export type AuthenticatedRequest = Request & {
  user?: AuthenticatedUser;
  authSession?: AuthSessionContext;
};

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly sessionService: SessionService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const cookies = req.cookies as Record<string, unknown> | undefined;
    const rawToken = cookies?.[SESSION_COOKIE_NAME];
    if (typeof rawToken !== 'string' || rawToken.length === 0) {
      throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    }

    const isBackgroundGet =
      req.method === 'GET' && req.headers['x-vpm-background'] === '1';
    const session = await this.sessionService.validate(
      rawToken,
      isBackgroundGet ? { touch: false } : undefined,
    );
    if (!session) {
      throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    }

    req.user = {
      id: session.userId,
      sessionId: session.sessionId,
    };
    req.authSession = session;
    return true;
  }
}

@Injectable()
export class MustChangePasswordGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (req.authSession?.mustChangePassword === true) {
      const allowed = this.reflector.getAllAndOverride<boolean>(ALLOW_PASSWORD_CHANGE_KEY, [
        context.getHandler(),
        context.getClass(),
      ]);
      if (!allowed) {
        throw new ApiError(
          403,
          'PASSWORD_CHANGE_REQUIRED',
          'Password change required before accessing this resource',
        );
      }
    }

    return true;
  }
}
