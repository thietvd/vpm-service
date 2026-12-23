import type { CreateUserInput, RoleDto, UpdateUserInput, UserDto } from '@vpm/shared';
import { describe, it } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import {
  buildCreateInput,
  buildUpdateInput,
  changeCustomer,
  draftFromUser,
  effectiveAllStations,
  emptyUserDraft,
  isSignerDraft,
  roleLock,
  USER_ERROR_CODE_TO_FIELD,
  validateUserDraft,
  type CallerAccess,
  type UserDraft,
} from './user-form';

function makeUser(overrides: Partial<UserDto> = {}): UserDto {
  return {
    id: 40,
    username: 'ktv.mau',
    full_name: 'KTV Mẫu',
    email: 'ktv.mau@example.com',
    phone: '0900000001',
    locale: 'en',
    must_change_password: false,
    locked: false,
    all_stations: false,
    team_id: 6,
    customer_id: null,
    last_login_at: null,
    roles: ['ENG', 'TEAM_LEAD'],
    station_ids: [10, 11],
    branch_ids: [],
    version: 1,
    created_at: '2026-12-20T08:00:00Z',
    updated_at: '2026-12-20T08:00:00Z',
    ...overrides,
  };
}

const SIGNER = makeUser({
  id: 41,
  roles: ['CUSTOMER_SIGNER'],
  station_ids: [],
  team_id: null,
  customer_id: 3,
  branch_ids: [31, 32],
});

function draft(overrides: Partial<UserDraft> = {}): UserDraft {
  return {
    ...emptyUserDraft(),
    username: ' ten.moi ',
    full_name: ' Người Mới ',
    email: ' moi@example.com ',
    phone: ' 0900000002 ',
    roleCodes: ['ENG'],
    stationIds: [10],
    ...overrides,
  };
}

function hasKey(input: CreateUserInput | UpdateUserInput, name: string): boolean {
  return Object.hasOwn(input, name);
}

function sameList(actual: readonly unknown[] | undefined, expected: readonly unknown[]): boolean {
  return (
    actual !== undefined &&
    actual.length === expected.length &&
    actual.every((item, index) => item === expected[index])
  );
}

function expectFields(
  errors: Partial<Record<string, string>>,
  expected: readonly string[],
  label: string,
): void {
  expectExactIdSet(Object.keys(errors), expected, label);
}

const CREATE = { mode: 'create', canManageRoles: true } as const;

describe('user-form: bảng dữ liệu gửi', () => {
  it('08-F1.1: tạo nội bộ không ADMIN giữ đủ trường, cắt khoảng trắng, không có khóa branch_ids và locked', () => {
    const input = buildCreateInput(draft({ roleCodes: ['ENG', 'COORD'], stationIds: [10, 12] }));
    expectSafe(
      input.username === 'ten.moi' &&
        input.full_name === 'Người Mới' &&
        input.email === 'moi@example.com' &&
        input.phone === '0900000002' &&
        input.locale === 'vi' &&
        input.all_stations === false &&
        input.customer_id === null &&
        sameList(input.role_codes, ['ENG', 'COORD']) &&
        sameList(input.station_ids, [10, 12]),
      'Giá trị tạo nội bộ phải đúng bảng',
    );
    expectSafe(!hasKey(input, 'team_id'), 'Tạo không chọn nhóm thì không có khóa team_id');
    expectSafe(!hasKey(input, 'branch_ids'), 'Tạo nội bộ không có khóa branch_ids');
    expectSafe(!hasKey(input, 'locked'), 'Tạo không có khóa locked');
    expectSafe(
      buildCreateInput(draft({ teamId: 8 })).team_id === 8,
      'Tạo có chọn nhóm thì gửi id nhóm',
    );
  });

  it('08-F1.2: tạo nội bộ bật tất cả trạm vẫn gửi trạm đã chọn, ô trống thành null', () => {
    const input = buildCreateInput(
      draft({ allStations: true, stationIds: [10], email: '   ', phone: '' }),
    );
    expectSafe(
      input.all_stations === true && sameList(input.station_ids, [10]),
      'Bật tất cả trạm không làm mất trạm đã chọn',
    );
    expectSafe(input.email === null && input.phone === null, 'Ô trống phải gửi null');
  });

  it('08-F1.3: có ADMIN thì all_stations true khi tạo và sửa, không ghi đè nháp', () => {
    const value = draft({ roleCodes: ['ADMIN', 'COORD'], allStations: false, stationIds: [10] });
    const created = buildCreateInput(value);
    const updated = buildUpdateInput(value, makeUser({ team_id: null }));
    expectSafe(
      created.all_stations === true && updated.all_stations === true,
      'ADMIN luôn gửi all_stations true',
    );
    expectSafe(
      sameList(created.station_ids, [10]) &&
        sameList(updated.station_ids, [10]) &&
        created.customer_id === null &&
        updated.customer_id === null &&
        !hasKey(created, 'branch_ids') &&
        !hasKey(updated, 'branch_ids'),
      'ADMIN dùng quy tắc nội bộ cho trạm, khách hàng và chi nhánh',
    );
    expectSafe(
      effectiveAllStations({ ...value, roleCodes: ['COORD'] }) === false,
      'Bỏ ADMIN thì trở lại giá trị nháp',
    );
  });

  it('08-F1.4: tạo người ký gửi khách hàng và mảng chi nhánh, bỏ trạm và nhóm', () => {
    const value = draft({
      roleCodes: ['CUSTOMER_SIGNER'],
      allStations: true,
      stationIds: [10],
      teamId: 6,
      customerId: 3,
    });
    const input = buildCreateInput(value);
    expectSafe(isSignerDraft(value), 'Có CUSTOMER_SIGNER là người ký');
    expectSafe(
      input.all_stations === false &&
        sameList(input.station_ids, []) &&
        input.customer_id === 3 &&
        sameList(input.branch_ids, []),
      'Người ký gửi đúng khách hàng, chi nhánh rỗng và không có trạm',
    );
    expectSafe(!hasKey(input, 'team_id'), 'Tạo người ký không có khóa team_id');
    expectSafe(
      sameList(buildCreateInput({ ...value, branchIds: [31, 32] }).branch_ids, [31, 32]),
      'Tạo người ký có chọn chi nhánh thì gửi đúng các id đó',
    );
  });

  it('08-F1.5: sửa nội bộ không đổi nhóm thì không có khóa team_id, đổi nhóm thì gửi id hoặc null', () => {
    const base = makeUser();
    const value = draftFromUser(base);
    const same = buildUpdateInput(value, base);
    expectSafe(!hasKey(same, 'team_id'), 'Không đổi nhóm thì không có khóa team_id');
    expectSafe(!hasKey(same, 'branch_ids'), 'Sửa nội bộ không có khóa branch_ids');
    expectSafe(!hasKey(same, 'username'), 'Sửa không gửi username');
    expectSafe(
      same.full_name === base.full_name &&
        same.email === base.email &&
        same.phone === base.phone &&
        same.locale === 'en' &&
        same.locked === false &&
        same.customer_id === null &&
        sameList(same.role_codes, base.roles) &&
        sameList(same.station_ids, base.station_ids),
      'Sửa không đổi gì phải gửi lại đủ giá trị gốc',
    );
    const moved = buildUpdateInput({ ...value, teamId: 9 }, base);
    const removed = buildUpdateInput({ ...value, teamId: null }, base);
    expectSafe(moved.team_id === 9, 'Đổi nhóm thì gửi id mới');
    expectSafe(
      hasKey(removed, 'team_id') && removed.team_id === null,
      'Gỡ khỏi nhóm thì gửi null rõ ràng',
    );
  });

  it('V-W1: base_version lấy từ bản gốc của nháp', () => {
    const base = makeUser({ version: 7 });
    expectSafe(
      buildUpdateInput(draftFromUser(base), base).base_version === 7,
      'base_version phải là phiên bản của bản gốc',
    );
  });

  it('08-F1.6: chuyển sang người ký thì gỡ nhóm gốc bằng null, không có nhóm gốc thì bỏ khóa', () => {
    const signer = { roleCodes: ['CUSTOMER_SIGNER'], customerId: 3 };
    const withTeam = makeUser();
    const withoutTeam = makeUser({ team_id: null });
    const first = buildUpdateInput({ ...draftFromUser(withTeam), ...signer }, withTeam);
    const second = buildUpdateInput({ ...draftFromUser(withoutTeam), ...signer }, withoutTeam);
    expectSafe(
      hasKey(first, 'team_id') && first.team_id === null,
      'Có nhóm gốc thì người ký gửi team_id null',
    );
    expectSafe(!hasKey(second, 'team_id'), 'Không có nhóm gốc thì bỏ khóa team_id');
    expectSafe(
      first.all_stations === false && sameList(first.station_ids, []) && first.customer_id === 3,
      'Người ký không có trạm khi sửa',
    );
  });

  it('08-F1.7: sửa người ký chỉ gửi branch_ids khi đổi khách hàng hoặc đổi tập chi nhánh', () => {
    const value = draftFromUser(SIGNER);
    expectSafe(
      !hasKey(buildUpdateInput(value, SIGNER), 'branch_ids'),
      'Cùng khách hàng và chi nhánh thì bỏ khóa branch_ids',
    );
    expectSafe(
      !hasKey(buildUpdateInput({ ...value, branchIds: [32, 31] }, SIGNER), 'branch_ids'),
      'Đổi thứ tự chi nhánh không phải là thay đổi',
    );
    expectSafe(
      sameList(buildUpdateInput({ ...value, branchIds: [31] }, SIGNER).branch_ids, [31]),
      'Đổi tập chi nhánh thì gửi tập mới',
    );
    expectSafe(
      sameList(buildUpdateInput({ ...value, branchIds: [] }, SIGNER).branch_ids, []),
      'Bỏ hết chi nhánh thì gửi mảng rỗng',
    );
    const switched = buildUpdateInput(changeCustomer(value, 4), SIGNER);
    expectSafe(
      switched.customer_id === 4 && sameList(switched.branch_ids, []),
      'Đổi khách hàng thì gửi khách hàng mới và chi nhánh rỗng',
    );
  });

  it('08-F1.10: người ký chưa có chi nhánh, đổi khách hàng mà không chọn chi nhánh vẫn gửi mảng rỗng', () => {
    const base = { ...SIGNER, branch_ids: [] };
    const input = buildUpdateInput(changeCustomer(draftFromUser(base), 4), base);
    expectSafe(
      input.customer_id === 4 && hasKey(input, 'branch_ids') && sameList(input.branch_ids, []),
      'Đổi khách hàng thì luôn phải có khóa branch_ids',
    );
  });

  it('08-F1.8: người ký chuyển sang nội bộ thì xóa khách hàng, không gửi chi nhánh, locked theo nháp', () => {
    const input = buildUpdateInput(
      { ...draftFromUser(SIGNER), roleCodes: ['ENG'], stationIds: [10], locked: true },
      SIGNER,
    );
    expectSafe(
      input.customer_id === null && !hasKey(input, 'branch_ids') && input.locked === true,
      'Chuyển sang nội bộ phải bỏ liên kết khách hàng',
    );
  });

  it('08-F1.9: changeCustomer đổi id và xóa chi nhánh cùng lúc, chọn lại đúng id cũ thì giữ nguyên', () => {
    const value = draftFromUser(SIGNER);
    const next = changeCustomer(value, 4);
    expectSafe(
      next.customerId === 4 && next.branchIds.length === 0,
      'Đổi khách hàng phải xóa chi nhánh ngay',
    );
    expectSafe(
      sameList(changeCustomer(value, 3).branchIds, [31, 32]),
      'Chọn lại cùng khách hàng không xóa chi nhánh',
    );
  });
});

describe('user-form: kiểm biểu mẫu', () => {
  it('08-F2.1: thiếu vai trò bị chặn cả khi tạo và sửa', () => {
    const base = makeUser();
    for (const errors of [
      validateUserDraft(draft({ roleCodes: [] }), CREATE),
      validateUserDraft(
        { ...draftFromUser(base), roleCodes: [] },
        { mode: 'edit', canManageRoles: true, base },
      ),
    ]) {
      expectFields(errors, ['role_codes'], 'Chỉ ô vai trò có lỗi');
      expectSafe(
        errors.role_codes === 'users:users.form.errors.rolesRequired',
        'Thiếu vai trò phải dùng đúng khóa',
      );
    }
  });

  it('08-F2.2: người ký kèm vai trò khác báo ở ô vai trò', () => {
    const errors = validateUserDraft(
      draft({ roleCodes: ['CUSTOMER_SIGNER', 'ENG'], customerId: 3 }),
      CREATE,
    );
    expectFields(errors, ['role_codes'], 'Chỉ ô vai trò có lỗi');
    expectSafe(
      errors.role_codes === 'errors:SIGNER_ROLE_EXCLUSIVE',
      'Người ký kèm vai trò khác phải dùng đúng khóa',
    );
  });

  it('08-F2.3: người ký chưa có khách hàng báo ở ô khách hàng', () => {
    const errors = validateUserDraft(draft({ roleCodes: ['CUSTOMER_SIGNER'] }), CREATE);
    expectFields(errors, ['customer_id'], 'Chỉ ô khách hàng có lỗi');
    expectSafe(
      errors.customer_id === 'errors:SIGNER_CUSTOMER_REQUIRED',
      'Người ký thiếu khách hàng phải dùng đúng khóa',
    );
  });

  it('08-F2.4: người nội bộ thiếu trạm báo ở ô trạm, bật tất cả trạm hoặc có ADMIN thì không báo', () => {
    const errors = validateUserDraft(draft({ stationIds: [] }), CREATE);
    expectFields(errors, ['station_ids'], 'Chỉ ô trạm có lỗi');
    expectSafe(
      errors.station_ids === 'users:users.form.errors.stationsRequired',
      'Thiếu trạm phải dùng đúng khóa',
    );
    expectFields(
      validateUserDraft(draft({ stationIds: [], allStations: true }), CREATE),
      [],
      'Tất cả trạm không cần chọn trạm',
    );
    expectFields(
      validateUserDraft(draft({ stationIds: [], roleCodes: ['ADMIN'] }), CREATE),
      [],
      'ADMIN không cần chọn trạm',
    );
  });

  it('08-F2.5: vừa sai email vừa thiếu trạm ra cả hai lỗi', () => {
    const errors = validateUserDraft(draft({ email: 'khong-phai-email', stationIds: [] }), CREATE);
    expectFields(errors, ['email', 'station_ids'], 'Phải báo đủ email và trạm');
    expectSafe(
      errors.email === 'users:users.form.errors.emailInvalid',
      'Email sai phải dùng đúng khóa',
    );
  });

  it('08-F2.6: thiếu role.manage thì giữ vai trò gốc rỗng, không báo lỗi', () => {
    const base = makeUser({ roles: [] });
    expectFields(
      validateUserDraft(draftFromUser(base), { mode: 'edit', canManageRoles: false, base }),
      [],
      'Vai trò gốc rỗng vẫn lưu được',
    );
  });

  it('08-F2.7: tên trống và quá dài báo đúng ô, nháp đúng không có lỗi', () => {
    const errors = validateUserDraft(
      draft({ username: ' ', full_name: 'a'.repeat(201), phone: '0'.repeat(31) }),
      CREATE,
    );
    expectFields(errors, ['username', 'full_name', 'phone'], 'Ba ô chữ có lỗi');
    expectSafe(
      errors.username === 'users:users.form.errors.required' &&
        errors.full_name === 'users:users.form.errors.tooLong' &&
        errors.phone === 'users:users.form.errors.tooLong',
      'Tên trống và quá dài phải dùng đúng khóa',
    );
    expectFields(validateUserDraft(draft(), CREATE), [], 'Nháp hợp lệ không có lỗi');
  });

  it('08-F2.8: mã lỗi máy chủ gắn đúng ô, mã chung không gắn ô nào', () => {
    const expected: Record<string, string> = {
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
    expectExactIdSet(
      Object.keys(USER_ERROR_CODE_TO_FIELD),
      Object.keys(expected),
      'Tập mã lỗi gắn ô',
    );
    expectSafe(
      Object.entries(expected).every(([code, field]) => USER_ERROR_CODE_TO_FIELD[code] === field),
      'Mỗi mã phải gắn đúng ô',
    );
  });
});

describe('user-form: khóa từng vai trò', () => {
  function role(code: string, permissions: RoleDto['permissions'] = []): RoleDto {
    return {
      id: 1,
      code,
      name_vi: code,
      name_en: code,
      permissions,
      version: 1,
      created_at: '2026-12-20T08:00:00Z',
      updated_at: '2026-12-20T08:00:00Z',
    };
  }
  function caller(overrides: Partial<CallerAccess> = {}): CallerAccess {
    return {
      roles: ['QL_RIENG'],
      permissions: ['user.manage', 'role.manage', 'customer.view', 'team.view'],
      allStations: true,
      ...overrides,
    };
  }
  const without = (...removed: string[]) =>
    caller().permissions.filter((item) => !removed.includes(item));

  it('08-F5.1: thiếu customer.view thì khóa CUSTOMER_SIGNER cả hai chiều', () => {
    const access = caller({ permissions: without('customer.view') });
    for (const base of [SIGNER, makeUser({ team_id: null }), null]) {
      const lock = roleLock(role('CUSTOMER_SIGNER'), base, access);
      expectSafe(
        lock?.kind === 'missing_permission' && lock.permission === 'customer.view',
        'Phải khóa và nêu customer.view',
      );
    }
    expectSafe(
      roleLock(role('ENG'), null, access) === null,
      'Vai trò khác không bị khóa vì thiếu customer.view',
    );
  });

  it('08-F5.2: người nội bộ có nhóm, người gọi thiếu cả hai quyền nhóm thì khóa CUSTOMER_SIGNER', () => {
    const access = caller({ permissions: without('team.view') });
    const lock = roleLock(role('CUSTOMER_SIGNER'), makeUser(), access);
    expectSafe(
      lock?.kind === 'missing_permission' && lock.permission === 'team.view',
      'Phải khóa và nêu team.view',
    );
    expectSafe(
      roleLock(role('CUSTOMER_SIGNER'), makeUser({ team_id: null }), access) === null,
      'Không có nhóm gốc thì không khóa',
    );
    expectSafe(
      roleLock(
        role('CUSTOMER_SIGNER'),
        makeUser(),
        caller({ permissions: [...without('team.view'), 'team.manage'] }),
      ) === null,
      'Có team.manage là đủ',
    );
  });

  it('08-F5.3: vai trò gốc hoặc người gọi ADMIN thì không khóa', () => {
    const strong = role('COORD', ['audit.view']);
    expectSafe(
      roleLock(strong, makeUser({ roles: ['COORD'] }), caller()) === null,
      'Vai trò gốc phải bỏ và chọn lại được',
    );
    expectSafe(
      roleLock(role('ADMIN'), null, caller({ roles: ['ADMIN'] })) === null,
      'ADMIN gán được ADMIN',
    );
  });

  it('08-F5.4: người gọi không phải ADMIN không gán được ADMIN', () => {
    expectSafe(
      roleLock(role('ADMIN'), null, caller())?.kind === 'not_assignable',
      'ADMIN phải bị khóa',
    );
  });

  it('08-F5.5: người gọi không có tất cả trạm không gán được CUSTOMER_SIGNER', () => {
    const access = caller({ allStations: false });
    expectSafe(
      roleLock(role('CUSTOMER_SIGNER'), null, access)?.kind === 'not_assignable',
      'CUSTOMER_SIGNER phải bị khóa với quản lý hẹp',
    );
    expectSafe(
      roleLock(role('ENG'), null, access) === null,
      'Quản lý hẹp vẫn gán được vai trò thường',
    );
  });

  it('08-F5.6: vai trò chứa quyền người gọi thiếu thì khóa', () => {
    expectSafe(
      roleLock(role('COORD', ['team.view', 'audit.view']), null, caller())?.kind ===
        'not_assignable',
      'Vai trò vượt quyền phải bị khóa',
    );
  });

  it('08-F5.7: vai trò có quyền là tập con của người gọi thì không khóa', () => {
    expectSafe(
      roleLock(role('TEAM_LEAD', ['team.view']), null, caller()) === null,
      'Vai trò trong quyền phải chọn được',
    );
  });
});
