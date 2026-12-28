import type { Permission, RoleDto } from '@vpm/shared';
import { describe, it } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import {
  buildRoleCreateInput,
  buildRoleUpdateInput,
  isPermissionLocked,
  validateRoleDraft,
  type RoleDraft,
} from './role-form';

/** Viết thẳng, không lấy từ mã sản phẩm, để danh mục đổi thì ca phải đỏ. */
const ALL_PERMISSIONS: Permission[] = [
  'user.manage',
  'role.manage',
  'station.manage',
  'team.view',
  'team.manage',
  'catalog.manage',
  'settings.manage',
  'audit.view',
  'audit.view_auth',
  'customer.view',
  'customer.manage',
  'contact.manage',
  'equipment.view',
  'equipment.manage',
  'equipment.view_sensitive',
  'sla.manage',
  'email.handle',
  'email_template.manage',
];

function makeRole(overrides: Partial<RoleDto> = {}): RoleDto {
  return {
    id: 20,
    code: 'QL_KHO',
    name_vi: 'Quản lý kho',
    name_en: 'Warehouse manager',
    permissions: ['customer.view', 'sla.manage'],
    version: 4,
    created_at: '2026-12-20T08:00:00Z',
    updated_at: '2026-12-20T08:00:00Z',
    ...overrides,
  };
}

function draft(overrides: Partial<RoleDraft> = {}): RoleDraft {
  return {
    code: 'QL_KHO',
    name_vi: ' Kho mới ',
    name_en: ' New warehouse ',
    permissions: ['sla.manage', 'customer.view', 'user.manage'],
    ...overrides,
  };
}

const same = (actual: unknown, expected: unknown) =>
  JSON.stringify(actual) === JSON.stringify(expected);

describe('role-form (AD-01)', () => {
  it('08-F4.1: chỉ khóa quyền mà cả người gọi lẫn bản gốc đều không có', () => {
    const caller = ['role.manage', 'customer.view'];
    const base = makeRole();
    expectSafe(
      !isPermissionLocked('sla.manage', base, caller),
      'Quyền bản gốc đang có thì không khóa dù người gọi thiếu',
    );
    expectSafe(
      !isPermissionLocked('role.manage', base, caller),
      'Quyền người gọi đang có thì không khóa',
    );
    expectSafe(isPermissionLocked('audit.view', base, caller), 'Quyền thiếu cả hai thì khóa');
    expectSafe(
      isPermissionLocked('sla.manage', null, caller) &&
        !isPermissionLocked('customer.view', null, caller),
      'Tạo mới thì chỉ xét quyền của người gọi',
    );
  });

  it('08-F4.2: đầu vào sửa thay toàn bộ quyền theo thứ tự chuẩn, có base_version của bản gốc, không có code', () => {
    const input = buildRoleUpdateInput(draft(), makeRole());
    expectExactIdSet(
      Object.keys(input),
      ['name_vi', 'name_en', 'permissions', 'base_version'],
      'Khóa đầu vào sửa',
    );
    expectSafe(
      same(input.permissions, ['user.manage', 'customer.view', 'sla.manage']) &&
        input.base_version === 4 &&
        input.name_vi === 'Kho mới' &&
        input.name_en === 'New warehouse',
      'Đầu vào sửa phải đúng, giữ cả quyền người gọi thiếu',
    );
  });

  it('08-F4.3: CUSTOMER_SIGNER luôn gửi quyền rỗng', () => {
    const base = makeRole({ code: 'CUSTOMER_SIGNER', permissions: [], version: 2 });
    const input = buildRoleUpdateInput(draft({ code: 'CUSTOMER_SIGNER' }), base);
    expectSafe(
      same(input.permissions, []) && input.base_version === 2 && input.name_vi === 'Kho mới',
      'Người ký chỉ đổi được tên',
    );
  });

  it('08-F4.4: đầu vào tạo đủ bốn khóa, không có base_version, quyền theo thứ tự chuẩn, cho phép rỗng', () => {
    const input = buildRoleCreateInput(draft());
    expectExactIdSet(
      Object.keys(input),
      ['code', 'name_vi', 'name_en', 'permissions'],
      'Khóa đầu vào tạo',
    );
    expectSafe(
      same(input.permissions, ['user.manage', 'customer.view', 'sla.manage']) &&
        input.code === 'QL_KHO' &&
        input.name_vi === 'Kho mới',
      'Đầu vào tạo phải đúng',
    );
    expectSafe(
      same(buildRoleCreateInput(draft({ permissions: [] })).permissions, []) &&
        same(
          buildRoleCreateInput(draft({ permissions: [...ALL_PERMISSIONS].reverse() })).permissions,
          ALL_PERMISSIONS,
        ),
      'Không quyền hoặc đủ quyền đều gửi đúng tập',
    );
  });

  it('08-F4.5: mã sai mẫu, tên trống, tên quá dài báo đúng ô, sửa thì không kiểm mã', () => {
    expectSafe(same(validateRoleDraft(draft(), 'create'), {}), 'Nháp hợp lệ thì không có lỗi');
    for (const code of ['', 'ql_kho', '1KHO', 'KHO-A', 'K', ' QL_KHO', 'K'.repeat(33)]) {
      expectExactIdSet(
        Object.keys(validateRoleDraft(draft({ code }), 'create')),
        ['code'],
        'Ô lỗi khi mã sai mẫu',
      );
    }
    for (const field of ['name_vi', 'name_en'] as const) {
      for (const value of ['', '   ', 'a'.repeat(201)]) {
        for (const mode of ['create', 'edit'] as const) {
          expectExactIdSet(
            Object.keys(validateRoleDraft(draft({ [field]: value }), mode)),
            [field],
            'Ô lỗi khi tên sai',
          );
        }
      }
    }
    expectExactIdSet(
      Object.keys(validateRoleDraft(draft({ code: 'x', name_vi: '', name_en: '' }), 'create')),
      ['code', 'name_vi', 'name_en'],
      'Nhiều ô sai thì báo đủ',
    );
    expectSafe(
      same(validateRoleDraft(draft({ code: 'ma cu' }), 'edit'), {}),
      'Sửa thì không kiểm mã vì không gửi mã',
    );
    expectSafe(
      same(validateRoleDraft(draft({ permissions: [] as Permission[] }), 'create'), {}),
      'Vai trò không có quyền nào vẫn hợp lệ',
    );
  });
});
