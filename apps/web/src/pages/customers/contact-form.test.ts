import type { ContactDto } from '@vpm/shared';
import { describe, it } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import {
  buildContactInput,
  buildContactUpdate,
  draftFromContact,
  emptyContactDraft,
  validateContactDraft,
  type ContactDraft,
} from './contact-form';

const CREATE_KEYS = [
  'name',
  'gender',
  'title',
  'duty',
  'office_phone',
  'mobile_phone',
  'home_phone',
  'email',
];

function makeContact(overrides: Partial<ContactDto> = {}): ContactDto {
  return {
    id: 51,
    customer_id: 20,
    name: 'Liên Hệ Mẫu',
    gender: 'FEMALE',
    title: 'Chức danh mẫu',
    duty: 'Việc mẫu',
    office_phone: '0900000201',
    mobile_phone: '0900000202',
    home_phone: '0900000203',
    email: 'lien.he@example.com',
    version: 4,
    created_at: '2026-12-20T08:00:00Z',
    updated_at: '2026-12-20T08:00:00Z',
    ...overrides,
  };
}

const same = (actual: unknown, expected: unknown) =>
  JSON.stringify(actual) === JSON.stringify(expected);

const validDraft = (overrides: Partial<ContactDraft> = {}): ContactDraft => ({
  ...draftFromContact(makeContact()),
  ...overrides,
});

describe('contact-form (CU-02)', () => {
  it('10-F1.7: đầu vào tạo liên hệ chỉ có ô bắt buộc vẫn đủ tám khóa, ô tùy chọn trống thành null', () => {
    const input = buildContactInput({
      ...emptyContactDraft(),
      name: ' Liên Hệ ',
      gender: 'MALE',
      mobile_phone: ' 0900000204 ',
      title: '  ',
    });
    expectExactIdSet(Object.keys(input), CREATE_KEYS, 'Khóa đầu vào tạo liên hệ');
    expectSafe(
      input.name === 'Liên Hệ' &&
        input.gender === 'MALE' &&
        input.mobile_phone === '0900000204' &&
        input.title === null &&
        input.duty === null &&
        input.office_phone === null &&
        input.home_phone === null &&
        input.email === null,
      'Ô tùy chọn trống phải thành null',
    );
  });

  it('10-F1.8: sửa một ô liên hệ thì đầu vào sửa vẫn đủ khóa và giữ nguyên các ô khác', () => {
    const base = makeContact();
    const input = buildContactUpdate(
      { ...draftFromContact(base), gender: base.gender, title: 'Chức danh khác' },
      base,
    );
    expectExactIdSet(
      Object.keys(input),
      [...CREATE_KEYS, 'base_version'],
      'Khóa đầu vào sửa liên hệ',
    );
    expectSafe(
      input.title === 'Chức danh khác' &&
        input.name === 'Liên Hệ Mẫu' &&
        input.gender === 'FEMALE' &&
        input.duty === 'Việc mẫu' &&
        input.office_phone === '0900000201' &&
        input.mobile_phone === '0900000202' &&
        input.home_phone === '0900000203' &&
        input.email === 'lien.he@example.com',
      'Chỉ ô vừa sửa được đổi',
    );
  });

  it('10-F3.5: đầu vào sửa liên hệ mang base_version của bản gốc', () => {
    const base = makeContact({ version: 8 });
    const input = buildContactUpdate({ ...draftFromContact(base), gender: base.gender }, base);
    expectSafe(
      Object.hasOwn(input, 'base_version') && input.base_version === 8,
      'Phải có base_version của bản gốc',
    );
  });

  it('10-F3.6: đầu vào tạo liên hệ không có base_version', () => {
    expectSafe(
      !Object.hasOwn(buildContactInput({ ...validDraft(), gender: 'MALE' }), 'base_version'),
      'Tạo mới không được có base_version',
    );
  });

  it.each([
    ['name', { name: ' ' }, 'customers:errors.required'],
    ['gender', { gender: null }, 'customers:errors.required'],
    ['mobile_phone', { mobile_phone: '' }, 'customers:errors.required'],
    ['mobile_phone', { mobile_phone: '0'.repeat(31) }, 'customers:errors.tooLong'],
    ['office_phone', { office_phone: '0'.repeat(31) }, 'customers:errors.tooLong'],
    ['home_phone', { home_phone: '0'.repeat(31) }, 'customers:errors.tooLong'],
    ['title', { title: 'a'.repeat(201) }, 'customers:errors.tooLong'],
    ['duty', { duty: 'a'.repeat(201) }, 'customers:errors.tooLong'],
    ['email', { email: 'sai-dinh-dang' }, 'customers:errors.emailInvalid'],
  ] as const)('10-F4.7: ô %s của liên hệ sai thì báo đúng ô đó', (field, patch, key) => {
    expectSafe(
      same(validateContactDraft(validDraft(patch)), { [field]: key }),
      'Chỉ ô sai có lỗi, đúng loại lỗi',
    );
  });

  it('10-F4.8: liên hệ hợp lệ thì không có lỗi, không tự kiểm định dạng số điện thoại', () => {
    expectSafe(
      same(validateContactDraft(validDraft({ mobile_phone: 'máy lẻ 12' })), {}),
      'Số điện thoại chỉ theo schema',
    );
  });

  it('10-F4.9: thiếu tên, giới tính, di động và email sai cùng lúc hiện đủ bốn ô', () => {
    const errors = validateContactDraft({ ...emptyContactDraft(), email: 'sai-dinh-dang' });
    expectExactIdSet(
      Object.keys(errors),
      ['name', 'gender', 'mobile_phone', 'email'],
      'Các ô có lỗi',
    );
  });
});
