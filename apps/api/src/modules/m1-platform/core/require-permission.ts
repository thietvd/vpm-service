import { SetMetadata, type CustomDecorator } from '@nestjs/common';
import type { Permission } from '@vpm/shared';

export const REQUIRED_PERMISSIONS_KEY = 'vpm:requiredPermissions';

export const RequirePermission = (...codes: Permission[]): CustomDecorator<string> =>
  SetMetadata(REQUIRED_PERMISSIONS_KEY, codes);

export const ALLOW_ANY_USER_KEY = 'vpm:allowAnyUser';

/** Any signed-in user. Without this, `@RequirePermission` or `@Public`, the guard refuses the call. */
export const AllowAnyUser = (): CustomDecorator<string> => SetMetadata(ALLOW_ANY_USER_KEY, true);

/**
 * What a route asks of a signed-in user: one of these permissions, `LOGIN` for nothing more, or
 * `NONE` when it declares nothing and must be refused.
 *
 * The method wins: when it has `@RequirePermission` or `@AllowAnyUser`, the class is not read. Do not
 * read the two keys apart from each other (`getAllAndOverride`), that mixes the levels. On one level
 * `@RequirePermission` wins, also when it is empty.
 */
export function declaredAccess(
  handler: object,
  controller: object,
): readonly Permission[] | 'LOGIN' | 'NONE' {
  for (const level of [handler, controller]) {
    const anyOf = Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, level) as Permission[] | undefined;
    if (anyOf !== undefined) return anyOf.length > 0 ? anyOf : 'NONE';
    if (Reflect.getMetadata(ALLOW_ANY_USER_KEY, level) === true) return 'LOGIN';
  }
  return 'NONE';
}
