import {
  CATALOG_GROUPS,
  type CatalogGroup,
  type CatalogItemDto,
  type UpsertCatalogInput,
} from '@vpm/shared';
import { describe, it } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import { expectSafeEqual } from '../../../test/helpers/safe-expect';
import {
  buildCatalogUpsert,
  canAddCatalogCode,
  CATALOG_LABEL_MAX,
  CATALOG_MAX_ITEMS,
  CATALOG_SORT_MAX,
  catalogParentOptions,
  createCatalogDraft,
  hasParentGroup,
  type CatalogDraftRow,
  type CatalogRowErrors,
  type CatalogUpsertResult,
} from './catalog-form';

function dto(overrides: Partial<CatalogItemDto> = {}): CatalogItemDto {
  return {
    id: 1,
    group: 'EQUIPMENT_TYPE',
    code: 'T100',
    parent_code: 'L1',
    label_vi: 'Máy A',
    label_en: 'Model A',
    sort: 7,
    active: true,
    created_at: '2025-01-01T00:00:00Z',
    updated_at: '2025-01-02T00:00:00Z',
    ...overrides,
  };
}

function existingRow(
  item: CatalogItemDto,
  overrides: Partial<CatalogDraftRow> = {},
): CatalogDraftRow {
  return {
    key: 'id:' + item.id,
    isNew: false,
    code: item.code,
    parent_code: item.parent_code,
    label_vi: item.label_vi,
    label_en: item.label_en,
    sort: String(item.sort),
    active: item.active,
    ...overrides,
  };
}

function newRow(overrides: Partial<CatalogDraftRow> = {}): CatalogDraftRow {
  return {
    key: 'new:1',
    isNew: true,
    code: 'T200',
    parent_code: null,
    label_vi: 'Máy A',
    label_en: 'Model A',
    sort: '0',
    active: true,
    ...overrides,
  };
}

function newRows(count: number): CatalogDraftRow[] {
  return Array.from({ length: count }, (_, index) =>
    newRow({ key: 'new:' + index, code: 'A' + index }),
  );
}

function parentLines(): CatalogItemDto[] {
  return [
    dto({
      id: 9,
      group: 'EQUIPMENT_LINE',
      code: 'L9',
      parent_code: null,
      label_vi: 'Dòng C',
      label_en: 'Line C',
      active: false,
    }),
    dto({
      id: 2,
      group: 'EQUIPMENT_LINE',
      code: 'L2',
      parent_code: null,
      label_vi: 'Dòng B',
      label_en: 'Line B',
      sort: 9,
    }),
    dto({
      id: 1,
      group: 'EQUIPMENT_LINE',
      code: 'L1',
      parent_code: null,
      label_vi: 'Dòng A',
      label_en: 'Line A',
      sort: 0,
    }),
    dto({
      id: 8,
      group: 'EQUIPMENT_LINE',
      code: 'L8',
      parent_code: null,
      label_vi: 'Dòng D',
      label_en: 'Line D',
      active: false,
    }),
  ];
}

const ACTIVE_OPTIONS = [
  { value: 'L2', label_vi: 'Dòng B', label_en: 'Line B', inactive: false, disabled: false },
  { value: 'L1', label_vi: 'Dòng A', label_en: 'Line A', inactive: false, disabled: false },
];

const BASE_ITEM = {
  code: 'T100',
  parent_code: 'L1',
  label_vi: 'Máy A',
  label_en: 'Model A',
  sort: 7,
  active: true,
};

function expectItems(result: CatalogUpsertResult, items: UpsertCatalogInput['items']): void {
  expectSafe(result.ok === true, 'Dữ liệu hợp lệ phải tạo được payload');
  if (result.ok) {
    expectExactIdSet(Object.keys(result), ['ok', 'input'], 'Khóa của kết quả hợp lệ');
    expectExactIdSet(Object.keys(result.input), ['items'], 'Khóa của payload');
    for (const item of result.input.items) {
      expectExactIdSet(
        Object.keys(item),
        ['code', 'parent_code', 'label_vi', 'label_en', 'sort', 'active'],
        'Mỗi phần tử phải có đúng sáu khóa phẳng',
      );
    }
    expectSafeEqual(result.input.items, items, 'Danh sách và giá trị gửi phải khớp theo thứ tự');
  }
}

function expectErrors(
  result: CatalogUpsertResult,
  rowErrors: Record<string, CatalogRowErrors>,
  formError: 'too_many' | null = null,
): void {
  expectSafe(result.ok === false, 'Dữ liệu lỗi phải trả về kết quả thất bại');
  expectSafe(!('input' in result), 'Kết quả lỗi không được chứa payload');
  if (!result.ok) {
    expectExactIdSet(Object.keys(result), ['ok', 'rowErrors', 'formError'], 'Khóa của kết quả lỗi');
    expectSafe(result.formError === formError, 'Mã lỗi chung phải khớp');
    expectExactIdSet(Object.keys(result.rowErrors), Object.keys(rowErrors), 'Chỉ chứa dòng có lỗi');
    for (const [key, fields] of Object.entries(rowErrors)) {
      expectExactIdSet(
        Object.keys(result.rowErrors[key] ?? {}),
        Object.keys(fields),
        'Chỉ chứa trường có lỗi',
      );
    }
    expectSafeEqual(result.rowErrors, rowErrors, 'Mỗi trường lỗi phải có đúng mã lỗi');
  }
}

describe('catalog-form (AD-03)', () => {
  describe('Metadata và bản nháp', () => {
    it('09-5 Q1 Đọc quyền thêm mã cho mọi nhóm', () => {
      for (const group of Object.keys(CATALOG_GROUPS) as CatalogGroup[]) {
        expectSafe(
          canAddCatalogCode(group) === CATALOG_GROUPS[group].extensible,
          'Quyền thêm phải theo metadata nhóm',
        );
      }
    });

    it('09-3 Q1 Chỉ EQUIPMENT_TYPE có nhóm cha', () => {
      const groups = Object.keys(CATALOG_GROUPS) as CatalogGroup[];
      expectExactIdSet(
        groups.filter(hasParentGroup),
        ['EQUIPMENT_TYPE'],
        'Tập nhóm có cha phải khớp hợp đồng',
      );
    });

    it('09-3 Q2 Tạo draft theo thứ tự tải và giữ nguyên giá trị', () => {
      const loaded = [
        dto({
          id: 8,
          code: 't108',
          parent_code: null,
          label_vi: ' Máy B ',
          label_en: ' Model B ',
          sort: 12,
          active: false,
        }),
        dto(),
      ];
      const before = structuredClone(loaded);
      const draft = createCatalogDraft(loaded);
      expectExactIdSet(
        draft.map((row) => row.key),
        ['id:8', 'id:1'],
        'Draft phải theo thứ tự tải',
        { ordered: true },
      );
      expectSafeEqual(
        draft,
        [
          {
            key: 'id:8',
            isNew: false,
            code: 't108',
            parent_code: null,
            label_vi: ' Máy B ',
            label_en: ' Model B ',
            sort: '12',
            active: false,
          },
          {
            key: 'id:1',
            isNew: false,
            code: 'T100',
            parent_code: 'L1',
            label_vi: 'Máy A',
            label_en: 'Model A',
            sort: '7',
            active: true,
          },
        ],
        'Draft phải giữ nguyên giá trị và chuyển sort thành chuỗi',
      );
      expectSafeEqual(loaded, before, 'Tạo draft không được sửa dữ liệu đã tải');
    });
  });

  describe('Lựa chọn cha', () => {
    it('09-6 Q3 Giữ thứ tự dòng đang dùng khi current là null', () => {
      const lines = parentLines();
      const before = structuredClone(lines);
      const options = catalogParentOptions(lines, null);
      expectSafeEqual(options, ACTIVE_OPTIONS, 'Chỉ hiện dòng đang dùng theo thứ tự nguồn');
      expectSafeEqual(lines, before, 'Tạo lựa chọn không được sửa nguồn dòng máy');
    });

    it('09-6 Q3 Đưa cha đã ngừng lên đầu và giữ nhãn khi khác hoa thường', () => {
      expectSafeEqual(
        catalogParentOptions(parentLines(), 'l9'),
        [
          { value: 'l9', label_vi: 'Dòng C', label_en: 'Line C', inactive: true, disabled: true },
          ...ACTIVE_OPTIONS,
        ],
        'Chỉ thêm cha đã ngừng hiện tại ở đầu với đúng nhãn và cờ',
      );
    });

    it('09-6 Q3 Dùng mã làm cả hai nhãn khi current không có trong nguồn', () => {
      expectSafeEqual(
        catalogParentOptions(parentLines(), 'L7'),
        [
          { value: 'L7', label_vi: 'L7', label_en: 'L7', inactive: true, disabled: true },
          ...ACTIVE_OPTIONS,
        ],
        'Cha vắng mặt phải có nhãn dự phòng bằng mã',
      );
    });

    it('09-6 Q3 Không thêm lựa chọn khi current đang dùng dù khác hoa thường', () => {
      expectSafeEqual(
        catalogParentOptions(parentLines(), 'l1'),
        ACTIVE_OPTIONS,
        'Cha đang dùng không được xuất hiện hai lần',
      );
    });
  });

  describe('Chọn dòng và dựng payload', () => {
    it('09-3 Q4 Thêm T200 có cha L1 và gửi đúng sáu khóa đã chuẩn hóa', () => {
      const parents = parentLines().filter((line) => line.active);
      const draft = [
        newRow({
          code: ' T200 ',
          parent_code: 'L1',
          label_vi: ' Máy A ',
          label_en: 'Model A',
          sort: '0',
        }),
      ];
      expectItems(buildCatalogUpsert('EQUIPMENT_TYPE', [], draft, parents), [
        { ...BASE_ITEM, code: 'T200', sort: 0 },
      ]);
    });

    it('09-4 Q4 Chỉ gửi T100 khi gỡ cha và ngừng dùng', () => {
      const item = dto();
      const other = dto({ id: 2, code: 'T101' });
      const draft = [existingRow(other), existingRow(item, { parent_code: null, active: false })];
      const parents = parentLines().filter((line) => line.active);
      expectItems(buildCatalogUpsert('EQUIPMENT_TYPE', [item, other], draft, parents), [
        { ...BASE_ITEM, parent_code: null, active: false },
      ]);
    });

    it('09-5 Q4 Cho sửa nhãn mã có sẵn trong GENDER', () => {
      const item = dto({ group: 'GENDER', code: 'G1', parent_code: null });
      expectItems(
        buildCatalogUpsert('GENDER', [item], [existingRow(item, { label_vi: 'Nhãn B' })], null),
        [{ ...BASE_ITEM, code: 'G1', parent_code: null, label_vi: 'Nhãn B' }],
      );
    });

    it('09-3 Q4 Chỉ đổi nhãn Anh vẫn gửi dòng', () => {
      const item = dto({ parent_code: null });
      expectItems(
        buildCatalogUpsert(
          'EQUIPMENT_TYPE',
          [item],
          [existingRow(item, { label_en: ' Model B ' })],
          null,
        ),
        [{ ...BASE_ITEM, parent_code: null, label_en: 'Model B' }],
      );
    });

    it('09-3 Q4 Chỉ đổi sort về 0 vẫn gửi dòng', () => {
      const item = dto({ parent_code: null });
      expectItems(
        buildCatalogUpsert('EQUIPMENT_TYPE', [item], [existingRow(item, { sort: '0' })], null),
        [{ ...BASE_ITEM, parent_code: null, sort: 0 }],
      );
    });

    it('09-4 Q4 Chỉ đổi active vẫn gửi dòng', () => {
      const item = dto({ parent_code: null });
      expectItems(
        buildCatalogUpsert('EQUIPMENT_TYPE', [item], [existingRow(item, { active: false })], null),
        [{ ...BASE_ITEM, parent_code: null, active: false }],
      );
    });

    it('09-4 Q4 Chỉ gỡ cha vẫn gửi dòng khi nguồn cha chưa tải', () => {
      const item = dto();
      expectItems(
        buildCatalogUpsert(
          'EQUIPMENT_TYPE',
          [item],
          [existingRow(item, { parent_code: null })],
          null,
        ),
        [{ ...BASE_ITEM, parent_code: null }],
      );
    });

    it('09-5 Q4 Gửi parent_code null cho OS có cha trong DTO', () => {
      const item = dto({ group: 'OS', code: 'O1' });
      expectItems(
        buildCatalogUpsert('OS', [item], [existingRow(item, { label_vi: 'Nhãn B' })], null),
        [{ ...BASE_ITEM, code: 'O1', parent_code: null, label_vi: 'Nhãn B' }],
      );
    });

    it('09-5 Q4 Chỉ đổi cha trong OS thì items rỗng', () => {
      const item = dto({ group: 'OS', code: 'O1' });
      expectItems(
        buildCatalogUpsert('OS', [item], [existingRow(item, { parent_code: 'L2' })], null),
        [],
      );
    });

    it('09-3 Q4 Gửi các dòng mới và đã đổi theo thứ tự draft', () => {
      const first = dto({ group: 'OS', code: 'O1', parent_code: null });
      const second = dto({ id: 2, group: 'OS', code: 'O2', parent_code: null });
      const loaded = [first, second];
      const draft = [
        existingRow(second, { label_vi: ' Nhãn C ' }),
        newRow({ code: ' O3 ' }),
        existingRow(first, { label_en: 'Label B' }),
      ];
      const before = structuredClone({ loaded, draft });
      const result = buildCatalogUpsert('OS', loaded, draft, null);
      expectSafeEqual(draft, before.draft, 'Lưu thành công không được sửa mảng draft hay các dòng');
      expectSafeEqual(loaded, before.loaded, 'Lưu thành công không được sửa mảng tải hay các dòng');
      expectItems(result, [
        { ...BASE_ITEM, code: 'O2', parent_code: null, label_vi: 'Nhãn C' },
        { ...BASE_ITEM, code: 'O3', parent_code: null, sort: 0 },
        { ...BASE_ITEM, code: 'O1', parent_code: null, label_en: 'Label B' },
      ]);
    });

    it('09-7 Q4 Lấy code đã tải khi draft có code sai định dạng', () => {
      const item = dto({ parent_code: null });
      expectItems(
        buildCatalogUpsert(
          'EQUIPMENT_TYPE',
          [item],
          [existingRow(item, { code: 'A B', label_vi: 'Máy B' })],
          null,
        ),
        [{ ...BASE_ITEM, parent_code: null, label_vi: 'Máy B' }],
      );
    });

    it('09-7 Q4 Chỉ sửa code trong draft dòng cũ thì items rỗng', () => {
      const item = dto({ parent_code: null });
      expectItems(
        buildCatalogUpsert('EQUIPMENT_TYPE', [item], [existingRow(item, { code: 'T999' })], null),
        [],
      );
    });

    it('09-3 Q4 Nhãn và sort tương đương sau chuẩn hóa thì items rỗng', () => {
      const item = dto();
      const draft = [
        existingRow(item, { label_vi: ' Máy A ', label_en: ' Model A ', sort: ' 007 ' }),
      ];
      expectItems(buildCatalogUpsert('EQUIPMENT_TYPE', [item], draft, null), []);
    });

    it('09-6 Q4 Dòng không đổi có cha đã ngừng không bị kiểm hoặc gửi', () => {
      const item = dto({ parent_code: 'L9' });
      const parents = parentLines().filter((line) => line.active);
      const draft = [existingRow(item), newRow({ parent_code: 'L1' })];
      expectItems(buildCatalogUpsert('EQUIPMENT_TYPE', [item], draft, parents), [
        { ...BASE_ITEM, code: 'T200', sort: 0 },
      ]);
    });

    it('09-6 Q4 Không có dòng đổi thì items rỗng dù cha cũ đã ngừng', () => {
      const item = dto({ parent_code: 'L9' });
      const parents = parentLines().filter((line) => line.active);
      expectItems(buildCatalogUpsert('EQUIPMENT_TYPE', [item], [existingRow(item)], parents), []);
    });

    it('09-8 Q4 Draft rỗng trả items rỗng', () => {
      expectItems(buildCatalogUpsert('OS', [], [], null), []);
    });
  });

  describe('Mã mới và ưu tiên lỗi', () => {
    it('09-5 Q4 Nhóm GENDER từ chối mã mới hợp lệ', () => {
      const item = dto({ group: 'GENDER', code: 'G1', parent_code: null });
      expectErrors(buildCatalogUpsert('GENDER', [item], [newRow({ code: 'G2' })], null), {
        'new:1': { code: 'not_extensible' },
      });
    });

    it('09-8 Q4 Chấp nhận mã 40 ký tự đúng tập ký tự và giữ hoa thường', () => {
      const code = 'aZ09_.-' + 'X'.repeat(33);
      expectItems(buildCatalogUpsert('OS', [], [newRow({ code })], null), [
        { ...BASE_ITEM, code, parent_code: null, sort: 0 },
      ]);
    });

    const invalidCodes = [
      ['09-8 Q4 Mã có dấu cách giữa trả code_format', 'A B'],
      ['09-8 Q4 Mã có dấu tiếng Việt trả code_format', 'ẩ'],
      ['09-8 Q4 Mã dài 41 ký tự trả code_format', 'A'.repeat(41)],
    ] as const;

    for (const [name, code] of invalidCodes) {
      it(name, () => {
        expectErrors(buildCatalogUpsert('OS', [], [newRow({ code })], null), {
          'new:1': { code: 'code_format' },
        });
      });
    }

    it('09-5 Q4 Mã rỗng ưu tiên required trước code_format và not_extensible', () => {
      expectErrors(buildCatalogUpsert('GENDER', [], [newRow({ code: '   ' })], null), {
        'new:1': { code: 'required' },
      });
    });

    it('09-5 Q4 Mã sai định dạng ưu tiên code_format trước not_extensible', () => {
      expectErrors(buildCatalogUpsert('GENDER', [], [newRow({ code: ' A B ' })], null), {
        'new:1': { code: 'code_format' },
      });
    });

    it('09-7 Q4 Nhóm đóng ưu tiên not_extensible trước duplicate', () => {
      const item = dto({ group: 'GENDER', code: 'G1', parent_code: null });
      expectErrors(buildCatalogUpsert('GENDER', [item], [newRow({ code: 'g1' })], null), {
        'new:1': { code: 'not_extensible' },
      });
    });

    it('09-7 Q4 Mã t100 trùng T100 đang dùng', () => {
      expectErrors(
        buildCatalogUpsert('EQUIPMENT_TYPE', [dto()], [newRow({ code: 't100' })], null),
        {
          'new:1': { code: 'duplicate' },
        },
      );
    });

    it('09-7 Q4 Mã t100 trùng T100 đã ngừng', () => {
      const item = dto({ active: false });
      expectErrors(buildCatalogUpsert('EQUIPMENT_TYPE', [item], [newRow({ code: 't100' })], null), {
        'new:1': { code: 'duplicate' },
      });
    });

    it('09-7 Q4 Bỏ khoảng trắng hai phía khi so mã với bản tải', () => {
      const item = dto({ code: 'T100' });
      expectErrors(
        buildCatalogUpsert('EQUIPMENT_TYPE', [item], [newRow({ code: ' t100 ' })], null),
        {
          'new:1': { code: 'duplicate' },
        },
      );
    });

    it('09-7 Q4 So trùng hạ chữ Unicode (dấu Kelvin) với mã ASCII', () => {
      const item = dto({ code: '\u212A1' });
      expectErrors(buildCatalogUpsert('EQUIPMENT_TYPE', [item], [newRow({ code: 'k1' })], null), {
        'new:1': { code: 'duplicate' },
      });
    });

    it('09-7 Q4 Mã sai định dạng trả code_format dù trùng bản tải', () => {
      const item = dto({ code: 'A B' });
      expectErrors(buildCatalogUpsert('EQUIPMENT_TYPE', [item], [newRow({ code: 'A B' })], null), {
        'new:1': { code: 'code_format' },
      });
    });

    it('09-7 Q4 ABC và abc chỉ báo duplicate ở dòng mới đứng sau', () => {
      const draft = [newRow({ code: 'ABC' }), newRow({ key: 'new:2', code: 'abc' })];
      const before = structuredClone(draft);
      expectErrors(buildCatalogUpsert('OS', [], draft, null), { 'new:2': { code: 'duplicate' } });
      expectSafeEqual(draft, before, 'Lỗi trùng mã phải giữ nguyên draft');
    });

    it('09-7 Q4 Mã vẫn chiếm chỗ khi dòng mới đứng trước lỗi nhãn', () => {
      const draft = [
        newRow({ code: 'ABC ', label_vi: ' ' }),
        newRow({ key: 'new:2', code: ' abc' }),
      ];
      expectErrors(buildCatalogUpsert('OS', [], draft, null), {
        'new:1': { label_vi: 'required' },
        'new:2': { code: 'duplicate' },
      });
    });
  });

  describe('Nhãn, sort và bản đồ lỗi', () => {
    const invalidLabels = [
      ['09-8 Q4 Nhãn Việt chỉ có khoảng trắng trả required', 'label_vi', '   ', 'required'],
      ['09-8 Q4 Nhãn Anh chỉ có khoảng trắng trả required', 'label_en', '   ', 'required'],
      ['09-8 Q4 Nhãn Việt dài 201 ký tự trả too_long', 'label_vi', 'V'.repeat(201), 'too_long'],
      ['09-8 Q4 Nhãn Anh dài 201 ký tự trả too_long', 'label_en', 'E'.repeat(201), 'too_long'],
    ] as const;

    for (const [name, field, value, error] of invalidLabels) {
      it(name, () => {
        expectErrors(buildCatalogUpsert('OS', [], [newRow({ [field]: value })], null), {
          'new:1': { [field]: error },
        });
      });
    }

    it('09-8 Q4 Chấp nhận cả hai nhãn dài đúng 200 ký tự sau trim', () => {
      const labelVi = 'V'.repeat(200);
      const labelEn = 'E'.repeat(200);
      const draft = [newRow({ label_vi: ' ' + labelVi + ' ', label_en: ' ' + labelEn + ' ' })];
      expectItems(buildCatalogUpsert('OS', [], draft, null), [
        {
          ...BASE_ITEM,
          code: 'T200',
          parent_code: null,
          label_vi: labelVi,
          label_en: labelEn,
          sort: 0,
        },
      ]);
    });

    const invalidSorts = [
      ['09-8 Q4 Sort âm trả sort_integer', '-1', 'sort_integer'],
      ['09-8 Q4 Sort thập phân trả sort_integer', '1.5', 'sort_integer'],
      ['09-8 Q4 Sort dạng số mũ trả sort_integer', '1e3', 'sort_integer'],
      ['09-8 Q4 Sort rỗng trả sort_integer', '', 'sort_integer'],
      ['09-8 Q4 Sort có dấu cộng trả sort_integer', '+1', 'sort_integer'],
      ['09-8 Q4 Sort có hậu tố chữ trả sort_integer', '1a', 'sort_integer'],
      ['09-8 Q4 Sort vượt biên PostgreSQL trả sort_range', '2147483648', 'sort_range'],
    ] as const;

    for (const [name, sort, error] of invalidSorts) {
      it(name, () => {
        expectErrors(buildCatalogUpsert('OS', [], [newRow({ sort })], null), {
          'new:1': { sort: error },
        });
      });
    }

    it('09-8 Q4 Chấp nhận sort tối đa sau trim và gửi kiểu số', () => {
      const draft = [newRow({ sort: ' 2147483647 ' })];
      expectItems(buildCatalogUpsert('OS', [], draft, null), [
        { ...BASE_ITEM, code: 'T200', parent_code: null, sort: 2_147_483_647 },
      ]);
    });

    it('09-8 Q4 Dòng cũ có sort sai vẫn bị kiểm dù giá trị số bằng bản tải', () => {
      const item = dto({ group: 'OS', parent_code: null, sort: 1 });
      expectErrors(buildCatalogUpsert('OS', [item], [existingRow(item, { sort: '1e0' })], null), {
        'id:1': { sort: 'sort_integer' },
      });
    });

    it('09-8 Q4 RowErrors chỉ chứa đúng mọi dòng lỗi và trường lỗi', () => {
      const item = dto({ group: 'OS', parent_code: null });
      const draft = [
        newRow({ code: ' ', label_vi: ' ', sort: '-1' }),
        newRow({ key: 'new:2', code: 'O2' }),
        existingRow(item),
        newRow({ key: 'new:3', code: 'O3', label_en: 'E'.repeat(201) }),
      ];
      expectErrors(buildCatalogUpsert('OS', [item], draft, null), {
        'new:1': { code: 'required', label_vi: 'required', sort: 'sort_integer' },
        'new:3': { label_en: 'too_long' },
      });
    });
  });

  describe('Kiểm cha trên dòng gửi', () => {
    it('09-6 Q4 Chỉ sửa nhãn khi cha L9 đã ngừng vẫn trả parent_invalid', () => {
      const item = dto({ parent_code: 'L9' });
      const parents = parentLines().filter((line) => line.active);
      expectErrors(
        buildCatalogUpsert(
          'EQUIPMENT_TYPE',
          [item],
          [existingRow(item, { label_vi: 'Máy B' })],
          parents,
        ),
        {
          'id:1': { parent_code: 'parent_invalid' },
        },
      );
    });

    it('09-6 Q4 Nguồn cha có dòng L9 đã ngừng vẫn trả parent_invalid', () => {
      const item = dto({ parent_code: 'L9' });
      const draft = [existingRow(item, { label_vi: 'Máy B' })];
      const parents = parentLines();
      const before = structuredClone({ draft, parents });
      expectErrors(buildCatalogUpsert('EQUIPMENT_TYPE', [item], draft, parents), {
        'id:1': { parent_code: 'parent_invalid' },
      });
      expectSafeEqual({ draft, parents }, before, 'Kiểm cha không được sửa đầu vào');
    });

    it('09-7 Q4 Dòng đã có vắng bản tải trả stale_row và giữ nguyên draft', () => {
      const draft = [
        newRow({ key: 'id:99', isNew: false, code: 'G2', label_vi: 'Nữ', label_en: 'Female' }),
      ];
      const before = structuredClone(draft);
      expectErrors(buildCatalogUpsert('GENDER', [], draft, null), {
        'id:99': { code: 'stale_row' },
      });
      expectSafeEqual(draft, before, 'Dòng vắng bản tải phải giữ nguyên draft');
    });

    it('09-6 Q4 Mã cha không tồn tại trả parent_invalid khi nguồn đã tải', () => {
      const parents = parentLines().filter((line) => line.active);
      expectErrors(
        buildCatalogUpsert('EQUIPMENT_TYPE', [], [newRow({ parent_code: 'L7' })], parents),
        {
          'new:1': { parent_code: 'parent_invalid' },
        },
      );
    });

    it('09-6 Q4 Nguồn đã tải nhưng rỗng trả parent_invalid', () => {
      expectErrors(buildCatalogUpsert('EQUIPMENT_TYPE', [], [newRow({ parent_code: 'L1' })], []), {
        'new:1': { parent_code: 'parent_invalid' },
      });
    });

    it('09-6 Q4 Nguồn cha lỗi trả parent_not_loaded và giữ nguyên đầu vào', () => {
      const loaded = [dto(), dto({ id: 2, code: 'T101', parent_code: null })];
      const draft = [
        existingRow(loaded[1]!, { label_en: ' Model B ' }),
        existingRow(loaded[0]!, { label_vi: ' Máy C ' }),
        newRow({ code: ' T200 ', sort: ' 0 ' }),
      ];
      const before = structuredClone({ loaded, draft });
      const result = buildCatalogUpsert('EQUIPMENT_TYPE', loaded, draft, null);
      expectSafeEqual(draft, before.draft, 'Lỗi nguồn cha không được sửa mảng draft hay các dòng');
      expectSafeEqual(loaded, before.loaded, 'Lỗi nguồn cha không được sửa mảng tải hay các dòng');
      expectErrors(result, { 'id:1': { parent_code: 'parent_not_loaded' } });
    });

    it('09-6 Q4 Khớp cha khác hoa thường và giữ nguyên mã đang chọn', () => {
      const parents = parentLines().filter((line) => line.active);
      const before = structuredClone(parents);
      const result = buildCatalogUpsert(
        'EQUIPMENT_TYPE',
        [],
        [newRow({ parent_code: 'l1' })],
        parents,
      );
      expectSafeEqual(parents, before, 'Dựng payload không được sửa nguồn cha');
      expectItems(result, [{ ...BASE_ITEM, code: 'T200', parent_code: 'l1', sort: 0 }]);
    });
  });

  describe('Giới hạn', () => {
    it('09-8 Q4 Xuất đúng ba hằng số giới hạn', () => {
      expectSafe(CATALOG_MAX_ITEMS === 500, 'Giới hạn số phần tử phải là 500');
      expectSafe(CATALOG_LABEL_MAX === 200, 'Giới hạn nhãn phải là 200');
      expectSafe(
        CATALOG_SORT_MAX === 2_147_483_647,
        'Giới hạn sort phải khớp số nguyên PostgreSQL',
      );
    });

    it('09-8 Q4 Gửi đủ 500 dòng mới hợp lệ theo thứ tự', () => {
      const draft = newRows(500);
      const items = draft.map(({ code }) => ({ ...BASE_ITEM, code, parent_code: null, sort: 0 }));
      expectItems(buildCatalogUpsert('OS', [], draft, null), items);
    });

    it('09-8 Q4 501 dòng mới hợp lệ trả too_many và không có input', () => {
      expectErrors(buildCatalogUpsert('OS', [], newRows(501), null), {}, 'too_many');
    });

    it('09-8 Q4 Giới hạn đếm dòng gửi và bỏ dòng không đổi', () => {
      const item = dto({ group: 'OS', code: 'O1', parent_code: null });
      const draft = newRows(500);
      const items = draft.map(({ code }) => ({ ...BASE_ITEM, code, parent_code: null, sort: 0 }));
      draft.push(existingRow(item));
      expectItems(buildCatalogUpsert('OS', [item], draft, null), items);
    });

    it('09-8 Q4 Đếm cả dòng đã có bị đổi vào giới hạn 500', () => {
      const item = dto({ group: 'OS', code: 'O1', parent_code: null });
      const draft = [...newRows(500), existingRow(item, { label_vi: 'Nhãn đã đổi' })];
      expectErrors(buildCatalogUpsert('OS', [item], draft, null), {}, 'too_many');
    });

    it('09-8 Q4 Trả lỗi trường trước too_many khi có hơn 500 dòng hợp lệ', () => {
      const draft = [...newRows(501), newRow({ key: 'new:bad', label_en: ' ' })];
      expectErrors(buildCatalogUpsert('OS', [], draft, null), {
        'new:bad': { label_en: 'required' },
      });
    });
  });
});
