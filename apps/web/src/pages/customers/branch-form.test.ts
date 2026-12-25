import type { BranchDto } from '@vpm/shared';
import { describe, it } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import {
  buildBranchInput,
  buildBranchUpdate,
  draftFromBranch,
  emptyBranchDraft,
  parseCoordinate,
  validateBranchDraft,
  type BranchDraft,
} from './branch-form';

const CREATE_KEYS = ['name', 'address', 'type', 'cit_company', 'latitude', 'longitude'];

function makeBranch(overrides: Partial<BranchDto> = {}): BranchDto {
  return {
    id: 11,
    customer_id: 20,
    name: 'Chi nhánh Mẫu',
    address: 'Số 2 Đường Mẫu',
    type: 'ONSITE',
    cit_company: 'CIT Mẫu',
    latitude: 21.028511,
    longitude: -105.5,
    version: 3,
    created_at: '2026-12-20T08:00:00Z',
    updated_at: '2026-12-20T08:00:00Z',
    ...overrides,
  };
}

const same = (actual: unknown, expected: unknown) =>
  JSON.stringify(actual) === JSON.stringify(expected);

const validDraft = (overrides: Partial<BranchDraft> = {}): BranchDraft => ({
  ...draftFromBranch(makeBranch()),
  ...overrides,
});

describe('branch-form (CU-02)', () => {
  it('10-F1.4: đầu vào tạo chi nhánh chỉ có tên vẫn đủ sáu khóa, ô tùy chọn trống thành null', () => {
    const input = buildBranchInput({ ...emptyBranchDraft(), name: ' Chi nhánh ' });
    expectExactIdSet(Object.keys(input), CREATE_KEYS, 'Khóa đầu vào tạo chi nhánh');
    expectSafe(
      input.name === 'Chi nhánh' &&
        input.address === null &&
        input.type === null &&
        input.cit_company === null &&
        input.latitude === null &&
        input.longitude === null,
      'Ô tùy chọn trống phải thành null',
    );
  });

  it('10-F1.5: sửa một ô chi nhánh thì đầu vào sửa vẫn đủ khóa và giữ nguyên các ô khác', () => {
    const base = makeBranch();
    const input = buildBranchUpdate({ ...draftFromBranch(base), type: null }, base);
    expectExactIdSet(
      Object.keys(input),
      [...CREATE_KEYS, 'base_version'],
      'Khóa đầu vào sửa chi nhánh',
    );
    expectSafe(
      input.type === null &&
        input.name === 'Chi nhánh Mẫu' &&
        input.address === 'Số 2 Đường Mẫu' &&
        input.cit_company === 'CIT Mẫu' &&
        input.latitude === 21.028511 &&
        input.longitude === -105.5,
      'Chỉ ô vừa sửa được đổi',
    );
  });

  it('10-F1.6: tọa độ 0 của bản gốc vẫn là 0 sau khi dựng nháp và đầu vào', () => {
    const base = makeBranch({ latitude: 0, longitude: 0 });
    const input = buildBranchUpdate(draftFromBranch(base), base);
    expectSafe(input.latitude === 0 && input.longitude === 0, 'Tọa độ 0 không được thành null');
  });

  it.each([
    ['trống', '', { ok: true, value: null }],
    ['khoảng trắng', '  ', { ok: true, value: null }],
    ['số 0', '0', { ok: true, value: 0 }],
    ['số âm', '-90', { ok: true, value: -90 }],
    ['số lẻ có khoảng trắng', ' 21.5 ', { ok: true, value: 21.5 }],
    ['chữ', 'abc', { ok: false }],
    ['số kèm chữ', '12a', { ok: false }],
    ['dạng mũ', '1e1', { ok: false }],
    ['dấu phẩy', '21,5', { ok: false }],
  ])('10-F2.1: parseCoordinate đọc %s', (_label, text, expected) => {
    expectSafe(same(parseCoordinate(text), expected), 'Tọa độ phải đọc đúng');
  });

  it.each([
    ['latitude', '90', undefined],
    ['latitude', '-90', undefined],
    ['latitude', '90.0001', 'customers:errors.latitudeRange'],
    ['latitude', '-90.0001', 'customers:errors.latitudeRange'],
    ['longitude', '180', undefined],
    ['longitude', '-180', undefined],
    ['longitude', '180.0001', 'customers:errors.longitudeRange'],
    ['longitude', '-180.0001', 'customers:errors.longitudeRange'],
    ['latitude', 'abc', 'customers:errors.coordinateInvalid'],
    ['longitude', 'abc', 'customers:errors.coordinateInvalid'],
  ] as const)('10-F2.2: %s = %s ra đúng kết quả kiểm biên', (field, text, key) => {
    const errors = validateBranchDraft(validDraft({ [field]: text }));
    expectSafe(
      same(errors, key === undefined ? {} : { [field]: key }),
      'Biên tọa độ phải kiểm riêng từng ô',
    );
  });

  it('10-F3.3: đầu vào sửa chi nhánh mang base_version của bản gốc', () => {
    const base = makeBranch({ version: 8 });
    const input = buildBranchUpdate(draftFromBranch(base), base);
    expectSafe(
      Object.hasOwn(input, 'base_version') && input.base_version === 8,
      'Phải có base_version của bản gốc',
    );
  });

  it('10-F3.4: đầu vào tạo chi nhánh không có base_version', () => {
    expectSafe(
      !Object.hasOwn(buildBranchInput(validDraft()), 'base_version'),
      'Tạo mới không được có base_version',
    );
  });

  it.each([
    ['name', { name: '' }, 'customers:errors.required'],
    ['address', { address: 'a'.repeat(501) }, 'customers:errors.tooLong'],
    ['cit_company', { cit_company: 'a'.repeat(201) }, 'customers:errors.tooLong'],
  ] as const)('10-F4.4: ô %s của chi nhánh sai thì báo đúng ô đó', (field, patch, key) => {
    expectSafe(
      same(validateBranchDraft(validDraft(patch)), { [field]: key }),
      'Chỉ ô sai có lỗi, đúng loại lỗi',
    );
  });

  it('10-F4.5: hai lỗi của schema cùng lúc hiện đủ hai ô', () => {
    const errors = validateBranchDraft(validDraft({ name: '', latitude: '91' }));
    expectExactIdSet(Object.keys(errors), ['name', 'latitude'], 'Các ô có lỗi');
  });

  it('10-F4.6: tọa độ không phải số không che lỗi của ô khác', () => {
    const errors = validateBranchDraft(validDraft({ name: '', longitude: 'abc' }));
    expectExactIdSet(Object.keys(errors), ['name', 'longitude'], 'Các ô có lỗi');
  });
});
