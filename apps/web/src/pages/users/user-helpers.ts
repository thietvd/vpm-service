import type { RoleDto } from '@vpm/shared';
import type { TFunction } from 'i18next';

export { formatTeamDateTime as formatUserDateTime } from '../teams/team-helpers';

export const USERS_PAGE_SIZE = 50;

/** Khai cột của cả hai bảng, vì lần lưu tùy chọn sẽ bỏ mọi cột không khai ở đây. */
export const AD01_COLUMNS = [
  'users.username',
  'users.roles',
  'users.stations',
  'users.team',
  'users.locked',
  'users.last_login_at',
  'users.updated_at',
  'roles.code',
  'roles.permissions',
  'roles.updated_at',
] as const;

export const USER_COLUMNS = [
  'username',
  'roles',
  'stations',
  'team',
  'locked',
  'last_login_at',
  'updated_at',
] as const;

export type UserColumn = (typeof USER_COLUMNS)[number];

export function buildAd01Filters(
  roles: readonly RoleDto[] | undefined,
  canManageRoles: boolean,
): Record<string, 'boolean' | readonly string[]> {
  if (!canManageRoles) {
    return { locked: 'boolean' };
  }
  return { locked: 'boolean', role: (roles ?? []).map((role) => role.code) };
}

export function roleDisplayName(role: RoleDto, language: string): string {
  return language.toLowerCase().startsWith('en') ? role.name_en : role.name_vi;
}

/** Không có danh sách vai trò (thiếu quyền, đang tải) thì dùng nhãn sẵn có của năm vai trò gốc. */
export function roleCodeLabel(
  t: TFunction,
  code: string,
  roles: readonly RoleDto[] | undefined,
  language: string,
): string {
  const role = roles?.find((item) => item.code === code);
  if (role) {
    return roleDisplayName(role, language);
  }
  return t(`common:account.roleLabels.${code}`, { defaultValue: code });
}

export function missingPermissionText(t: TFunction, permission: string): string {
  return t('common:missingPermission', { permission: t(`users:permissions.${permission}`) });
}
