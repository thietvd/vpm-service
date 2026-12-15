import { SetMetadata, type CustomDecorator } from '@nestjs/common';
import type { Permission } from '@vpm/shared';

export const REQUIRED_PERMISSIONS_KEY = 'vpm:requiredPermissions';

export const RequirePermission = (...codes: Permission[]): CustomDecorator<string> =>
  SetMetadata(REQUIRED_PERMISSIONS_KEY, codes);
