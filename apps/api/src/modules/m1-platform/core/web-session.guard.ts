import {
  applyDecorators,
  Injectable,
  SetMetadata,
  UseGuards,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { ApiError } from '../../../common/errors.js';
import type { AuthenticatedRequest } from './auth.guard.js';

export const REQUIRE_WEB_SESSION_KEY = 'vpm:requireWebSession';

@Injectable()
export class WebSessionGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!req.user || !req.authSession) {
      throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    }
    if (req.authSession.clientType !== 'WEB') {
      throw new ApiError(403, 'WEB_SESSION_REQUIRED', 'Web session is required for this operation');
    }
    return true;
  }
}

export const RequireWebSession = (): MethodDecorator & ClassDecorator =>
  applyDecorators(SetMetadata(REQUIRE_WEB_SESSION_KEY, true), UseGuards(WebSessionGuard));
