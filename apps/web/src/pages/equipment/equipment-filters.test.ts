import type { CatalogItemDto, ListEquipmentQuery } from '@vpm/shared';
import { describe, it } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import {
  applyEquipmentFilters,
  buildEq01Filters,
  catalogLabel,
  formatDateOnly,
  hasEquipmentFilters,
  initialEquipmentQuery,
  pickPreferenceFilters,
  textDraftOf,
  textPatchOf,
  withCurrentOption,
  type EquipmentCatalogGroup,
} from './equipment-filters';

function item(
  group: EquipmentCatalogGroup,
  code: string,
  label_vi: string,
  label_en: string,
  active = true,
): CatalogItemDto {
  return {
    id: code.length,
    group,
    code,
    parent_code: null,
    label_vi,
    label_en,
    sort: 1,
    active,
    created_at: '2026-12-20T08:00:00Z',
    updated_at: '2026-12-20T08:00:00Z',
  };
}

const TYPES = [
  item('EQUIPMENT_TYPE', 'I60XL', 'Máy I60XL', 'I60XL machine'),
  item('EQUIPMENT_TYPE', 'CM200', 'Máy CM200', 'CM200 machine', false),
];

const FULL_QUERY: Partial<ListEquipmentQuery> = {
  serial_no: '00099',
  terminal_no: '00007',
  equipment_type: 'I60XL',
  equipment_line: 'VTM',
  station_id: 1,
  customer_id: 20,
  branch_id: 31,
  equipment_status: 'IN_USE',
  service_status: 'IN_SERVICE',
  has_modules: false,
  sla_level_id: 4,
  has_sla: false,
  contract_no: '0045',
  page: 2,
  page_size: 50,
};

const PREFERENCE_NAMES = [
  'equipment_status',
  'service_status',
  'equipment_type',
  'equipment_line',
  'has_sla',
  'has_modules',
];

describe('applyEquipmentFilters', () => {
  it('12-F1: đổi một lọc từ trang 2 thì về trang 1, cỡ 50, giữ cờ false và các lọc khác', () => {
    const next = applyEquipmentFilters(
      { equipment_line: 'VTM', serial_no: '00099', station_id: 1, page: 2, page_size: 50 },
      { has_sla: false },
    );
    expectSafe(next.page === 1, 'Phải về trang 1');
    expectSafe(next.page_size === 50, 'Cỡ trang phải là 50');
    expectSafe(next.has_sla === false, 'Lọc mới phải là false');
    expectSafe(
      next.equipment_line === 'VTM' && next.serial_no === '00099' && next.station_id === 1,
      'Các lọc khác phải còn nguyên',
    );
  });

  const WITH_BRANCH = { customer_id: 20, branch_id: 31, page: 1, page_size: 50 };

  it('12-F2: sang khách khác thì không còn khóa chi nhánh', () => {
    const next = applyEquipmentFilters(WITH_BRANCH, { customer_id: 21 });
    expectSafe(next.customer_id === 21, 'Phải lọc theo khách mới');
    expectSafe(!Object.hasOwn(next, 'branch_id'), 'Phải bỏ chi nhánh của khách cũ');
  });

  it('12-F2: bỏ khách thì mất cả khóa khách và khóa chi nhánh', () => {
    const next = applyEquipmentFilters(WITH_BRANCH, { customer_id: undefined });
    expectSafe(!Object.hasOwn(next, 'customer_id'), 'Phải bỏ khóa khách hàng');
    expectSafe(!Object.hasOwn(next, 'branch_id'), 'Phải bỏ khóa chi nhánh');
  });

  it('12-F2: chọn lại đúng khách đang lọc thì còn chi nhánh', () => {
    const next = applyEquipmentFilters(WITH_BRANCH, { customer_id: 20 });
    expectSafe(
      next.customer_id === 20 && Object.hasOwn(next, 'branch_id') && next.branch_id === 31,
      'Phải giữ khách và chi nhánh',
    );
  });

  it('12-F2: đổi trạng thái thì còn cả khách và chi nhánh', () => {
    const next = applyEquipmentFilters(WITH_BRANCH, { equipment_status: 'IN_USE' });
    expectSafe(
      next.customer_id === 20 && Object.hasOwn(next, 'branch_id') && next.branch_id === 31,
      'Phải giữ khách và chi nhánh',
    );
  });
});

describe('chữ nháp của ba ô mã', () => {
  it('12-F3: textPatchOf cắt khoảng trắng biên và giữ số 0 ở đầu', () => {
    const patch = textPatchOf({ serial_no: '  00099 ', terminal_no: '', contract_no: '' });
    expectSafe(patch.serial_no === '00099', 'Phải cắt khoảng trắng và giữ số 0 ở đầu');
  });

  it('12-F3: ô chỉ có khoảng trắng thành undefined, vẫn có đủ ba khóa', () => {
    const patch = textPatchOf({ serial_no: '00099', terminal_no: '   ', contract_no: '' });
    expectExactIdSet(
      Object.keys(patch),
      ['serial_no', 'terminal_no', 'contract_no'],
      'Khóa của phần ghép chữ',
    );
    expectSafe(
      patch.terminal_no === undefined && patch.contract_no === undefined,
      'Ô trống phải là undefined',
    );
  });

  it('12-F3: textDraftOf lấy lại chữ đang lọc, ô không lọc là chuỗi rỗng', () => {
    const draft = textDraftOf({ serial_no: '00099', customer_id: 20, page: 2 });
    expectExactIdSet(
      Object.keys(draft),
      ['serial_no', 'terminal_no', 'contract_no'],
      'Khóa của chữ nháp',
    );
    expectSafe(
      draft.serial_no === '00099' && draft.terminal_no === '' && draft.contract_no === '',
      'Chữ nháp phải khớp lọc đang áp dụng',
    );
  });
});

describe('lọc được lưu vào tùy chọn', () => {
  it('12-F4: pickPreferenceFilters chỉ lấy đúng sáu khóa', () => {
    expectExactIdSet(
      Object.keys(pickPreferenceFilters(FULL_QUERY)),
      PREFERENCE_NAMES,
      'Khóa lọc được lưu',
    );
  });

  it('12-F4: pickPreferenceFilters giữ hai cờ false', () => {
    const picked = pickPreferenceFilters(FULL_QUERY);
    expectSafe(
      picked['has_sla'] === false && picked['has_modules'] === false,
      'Hai cờ phải được giữ là false',
    );
  });

  it('12-F4: pickPreferenceFilters bỏ khóa undefined', () => {
    expectExactIdSet(
      Object.keys(pickPreferenceFilters({ equipment_status: undefined, has_sla: true })),
      ['has_sla'],
      'Khóa undefined phải bị bỏ',
    );
  });

  it('12-F5: buildEq01Filters có cả mã đã ngừng, nguồn chưa có ra mảng rỗng, hai cờ là boolean', () => {
    const allowed = buildEq01Filters({
      EQUIPMENT_STATUS: undefined,
      SERVICE_STATUS: [item('SERVICE_STATUS', 'IN_SERVICE', 'Đang phục vụ', 'In service')],
      EQUIPMENT_TYPE: TYPES,
      EQUIPMENT_LINE: [item('EQUIPMENT_LINE', 'VTM', 'Dòng VTM', 'VTM line')],
    });
    expectExactIdSet(Object.keys(allowed), PREFERENCE_NAMES, 'Khóa lọc được phép lưu');
    const codes = (key: string) => {
      const rule = allowed[key];
      return Array.isArray(rule) ? (rule as string[]) : ['không phải mảng'];
    };
    expectExactIdSet(codes('equipment_type'), ['I60XL', 'CM200'], 'Mã loại máy');
    expectExactIdSet(codes('equipment_status'), [], 'Mã trạng thái khi chưa có nguồn');
    expectExactIdSet(codes('service_status'), ['IN_SERVICE'], 'Mã trạng thái dịch vụ');
    expectExactIdSet(codes('equipment_line'), ['VTM'], 'Mã dòng máy');
    expectSafe(
      allowed['has_sla'] === 'boolean' && allowed['has_modules'] === 'boolean',
      'Hai cờ phải là boolean',
    );
  });

  it('12-F6: initialEquipmentQuery giữ lọc đã lưu kể cả cờ false, trang 1, cỡ 50', () => {
    const query = initialEquipmentQuery({ has_sla: false, equipment_status: 'IN_USE' });
    expectExactIdSet(
      Object.keys(query),
      ['has_sla', 'equipment_status', 'page', 'page_size'],
      'Khóa của lọc ban đầu',
    );
    expectSafe(
      query.has_sla === false && query.equipment_status === 'IN_USE',
      'Phải giữ lọc đã lưu',
    );
    expectSafe(query.page === 1 && query.page_size === 50, 'Phải ở trang 1, cỡ 50');
  });

  it('12-F6: initialEquipmentQuery bỏ khóa ngoài sáu khóa được lưu', () => {
    const query = initialEquipmentQuery({ serial_no: '00099', has_modules: true });
    expectExactIdSet(
      Object.keys(query),
      ['has_modules', 'page', 'page_size'],
      'Khóa ngoài danh sách phải bị bỏ',
    );
  });

  it('12-F6: hasEquipmentFilters không tính trang, có tính cờ false', () => {
    expectSafe(!hasEquipmentFilters({ page: 2, page_size: 50 }), 'Trang không phải là lọc');
    expectSafe(hasEquipmentFilters({ has_sla: false, page: 1 }), 'Cờ false là đang lọc');
  });
});

describe('nhãn và ngày', () => {
  it('12-F7: catalogLabel so mã không phân biệt hoa thường', () => {
    expectSafe(catalogLabel(TYPES, 'I60Xl', 'vi') === 'Máy I60XL', 'Phải tìm được nhãn');
  });

  it('12-F7: catalogLabel chọn nhãn theo ngôn ngữ vi, en, en-US', () => {
    expectSafe(catalogLabel(TYPES, 'I60XL', 'vi') === 'Máy I60XL', 'Nhãn tiếng Việt sai');
    expectSafe(catalogLabel(TYPES, 'I60XL', 'en') === 'I60XL machine', 'Nhãn tiếng Anh sai');
    expectSafe(catalogLabel(TYPES, 'I60XL', 'en-US') === 'I60XL machine', 'Nhãn en-US sai');
  });

  it('12-F7: catalogLabel trả nguyên mã khi không có trong danh mục hoặc chưa có danh mục', () => {
    expectSafe(catalogLabel(TYPES, 'Ma_La', 'vi') === 'Ma_La', 'Mã lạ phải giữ nguyên');
    expectSafe(catalogLabel(undefined, 'Ma_La', 'vi') === 'Ma_La', 'Chưa có nguồn thì giữ mã');
  });

  const OPTIONS = [
    { value: '31', label: 'Nhánh Một' },
    { value: '32', label: 'Nhánh Hai' },
  ];

  it('12-F8: withCurrentOption thêm giá trị vắng mặt bằng nhãn trung tính, không lộ id', () => {
    const options = withCurrentOption(OPTIONS, '776655', 'Giá trị đang lọc');
    expectExactIdSet(
      options.map((option) => option.value),
      ['31', '32', '776655'],
      'Giá trị của các lựa chọn',
    );
    const label = options.find((option) => option.value === '776655')?.label ?? '';
    expectSafe(label === 'Giá trị đang lọc', 'Phải dùng nhãn trung tính');
    expectSafe(!label.includes('776655'), 'Nhãn không được chứa id');
  });

  it('12-F8: withCurrentOption không thêm khi giá trị đã có', () => {
    expectExactIdSet(
      withCurrentOption(OPTIONS, '31', 'Giá trị đang lọc').map((option) => option.label),
      ['Nhánh Một', 'Nhánh Hai'],
      'Nhãn của các lựa chọn',
    );
  });

  it('12-F8: withCurrentOption không thêm khi chưa lọc', () => {
    expectExactIdSet(
      withCurrentOption(OPTIONS, null, 'Giá trị đang lọc').map((option) => option.label),
      ['Nhánh Một', 'Nhánh Hai'],
      'Nhãn của các lựa chọn',
    );
  });

  it('12-F9: formatDateOnly đổi YYYY-MM-DD ra DD/MM/YYYY', () => {
    expectSafe(formatDateOnly('2026-12-05', '—') === '05/12/2026', 'Ngày phải là DD/MM/YYYY');
  });

  it('12-F9: formatDateOnly trả chữ thay thế khi không có ngày', () => {
    let shown: string | null = null;
    try {
      shown = formatDateOnly(null, '—');
    } catch {
      // Để khẳng định bên dưới báo đỏ thay cho ngoại lệ.
    }
    expectSafe(shown === '—', 'Không có ngày thì phải hiện chữ thay thế');
  });
});
