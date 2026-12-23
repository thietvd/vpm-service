import {
  createRoleSchema,
  PERMISSIONS,
  type CreateRoleInput,
  type Permission,
  type RoleDto,
  type UpdateRoleInput,
} from '@vpm/shared';

export const ADMIN_ROLE_CODE = 'ADMIN';
export const SIGNER_ROLE_CODE = 'CUSTOMER_SIGNER';

export interface RoleDraft {
  code: string;
  name_vi: string;
  name_en: string;
  permissions: Permission[];
}

export type RoleFormField = 'code' | 'name_vi' | 'name_en';

const ROLE_FORM_FIELDS: ReadonlySet<string> = new Set<RoleFormField>([
  'code',
  'name_vi',
  'name_en',
]);

export function emptyRoleDraft(): RoleDraft {
  return { code: '', name_vi: '', name_en: '', permissions: [] };
}

export function draftFromRole(role: RoleDto): RoleDraft {
  return {
    code: role.code,
    name_vi: role.name_vi,
    name_en: role.name_en,
    permissions: [...role.permissions],
  };
}

/** Quyền vai trò đang có thì được giữ hoặc bỏ, dù người gọi không có quyền đó. */
export function isPermissionLocked(
  permission: Permission,
  base: RoleDto | null,
  callerPermissions: readonly string[],
): boolean {
  return (
    !callerPermissions.includes(permission) && !(base?.permissions.includes(permission) ?? false)
  );
}

function inCanonicalOrder(permissions: readonly Permission[]): Permission[] {
  return PERMISSIONS.filter((permission) => permissions.includes(permission));
}

export function buildRoleCreateInput(draft: RoleDraft): CreateRoleInput {
  return {
    code: draft.code,
    name_vi: draft.name_vi.trim(),
    name_en: draft.name_en.trim(),
    permissions: inCanonicalOrder(draft.permissions),
  };
}

export function buildRoleUpdateInput(draft: RoleDraft, base: RoleDto): UpdateRoleInput {
  return {
    name_vi: draft.name_vi.trim(),
    name_en: draft.name_en.trim(),
    permissions: base.code === SIGNER_ROLE_CODE ? [] : inCanonicalOrder(draft.permissions),
    base_version: base.version,
  };
}

function schemaErrorKey(field: RoleFormField, code: string): string {
  if (field === 'code') {
    return 'users:roles.form.errors.code';
  }
  return code === 'too_big'
    ? 'users:users.form.errors.tooLong'
    : 'users:users.form.errors.required';
}

/** Giá trị trả về là khóa i18n. Sửa thì không kiểm mã, vì mã không đổi và không được gửi. */
export function validateRoleDraft(
  draft: RoleDraft,
  mode: 'create' | 'edit',
): Partial<Record<RoleFormField, string>> {
  const errors: Partial<Record<RoleFormField, string>> = {};
  const parsed = createRoleSchema.safeParse(buildRoleCreateInput(draft));
  for (const issue of parsed.error?.issues ?? []) {
    const field = issue.path[0];
    if (typeof field !== 'string' || !ROLE_FORM_FIELDS.has(field)) {
      continue;
    }
    const known = field as RoleFormField;
    if (known === 'code' && mode === 'edit') {
      continue;
    }
    errors[known] ??= schemaErrorKey(known, issue.code);
  }
  return errors;
}
