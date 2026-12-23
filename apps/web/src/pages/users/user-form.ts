import {
  createUserSchema,
  updateUserSchema,
  type CreateUserInput,
  type RoleDto,
  type UpdateUserInput,
  type UserDto,
  type UserLocale,
} from '@vpm/shared';

const ADMIN_ROLE = 'ADMIN';
const SIGNER_ROLE = 'CUSTOMER_SIGNER';

export interface UserDraft {
  username: string;
  full_name: string;
  email: string;
  phone: string;
  locale: UserLocale;
  roleCodes: string[];
  allStations: boolean;
  stationIds: number[];
  teamId: number | null;
  customerId: number | null;
  branchIds: number[];
  locked: boolean;
}

export type UserFormField =
  | 'username'
  | 'full_name'
  | 'email'
  | 'phone'
  | 'locale'
  | 'role_codes'
  | 'all_stations'
  | 'station_ids'
  | 'team_id'
  | 'customer_id'
  | 'branch_ids'
  | 'locked';

const USER_FORM_FIELDS: ReadonlySet<string> = new Set<UserFormField>([
  'username',
  'full_name',
  'email',
  'phone',
  'locale',
  'role_codes',
  'all_stations',
  'station_ids',
  'team_id',
  'customer_id',
  'branch_ids',
  'locked',
]);

export const USER_ERROR_CODE_TO_FIELD: Record<string, UserFormField> = {
  ADMIN_REQUIRES_ALL_STATIONS: 'all_stations',
  ROLE_NOT_FOUND: 'role_codes',
  SIGNER_ROLE_EXCLUSIVE: 'role_codes',
  TEAM_LEAD_NOT_ELIGIBLE: 'role_codes',
  SIGNER_CUSTOMER_REQUIRED: 'customer_id',
  CUSTOMER_NOT_FOUND: 'customer_id',
  BRANCH_NOT_OF_CUSTOMER: 'branch_ids',
  SIGNER_NO_STATIONS: 'station_ids',
  TEAM_LEAD_OUT_OF_SCOPE: 'station_ids',
  TEAM_MEMBER_OUT_OF_SCOPE: 'team_id',
};

export function emptyUserDraft(): UserDraft {
  return {
    username: '',
    full_name: '',
    email: '',
    phone: '',
    locale: 'vi',
    roleCodes: [],
    allStations: false,
    stationIds: [],
    teamId: null,
    customerId: null,
    branchIds: [],
    locked: false,
  };
}

export function draftFromUser(user: UserDto): UserDraft {
  return {
    username: user.username,
    full_name: user.full_name,
    email: user.email ?? '',
    phone: user.phone ?? '',
    locale: user.locale,
    roleCodes: [...user.roles],
    allStations: user.all_stations,
    stationIds: [...user.station_ids],
    teamId: user.team_id,
    customerId: user.customer_id,
    branchIds: [...(user.branch_ids ?? [])],
    locked: user.locked,
  };
}

export function isSignerDraft(draft: UserDraft): boolean {
  return draft.roleCodes.includes(SIGNER_ROLE);
}

export function effectiveAllStations(draft: UserDraft): boolean {
  if (isSignerDraft(draft)) {
    return false;
  }
  return draft.roleCodes.includes(ADMIN_ROLE) || draft.allStations;
}

export function changeCustomer(draft: UserDraft, customerId: number | null): UserDraft {
  if (customerId === draft.customerId) {
    return draft;
  }
  return { ...draft, customerId, branchIds: [] };
}

function textOrNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function sameIdSet<T extends string | number>(a: readonly T[], b: readonly T[]): boolean {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every((id) => right.has(id));
}

function commonInput(draft: UserDraft) {
  const signer = isSignerDraft(draft);
  return {
    full_name: draft.full_name.trim(),
    email: textOrNull(draft.email),
    phone: textOrNull(draft.phone),
    locale: draft.locale,
    role_codes: [...draft.roleCodes],
    station_ids: signer ? [] : [...draft.stationIds],
    all_stations: effectiveAllStations(draft),
    customer_id: signer ? draft.customerId : null,
  };
}

export function buildCreateInput(draft: UserDraft): CreateUserInput {
  const input: CreateUserInput = { username: draft.username.trim(), ...commonInput(draft) };
  if (isSignerDraft(draft)) {
    input.branch_ids = [...draft.branchIds];
  } else if (draft.teamId !== null) {
    input.team_id = draft.teamId;
  }
  return input;
}

/**
 * PUT thay toàn bộ. Chỉ `team_id` và `branch_ids` được bỏ khóa để máy chủ giữ nguyên.
 * `base` là bản gốc của nháp: lấy phiên bản từ cache sẽ ghi đè lần sửa của người khác.
 */
export function buildUpdateInput(draft: UserDraft, base: UserDto): UpdateUserInput {
  const input: UpdateUserInput = {
    ...commonInput(draft),
    locked: draft.locked,
    base_version: base.version,
  };
  const signer = isSignerDraft(draft);
  const teamId = signer ? null : draft.teamId;
  if (teamId !== base.team_id) {
    input.team_id = teamId;
  }
  if (
    signer &&
    (draft.customerId !== base.customer_id || !sameIdSet(draft.branchIds, base.branch_ids ?? []))
  ) {
    input.branch_ids = [...draft.branchIds];
  }
  return input;
}

/**
 * Hai bản của cùng một người có giống nhau ở mọi trường mà PUT ghi đè không.
 * Lần đăng nhập và giờ cập nhật không tính, vì đăng nhập không phải là xung đột.
 */
export function sameEditableUser(a: UserDto, b: UserDto): boolean {
  return (
    a.id === b.id &&
    a.full_name === b.full_name &&
    a.email === b.email &&
    a.phone === b.phone &&
    a.locale === b.locale &&
    a.locked === b.locked &&
    a.all_stations === b.all_stations &&
    a.team_id === b.team_id &&
    a.customer_id === b.customer_id &&
    sameIdSet(a.roles, b.roles) &&
    sameIdSet(a.station_ids, b.station_ids) &&
    sameIdSet(a.branch_ids ?? [], b.branch_ids ?? [])
  );
}

function schemaErrorKey(field: UserFormField, code: string): string {
  if (field === 'email') {
    return 'users:users.form.errors.emailInvalid';
  }
  if (field === 'phone') {
    // Schema số điện thoại chỉ có một giới hạn là độ dài.
    return 'users:users.form.errors.tooLong';
  }
  if (field === 'station_ids' && code === 'custom') {
    return 'users:users.form.errors.stationsRequired';
  }
  if (code === 'too_small') {
    return 'users:users.form.errors.required';
  }
  if (code === 'too_big') {
    return 'users:users.form.errors.tooLong';
  }
  return 'users:users.form.errors.invalid';
}

export function validateUserDraft(
  draft: UserDraft,
  opts: { mode: 'create' | 'edit'; canManageRoles: boolean; base?: UserDto },
): Partial<Record<UserFormField, string>> {
  const errors: Partial<Record<UserFormField, string>> = {};
  const signer = isSignerDraft(draft);

  if (opts.canManageRoles && draft.roleCodes.length === 0) {
    errors.role_codes = 'users:users.form.errors.rolesRequired';
  }
  if (signer && draft.roleCodes.length > 1) {
    errors.role_codes = 'errors:SIGNER_ROLE_EXCLUSIVE';
  }
  if (signer && draft.customerId === null) {
    errors.customer_id = 'errors:SIGNER_CUSTOMER_REQUIRED';
  }

  let parsed;
  if (opts.mode === 'create') {
    parsed = createUserSchema.safeParse(buildCreateInput(draft));
  } else {
    if (opts.base === undefined) {
      throw new Error('validateUserDraft: edit mode requires base');
    }
    parsed = updateUserSchema.safeParse(buildUpdateInput(draft, opts.base));
  }
  for (const issue of parsed.error?.issues ?? []) {
    const field = issue.path[0];
    if (typeof field === 'string' && USER_FORM_FIELDS.has(field)) {
      const known = field as UserFormField;
      errors[known] ??= schemaErrorKey(known, issue.code);
    }
  }
  return errors;
}

export interface CallerAccess {
  roles: readonly string[];
  permissions: readonly string[];
  allStations: boolean;
}

export type RoleLock =
  | { kind: 'missing_permission'; permission: 'customer.view' | 'team.view' }
  | { kind: 'not_assignable' };

/** Khóa trước để người dùng không gặp 403. Máy chủ vẫn là nơi quyết định. */
export function roleLock(
  role: RoleDto,
  base: UserDto | null,
  caller: CallerAccess,
): RoleLock | null {
  const isSignerRole = role.code === SIGNER_ROLE;

  if (isSignerRole && !caller.permissions.includes('customer.view')) {
    return { kind: 'missing_permission', permission: 'customer.view' };
  }
  if (
    isSignerRole &&
    base !== null &&
    !base.roles.includes(SIGNER_ROLE) &&
    base.team_id !== null &&
    !caller.permissions.includes('team.view') &&
    !caller.permissions.includes('team.manage')
  ) {
    return { kind: 'missing_permission', permission: 'team.view' };
  }
  if (base?.roles.includes(role.code) || caller.roles.includes(ADMIN_ROLE)) {
    return null;
  }
  if (role.code === ADMIN_ROLE) {
    return { kind: 'not_assignable' };
  }
  if (isSignerRole && !caller.allStations) {
    return { kind: 'not_assignable' };
  }
  if (role.permissions.some((permission) => !caller.permissions.includes(permission))) {
    return { kind: 'not_assignable' };
  }
  return null;
}
