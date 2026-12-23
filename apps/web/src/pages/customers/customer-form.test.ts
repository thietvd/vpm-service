import type { CustomerDto } from '@vpm/shared';
import { describe, it } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import {
  buildCustomerInput,
  buildCustomerUpdate,
  draftFromCustomer,
  emptyCustomerDraft,
  validateCustomerDraft,
  type CustomerDraft,
} from './customer-form';

const CREATE_KEYS = ['name', 'alias', 'register_address', 'email', 'level', 'active'];

function makeCustomer(overrides: Partial<CustomerDto> = {}): CustomerDto {
  return {
    id: 20,
    name: 'Ngân hàng Mẫu',
    alias: 'NHM',
    register_address: 'Số 1 Đường Mẫu',
    email: 'ngan.hang@example.com',
    level: 'VIP',
    active: false,
    version: 4,
    created_at: '2026-12-20T08:00:00Z',
    updated_at: '2026-12-20T08:00:00Z',
    ...overrides,
  };
}

const same = (actual: unknown, expected: unknown) =>
  JSON.stringify(actual) === JSON.stringify(expected);

const validDraft = (overrides: Partial<CustomerDraft> = {}): CustomerDraft => ({
  ...draftFromCustomer(makeCustomer()),
  ...overrides,
});

describe('customer-form (CU-01, CU-02)', () => {
  it('10-F1.1: đầu vào tạo từ nháp trống có đủ sáu khóa, ô tùy chọn trống thành null, đang hoạt động', () => {
    const input = buildCustomerInput(emptyCustomerDraft());
    expectExactIdSet(Object.keys(input), CREATE_KEYS, 'Khóa đầu vào tạo khách hàng');
    expectSafe(
      input.alias === null && input.email === null && input.level === null && input.active,
      'Ô tùy chọn trống phải thành null, mặc định đang hoạt động',
    );
  });

  it('10-F1.2: sửa một ô thì đầu vào sửa vẫn có đủ khóa và giữ nguyên các ô khác', () => {
    const base = makeCustomer();
    const input = buildCustomerUpdate({ ...draftFromCustomer(base), level: 'NORMAL' }, base);
    expectExactIdSet(
      Object.keys(input),
      [...CREATE_KEYS, 'base_version'],
      'Khóa đầu vào sửa khách hàng',
    );
    expectSafe(
      input.level === 'NORMAL' &&
        input.name === 'Ngân hàng Mẫu' &&
        input.alias === 'NHM' &&
        input.register_address === 'Số 1 Đường Mẫu' &&
        input.email === 'ngan.hang@example.com' &&
        input.active === false,
      'Chỉ ô vừa sửa được đổi',
    );
  });

  it('10-F1.3: ô tùy chọn chỉ có khoảng trắng thành null, chữ có khoảng trắng thừa được cắt', () => {
    const input = buildCustomerInput(validDraft({ name: '  Tên  ', alias: '  ', email: ' ' }));
    expectSafe(
      input.name === 'Tên' && input.alias === null && input.email === null,
      'Khoảng trắng thừa phải được cắt, ô trống phải là null',
    );
  });

  it('10-F3.1: đầu vào sửa khách hàng mang base_version của bản gốc', () => {
    const base = makeCustomer({ version: 9 });
    const input = buildCustomerUpdate(draftFromCustomer(base), base);
    expectSafe(
      Object.hasOwn(input, 'base_version') && input.base_version === 9,
      'Phải có base_version của bản gốc',
    );
  });

  it('10-F3.2: đầu vào tạo khách hàng không có base_version', () => {
    expectSafe(
      !Object.hasOwn(buildCustomerInput(validDraft()), 'base_version'),
      'Tạo mới không được có base_version',
    );
  });

  it.each([
    ['name', { name: ' ' }, 'customers:errors.required'],
    ['register_address', { register_address: '' }, 'customers:errors.required'],
    ['email', { email: 'khong-phai-email' }, 'customers:errors.emailInvalid'],
    ['name', { name: 'a'.repeat(201) }, 'customers:errors.tooLong'],
  ] as const)('10-F4.1: ô %s sai thì báo đúng ô đó', (field, patch, key) => {
    expectSafe(
      same(validateCustomerDraft(validDraft(patch)), { [field]: key }),
      'Chỉ ô sai có lỗi, đúng loại lỗi',
    );
  });

  it('10-F4.2: hai lỗi cùng lúc hiện đủ hai ô', () => {
    const errors = validateCustomerDraft(validDraft({ name: '', email: 'sai' }));
    expectExactIdSet(Object.keys(errors), ['name', 'email'], 'Các ô có lỗi');
  });

  it('10-F4.3: nháp hợp lệ thì không có lỗi', () => {
    expectSafe(same(validateCustomerDraft(validDraft()), {}), 'Nháp hợp lệ không được có lỗi');
  });
});
