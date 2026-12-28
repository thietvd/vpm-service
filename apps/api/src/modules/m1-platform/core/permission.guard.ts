import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiError } from '../../../common/errors.js';
import { IS_PUBLIC_KEY, type AuthenticatedRequest } from './auth.guard.js';
import { PermissionService } from './permission.service.js';
import { declaredAccess } from './require-permission.js';

@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly permissionService: PermissionService,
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
    if (!req.user) {
      throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    }

    const access = declaredAccess(context.getHandler(), context.getClass());
    if (access === 'LOGIN') {
      return true;
    }
    // A route that declares nothing is refused, also for ADMIN: somebody forgot to declare it.
    if (access !== 'NONE') {
      const userPermissions = await this.permissionService.permissionsOf(req.user.id);
      if (access.some((code) => userPermissions.includes(code))) {
        return true;
      }
    }
    throw new ApiError(403, 'FORBIDDEN', 'Insufficient permissions');
  }
}
