import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Permission } from '@vpm/shared';
import { ApiError } from '../../../common/errors.js';
import { IS_PUBLIC_KEY, type AuthenticatedRequest } from './auth.guard.js';
import { PermissionService } from './permission.service.js';
import { REQUIRED_PERMISSIONS_KEY } from './require-permission.js';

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

    const required = this.reflector.getAllAndOverride<Permission[] | undefined>(
      REQUIRED_PERMISSIONS_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!required || required.length === 0) {
      return true;
    }

    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!req.user) {
      throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    }

    const userPermissions = await this.permissionService.permissionsOf(req.user.id);
    const hasAny = required.some((code) => userPermissions.includes(code));
    if (!hasAny) {
      throw new ApiError(403, 'FORBIDDEN', 'Insufficient permissions');
    }

    return true;
  }
}
